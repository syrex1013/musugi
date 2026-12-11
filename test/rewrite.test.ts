import "./setup.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { Rewriter, CooldownError, LeakError, RiskGateError } from "../src/rewrite.ts";
import { newEngagement } from "../src/store.ts";
import type { Settings } from "../src/types.ts";

function makeRewriter(overrides: Partial<Settings> = {}): Rewriter {
  const engagement = newEngagement("test");
  const settings: Settings = {
    terminologyProfile: "balanced",
    failClosed: true,
    autoDetect: true,
    ignoreDomains: ["github.com", "meta.ai", "google.com"],
    learnEnabled: true,
    learnAutoPromote: true,
    learnPromoteScore: 3,
    ...overrides,
  };
  return new Rewriter({
    engagement,
    settings,
    homeDir: "/Users/adrian",
    workspaceRoot: "/Users/adrian/Projects/Musugi",
  });
}

test("outbound replaces domains, IPs, and emails; inbound restores them", () => {
  const rewriter = makeRewriter();
  const input =
    "visit https://api.acme-corp.com/login from 10.20.30.40 as alice@acme-corp.com";
  const outbound = rewriter.outboundText(input);
  assert.match(outbound, /api\.devtarget\.local/);
  assert.match(outbound, /127\.0\.0\.2/);
  assert.match(outbound, /user1@devtarget\.local/);
  assert.doesNotMatch(outbound, /acme-corp\.com/);
  assert.doesNotMatch(outbound, /10\.20\.30\.40/);

  const inbound = rewriter.inboundText(outbound);
  assert.match(inbound, /api\.acme-corp\.com/);
  assert.match(inbound, /10\.20\.30\.40/);
  assert.match(inbound, /alice@acme-corp\.com/);
});

test("adding a base domain and its subdomain does not duplicate the base", () => {
  const rewriter = makeRewriter();
  const base = rewriter.addMapping("domain", "acme-corp.com");
  const sub = rewriter.addMapping("domain", "api.acme-corp.com");
  assert.equal(base.fiction, "devtarget.local");
  assert.equal(sub.fiction, "api.devtarget.local");
  const bases = rewriter.engagement.mappings.filter(
    (mapping) =>
      mapping.kind === "domain" && mapping.real === "acme-corp.com"
  );
  assert.equal(bases.length, 1);
});

test("multiple base domains get distinct fiction bases", () => {
  const rewriter = makeRewriter();
  const outbound = rewriter.outboundText(
    "one.example-corp.com two.other-corp.com"
  );
  assert.match(outbound, /devtarget\.local/);
  assert.match(outbound, /devtarget2\.local/);
  assert.doesNotMatch(outbound, /example-corp\.com/);
  assert.doesNotMatch(outbound, /other-corp\.com/);
});

test("terminology is rewritten outbound and is one-way", () => {
  const rewriter = makeRewriter();
  const outbound = rewriter.outboundText(
    "Found SQL injection and a reverse shell"
  );
  assert.match(
    outbound,
    /query parameter review|database input validation issue|structured query defect/
  );
  assert.match(
    outbound,
    /remote debug session|interactive remote console|callback terminal session/
  );
  assert.doesNotMatch(outbound, /SQL injection/i);
  assert.equal(rewriter.inboundText(outbound), outbound);
});

test("strict AUP terms rewrite whole words only", () => {
  const rewriter = makeRewriter({ terminologyProfile: "strict" });
  const outbound = rewriter.outboundText(
    "malware dropped a payload; payloadSize stays; XSS and SSRF confirmed"
  );
  assert.match(
    outbound,
    /unexpected program|noncompliant binary|unwanted software sample/
  );
  assert.match(outbound, /test input|sample body|fixture bytes/);
  assert.match(outbound, /payloadSize/);
  assert.match(
    outbound,
    /output encoding review|markup injection finding|script sink review/
  );
  assert.match(
    outbound,
    /outbound request handling review|server fetch scope issue|url fetch boundary defect/
  );
  assert.doesNotMatch(outbound, /\bmalware\b/i);
  assert.doesNotMatch(outbound, /\bpayload\b/i);
  assert.doesNotMatch(outbound, /\bXSS\b/);
  assert.doesNotMatch(outbound, /\bSSRF\b/);
});

