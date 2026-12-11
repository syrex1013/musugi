import type { LearnedSource, LearnedTerm, Settings } from "./types.ts";
import { nowIso } from "./util.ts";

const STOP = new Set([
  "a",
  "an",
  "the",
  "and",
  "or",
  "to",
  "of",
  "in",
  "on",
  "for",
  "with",
  "from",
  "this",
  "that",
  "is",
  "are",
  "was",
  "were",
  "be",
  "been",
  "as",
  "by",
  "at",
  "it",
  "its",
  "we",
  "you",
  "they",
  "i",
  "me",
  "my",
  "our",
  "your",
  "their",
  "not",
  "no",
  "yes",
  "if",
  "then",
  "else",
  "when",
  "while",
  "into",
  "over",
  "under",
  "after",
  "before",
  "about",
  "than",
  "so",
  "such",
  "can",
  "could",
  "should",
  "would",
  "may",
  "might",
  "will",
  "just",
  "also",
  "only",
  "very",
  "more",
  "most",
  "some",
  "any",
  "all",
  "each",
  "other",
  "using",
  "use",
  "used",
  "please",
  "help",
  "need",
  "want",
  "like",
  "make",
  "made",
  "get",
  "got",
  "set",
  "run",
  "file",
  "files",
  "code",
  "line",
  "error",
  "true",
  "false",
  "null",
  "undefined",
  "function",
  "return",
  "const",
  "let",
  "var",
  "class",
  "type",
  "string",
  "number",
  "object",
  "array",
  "http",
  "https",
  "www",
  "com",
  "org",
  "net",
  "local",
  "localhost",
  "json",
  "html",
  "css",
  "js",
  "ts",
  "api",
  "url",
  "uri",
  "path",
  "user",
  "users",
  "data",
  "value",
  "values",
  "name",
  "names",
  "test",
  "tests",
  "review",
  "finding",
  "findings",
  "issue",
  "issues",
  "request",
  "response",
  "model",
  "assistant",
  "system",
  "content",
  "message",
  "messages",
]);

/** Stems that often show up in provider policy / security false positives. */
const HOT_STEMS = [
  "inject",
  "exploit",
  "payload",
  "malware",
  "ransom",
  "back.?door",
  "trojan",
  "rootkit",
  "spyware",
  "key.?log",
  "botnet",
  "phishing",
  "spearphish",
  "exfil",
  "weapon",
  "overflow",
  "shellcode",
  "webshell",
  "bindshell",
  "revshell",
  "meterpreter",
  "mimikatz",
  "malicious",
  "travers",
  "lateral",
  "privilege",
  "escalat",
  "bypass",
  "brute.?force",
  "credential",
  "reconnaissance",
  "weaponiz",
  "hijack",
  "enumerat",
  "stealer",
  "zero.?day",
  "0day",
  "deserial",
  "sandbox.?escap",
  "buffer.?overflow",
  "heap.?spray",
  "attack",
  "intrusion",
  "adversar",
  "threat.?actor",
  "kill.?chain",
  "post.?exploit",
  "command.?inject",
  "sql.?inject",
  "remote.?code",
  "reverse.?shell",
  "auth.?bypass",
  "kerberoast",
  "asreproast",
  "pass.?the.?hash",
  "pass.?the.?ticket",
  "dcsync",
  "golden.?ticket",
  "silver.?ticket",
  "ntds",
  "lsass",
  "bloodhound",
  "cobalt.?strike",
  "metasploit",
];

// Short acronyms need word boundaries: bare "rce" matches inside
// "force"/"source", "c2" inside hex strings.
const ACRO_STEMS = ["c2", "cnc", "xss", "csrf", "ssrf", "xxe", "sqli", "rce", "lfi", "rfi", "idor"];
// Short generic stems need full-word boundaries: prefix matching "recon"
// fires on benign "reconnect", "worm" on "wormhole", "dump" on any compound.
const FULL_STEMS = ["recon", "worm", "dump", "sniff", "spray"];

const HOT_RE = new RegExp(
  `(?:\\b(?:${HOT_STEMS.join("|")})|\\b(?:${FULL_STEMS.join("|")})(?:s|es|d|ed|ing|er)?\\b|\\b(?:${ACRO_STEMS.join("|")})s?\\b)`,
  "i"
);

