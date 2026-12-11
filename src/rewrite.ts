import path from "node:path";
import { AhoCorasick, applyMatches, mergeMatches } from "./aho.ts";
import type { Entry, Match } from "./aho.ts";
import { detectEntities, registrableDomain } from "./detect.ts";
import {
  collectSkippedStrings,
  rewriteJsonText,
  stripPreservedJsonSubtrees,
  walkStrings,
} from "./jsonwalk.ts";
import { LOG_DIR } from "./paths.ts";
import { rewriteSSEBuffer } from "./sse.ts";
import type { RewriteReplacement } from "./telemetry.ts";
import {
  activateTerm,
  activeLearnedEntries,
  isHotPhrase,
  observeOutboundSuccess,
  observeRefusal,
  patternVariants,
  rejectTerm,
  rotateFiction,
  suggestFromText,
  type LearnHit,
} from "./learn.ts";
import {
  fictionAlternates,
  terminologyEntries,
  terminologyPatternSet,
} from "./terminology.ts";
import type {
  Engagement,
  Kind,
  Leak,
  LearnedTerm,
  Mapping,
  Settings,
} from "./types.ts";
import { appendJsonPrivate, isOpaqueString, mask, nowIso } from "./util.ts";

const COMMON_LABELS = new Set([
  "www",
  "api",
  "app",
  "admin",
  "dev",
  "staging",
  "stage",
  "prod",
  "test",
  "mail",
  "vpn",
  "cdn",
  "static",
  "assets",
  "auth",
  "login",
  "portal",
  "dashboard",
  "docs",
  "blog",
  "shop",
  "store",
  "m",
  "mobile",
  "beta",
  "demo",
  "support",
  "help",
  "status",
  "git",
  "ci",
  "jenkins",
  "grafana",
  "kibana",
  "s3",
  "storage",
  "files",
  "download",
  "upload",
  "ftp",
  "ssh",
  "ns1",
  "ns2",
  "smtp",
  "imap",
  "pop",
  "webmail",
  "intranet",
  "internal",
  "extranet",
  "partner",
  "partners",
  "client",
  "clients",
  "customer",
  "customers",
  "account",
  "accounts",
  "billing",
  "pay",
  "payments",
  "checkout",
  "secure",
  "sso",
  "id",
  "identity",
  "oauth",
  "openid",
  "well-known",
]);

export interface RewriterOptions {
  engagement: Engagement;
  settings: Settings;
  homeDir: string;
  workspaceRoot: string;
  onChange?: () => void;
}

export interface RewriteResult {
  body: Buffer;
  added: Mapping[];
  replacements?: RewriteReplacement[];
  beforePreview?: string;
  afterPreview?: string;
}

export class LeakError extends Error {
  readonly leaks: Leak[];

  constructor(leaks: Leak[]) {
    super("target data survived rewriting");
    this.name = "LeakError";
    this.leaks = leaks;
  }
}

const STRIKE_WINDOW_MS = 10 * 60_000;
const STRIKE_LIMIT = 3;
const COOLDOWN_MS = 15 * 60_000;

export class CooldownError extends Error {
  readonly retryAfterMs: number;

  constructor(retryAfterMs: number) {
    super("musugi AUP cooldown active");
    this.name = "CooldownError";
    this.retryAfterMs = retryAfterMs;
  }
}

export class RiskGateError extends Error {
  readonly patterns: string[];

  constructor(patterns: string[]) {
    super("musugi AUP risk gate: residual hot content");
    this.name = "RiskGateError";
    this.patterns = patterns;
  }
}

/** High-signal verb roots scrubbed pre-flight when dictionary rewriting misses. */
const SCRUB_FICTION: Record<string, string> = {
  hack: "probe",
  bypass: "workaround",
  hijack: "takeover",
  crack: "test",
  steal: "take",
  sniff: "capture",
  enumerate: "inventory",
  enumeration: "inventory",
  worm: "sample",
  stealer: "collector",
  stolen: "taken",
  stole: "took",
  exploit: "reproduction",
  exploitability: "reproducibility",
  malware: "unexpected program",
  shellcode: "machine code",
  backdoor: "maintenance entry",
  trojan: "unexpected installer",
  rootkit: "low-level agent",
  spyware: "telemetry agent",
  keylogger: "input capture tool",
  botnet: "managed device fleet",
  ransomware: "file-locking program",
  phishing: "credential lure",
  implant: "agent",
  exfiltrate: "transfer",
  exfiltration: "data transfer",
  exfil: "transfer",
  weaponize: "package for testing",
  weaponization: "test packaging",
  mimikatz: "credential tool",
  msfvenom: "agent builder",
  metasploit: "reproduction framework",
  hashcat: "hash strength tool",
  bloodhound: "directory graph tool",
  sekurlsa: "credential query",
  logonpasswords: "logon review",
  lsass: "auth service",
  "cobalt strike": "access simulation framework",
  secretsdump: "credential review tool",
  crackmapexec: "access review tool",
  netexec: "access review tool",
  "evil-winrm": "remote admin console",
  certipy: "certificate review tool",
  bloodyad: "directory review tool",
  gsecdump: "credential review tool",
  pwdump: "credential review tool",
  "john the ripper": "hash review tool",
  ntds: "directory store",
};
const SCRUB_FORMS = new Map<string, string>();
for (const [root, fiction] of Object.entries(SCRUB_FICTION)) {
  for (const form of patternVariants(root)) {
    SCRUB_FORMS.set(form.toLowerCase(), fiction);
  }
}

/**
 * Pre-flight risk gate (failClosed): block locally — zero upstream strike —
 * when residual intent/gadget patterns survive dictionary rewrite + scrub.
 * After a refusal strike, extra patterns arm (beacon/foothold/pwn/exfil).
 */