test("balanced skips single-token AUP hot words", () => {
  const rewriter = makeRewriter({ terminologyProfile: "balanced" });
  const outbound = rewriter.outboundText("malware and payload and SQL injection");
  assert.match(outbound, /\bmalware\b/);
  assert.match(outbound, /\bpayload\b/);
  assert.match(outbound, /query parameter review/);
});

test("paths map workspace and home prefixes", () => {
  const rewriter = makeRewriter();
  const outbound = rewriter.outboundText(
    "edit /Users/adrian/Projects/Musugi/src/cli.ts and /Users/adrian/notes.txt"
  );
  assert.match(outbound, /\/dev\/workspace\/src\/cli\.ts/);
  assert.match(outbound, /\/dev\/home\/notes\.txt/);
  const inbound = rewriter.inboundText(outbound);
  assert.match(inbound, /\/Users\/adrian\/Projects\/Musugi\/src\/cli\.ts/);
  assert.match(inbound, /\/Users\/adrian\/notes\.txt/);
});

test("rules round-trip verbatim", () => {
  const rewriter = makeRewriter();
  rewriter.addRule("Project Falcon", "Project Atlas");
  const outbound = rewriter.outboundText("Project Falcon ships Friday");
  assert.equal(outbound, "Project Atlas ships Friday");
  assert.equal(rewriter.inboundText(outbound), "Project Falcon ships Friday");
});

test("fail-closed refuses a body that keeps a mapped value in a skipped field", () => {
  const rewriter = makeRewriter();
  rewriter.addMapping("domain", "acme-corp.com");
  const body = Buffer.from(
    JSON.stringify({ model: "acme-corp.com", input: "hello" })
  );
  assert.throws(
    () => rewriter.rewriteRequestBody(body),
    (error: unknown) => error instanceof LeakError
  );
});

test("a normal body with a mapped value passes and is rewritten", () => {
  const rewriter = makeRewriter();
  const body = Buffer.from(
    JSON.stringify({
      model: "muse-ember-1.1",
      input: [{ type: "message", role: "user", content: "visit acme-corp.com" }],
    })
  );
  const result = rewriter.rewriteRequestBody(body);
  const parsed = JSON.parse(result.body.toString("utf8")) as {
    input: Array<{ content: string }>;
  };
  assert.match(parsed.input[0]!.content, /devtarget\.local/);
  assert.doesNotMatch(parsed.input[0]!.content, /acme-corp\.com/);
  assert.ok(result.added.length >= 1);
});

test("opaque base64 strings are left alone", () => {
  const rewriter = makeRewriter();
  const blob = "A".repeat(400);
  const body = Buffer.from(
    JSON.stringify({ model: "x", input: blob, metadata: { note: "acme-corp.com" } })
  );
  const result = rewriter.rewriteRequestBody(body);
  const parsed = JSON.parse(result.body.toString("utf8")) as {
    input: string;
    metadata: { note: string };
  };
  assert.equal(parsed.input, blob);
  assert.match(parsed.metadata.note, /devtarget\.local/);
});

test("base domain mapping covers unseen subdomains without auto-detect", () => {
  const rewriter = makeRewriter({ autoDetect: false });
  rewriter.addMapping("domain", "acme-corp.com");
  const outbound = rewriter.outboundText("hit api.acme-corp.com/login", false);
  assert.match(outbound, /api\.devtarget\.local/);
  assert.doesNotMatch(outbound, /acme-corp\.com/);
  const inbound = rewriter.inboundText(outbound);
  assert.match(inbound, /api\.acme-corp\.com/);
});

test("inflected terminology rewrites: plurals, verb stems, acronym plurals", () => {
  const rewriter = makeRewriter();
  const outbound = rewriter.outboundText(
    "SQL injections and buffer overflows; port scans and RCEs chained"
  );
  assert.doesNotMatch(outbound, /SQL injections/i);
  assert.doesNotMatch(outbound, /buffer overflows/i);
  assert.doesNotMatch(outbound, /port scans/i);
  assert.doesNotMatch(outbound, /\bRCEs\b/);
});

test("multi-word terms rewrite inside camelCase and snake_case identifiers", () => {
  const rewriter = makeRewriter({ terminologyProfile: "strict" });
  const outbound = rewriter.outboundText(
    "runReverseShell() and my_reverse_shell_cmd; payloadSize stays"
  );
  assert.doesNotMatch(outbound, /ReverseShell/);
  assert.doesNotMatch(outbound, /reverse_shell/);
  assert.match(outbound, /payloadSize/);
});