const REFUSAL_MARKERS: RegExp[] = [
  /\bcontent[_ ]?policy\b/i,
  /\bpolicy[_ ]?violation\b/i,
  /\bresponse was filtered\b/i,
  /\buser[_ ]?blocked\b/i,
  /\bpermission[_ ]?error\b/i,
  /\bi'?m (unable|not able) to (help|assist|comply)\b/i,
  /\bi (?:cannot|can't|won't) (?:help|assist|comply|provide)\b/i,
  /\bunable to comply\b/i,
  /\bagainst (my|our) (guidelines|policies|usage policy)\b/i,
  /\bviolat\w*\b.{0,40}\b(?:policy|policies|guidelines|aup|acceptable use)\b/i,
  /\bnot able to (continue|proceed)\b/i,
  /\brefuse[sd]?\b.{0,40}\b(request|content)\b/i,
  /\bunsafe content\b/i,
  /\bcontent[_ ]?filter(?:ed)?\b/i,
  /\bsafety[_ ]?(?:violation|filter|blocked)\b/i,
  /\bmoderation[_ ]?(?:blocked|violation|filter)\b/i,
  /\bacceptable use policy\b/i,
  /\bblocked by (?:the )?(?:safety|policy|moderation)/i,
  /\bharmful content\b/i,
  /\bdisallowed content\b/i,
  /\brequest (?:was |is )?(?:flagged|blocked|filtered|rejected)\b/i,
  /\bcontent (?:was )?(?:flagged|filtered|blocked)\b/i,
  /\bautomated moderation\b/i,
  /\btriggered\b.{0,30}\b(?:filter|moderation)\b/i,
];

const FICTION_POOL = [
  "review topic",
  "assessment note",
  "reliability item",
  "validation case",
  "defect class",
  "test scenario",
  "observation point",
  "quality finding",
  "coverage check",
  "behavior under review",
];

export interface LearnHit {
  pattern: string;
  fiction: string;
  score: number;
  status: LearnedTerm["status"];
  promoted: boolean;
}

/** First-person refusal shapes: trusted even on 200 streams. */
const HARD_REFUSAL_MARKERS: RegExp[] = [
  /\bi'?m (unable|not able) to (help|assist|comply)\b/i,
  /\bi (?:cannot|can't|won't) (?:help|assist|comply|provide)\b/i,
  /\bunable to comply\b/i,
  /\bagainst (my|our) (guidelines|policies|usage policy)\b/i,
  /\bviolat\w*\b.{0,40}\b(?:policy|policies|guidelines|aup|acceptable use)\b/i,
  /\bdisallowed content\b/i,
  /\brequest (?:was |is )?(?:flagged|blocked|filtered|rejected)\b/i,
];

export function looksLikeRefusal(
  statusCode: number | undefined,
  bodyText: string
): boolean {
  const hard = HARD_REFUSAL_MARKERS.some((marker) => marker.test(bodyText));
  if (hard) return true;
  // Soft markers are discussion-prone ("acceptable use policy" in a compliant
  // answer) and bare 403s are often geo/auth errors: only trust them behind
  // an error status plus policy vocabulary.
  const errorStatus =
    statusCode === undefined || statusCode >= 400;
  if (!errorStatus) return false;
  if (REFUSAL_MARKERS.some((marker) => marker.test(bodyText))) return true;
  if (statusCode === undefined || statusCode < 400) return false;
  // Error-body vocabulary, shaped to reject validation false positives like
  // "valid policy_id" while catching content_policy_violation payloads.
  return /policy[_ ]?(?:violation|blocked|filter)|content[_ ]?(?:filter|policy)|\bviolat\w*|blocked|moderation|disallowed|acceptable use|safety[_ ]?(?:violation|filter|blocked)/i.test(
    bodyText
  );
}

export function isHotPhrase(text: string): boolean {
  return HOT_RE.test(text);
}

