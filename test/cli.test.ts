import "./setup.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url));

function runCli(
  home: string,
  args: string[]
): { status: number; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync("node", [CLI, ...args], {
      env: { ...process.env, MUSUGI_HOME: home },
      encoding: "utf8",
      timeout: 30_000,
    });
    return { status: 0, stdout, stderr: "" };
  } catch (error) {
    const failed = error as { status?: number; stdout?: Buffer; stderr?: Buffer };
    return {
      status: failed.status ?? 1,
      stdout: failed.stdout?.toString("utf8") ?? "",
      stderr: failed.stderr?.toString("utf8") ?? "",
    };
  }
}

function tempHome(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "musugi-cli-"));
}

test("init --force takes the positional name, not the flag value", () => {
  const home = tempHome();
  const created = runCli(home, ["init", "first"]);
  assert.equal(created.status, 0, created.stderr);
  const replaced = runCli(home, ["init", "--force", "acme"]);
  assert.equal(replaced.status, 0, replaced.stderr);
  const state = JSON.parse(
    fs.readFileSync(path.join(home, "state.json"), "utf8")
  ) as { active: string; engagements: Record<string, unknown> };
  assert.equal(state.active, "acme");
  assert.ok(state.engagements.acme);
});

test("reset --all=false does not delete the config home", () => {
  const home = tempHome();
  fs.mkdirSync(path.join(home, "ca"), { recursive: true });
  fs.writeFileSync(path.join(home, "ca", "ca.pem"), "pem");
  const result = runCli(home, ["reset", "--yes", "--all=false"]);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(fs.existsSync(path.join(home, "ca", "ca.pem")));
});

test("import rejects mappings with null entries", () => {
  const home = tempHome();
  const file = path.join(home, "poison.json");
  fs.writeFileSync(
    file,
    JSON.stringify({
      name: "x1",
      orgFiction: "DEVTARGET",
      mappings: [null],
      scope: [],
    })
  );
  const result = runCli(home, ["init", "seed"]);
  assert.equal(result.status, 0, result.stderr);
  const imported = runCli(home, ["import", file]);
  assert.notEqual(imported.status, 0);
});

test("setup --write --port=0 is refused", () => {
  const home = tempHome();
  const result = runCli(home, ["setup", "--write", "--port=0"]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /--port/);
});

test("setup --write patches Muse settings under XDG_CONFIG_HOME", () => {
  const home = tempHome();
  const xdg = tempHome();
  const stdout = execFileSync("node", [CLI, "setup", "--write", "--port", "18080"], {
    env: { ...process.env, MUSUGI_HOME: home, XDG_CONFIG_HOME: xdg, NO_COLOR: "1" },
    encoding: "utf8",
    timeout: 30_000,
  });
  const museFile = path.join(xdg, "muse", "settings.json");
  assert.ok(fs.existsSync(museFile), stdout);
  const settings = JSON.parse(fs.readFileSync(museFile, "utf8")) as {
    endpoint_transport: { base_url: string };
  };
  assert.equal(settings.endpoint_transport.base_url, "http://127.0.0.1:18080/v1");
});

test("test command emits colored fiction when FORCE_COLOR is set", () => {
  const home = tempHome();
  runCli(home, ["init", "demo", "--domain", "api.acme-corp.com"]);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    MUSUGI_HOME: home,
    FORCE_COLOR: "1",
  };
  delete env.NO_COLOR;
  const stdout = execFileSync(
    "node",
    [CLI, "test", "visit api.acme-corp.com"],
    {
      env,
      encoding: "utf8",
      timeout: 30_000,
    }
  );
  assert.match(stdout, /\u001b\[\d+m/);
  assert.match(stdout, /outbound:/);
});
