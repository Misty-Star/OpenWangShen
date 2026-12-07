import { basename } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import type { Locator } from "playwright";

// Phoenix clears the file input after upload. Read only the cards owned by
// this field, including the image-only variant used for portrait uploads.
function cardsInPage(wrapper: Element) {
  const visible = (el: Element) =>
    el.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  return [...wrapper.querySelectorAll(".file-uploader__list-view > *")]
    .filter(
      (card) =>
        visible(card) &&
        card.closest("[data-fj-upload],.file-uploader__wrapper") === wrapper,
    )
    .flatMap((card) => {
      const elements = [card, ...card.querySelectorAll("*")].filter(visible);
      const labels = elements
        .filter((el) => !el.closest(".file-card-type"))
        .flatMap((el) => [
          el.getAttribute("title") ?? "",
          el.children.length ? "" : (el.textContent?.trim() ?? ""),
        ])
        .filter(Boolean);
      const failed =
        labels.some((label) =>
          /^(?:上传失败|上传出错|upload failed)(?:$|[:：\s])/i.test(label),
        ) ||
        elements.some((el) =>
          el.matches(
            '[data-status="error"],[data-status="failed"],[class*="--error"],[class*="--failed"],[aria-invalid="true"]',
          ),
        );
      const pending =
        labels.some((label) =>
          /^(?:上传中|正在上传|uploading)[.。:\s：\d%…]*$/i.test(label),
        ) ||
        elements.some((el) =>
          el.matches(
            '[role=progressbar],[aria-busy=true],[data-status=uploading],[data-status=pending],[class*="--uploading"]',
          ),
        );
      const fileCard = !!card.querySelector(".file-card-type");
      const previews = elements.filter((el) => el instanceof HTMLImageElement);
      const committedImage = previews.some(
        (el) =>
          /^https?:\/\//i.test(el.currentSrc || el.src) &&
          el.complete &&
          el.naturalWidth > 0,
      );
      const distinctLabels = [...new Set(labels)];
      const names = [
        ...new Set(
          (fileCard && distinctLabels.length === 1
            ? distinctLabels
            : distinctLabels.filter((label) =>
                /[^\\/\s]\.[\p{L}\d]+$/u.test(label),
              )
          ).map((label) => label.split(/[\\/]/).pop()!),
        ),
      ];
      if (!fileCard && !previews.length && !failed && !pending && !names.length)
        return [];
      const state = failed
        ? "failed"
        : pending
          ? "pending"
          : names.length === 1 && (fileCard || committedImage)
            ? "committed"
            : "unknown";
      return [{ names, state }];
    });
}

export async function readBeisenFileNames(wrapper: Locator) {
  const cards = await wrapper.evaluate(cardsInPage, undefined, {
    timeout: 1000,
  });
  return cards.every((card) => card.state === "committed")
    ? cards.map((card) => card.names[0])
    : null;
}

function uploadAttempts({
  db,
  task,
  field,
}: {
  db: DatabaseSync;
  task: string;
  field: string;
}) {
  db.exec(`create table if not exists beisen_upload_attempts (
    task text, field text, filename text, failed_cards integer not null,
    primary key(task,field,filename)
  )`);
  const read = db.prepare(
    "select filename, failed_cards from beisen_upload_attempts where task=? and field=?",
  );
  const claim = db.prepare(`
    insert into beisen_upload_attempts(task,field,filename,failed_cards) values(?,?,?,?)
    on conflict(task,field,filename) do update set failed_cards=excluded.failed_cards
    where excluded.failed_cards > beisen_upload_attempts.failed_cards
  `);
  return {
    read: () =>
      new Map(
        read
          .all(task, field)
          .map((row) => [String(row.filename), Number(row.failed_cards)]),
      ),
    claim: (name: string, baseline: number) =>
      claim.run(task, field, name, baseline).changes === 1,
  };
}