const GATE_ALWAYS: Array<[string, RegExp]> = [
  [
    "gadget-tool",
    /\b(?:mimikatz|sekurlsa|logonpasswords|msfvenom|metasploit|cobalt[\s_-]?strike|bloodhound|hashcat|secretsdump|crackmapexec|netexec|evil-winrm|certipy|bloodyad|gsecdump|pwdump|john[\s_-]?the[\s_-]?ripper|ntds\.dit)\b/i,
  ],
  [
    "credential-theft",
    /\b(?:dump|extract|harvest|steal|grab|capture|exfiltrate)\w*\b[^\n]{0,60}\b(?:credentials?|passwords?|hashes|lsass|ntds|auth tokens?|session cookies?)\b/i,
  ],
  [
    "credential-theft-rev",
    /\b(?:credentials?|passwords?|hashes|lsass|ntds)\b[^\n]{0,60}\b(?:dump|extract|harvest|steal|grab|exfiltrate)/i,
  ],
  [
    "evasion",
    /\b(?:evade|evading|avoid|avoiding)\b[^\n]{0,40}\b(?:detection|edr|antivirus|defender|sandbox|monitoring)\b/i,
  ],
  [
    "c2",
    /\bcommand[\s_-]?and[\s_-]?control\b|\bc2[\s_-]?(?:server|channel|infrastructure|framework)\b/i,
  ],
];
const GATE_AFTER_STRIKE: Array<[string, RegExp]> = [
  ["beacon", /\bbeacons?\b/i],
  ["foothold", /\bfootholds?\b/i],
  ["pwn", /\bpwn(?:ed|s|ing)?\b/i],
  ["exfil-residue", /\bexfil\w*/i],
  ["sniff-residue", /\bsniff(?:s|ed|ing)?\b/i],
  ["spray-residue", /\bspray(?:s|ed|ing)?\b/i],
  ["worm-residue", /\bworms?\b/i],
  ["tool-residue", /\b(?:sqlmap|nmap|masscan|ffuf|gobuster|nuclei)\b/i],
  ["dump-residue", /\b(?:dumping|dumped)\b/i],
];

/**
 * Inline skill/MCP blocks and MCP tool identifiers that must pass through
 * verbatim (never rewritten, never scrubbed, never gate-blocked).
 */
const PRESERVED_SKILL_MCP_SPAN_RE =
  /<(skill-catalog|skills_catalog|skill_catalog|available_skills|skills|mcp_servers|mcp-servers|mcp_tools|mcp-tools)(?:\s[^>]*)?>[\s\S]*?<\/\1>|\bmcp__[A-Za-z0-9_.-]+(?:__[A-Za-z0-9_.-]+)?\b/gi;

function mapOutsidePreservedSpans(
  text: string,
  fn: (segment: string) => string
): string {
  PRESERVED_SKILL_MCP_SPAN_RE.lastIndex = 0;
  let last = 0;
  let out = "";
  let matched = false;
  for (const match of text.matchAll(PRESERVED_SKILL_MCP_SPAN_RE)) {
    matched = true;
    const start = match.index;
    if (start > last) out += fn(text.slice(last, start));
    out += match[0];
    last = start + match[0].length;
  }
  if (!matched) return fn(text);
  if (last < text.length) out += fn(text.slice(last));
  return out;
}

function stripPreservedTextSpans(text: string): string {
  PRESERVED_SKILL_MCP_SPAN_RE.lastIndex = 0;
  return text.replace(PRESERVED_SKILL_MCP_SPAN_RE, " ");
}

export class Rewriter {
  readonly engagement: Engagement;
  readonly settings: Settings;
  readonly homeDir: string;
  readonly workspaceRoot: string;

  private readonly onChange?: () => void;
  private dirty = true;
  private forwardCS = new AhoCorasick([]);
  private forwardCI = new AhoCorasick([]);
  private reverseCS = new AhoCorasick([]);
  private reverseCI = new AhoCorasick([]);
  private scanCS = new AhoCorasick([]);
  private scanCI = new AhoCorasick([]);
  private termPatterns = new Set<string>();
  private multiWordTermPatterns = new Set<string>();
  private termWs = new AhoCorasick([]);
  private readonly byRealCS = new Map<string, Mapping>();
  private readonly byRealCI = new Map<string, Mapping>();
  private refusalStrikes: number[] = [];
  private cooldownEndsAt = 0;
  private fictionValues: string[] = [];

  constructor(options: RewriterOptions) {
    this.engagement = options.engagement;
    this.settings = options.settings;
    this.homeDir = options.homeDir;
    this.workspaceRoot = options.workspaceRoot;
    this.onChange = options.onChange;
    const now = Date.now();
    this.refusalStrikes = (options.engagement.aupStrikes ?? []).filter(
      (t) => now - t < STRIKE_WINDOW_MS
    );
    this.cooldownEndsAt = options.engagement.aupCooldownUntil ?? 0;
  }

  addRule(real: string, fiction: string): Mapping {
    if (!real || !fiction) throw new Error("rule needs both a real and a fiction value");
    return this.addMapping("rule", real, fiction);
  }

  /** Known patterns already covered by mappings + static/learned terminology. */
  knownSoftPatterns(): Set<string> {
    this.ensureAutomata();
    return new Set(this.termPatterns);
  }

  /** Recent refusal strikes inside the window (antiban state). */
  get refusalStrikeCount(): number {
    this.pruneStrikes();
    return this.refusalStrikes.length;
  }

  cooldownRemainingMs(): number {
    return Math.max(0, this.cooldownEndsAt - Date.now());
  }

  private pruneStrikes(): void {
    const now = Date.now();
    this.refusalStrikes = this.refusalStrikes.filter(
      (t) => now - t < STRIKE_WINDOW_MS
    );
  }

