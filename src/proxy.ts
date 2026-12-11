import http from "node:http";
import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from "node:http";
import https from "node:https";
import net from "node:net";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { Transform } from "node:stream";
import type { Duplex, Readable } from "node:stream";
import tls from "node:tls";
import zlib from "node:zlib";
import { caCertPath, ensureLeaf } from "./certs.ts";
import { renderDashboardHtml } from "./dashboard.ts";
import { looksLikeRefusal } from "./learn.ts";
import { LOG_DIR } from "./paths.ts";
import { CooldownError, LeakError, RiskGateError } from "./rewrite.ts";
import type { Rewriter } from "./rewrite.ts";
import { SSEStreamRewriter } from "./sse.ts";
import {
  ProxyTelemetry,
  summarizeAddedMappings,
  type RewriteReplacement,
} from "./telemetry.ts";
import { appendJsonPrivate, nowIso } from "./util.ts";

const MAX_BODY = 64 * 1024 * 1024;

const DROP_REQUEST_HEADERS = new Set([
  "host",
  "content-length",
  "accept-encoding",
  "content-encoding",
  "connection",
  "transfer-encoding",
  "proxy-connection",
  "proxy-authorization",
  "expect",
]);

const REWRITE_REQUEST_HEADERS = new Set([
  "referer",
  "referrer",
  "origin",
  "x-forwarded-host",
  "x-original-host",
]);

/** CONNECT target pinned onto the TLS socket serving that tunnel. */
const mitmTargets = new WeakMap<object, { host: string; port: number }>();

/** Post-strike serialization gates, keyed by ProxyOptions (no public API change). */
const strikeGates = new WeakMap<object, { tail: Promise<void> }>();

function strikeGateFor(options: ProxyOptions): { tail: Promise<void> } {
  let gate = strikeGates.get(options);
  if (!gate) {
    gate = { tail: Promise.resolve() };
    strikeGates.set(options, gate);
  }
  return gate;
}

async function acquireStrikeSlot(
  options: ProxyOptions,
  rewriter: Rewriter
): Promise<() => void> {
  if (rewriter.refusalStrikeCount === 0) return () => {};
  const gate = strikeGateFor(options);
  const { promise, resolve } = Promise.withResolvers<void>();
  const prev = gate.tail;
  gate.tail = prev.then(() => promise);
  await prev;
  return resolve;
}

export interface ProxyOptions {
  port: number;
  /** Bind address for the listening socket (default 127.0.0.1). */
  bind?: string;
  upstream: string;
  rewriter: Rewriter;
  mitm?: boolean;
  interceptHosts?: string[];
  debug?: boolean;
  telemetry?: ProxyTelemetry;
}

export interface RunningProxy {
  port: number;
  url: string;
  dashboardUrl: string;
  telemetry: ProxyTelemetry;
  caPath?: string;
  close: () => Promise<void>;
}

export async function startProxy(options: ProxyOptions): Promise<RunningProxy> {
  const withTelemetry: ProxyOptions & { telemetry: ProxyTelemetry } = {
    ...options,
    telemetry: options.telemetry ?? new ProxyTelemetry(),
  };
  if (withTelemetry.mitm) return startMitmProxy(withTelemetry);
  return startReverseProxy(withTelemetry);
}

async function startReverseProxy(
  options: ProxyOptions & { telemetry: ProxyTelemetry }
): Promise<RunningProxy> {
  const server = http.createServer((req, res) => {
    void handleRequest(req, res, options, options.upstream).catch((error) => {
      fail(res, 500, "proxy failure", error);
    });
  });
  const port = await listen(server, options.port, options.bind ?? "127.0.0.1");
  const url = `http://127.0.0.1:${port}`;
  return {
    port,
    url,
    dashboardUrl: `${url}/__musugi`,
    telemetry: options.telemetry,
    close: () => {
      options.telemetry.closeAll();
      return closeServer(server);
    },
  };
}

