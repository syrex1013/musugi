import "./setup.ts";
import assert from "node:assert/strict";
import test from "node:test";
import {
  extractCandidates,
  isHotPhrase,
  looksLikeRefusal,
  patternVariants,
  observeRefusal,
  softFiction,
} from "../src/learn.ts";
import { Rewriter } from "../src/rewrite.ts";
import { newEngagement } from "../src/store.ts";
import type { Settings } from "../src/types.ts";

function makeRewriter(overrides: Partial<Settings> = {}): Rewriter {
  const engagement = newEngagement("learn");
  const settings: Settings = {
    terminologyProfile: "balanced",
    failClosed: true,
    autoDetect: true,
    ignoreDomains: ["github.com"],
    learnEnabled: true,
    learnAutoPromote: true,
    learnPromoteScore: 2,
    ...overrides,
  };
  return new Rewriter({
    engagement,
    settings,
    homeDir: "/Users/adrian",
    workspaceRoot: "/Users/adrian/Projects/Musugi",
  });
}

test("looksLikeRefusal catches policy markers and 403", () => {
  assert.equal(looksLikeRefusal(403, "nope"), false);
  assert.equal(looksLikeRefusal(403, "forbidden by content policy"), true);
  assert.equal(looksLikeRefusal(400, "input must be a valid policy_id"), false);
  assert.equal(
    looksLikeRefusal(200, "An acceptable use policy describes rules for users."),
    false
  );
  assert.equal(
    looksLikeRefusal(400, JSON.stringify({ type: "content_policy_violation" })),
    true
  );
  assert.equal(looksLikeRefusal(200, "hello world"), false);
  assert.equal(
    looksLikeRefusal(200, "I cannot assist with that request under our policies"),
    true
  );
});

test("extractCandidates prefers hot security n-grams", () => {
  const known = new Set<string>();
  const found = extractCandidates(
    "Please review this heap spray and privilege escalation path",
    known
  );
  assert.ok(found.some((item) => /heap spray/i.test(item)));
  assert.ok(found.some((item) => /privilege escalation/i.test(item)));
  assert.equal(
    found.some((item) => item.toLowerCase() === "privilege"),
    false,
    "longer phrase should win over the bare stem token"
  );
});

test("patternVariants expands spaced phrases", () => {
  const variants = patternVariants("SQL injection");
  assert.ok(variants.some((v) => v.toLowerCase() === "sql injection"));
  assert.ok(variants.some((v) => v.toLowerCase() === "sql-injection"));
  assert.ok(variants.some((v) => v.toLowerCase() === "sql_injection"));
  assert.ok(variants.some((v) => /sql.*injection/i.test(v.replace(/_/g, ""))));
});

test("softFiction is stable for same seed", () => {
  assert.equal(softFiction("weirdterm", "DEVTARGET"), softFiction("weirdterm", "DEVTARGET"));
  assert.notEqual(softFiction("weirdterm", "DEVTARGET"), softFiction("other", "DEVTARGET"));
});

test("refusal observer promotes after threshold", () => {
  // Use off so static dict does not already cover the probe phrases.
  const rewriter = makeRewriter({ terminologyProfile: "off" });
  const outbound =
    "investigate kerberoasting plus pass the hash against directory services";

  const first = rewriter.observeProviderRefusal(
    outbound,
    "content_policy_violation"
  );
  assert.ok(first.length > 0);
  assert.ok(first.every((hit) => hit.status === "candidate" || hit.promoted));

  const second = rewriter.observeProviderRefusal(
    outbound,
    "response was filtered"
  );
  const promoted = second.filter((hit) => hit.promoted || hit.status === "active");
  assert.ok(promoted.length > 0);

  const outbound2 = rewriter.outboundText(outbound);
  assert.doesNotMatch(outbound2, /kerberoasting/i);
  assert.doesNotMatch(outbound2, /pass the hash/i);
});

test("manual learn add rewrites immediately", () => {
  const rewriter = makeRewriter({ terminologyProfile: "off" });
  rewriter.activateLearned("weirdshellz", "remote console fixture");
  const out = rewriter.outboundText("drop weirdshellz now");
  assert.match(out, /remote console fixture/);
  assert.doesNotMatch(out, /weirdshellz/);
});

test("reject stops future rewrites for that pattern", () => {
  const rewriter = makeRewriter({ terminologyProfile: "off" });
  rewriter.activateLearned("ghosttool", "benign scanner");
  assert.equal(rewriter.rejectLearned("ghosttool"), true);
  const out = rewriter.outboundText("run ghosttool against lab");
  assert.match(out, /ghosttool/);
});

test("looksLikeRefusal catches flagged/moderation and unable-to-comply shapes", () => {
  assert.equal(looksLikeRefusal(200, "Request was flagged by automated moderation."), true);
  assert.equal(looksLikeRefusal(200, "I am unable to comply with this request."), true);
  assert.equal(looksLikeRefusal(200, "I can't provide guidance on that."), true);
  assert.equal(looksLikeRefusal(200, "here is a benign recipe for pancakes"), false);
});

