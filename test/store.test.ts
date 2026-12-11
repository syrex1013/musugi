import "./setup.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  activeEngagement,
  loadState,
  saveState,
} from "../src/store.ts";
import type { Mapping } from "../src/types.ts";

function tempStateFile(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "musugi-store-"));
  return path.join(dir, "state.json");
}

function mapping(real: string): Mapping {
  return {
    kind: "domain",
    real,
    fiction: "devtarget.local",
    createdAt: "2026-01-01T00:00:00.000Z",
  };
}

test("loadState defaults missing settings and engagement fields", () => {
  const file = tempStateFile();
  fs.writeFileSync(
    file,
    JSON.stringify({
      version: 1,
      active: "default",
      engagements: {
        default: {
          name: "default",
          createdAt: "x",
          orgFiction: "DEVTARGET",
        },
      },
    })
  );
  const state = loadState(file);
  assert.equal(state.settings.failClosed, true);
  assert.equal(state.settings.terminologyProfile, "strict");
  assert.equal(state.settings.autoDetect, true);
  assert.deepEqual(activeEngagement(state).mappings, []);
  assert.deepEqual(activeEngagement(state).scope, []);
});

test("loadState rejects null engagements with a controlled error", () => {
  const file = tempStateFile();
  fs.writeFileSync(file, JSON.stringify({ version: 1, engagements: null }));
  assert.throws(() => loadState(file), /no engagements/);
});

test("stale snapshot save unions concurrent mappings instead of losing them", () => {
  const file = tempStateFile();
  const first = loadState(file);
  saveState(first, file);
  const stale = loadState(file);
  const fresh = loadState(file);
  activeEngagement(fresh).mappings.push(mapping("fresh.example.com"));
  saveState(fresh, file);
  activeEngagement(stale).mappings.push(mapping("stale.example.com"));
  saveState(stale, file);
  const reloaded = loadState(file);
  const reals = activeEngagement(reloaded).mappings.map((entry) => entry.real);
  assert.ok(reals.includes("fresh.example.com"));
  assert.ok(reals.includes("stale.example.com"));
});
