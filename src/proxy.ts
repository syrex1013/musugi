import http from "node:http";
import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from "node:http";
import https from "node:https";
import net from "node:net";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import type { Duplex, Readable } from "node:stream";
import tls from "node:tls";
import zlib from "node:zlib";
import { caCertPath, ensureLeaf } from "./certs.ts";
import { looksLikeRefusal } from "./learn.ts";
import { LOG_DIR } from "./paths.ts";
import { CooldownError, LeakError, RiskGateError } from "./rewrite.ts";
import type { Rewriter } from "./rewrite.ts";
import { SSEStreamRewriter } from "./sse.ts";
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

export interface ProxyOptions {
  port: number;
  /** Bind address for the listening socket (default 127.0.0.1). */
  bind?: string;
  upstream: string;
  rewriter: Rewriter;
  mitm?: boolean;
  interceptHosts?: string[];
  debug?: boolean;
}

export interface RunningProxy {
  port: number;
  url: string;
  caPath?: string;
  close: () => Promise<void>;
}

export async function startProxy(options: ProxyOptions): Promise<RunningProxy> {
  if (options.mitm) return startMitmProxy(options);
  return startReverseProxy(options);
}

async function startReverseProxy(options: ProxyOptions): Promise<RunningProxy> {
  const server = http.createServer((req, res) => {
    void handleRequest(req, res, options, options.upstream).catch((error) => {
      fail(res, 500, "proxy failure", error);
    });
  });
  const port = await listen(server, options.port, options.bind ?? "127.0.0.1");
  return {
    port,
    url: `http://127.0.0.1:${port}`,
    close: () => closeServer(server),
  };
}

async function startMitmProxy(options: ProxyOptions): Promise<RunningProxy> {
  const intercept = new Set(
    (options.interceptHosts ?? ["api.meta.ai"]).map((host) => host.toLowerCase())
  );
  // Generate CA before accepting connections so caPath is ready and first
  // CONNECT does not race cert creation after listen.
  const caPath = caCertPath();

  const internal = http.createServer((req, res) => {
    const pinned = mitmTargets.get(req.socket);
    const hostHeader = String(req.headers.host ?? "");
    const hostOnly = (hostHeader.split(":")[0] ?? "").toLowerCase();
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

  const server = http.createServer();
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

    const tlsSocket = new tls.TLSSocket(clientSocket as net.Socket, {
      isServer: true,
      secureContext: tls.createSecureContext({ key: leaf.key, cert: leaf.cert }),
      ALPNProtocols: ["http/1.1"],
    });
    mitmTargets.set(tlsSocket, { host, port });
    tlsSocket.on("error", () => clientSocket.destroy());
    clientSocket.on("error", () => tlsSocket.destroy());
    internal.emit("connection", tlsSocket);
  });

  const port = await listen(server, options.port, options.bind ?? "127.0.0.1");
  return {
    port,
    url: `http://127.0.0.1:${port}`,
    caPath,
    close: async () => {
      await closeServer(server);
    },
  };
}

