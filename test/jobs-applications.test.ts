import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

test("jobs fill links a confirmed task to its listing and filters only that opening", async () => {
  const server = createServer((_request, response) => {
    response
      .writeHead(200, { "content-type": "text/html;charset=utf-8" })
      .end("<h1>申请预览</h1><button>提交申请</button>");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const home = await mkdtemp(join(tmpdir(), "wangshen-jobs-fill-"));
  const fixture = {
    jobId: "first",
    sourceType: "CAMPUS",
    officialPlatformSource: 1,
    jobTitle: "后端开发",
    companyName: "同一公司",
    applyFormUrl: `http://127.0.0.1:${address.port}/shared-form`,
  };
  const fakeFetch = `globalThis.fetch = async (url, init) => {
    const job = ${JSON.stringify(fixture)};
    const body = JSON.parse(init.body);
    let data;
    if (url.endsWith("/getDetail")) {
      if (body.jobId === "no-link") {
        data = { ...job, jobId: "no-link", applyFormUrl: null };
      } else {
        data = { ...job, sourceType: null };
      }
    } else {
      const list = body.pageNo === 1 ? [job] : [job, { ...job, jobId: "second" }];
      data = { list, totalCount: 4, isEndPage: body.pageNo >= 3 };
    }
    return Response.json({code: 200, data});
  }`;
  const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
  const run = async (...args: string[]) =>
    JSON.parse(
      (
        await promisify(execFile)(
          process.execPath,
          [
            "--import",
            "data:text/javascript," + encodeURIComponent(fakeFetch),
            cli,
            ...args,
          ],
          {
            cwd: home,
            env: { ...process.env, WANGSHEN_HOME: home, WANGSHEN_HEADLESS: "1" },
            timeout: 45_000,
          },
        )
      ).stdout,
    );

  let taskId: string | undefined;
  try {
    await writeFile(
      join(home, "zhiwukong-session.json"),
      JSON.stringify({ at: "fixture", userId: 1 }),
    );
    const search = ["jobs", "search", "后端"];
    const listing = (await run(...search)).jobs[0];
    assert.equal(listing.application, null);
    await assert.rejects(run("jobs", "fill", "no-link", "CAMPUS"), /申请链接/);
    await assert.rejects(run("jobs", "fill", "mismatched", "CAMPUS"), /不匹配/);

    const first = await run("jobs", "fill", listing.jobId, listing.sourceType);
    taskId = first.id;
    assert.equal(first.state, "ready_for_review");
    assert.equal(first.application, null);
    await run("close", taskId!);
    await run("applications", "confirm", taskId!);
    assert.equal((await run("resume", taskId!)).closed, true);
    const marked = (await run(...search)).jobs[0];
    assert.equal(marked.application.taskId, taskId);
    assert.equal(marked.application.source, "manual");

    const empty = await run(...search, "--exclude-applied");
    assert.deepEqual(empty.jobs, []);
    assert.equal(empty.totalCount, 4);
    assert.equal(empty.excludedAppliedCount, 1);
    assert.equal(empty.isEndPage, false);

    const scanned = await run(
      "jobs",
      "recommend",
      "--platform",
      "beisen",
      "--scan-pages",
      "2",
      "--exclude-applied",
    );
    assert.deepEqual(
      scanned.jobs.map((item) => item.jobId),
      ["second"],
    );
    assert.equal(scanned.jobs[0].application, null);
    assert.equal(scanned.excludedAppliedCount, 1);
    assert.equal(scanned.matchedCount, 2);
    assert.equal(scanned.upstreamTotalCount, 4);
    assert.equal(scanned.nextPage, 3);
  } finally {
    try {
      if (taskId) await run("close", taskId);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(home, { recursive: true, force: true });
    }
  }
});