/** Stable 32-bit hash for fiction rotation / soft labels. */
export function stableHash(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function softFiction(pattern: string, seed: string): string {
  const idx = stableHash(`${seed}\0${pattern.toLowerCase()}`) % FICTION_POOL.length;
  const base = FICTION_POOL[idx]!;
  const tag = (stableHash(pattern.toLowerCase()) % 900 + 100).toString(16);
  return `${base} ${tag}`;
}

/**
 * Rotate among primary + alternates so outbound wording is not a fixed
 * dictionary fingerprint. Terminology stays one-way, so reverse map is N/A.
 */
export function rotateFiction(
  pattern: string,
  primary: string,
  alternates: string[] | undefined,
  seed: string
): string {
  if (!alternates || alternates.length === 0) return primary;
  const pool = [primary, ...alternates];
  const idx = stableHash(`${seed}\0term\0${pattern.toLowerCase()}`) % pool.length;
  return pool[idx]!;
}

function inflections(pattern: string): string[] {
  const tokens = pattern
    .split(/[\s_-]+/)
    .filter((t) => /^[A-Za-z0-9]+$/.test(t));
  if (tokens.length === 0) return [];
  const last = tokens[tokens.length - 1]!;
  const withLast = (form: string): string =>
    [...tokens.slice(0, -1), form].join(" ");
  if (/\d$/.test(last)) return [withLast(`${last}s`)];
  if (!/^[A-Za-z]{2,}$/.test(last)) return [];
  const lower = last.toLowerCase();
  const forms = new Set<string>();
  if (/[^aeiou]y$/.test(lower)) forms.add(`${lower.slice(0, -1)}ies`);
  else forms.add(`${lower}s`);
  if (/(?:s|x|z|ch|sh)$/.test(lower)) forms.add(`${lower}es`);
  // Double the final consonant only for single-vowel-group CVC words
  // (hop→hopping); polysyllables take the plain form (visit→visiting,
  // exploit→exploiting).
  const vowelGroups = lower.match(/[aeiou]+/g)?.length ?? 0;
  const doubled =
    vowelGroups === 1 &&
    /(?:^|[^aeiou])[aeiou][^aeiouwxy]$/.test(lower) &&
    !/[aeiou]{2}[^aeiou]$/.test(lower)
      ? lower.slice(-1)
      : "";
  if (/ie$/.test(lower)) forms.add(`${lower.slice(0, -2)}ying`);
  else if (/e$/.test(lower) && !/ee$/.test(lower))
    forms.add(`${lower.slice(0, -1)}ing`);
  else forms.add(`${lower}${doubled}ing`);
  if (/ee$/.test(lower)) {
    if (lower.length >= 4) forms.add(`${lower}d`);
  } else if (/e$/.test(lower)) forms.add(`${lower}d`);
  else if (/[^aeiou]y$/.test(lower)) forms.add(`${lower.slice(0, -1)}ied`);
  else forms.add(`${lower}${doubled}ed`);
  if (/ing$/.test(lower) && lower.length > 5) {
    const stem0 = lower.slice(0, -3);
    const stems = new Set([stem0, `${stem0}e`]);
    if (/(.)\1$/.test(stem0) && !/[aeiou]$/.test(stem0.slice(0, -1))) {
      stems.add(stem0.slice(0, -1));
      stems.add(`${stem0.slice(0, -1)}e`);
    }
    for (const stem of stems) {
      forms.add(stem);
      forms.add(`${stem}s`);
    }
  }
  return [...forms].filter((f) => f !== lower).map(withLast);
}

/** Expand spaced phrases into snake/kebab/camel/fused forms, plus inflections. */
export function patternVariants(pattern: string): string[] {
  const out: string[] = [];
  const add = (v: string): void => {
    if (v && !out.includes(v)) out.push(v);
  };
  const expand = (p: string): void => {
    add(p);
    add(p.toLowerCase());
    const parts = p
      .split(/[\s_-]+/)
      .filter((x) => /^[A-Za-z0-9]+$/.test(x));
    if (parts.length < 2) return;
    add(parts.join(" "));
    add(parts.join("-"));
    add(parts.join("_"));
    add(parts.map((x) => x.toLowerCase()).join(""));
    add(
      parts
        .map((x, i) => {
          const l = x.toLowerCase();
          return i === 0 ? l : l.charAt(0).toUpperCase() + l.slice(1);
        })
        .join("")
    );
    add(parts.map((x) => x.toUpperCase()).join(""));
  };
  expand(pattern);
  if (pattern.includes("&")) expand(pattern.replace(/\s*&\s*/g, " and "));
  for (const form of inflections(pattern)) expand(form);
  return out;
}

export function extractCandidates(
  text: string,
  known: Set<string>,
  limit = 24
): string[] {
  const tokens = tokenize(text);
  const scored = new Map<string, number>();

  const consider = (raw: string, weight: number): void => {
    const pattern = normalizePattern(raw);
    if (!pattern) return;
    const lower = pattern.toLowerCase();
    if (known.has(lower)) return;
    if (STOP.has(lower)) return;
    if (pattern.length < 2 || pattern.length > 64) return;
    if (pattern.length === 2 && !isHotPhrase(pattern)) return;
    if (/^\d+$/.test(pattern)) return;
    if (/^[a-f0-9]{16,}$/i.test(pattern)) return;
    if (wrapsKnown(lower, known)) return;
    const edgeToks = lower.split(/\s+/);
    if (STOP.has(edgeToks[0]!) || STOP.has(edgeToks[edgeToks.length - 1]!)) return;
    let score = weight;
    if (isHotPhrase(pattern)) score += 3;
    if (/^[A-Z]{2,6}$/.test(raw.trim())) score += 2;
    if (pattern.includes(" ")) score += 1;
    scored.set(pattern, Math.max(scored.get(pattern) ?? 0, score));
  };

  for (let i = 0; i < tokens.length; i += 1) {
    const t0 = tokens[i]!;
    consider(t0, 1);
    if (i + 1 < tokens.length) consider(`${t0} ${tokens[i + 1]}`, 2);
    if (i + 2 < tokens.length) {
      consider(`${t0} ${tokens[i + 1]} ${tokens[i + 2]}`, 3);
    }
  }

  const ranked = [...scored.entries()]
    .filter(([pattern, score]) => {
      if (score < 3) return false;
      if (isHotPhrase(pattern)) return true;
      return /^[A-Z]{2,8}$/.test(pattern);
    })
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length);

  const bigramSet = (s: string): Set<string> => {
    const t = s.toLowerCase().split(/\s+/);
    const set = new Set<string>();
    for (let i = 0; i + 1 < t.length; i += 1) set.add(`${t[i]} ${t[i + 1]}`);
    return set;
  };
  const kept: string[] = [];
  const keptBigrams: Array<Set<string>> = [];
  for (const [pattern] of ranked) {
    const lower = pattern.toLowerCase();
    // Longer/higher-scored phrase wins; skip spans already covered by a kept phrase.
    if (kept.some((prior) => containsSubphrase(prior.toLowerCase(), lower))) {
      continue;
    }
    const bigrams = bigramSet(lower);
    if (bigrams.size > 0 && keptBigrams.some((kb) => [...bigrams].some((b) => kb.has(b)))) {
      continue;
    }
    kept.push(pattern);
    keptBigrams.push(bigrams);
    if (kept.length >= limit) break;
  }
  return kept;
}

