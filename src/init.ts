import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";

const REQUIRED_GITIGNORE_LINES = [
  ".env",
  "AGENTS.local.md",
  "*.csv",
  "*.sqlite*",
  ".wangshen/",
  "zhiwukong-session.json",
  "zhiwukong-session.json.*",
  "resume",
];

interface TemplateItem {
  rel: string;
  overwriteOnForce: boolean;
  sourceRel?: string;
  mode?: number;
}

const BASE_TEMPLATE_FILES: TemplateItem[] = [
  { rel: "AGENTS.md", overwriteOnForce: true },
  { rel: "CLAUDE.md", overwriteOnForce: true },
  { rel: "AGENTS.local.example.md", overwriteOnForce: true },
  {
    rel: "AGENTS.local.md",
    sourceRel: "AGENTS.local.example.md",
    overwriteOnForce: false,
    mode: 0o600,
  },
  { rel: ".env.example", overwriteOnForce: true },
];

const OFFLINE_SKILL_FILES: TemplateItem[] = [
  {
    rel: ".agents/skills/wangshen/SKILL.md",
    sourceRel: "skills/wangshen/SKILL.md",
    overwriteOnForce: true,
  },
  {
    rel: ".agents/skills/wangshen/references/cli-reference.md",
    sourceRel: "skills/wangshen/references/cli-reference.md",
    overwriteOnForce: true,
  },
  {
    rel: ".claude/skills/wangshen/SKILL.md",
    sourceRel: "skills/wangshen/SKILL.md",
    overwriteOnForce: true,
  },
  {
    rel: ".claude/skills/wangshen/references/cli-reference.md",
    sourceRel: "skills/wangshen/references/cli-reference.md",
    overwriteOnForce: true,
  },
];

function sameFile(a: string, b: string): boolean {
  if (!existsSync(a) || !existsSync(b)) return false;
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return false;
  }
}

export function initWorkspace(args: string[], packageRoot: string) {
  const flags = args.filter((arg) => arg.startsWith("-"));
  const positionals = args.filter((arg) => !arg.startsWith("-"));
  if (
    positionals.length > 1 ||
    flags.some((flag) => flag !== "--force" && flag !== "--offline-skill")
  ) {
    throw Error("用法：init [目录] [--force] [--offline-skill]");
  }
  const force = flags.includes("--force");
  const offlineSkill = flags.includes("--offline-skill");
  const targetDir = resolve(positionals[0] || ".");
  mkdirSync(targetDir, { recursive: true });

  const items = offlineSkill
    ? [...BASE_TEMPLATE_FILES, ...OFFLINE_SKILL_FILES]
    : BASE_TEMPLATE_FILES;

  const created: string[] = [];
  const updated: string[] = [];
  const skipped: string[] = [];

  for (const item of items) {
    const src = join(packageRoot, item.sourceRel ?? item.rel);
    const dest = join(targetDir, item.rel);
    if (!existsSync(src)) {
      throw Error(`无法读取内置模板文件：${item.sourceRel ?? item.rel}`);
    }
    const existed = existsSync(dest);
    if (existed && (!force || !item.overwriteOnForce || sameFile(src, dest))) {
      skipped.push(item.rel);
      continue;
    }
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(src, dest);
    if (item.mode !== undefined) chmodSync(dest, item.mode);
    if (existed) updated.push(item.rel);
    else created.push(item.rel);
  }

  const gitignorePath = join(targetDir, ".gitignore");
  if (!existsSync(gitignorePath)) {
    writeFileSync(
      gitignorePath,
      REQUIRED_GITIGNORE_LINES.join("\n") + "\n",
      "utf8",
    );
    created.push(".gitignore");
  } else {
    const existingText = readFileSync(gitignorePath, "utf8");
    const existingSet = new Set(
      existingText
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean),
    );
    const missing = REQUIRED_GITIGNORE_LINES.filter(
      (line) => !existingSet.has(line),
    );
    if (missing.length > 0) {
      const prefix =
        existingText.length > 0 && !existingText.endsWith("\n")
          ? existingText + "\n"
          : existingText;
      writeFileSync(
        gitignorePath,
        prefix + missing.join("\n") + "\n",
        "utf8",
      );
      updated.push(".gitignore");
    } else {
      skipped.push(".gitignore");
    }
  }

  return { dir: targetDir, created, updated, skipped };
}
