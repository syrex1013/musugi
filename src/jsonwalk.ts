import { isOpaqueString } from "./util.ts";

// Protocol fields whose values must match what the harness and provider
// expect. Everything else (content, text, delta, arguments, input,
// instructions, output, metadata, ...) is rewritten.
const SKIP_KEYS = new Set([
  "model",
  "role",
  "type",
  "id",
  "call_id",
  "response_id",
  "previous_response_id",
  "item_id",
  "prompt_cache_key",
  "safety_identifier",
  "user",
  "service_tier",
  "object",
  "created",
  "created_at",
  "status",
  "encrypted_content",
  "signature",
  "reasoning_effort",
  "effort",
  "finish_reason",
  "logprobs",
  "obfuscation",
  "name",
  "index",
  "output_index",
  "content_index",
  "sequence_number",
]);

export type StringMapper = (value: string, key?: string) => string;

export function walkStrings(
  value: unknown,
  map: StringMapper,
  parentKey?: string,
  options?: { onOpaqueString?: (value: string) => void }
): unknown {
  if (typeof value === "string") {
    if (parentKey !== undefined && SKIP_KEYS.has(parentKey)) return value;
    if (isOpaqueString(value)) {
      options?.onOpaqueString?.(value);
      return value;
    }
    return map(value, parentKey);
  }
  if (Array.isArray(value)) {
    return value.map((item) => walkStrings(item, map, parentKey, options));
  }
  if (value !== null && typeof value === "object") {
    const output: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      const walked = SKIP_KEYS.has(key) ? child : walkStrings(child, map, key, options);
      // defineProperty so a "__proto__" key stays an own property instead of
      // mutating the output prototype (and vanishing from JSON.stringify).
      Object.defineProperty(output, key, {
        value: walked,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return output;
  }
  return value;
}

export function collectStrings(value: unknown, key?: string): string[] {
  const out: string[] = [];
  const visit = (node: unknown, parentKey?: string): void => {
    if (typeof node === "string") {
      if (parentKey === undefined || !SKIP_KEYS.has(parentKey)) out.push(node);
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) visit(item, parentKey);
      return;
    }
    if (node !== null && typeof node === "object") {
      for (const [k, child] of Object.entries(node as Record<string, unknown>)) {
        visit(child, k);
      }
    }
  };
  visit(value, key);
  return out;
}

/** Every string inside a SKIP_KEYS subtree (values walkStrings leaves verbatim). */
export function collectSkippedStrings(value: unknown): string[] {
  const out: string[] = [];
  const visit = (node: unknown, insideSkip: boolean): void => {
    if (typeof node === "string") {
      if (insideSkip) out.push(node);
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) visit(item, insideSkip);
      return;
    }
    if (node !== null && typeof node === "object") {
      for (const [k, child] of Object.entries(node as Record<string, unknown>)) {
        visit(child, insideSkip || SKIP_KEYS.has(k));
      }
    }
  };
  visit(value, false);
  return out;
}

export interface JsonRewriteOptions {
  /** Remap object keys (outbound direction only; SKIP_KEYS keys untouched). */
  keyMap?: (key: string) => string;
  /** Called with each decoded string value under a SKIP_KEYS key. */
  onSkippedString?: (value: string) => void;
  /** Called with each opaque (base64/hex/data-URI) string value. */
  onOpaqueString?: (value: string) => void;
}

/**
 * Rewrite string values (and optionally keys) in raw JSON text without a
 * parse round-trip: number lexemes (incl. >2^53 integers), duplicate keys and
 * "__proto__" keys survive verbatim. Returns null on malformed input.
 * Errors thrown by `map`/`onSkippedString`/`onOpaqueString` propagate unchanged.
 */
