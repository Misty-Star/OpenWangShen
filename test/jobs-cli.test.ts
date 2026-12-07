import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("CLI discovers Beisen jobs with a local session and exposes details before fill", () => {
  const home = mkdtempSync(join(tmpdir(), "wangshen-discovery-"));
  const fakeFetch = `globalThis.fetch = async url => {
    const job = {jobId:"123", officialPlatformSource:1};
    const data = url.endsWith("/getDetail") ? job : url.endsWith("/aggregate") ? {onlineCount:1} : {list:[job], totalCount:1};
    return Response.json({code:200,data});
  }`;
  const run = (...args: string[]) =>
    JSON.parse(
      execFileSync(
        process.execPath,
        [
          "--import",
          "data:text/javascript," + encodeURIComponent(fakeFetch),
          "src/cli.ts",
          ...args,
        ],
        {
          env: { ...process.env, WANGSHEN_HOME: home },
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
        },
      ),
    );
  try {
    writeFileSync(
      join(home, "zhiwukong-session.json"),
      JSON.stringify({ at: "fixture", userId: 1 }),
    );
    assert.equal(
      run("jobs", "search", "后端", "--platform", "beisen").matchedCount,
      1,
    );
    assert.equal(run("jobs", "recommend").jobs[0].jobId, "123");
    assert.equal(run("jobs", "detail", "123").jobId, "123");
    assert.equal(run("jobs", "filters").onlineCount, 1);
    assert.equal(run("jobs", "logout").state, "logged_out");
    assert.throws(() => run("jobs", "recommend"), /Command failed/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