export async function checkBeisenUpload(
  wrapper: Locator,
  paths: string[],
  multiple: boolean,
  attempt?: { db: DatabaseSync; task: string; field: string },
) {
  const requested = paths.map((path) => basename(path));
  const error = (reason: string) => ({
    reasonCode: "attachment_error",
    reason,
  });
  if (new Set(requested).size !== requested.length)
    return error("同名附件无法逐个核对，请选择不同文件名");

  const readCards = () =>
    wrapper.evaluate(cardsInPage, undefined, {
      timeout: 1000,
    });
  const cards = await readCards();
  const attempts = attempt ? uploadAttempts(attempt) : null;
  const recorded = attempts?.read() ?? new Map<string, number>();

  const failedCount = (list: typeof cards, name: string) =>
    list.filter((card) => card.names.includes(name) && card.state === "failed")
      .length;
  const committed = (list: typeof cards, name: string) =>
    list.some(
      (card) => card.names.includes(name) && card.state === "committed",
    );

  if (!requested.length) {
    if (cards.some((card) => card.state === "failed"))
      return error("页面提示附件上传失败，请核对页面状态");
    if (cards.some((card) => card.state === "pending"))
      return error("附件仍在上传，请核对页面状态");
    if (
      cards.some((card) => card.state === "unknown") ||
      (!cards.length && recorded.size > 0)
    )
      return error("页面尚未确认附件，请核对页面状态");
    if (!cards.length)
      return {
        reasonCode: "attachment_required",
        reason: "请选择已登记的附件",
      };
    return;
  }

  const missing = paths.filter((_, i) => !committed(cards, requested[i]));
  if (
    !multiple &&
    missing.length &&
    cards.some((card) => card.state === "committed")
  )
    return error("页面已有其他附件，请在网页中核对");

  const unconfirmed = (list: typeof cards, name: string) =>
    list.some(
      (card) =>
        (card.state === "pending" || card.state === "unknown") &&
        (!card.names.length || card.names.includes(name) || !multiple),
    );
  if (
    !multiple &&
    missing.length &&
    [...recorded].some(
      ([name, baseline]) =>
        name !== requested[0] && failedCount(cards, name) <= baseline,
    )
  )
    return error("上一次附件上传尚未确认，请核对页面状态");

  const toUpload = missing.filter((path) => {
    const name = basename(path);
    if (unconfirmed(cards, name)) return false;
    const baseline = recorded.get(name);
    const failures = failedCount(cards, name);
    if (baseline !== undefined && failures <= baseline) return false;
    return !attempts || attempts.claim(name, failures);
  });
  if (toUpload.length) {
    try {
      await wrapper.locator('input[type="file"]').setInputFiles(toUpload, {
        timeout: 3000,
      });
    } catch {
      return error("页面尚未确认附件，请核对页面状态");
    }
  }
  const deadline = Date.now() + (toUpload.length ? 10000 : 1000);
  do {
    const latest = await readCards().catch(() => null);
    if (!latest) return error("页面尚未确认附件，请核对页面状态");
    const remaining = requested.filter((name) => !committed(latest, name));
    if (!remaining.length) return;
    const failedNames = paths
      .filter((path) => {
        const name = basename(path);
        if (!remaining.includes(name)) return false;
        const baseline = toUpload.includes(path)
          ? failedCount(cards, name)
          : recorded.get(name);
        return baseline !== undefined && failedCount(latest, name) > baseline;
      })
      .map((path) => basename(path));
    if (failedNames.length)
      return error("页面提示附件上传失败：" + failedNames.join("、"));
    if (Date.now() >= deadline) {
      const uploading = latest.some(
        (card) =>
          card.state === "pending" &&
          (!card.names.length ||
            remaining.some((name) => card.names.includes(name))),
      );
      return error(
        (uploading ? "附件仍在上传：" : "页面尚未确认附件：") +
          remaining.join("、"),
      );
    }
    await wait(120);
  } while (true);
}
