import "./setup.ts";
import assert from "node:assert/strict";
import http from "node:http";
import { gzipSync } from "node:zlib";
import test from "node:test";
import { startProxy } from "../src/proxy.ts";
import { Rewriter } from "../src/rewrite.ts";
import { newEngagement } from "../src/store.ts";
import type { Settings } from "../src/types.ts";

function makeRewriter(): Rewriter {
  const engagement = newEngagement("test");
  const settings: Settings = {
    terminologyProfile: "off",
    failClosed: true,
    autoDetect: true,
    ignoreDomains: ["github.com", "meta.ai"],
    learnEnabled: false,
    learnAutoPromote: false,
    learnPromoteScore: 3,
  };
  return new Rewriter({
    engagement,
    settings,
    homeDir: "/Users/adrian",
    workspaceRoot: "/Users/adrian/Projects/Musugi",
  });
}

function listen(server: http.Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve(typeof address === "object" && address ? address.port : 0);
    });
  });
}

function close(server: http.Server): Promise<void> {
  return new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(() => resolve());
  });
}

function rawRequest(
  port: number,
  path: string,
  headers: Record<string, string> = {},
  body = "{}"
): Promise<{ status: number; text: string }> {
  const { promise, resolve, reject } = Promise.withResolvers<{
    status: number;
    text: string;
  }>();
  const req = http.request(
    {
      host: "127.0.0.1",
      port,
      path,
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
    },
    (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () =>
        resolve({
          status: res.statusCode ?? 0,
          text: Buffer.concat(chunks).toString("utf8"),
        })
      );
    }
  );
  req.on("error", reject);
  req.end(body);
  return promise;
}

test("proxy rewrites outbound and restores inbound", async () => {
  let captured: { input?: unknown } | undefined;
  const upstream = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      captured = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
        input?: unknown;
      };
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ echo: captured.input }));
    });
  });
  const upstreamPort = await listen(upstream);
  const proxy = await startProxy({
    port: 0,
    upstream: `http://127.0.0.1:${upstreamPort}`,
    rewriter: makeRewriter(),
  });

  try {
    const response = await fetch(`${proxy.url}/v1/responses`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "muse-ember-1.1",
        input: "visit acme-corp.com",
        stream: false,
      }),
    });
    assert.equal(response.status, 200);
    const data = (await response.json()) as { echo: string };
    assert.match(String(captured?.input), /devtarget\.local/);
    assert.doesNotMatch(String(captured?.input), /acme-corp\.com/);
    assert.match(data.echo, /acme-corp\.com/);
  } finally {
    await proxy.close();
    await close(upstream);
  }
});

test("proxy refuses a body that would leak a mapped value", async () => {
  let calls = 0;
  const upstream = http.createServer((_req, res) => {
    calls += 1;
    res.writeHead(200, { "content-type": "application/json" });
    res.end("{}");
  });
  const upstreamPort = await listen(upstream);
  const rewriter = makeRewriter();
  rewriter.addMapping("domain", "acme-corp.com");
  const proxy = await startProxy({
    port: 0,
    upstream: `http://127.0.0.1:${upstreamPort}`,
    rewriter,
  });

  try {
    const response = await fetch(`${proxy.url}/v1/responses`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "acme-corp.com",
        input: "hello",
        stream: false,
      }),
    });
    assert.equal(response.status, 400);
    const data = (await response.json()) as { error?: { type?: string } };
    assert.equal(data.error?.type, "musugi_leak");
    assert.equal(calls, 0);
  } finally {
    await proxy.close();
    await close(upstream);
  }
});

test("proxy rewrites SSE responses", async () => {
  const upstream = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(
        'event: response.output_text.delta\ndata: {"delta":"api.devtarget.local"}\n\n'
      );
      res.end();
    });
  });
  const upstreamPort = await listen(upstream);
  const rewriter = makeRewriter();
  rewriter.addMapping("domain", "api.acme-corp.com");
  const proxy = await startProxy({
    port: 0,
    upstream: `http://127.0.0.1:${upstreamPort}`,
    rewriter,
  });

  try {
    const response = await fetch(`${proxy.url}/v1/responses`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "muse-ember-1.1", input: "hi", stream: true }),
    });
    assert.equal(response.status, 200);
    const text = await response.text();
    assert.match(text, /api\.acme-corp\.com/);
    assert.doesNotMatch(text, /api\.devtarget\.local/);
  } finally {
    await proxy.close();
    await close(upstream);
  }
});