async function startMitmProxy(
  options: ProxyOptions & { telemetry: ProxyTelemetry }
): Promise<RunningProxy> {
  const intercept = new Set(
    (options.interceptHosts ?? ["api.meta.ai"]).map((host) => host.toLowerCase().replace(/\.$/, ""))
  );
  // Generate CA before accepting connections so caPath is ready and first
  // CONNECT does not race cert creation after listen.
  const caPath = caCertPath();

  const internal = http.createServer((req, res) => {
    const pinned = mitmTargets.get(req.socket);
    const hostHeader = String(req.headers.host ?? "");
    const hostOnly = (hostHeader.split(":")[0] ?? "").toLowerCase().replace(/\.$/, "");
    if (pinned && hostOnly && hostOnly !== pinned.host.toLowerCase()) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          error: {
            message: "musugi: Host header does not match CONNECT target",
            type: "musugi_host_mismatch",
          },
        })
      );
      return;
    }
    const authority = pinned
      ? pinned.port === 443
        ? pinned.host
        : `${pinned.host}:${pinned.port}`
      : hostOnly || "api.meta.ai";
    const base = `https://${authority}`;
    void handleRequest(req, res, options, base).catch((error) => {
      fail(res, 500, "proxy failure", error);
    });
  });

  const tlsSockets = new Set<tls.TLSSocket>();
  const server = http.createServer((req, res) => {
    const pathOnly = (req.url ?? "/").split("?")[0] ?? "/";
    if (handleDashboardRoute(req, res, pathOnly, options)) return;
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { message: "use CONNECT or visit /__musugi" } }));
  });
  server.on("connect", (req, clientSocket, head) => {
    const parsed = parseConnectTarget(req.url ?? "");
    if (!parsed) {
      clientSocket.destroy();
      return;
    }
    const { host, port } = parsed;
    if (!intercept.has(host.toLowerCase())) {
      tunnel(clientSocket, head, host, port);
      return;
    }

    clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    if (head.length > 0) clientSocket.unshift(head);

    let leaf;
    try {
      leaf = ensureLeaf(host);
    } catch (error) {
      logProxy({
        event: "mitm_cert_failed",
        host,
        error: String(error),
      });
      clientSocket.destroy();
      return;
    }

    let tlsSocket: tls.TLSSocket;
    try {
      tlsSocket = new tls.TLSSocket(clientSocket as net.Socket, {
        isServer: true,
        secureContext: tls.createSecureContext({ key: leaf.key, cert: leaf.cert }),
        ALPNProtocols: ["http/1.1"],
      });
    } catch (error) {
      logProxy({
        event: "mitm_cert_failed",
        host,
        error: String(error),
      });
      clientSocket.destroy();
      return;
    }
    mitmTargets.set(tlsSocket, { host, port });
    tlsSockets.add(tlsSocket);
    tlsSocket.on("error", () => clientSocket.destroy());
    tlsSocket.on("close", () => tlsSockets.delete(tlsSocket));
    clientSocket.on("error", () => tlsSocket.destroy());
    internal.emit("connection", tlsSocket);
  });

  const port = await listen(server, options.port, options.bind ?? "127.0.0.1");
  const url = `http://127.0.0.1:${port}`;
  return {
    port,
    url,
    dashboardUrl: `${url}/__musugi`,
    telemetry: options.telemetry,
    caPath,
    close: async () => {
      options.telemetry.closeAll();
      for (const socket of tlsSockets) socket.destroy();
      await closeServer(server);
    },
  };
}

