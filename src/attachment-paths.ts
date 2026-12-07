import { realpathSync, statSync } from "node:fs";
import { basename, extname, isAbsolute } from "node:path";
import { norm } from "./fields.ts";
import type { Store } from "./store.ts";

export type AttachmentRole = "resume" | "photo";

export function isAttachmentRole(role: string): role is AttachmentRole {
  return role === "resume" || role === "photo";
}

const attachmentMimes: Record<string, string> = {
  ".pdf": "application/pdf",
  ".doc": "application/msword",
  ".docx":
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".txt": "text/plain",
  ".zip": "application/zip",
};

export function attachmentMatchesAccept(path: string, accept = "") {
  const allowed = accept
    .toLowerCase()
    .split(",")
    .map((type) => type.trim())
    .filter(Boolean);
  if (!allowed.length) return true;
  const extension = extname(path).toLowerCase();
  const mime = attachmentMimes[extension];
  return allowed.some(
    (type) =>
      type === extension ||
      type === mime ||
      type === "*/*" ||
      (type.endsWith("/*") && mime?.startsWith(type.slice(0, -1))),
  );
}

export function validatedAttachmentPaths(
  s: Store,
  value: unknown,
  multiple: boolean,
): string[] {
  if (Array.isArray(value) && !multiple)
    throw Error("单文件控件只接受一个绝对路径");
  const paths = Array.isArray(value) ? value : [value];
  if (!paths.length) throw Error("附件路径列表不能为空");
  const registered = s.db.prepare("select 1 from files where path=?");
  const result = new Set<string>();
  for (const path of paths) {
    if (typeof path !== "string" || !isAbsolute(path))
      throw Error("附件需要绝对路径");
    let canonical: string;
    try {
      canonical = realpathSync(path);
    } catch {
      throw Error("附件路径不可访问");
    }
    if (!registered.get(canonical) || !statSync(canonical).isFile())
      throw Error("附件必须是已登记的普通文件");
    if (result.has(canonical)) throw Error("附件路径重复");
    result.add(canonical);
  }
  return [...result];
}

function accessibleFile(path: string): string | null {
  try {
    const canonical = realpathSync(path);
    return statSync(canonical).isFile() ? canonical : null;
  } catch {
    return null;
  }
}

export function registerAttachment(
  s: Store,
  rawPath: string,
  role?: AttachmentRole,
) {
  const canonical = realpathSync(rawPath);
  if (!statSync(canonical).isFile()) throw Error("附件必须是普通文件");
  s.db.prepare("insert or ignore into files values(?)").run(canonical);
  if (role) {
    s.db
      .prepare(
        "insert or replace into default_attachments(role,path) values(?,?)",
      )
      .run(role, canonical);
  }
  return {
    registered: true,
    path: canonical,
    ...(role && { defaultRole: role }),
  };
}

export function listAttachments(s: Store) {
  const files = s.db
    .prepare("select path from files order by rowid")
    .all()
    .map((row) => String(row.path));
  const defaults: Record<AttachmentRole, string | null> = {
    resume: null,
    photo: null,
  };
  for (const row of s.db
    .prepare("select role,path from default_attachments")
    .all()) {
    const role = String(row.role);
    if (isAttachmentRole(role)) defaults[role] = String(row.path);
  }
  return { files, defaults };
}

export function fieldAttachmentRole(
  section: string,
  labelText: string,
): AttachmentRole | null {
  const name = norm(labelText);
  const sec = norm(section);
  if (
    /^(?:个人)?简历(?:附件|文件|上传)?$|^上传(?:个人)?简历$|^简历pdf$/.test(
      name,
    ) ||
    (name === "上传文件" && /^(?:个人)?简历(?:附件)?$|^上传简历$/.test(sec))
  ) {
    return "resume";
  }
  if (
    /^(?:个人)?(?:证件照|免冠照|一寸照|二寸照|近期照片|头像|照片|形象照)$/.test(
      name,
    )
  ) {
    return "photo";
  }
  return null;
}

export function resolveDefaultAttachment(
  s: Store,
  section: string,
  labelText: string,
  accept = "",
): string | undefined {
  const role = fieldAttachmentRole(section, labelText);
  if (!role) return undefined;
  const registeredSet = new Set(
    s.db
      .prepare("select path from files")
      .all()
      .map((r) => String(r.path)),
  );
  const explicit = s.db
    .prepare("select path from default_attachments where role=?")
    .get(role);
  if (explicit) {
    const p = accessibleFile(String(explicit.path));
    if (p && registeredSet.has(p) && attachmentMatchesAccept(p, accept))
      return p;
    return undefined;
  }
  const available = [...registeredSet]
    .map(accessibleFile)
    .filter(
      (p): p is string => p !== null && attachmentMatchesAccept(p, accept),
    );
  if (role === "resume") {
    const resumes = available.filter(
      (p) =>
        /\.(?:pdf|docx?)$/i.test(p) &&
        /(?:^|[/_.-])(?:resume|cv|简历)(?:[/_.-]|\.[^.]+$)/i.test(basename(p)),
    );
    return resumes.length === 1 ? resumes[0] : undefined;
  }
  const photos = available.filter((p) => /\.(?:jpe?g|png|webp)$/i.test(p));
  if (photos.length === 1) return photos[0];
  const namedPhotos = photos.filter((p) =>
    /(?:^|[/_.-])(?:avatar|photo|portrait|headshot|证件照|免冠照|照片|头像)(?:[/_.-]|\.[^.]+$)/i.test(
      basename(p),
    ),
  );
  return namedPhotos.length === 1 ? namedPhotos[0] : undefined;
}