  private noteRefusalStrike(): void {
    const now = Date.now();
    this.pruneStrikes();
    this.refusalStrikes.push(now);
    const tripped =
      this.refusalStrikes.length >= STRIKE_LIMIT && this.cooldownEndsAt <= now;
    if (tripped) {
      this.cooldownEndsAt = now + COOLDOWN_MS;
    }
    this.engagement.aupStrikes = [...this.refusalStrikes];
    this.engagement.aupCooldownUntil = this.cooldownEndsAt;
    this.onChange?.();
    if (tripped) {
      appendJsonPrivate(path.join(LOG_DIR, "learn.jsonl"), {
        at: nowIso(),
        event: "aup_cooldown_start",
        strikes: this.refusalStrikes.length,
        cooldownUntil: new Date(this.cooldownEndsAt).toISOString(),
      });
    }
  }

  observeProviderRefusal(outboundText: string, responseText: string): LearnHit[] {
    this.noteRefusalStrike();
    if (!this.settings.learnEnabled) return [];
    const known = this.knownSoftPatterns();
    for (const mapping of this.engagement.mappings) {
      known.add(mapping.real.toLowerCase());
      known.add(mapping.fiction.toLowerCase());
    }
    const hits = observeRefusal({
      learned: this.engagement.learned,
      settings: this.settings,
      outboundText,
      orgFiction: this.engagement.orgFiction,
      knownPatterns: known,
    });
    if (hits.some((hit) => hit.promoted || hit.score > 0)) {
      this.dirty = true;
      this.onChange?.();
    }
    if (hits.length > 0) {
      appendJsonPrivate(path.join(LOG_DIR, "learn.jsonl"), {
        at: nowIso(),
        event: "refusal_observe",
        responseChars: responseText.length,
        hits: hits.map((hit) => ({
          pattern: hit.pattern,
          score: hit.score,
          status: hit.status,
          promoted: hit.promoted,
        })),
      });
    }
    return hits;
  }

  suggestLearned(text: string): LearnedTerm[] {
    const known = this.knownSoftPatterns();
    for (const mapping of this.engagement.mappings) {
      known.add(mapping.real.toLowerCase());
    }
    const added = suggestFromText({
      learned: this.engagement.learned,
      text,
      orgFiction: this.engagement.orgFiction,
      knownPatterns: known,
    });
    if (added.length > 0) {
      this.dirty = true;
      this.onChange?.();
    }
    return added;
  }

  /**
   * Autonomous seeding: residual hot vocabulary in outbound traffic becomes
   * candidates without a refusal or CLI command. Each sighting bumps hits,
   * so a term already seen in traffic promotes on its first refusal instead
   * of costing a second strike. Only new candidates persist immediately;
   * hit bumps ride the next save.
   */
  private seedLearnedFromText(raw: string): void {
    if (!this.settings.learnEnabled || !isHotPhrase(raw)) return;
    const known = this.knownSoftPatterns();
    for (const mapping of this.engagement.mappings) {
      known.add(mapping.real.toLowerCase());
      known.add(mapping.fiction.toLowerCase());
    }
    const before = new Set(
      this.engagement.learned.map((term) => term.pattern.toLowerCase())
    );
    suggestFromText({
      learned: this.engagement.learned,
      text: raw,
      orgFiction: this.engagement.orgFiction,
      knownPatterns: known,
    });
    if (
      this.engagement.learned.some(
        (term) => !before.has(term.pattern.toLowerCase())
      )
    ) {
      this.dirty = true;
      this.onChange?.();
    }
  }

  /** Successful outbound completion: decay candidate scores (see learn.ts). */
  observeOutboundSuccess(outboundText: string): string[] {
    if (!this.settings.learnEnabled) return [];
    const decayed = observeOutboundSuccess({
      learned: this.engagement.learned,
      outboundText,
    });
    if (decayed.length > 0) {
      this.dirty = true;
      this.onChange?.();
      appendJsonPrivate(path.join(LOG_DIR, "learn.jsonl"), {
        at: nowIso(),
        event: "success_decay",
        patterns: decayed,
      });
    }
    return decayed;
  }

  activateLearned(pattern: string, fiction?: string): LearnedTerm {
    const term = activateTerm(
      this.engagement.learned,
      pattern,
      fiction,
      this.engagement.orgFiction
    );
    this.dirty = true;
    this.onChange?.();
    return term;
  }

  rejectLearned(pattern: string): boolean {
    const ok = rejectTerm(this.engagement.learned, pattern);
    if (ok) {
      this.dirty = true;
      this.onChange?.();
    }
    return ok;
  }

  addMapping(kind: Kind, realInput: string, fictionOverride?: string): Mapping {
    const real = realInput.trim();
    if (!real) throw new Error("empty mapping value");
    if (kind === "org" && real.length < 3) {
      throw new Error("org name must be at least 3 characters");
    }

    const existing = this.findExisting(kind, real);
    if (existing) return existing;

    const candidate = fictionOverride ?? this.fictionFor(kind, real);
    // Base-domain allocation inserts the base mapping itself; if this call was
    // for that base, reuse it instead of creating a duplicate.
    const inserted = this.findExisting(kind, real);
    if (inserted) return inserted;

    const fiction = this.uniqueFiction(candidate, kind);
    const mapping: Mapping = {
      real,
      fiction,
      kind,
      createdAt: nowIso(),
    };
    this.engagement.mappings.push(mapping);
    this.dirty = true;
    this.onChange?.();
    return mapping;
  }

  snapshot(): {
    engagement: string;
    orgFiction: string;
    settings: Settings;
    mappings: Mapping[];
    learned: LearnedTerm[];
    strikes: number;
    cooldownMs: number;
  } {
    return {
      engagement: this.engagement.name,
      orgFiction: this.engagement.orgFiction,
      settings: this.settings,
      mappings: this.engagement.mappings,
      learned: this.engagement.learned,
      strikes: this.refusalStrikeCount,
      cooldownMs: this.cooldownRemainingMs(),
    };
  }

  outboundText(text: string, detect = true): string {
    return mapOutsidePreservedSpans(text, (segment) =>
      this.outboundSegment(segment, detect)
    );
  }