function handleDashboardRoute(
  req: IncomingMessage,
  res: ServerResponse,
  pathOnly: string,
  options: ProxyOptions & { telemetry: ProxyTelemetry }
): boolean {
  if (pathOnly === "/__musugi/health" && req.method === "GET") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        ok: true,
        proxy: "musugi",
        strikes: options.rewriter.refusalStrikeCount,
        cooldownMs: options.rewriter.cooldownRemainingMs(),
      })
    );
    return true;
  }
  if ((pathOnly === "/__musugi" || pathOnly === "/__musugi/") && req.method === "GET") {
    res.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
    });
    res.end(renderDashboardHtml());
    return true;
  }
  if (pathOnly === "/__musugi/api/state" && req.method === "GET") {
    const snap = options.rewriter.snapshot();
    res.writeHead(200, {
      "content-type": "application/json",
      "cache-control": "no-store",
    });
    res.end(
      JSON.stringify({
        stats: options.telemetry.stats(),
        meta: {
          engagement: snap.engagement,
          orgFiction: snap.orgFiction,
          settings: snap.settings,
          strikes: snap.strikes,
          cooldownMs: snap.cooldownMs,
        },
        mappings: snap.mappings,
        learned: snap.learned,
        events: options.telemetry.recentEvents(),
      })
    );
    return true;
  }
  if (pathOnly === "/__musugi/api/events" && req.method === "GET") {
    options.telemetry.subscribe(res);
    return true;
  }
  if (pathOnly === "/__musugi/api/clear" && req.method === "POST") {
    options.telemetry.clearEvents();
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
    return true;
  }
  return false;
}

