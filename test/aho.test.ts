import "./setup.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { AhoCorasick, applyMatches, mergeMatches } from "../src/aho.ts";

test("Aho-Corasick chooses the longest match at the same start", () => {
  const ac = new AhoCorasick([
    { pattern: "example", value: "SHORT" },
    { pattern: "example.com", value: "LONG" },
  ]);
  const matches = ac.find("go to example.com now");
  assert.equal(matches.length, 1);
  assert.equal(matches[0]!.value, "LONG");
  assert.equal(
    applyMatches("go to example.com now", matches),
    "go to LONG now"
  );
});

test("Aho-Corasick finds multiple non-overlapping matches", () => {
  const ac = new AhoCorasick([
    { pattern: "alpha", value: "A" },
    { pattern: "beta", value: "B" },
  ]);
  const matches = ac.find("alpha and beta");
  assert.deepEqual(
    matches.map((match) => match.value),
    ["A", "B"]
  );
});

test("Aho-Corasick handles overlapping candidates deterministically", () => {
  const ac = new AhoCorasick([
    { pattern: "api.example.com", value: "FULL" },
    { pattern: "example.com", value: "BASE" },
  ]);
  const matches = ac.find("api.example.com");
  assert.equal(matches.length, 1);
  assert.equal(matches[0]!.value, "FULL");
});

test("mergeMatches prefers earlier starts and then longer spans", () => {
  const merged = mergeMatches(
    [{ start: 0, end: 3, pattern: "abc", value: "X" }],
    [{ start: 0, end: 7, pattern: "abcdefg", value: "Y" }]
  );
  assert.equal(merged.length, 1);
  assert.equal(merged[0]!.value, "Y");
});