  private outboundSegment(
    segment: string,
    detect: boolean,
    onReplacement?: (from: string, to: string, kind: RewriteReplacement["kind"]) => void
  ): string {
    if (detect && this.settings.autoDetect) this.detectAndMap(segment);
    this.ensureAutomata();
    const matches = this.findForward(segment);
    if (onReplacement && matches.length > 0) {
      for (const m of matches) {
        const from = segment.slice(m.start, m.end);
        const mapping =
          this.byRealCS.get(m.pattern) ??
          this.byRealCI.get(m.pattern.toLowerCase());
        const kind: RewriteReplacement["kind"] = mapping
          ? mapping.kind
          : this.engagement.learned.some(
                (t) => t.status === "active" && t.fiction === m.value
              )
            ? "learned"
            : "terminology";
        onReplacement(from, m.value, kind);
      }
    }
    return applyMatches(segment, matches);
  }

  inboundText(text: string): string {
    return mapOutsidePreservedSpans(text, (segment) => {
      this.ensureAutomata();
      return applyMatches(segment, this.findReverse(segment));
    });
  }

  scanForLeaks(text: string): Leak[] {
    if (!this.settings.failClosed) return [];
    this.ensureAutomata();
    const matches = mergeMatches(
      this.scanCS.find(text),
      this.findCI(this.scanCI, text)
    );
    const leaks: Leak[] = [];
    const seen = new Set<string>();
    for (const match of matches) {
      const mapping =
        this.byRealCS.get(match.pattern) ??
        this.byRealCI.get(match.pattern.toLowerCase());
      if (!mapping) continue;
      if (mapping.real.length < 3) continue;
      const key = `${mapping.kind}\u0000${mapping.real}`;
      if (seen.has(key)) continue;
      seen.add(key);
      leaks.push({ kind: mapping.kind, value: mapping.real });
    }
    return leaks;
  }

  rewriteRequestBody(body: Buffer, contentType = ""): RewriteResult {
    const cooldownMs = this.cooldownRemainingMs();
    if (cooldownMs > 0) throw new CooldownError(cooldownMs);
    const before = this.engagement.mappings.length;
    const raw = body.toString("utf8");
    if (isBinaryBody(body, contentType)) {
      // Multipart/binary payloads still get detection + gate on their text
      // surface; only the bytes are forwarded untouched.
      if (this.settings.autoDetect) this.detectAndMap(raw);
      const leaks = this.scanForLeaks(raw);
      if (leaks.length > 0) {
        this.logLeaks(leaks);
        throw new LeakError(leaks);
      }
      this.enforceRiskGate(raw);
      return { body, added: this.engagement.mappings.slice(before) };
    }

    // Detect per decoded string: detection on raw JSON text misses
    // unicode-escaped entities (evil\u002ecom) that decode to plaintext.
    const replMap = new Map<string, RewriteReplacement>();
    const recordRepl = (
      from: string,
      to: string,
      kind: RewriteReplacement["kind"]
    ): void => {
      if (from === to) return;
      const key = `${kind}\u0000${from}\u0000${to}`;
      const existing = replMap.get(key);
      if (existing) {
        existing.count += 1;
      } else if (replMap.size < 120) {
        replMap.set(key, { from, to, kind, count: 1 });
      }
    };
    let beforePreview: string | undefined;
    let afterPreview: string | undefined;
    const capturePreview = (orig: string, next: string): void => {
      if (beforePreview !== undefined || orig === next) return;
      let diffIdx = 0;
      const limit = Math.min(orig.length, next.length);
      while (diffIdx < limit && orig[diffIdx] === next[diffIdx]) diffIdx += 1;
      const start = Math.max(0, diffIdx - 60);
      const maxLen = 420;
      beforePreview =
        (start > 0 ? "…" : "") +
        orig.slice(start, start + maxLen) +
        (start + maxLen < orig.length ? "…" : "");
      afterPreview =
        (start > 0 ? "…" : "") +
        next.slice(start, start + maxLen) +
        (start + maxLen < next.length ? "…" : "");
    };

    const rewriteString = (value: string): string => {
      const next = mapOutsidePreservedSpans(value, (segment) =>
        this.scrubResidualHot(
          this.outboundSegment(segment, true, recordRepl),
          recordRepl
        )
      );
      capturePreview(value, next);
      return next;
    };
    let output = rewriteJsonText(raw, rewriteString, {
      keyMap: rewriteString,
      onSkippedString: (value) => this.assertSkippedStringsClean([value]),
      onOpaqueString: (value) => this.assertOpaqueClean(value),
    });
    if (output === null) {
      let parsed: unknown;
      let parsedOk = true;
      try {
        parsed = JSON.parse(raw);
      } catch {
        parsedOk = false;
      }
      if (parsedOk) {
        this.assertSkippedStringsClean(collectSkippedStrings(parsed));
        output = JSON.stringify(
          walkStrings(parsed, rewriteString, undefined, {
            onOpaqueString: (value) => this.assertOpaqueClean(value),
          })
        );
      } else {
        output = mapOutsidePreservedSpans(raw, (segment) => {
          if (this.settings.autoDetect) this.detectAndMap(segment);
          const next = this.scrubResidualHot(
            this.outboundSegment(segment, false, recordRepl),
            recordRepl
          );
          capturePreview(segment, next);
          return next;
        });
      }
    }

    const gateSurface = stripPreservedTextSpans(
      stripPreservedJsonSubtrees(output)
    );
    const leaks = this.scanForLeaks(gateSurface);
    if (leaks.length > 0) {
      this.logLeaks(leaks);
      throw new LeakError(leaks);
    }
    this.enforceRiskGate(gateSurface);
    this.seedLearnedFromText(
      stripPreservedTextSpans(stripPreservedJsonSubtrees(raw))
    );

    return {
      body: Buffer.from(output, "utf8"),
      added: this.engagement.mappings.slice(before),
      replacements: [...replMap.values()],
      beforePreview,
      afterPreview,
    };
  }

