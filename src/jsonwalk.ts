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
  parentKey?: string
): unknown {
  if (typeof value === "string") {
    if (parentKey !== undefined && SKIP_KEYS.has(parentKey)) return value;
    if (isOpaqueString(value)) return value;
    return map(value, parentKey);
  }
  if (Array.isArray(value)) {
    return value.map((item) => walkStrings(item, map, parentKey));
  }
  if (value !== null && typeof value === "object") {
    const output: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (SKIP_KEYS.has(key)) {
        output[key] = child;
        continue;
      }
      output[key] = walkStrings(child, map, key);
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