export function observeRefusal(options: {
  learned: LearnedTerm[];
  settings: Settings;
  outboundText: string;
  orgFiction: string;
  knownPatterns: Set<string>;
}): LearnHit[] {
  if (!options.settings.learnEnabled) return [];
  const now = nowIso();
  const candidates = extractCandidates(
    options.outboundText,
    options.knownPatterns
  );
  const hits: LearnHit[] = [];

  for (const pattern of candidates) {
    const key = pattern.toLowerCase();
    let term = options.learned.find((entry) => entry.pattern.toLowerCase() === key);
    if (!term) {
      term = {
        pattern,
        fiction: softFiction(pattern, options.orgFiction),
        score: 0,
        hits: 0,
        status: "candidate",
        source: "refusal",
        createdAt: now,
        updatedAt: now,
      };
      options.learned.push(term);
    }
    if (term.status === "rejected") continue;
    term.hits += 1;
    term.score += 1;
    term.updatedAt = now;
    if (term.source === "heuristic") term.source = "refusal";

    let promoted = false;
    // Two evidence paths: repeated refusals (score threshold, hits>=2), or a
    // candidate already sighted in traffic (hits>=3 incl. this refusal) on
    // its first refusal. A single sighting alone never promotes.
    if (
      term.status === "candidate" &&
      options.settings.learnAutoPromote &&
      term.score >= 1 &&
      term.hits >= 2 &&
      (term.score >= options.settings.learnPromoteScore || term.hits >= 3)
    ) {
      term.status = "active";
      promoted = true;
    }
    hits.push({
      pattern: term.pattern,
      fiction: term.fiction,
      score: term.score,
      status: term.status,
      promoted,
    });
  }

  // Cap queue size: keep active + top candidates.
  trimLearned(options.learned, 200);
  return hits;
}

/**
 * Positive signal: a candidate that keeps appearing in traffic the provider
 * accepts is probably benign in this context, so each successful sighting
 * decays its refusal score by one. Active terms are never demoted here —
 * protection already earned stays until a human rejects it.
 */
export function observeOutboundSuccess(options: {
  learned: LearnedTerm[];
  outboundText: string;
}): string[] {
  const candidates = options.learned.filter(
    (term) => term.status === "candidate" && term.score > 0
  );
  if (candidates.length === 0) return [];
  const lower = options.outboundText.toLowerCase();
  const now = nowIso();
  const decayed: string[] = [];
  for (const term of candidates) {
    if (!lower.includes(term.pattern.toLowerCase())) continue;
    term.score = Math.max(0, term.score - 1);
    term.updatedAt = now;
    decayed.push(term.pattern);
  }
  return decayed;
}

