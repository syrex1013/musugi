import fs from "node:fs";
import { DEFAULT_IGNORE_DOMAINS, STATE_FILE } from "./paths.ts";
import { nowIso, writeJsonPrivate } from "./util.ts";
import type { Engagement, State } from "./types.ts";

export function defaultState(): State {
  const createdAt = nowIso();
  return {
    version: 1,
    active: "default",
    settings: {
      terminologyProfile: "strict",
      failClosed: true,
      autoDetect: true,
      ignoreDomains: [...DEFAULT_IGNORE_DOMAINS],
      learnEnabled: true,
      learnAutoPromote: true,
      learnPromoteScore: 1,
    },
    engagements: {
      default: {
        name: "default",
        createdAt,
        orgFiction: "DEVTARGET",
        scope: [],
        mappings: [],
        learned: [],
      },
    },
  };
}

export function newEngagement(name: string, orgFiction = "DEVTARGET"): Engagement {
  if (!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(name)) {
    throw new Error(
      "engagement name must start with a letter and contain only letters, digits, _ or -"
    );
  }
  if (!/^[A-Za-z][A-Za-z0-9_-]{3,31}$/.test(orgFiction)) {
    throw new Error(
      "org fiction must be 4-32 chars, start with a letter, and contain no whitespace or dots"
    );
  }
  return {
    name,
    createdAt: nowIso(),
    orgFiction,
    scope: [],
    mappings: [],
    learned: [],
  };
}

export function loadState(): State {
  if (!fs.existsSync(STATE_FILE)) return defaultState();
  const raw = fs.readFileSync(STATE_FILE, "utf8");
  let parsed: State;
  try {
    parsed = JSON.parse(raw) as State;
  } catch (error) {
    throw new Error(`state file is not valid JSON: ${STATE_FILE}: ${String(error)}`);
  }
  if (parsed.version !== 1 || typeof parsed.engagements !== "object") {
    throw new Error(`unsupported state file: ${STATE_FILE}`);
  }
  if (!parsed.engagements[parsed.active]) {
    const first = Object.keys(parsed.engagements)[0];
    if (!first) throw new Error(`state file has no engagements: ${STATE_FILE}`);
    parsed.active = first;
  }
  parsed.settings.ignoreDomains ??= [...DEFAULT_IGNORE_DOMAINS];
  parsed.settings.learnEnabled ??= true;
  parsed.settings.learnAutoPromote ??= true;
  parsed.settings.learnPromoteScore ??= 1;
  for (const engagement of Object.values(parsed.engagements)) {
    engagement.learned ??= [];
    engagement.aupStrikes ??= [];
    engagement.aupCooldownUntil ??= 0;
  }
  return parsed;
}

export function saveState(state: State): void {
  writeJsonPrivate(STATE_FILE, state);
}

export function activeEngagement(state: State): Engagement {
  const engagement = state.engagements[state.active];
  if (!engagement) throw new Error(`active engagement not found: ${state.active}`);
  return engagement;
}

export function withState<T>(fn: (state: State) => T): T {
  const state = loadState();
  const result = fn(state);
  saveState(state);
  return result;
}
