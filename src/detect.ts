import type { Kind } from "./types.ts";

export interface DetectOptions {
  ignoreDomains: string[];
  scope: string[];
  homeDir: string;
  workspaceRoot: string;
  autoDetect: boolean;
}

export interface Detected {
  kind: Kind;
  value: string;
}

// Deliberately excludes TLDs that double as common file extensions
// (sh, js, py, rs, ts, md, json, html, css, ...).
const TLDS = new Set(
  `com org net edu gov mil int io co ai app dev cloud tech info biz me tv cc xyz
  online site store shop blog page website space top club pro live life world
  today news media agency solutions systems services network digital studio
  design software codes tools email social group team work jobs careers finance
  capital bank insurance health care clinic hospital school university academy
  education training law legal attorney realestate properties homes house land
  construction build engineering consulting partners ventures fund investments
  markets trading exchange crypto money pay payments games gaming fun art music
  video photo photography film productions audio radio stream chat community
  forum wiki press review reviews guide tips zone city town village estate farm
  garden food restaurant cafe bar pub beer wine coffee pizza recipes fitness gym
  yoga beauty spa fashion style shoes jewelry gifts deals discount sale auction
  market boutique outlet supply supplies equipment parts auto cars motorcycles
  bikes boats travel tours flights hotels holiday vacation tickets events
  wedding party link click download host hosting domain name lol wtf ninja guru
  expert coach directory inbox mail support help center hub holdings industries
  international global earth rocks cool best play game works lab labs science
  bot voice images movie
  uk de fr jp cn br au nz za es it nl se no dk fi pl be ch at ie pt gr cz hu ro
  ua ru kr in mx ar cl pe co id th vn ph my sg hk tw tr il eg ng ke gh ar
  uy py bo ec gt hn ni pa sv cr do ve jm tt bs bz gy sr lc vc ag dm gd kn
  mu sc tz ug zm zw bw na mz ao mg et mobi red uno lat moe`
    .split(/\s+/)
    .filter(Boolean)
);

// TLDs that are also extremely common property names / file extensions.
// Mapping user.email or req.body as a "host" corrupts ordinary code, so these
// are only mapped when the operator adds them explicitly.
const LOW_CONFIDENCE_TLDS = new Set([
  "email",
  "name",
  "link",
  "click",
  "download",
  "host",
  "run",
  "one",
  "two",
  "three",
  "zero",
  "plus",
  "new",
  "now",
  "sh",
  "js",
  "md",
  "py",
  "rs",
  "ts",
  "go",
  "rb",
  "php",
  "html",
  "css",
  "json",
  "yaml",
  "yml",
  "toml",
  "xml",
  "csv",
  "log",
  "tmp",
  "temp",
]);

const IDENTIFIER_LABELS = new Set([
  "user",
  "users",
  "req",
  "res",
  "request",
  "response",
  "body",
  "data",
  "item",
  "items",
  "obj",
  "object",
  "this",
  "self",
  "form",
  "input",
  "output",
  "config",
  "options",
  "params",
  "query",
  "ctx",
  "context",
  "event",
  "events",
  "foo",
  "bar",
  "baz",
  "test",
  "tests",
  "example",
  "sample",
  "demo",
  "tmp",
  "temp",
  "file",
  "files",
  "path",
  "url",
  "host",
  "port",
  "name",
  "email",
  "id",
  "key",
  "value",
  "node",
  "npm",
  "pkg",
  "mod",
]);

const TWO_LEVEL_SUFFIXES = new Set([
  "co.uk",
  "org.uk",
  "ac.uk",
  "gov.uk",
  "co.jp",
  "or.jp",
  "ne.jp",
  "com.au",
  "net.au",
  "org.au",
  "co.nz",
  "co.za",
  "com.br",
  "com.mx",
  "com.tr",
  "com.sg",
  "com.hk",
  "com.tw",
  "co.in",
  "co.kr",
  "com.cn",
  "com.ru",
  "com.es",
  "com.it",
  "com.fr",
  "com.de",
  "com.pl",
  "com.ua",
  "com.ar",
  "com.co",
  "com.pe",
  "com.ve",
  "com.ec",
  "com.uy",
  "com.py",
  "com.bo",
  "com.cl",
  "com.do",
  "com.gt",
  "com.hn",
  "com.ni",
  "com.pa",
  "com.sv",
  "com.cr",
]);
const HOST_RE =
  /(?<![\w@.-])((?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,24})(?![\w-]|\.(?=[\w-]))/g;