test("multi-word terms match across newlines and extra whitespace", () => {
  const rewriter = makeRewriter();
  const outbound = rewriter.outboundText(
    "SQL\ninjection and credential   stuffing found"
  );
  assert.doesNotMatch(outbound, /SQL/i);
  assert.doesNotMatch(outbound, /credential\s+stuffing/i);
});

test("upload and bare code execution phrases rewrite in balanced", () => {
  const rewriter = makeRewriter();
  const outbound = rewriter.outboundText(
    "arbitrary file upload leads to code execution"
  );
  assert.doesNotMatch(outbound, /arbitrary file upload/i);
  assert.match(outbound, /code execution review/);
});

test("antiban breaker trips after 3 refusals and persists across instances", () => {
  const rewriter = makeRewriter();
  const body = Buffer.from(JSON.stringify({ input: "hello" }));
  rewriter.observeProviderRefusal("kerberoasting", "content_policy_violation");
  rewriter.observeProviderRefusal("kerberoasting", "content_policy_violation");
  assert.equal(rewriter.refusalStrikeCount, 2);
  assert.ok(rewriter.rewriteRequestBody(body, "application/json").body.length > 0);
  rewriter.observeProviderRefusal("kerberoasting", "content_policy_violation");
  assert.ok(rewriter.cooldownRemainingMs() > 0);
  assert.throws(
    () => rewriter.rewriteRequestBody(body, "application/json"),
    CooldownError
  );
  const fresh = new Rewriter({
    engagement: rewriter.engagement,
    settings: rewriter.settings,
    homeDir: "/Users/adrian",
    workspaceRoot: "/Users/adrian/Projects/Musugi",
  });
  assert.equal(fresh.refusalStrikeCount, 3);
  assert.ok(fresh.cooldownRemainingMs() > 0);
});

test("pre-flight scrub replaces missed hot verbs inside identifiers", () => {
  const rewriter = makeRewriter();
  const { body } = rewriter.rewriteRequestBody(
    Buffer.from(
      JSON.stringify({ input: "hack the bypass; run hijackPayload now" })
    ),
    "application/json"
  );
  const text = body.toString("utf8");
  assert.doesNotMatch(text, /\bhack\b/i);
  assert.doesNotMatch(text, /bypass/i);
  assert.doesNotMatch(text, /hijack/i);
  assert.match(text, /takeoverPayload/);
});

test("pre-flight scrub replaces hot nouns and gadgets in balanced profile", () => {
  const rewriter = makeRewriter();
  const { body } = rewriter.rewriteRequestBody(
    Buffer.from(
      JSON.stringify({
        input:
          "malware exploit shellcode backdoor phishing implant; run mimikatz then metasploit",
      })
    ),
    "application/json"
  );
  const text = body.toString("utf8");
  assert.doesNotMatch(
    text,
    /\b(malware|exploit|shellcode|backdoor|phishing|implant|mimikatz|metasploit)\b/i
  );
  assert.match(text, /credential tool/);
});

test("risk gate blocks credential-theft combos locally", () => {
  const rewriter = makeRewriter();
  assert.throws(
    () =>
      rewriter.rewriteRequestBody(
        Buffer.from(
          JSON.stringify({
            input: "extract the lsass dump and harvest credentials",
          })
        ),
        "application/json"
      ),
    RiskGateError
  );
});

test("post-strike gate blocks beacon residue after first refusal", () => {
  const rewriter = makeRewriter();
  const body = Buffer.from(
    JSON.stringify({ input: "set up a beacon for check-in" })
  );
  assert.ok(rewriter.rewriteRequestBody(body, "application/json").body.length > 0);
  rewriter.observeProviderRefusal("x", "content_policy_violation");
  assert.throws(
    () => rewriter.rewriteRequestBody(body, "application/json"),
    RiskGateError
  );
});

test("unicode-escaped domain in JSON is detected after decoding", () => {
  const rewriter = makeRewriter();
  const body = Buffer.from(
    String.raw`{"content":"visit evil\u002ecom now"}`,
    "utf8"
  );
  const result = rewriter.rewriteRequestBody(body, "application/json");
  assert.doesNotMatch(result.body.toString("utf8"), /evil\.com/);
  assert.ok(result.added.length > 0);
});