async function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
  options: ProxyOptions & { telemetry: ProxyTelemetry },
  upstreamBase: string
): Promise<void> {
  const started = Date.now();
  const pathOnly = (req.url ?? "/").split("?")[0] ?? "/";

  if (handleDashboardRoute(req, res, pathOnly, options)) return;

  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > MAX_BODY) {
      res.writeHead(413, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          error: { message: "request body too large", type: "musugi_too_large" },
        })
      );
      req.destroy();
      return;
    }
    chunks.push(buffer);
  }

  let rawBody: Buffer = Buffer.concat(chunks);
  const reqEncoding = String(req.headers["content-encoding"] ?? "").toLowerCase();
  if (reqEncoding && reqEncoding !== "identity") {
    try {
      rawBody = decompressBuffer(rawBody, reqEncoding, MAX_BODY);
    } catch (error) {
      if (error instanceof RangeError || /too large|out of range/i.test(String(error))) {
        fail(res, 413, "request body too large after decompression", error);
      } else {
        fail(res, 400, "unsupported request content-encoding", error);
      }
      return;
    }
  }
  const contentType = String(req.headers["content-type"] ?? "");
  let rewrittenBody: Buffer;
  let added = 0;
  let addedMappings: Array<{ kind: import("./types.ts").Kind; real: string; fiction: string }> = [];
  let replacements: RewriteReplacement[] = [];
  let beforePreview: string | undefined;
  let afterPreview: string | undefined;
  try {
    const result = options.rewriter.rewriteRequestBody(rawBody, contentType);
    rewrittenBody = result.body;
    added = result.added.length;
    addedMappings = summarizeAddedMappings(result.added);
    replacements = result.replacements ?? [];
    beforePreview = result.beforePreview;
    afterPreview = result.afterPreview;
  } catch (error) {
    if (error instanceof CooldownError) {
      options.telemetry.record({
        method: req.method ?? "GET",
        path: pathOnly,
        status: 429,
        outcome: "blocked_cooldown",
        ms: Date.now() - started,
        stream: false,
        reqBytes: rawBody.length,
        resBytes: 0,
        addedMappings: [],
        replacements: [],
        blockReason: `AUP cooldown active (${Math.ceil(error.retryAfterMs / 1000)}s remaining)`,
      });
      logProxy({
        event: "cooldown_refused",
        method: req.method,
        path: pathOnly,
        retryAfterMs: error.retryAfterMs,
      });
      res.writeHead(429, {
        "content-type": "application/json",
        "retry-after": String(Math.ceil(error.retryAfterMs / 1000)),
      });
      res.end(
        JSON.stringify({
          error: {
            message:
              "musugi AUP cooldown: repeated provider refusals, retry later",
            type: "musugi_aup_cooldown",
            retry_after_ms: error.retryAfterMs,
          },
        })
      );
      return;
    }
    if (error instanceof RiskGateError) {
      options.telemetry.record({
        method: req.method ?? "GET",
        path: pathOnly,
        status: 400,
        outcome: "blocked_riskgate",
        ms: Date.now() - started,
        stream: false,
        reqBytes: rawBody.length,
        resBytes: 0,
        addedMappings: [],
        replacements: [],
        blockReason: "Residual policy-triggering content refused by local risk gate",
        patterns: error.patterns,
      });
      logProxy({
        event: "riskgate_refused",
        method: req.method,
        path: pathOnly,
        patterns: error.patterns,
      });
      res.writeHead(400, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          error: {
            message:
              "musugi refused this request: residual policy-triggering content survived rewriting; rephrase without hotspot terms",
            type: "musugi_aup_riskgate",
            patterns: error.patterns,
          },
        })
      );
      return;
    }
    if (error instanceof LeakError) {
      options.telemetry.record({
        method: req.method ?? "GET",
        path: pathOnly,
        status: 400,
        outcome: "blocked_leak",
        ms: Date.now() - started,
        stream: false,
        reqBytes: rawBody.length,
        resBytes: 0,
        addedMappings: [],
        replacements: [],
        blockReason: "Mapped target data survived outbound rewriting",
        leaks: error.leaks,
      });
      logProxy({
        event: "leak_refused",
        method: req.method,
        path: pathOnly,
        leaks: error.leaks.map((leak) => leak.kind),
      });
      res.writeHead(400, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          error: {
            message:
              "musugi refused this request: target data survived rewriting",
            type: "musugi_leak",
          },
        })
      );
      return;
    }
    fail(res, 500, "rewrite failure", error);
    return;
  }

  let target: URL;
  try {
    target = resolveTarget(upstreamBase, req.url ?? "/");
  } catch (error) {
    fail(res, 400, "invalid upstream target", error);
    return;
  }

  const headers: OutgoingHttpHeaders = {};
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    if (DROP_REQUEST_HEADERS.has(key)) continue;
    headers[key] = value;
  }
  headers.host = target.host;
  headers["content-length"] = String(rewrittenBody.length);

  try {
    rewriteHeaders(headers, options.rewriter);
    target = rewriteTargetQuery(target, options.rewriter);
    options.rewriter.assertPathnameClean(target.pathname);
    scanSideChannels(headers, target, options.rewriter);
  } catch (error) {
    if (error instanceof LeakError) {
      logProxy({
        event: "leak_refused",
        method: req.method,
        path: pathOnly,
        leaks: error.leaks.map((leak) => leak.kind),
        channel: "headers_or_query",
      });
      res.writeHead(400, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          error: {
            message:
              "musugi refused this request: target data survived rewriting",
            type: "musugi_leak",
          },
        })
      );
      return;
    }
    if (error instanceof RiskGateError) {
      logProxy({
        event: "riskgate_refused",
        method: req.method,
        path: pathOnly,
        patterns: error.patterns,
        channel: "headers_or_query",
      });
      res.writeHead(400, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          error: {
            message:
              "musugi refused this request: residual policy-triggering content survived rewriting; rephrase without hotspot terms",
            type: "musugi_aup_riskgate",
            patterns: error.patterns,
          },
        })
      );
      return;
    }
    fail(res, 500, "rewrite failure", error);
    return;
  }

  // After the first refusal strike, serialize upstream dispatches so a
  // parallel burst cannot stack strikes before the breaker trips.
  const releaseSlot = await acquireStrikeSlot(options, options.rewriter);
  let slotReleased = false;
  const releaseOnce = (): void => {
    if (slotReleased) return;
    slotReleased = true;
    releaseSlot();
  };

  const isHttps = target.protocol === "https:";
  const transport = isHttps ? https : http;
  const upstreamReq = transport.request(
    {
      protocol: target.protocol,
      hostname: target.hostname.replace(/^\[|\]$/g, ""),
      port: target.port || (isHttps ? 443 : 80),
      method: req.method,
      path: `${target.pathname}${target.search}`,
      headers,
    },
    (upstreamRes) => {
      const responseType = String(upstreamRes.headers["content-type"] ?? "");
      const encoding = String(
        upstreamRes.headers["content-encoding"] ?? ""
      ).toLowerCase();
      const outputHeaders: OutgoingHttpHeaders = {};
      for (const [key, value] of Object.entries(upstreamRes.headers)) {
        if (value === undefined) continue;
        if (
          [
            "content-length",
            "transfer-encoding",
            "content-encoding",
            "connection",
          ].includes(key)
        ) {
          continue;
        }
        outputHeaders[key] = value;
      }
      // Fiction hosts in redirect/link targets must be restored for the client.
      for (const hopHeader of ["location", "link"]) {
        const hopValue = outputHeaders[hopHeader];
        if (typeof hopValue === "string") {
          outputHeaders[hopHeader] = options.rewriter.inboundText(hopValue);
        } else if (Array.isArray(hopValue)) {
          outputHeaders[hopHeader] = hopValue.map((item) =>
            options.rewriter.inboundText(item)
          );
        }
      }
      if (!["", "identity", "gzip", "deflate", "br"].includes(encoding)) {
        releaseOnce();
        fail(
          res,
          502,
          "upstream decompress failure",
          new Error(`unsupported content-encoding: ${encoding}`)
        );
        upstreamRes.destroy();
        return;
      }

      if (responseType.toLowerCase().includes("text/event-stream")) {
        let source: Readable;
        try {
          source = decompressStream(upstreamRes, encoding);
        } catch (error) {
          releaseOnce();
          fail(res, 502, "upstream decompress failure", error);
          return;
        }
        res.writeHead(upstreamRes.statusCode ?? 502, outputHeaders);
        const decoder = new StringDecoder("utf8");
        const sse = new SSEStreamRewriter(
          (value) => options.rewriter.inboundText(value),
          { patterns: () => options.rewriter.inboundPatterns() }
        );
        let outputBytes = 0;
        let probeBuf = "";
        const pushProbe = (text: string): void => {
          probeBuf += text;
          if (probeBuf.length > 1048576) probeBuf = probeBuf.slice(-524288);
        };
        let finished = false;
        const writeOut = (out: string): void => {
          if (!out) return;
          outputBytes += Buffer.byteLength(out);
          if (!res.write(out)) source.pause();
        };
        res.on("drain", () => {
          if (!finished) source.resume();
        });
        const finish = (error?: Error): void => {
          if (finished) return;
          finished = true;
          releaseOnce();
          if (error) {
            source.destroy();
            res.destroy();
          } else {
            const tail = decoder.end();
            pushProbe(tail);
            if (tail) writeOut(sse.push(tail));
            writeOut(sse.flush());
            res.end();
          }
          maybeLearn(
            options.rewriter,
            error ? undefined : upstreamRes.statusCode,
            rewrittenBody,
            probeBuf
          );
          options.telemetry.record({
            method: req.method ?? "GET",
            path: pathOnly,
            status: upstreamRes.statusCode ?? 502,
            outcome: error
              ? "upstream_error"
              : replacements.length > 0 || addedMappings.length > 0
                ? "rewritten"
                : "passthrough",
            ms: Date.now() - started,
            stream: true,
            reqBytes: rawBody.length,
            resBytes: outputBytes,
            addedMappings,
            replacements,
            beforePreview,
            afterPreview,
            ...(error ? { blockReason: String(error) } : {}),
          });
          logProxy({
            event: error ? "stream_error" : "request",
            method: req.method,
            path: pathOnly,
            status: upstreamRes.statusCode,
            reqBytes: rawBody.length,
            resBytes: outputBytes,
            added,
            stream: true,
            ...(error ? { error: String(error) } : {}),
            ms: Date.now() - started,
          });
        };
        source.on("data", (chunk: Buffer) => {
          const text = decoder.write(chunk);
          pushProbe(text);
          writeOut(sse.push(text));
        });
        source.on("end", () => finish());
        source.on("error", (error) => finish(error));
        upstreamRes.on("error", (error) => finish(error));
        return;
      }

      const responseChunks: Buffer[] = [];
      let received = 0;
      let resFailed = false;
      upstreamRes.on("data", (chunk: Buffer) => {
        received += chunk.length;
        if (received > MAX_BODY) {
          resFailed = true;
          upstreamRes.destroy();
          fail(
            res,
            502,
            "upstream response too large",
            new Error("upstream response exceeds size limit")
          );
          return;
        }
        responseChunks.push(chunk);
      });
      upstreamRes.on("error", (error) => {
        releaseOnce();
        if (resFailed || res.writableEnded) return;
        resFailed = true;
        res.destroy();
        logProxy({
          event: "stream_error",
          method: req.method,
          path: pathOnly,
          error: String(error),
        });
      });
      upstreamRes.on("end", () => {
        releaseOnce();
        if (resFailed) return;
        let body: Buffer = Buffer.concat(responseChunks);
        try {
          body = decompressBuffer(body, encoding, MAX_BODY);
        } catch (error) {
          const tooLarge =
            error instanceof RangeError || /too large|out of range/i.test(String(error));
          fail(
            res,
            502,
            tooLarge
              ? "upstream response too large after decompression"
              : "upstream decompress failure",
            error
          );
          return;
        }
        let output: Buffer;
        try {
          output = options.rewriter.rewriteResponseBody(body, responseType);
        } catch (error) {
          // Fail closed: never forward an unrewritten upstream body.
          logProxy({
            event: "response_rewrite_error",
            path: pathOnly,
            error: String(error),
          });
          maybeLearn(
            options.rewriter,
            upstreamRes.statusCode,
            rewrittenBody,
            body.toString("utf8")
          );
          fail(res, 502, "upstream response rewrite failure", error);
          return;
        }
        maybeLearn(
          options.rewriter,
          upstreamRes.statusCode,
          rewrittenBody,
          body.toString("utf8")
        );
        outputHeaders["content-length"] = String(output.length);
        res.writeHead(upstreamRes.statusCode ?? 502, outputHeaders);
        res.end(output);
        options.telemetry.record({
          method: req.method ?? "GET",
          path: pathOnly,
          status: upstreamRes.statusCode ?? 502,
          outcome:
            replacements.length > 0 || addedMappings.length > 0
              ? "rewritten"
              : "passthrough",
          ms: Date.now() - started,
          stream: false,
          reqBytes: rawBody.length,
          resBytes: output.length,
          addedMappings,
          replacements,
          beforePreview,
          afterPreview,
        });
        logProxy({
          event: "request",
          method: req.method,
          path: pathOnly,
          status: upstreamRes.statusCode,
          reqBytes: rawBody.length,
          resBytes: output.length,
          added,
          stream: false,
          ms: Date.now() - started,
        });
      });
    }
  );

  upstreamReq.setTimeout(600_000, () => {
    upstreamReq.destroy(new Error("upstream timeout"));
  });
  upstreamReq.on("error", (error) => {
    releaseOnce();
    if (!res.headersSent) {
      fail(res, 502, "upstream failure", error);
    } else {
      res.destroy();
    }
    options.telemetry.record({
      method: req.method ?? "GET",
      path: pathOnly,
      status: 502,
      outcome: "upstream_error",
      ms: Date.now() - started,
      stream: false,
      reqBytes: rawBody.length,
      resBytes: 0,
      addedMappings,
      replacements,
      blockReason: String(error),
    });
    logProxy({
      event: "upstream_error",
      method: req.method,
      path: pathOnly,
      error: String(error),
    });
  });
  res.on("close", () => {
    releaseOnce();
    if (!res.writableEnded) upstreamReq.destroy();
  });
  upstreamReq.end(rewrittenBody);
}