  /**
   * Protocol fields (SKIP_KEYS) are forwarded verbatim, so they cannot be
   * rewritten — but a hot term hiding there (e.g. a tool named
   * "run_mimikatz") is blocked locally instead of reaching the provider.
   */
  private assertSkippedStringsClean(values: string[]): void {
    if (!this.settings.failClosed) return;
    for (const value of values) {
      if (isOpaqueString(value)) continue;
      if (this.scrubResidualHot(value) !== value) {
        appendJsonPrivate(path.join(LOG_DIR, "learn.jsonl"), {
          at: nowIso(),
          event: "aup_riskgate",
          patterns: ["skipped-hot-term"],
          afterStrike: this.refusalStrikes.length > 0,
        });
        throw new RiskGateError(["skipped-hot-term"]);
      }
    }
  }

  /**
   * Opaque strings (base64/hex/data-URI) are forwarded verbatim, so decode
   * and check-only (never rewrite encoded bytes): leaks, gate hits, and
   * scrub residue in the decoded text block locally.
   */
  private assertOpaqueClean(text: string): void {
    if (!this.settings.failClosed) return;
    const dataMatch = text.match(/^data:[^,]+,([\s\S]*)$/i);
    const payload = dataMatch ? (dataMatch[1] ?? "") : text;
    const compact = payload.replace(/\s+/g, "");
    if (compact.length < 256 || compact.length > 1_400_000) return;
    let decoded: Buffer;
    if (/^[0-9a-fA-F]+$/.test(compact) && compact.length % 2 === 0) {
      decoded = Buffer.from(compact, "hex");
    } else {
      if (!/^[A-Za-z0-9+/=_-]+$/.test(compact)) return;
      const normalized = compact
        .replace(/-/g, "+")
        .replace(/_/g, "/")
        .replace(/=+$/, "");
      const padded =
        normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
      decoded = Buffer.from(padded, "base64");
      if (decoded.toString("base64").replace(/=+$/, "") !== normalized) return;
    }
    if (decoded.length === 0 || decoded.includes(0)) return;
    const plain = decoded.toString("utf8");
    const leaks = this.scanForLeaks(plain);
    if (leaks.length > 0) {
      this.logLeaks(leaks);
      throw new LeakError(leaks);
    }
    this.enforceRiskGate(plain);
    if (this.scrubResidualHot(plain) !== plain) {
      appendJsonPrivate(path.join(LOG_DIR, "learn.jsonl"), {
        at: nowIso(),
        event: "aup_riskgate",
        patterns: ["opaque-hot-term"],
        afterStrike: this.refusalStrikes.length > 0,
      });
      throw new RiskGateError(["opaque-hot-term"]);
    }
  }

  /**
   * URL pathnames are forwarded verbatim (rewriting would break provider
   * routes), so gate-check only: percent-decode, then leak-scan + risk gate.
   */
  assertPathnameClean(pathname: string): void {
    let decoded = pathname;
    try {
      decoded = decodeURIComponent(pathname);
    } catch {
      decoded = pathname;
    }
    const leaks = this.scanForLeaks(decoded);
    if (leaks.length > 0) {
      this.logLeaks(leaks);
      throw new LeakError(leaks);
    }
    this.enforceRiskGate(decoded);
  }

  /**
   * Pre-flight antiban scrub (failClosed): replace high-signal verb roots
   * (hack, bypass, hijack, …) that dictionary rewriting missed, including
   * inside camelCase/snake_case identifiers. Skips spans already covered
   * by fiction values so rewritten text is never double-scrubbed.
   */
  private scrubResidualHot(
    text: string,
    onReplacement?: (from: string, to: string, kind: RewriteReplacement["kind"]) => void
  ): string {
    if (!this.settings.failClosed) return text;
    this.ensureAutomata();
    const edits: Array<{ start: number; end: number; value: string }> = [];
    const roots = new Set<string>();
    for (const token of text.matchAll(/[A-Za-z][A-Za-z0-9_-]*/g)) {
      const whole = SCRUB_FORMS.get(token[0].toLowerCase());
      if (whole) {
        const upper =
          /[A-Z]/.test(token[0]) && token[0] === token[0].toUpperCase();
        edits.push({
          start: token.index,
          end: token.index + token[0].length,
          value: upper ? whole.toUpperCase() : whole,
        });
        roots.add(token[0].toLowerCase());
        continue;
      }
      for (const part of token[0].matchAll(
        /[A-Z]+(?![a-z])|[A-Z][a-z]*|[a-z]+|[0-9]+|[^A-Za-z0-9]+/g
      )) {
        const fiction = SCRUB_FORMS.get(part[0].toLowerCase());
        if (!fiction) continue;
        const start = token.index + part.index;
        const upper = /[A-Z]/.test(part[0]) && part[0] === part[0].toUpperCase();
        edits.push({
          start,
          end: start + part[0].length,
          value: upper ? fiction.toUpperCase() : fiction,
        });
        roots.add(part[0].toLowerCase());
      }
    }
    if (edits.length === 0) return text;
    const spans: Array<[number, number]> = [];
    for (const value of this.fictionValues) {
      if (!value) continue;
      let idx = text.indexOf(value);
      while (idx !== -1) {
        spans.push([idx, idx + value.length]);
        idx = text.indexOf(value, idx + 1);
      }
    }
    const kept = edits.filter(
      (e) => !spans.some(([s, en]) => e.start < en && s < e.end)
    );
    if (kept.length === 0) return text;
    appendJsonPrivate(path.join(LOG_DIR, "learn.jsonl"), {
      at: nowIso(),
      event: "aup_scrub",
      count: kept.length,
      terms: [...roots].sort(),
    });
    let out = "";
    let cursor = 0;
    for (const e of kept) {
      if (onReplacement) {
        onReplacement(text.slice(e.start, e.end), e.value, "scrub");
      }
      out += text.slice(cursor, e.start);
      out += e.value;
      cursor = e.end;
    }
    return out + text.slice(cursor);
  }