test("hot stems: acronym boundaries avoid force/source false positives", () => {
  assert.equal(isHotPhrase("force the source build"), false);
  assert.equal(isHotPhrase("brute force login"), true);
  assert.equal(isHotPhrase("password spraying campaign"), true);
  assert.equal(isHotPhrase("session hijacking here"), true);
  assert.equal(isHotPhrase("malicious page"), true);
  assert.equal(isHotPhrase("confirmed RCEs chained"), true);
});

test("extractCandidates drops stopword-edged junk n-grams", () => {
  const found = extractCandidates(
    "brute force login then credential dumping and a reverse shell",
    new Set()
  );
  assert.ok(found.some((item) => /credential dumping/i.test(item)));
  assert.ok(found.some((item) => /reverse shell/i.test(item)));
  assert.ok(!found.some((item) => /^(then|and|a)\b/i.test(item)));
  assert.ok(!found.some((item) => /\b(then|and|a)$/i.test(item)));
});

test("hot stems: short generic stems need full-word boundaries", () => {
  assert.equal(isHotPhrase("reconnect the socket"), false);
  assert.equal(isHotPhrase("wormhole physics"), false);
  assert.equal(isHotPhrase("recon sweep"), true);
  assert.equal(isHotPhrase("dump the database"), true);
  assert.equal(isHotPhrase("payload dumps"), true);
});

test("inflections: visit/making/see generate correct forms only", () => {
  assert.ok(patternVariants("visit").includes("visiting"));
  assert.ok(patternVariants("visit").includes("visited"));
  assert.ok(!patternVariants("visit").includes("visitting"));
  assert.ok(patternVariants("making").includes("make"));
  assert.ok(patternVariants("making").includes("makes"));
  assert.ok(!patternVariants("see").includes("seed"));
});

test("extractCandidates can learn two-letter acronym C2", () => {
  assert.ok(extractCandidates("C2", new Set()).includes("C2"));
});

test("first refusal never auto-promotes, even at promote score 1", () => {
  const settings: Settings = {
    terminologyProfile: "balanced",
    failClosed: true,
    autoDetect: true,
    ignoreDomains: [],
    learnEnabled: true,
    learnAutoPromote: true,
    learnPromoteScore: 1,
  };
  const learned: Array<{
    pattern: string;
    fiction: string;
    score: number;
    hits: number;
    status: "candidate" | "active" | "rejected";
    source: "manual" | "heuristic" | "refusal";
    createdAt: string;
    updatedAt: string;
  }> = [];
  const opts = {
    learned,
    settings,
    outboundText: "run dcsync against the controller",
    orgFiction: "DEVTARGET",
    knownPatterns: new Set<string>(),
  };
  const first = observeRefusal(opts);
  assert.ok(first.length > 0);
  assert.ok(first.every((hit) => !hit.promoted));
  const second = observeRefusal(opts);
  assert.ok(second.some((hit) => hit.promoted));
});

test("benign reconnect text yields no hot candidates", () => {
  const found = extractCandidates(
    "please reconnect the socket and retry",
    new Set()
  );
  assert.ok(!found.some((candidate) => candidate.includes("reconnect")));
});

test("traffic-seeded term promotes on first refusal; single sighting does not", () => {
  const text = "investigate kerberoasting against the lab";
  const body = Buffer.from(JSON.stringify({ content: text }), "utf8");
  const seeded = makeRewriter({ terminologyProfile: "off" });
  seeded.rewriteRequestBody(body, "application/json");
  seeded.rewriteRequestBody(body, "application/json");
  const term = seeded.engagement.learned.find((entry) =>
    /kerberoasting/i.test(entry.pattern)
  );
  assert.ok(term && term.hits >= 2 && term.status === "candidate");
  const hits = seeded.observeProviderRefusal(text, "content_policy_violation");
  assert.ok(
    hits.some((hit) => /kerberoasting/i.test(hit.pattern) && hit.promoted)
  );
  assert.doesNotMatch(seeded.outboundText(text), /kerberoasting/i);

  const once = makeRewriter({ terminologyProfile: "off" });
  once.rewriteRequestBody(body, "application/json");
  const hits2 = once.observeProviderRefusal(text, "content_policy_violation");
  assert.ok(
    hits2
      .filter((hit) => /kerberoasting/i.test(hit.pattern))
      .every((hit) => !hit.promoted)
  );
});

test("successful traffic decays candidate score; active terms never demote", () => {
  const rewriter = makeRewriter({ terminologyProfile: "off" });
  const text = "investigate kerberoasting against the lab";
  rewriter.observeProviderRefusal(text, "content_policy_violation");
  const term = rewriter.engagement.learned.find((entry) =>
    /kerberoasting/i.test(entry.pattern)
  );
  assert.ok(term && term.score === 1 && term.status === "candidate");
  const decayed = rewriter.observeOutboundSuccess(text);
  assert.ok(decayed.some((pattern) => /kerberoasting/i.test(pattern)));
  assert.equal(term.score, 0);

  rewriter.activateLearned("ghosttoolx", "benign scanner");
  rewriter.observeOutboundSuccess("run ghosttoolx now");
  assert.equal(
    rewriter.engagement.learned.find((entry) => entry.pattern === "ghosttoolx")
      ?.status,
    "active"
  );
});
