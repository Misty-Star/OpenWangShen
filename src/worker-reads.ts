import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import type { Store } from "./store.ts";

type ReadKind = "preview" | "history" | "submit";
const requestLifetime = 30_000;
const submitLifetime = 45_000;

export function initializeWorkerReads(s: Store) {
  s.db.exec(`create table if not exists worker_reads (
    id text primary key, task text not null, kind text not null,
    account text, expires integer not null, result text
  )`);
  s.db.prepare("delete from worker_reads where expires <= ?").run(Date.now());
}

export async function requestWorkerRead(
  s: Store,
  task: string,
  kind: ReadKind,
  account?: string,
) {
  initializeWorkerReads(s);
  const id = randomUUID();
  const lifetime = kind === "submit" ? submitLifetime : requestLifetime;
  const expires = Date.now() + lifetime;
  s.db
    .prepare(
      "insert into worker_reads(id,task,kind,account,expires) values(?,?,?,?,?)",
    )
    .run(id, task, kind, account ?? null, expires);
  try {
    const query = s.db.prepare("select result from worker_reads where id=?");
    while (Date.now() < expires) {
      const row = query.get(id);
      if (row?.result) {
        const reply = JSON.parse(String(row.result));
        if (reply.error) throw Error(reply.error);
        return reply.value;
      }
      const worker = s.db
        .prepare("select state,result from tasks where id=?")
        .get(task);
      if (
        !worker ||
        worker.state === "closing" ||
        JSON.parse(String(worker.result)).closed
      )
        throw Error("任务窗口已关闭，无法读取实时页面");
      await wait(150);
    }
    throw Error("任务窗口未在 30 秒内应答，请检查窗口或重启旧版本的任务进程");
  } finally {
    s.db.prepare("delete from worker_reads where id=?").run(id);
  }
}

export async function handleWorkerRead(
  s: Store,
  task: string,
  read: (kind: ReadKind, account?: string) => Promise<unknown>,
) {
  const request = s.db
    .prepare(
      "select id,kind,account from worker_reads where task=? and result is null and expires>? order by rowid limit 1",
    )
    .get(task, Date.now());
  if (!request) return;
  let reply;
  try {
    reply = {
      value: await read(
        request.kind as ReadKind,
        request.account === null ? undefined : String(request.account),
      ),
    };
  } catch (error) {
    // Only relay actionable CLI diagnostics. Browser errors may contain entire page fragments.
    const message =
      error instanceof Error &&
      /^(任务|需要|无效|无法|页面|未在)/.test(error.message)
        ? error.message
        : "无法读取任务页面，请检查任务窗口";
    reply = { error: message };
  }
  s.db
    .prepare("update worker_reads set result=? where id=?")
    .run(JSON.stringify(reply), request.id);
}