function rewriteHeaders(
  headers: OutgoingHttpHeaders,
  rewriter: Rewriter
): void {
  for (const key of Object.keys(headers)) {
    if (!REWRITE_REQUEST_HEADERS.has(key.toLowerCase())) continue;
    const value = headers[key];
    if (typeof value === "string") {
      headers[key] = rewriter.rewriteOutboundValue(value);
    } else if (Array.isArray(value)) {
      headers[key] = value.map((item) => rewriter.rewriteOutboundValue(item));
    }
  }
}

function rewriteTargetQuery(target: URL, rewriter: Rewriter): URL {
  if (!target.search) return target;
  const params = new URLSearchParams(target.search);
  const rebuilt = new URLSearchParams();
  let changed = false;
  for (const [key, value] of params.entries()) {
    const nextKey = rewriter.rewriteOutboundValue(key);
    const nextValue = rewriter.rewriteOutboundValue(value);
    if (nextKey !== key || nextValue !== value) changed = true;
    rebuilt.append(nextKey, nextValue);
  }
  if (!changed) return target;
  const next = new URL(target.href);
  next.search = rebuilt.toString();
  return next;
}

function scanSideChannels(
  headers: OutgoingHttpHeaders,
  target: URL,
  rewriter: Rewriter
): void {
  const parts: string[] = [`${target.pathname}${target.search}`];
  for (const [name, value] of Object.entries(headers)) {
    parts.push(name);
    if (typeof value === "string") parts.push(value);
    else if (Array.isArray(value)) parts.push(...value);
  }
  const leaks = rewriter.scanForLeaks(parts.join("\n"));
  if (leaks.length > 0) throw new LeakError(leaks);
}

