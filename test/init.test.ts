import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("wangshen init scaffolds workspace cleanly, bridges CLAUDE.md, supports --offline-skill, and preserves AGENTS.local.md", () => {
  const home = mkdtempSync(join(tmpdir(), "wangshen-init-home-"));
  const workspace = join(
    mkdtempSync(join(tmpdir(), "wangshen-init-ws-")),
    "my-campus-jobs",
  );
  const env = { ...process.env, WANGSHEN_HOME: home };

  // 1. Default init scaffolds workspace files without forcing .agents/.claude skill dirs
  const first = JSON.parse(
    execFileSync(process.execPath, ["src/cli.ts", "init", workspace], {
      encoding: "utf8",
      env,
    }),
  );
  assert.equal(first.dir, workspace);
  assert.deepEqual(first.updated, []);
  assert.deepEqual(first.skipped, []);
  assert.deepEqual(first.created, [
    "AGENTS.md",
    "CLAUDE.md",
    "AGENTS.local.example.md",
    "AGENTS.local.md",
    ".env.example",
    ".gitignore",
  ]);
  assert.equal(
    readFileSync(join(workspace, "CLAUDE.md"), "utf8").trim(),
    "@AGENTS.md",
  );
  assert.equal(existsSync(join(workspace, ".agents")), false);
  assert.equal(existsSync(join(workspace, ".claude")), false);

  const localMode = statSync(join(workspace, "AGENTS.local.md")).mode & 0o777;
  assert.equal(localMode, 0o600);

  // 2. Second run without --force skips all 6 files
  const second = JSON.parse(
    execFileSync(process.execPath, ["src/cli.ts", "init", workspace], {
      encoding: "utf8",
      env,
    }),
  );
  assert.deepEqual(second.created, []);
  assert.deepEqual(second.updated, []);
  assert.equal(second.skipped.length, 6);

  // 3. Customize AGENTS.local.md, stale AGENTS.md, and partial .gitignore; run --force
  writeFileSync(join(workspace, "AGENTS.local.md"), "# My Private Rules\n", "utf8");
  writeFileSync(join(workspace, "AGENTS.md"), "# Old Template\n", "utf8");
  writeFileSync(join(workspace, ".gitignore"), "my-notes/\n.env\n", "utf8");

  const forced = JSON.parse(
    execFileSync(
      process.execPath,
      ["src/cli.ts", "init", workspace, "--force"],
      { encoding: "utf8", env },
    ),
  );
  assert.ok(forced.updated.includes("AGENTS.md"));
  assert.ok(forced.updated.includes(".gitignore"));
  assert.ok(forced.skipped.includes("AGENTS.local.md"));
  assert.equal(
    readFileSync(join(workspace, "AGENTS.local.md"), "utf8"),
    "# My Private Rules\n",
  );
  assert.notEqual(
    readFileSync(join(workspace, "AGENTS.md"), "utf8"),
    "# Old Template\n",
  );
  const gitignore = readFileSync(join(workspace, ".gitignore"), "utf8");
  assert.match(gitignore, /^my-notes\//);
  assert.match(gitignore, /AGENTS\.local\.md/);

  // 4. --offline-skill releases bundled skills into .agents/skills and .claude/skills
  const offline = JSON.parse(
    execFileSync(
      process.execPath,
      ["src/cli.ts", "init", workspace, "--offline-skill"],
      { encoding: "utf8", env },
    ),
  );
  assert.ok(offline.created.includes(".agents/skills/wangshen/SKILL.md"));
  assert.ok(offline.created.includes(".claude/skills/wangshen/SKILL.md"));
  assert.ok(existsSync(join(workspace, ".claude/skills/wangshen/references/cli-reference.md")));

  // 5. Reject invalid flags
  const bad = spawnSync(
    process.execPath,
    ["src/cli.ts", "init", "--unknown"],
    { encoding: "utf8", env },
  );
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /用法：init \[目录\] \[--force\] \[--offline-skill\]/);

  // 6. Verify built dist/cli.mjs Node version guard & runtime execution
  execFileSync("npm", ["run", "build"], { stdio: "ignore" });
  assert.ok(existsSync("dist/cli.mjs"));
  assert.ok(existsSync("dist/main.mjs"));

  const guarded = spawnSync(process.execPath, ["dist/cli.mjs", "--help"], {
    encoding: "utf8",
    env: { ...env, WANGSHEN_MIN_NODE_MAJOR: "99" },
  });
  assert.equal(guarded.status, 1);
  assert.match(guarded.stderr, /需要 Node\.js >= 99\.0\.0/);

  const builtHelp = JSON.parse(
    execFileSync(process.execPath, ["dist/cli.mjs", "--help"], {
      encoding: "utf8",
      env,
    }),
  );
  assert.ok(
    builtHelp.commands.includes("init [dir] [--force] [--offline-skill]"),
  );
});
