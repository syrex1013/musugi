import "./setup.ts";
import assert from "node:assert/strict";
import test from "node:test";
import {
  detectEntities,
  extractHosts,
  isIgnoredHost,
  registrableDomain,
} from "../src/detect.ts";
import { DEFAULT_IGNORE_DOMAINS } from "../src/paths.ts";

const opts = {
  ignoreDomains: DEFAULT_IGNORE_DOMAINS,
  scope: [],
  homeDir: "/Users/adrian",
  workspaceRoot: "/Users/adrian/Projects/Musugi",
  autoDetect: true,
};

test("extractHosts finds real hosts and skips file extensions", () => {
  const hosts = extractHosts(
    "https://api.acme-corp.com:8443/x and deploy.sh and node.js"
  );
  assert.ok(hosts.includes("api.acme-corp.com"));
  assert.ok(!hosts.includes("deploy.sh"));
  assert.ok(!hosts.includes("node.js"));
});

test("dotted property access is not treated as a hostname", () => {
  const hosts = extractHosts(
    "user.email user.name user.id req.body data.item foo.bar node.js"
  );
  assert.deepEqual(hosts, []);
});

test("ordinary domains and subdomains still match", () => {
  const hosts = extractHosts("acme.io api.acme-corp.com www.example.net");
  assert.ok(hosts.includes("acme.io"));
  assert.ok(hosts.includes("api.acme-corp.com"));
});

test("ignored hostnames are dropped during detection", () => {
  const found = detectEntities("see socket.io and acme-corp.com", opts);
  assert.ok(!found.some((entity) => entity.value === "socket.io"));
  assert.ok(found.some((entity) => entity.value === "acme-corp.com"));
});

test("registrableDomain handles two-level suffixes", () => {
  assert.equal(registrableDomain("api.acme.co.uk"), "acme.co.uk");
  assert.equal(registrableDomain("acme.com"), "acme.com");
});

test("ignored domains are skipped unless explicitly in scope", () => {
  assert.equal(isIgnoredHost("github.com", DEFAULT_IGNORE_DOMAINS), true);
  assert.equal(isIgnoredHost("api.github.com", DEFAULT_IGNORE_DOMAINS), true);
  const found = detectEntities("see github.com and acme-corp.com", opts);
  assert.ok(found.some((entity) => entity.value === "acme-corp.com"));
  assert.ok(!found.some((entity) => entity.value === "github.com"));
});

test("detects domains, emails, IPs, secrets, and workspace paths", () => {
  const text = [
    "email alice@acme-corp.com",
    "host 10.20.30.40",
    "key AKIAABCDEFGHIJKLMNOP",
    "path /Users/adrian/Projects/Musugi/src/cli.ts",
  ].join("\n");
  const found = detectEntities(text, opts);
  const values = new Set(found.map((entity) => `${entity.kind}:${entity.value}`));
  assert.ok(values.has("email:alice@acme-corp.com"));
  assert.ok(values.has("ip:10.20.30.40"));
  assert.ok(values.has("secret:AKIAABCDEFGHIJKLMNOP"));
  assert.ok(values.has("path:/Users/adrian/Projects/Musugi"));
});

test("IPv4 matches at the end of a sentence", () => {
  const found = detectEntities("contact 10.9.8.7. then stop", opts);
  assert.ok(found.some((entity) => entity.kind === "ip" && entity.value === "10.9.8.7"));
});

test("does not map loopback or fiction values", () => {
  const found = detectEntities(
    "127.0.0.1 devtarget.local 127.0.0.9",
    opts
  );
  assert.equal(found.length, 0);
});

test("ccTLD hosts are detected", () => {
  assert.ok(extractHosts("visit target.co.uk now").includes("target.co.uk"));
  assert.ok(extractHosts("visit target.de now").includes("target.de"));
  const found = detectEntities("visit api.target.co.uk now", opts);
  assert.ok(found.some((entity) => entity.value === "api.target.co.uk"));
});

test("sentence-final domain is detected", () => {
  assert.ok(extractHosts("The target is evil.com.").includes("evil.com"));
  assert.ok(extractHosts("visit evil.com. Next sentence.").includes("evil.com"));
});

test("echoed /dev/pathN fiction is not re-detected as a real path", () => {
  const found = detectEntities("cd /dev/path1 then work", opts);
  assert.ok(!found.some((entity) => entity.value === "/dev/path1"));
});