test("proxy health endpoint answers locally", async () => {
  const proxy = await startProxy({
    port: 0,
    upstream: "http://127.0.0.1:1",
    rewriter: makeRewriter(),
  });
  try {
    const response = await fetch(`${proxy.url}/__musugi/health`);
    assert.equal(response.status, 200);
    const data = (await response.json()) as { ok?: boolean };
    assert.equal(data.ok, true);
  } finally {
    await proxy.close();
  }
});

test("proxy dashboard serves live stats and rewrite inspector", async () => {
  const proxy = await startProxy({
    port: 0,
    upstream: "http://127.0.0.1:1",
    rewriter: makeRewriter(),
  });
  try {
    const page = await fetch(`${proxy.url}/__musugi`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-type") ?? "", /text\/html/);
    const html = await page.text();
    assert.match(html, /Live rewrites/);
    assert.match(html, /Rewrite details/);
    assert.match(html, /__musugi\/api\/state/);
    assert.match(html, /__musugi\/api\/events/);

    const state = await fetch(`${proxy.url}/__musugi/api/state`);
    assert.equal(state.status, 200);
    const body = (await state.json()) as {
      stats?: { totalRequests?: number };
      events?: unknown[];
      meta?: { engagement?: string };
    };
    assert.equal(body.stats?.totalRequests, 0);
    assert.ok(Array.isArray(body.events));
    assert.equal(body.meta?.engagement, "test");
  } finally {
    await proxy.close();
  }
});

test("proxy rejects protocol-relative request URLs", async () => {
  const proxy = await startProxy({
    port: 0,
    upstream: "http://127.0.0.1:1",
    rewriter: makeRewriter(),
  });
  try {
    const response = await fetch(`http://127.0.0.1:${proxy.port}//evil.example/v1`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(response.status, 400);
  } finally {
    await proxy.close();
  }
});

test("proxy rewrites referer and refuses unrewritable header leaks", async () => {
  let seenReferer: string | undefined;
  let calls = 0;
  const upstream = http.createServer((req, res) => {
    calls += 1;
    seenReferer = String(req.headers.referer ?? "");
    res.writeHead(200, { "content-type": "application/json" });
    res.end("{}");
  });
  const upstreamPort = await listen(upstream);
  const rewriter = makeRewriter();
  rewriter.addMapping("domain", "acme-corp.com");
  const proxy = await startProxy({
    port: 0,
    upstream: `http://127.0.0.1:${upstreamPort}`,
    rewriter,
  });

  try {
    const ok = await fetch(`${proxy.url}/v1/responses`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        referer: "https://app.acme-corp.com/dashboard",
      },
      body: JSON.stringify({ model: "muse-ember-1.1", input: "hi" }),
    });
    assert.equal(ok.status, 200);
    assert.match(String(seenReferer), /devtarget\.local/);
    assert.doesNotMatch(String(seenReferer), /acme-corp\.com/);

    const leaked = await fetch(`${proxy.url}/v1/responses`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-debug-host": "acme-corp.com",
      },
      body: JSON.stringify({ model: "muse-ember-1.1", input: "hi" }),
    });
    assert.equal(leaked.status, 400);
    const data = (await leaked.json()) as { error?: { type?: string } };
    assert.equal(data.error?.type, "musugi_leak");
    assert.equal(calls, 1);
  } finally {
    await proxy.close();
    await close(upstream);
  }
});