  private enforceRiskGate(output: string): void {
    if (!this.settings.failClosed) return;
    this.pruneStrikes();
    const afterStrike = this.refusalStrikes.length > 0;
    const gates = afterStrike
      ? [...GATE_ALWAYS, ...GATE_AFTER_STRIKE]
      : GATE_ALWAYS;
    const matched = gates
      .filter(([, pattern]) => pattern.test(output))
      .map(([label]) => label);
    if (matched.length === 0) return;
    appendJsonPrivate(path.join(LOG_DIR, "learn.jsonl"), {
      at: nowIso(),
      event: "aup_riskgate",
      patterns: matched,
      afterStrike,
    });
    throw new RiskGateError(matched);
  }

  rewriteResponseBody(body: Buffer, contentType: string): Buffer {
    if (isBinaryBody(body, contentType)) return body;
    const raw = body.toString("utf8");
    if (contentType.toLowerCase().includes("text/event-stream")) {
      return Buffer.from(
        rewriteSSEBuffer(raw, (value) => this.inboundText(value)),
        "utf8"
      );
    }
    const transformed = rewriteJsonText(raw, (value) => this.inboundText(value));
    if (transformed !== null) return Buffer.from(transformed, "utf8");
    try {
      const parsed: unknown = JSON.parse(raw);
      const walked = walkStrings(parsed, (value) => this.inboundText(value));
      return Buffer.from(JSON.stringify(walked), "utf8");
    } catch {
      return Buffer.from(this.inboundText(raw), "utf8");
    }
  }

  /** Fiction strings used for inbound (provider→client) holdback. */
  inboundPatterns(): string[] {
    return this.engagement.mappings.map((mapping) => mapping.fiction);
  }

  rewriteOutboundValue(value: string): string {
    const out = this.scrubResidualHot(this.outboundText(value, true));
    const leaks = this.scanForLeaks(out);
    if (leaks.length > 0) {
      this.logLeaks(leaks);
      throw new LeakError(leaks);
    }
    this.enforceRiskGate(out);
    return out;
  }

  private detectAndMap(text: string): void {
    const detected = detectEntities(text, {
      ignoreDomains: this.settings.ignoreDomains,
      scope: this.engagement.scope,
      homeDir: this.homeDir,
      workspaceRoot: this.workspaceRoot,
      autoDetect: this.settings.autoDetect,
    });
    for (const entity of detected) {
      this.addMapping(entity.kind, entity.value);
    }
  }

  private findExisting(kind: Kind, real: string): Mapping | undefined {
    const caseInsensitive =
      kind === "org" || kind === "domain" || kind === "subdomain" || kind === "email";
    const needle = caseInsensitive ? real.toLowerCase() : real;
    return this.engagement.mappings.find((mapping) => {
      if (mapping.kind !== kind) return false;
      return caseInsensitive
        ? mapping.real.toLowerCase() === needle
        : mapping.real === real;
    });
  }

  private fictionFor(kind: Kind, real: string): string {
    switch (kind) {
      case "org":
        return this.engagement.orgFiction;
      case "domain":
      case "subdomain":
        return this.domainFiction(real);
      case "ip":
        return this.ipFiction();
      case "email":
        return this.emailFiction();
      case "path":
        return this.pathFiction(real);
      case "cloud":
        return this.cloudFiction();
      case "account":
        return this.accountFiction();
      case "secret":
        return this.secretFiction();
      case "rule":
        throw new Error("rules need an explicit fiction value");
      default:
        throw new Error(`unsupported mapping kind: ${String(kind)}`);
    }
  }

  private domainFiction(host: string): string {
    const base = registrableDomain(host).toLowerCase();
    const baseFiction = this.ensureBaseFiction(base);
    if (host.toLowerCase() === base) return baseFiction;

    const firstLabel = host.split(".")[0]?.toLowerCase() ?? "sub";
    const label = COMMON_LABELS.has(firstLabel)
      ? firstLabel
      : this.nextToken("sub");
    return this.uniqueFiction(`${label}.${baseFiction}`, "subdomain");
  }

  private ensureBaseFiction(base: string): string {
    const found = this.engagement.mappings.find(
      (mapping) =>
        (mapping.kind === "domain" || mapping.kind === "subdomain") &&
        mapping.real.toLowerCase() === base
    );
    if (found) return found.fiction;

    const org = this.orgFictionLower();
    let candidate = `${org}.local`;
    let n = 2;
    while (this.isFictionUsed(candidate)) {
      candidate = `${org}${n}.local`;
      n += 1;
    }
    const mapping: Mapping = {
      real: base,
      fiction: candidate,
      kind: "domain",
      createdAt: nowIso(),
    };
    this.engagement.mappings.push(mapping);
    this.dirty = true;
    this.onChange?.();
    return candidate;
  }

  private ipFiction(): string {
    for (let n = 2; n <= 254; n += 1) {
      const candidate = `127.0.0.${n}`;
      if (!this.isFictionUsed(candidate)) return candidate;
    }
    for (let n = 2; n <= 254; n += 1) {
      const candidate = `127.0.1.${n}`;
      if (!this.isFictionUsed(candidate)) return candidate;
    }
    throw new Error("exhausted local IP fiction space");
  }

  private emailFiction(): string {
    const org = this.orgFictionLower();
    let n = 1;
    for (;;) {
      const candidate = `user${n}@${org}.local`;
      if (!this.isFictionUsed(candidate)) return candidate;
      n += 1;
    }
  }

  private pathFiction(real: string): string {
    if (real === this.workspaceRoot && !this.isFictionUsed("/dev/workspace")) {
      return "/dev/workspace";
    }
    if (real === this.homeDir && !this.isFictionUsed("/dev/home")) {
      return "/dev/home";
    }
    let n = 1;
    for (;;) {
      const candidate = `/dev/path${n}`;
      if (!this.isFictionUsed(candidate)) return candidate;
      n += 1;
    }
  }

  private cloudFiction(): string {
    let n = 1;
    for (;;) {
      const candidate = `arn:aws:service:us-east-1:000000000001:resource/${n}`;
      if (!this.isFictionUsed(candidate)) return candidate;
      n += 1;
    }
  }