function maybeLearn(
  rewriter: Rewriter,
  status: number | undefined,
  outbound: Buffer,
  responseText: string
): void {
  try {
    if (looksLikeRefusal(status, responseText)) {
      const hits = rewriter.observeProviderRefusal(
        outbound.toString("utf8"),
        responseText
      );
      if (hits.length > 0) {
        logProxy({
          event: "learn_observe",
          status,
          candidates: hits.length,
          promoted: hits.filter((hit) => hit.promoted).length,
        });
      }
      return;
    }
    // Provider accepted the request: decay candidate scores for terms in it.
    // Undefined status (stream error) never counts as success.
    if (status !== undefined && status < 400) {
      const decayed = rewriter.observeOutboundSuccess(outbound.toString("utf8"));
      if (decayed.length > 0) {
        logProxy({ event: "learn_decay", patterns: decayed.length });
      }
    }
  } catch (error) {
    logProxy({
      event: "learn_error",
      error: String(error),
    });
  }
}

function resolveTarget(base: string, rawUrl: string): URL {
  if (rawUrl === "*") return new URL("/", base);
  const baseUrl = new URL(base);
  // Backslash forms (/\host, \\host, \/host) resolve off-host in WHATWG URL
  // parsing; reject them outright, then assert the resolved host as the
  // backstop for every form.
  const firstSegment = rawUrl.split(/[/?#]/)[0] ?? "";
  if (firstSegment.includes("\\")) {
    throw new Error("backslash upstream URLs are not allowed");
  }
  let resolved: URL;
  if (/^https?:\/\//i.test(rawUrl)) {
    const absolute = new URL(rawUrl);
    if (absolute.host !== baseUrl.host) {
      throw new Error("absolute-form request host does not match the upstream");
    }
    resolved = new URL(`${absolute.pathname}${absolute.search}`, base);
  } else {
    resolved = new URL(rawUrl, base);
  }
  if (resolved.host !== baseUrl.host) {
    throw new Error("upstream URL escapes the configured upstream host");
  }
  return resolved;
}

function parseConnectTarget(
  value: string
): { host: string; port: number } | undefined {
  try {
    const url = new URL(`https://${value}`);
    const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
    if (!host) return undefined;
    return { host, port: Number(url.port || 443) };
  } catch {
    return undefined;
  }
}

function tunnel(
  clientSocket: Duplex,
  head: Buffer,
  host: string,
  port: number
): void {
  const upstream = net.connect(port, host, () => {
    upstream.setTimeout(0);
    clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    if (head.length > 0) upstream.write(head);
    upstream.pipe(clientSocket, { end: false });
    clientSocket.pipe(upstream, { end: false });
  });
  upstream.setTimeout(30_000, () => upstream.destroy(new Error("connect timeout")));
  upstream.on("error", () => clientSocket.destroy());
  upstream.on("end", () => clientSocket.end());
  clientSocket.on("error", () => upstream.destroy());
  clientSocket.on("end", () => upstream.end());
}

function decompressStream(source: Readable, encoding: string): Readable {
  switch (encoding) {
    case "gzip":
      return source.pipe(zlib.createGunzip());
    case "deflate":
      return source.pipe(inflatePeekTransform());
    case "br":
      return source.pipe(zlib.createBrotliDecompress());
    case "":
    case "identity":
      return source;
    default:
      throw new Error(`unsupported content-encoding: ${encoding}`);
  }
}

/** "deflate" is ambiguous: zlib-wrapped or raw. Peek the 2-byte header. */
function inflatePeekTransform(): Transform {
  let inner: zlib.Inflate | zlib.InflateRaw | undefined;
  let buffered = Buffer.alloc(0);
  const peek = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      if (!inner) {
        buffered = Buffer.concat([buffered, chunk]);
        if (buffered.length < 2) {
          callback();
          return;
        }
        const cmf = buffered[0]!;
        const flg = buffered[1]!;
        const isRaw = (cmf & 0x0f) !== 8 || (((cmf << 8) + flg) % 31) !== 0;
        inner = isRaw ? zlib.createInflateRaw() : zlib.createInflate();
        inner.on("data", (data: Buffer) => peek.push(data));
        inner.on("error", (error) => callback(error));
        inner.on("end", () => callback());
        const pending = buffered;
        buffered = Buffer.alloc(0);
        inner.write(pending, callback);
        return;
      }
      inner.write(chunk, callback);
    },
    flush(callback) {
      if (inner) {
        inner.end(callback);
      } else if (buffered.length > 0) {
        callback(new Error("truncated deflate stream"));
      } else {
        callback();
      }
    },
  });
  return peek;
}

