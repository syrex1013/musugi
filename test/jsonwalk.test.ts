import "./setup.ts";
import assert from "node:assert/strict";
import test from "node:test";
import {
  collectSkippedStrings,
  collectStrings,
  rewriteJsonText,
  walkStrings,
} from "../src/jsonwalk.ts";

test("walkStrings rewrites content but skips protocol fields", () => {
  const input = {
    model: "acme-corp.com",
    input: [
      {
        type: "message",
        role: "user",
        content: "visit acme-corp.com",
      },
    ],
    name: "acme-corp.com",
    arguments: "{\"host\":\"acme-corp.com\"}",
  };
  const output = walkStrings(input, (value) =>
    value.replace(/acme-corp\.com/g, "FICTION")
  ) as {
    model: string;
    name: string;
    input: Array<{ content: string }>;
    arguments: string;
  };
  assert.equal(output.model, "acme-corp.com");
  assert.equal(output.name, "acme-corp.com");
  assert.match(output.input[0]!.content, /FICTION/);
  assert.match(output.arguments, /FICTION/);
});

test("collectStrings ignores protocol keys", () => {
  const strings = collectStrings({
    model: "keep",
    input: "change",
    type: "message",
    content: "change",
  });
  assert.deepEqual(strings.sort(), ["change", "change"]);
});

test("__proto__ key survives walkStrings as an own property", () => {
  const input = JSON.parse('{"__proto__":{"polluted":1},"a":"hi"}') as Record<
    string,
    unknown
  >;
  const output = walkStrings(input, (value) => value) as Record<string, unknown>;
  assert.match(JSON.stringify(output), /__proto__/);
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
});

test("rewriteJsonText preserves big integers and duplicate keys", () => {
  const raw = '{"n":12345678901234567890,"n":2,"s":"keep"}';
  assert.equal(rewriteJsonText(raw, (value) => value), raw);
});

test("collectSkippedStrings returns protocol-field strings", () => {
  assert.deepEqual(
    collectSkippedStrings({ name: "run_mimikatz", input: "hi" }),
    ["run_mimikatz"]
  );
});
