import "./setup.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  clearProxyRuntime,
  museSettingsPath,
  patchMuseSettings,
  readProxyRuntime,
  reclaimStaleProxyRuntime,
  restoreMuseSettings,
  writeProxyRuntime,
} from "../src/muse.ts";

test("patchMuseSettings writes base_url and restore puts prior value back", () => {
  const xdg = fs.mkdtempSync(path.join(os.tmpdir(), "musugi-muse-"));
  const prev = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = xdg;
  try {
    const file = museSettingsPath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      `${JSON.stringify({ schema_version: 1, endpoint_transport: { base_url: "https://api.meta.ai/v1" } }, null, 2)}\n`
    );

    const patched = patchMuseSettings({
      baseUrl: "http://127.0.0.1:18080/v1",
    });
    const after = JSON.parse(fs.readFileSync(file, "utf8")) as {
      endpoint_transport: { base_url: string };
    };
    assert.equal(after.endpoint_transport.base_url, "http://127.0.0.1:18080/v1");
    assert.equal(patched.previous.baseUrl, "https://api.meta.ai/v1");

    restoreMuseSettings(patched.previous);
    const restored = JSON.parse(fs.readFileSync(file, "utf8")) as {
      endpoint_transport: { base_url: string };
    };
    assert.equal(restored.endpoint_transport.base_url, "https://api.meta.ai/v1");
  } finally {
    if (prev === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = prev;
    fs.rmSync(xdg, { recursive: true, force: true });
  }
});

test("reclaimStaleProxyRuntime restores Muse when pid is dead", () => {
  const xdg = fs.mkdtempSync(path.join(os.tmpdir(), "musugi-muse-"));
  const prev = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = xdg;
  try {
    const file = museSettingsPath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      `${JSON.stringify({ schema_version: 1, endpoint_transport: { base_url: "http://127.0.0.1:18080/v1" } }, null, 2)}\n`
    );

    writeProxyRuntime({
      pid: 1_000_000_007, // almost certainly not running
      port: 18080,
      url: "http://127.0.0.1:18080",
      dashboardUrl: "http://127.0.0.1:18080/__musugi",
      mitm: false,
      muse: {
        file,
        previous: { baseUrl: "https://api.meta.ai/v1" },
      },
    });

    const stale = reclaimStaleProxyRuntime();
    assert.ok(stale);
    assert.equal(readProxyRuntime(), null);
    const restored = JSON.parse(fs.readFileSync(file, "utf8")) as {
      endpoint_transport: { base_url: string };
    };
    assert.equal(restored.endpoint_transport.base_url, "https://api.meta.ai/v1");
  } finally {
    clearProxyRuntime();
    if (prev === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = prev;
    fs.rmSync(xdg, { recursive: true, force: true });
  }
});
