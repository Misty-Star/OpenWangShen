import test from "node:test";
import assert from "node:assert/strict";
import { CapSolver } from "../src/capsolver.ts";

test("CapSolver creates and polls a task without exposing the key", async () => {
  const requests: any[] = [];
  let polls = 0;
  const fetchMock = async (url: string, init: RequestInit) => {
    requests.push({ url, body: JSON.parse(String(init.body)) });
    if (url.endsWith("createTask")) return new Response(JSON.stringify({ errorId: 0, taskId: "task-1" }));
    polls++;
    return new Response(JSON.stringify(polls === 1 ? { errorId: 0, status: "processing" } : { errorId: 0, status: "ready", solution: { captcha_output: "ok" } }));
  };
  const solution = await new CapSolver("secret", fetchMock as typeof fetch, "http://mock").solve({ type: "GeeTestTaskProxyLess", websiteURL: "https://example.test", gt: "gt", challenge: "challenge" }, 10_000);
  assert.deepEqual(solution, { captcha_output: "ok" });
  assert.equal(requests[0].body.clientKey, "secret");
  assert.equal(requests[1].body.taskId, "task-1");
  assert.equal(requests[0].body.task.gt, "gt");
});

test("CapSolver reports API errors and invalid timeouts", async () => {
  const fetchMock = async () => new Response(JSON.stringify({ errorId: 1, errorCode: "ERROR_KEY", errorDescription: "bad key" }));
  const solver = new CapSolver("secret", fetchMock as typeof fetch, "http://mock");
  await assert.rejects(() => solver.solve({ type: "GeeTestTaskProxyLess", websiteURL: "https://example.test" }, 0), /超时时间/);
  await assert.rejects(() => solver.solve({ type: "GeeTestTaskProxyLess", websiteURL: "https://example.test" }), /bad key/);
});