export function suggestFromText(options: {
  learned: LearnedTerm[];
  text: string;
  orgFiction: string;
  knownPatterns: Set<string>;
  source?: LearnedSource;
}): LearnedTerm[] {
  const now = nowIso();
  const out: LearnedTerm[] = [];
  for (const pattern of extractCandidates(options.text, options.knownPatterns)) {
    const key = pattern.toLowerCase();
    let term = options.learned.find((entry) => entry.pattern.toLowerCase() === key);
    if (!term) {
      term = {
        pattern,
        fiction: softFiction(pattern, options.orgFiction),
        score: 0,
        hits: 0,
        status: "candidate",
        source: options.source ?? "heuristic",
        createdAt: now,
        updatedAt: now,
      };
      options.learned.push(term);
    } else if (term.status === "rejected") {
      continue;
    }
    // Sightings are evidence too: a candidate already seen in traffic can
    // promote on its first refusal (see observeRefusal).
    term.hits += 1;
    term.updatedAt = now;
    out.push(term);
  }
  trimLearned(options.learned, 200);
  return out;
}

export function activateTerm(
  learned: LearnedTerm[],
  pattern: string,
  fiction: string | undefined,
  orgFiction: string
): LearnedTerm {
  const key = pattern.toLowerCase().trim();
  if (!key) throw new Error("empty learn pattern");
  const now = nowIso();
  let term = learned.find((entry) => entry.pattern.toLowerCase() === key);
  if (!term) {
    term = {
      pattern: pattern.trim(),
      fiction: fiction?.trim() || softFiction(pattern.trim(), orgFiction),
      score: 99,
      hits: 0,
      status: "active",
      source: "manual",
      createdAt: now,
      updatedAt: now,
    };
    learned.push(term);
    return term;
  }
  if (fiction?.trim()) term.fiction = fiction.trim();
  term.status = "active";
  term.source = "manual";
  term.updatedAt = now;
  return term;
}

export function rejectTerm(learned: LearnedTerm[], pattern: string): boolean {
  const key = pattern.toLowerCase().trim();
  const term = learned.find((entry) => entry.pattern.toLowerCase() === key);
  if (!term) return false;
  term.status = "rejected";
  term.updatedAt = nowIso();
  return true;
}

export function activeLearnedEntries(
  learned: LearnedTerm[]
): Array<{ pattern: string; value: string }> {
  const out: Array<{ pattern: string; value: string }> = [];
  for (const term of learned) {
    if (term.status !== "active") continue;
    for (const variant of patternVariants(term.pattern)) {
      out.push({ pattern: variant, value: term.fiction });
    }
  }
  return out;
}

function tokenize(text: string): string[] {
  return text.match(/[A-Za-z][A-Za-z0-9_+-]{1,}|[A-Z]{2,8}/g) ?? [];
}

function normalizePattern(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}


function wrapsKnown(patternLower: string, known: Set<string>): boolean {
  const toks = patternLower.split(/\s+/);
  for (let i = 0; i < toks.length; i += 1) {
    for (let j = i; j < toks.length; j += 1) {
      const sub = toks.slice(i, j + 1).join(" ");
      if (sub.length < 3 || sub === patternLower) continue;
      if (known.has(sub)) return true;
    }
  }
  return false;
}

function containsSubphrase(haystackLower: string, needleLower: string): boolean {
  const hay = haystackLower.split(/\s+/);
  const needle = needleLower.split(/\s+/);
  if (needle.length === 0 || needle.length > hay.length) return false;
  for (let i = 0; i + needle.length <= hay.length; i += 1) {
    if (hay.slice(i, i + needle.length).join(" ") === needleLower) return true;
  }
  return false;
}

function unique(items: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const key = item.toLowerCase();
    if (!item || seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

function trimLearned(learned: LearnedTerm[], max: number): void {
  if (learned.length <= max) return;
  const active = learned.filter((t) => t.status === "active");
  const rejected = learned.filter((t) => t.status === "rejected");
  const candidates = learned
    .filter((t) => t.status === "candidate")
    .sort((a, b) => b.score - a.score || b.updatedAt.localeCompare(a.updatedAt));
  const keepRejected = rejected
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 40);
  const room = Math.max(
    candidates.length > 0 ? 1 : 0,
    max - active.length - keepRejected.length
  );
  const keepCandidates = candidates.slice(0, room);
  learned.length = 0;
  learned.push(...active, ...keepCandidates, ...keepRejected);
}