function decompressBuffer(
  body: Buffer,
  encoding: string,
  maxOutputLength: number = MAX_BODY
): Buffer {
  const options = { maxOutputLength };
  switch (encoding) {
    case "gzip":
      return zlib.gunzipSync(body, options);
    case "deflate":
      try {
        return zlib.inflateSync(body, options);
      } catch (error) {
        if (error instanceof RangeError) throw error;
        return zlib.inflateRawSync(body, options);
      }
    case "br":
      return zlib.brotliDecompressSync(body, options);
    case "":
    case "identity":
      return body;
    default:
      throw new Error(`unsupported content-encoding: ${encoding}`);
  }
}

function logProxy(entry: Record<string, unknown>): void {
  try {
    appendJsonPrivate(path.join(LOG_DIR, "proxy.jsonl"), {
      t: nowIso(),
      ...entry,
    });
  } catch {
    /* logging must never break the proxy */
  }
}

function fail(
  res: ServerResponse,
  status: number,
  message: string,
  error: unknown
): void {
  logProxy({ event: "error", status, message, error: String(error) });
  if (res.headersSent) {
    res.destroy();
    return;
  }
  res.writeHead(status, { "content-type": "application/json" });
  res.end(
    JSON.stringify({
      error: { message: `musugi: ${message}`, type: "musugi_proxy_error" },
    })
  );
}

function listen(
  server: http.Server,
  port: number,
  host: string
): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error): void => reject(error);
    server.once("error", onError);
    server.listen(port, host, () => {
      server.removeListener("error", onError);
      const address = server.address();
      resolve(typeof address === "object" && address ? address.port : port);
    });
  });
}

function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(() => resolve());
  });
}