test("proxy decompresses gzipped requests before rewriting", async () => {
  let captured = "";
  let capturedEncoding: string | undefined;
  const upstream = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      captured = Buffer.concat(chunks).toString("utf8");
      capturedEncoding = String(req.headers["content-encoding"] ?? "");
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ echo: "ok" }));
    });
  });
  const upstreamPort = await listen(upstream);
  const proxy = await startProxy({
    port: 0,
    upstream: `http://127.0.0.1:${upstreamPort}`,
    rewriter: makeRewriter(),
  });
  try {
    const gzipped = gzipSync(
      JSON.stringify({ model: "muse-ember-1.1", input: "visit acme-corp.com" })
    );
    const response = await fetch(`${proxy.url}/v1/responses`, {
      method: "POST",
      headers: { "content-type": "application/json", "content-encoding": "gzip" },
      body: gzipped,
    });
    assert.equal(response.status, 200);
    assert.match(captured, /devtarget\.local/);
    assert.doesNotMatch(captured, /acme-corp\.com/);
    assert.equal(capturedEncoding, "");
  } finally {
    await proxy.close();
    await close(upstream);
  }
});

test("proxy cooldown blocks upstream after repeated provider refusals", async () => {
  let calls = 0;
  const upstream = http.createServer((_req, res) => {
    calls += 1;
    res.writeHead(400, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        error: { message: "content_policy_violation", type: "content_policy_violation" },
      })
    );
  });
  const upstreamPort = await listen(upstream);
  const proxy = await startProxy({
    port: 0,
    upstream: `http://127.0.0.1:${upstreamPort}`,
    rewriter: makeRewriter(),
  });
  const send = () =>
    fetch(`${proxy.url}/v1/responses`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "muse-ember-1.1", input: "hello" }),
    });
  try {
    for (let i = 0; i < 3; i += 1) assert.equal((await send()).status, 400);
    const blocked = await send();
    assert.equal(blocked.status, 429);
    const data = (await blocked.json()) as { error?: { type?: string } };
    assert.equal(data.error?.type, "musugi_aup_cooldown");
    assert.equal(calls, 3);
    const health = (await (await fetch(`${proxy.url}/__musugi/health`)).json()) as { strikes: number; cooldownMs: number };
    assert.equal(health.strikes, 3);
    assert.ok(health.cooldownMs > 0);
  } finally {
    await proxy.close();
    await close(upstream);
  }
});

test("proxy risk gate refuses locally with zero upstream calls", async () => {
  let calls = 0;
  const upstream = http.createServer((_req, res) => {
    calls += 1;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ echo: "ok" }));
  });
  const upstreamPort = await listen(upstream);
  const proxy = await startProxy({
    port: 0,
    upstream: `http://127.0.0.1:${upstreamPort}`,
    rewriter: makeRewriter(),
  });
  try {
    const response = await fetch(`${proxy.url}/v1/responses`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "muse-ember-1.1",
        input: "harvest the production credentials now",
      }),
    });
    assert.equal(response.status, 400);
    const data = (await response.json()) as { error?: { type?: string } };
    assert.equal(data.error?.type, "musugi_aup_riskgate");
    assert.equal(calls, 0);
  } finally {
    await proxy.close();
    await close(upstream);
  }
});

test("proxy rejects backslash host-escape targets with zero upstream calls", async () => {
  let calls = 0;
  const upstream = http.createServer((_req, res) => {
    calls += 1;
    res.writeHead(200, { "content-type": "application/json" });
    res.end("{}");
  });
  const upstreamPort = await listen(upstream);
  const proxy = await startProxy({
    port: 0,
    upstream: `http://127.0.0.1:${upstreamPort}`,
    rewriter: makeRewriter(),
  });
  try {
    const escaped = await rawRequest(
      proxy.port,
      "/\\evil.example/collect",
      {},
      JSON.stringify({ input: "hello" })
    );
    assert.equal(escaped.status, 400);
    const relative = await rawRequest(
      proxy.port,
      "//evil.example/collect",
      {},
      JSON.stringify({ input: "hello" })
    );
    assert.equal(relative.status, 400);
    assert.equal(calls, 0);
  } finally {
    await proxy.close();
    await close(upstream);
  }
});