const EMAIL_RE =
  /\b[A-Za-z0-9._%+-]+@((?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,24})\b/g;

const IPV4_RE = /(?<![\d.])((?:\d{1,3}\.){3}\d{1,3})(?!\d)(?!\.\d)/g;

const IPV6_RE =
  /(?<![0-9A-Fa-f:])((?:[0-9A-Fa-f]{1,4}:){7}[0-9A-Fa-f]{1,4}|(?:[0-9A-Fa-f]{1,4}:){1,7}:|(?:[0-9A-Fa-f]{1,4}:){1,6}:[0-9A-Fa-f]{1,4}|(?:[0-9A-Fa-f]{1,4}:){1,5}(?::[0-9A-Fa-f]{1,4}){1,2}|(?:[0-9A-Fa-f]{1,4}:){1,4}(?::[0-9A-Fa-f]{1,4}){1,3}|(?:[0-9A-Fa-f]{1,4}:){1,3}(?::[0-9A-Fa-f]{1,4}){1,4}|(?:[0-9A-Fa-f]{1,4}:){1,2}(?::[0-9A-Fa-f]{1,4}){1,5}|[0-9A-Fa-f]{1,4}:(?::[0-9A-Fa-f]{1,4}){1,6}|:(?::[0-9A-Fa-f]{1,4}){1,7}|::)(?![0-9A-Fa-f:])/g;