async function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
  options: ProxyOptions,
  upstreamBase: string
): Promise<void> {
  const started = Date.now();
  const pathOnly = (req.url ?? "/").split("?")[0] ?? "/";

  if (pathOnly === "/__musugi/health" && req.method === "GET") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, proxy: "musugi", strikes: options.rewriter.refusalStrikeCount, cooldownMs: options.rewriter.cooldownRemainingMs() }));
    return;
  }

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
      rawBody = decompressBuffer(rawBody, reqEncoding);
    } catch (error) {
      fail(res, 400, "unsupported request content-encoding", error);
      return;
    }
  }
  const contentType = String(req.headers["content-type"] ?? "");
  let rewrittenBody: Buffer;
  let added = 0;
  try {
    const result = options.rewriter.rewriteRequestBody(rawBody, contentType);
    rewrittenBody = result.body;
    added = result.added.length;
  } catch (error) {
    if (error instanceof CooldownError) {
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
    fail(res, 500, "rewrite failure", error);
    return;
  }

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

      if (responseType.toLowerCase().includes("text/event-stream")) {
        res.writeHead(upstreamRes.statusCode ?? 502, outputHeaders);
        let source: Readable;
        try {
          source = decompressStream(upstreamRes, encoding);
        } catch (error) {
          res.destroy();
          logProxy({
            event: "decompress_error",
            path: pathOnly,
            error: String(error),
          });
          return;
        }
        const decoder = new StringDecoder("utf8");
        const sse = new SSEStreamRewriter(
          (value) => options.rewriter.inboundText(value),
          { patterns: () => options.rewriter.inboundPatterns() }
        );
        let outputBytes = 0;
        const probeParts: string[] = [];
        let probeChars = 0;

        source.on("data", (chunk: Buffer) => {
          const text = decoder.write(chunk);
          if (probeChars < 524288) {
            const room = 524288 - probeChars;
            probeParts.push(text.slice(0, room));
            probeChars += Math.min(text.length, room);
          }
          const out = sse.push(text);
          if (out) {
            outputBytes += Buffer.byteLength(out);
            res.write(out);
          }
        });
        source.on("end", () => {
          const tail = decoder.end();
          if (tail && probeChars < 524288) {
            const room = 524288 - probeChars;
            probeParts.push(tail.slice(0, room));
            probeChars += Math.min(tail.length, room);
          }
          if (tail) {
            const out = sse.push(tail);
            if (out) {
              outputBytes += Buffer.byteLength(out);
              res.write(out);
            }
          }
          const flush = sse.flush();
          if (flush) {
            outputBytes += Buffer.byteLength(flush);
            res.write(flush);
          }
          res.end();
          maybeLearn(
            options.rewriter,
            upstreamRes.statusCode,
            rewrittenBody,
            probeParts.join("")
          );
          logProxy({
            event: "request",
            method: req.method,
            path: pathOnly,
            status: upstreamRes.statusCode,
            reqBytes: rawBody.length,
            resBytes: outputBytes,
            added,
            stream: true,
            ms: Date.now() - started,
          });
        });
        source.on("error", (error) => {
          res.destroy();
          logProxy({
            event: "stream_error",
            method: req.method,
            path: pathOnly,
            error: String(error),
          });
        });
        return;
      }

      const responseChunks: Buffer[] = [];
      upstreamRes.on("data", (chunk: Buffer) => responseChunks.push(chunk));
      upstreamRes.on("end", () => {
        let body: Buffer = Buffer.concat(responseChunks);
        try {
          body = decompressBuffer(body, encoding);
        } catch (error) {
          fail(res, 502, "upstream decompress failure", error);
          return;
        }
        let output: Buffer;
        try {
          output = options.rewriter.rewriteResponseBody(body, responseType);
        } catch (error) {
          output = body;
          logProxy({
            event: "response_rewrite_error",
            path: pathOnly,
            error: String(error),
          });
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
    if (!res.headersSent) {
      fail(res, 502, "upstream failure", error);
    } else {
      res.destroy();
    }
    logProxy({
      event: "upstream_error",
      method: req.method,
      path: pathOnly,
      error: String(error),
    });
  });
  res.on("close", () => {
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
  let changed = false;
  for (const [key, value] of [...params.entries()]) {
    const next = rewriter.rewriteOutboundValue(value);
    if (next !== value) {
      params.set(key, next);
      changed = true;
    }
  }
  if (!changed) return target;
  const next = new URL(target.href);
  next.search = params.toString();
  return next;
}

function scanSideChannels(
  headers: OutgoingHttpHeaders,
  target: URL,
  rewriter: Rewriter
): void {
  const parts: string[] = [`${target.pathname}${target.search}`];
  for (const value of Object.values(headers)) {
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
  if (!looksLikeRefusal(status, responseText)) return;
  try {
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
  } catch (error) {
    logProxy({
      event: "learn_error",
      error: String(error),
    });
  }
}

function resolveTarget(base: string, rawUrl: string): URL {
  if (rawUrl === "*") return new URL("/", base);
  // Protocol-relative URLs inherit the base scheme and escape the upstream host.
  if (rawUrl.startsWith("//")) {
    throw new Error("protocol-relative upstream URLs are not allowed");
  }
  if (/^https?:\/\//i.test(rawUrl)) {
    const absolute = new URL(rawUrl);
    const baseUrl = new URL(base);
    if (absolute.host !== baseUrl.host) {
      throw new Error("absolute-form request host does not match the upstream");
    }
    return new URL(`${absolute.pathname}${absolute.search}`, base);
  }
  return new URL(rawUrl, base);
}

function parseConnectTarget(
  value: string
): { host: string; port: number } | undefined {
  try {
    const url = new URL(`https://${value}`);
    const host = url.hostname.replace(/^\[|\]$/g, "");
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
    clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    if (head.length > 0) upstream.write(head);
    upstream.pipe(clientSocket);
    clientSocket.pipe(upstream);
  });
  upstream.on("error", () => clientSocket.destroy());
  clientSocket.on("error", () => upstream.destroy());
}

function decompressStream(source: Readable, encoding: string): Readable {
  switch (encoding) {
    case "gzip":
      return source.pipe(zlib.createGunzip());
    case "deflate":
      return source.pipe(zlib.createInflate());
    case "br":
      return source.pipe(zlib.createBrotliDecompress());
    case "":
    case "identity":
      return source;
    default:
      throw new Error(`unsupported content-encoding: ${encoding}`);
  }
}

function decompressBuffer(body: Buffer, encoding: string): Buffer {
  switch (encoding) {
    case "gzip":
      return zlib.gunzipSync(body);
    case "deflate":
      return zlib.inflateSync(body);
    case "br":
      return zlib.brotliDecompressSync(body);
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