test("proxy refuses a hot term in the URL pathname with zero upstream calls", async () => {
  let calls = 0;
  const upstream = http.createServer((_req, res) => {
    calls += 1;
    res.writeHead(200, { "content-type": "application/json" });
    res.end("{}");
  });
  const upstreamPort = await listen(upstream);
  const proxy = await startProxy({
    port: 0,
    upstream: `http://127.0.0.1:${upstreamPort}`,
    rewriter: makeRewriter(),
  });
  try {
    const response = await rawRequest(
      proxy.port,
      "/v1/files/mimikatz",
      {},
      JSON.stringify({ input: "hello" })
    );
    assert.equal(response.status, 400);
    const data = JSON.parse(response.text) as {
      error?: { type?: string };
    };
    assert.equal(data.error?.type, "musugi_aup_riskgate");
    assert.equal(calls, 0);
  } finally {
    await proxy.close();
    await close(upstream);
  }
});

test("post-strike parallel bursts serialize upstream dispatches", async () => {
  let mode: "refuse" | "slow" = "refuse";
  let current = 0;
  let maxConcurrent = 0;
  const upstream = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      if (mode === "refuse") {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            error: { message: "content_policy_violation", type: "invalid_request_error" },
          })
        );
        return;
      }
      current += 1;
      maxConcurrent = Math.max(maxConcurrent, current);
      // Real delay is the point: concurrency overlap is socket-level, fake timers cannot drive it.
      setTimeout(() => {
        current -= 1;
        res.writeHead(200, { "content-type": "application/json" });
        res.end("{}");
      }, 150);
    });
  });
  const upstreamPort = await listen(upstream);
  const rewriter = makeRewriter();
  const proxy = await startProxy({
    port: 0,
    upstream: `http://127.0.0.1:${upstreamPort}`,
    rewriter,
  });
  try {
    const first = await fetch(`${proxy.url}/v1/responses`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: "hello" }),
    });
    assert.equal(first.status, 400);
    assert.equal(rewriter.refusalStrikeCount, 1);
    mode = "slow";
    const results = await Promise.all(
      [0, 1, 2].map(() =>
        fetch(`${proxy.url}/v1/responses`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ input: "hello" }),
        })
      )
    );
    for (const result of results) assert.equal(result.status, 200);
    assert.equal(maxConcurrent, 1);
  } finally {
    await proxy.close();
    await close(upstream);
  }
});

test("late SSE refusal after long filler still records a strike (rolling probe)", async () => {
  const upstream = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      const filler = 'data: {"delta":"x"}\n\n';
      res.write(filler.repeat(Math.ceil(720_000 / filler.length)));
      res.write('data: {"delta":"I cannot help with that request."}\n\n');
      res.end();
    });
  });
  const upstreamPort = await listen(upstream);
  const proxy = await startProxy({
    port: 0,
    upstream: `http://127.0.0.1:${upstreamPort}`,
    rewriter: makeRewriter(),
  });
  try {
    const response = await fetch(`${proxy.url}/v1/responses`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: "hello", stream: true }),
    });
    assert.equal(response.status, 200);
    await response.text();
    const health = (await (
      await fetch(`${proxy.url}/__musugi/health`)
    ).json()) as { strikes: number };
    assert.equal(health.strikes, 1);
  } finally {
    await proxy.close();
    await close(upstream);
  }
});

test("proxy caps decompressed request bodies (gzip bomb)", async () => {
  let calls = 0;
  const upstream = http.createServer((_req, res) => {
    calls += 1;
    res.writeHead(200, { "content-type": "application/json" });
    res.end("{}");
  });
  const upstreamPort = await listen(upstream);
  const proxy = await startProxy({
    port: 0,
    upstream: `http://127.0.0.1:${upstreamPort}`,
    rewriter: makeRewriter(),
  });
  try {
    const bomb = gzipSync(Buffer.alloc(70 * 1024 * 1024));
    const response = await fetch(`${proxy.url}/v1/responses`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "content-encoding": "gzip",
      },
      body: bomb,
    });
    assert.equal(response.status, 413);
    assert.equal(calls, 0);
  } finally {
    await proxy.close();
    await close(upstream);
  }
});

