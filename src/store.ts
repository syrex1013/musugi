import fs from "node:fs";
import { DEFAULT_IGNORE_DOMAINS, STATE_FILE } from "./paths.ts";
import { nowIso, writeJsonPrivate } from "./util.ts";
import type { Engagement, LearnedTerm, Mapping, Settings, State } from "./types.ts";

const KIND_OK: Record<string, true> = {
  domain: true,
  subdomain: true,
  ip: true,
  email: true,
  org: true,
  path: true,
  cloud: true,
  account: true,
  secret: true,
  rule: true,
};
function defaultSettings(): Settings {
  return {
    terminologyProfile: "strict",
    failClosed: true,
    autoDetect: true,
    ignoreDomains: [...DEFAULT_IGNORE_DOMAINS],
    learnEnabled: true,
    learnAutoPromote: true,
    learnPromoteScore: 2,
  };
}

export function defaultState(): State {
  return {
    version: 1,
    active: "default",
    settings: defaultSettings(),
    engagements: {
      default: {
        name: "default",
        createdAt: nowIso(),
        orgFiction: "DEVTARGET",
        scope: [],
        mappings: [],
        learned: [],
        aupStrikes: [],
        aupCooldownUntil: 0,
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
    aupStrikes: [],
    aupCooldownUntil: 0,
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === "string");
}

function normalizeSettings(raw: unknown): Settings {
  const fallback = defaultSettings();
  if (!isPlainObject(raw)) return fallback;
  const settings = { ...fallback };
  if (raw.terminologyProfile === "off" || raw.terminologyProfile === "balanced" || raw.terminologyProfile === "strict") {
    settings.terminologyProfile = raw.terminologyProfile;
  }
  if (typeof raw.failClosed === "boolean") settings.failClosed = raw.failClosed;
  if (typeof raw.autoDetect === "boolean") settings.autoDetect = raw.autoDetect;
  if (typeof raw.learnEnabled === "boolean") settings.learnEnabled = raw.learnEnabled;
  if (typeof raw.learnAutoPromote === "boolean") settings.learnAutoPromote = raw.learnAutoPromote;
  if (
    typeof raw.learnPromoteScore === "number" &&
    Number.isInteger(raw.learnPromoteScore) &&
    raw.learnPromoteScore >= 1 &&
    raw.learnPromoteScore <= 99
  ) {
    settings.learnPromoteScore = raw.learnPromoteScore;
  }
  if (Array.isArray(raw.ignoreDomains)) {
    settings.ignoreDomains = stringArray(raw.ignoreDomains);
  }
  return settings;
}

function normalizeMapping(raw: unknown): Mapping | undefined {
  if (!isPlainObject(raw)) return undefined;
  if (typeof raw.kind !== "string" || KIND_OK[raw.kind] !== true) return undefined;
  if (typeof raw.real !== "string" || !raw.real) return undefined;
  if (typeof raw.fiction !== "string" || !raw.fiction) return undefined;
  return {
    kind: raw.kind as Mapping["kind"],
    real: raw.real,
    fiction: raw.fiction,
    createdAt: typeof raw.createdAt === "string" ? raw.createdAt : nowIso(),
  };
}

function normalizeLearned(raw: unknown): LearnedTerm | undefined {
  if (!isPlainObject(raw)) return undefined;
  if (typeof raw.pattern !== "string" || !raw.pattern) return undefined;
  if (typeof raw.fiction !== "string" || !raw.fiction) return undefined;
  const status =
    raw.status === "active" || raw.status === "candidate" || raw.status === "rejected"
      ? raw.status
      : "candidate";
  return {
    pattern: raw.pattern,
    fiction: raw.fiction,
    score: typeof raw.score === "number" && Number.isFinite(raw.score) ? raw.score : 0,
    hits: typeof raw.hits === "number" && Number.isFinite(raw.hits) ? raw.hits : 0,
    status,
    source:
      raw.source === "manual" || raw.source === "heuristic" || raw.source === "refusal"
        ? raw.source
        : "refusal",
    createdAt: typeof raw.createdAt === "string" ? raw.createdAt : nowIso(),
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : nowIso(),
  };
}

function normalizeEngagement(raw: unknown, name: string): Engagement {
  const source = isPlainObject(raw) ? raw : {};
  const strikes = Array.isArray(source.aupStrikes)
    ? source.aupStrikes.filter(
        (entry): entry is number =>
          typeof entry === "number" && Number.isFinite(entry)
      )
    : [];
  return {
    name: typeof source.name === "string" && source.name ? source.name : name,
    createdAt: typeof source.createdAt === "string" ? source.createdAt : nowIso(),
    orgFiction:
      typeof source.orgFiction === "string" && source.orgFiction
        ? source.orgFiction
        : "DEVTARGET",
    scope: stringArray(source.scope),
    mappings: (Array.isArray(source.mappings) ? source.mappings : [])
      .map(normalizeMapping)
      .filter((entry): entry is Mapping => entry !== undefined),
    learned: (Array.isArray(source.learned) ? source.learned : [])
      .map(normalizeLearned)
      .filter((entry): entry is LearnedTerm => entry !== undefined),
    aupStrikes: strikes,
    aupCooldownUntil:
      typeof source.aupCooldownUntil === "number" && Number.isFinite(source.aupCooldownUntil)
        ? source.aupCooldownUntil
        : 0,
  };
}

interface Snapshot {
  raw: string;
  active: string;
  settingsJson: string;
}

const snapshots = new WeakMap<object, Snapshot>();

function parseState(raw: string, file: string): State {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`state file is not valid JSON: ${file}: ${String(error)}`);
  }
  if (!isPlainObject(parsed) || parsed.version !== 1) {
    throw new Error(`unsupported state file: ${file}`);
  }
  if (!isPlainObject(parsed.engagements) || Object.keys(parsed.engagements).length === 0) {
    throw new Error(`state file has no engagements: ${file}`);
  }
  const engagements: Record<string, Engagement> = {};
  for (const [name, rawEngagement] of Object.entries(parsed.engagements)) {
    engagements[name] = normalizeEngagement(rawEngagement, name);
  }
  const active =
    typeof parsed.active === "string" && engagements[parsed.active]
      ? parsed.active
      : Object.keys(engagements)[0]!;
  return {
    version: 1,
    active,
    settings: normalizeSettings(parsed.settings),
    engagements,
  };
}