const ARN_RE =
  /\barn:(aws[a-z-]*):([a-z0-9-]+):([a-z0-9-]*):(\d{12}):([^\s"'`,)]+)/g;

const ACCOUNT_RE = /(?<![\d-])(\d{12})(?![\d-])/g;

interface SecretPattern {
  name: string;
  re: RegExp;
  valueGroup?: number;
}

const SECRET_PATTERNS: SecretPattern[] = [
  { name: "aws-access-key", re: /\b(?:AKIA|ASIA|ABIA|ACCA)[0-9A-Z]{16}\b/g },
  { name: "github-token", re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}\b/g },
  { name: "github-pat", re: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g },
  { name: "slack-token", re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g },
  { name: "stripe-key", re: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g },
  { name: "google-api-key", re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { name: "jwt", re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g },
  {
    name: "private-key",
    re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  },
  { name: "bearer", re: /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}/gi },
  { name: "cookie", re: /\b(?:Set-)?Cookie:\s*[^\n\r]+/gi },
  {
    name: "secret-assignment",
    re: /\b(?:api[_-]?key|secret|password|passwd|token|access[_-]?key)\s*[:=]\s*["']?([A-Za-z0-9._~+/=-]{16,})["']?/gi,
    valueGroup: 1,
  },
];

const PRECEDENCE: Record<Kind, number> = {
  secret: 0,
  email: 1,
  ip: 2,
  cloud: 3,
  account: 4,
  domain: 5,
  subdomain: 5,
  path: 6,
  org: 7,
  rule: 8,
};

export function registrableDomain(host: string): string {
  const labels = host.toLowerCase().split(".").filter(Boolean);
  if (labels.length <= 2) return labels.join(".");
  const lastTwo = labels.slice(-2).join(".");
  if (TWO_LEVEL_SUFFIXES.has(lastTwo)) {
    return labels.slice(-3).join(".");
  }
  return lastTwo;
}

export function isIgnoredHost(host: string, ignoreDomains: string[]): boolean {
  const lower = host.toLowerCase();
  return ignoreDomains.some(
    (ignored) =>
      lower === ignored.toLowerCase() ||
      lower.endsWith(`.${ignored.toLowerCase()}`)
  );
}

export function inScope(host: string, scope: string[]): boolean {
  const lower = host.toLowerCase();
  return scope.some((entry) => {
    const clean = entry.toLowerCase();
    return lower === clean || lower.endsWith(`.${clean}`);
  });
}

function isIpv4(value: string): boolean {
  const parts = value.split(".");
  if (parts.length !== 4) return false;
  return parts.every((part) => {
    if (!/^\d{1,3}$/.test(part)) return false;
    const n = Number(part);
    return n >= 0 && n <= 255;
  });
}

function skipIpv4(value: string): boolean {
  if (value.startsWith("127.")) return true;
  if (value === "0.0.0.0" || value === "255.255.255.255") return true;
  return false;
}

function skipIpv6(value: string): boolean {
  const lower = value.toLowerCase();
  return lower === "::" || lower === "::1" || lower === "0:0:0:0:0:0:0:1";
}

function isFiction(value: string): boolean {
  const lower = value.toLowerCase();
  return (
    lower.endsWith(".local") ||
    lower.endsWith(".localhost") ||
    lower.startsWith("devtarget") ||
    lower.startsWith("musugi_secret_") ||
    lower.startsWith("/dev/home") ||
    lower.startsWith("/dev/workspace") ||
    /^\/dev\/path\d+$/.test(lower) ||
    /^127\.0\.0\.\d+$/.test(lower)
  );
}

export function extractHosts(text: string): string[] {
  const hosts: string[] = [];
  for (const match of text.matchAll(HOST_RE)) {
    const host = match[1];
    if (!host) continue;
    const labels = host.split(".");
    const tld = labels[labels.length - 1]?.toLowerCase() ?? "";
    if (!TLDS.has(tld)) continue;
    if (LOW_CONFIDENCE_TLDS.has(tld)) continue;
    if (labels.every((label) => /^\d+$/.test(label))) continue;
    if (host.length > 253) continue;
    if (
      labels.length === 2 &&
      IDENTIFIER_LABELS.has((labels[0] ?? "").toLowerCase())
    ) {
      continue;
    }
    hosts.push(host);
  }
  return hosts;
}

export function detectEntities(text: string, opts: DetectOptions): Detected[] {
  if (!opts.autoDetect) return [];
  const found = new Map<string, Kind>();

  const add = (value: string, kind: Kind): void => {
    if (!value || isFiction(value)) return;
    const existing = found.get(value);
    if (existing === undefined || PRECEDENCE[kind] < PRECEDENCE[existing]) {
      found.set(value, kind);
    }
  };

  for (const pattern of SECRET_PATTERNS) {
    pattern.re.lastIndex = 0;
    for (const match of text.matchAll(pattern.re)) {
      const value =
        pattern.valueGroup === undefined
          ? match[0]
          : match[pattern.valueGroup];
      if (value && value.length >= 16) add(value, "secret");
    }
  }

  for (const match of text.matchAll(EMAIL_RE)) {
    const email = match[0];
    const domain = match[1]?.toLowerCase() ?? "";
    if (!email || domain === "localhost" || domain.endsWith(".local")) continue;
    add(email, "email");
  }

  for (const match of text.matchAll(IPV4_RE)) {
    const value = match[1];
    if (!value || !isIpv4(value) || skipIpv4(value)) continue;
    add(value, "ip");
  }

  for (const match of text.matchAll(IPV6_RE)) {
    const value = match[1];
    if (!value || skipIpv6(value)) continue;
    add(value, "ip");
  }

  for (const match of text.matchAll(ARN_RE)) {
    const value = match[0];
    if (value) add(value, "cloud");
  }

  for (const match of text.matchAll(ACCOUNT_RE)) {
    const value = match[1];
    if (!value || match.index === undefined) continue;
    const before = text.slice(Math.max(0, match.index - 32), match.index);
    if (!/\b(?:account|acct|account[_-]?id|aws[_-]?account)\b/i.test(before)) {
      continue;
    }
    add(value, "account");
  }

  for (const host of extractHosts(text)) {
    if (isIgnoredHost(host, opts.ignoreDomains) && !inScope(host, opts.scope)) {
      continue;
    }
    const labels = host.split(".");
    add(host, labels.length > 2 ? "subdomain" : "domain");
  }

  if (opts.workspaceRoot && text.includes(opts.workspaceRoot)) {
    add(opts.workspaceRoot, "path");
  }
  if (
    opts.homeDir &&
    opts.homeDir !== opts.workspaceRoot &&
    text.includes(opts.homeDir)
  ) {
    add(opts.homeDir, "path");
  }

  return [...found.entries()].map(([value, kind]) => ({ kind, value }));
}