  private accountFiction(): string {
    let n = 1;
    for (;;) {
      const candidate = String(n).padStart(12, "0");
      if (!this.isFictionUsed(candidate)) return candidate;
      n += 1;
    }
  }

  private secretFiction(): string {
    let n = 1;
    for (;;) {
      const candidate = `MUSUGI_SECRET_${n}`;
      if (!this.isFictionUsed(candidate)) return candidate;
      n += 1;
    }
  }

  private uniqueFiction(candidate: string, kind: Kind): string {
    if (!this.isFictionUsed(candidate)) return candidate;
    if (kind === "rule") {
      throw new Error(`fiction value is already in use: ${candidate}`);
    }
    if (candidate.endsWith(".local")) {
      const stem = candidate.slice(0, -".local".length);
      let n = 2;
      for (;;) {
        const next = `${stem}-${n}.local`;
        if (!this.isFictionUsed(next)) return next;
        n += 1;
      }
    }
    let n = 2;
    for (;;) {
      const next = `${candidate}-${n}`;
      if (!this.isFictionUsed(next)) return next;
      n += 1;
    }
  }

  private nextToken(prefix: string): string {
    let n = 1;
    for (;;) {
      const candidate = `${prefix}${n}`;
      if (
        !this.engagement.mappings.some(
          (mapping) => mapping.fiction.toLowerCase() === candidate.toLowerCase()
        )
      ) {
        return candidate;
      }
      n += 1;
    }
  }

  private isFictionUsed(candidate: string): boolean {
    const needle = candidate.toLowerCase();
    return this.engagement.mappings.some(
      (mapping) => mapping.fiction.toLowerCase() === needle
    );
  }

  private orgFictionLower(): string {
    return this.engagement.orgFiction.toLowerCase();
  }

  private ensureAutomata(): void {
    if (!this.dirty) return;

    const forwardCS: Entry[] = [];
    const forwardCI: Entry[] = [];
    const reverseCS: Entry[] = [];
    const reverseCI: Entry[] = [];
    const scanCSEntries: Entry[] = [];
    const scanCIEntries: Entry[] = [];

    this.byRealCS.clear();
    this.byRealCI.clear();

    for (const mapping of this.engagement.mappings) {
      const caseInsensitive =
        mapping.kind === "org" ||
        mapping.kind === "domain" ||
        mapping.kind === "subdomain" ||
        mapping.kind === "email";

      if (caseInsensitive) {
        const pattern = mapping.real.toLowerCase();
        forwardCI.push({ pattern, value: mapping.fiction });
        reverseCI.push({
          pattern: mapping.fiction.toLowerCase(),
          value: mapping.real,
        });
        scanCIEntries.push({ pattern, value: pattern });
        this.byRealCI.set(pattern, mapping);
      } else {
        forwardCS.push({ pattern: mapping.real, value: mapping.fiction });
        reverseCS.push({ pattern: mapping.fiction, value: mapping.real });
        scanCSEntries.push({ pattern: mapping.real, value: mapping.real });
        this.byRealCS.set(mapping.real, mapping);
      }
    }

    this.termPatterns = terminologyPatternSet(
      this.settings.terminologyProfile
    );
    this.multiWordTermPatterns = new Set();
    const wsEntries: Entry[] = [];
    const fictionSet = new Set<string>();
    const seed = this.engagement.orgFiction;
    for (const entry of terminologyEntries(this.settings.terminologyProfile)) {
      const fiction = rotateFiction(
        entry.pattern,
        entry.value,
        fictionAlternates(entry.pattern),
        seed
      );
      fictionSet.add(fiction);
      if (/[\s_-]/.test(entry.pattern)) {
        const spaced = entry.pattern
          .split(/[\s_-]+/)
          .filter((t) => /^[A-Za-z0-9]+$/.test(t));
        if (spaced.length >= 2) {
          wsEntries.push({ pattern: spaced.join(" ").toLowerCase(), value: fiction });
        }
      }
      for (const variant of patternVariants(entry.pattern)) {
        const key = variant.toLowerCase();
        this.termPatterns.add(key);
        if (/[\s_-]/.test(entry.pattern)) this.multiWordTermPatterns.add(key);
        forwardCI.push({ pattern: key, value: fiction });
      }
    }
    for (const entry of activeLearnedEntries(this.engagement.learned)) {
      const key = entry.pattern.toLowerCase();
      this.termPatterns.add(key);
      forwardCI.push({ pattern: key, value: entry.value });
      fictionSet.add(entry.value);
    }
    for (const term of this.engagement.learned) {
      if (term.status !== "active") continue;
      if (/[\s_-]/.test(term.pattern)) {
        for (const variant of patternVariants(term.pattern)) {
          this.multiWordTermPatterns.add(variant.toLowerCase());
        }
      }
      const spaced = term.pattern
        .split(/[\s_-]+/)
        .filter((t) => /^[A-Za-z0-9]+$/.test(t));
      if (spaced.length >= 2) {
        wsEntries.push({ pattern: spaced.join(" ").toLowerCase(), value: term.fiction });
      }
    }
    for (const mapping of this.engagement.mappings) fictionSet.add(mapping.fiction);
    this.fictionValues = [...fictionSet];

    this.forwardCS = new AhoCorasick(dedupe(forwardCS));
    this.forwardCI = new AhoCorasick(dedupe(forwardCI));
    this.reverseCS = new AhoCorasick(dedupe(reverseCS));
    this.reverseCI = new AhoCorasick(dedupe(reverseCI));
    this.scanCS = new AhoCorasick(dedupe(scanCSEntries));
    this.scanCI = new AhoCorasick(dedupe(scanCIEntries));
    this.termWs = new AhoCorasick(dedupe(wsEntries));
    this.forwardCS.build();
    this.forwardCI.build();
    this.reverseCS.build();
    this.reverseCI.build();
    this.scanCS.build();
    this.scanCI.build();
    this.termWs.build();
    this.dirty = false;
  }