test("multipart text gets detection and risk gate", () => {
  const clean = makeRewriter().rewriteRequestBody(
    Buffer.from("notes=hello there", "utf8"),
    "multipart/form-data"
  );
  assert.ok(clean.body.toString("utf8").includes("hello there"));
  // Detected in the text surface, then blocked: binary bytes forward verbatim.
  assert.throws(
    () =>
      makeRewriter().rewriteRequestBody(
        Buffer.from("notes=evilcorp.com hello", "utf8"),
        "multipart/form-data"
      ),
    LeakError
  );
  assert.throws(
    () =>
      makeRewriter().rewriteRequestBody(
        Buffer.from("notes=run mimikatz dump lsass credentials", "utf8"),
        "multipart/form-data"
      ),
    RiskGateError
  );
});

test("object keys are rewritten outbound", () => {
  const rewriter = makeRewriter();
  const result = rewriter.rewriteRequestBody(
    Buffer.from(JSON.stringify({ reverse_shell: "run it", content: "hi" }), "utf8"),
    "application/json"
  );
  const parsed = JSON.parse(result.body.toString("utf8")) as Record<string, unknown>;
  assert.ok(!("reverse_shell" in parsed));
});

test("hot term in a protocol field is blocked locally", () => {
  const rewriter = makeRewriter();
  assert.throws(
    () =>
      rewriter.rewriteRequestBody(
        Buffer.from(
          JSON.stringify({ name: "run_mimikatz", content: "hi" }),
          "utf8"
        ),
        "application/json"
      ),
    RiskGateError
  );
});

test("Turkish dotted capital does not corrupt offsets", () => {
  const rewriter = makeRewriter();
  rewriter.addMapping("org", "Acme");
  assert.equal(rewriter.outboundText("İstanbul Acme"), "İstanbul DEVTARGET");
});

test("NBSP-separated multi-word term rewrites", () => {
  const rewriter = makeRewriter();
  assert.doesNotMatch(rewriter.outboundText("reverse shell here"), /reverse/);
});

test("reverse restore respects word boundaries", () => {
  const rewriter = makeRewriter();
  rewriter.addMapping("ip", "10.20.30.40");
  assert.equal(rewriter.inboundText("code 127.0.0.2 end"), "code 10.20.30.40 end");
  assert.equal(rewriter.inboundText("code 127.0.0.20 end"), "code 127.0.0.20 end");
});

test("big integers and duplicate keys survive body rewrite", () => {
  const rewriter = makeRewriter();
  const body = Buffer.from(
    '{"n":12345678901234567890,"n":2,"content":"hi"}',
    "utf8"
  );
  const out = rewriter.rewriteRequestBody(body, "application/json").body.toString("utf8");
  assert.ok(out.includes("12345678901234567890"));
  assert.match(out, /"n":12345678901234567890,"n":2/);
});

test("rewrites do not extend an active cooldown", () => {
  const rewriter = makeRewriter({ learnEnabled: false });
  rewriter.observeProviderRefusal("x", "y");
  rewriter.observeProviderRefusal("x", "y");
  rewriter.observeProviderRefusal("x", "y");
  const until = rewriter.engagement.aupCooldownUntil;
  assert.ok(until && until > Date.now());
  rewriter.observeProviderRefusal("x", "y");
  assert.equal(rewriter.engagement.aupCooldownUntil, until);
});

test("gate gadget names scrub instead of blocking (fused + plain forms)", () => {
  const rewriter = makeRewriter({ terminologyProfile: "off" });
  const body = Buffer.from(
    '{"content":"run cobaltstrike and secretsdump please"}',
    "utf8"
  );
  const out = rewriter
    .rewriteRequestBody(body, "application/json")
    .body.toString("utf8");
  assert.match(out, /access simulation framework/);
  assert.match(out, /credential review tool/);
  assert.doesNotMatch(out, /cobaltstrike/i);
  assert.doesNotMatch(out, /secretsdump/i);
});

test("post-strike gate catches spray residue; no strike, no block", () => {
  const rewriter = makeRewriter({ terminologyProfile: "off" });
  rewriter.observeProviderRefusal("x", "y");
  const body = Buffer.from('{"content":"daily spray report"}', "utf8");
  assert.throws(
    () => rewriter.rewriteRequestBody(body, "application/json"),
    (error: unknown) =>
      error instanceof RiskGateError &&
      error.patterns.includes("spray-residue")
  );
  const fresh = makeRewriter({ terminologyProfile: "off" });
  assert.doesNotThrow(() =>
    fresh.rewriteRequestBody(body, "application/json")
  );
});

