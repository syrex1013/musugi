import "./setup.ts";
import assert from "node:assert/strict";
import test from "node:test";
import {
  rewriteSSEBuffer,
  SSEStreamRewriter,
} from "../src/sse.ts";
import { Rewriter } from "../src/rewrite.ts";
import { newEngagement } from "../src/store.ts";
import type { Settings } from "../src/types.ts";

function makeRewriter(): Rewriter {
  const engagement = newEngagement("test");
  const settings: Settings = {
    terminologyProfile: "off",
    failClosed: true,
    autoDetect: true,
    ignoreDomains: ["github.com", "meta.ai"],
    learnEnabled: false,
    learnAutoPromote: false,
    learnPromoteScore: 3,
  };
  return new Rewriter({
    engagement,
    settings,
    homeDir: "/Users/adrian",
    workspaceRoot: "/Users/adrian/Projects/Musugi",
  });
}

test("SSE inbound rewrite restores fiction in delta events", () => {
  const rewriter = makeRewriter();
  rewriter.addMapping("domain", "api.acme-corp.com");
  const input =
    'event: response.output_text.delta\ndata: {"delta":"hit api.devtarget.local now"}\n\n';
  const output = rewriteSSEBuffer(input, (value) => rewriter.inboundText(value));
  assert.match(output, /event: response\.output_text\.delta/);
  assert.match(output, /api\.acme-corp\.com/);
  assert.doesNotMatch(output, /api\.devtarget\.local/);
});

test("SSE stream rewriter handles arbitrary chunk boundaries", () => {
  const rewriter = makeRewriter();
  rewriter.addMapping("domain", "api.acme-corp.com");
  const stream = new SSEStreamRewriter((value) => rewriter.inboundText(value));
  const block =
    'event: response.output_text.delta\ndata: {"delta":"api.devtarget.local"}\n\n';
  let output = "";
  for (const chunk of [block.slice(0, 7), block.slice(7, 33), block.slice(33)]) {
    output += stream.push(chunk);
  }
  output += stream.flush();
  assert.match(output, /api\.acme-corp\.com/);
  assert.match(output, /event: response\.output_text\.delta/);
});

test("non-JSON SSE data passes through unchanged", () => {
  const output = rewriteSSEBuffer(
    "event: ping\ndata: not-json\n\n",
    (value) => value.toUpperCase()
  );
  assert.match(output, /data: not-json/);
});

test("SSE holdback remaps fiction split across deltas", () => {
  const rewriter = makeRewriter();
  rewriter.addMapping("domain", "api.acme-corp.com");
  const mapping = rewriter.engagement.mappings.find(
    (entry) => entry.real === "api.acme-corp.com"
  );
  assert.ok(mapping);
  const fiction = mapping.fiction;
  assert.ok(fiction.length > 4);
  const stream = new SSEStreamRewriter(
    (value) => rewriter.inboundText(value),
    { patterns: () => rewriter.inboundPatterns() }
  );
  const mid = Math.floor(fiction.length / 2);
  const first =
    `event: response.output_text.delta\ndata: ${JSON.stringify({ delta: fiction.slice(0, mid) })}\n\n`;
  const second =
    `event: response.output_text.delta\ndata: ${JSON.stringify({ delta: fiction.slice(mid) })}\n\n`;
  let output = stream.push(first);
  output += stream.push(second);
  output += stream.flush();
  assert.match(output, /api\.acme-corp\.com/);
  assert.doesNotMatch(output, new RegExp(fiction.replace(/\./g, "\\.")));
});