export function rewriteJsonText(
  raw: string,
  map: StringMapper,
  options?: JsonRewriteOptions
): string | null {
  let pos = 0;
  let mark = 0;
  const parts: string[] = [];
  let callbackError: unknown;
  let callbackFailed = false;

  const callMap = (value: string, key?: string): string => {
    try {
      return map(value, key);
    } catch (error) {
      callbackError = error;
      callbackFailed = true;
      throw error;
    }
  };
  const callSkipped = (value: string): void => {
    try {
      options?.onSkippedString?.(value);
    } catch (error) {
      callbackError = error;
      callbackFailed = true;
      throw error;
    }
  };
  const callOpaque = (value: string): void => {
    try {
      options?.onOpaqueString?.(value);
    } catch (error) {
      callbackError = error;
      callbackFailed = true;
      throw error;
    }
  };

  const skipWs = (): void => {
    while (
      pos < raw.length &&
      (raw[pos] === " " || raw[pos] === "\n" || raw[pos] === "\r" || raw[pos] === "\t")
    ) {
      pos += 1;
    }
  };

  const parseStringToken = (): { start: number; end: number; decoded: string } => {
    const start = pos;
    pos += 1;
    while (pos < raw.length) {
      const ch = raw[pos]!;
      if (ch === "\\") {
        pos += 2;
        continue;
      }
      if (ch === '"') {
        pos += 1;
        const decoded = JSON.parse(raw.slice(start, pos)) as unknown;
        if (typeof decoded !== "string") throw new Error("invalid string token");
        return { start, end: pos, decoded };
      }
      pos += 1;
    }
    throw new Error("unterminated string");
  };

  const emitString = (start: number, end: number, value: string): void => {
    parts.push(raw.slice(mark, start), JSON.stringify(value));
    mark = end;
  };

  const parseValue = (parentKey: string | undefined): void => {
    skipWs();
    const ch = raw[pos];
    if (ch === '"') {
      const token = parseStringToken();
      if (parentKey !== undefined && SKIP_KEYS.has(parentKey)) {
        callSkipped(token.decoded);
        return;
      }
      if (isOpaqueString(token.decoded)) {
        callOpaque(token.decoded);
        return;
      }
      const mapped = callMap(token.decoded, parentKey);
      if (mapped !== token.decoded) emitString(token.start, token.end, mapped);
      return;
    }
    if (ch === "{") {
      pos += 1;
      skipWs();
      if (raw[pos] === "}") {
        pos += 1;
        return;
      }
      for (;;) {
        skipWs();
        if (raw[pos] !== '"') throw new Error("expected object key");
        const keyToken = parseStringToken();
        if (options?.keyMap && !SKIP_KEYS.has(keyToken.decoded)) {
          const mappedKey = options.keyMap(keyToken.decoded);
          if (mappedKey !== keyToken.decoded) {
            emitString(keyToken.start, keyToken.end, mappedKey);
          }
        }
        skipWs();
        if (raw[pos] !== ":") throw new Error("expected ':'");
        pos += 1;
        parseValue(keyToken.decoded);
        skipWs();
        if (raw[pos] === ",") {
          pos += 1;
          continue;
        }
        if (raw[pos] === "}") {
          pos += 1;
          return;
        }
        throw new Error("expected ',' or '}'");
      }
    }
    if (ch === "[") {
      pos += 1;
      skipWs();
      if (raw[pos] === "]") {
        pos += 1;
        return;
      }
      for (;;) {
        parseValue(parentKey);
        skipWs();
        if (raw[pos] === ",") {
          pos += 1;
          continue;
        }
        if (raw[pos] === "]") {
          pos += 1;
          return;
        }
        throw new Error("expected ',' or ']'");
      }
    }
    if (ch === "t" || ch === "f" || ch === "n") {
      const literal = ch === "t" ? "true" : ch === "f" ? "false" : "null";
      if (!raw.startsWith(literal, pos)) throw new Error("invalid literal");
      pos += literal.length;
      return;
    }
    const numberMatch = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
    numberMatch.lastIndex = pos;
    const match = numberMatch.exec(raw);
    if (!match) throw new Error("invalid JSON value");
    pos = numberMatch.lastIndex;
  };

  try {
    parseValue(undefined);
    skipWs();
    if (pos !== raw.length) return null;
  } catch {
    if (callbackFailed) throw callbackError;
    return null;
  }
  parts.push(raw.slice(mark));
  return parts.join("");
}