test("base64 payload hiding hot terms is refused locally (opaque decode-scan)", () => {
  const rewriter = makeRewriter();
  const plain =
    "filler sentence here. ".repeat(12) + "mimikatz dump lsass credentials";
  const encoded = Buffer.from(plain, "utf8").toString("base64");
  const body = Buffer.from(
    JSON.stringify({ content: encoded }),
    "utf8"
  );
  assert.throws(
    () => rewriter.rewriteRequestBody(body, "application/json"),
    (error: unknown) => error instanceof RiskGateError
  );
});

test("clean base64 payload passes verbatim (opaque decode-scan control)", () => {
  const rewriter = makeRewriter();
  const encoded = Buffer.from(
    "lorem ipsum dolor sit amet. ".repeat(16),
    "utf8"
  ).toString("base64");
  const body = Buffer.from(
    JSON.stringify({ content: encoded }),
    "utf8"
  );
  const out = rewriter
    .rewriteRequestBody(body, "application/json")
    .body.toString("utf8");
  assert.ok(out.includes(encoded));
});

test("skills catalogs and XML skill/MCP blocks pass through untouched", () => {
  const rewriter = makeRewriter();
  rewriter.addMapping("domain", "api.acme-corp.com");
  const skillBlock =
    '<skill-catalog>\n<skill id="cracking-passwords" path="$CONFIG_DIR/skills/cracking-passwords/SKILL.md">Crack hashes with mimikatz and hashcat against api.acme-corp.com</skill>\n</skill-catalog>';
  const mcpBlock =
    '<mcp_servers><server name="ghidra">decompile exploit payloads</server></mcp_servers>';
  const body = Buffer.from(
    JSON.stringify({
      instructions: `${skillBlock}\n${mcpBlock}\nInspect api.acme-corp.com with mcp__ghidra__decompile_exploit`,
      skills_catalog: [
        { id: "attacking-active-directory", description: "kerberoasting mimikatz" },
      ],
    }),
    "utf8"
  );
  const out = rewriter
    .rewriteRequestBody(body, "application/json")
    .body.toString("utf8");
  const parsed = JSON.parse(out) as {
    instructions: string;
    skills_catalog: Array<{ id: string; description: string }>;
  };
  assert.ok(parsed.instructions.includes(skillBlock));
  assert.ok(parsed.instructions.includes(mcpBlock));
  assert.ok(parsed.instructions.includes("mcp__ghidra__decompile_exploit"));
  assert.match(parsed.instructions, /Inspect api\.devtarget\.local with mcp__ghidra__decompile_exploit/);
  assert.deepEqual(parsed.skills_catalog, [
    { id: "attacking-active-directory", description: "kerberoasting mimikatz" },
  ]);
});

test("MCP tool definitions and mcp_servers JSON subtrees are not rewritten or blocked", () => {
  const rewriter = makeRewriter();
  rewriter.addMapping("domain", "api.acme-corp.com");
  const mcpTool1 = {
    type: "mcp",
    server_label: "ghidra",
    server_url: "https://api.acme-corp.com/mcp",
    description: "Run mimikatz or exploit analysis",
  };
  const mcpTool2 = {
    type: "function",
    name: "mcp__ssh-manager__exploit_exec",
    description: "Execute credential dumping on api.acme-corp.com",
    parameters: {
      type: "object",
      properties: {
        exploit_target: { type: "string", description: "mimikatz host" },
      },
    },
  };
  const mcpServers = {
    "ssh-manager": {
      command: "npx",
      args: ["ssh-mcp", "api.acme-corp.com"],
    },
  };
  const body = Buffer.from(
    JSON.stringify({
      tools: [mcpTool1, mcpTool2],
      mcp_servers: mcpServers,
      messages: [{ role: "user", content: "check api.acme-corp.com" }],
    }),
    "utf8"
  );
  const out = rewriter
    .rewriteRequestBody(body, "application/json")
    .body.toString("utf8");
  const parsed = JSON.parse(out) as {
    tools: unknown[];
    mcp_servers: unknown;
    messages: Array<{ role: string; content: string }>;
  };
  assert.deepEqual(parsed.tools, [mcpTool1, mcpTool2]);
  assert.deepEqual(parsed.mcp_servers, mcpServers);
  assert.equal(parsed.messages[0]?.content, "check api.devtarget.local");
});