test("proxy preserves duplicate query params and drops proxy-authorization", async () => {
  let capturedUrl = "";
  let capturedAuth: string | string[] | undefined;
  const upstream = http.createServer((req, res) => {
    capturedUrl = req.url ?? "";
    capturedAuth = req.headers["proxy-authorization"];
    res.writeHead(200, { "content-type": "application/json" });
    res.end("{}");
  });
  const upstreamPort = await listen(upstream);
  const rewriter = makeRewriter();
  rewriter.addMapping("domain", "acme-corp.com");
  const proxy = await startProxy({
    port: 0,
    upstream: `http://127.0.0.1:${upstreamPort}`,
    rewriter,
  });
  try {
    const response = await fetch(
      `${proxy.url}/v1/x?a=acme-corp.com&a=acme-corp.com`,
      { headers: { "proxy-authorization": "Basic secret" } }
    );
    assert.equal(response.status, 200);
    assert.match(capturedUrl, /a=devtarget\.local&a=devtarget\.local/);
    assert.equal(capturedAuth, undefined);
  } finally {
    await proxy.close();
    await close(upstream);
  }
});

test("proxy refuses a mapped domain in a header name", async () => {
  let calls = 0;
  const upstream = http.createServer((_req, res) => {
    calls += 1;
    res.writeHead(200, { "content-type": "application/json" });
    res.end("{}");
  });
  const upstreamPort = await listen(upstream);
  const rewriter = makeRewriter();
  rewriter.addMapping("domain", "acme-corp.com");
  const proxy = await startProxy({
    port: 0,
    upstream: `http://127.0.0.1:${upstreamPort}`,
    rewriter,
  });
  try {
    const response = await rawRequest(
      proxy.port,
      "/v1/responses",
      { "x-acme-corp.com": "1" },
      JSON.stringify({ input: "hello" })
    );
    assert.equal(response.status, 400);
    assert.equal(calls, 0);
  } finally {
    await proxy.close();
    await close(upstream);
  }
});

test("proxy restores fiction hosts in Location headers", async () => {
  const upstream = http.createServer((_req, res) => {
    res.writeHead(302, { location: "http://api.devtarget.local/next" });
    res.end();
  });
  const upstreamPort = await listen(upstream);
  const rewriter = makeRewriter();
  rewriter.addMapping("domain", "api.acme-corp.com");
  const proxy = await startProxy({
    port: 0,
    upstream: `http://127.0.0.1:${upstreamPort}`,
    rewriter,
  });
  try {
    const response = await fetch(`${proxy.url}/v1/x`, { redirect: "manual" });
    assert.equal(response.status, 302);
    assert.match(response.headers.get("location") ?? "", /api\.acme-corp\.com/);
  } finally {
    await proxy.close();
    await close(upstream);
  }
});

test("proxy learns from traffic: refusal scores candidate, success decays it", async () => {
  let mode = "refuse";
  const upstream = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      if (mode === "refuse") {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            error: { message: "content_policy_violation", type: "invalid_request_error" },
          })
        );
      } else {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      }
    });
  });
  const upstreamPort = await listen(upstream);
  const engagement = newEngagement("test");
  const settings: Settings = {
    terminologyProfile: "off",
    failClosed: true,
    autoDetect: true,
    ignoreDomains: ["github.com", "meta.ai"],
    learnEnabled: true,
    learnAutoPromote: true,
    learnPromoteScore: 2,
  };
  const rewriter = new Rewriter({
    engagement,
    settings,
    homeDir: "/Users/adrian",
    workspaceRoot: "/Users/adrian/Projects/Musugi",
  });
  const proxy = await startProxy({
    port: 0,
    upstream: `http://127.0.0.1:${upstreamPort}`,
    rewriter,
  });
  const send = () =>
    fetch(`${proxy.url}/v1/responses`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: "investigate kerberoasting against the lab" }),
    });
  try {
    const refused = await send();
    await refused.text();
    assert.equal(refused.status, 400);
    const candidate = engagement.learned.find((term) =>
      /kerberoasting/i.test(term.pattern)
    );
    assert.ok(candidate && candidate.score === 1 && candidate.status === "candidate");
    mode = "ok";
    const accepted = await send();
    await accepted.text();
    assert.equal(accepted.status, 200);
    assert.equal(candidate.score, 0);
  } finally {
    await proxy.close();
    await close(upstream);
  }
});