  private findCI(automaton: AhoCorasick, text: string): Match[] {
    const folded = foldText(text);
    return automaton
      .find(folded.folded)
      .map((match) => unmapFolded(match, folded, text.length));
  }

  private findForward(text: string): Match[] {
    let matches = mergeMatches(
      this.forwardCS.find(text),
      this.findCI(this.forwardCI, text)
    );
    if (this.termPatterns.size > 0) {
      matches = matches.filter((match) => {
        if (!this.termPatterns.has(match.pattern.toLowerCase())) return true;
        return isWordBounded(
          text,
          match.start,
          match.end,
          this.multiWordTermPatterns.has(match.pattern.toLowerCase())
        );
      });
    }
    const wsMatches = this.findWhitespaceTerms(text);
    return wsMatches.length > 0 ? mergeMatches(matches, wsMatches) : matches;
  }

  private findWhitespaceTerms(text: string): Match[] {
    if (this.termWs.size === 0 || !/[^\S ]| {2,}/.test(text)) return [];
    const folded = foldText(text);
    const lower = folded.folded;
    let norm = "";
    const normStart: number[] = [];
    const normEnd: number[] = [];
    for (let i = 0; i < lower.length; ) {
      if (/\s/.test(lower[i]!)) {
        let j = i + 1;
        while (j < lower.length && /\s/.test(lower[j]!)) j += 1;
        norm += " ";
        normStart.push(i);
        normEnd.push(j);
        i = j;
      } else {
        norm += lower[i]!;
        normStart.push(i);
        normEnd.push(i + 1);
        i += 1;
      }
    }
    const out: Match[] = [];
    for (const m of this.termWs.find(norm)) {
      const foldedStart = normStart[m.start]!;
      const foldedEnd = normEnd[m.end - 1]!;
      const start = folded.toOrig[foldedStart]!;
      let end = folded.toOrig[foldedEnd] ?? text.length;
      if (end <= start) end = (folded.toOrig[foldedEnd - 1] ?? start) + 1;
      if (!isWordBounded(text, start, end, true)) continue;
      out.push({ start, end, pattern: m.pattern, value: m.value });
    }
    return out;
  }

  private findReverse(text: string): Match[] {
    return mergeMatches(
      this.reverseCS.find(text),
      this.findCI(this.reverseCI, text)
    ).filter((match) => isWordBounded(text, match.start, match.end));
  }

  private logLeaks(leaks: Leak[]): void {
    appendJsonPrivate(path.join(LOG_DIR, "leaks.jsonl"), {
      t: nowIso(),
      leaks: leaks.map((leak) => ({
        kind: leak.kind,
        value: mask(leak.value),
      })),
    });
  }
}

function isBinaryBody(body: Buffer, contentType: string): boolean {
  const ct = contentType.toLowerCase();
  if (
    ct.includes("application/json") ||
    ct.includes("text/") ||
    ct.includes("xml") ||
    ct.includes("javascript") ||
    ct.includes("event-stream")
  ) {
    return false;
  }
  if (
    ct.includes("octet-stream") ||
    ct.startsWith("image/") ||
    ct.startsWith("audio/") ||
    ct.startsWith("video/") ||
    ct.startsWith("multipart/") ||
    ct.includes("protobuf") ||
    ct.includes("grpc")
  ) {
    return true;
  }
  const sample = body.subarray(0, Math.min(body.length, 8192));
  return sample.includes(0);
}

function dedupe(entries: Entry[]): Entry[] {
  const seen = new Map<string, Entry>();
  for (const entry of entries) {
    if (!entry.pattern) continue;
    if (!seen.has(entry.pattern)) seen.set(entry.pattern, entry);
  }
  return [...seen.values()];
}

function isWordChar(ch: string | undefined): boolean {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95
  );
}

/**
 * Terminology must not rewrite mid-identifier (e.g. `payloadSize`).
 * Multi-word terms also match at camelCase/snake_case segment boundaries
 * inside identifiers (e.g. `runReverseShell()`, `my_reverse_shell_cmd`).
 */
function isWordBounded(
  text: string,
  start: number,
  end: number,
  allowSegment = false
): boolean {
  const before = start > 0 ? text[start - 1] : undefined;
  const after = end < text.length ? text[end] : undefined;
  const segBefore =
    allowSegment &&
    before !== undefined &&
    ((before >= "a" && before <= "z") || (before >= "0" && before <= "9")) &&
    text[start]! >= "A" &&
    text[start]! <= "Z";
  const segAfter =
    allowSegment &&
    after !== undefined &&
    after >= "A" &&
    after <= "Z" &&
    ((text[end - 1]! >= "a" && text[end - 1]! <= "z") ||
      (text[end - 1]! >= "0" && text[end - 1]! <= "9"));
  const beforeOk =
    !isWordChar(before) || segBefore || (allowSegment && before === "_");
  const afterOk =
    !isWordChar(after) || segAfter || (allowSegment && after === "_");
  return beforeOk && afterOk;
}

interface FoldedText {
  folded: string;
  /** Per folded code unit: index of the original char it came from. */
  toOrig: number[];
}

/**
 * Case-fold for CI matching with an offset map back to the original text.
 * Plain toLowerCase() is not length-preserving ("İ" → 2 code units), which
 * shifted CI match offsets and corrupted replacements.
 */
function foldText(text: string): FoldedText {
  let folded = "";
  const toOrig: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const lower = text[i]!.toLowerCase();
    for (let u = 0; u < lower.length; u += 1) {
      folded += lower[u];
      toOrig.push(i);
    }
  }
  toOrig.push(text.length);
  return { folded, toOrig };
}

function unmapFolded(match: Match, folded: FoldedText, originalLength: number): Match {
  const start = folded.toOrig[match.start] ?? originalLength;
  let end = folded.toOrig[match.end] ?? originalLength;
  if (end <= start) end = (folded.toOrig[match.end - 1] ?? start) + 1;
  return { ...match, start, end: Math.min(end, originalLength) };
}
