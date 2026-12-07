import { strict as assert } from "node:assert";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

const moduleUrl = new URL("../src/sms-inbox.ts", import.meta.url).href;
const phone = "13900000000",
  token = "test-query-token";

async function fixture(
  t,
  handler: (req: IncomingMessage, res: ServerResponse) => void,
) {
  const server = createServer(handler);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const port = (server.address() as { port: number }).port;
  return { url: "http://127.0.0.1:" + port + "/api/codes", phone, token };
}

function record(
  code: string,
  received = Date.now(),
  expires = received + 600000,
) {
  return {
    from: "106",
    code,
    received_at: new Date(received).toISOString(),
    forwarded_at: new Date(received).toISOString(),
    expires_at: new Date(expires).toISOString(),
  };
}

test("authenticated baseline and polls deliver only a single fresh, unexpired code with leading zero", async (t) => {
  const { withSmsCode } = await import(moduleUrl);
  let queries = 0,
    sends = 0;
  const prior = record("8888", Date.now() - 5000);
  const config = await fixture(t, (req, res) => {
    assert.equal(req.method, "GET");
    assert.equal(req.url, "/api/codes");
    assert.equal(req.headers.authorization, "Bearer " + token);
    queries++;
    const rows =
      queries === 1
        ? [prior]
        : [
            prior,
            record("1111", Date.now() - 30000),
            record("2222", Date.now() - 3000, Date.now() - 1),
          ];
    if (queries === 3) rows.push(record("012345"));
    res.end(JSON.stringify(rows));
  });
  const code = await withSmsCode(
    config,
    async () => {
      sends++;
    },
    async (c) => c,
  );
  assert.equal(code, "012345");
  assert.equal(sends, 1);
  assert.equal(queries, 3);
});

test("ambiguous new codes, malformed response, rejected bearer and hung request stop without exposing secrets", async (t) => {
  const { withSmsCode, SmsInboxError } = await import(moduleUrl);
  for (const mode of [
    "ambiguous",
    "malformed",
    "unauthorized",
    "unresponsive",
  ]) {
    let sends = 0;
    const config = await fixture(t, (_req, res) => {
      if (mode === "unresponsive") return;
      if (mode === "unauthorized") res.statusCode = 401;
      res.end(
        mode === "malformed"
          ? "{bad json"
          : JSON.stringify(sends ? [record("012345"), record("444444")] : []),
      );
    });
    await assert.rejects(
      withSmsCode(
        { ...config, signal: AbortSignal.timeout(1000) },
        async () => {
          sends++;
        },
        async () => assert.fail(),
      ),
      (error) => {
        assert.ok(error instanceof SmsInboxError);
        assert.doesNotMatch(
          error.message,
          /012345|444444|13900000000|test-query-token/,
        );
        if (mode === "unauthorized")
          assert.match(error.message, /鉴权|授权|认证/);
        if (mode === "ambiguous") assert.match(error.message, /多个|多条/);
        return true;
      },
    );
    assert.equal(sends, mode === "ambiguous" ? 1 : 0);
  }
});

test("an empty inbox remains cancellable after send", async (t) => {
  const { withSmsCode, SmsInboxError } = await import(moduleUrl);
  const controller = new AbortController();
  let sends = 0;
  const config = await fixture(t, (_req, res) => {
    res.end("[]");
    if (sends) setTimeout(() => controller.abort(), 5);
  });
  await assert.rejects(
    withSmsCode(
      { ...config, signal: controller.signal },
      async () => {
        sends++;
      },
      async () => assert.fail(),
    ),
    SmsInboxError,
  );
  assert.equal(sends, 1);
});

test("separate workers sharing an inbox hold the turn until login confirmation", async (t) => {
  const events: string[] = [],
    rows: ReturnType<typeof record>[] = [];
  const config = await fixture(t, (req, res) => {
    const route = req.url!;
    if (route.startsWith("/send/")) {
      events.push(route);
      rows.unshift(record(route.endsWith("a") ? "012345" : "078910"));
    }
    if (route.startsWith("/login/")) events.push(route);
    res.end(JSON.stringify(rows));
  });
  const cache = await mkdtemp(join(tmpdir(), "wangshen-shared-inbox-"));
  t.after(() => rm(cache, { recursive: true, force: true }));
  const script = `
    const {withSmsCode} = await import(process.argv[1]);
    const config = JSON.parse(process.argv[2]), id = process.argv[3];
    const action = async path => { const r = await fetch(new URL(path,config.url)); await r.text(); };
    await withSmsCode(config, () => action("/send/" + id), async code => {
      await new Promise(r => setTimeout(r, 250));
      await action("/login/" + id + "/" + code);
    });`;
  const run = (id: string) =>
    promisify(execFile)(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        script,
        moduleUrl,
        JSON.stringify(config),
        id,
      ],
      {
        env: {
          ...process.env,
          XDG_CACHE_HOME: cache,
          WANGSHEN_HOME: join(cache, id),
        },
        timeout: 20000,
      },
    );
  await Promise.all([run("a"), run("b")]);
  const first = events[0].endsWith("a") ? "a" : "b";
  const second = first === "a" ? "b" : "a";
  const code = (id) => (id === "a" ? "012345" : "078910");
  assert.deepEqual(events, [
    "/send/" + first,
    "/login/" + first + "/" + code(first),
    "/send/" + second,
    "/login/" + second + "/" + code(second),
  ]);
});

test("a delayed webhook for a previously forwarded SMS cannot win the current login", async (t) => {
  const { withSmsCode } = await import(moduleUrl);
  let sent = false;
  const config = await fixture(t, (_req, res) => {
    const delayed = {
      ...record("001122"),
      forwarded_at: new Date(Date.now() - 10000).toISOString(),
    };
    res.end(JSON.stringify(sent ? [delayed, record("987654")] : []));
  });
  assert.equal(
    await withSmsCode(
      config,
      async () => {
        sent = true;
      },
      async (code) => code,
    ),
    "987654",
  );
});

test("no fresh SMS within 180 seconds returns a timeout and skips login", async (t) => {
  const { withSmsCode, SmsInboxError } = await import(moduleUrl);
  const realNow = Date.now.bind(Date);
  let sent = false;
  const config = await fixture(t, (_req, res) => {
    if (sent) t.mock.method(Date, "now", () => realNow() + 181_000);
    res.end("[]");
  });
  await assert.rejects(
    withSmsCode(
      config,
      async () => {
        sent = true;
      },
      async () => assert.fail(),
    ),
    (error) => error instanceof SmsInboxError && /超时/.test(error.message),
  );
});

test("remote plaintext and credentialed URLs fail before sending an SMS", async () => {
  const { withSmsCode, SmsInboxError } = await import(moduleUrl);
  for (const url of [
    "http://bad.invalid/api/codes",
    "https://token:secret@bad.invalid/api/codes",
  ]) {
    let sent = false;
    await assert.rejects(
      withSmsCode(
        { phone, token, url },
        async () => {
          sent = true;
        },
        async () => assert.fail(),
      ),
      SmsInboxError,
    );
    assert.equal(sent, false);
  }
});