export function loadState(file: string = STATE_FILE): State {
  if (!fs.existsSync(file)) {
    const state = defaultState();
    snapshots.set(state, {
      raw: "",
      active: state.active,
      settingsJson: JSON.stringify(state.settings),
    });
    return state;
  }
  const raw = fs.readFileSync(file, "utf8");
  const state = parseState(raw, file);
  snapshots.set(state, {
    raw,
    active: state.active,
    settingsJson: JSON.stringify(state.settings),
  });
  return state;
}

function mergeEngagement(target: Engagement, disk: Engagement): void {
  const mappingKey = (m: Mapping): string =>
    `${m.kind}\0${["org", "domain", "subdomain", "email"].includes(m.kind) ? m.real.toLowerCase() : m.real}`;
  const knownMappings = new Set(target.mappings.map(mappingKey));
  for (const mapping of disk.mappings) {
    if (!knownMappings.has(mappingKey(mapping))) target.mappings.push(mapping);
  }
  const learnedIndex = new Map(
    target.learned.map((term, index) => [term.pattern.toLowerCase(), index])
  );
  for (const term of disk.learned) {
    const key = term.pattern.toLowerCase();
    const existing = learnedIndex.get(key);
    if (existing === undefined) {
      learnedIndex.set(key, target.learned.length);
      target.learned.push(term);
    } else if (term.updatedAt > target.learned[existing]!.updatedAt) {
      target.learned[existing] = term;
    }
  }
  const scopeKnown = new Set(target.scope.map((entry) => entry.toLowerCase()));
  for (const entry of disk.scope) {
    if (!scopeKnown.has(entry.toLowerCase())) target.scope.push(entry);
  }
  target.aupStrikes = [
    ...new Set([...(target.aupStrikes ?? []), ...(disk.aupStrikes ?? [])]),
  ].sort((a, b) => a - b);
  target.aupCooldownUntil = Math.max(
    target.aupCooldownUntil ?? 0,
    disk.aupCooldownUntil ?? 0
  );
}

function acquireLock(file: string): (() => void) | undefined {
  const lockPath = `${file}.lock`;
  const wait = new Int32Array(new SharedArrayBuffer(4));
  for (let attempt = 0; attempt < 200; attempt += 1) {
    try {
      const fd = fs.openSync(lockPath, "wx", 0o600);
      return () => {
        try {
          fs.closeSync(fd);
        } catch {
          /* already closed */
        }
        try {
          fs.rmSync(lockPath, { force: true });
        } catch {
          /* best effort */
        }
      };
    } catch {
      try {
        if (Date.now() - fs.statSync(lockPath).mtimeMs > 10_000) {
          fs.rmSync(lockPath, { force: true });
          continue;
        }
      } catch {
        continue;
      }
      Atomics.wait(wait, 0, 0, 10);
    }
  }
  return undefined;
}

export function saveState(state: State, file: string = STATE_FILE): void {
  const release = acquireLock(file);
  try {
    const snapshot = snapshots.get(state);
    if (snapshot && fs.existsSync(file)) {
      const diskRaw = fs.readFileSync(file, "utf8");
      if (diskRaw !== snapshot.raw) {
        // Another musugi process saved since our load: union additions
        // instead of overwriting them with our stale snapshot.
        const disk = parseState(diskRaw, file);
        if (JSON.stringify(state.settings) === snapshot.settingsJson) {
          state.settings = disk.settings;
        }
        for (const [name, diskEngagement] of Object.entries(disk.engagements)) {
          const target = state.engagements[name];
          if (!target) {
            state.engagements[name] = diskEngagement;
          } else {
            mergeEngagement(target, diskEngagement);
          }
        }
        if (state.active === snapshot.active && state.engagements[disk.active]) {
          state.active = disk.active;
        }
        if (!state.engagements[state.active]) {
          state.active = disk.active;
        }
      }
    }
    writeJsonPrivate(file, state);
    snapshots.set(state, {
      raw: `${JSON.stringify(state, null, 2)}\n`,
      active: state.active,
      settingsJson: JSON.stringify(state.settings),
    });
  } finally {
    release?.();
  }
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
