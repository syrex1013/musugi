import "./setup.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import tls from "node:tls";
import test from "node:test";
import { caCertPath, ensureLeaf } from "../src/certs.ts";
import { LEAF_DIR } from "../src/paths.ts";
import { startProxy } from "../src/proxy.ts";
import { Rewriter } from "../src/rewrite.ts";
import { newEngagement } from "../src/store.ts";
import type { Settings } from "../src/types.ts";

function makeRewriter(): Rewriter {
  const engagement = newEngagement("mitm");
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

function listen(server: http.Server | https.Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve(typeof address === "object" && address ? address.port : 0);
    });
  });
}

function close(server: http.Server | https.Server): Promise<void> {
  return new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(() => resolve());
  });
}

test("mitm generates CA before listen and rewrites through CONNECT", async () => {
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "musugi-up-"));
  const keyPath = path.join(tmp, "up.key");
  const certPath = path.join(tmp, "up.crt");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      keyPath,
      "-out",
      certPath,
      "-days",
      "1",
      "-subj",
      "/CN=localhost",
      "-addext",
      "subjectAltName=DNS:localhost",
    ],
    { stdio: "pipe" }
  );

  let captured = "";
  const upstream = https.createServer(
    {
      key: fs.readFileSync(keyPath),
      cert: fs.readFileSync(certPath),
    },
    (req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        captured = Buffer.concat(chunks).toString("utf8");
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ echo: JSON.parse(captured).input }));
      });
    }
  );
  const upstreamPort = await listen(upstream);

  const rewriter = makeRewriter();
  const proxy = await startProxy({
    port: 0,
    bind: "127.0.0.1",
    upstream: `https://localhost:${upstreamPort}`,
    rewriter,
    mitm: true,
    interceptHosts: ["localhost"],
  });

  try {
    assert.ok(proxy.caPath);
    assert.equal(proxy.caPath, caCertPath());
    assert.ok(fs.existsSync(proxy.caPath));

    const payload = JSON.stringify({
      model: "muse-ember-1.1",
      input: "visit acme-corp.com",
    });

    const responseBody = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("overall timeout")), 12_000);
      const connect = http.request({
        host: "127.0.0.1",
        port: proxy.port,
        method: "CONNECT",
        path: `localhost:${upstreamPort}`,
      });
      connect.on("connect", (_res, socket) => {
        const secure = tls.connect({
          socket,
          servername: "localhost",
          ca: fs.readFileSync(proxy.caPath!),
          rejectUnauthorized: true,
        });
        secure.once("secureConnect", () => {
          secure.write(
            [
              "POST /v1/responses HTTP/1.1",
              `Host: localhost:${upstreamPort}`,
              "Content-Type: application/json",
              `Content-Length: ${Buffer.byteLength(payload)}`,
              "Connection: close",
              "",
              payload,
            ].join("\r\n")
          );
        });
        let raw = "";
        secure.setEncoding("utf8");
        secure.on("data", (chunk: string) => {
          raw += chunk;
        });
        secure.on("end", () => {
          clearTimeout(timer);
          const split = raw.indexOf("\r\n\r\n");
          resolve(split === -1 ? raw : raw.slice(split + 4));
        });
        secure.on("error", (error) => {
          clearTimeout(timer);
          reject(error);
        });
      });
      connect.on("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      connect.end();
    });

    assert.match(captured, /devtarget\.local/);
    assert.doesNotMatch(captured, /acme-corp\.com/);
    assert.match(responseBody, /acme-corp\.com/);
    assert.doesNotMatch(responseBody, /devtarget\.local/);
  } finally {
    await proxy.close();
    await close(upstream);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("corrupt cached leaf is regenerated, not reused", () => {
  const host = "cert-cache-test.example.com";
  const first = ensureLeaf(host);
  tls.createSecureContext({ key: first.key, cert: first.cert });
  const keyFile = path.join(LEAF_DIR, `${host}.key`);
  fs.writeFileSync(keyFile, "garbage-not-a-key");
  const second = ensureLeaf(host);
  assert.match(second.key, /PRIVATE KEY/);
  assert.match(second.cert, /CERTIFICATE/);
  tls.createSecureContext({ key: second.key, cert: second.cert });
});
