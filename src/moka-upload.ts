import { basename } from "node:path";
import type { Locator } from "playwright";

async function observeUpload(input: Locator) {
  return input
    .evaluate(
      (control) => {
        const item = control.closest('[class*="apply-field-"]');
        if (!item) return null;
        const visible = (node: Element) => node.checkVisibility();
        const rows =
          '[class*="sd-FileList-attachmentFileWrap-"],[class*="sd-FileList-capsuleFileWrap-"]';
        const progress =
          '[role="progressbar"],[aria-busy="true"],[class*="uploading-"],[class*="sd-FileList-attachmentFileProgressBarWrap-"],[class*="sd-Button-loading-"]';
        const failure =
          '[class*="sd-FileList-attachmentFileDescError-"],[class*="sd-FileList-capsuleFileError-"]';
        const hasVisible = (root: Element, selector: string) =>
          [...root.querySelectorAll(selector)].some(visible);
        const names = [
          ...item.querySelectorAll(
            '[class*="fileName-"],[class*="file-name-"],[class*="filename-"],[class*="sd-FileList-attachmentFileName-"],[class*="sd-FileList-capsuleFileName-"],a[download]',
          ),
        ]
          .filter((node) => {
            const row = node.closest(rows);
            return (
              visible(node) &&
              (!row || !hasVisible(row, progress + "," + failure))
            );
          })
          .map((node) =>
            (
              node.getAttribute("download") ||
              node.getAttribute("title") ||
              node.textContent ||
              ""
            ).trim(),
          )
          .filter(Boolean);
        const resumeButton = item.querySelector(".file_upload-btn");
        if (
          control.id === "resumeKey" &&
          resumeButton &&
          visible(resumeButton)
        ) {
          const label = resumeButton.textContent?.trim();
          if (label && /\.[a-z0-9]{1,8}$/i.test(label)) names.push(label);
        }
        const photo = item.querySelector<HTMLImageElement>(
          "img.portrait-upload-avatar.uploaded",
        );
        const photoUploaded =
          !!photo && visible(photo) && /^https?:\/\//i.test(photo.src);
        const pending = hasVisible(item, progress);
        const error =
          [
            ...item.querySelectorAll(
              '[role="alert"],[class*="error-message-"],[class*="errorMessage-"]',
            ),
          ].some(
            (node) =>
              visible(node) &&
              /失败|出错|failed|error/i.test(node.textContent || ""),
          ) || hasVisible(item, failure);
        return { names: [...new Set(names)], pending, error, photoUploaded };
      },
      undefined,
      { timeout: 1000 },
    )
    .catch(() => null);
}

export async function readMokaFileNames(input: Locator) {
  const observed = await observeUpload(input);
  return observed && !observed.pending && !observed.error
    ? observed.photoUploaded
      ? ["已上传照片"]
      : observed.names
    : null;
}

export async function checkMokaUpload(
  input: Locator,
  paths: string[],
  required: boolean,
) {
  const issue = (reason: string) => ({
    reasonCode: "attachment_error" as const,
    reason,
  });
  let observed = await observeUpload(input);
  if (!observed) return issue("无法读取上传栏状态");
  if (observed.pending) return issue("附件正在上传，请稍后复查");
  if (observed.photoUploaded) return null;
  if (!paths.length) {
    if (observed.error) return issue("招聘网站报告附件上传失败");
    if (observed.names.length) return null;
    return required ? issue("请提供必填附件") : issue("请提供附件");
  }
  const requested = paths.map((path) => basename(path));
  if (new Set(requested).size !== requested.length)
    return issue("附件文件名重复");
  const missing = paths.filter(
    (_, index) => !observed!.names.includes(requested[index]),
  );
  if (!missing.length)
    return observed.error ? issue("招聘网站报告附件上传失败") : null;
  if (
    observed.names.length &&
    !(
      (await input
        .getAttribute("multiple", { timeout: 1000 })
        .catch(() => null)) !== null
    )
  )
    return issue("上传栏已有附件，请核对后更换");
  await input.setInputFiles(missing, { timeout: 2000 });
  const deadline = Date.now() + 5000;
  do {
    observed = await observeUpload(input);
    if (!observed) return issue("上传栏已变化，请复查附件");
    if (observed.photoUploaded && !observed.pending && !observed.error)
      return null;
    if (
      !observed.pending &&
      !observed.error &&
      requested.every((name) => observed!.names.includes(name))
    )
      return null;
    if (observed.error && !observed.pending) break;
    await new Promise((resolve) => setTimeout(resolve, 150));
  } while (Date.now() < deadline);
  return issue(
    observed.error ? "招聘网站报告附件上传失败" : "招聘网站尚未确认附件上传",
  );
}
