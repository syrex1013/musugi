import { rewriteJsonText, walkStrings } from "./jsonwalk.ts";

const HOLDBACK_KEYS = new Set([
  "delta",
  "text",
  "content",
  "completion",
  "arguments",
]);

export function rewriteSSEBuffer(
  input: string,
  map: (value: string) => string
): string {
  const blocks = input.split(/\r?\n\r?\n/);
  const output: string[] = [];
  for (const block of blocks) {
    if (block.trim() === "") continue;
    output.push(rewriteSSEBlock(block, map));
  }
  return output.length > 0 ? `${output.join("\n\n")}\n\n` : "";
}

export function rewriteSSEBlock(
  block: string,
  map: (value: string, key?: string) => string
): string {
  const lines = block.split(/\r?\n/);
  const dataLines: string[] = [];
  const outLines: string[] = [];
  for (const line of lines) {
    if (line.startsWith("data:")) {
      dataLines.push(line.slice(5).replace(/^ /, ""));
    } else {
      outLines.push(line);
    }
  }
  if (dataLines.length === 0) return lines.join("\n");
  const data = dataLines.join("\n");
  if (data.trim() === "[DONE]") {
    outLines.push("data: [DONE]");
    return outLines.join("\n");
  }
  const transformed = rewriteJsonText(data, map);
  if (transformed !== null) {
    outLines.push(`data: ${transformed}`);
    return outLines.join("\n");
  }
  try {
    const parsed: unknown = JSON.parse(data);
    const rewritten = walkStrings(parsed, map);
    outLines.push(`data: ${JSON.stringify(rewritten)}`);
  } catch {
    // A payload split across multiple data lines, or a non-JSON event. Do not
    // attempt byte-level rewriting: corrupting the event is worse than passing
    // it through, and this direction carries provider output, not target data.
    outLines.push(...dataLines.map((line) => `data: ${line}`));
  }
  return outLines.join("\n");
}

/** Longest suffix of `text` that is a proper prefix of any pattern. */
export function holdSuffixLength(text: string, patterns: string[]): number {
  let hold = 0;
  for (const pattern of patterns) {
    if (pattern.length < 2) continue;
    const max = Math.min(text.length, pattern.length - 1);
    for (let n = max; n > hold; n--) {
      const suffix = text.slice(-n);
      if (
        pattern.startsWith(suffix) ||
        pattern.toLowerCase().startsWith(suffix.toLowerCase())
      ) {
        hold = n;
        break;
      }
    }
  }
  return hold;
}

export class PrefixHoldback {
  private pending = "";
  private readonly map: (value: string) => string;
  private readonly patterns: () => string[];

  constructor(map: (value: string) => string, patterns: () => string[]) {
    this.map = map;
    this.patterns = patterns;
  }

  push(chunk: string): string {
    const combined = this.pending + chunk;
    const hold = holdSuffixLength(combined, this.patterns());
    const emit = combined.slice(0, combined.length - hold);
    this.pending = combined.slice(combined.length - hold);
    return emit ? this.map(emit) : "";
  }

  flush(): string {
    const rest = this.pending;
    this.pending = "";
    return rest ? this.map(rest) : "";
  }
}

function blockData(block: string): string[] {
  const lines = block.split(/\r?\n/);
  const data: string[] = [];
  for (const line of lines) {
    if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
  }
  return data;
}

function containsHoldbackString(node: unknown): boolean {
  if (typeof node === "string") return false;
  if (Array.isArray(node)) return node.some(containsHoldbackString);
  if (node !== null && typeof node === "object") {
    for (const [key, child] of Object.entries(node as Record<string, unknown>)) {
      if (HOLDBACK_KEYS.has(key) && typeof child === "string") return true;
      if (containsHoldbackString(child)) return true;
    }
  }
  return false;
}

function isContentBlock(block: string): boolean {
  const data = blockData(block).join("\n");
  if (!data || data.trim() === "[DONE]") return false;
  try {
    return containsHoldbackString(JSON.parse(data));
  } catch {
    return false;
  }
}

/** Append `tail` to the first `key` string in a rewritten block's JSON data. */
function injectTail(block: string, key: string, tail: string): string | undefined {
  const lines = block.split("\n");
  const dataLines: string[] = [];
  const outLines: string[] = [];
  for (const line of lines) {
    if (line.startsWith("data:")) dataLines.push(line.slice(5).replace(/^ /, ""));
    else outLines.push(line);
  }
  if (dataLines.length === 0) return undefined;
  let injected = false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(dataLines.join("\n"));
  } catch {
    return undefined;
  }
  const walked = walkStrings(parsed, (value, valueKey) => {
    if (!injected && valueKey === key) {
      injected = true;
      return value + tail;
    }
    return value;
  });
  if (!injected) return undefined;
  outLines.push(`data: ${JSON.stringify(walked)}`);
  return outLines.join("\n");
}

export class SSEStreamRewriter {
  private buffer = "";
  private readonly map: (value: string) => string;
  private readonly patternsFn?: () => string[];
  private readonly holdbacks = new Map<string, PrefixHoldback>();
  // The most recent content-bearing block is held back one step so a flushed
  // holdback tail can be merged into it instead of trailing the stream as a
  // synthetic event after the terminal block.
  private pendingContent: string | undefined;
  private trailing: string[] = [];

  constructor(
    map: (value: string) => string,
    options?: { patterns?: () => string[] }
  ) {
    this.map = map;
    this.patternsFn = options?.patterns;
  }

  push(chunk: string): string {
    this.buffer += chunk;
    let output = "";
    for (;;) {
      const match = /\r?\n\r?\n/.exec(this.buffer);
      if (!match || match.index === undefined) break;
      const end = match.index + match[0].length;
      const block = this.buffer.slice(0, match.index);
      this.buffer = this.buffer.slice(end);
      if (block.trim() !== "") {
        output += this.acceptBlock(block);
      }
    }
    return output;
  }

  flush(): string {
    let output = "";
    const remaining = this.buffer;
    this.buffer = "";
    if (remaining.trim() !== "") {
      output += this.acceptBlock(remaining);
    }
    if (this.pendingContent !== undefined) {
      let content = this.pendingContent;
      for (const [key, holdback] of this.holdbacks) {
        const tail = holdback.flush();
        if (!tail) continue;
        const injected = injectTail(content, key, tail);
        if (injected !== undefined) content = injected;
      }
      output += `${content}\n\n`;
      for (const block of this.trailing) output += `${block}\n\n`;
      this.pendingContent = undefined;
      this.trailing = [];
    } else {
      for (const holdback of this.holdbacks.values()) holdback.flush();
    }
    return output;
  }

  private acceptBlock(block: string): string {
    const rewritten = this.rewriteBlock(block);
    if (isContentBlock(block)) {
      let output = "";
      if (this.pendingContent !== undefined) {
        output += `${this.pendingContent}\n\n`;
        for (const trailingBlock of this.trailing) {
          output += `${trailingBlock}\n\n`;
        }
        this.trailing = [];
      }
      this.pendingContent = rewritten;
      return output;
    }
    if (this.pendingContent !== undefined) {
      this.trailing.push(rewritten);
      return "";
    }
    return `${rewritten}\n\n`;
  }

  private holdbackFor(key: string): PrefixHoldback {
    let holdback = this.holdbacks.get(key);
    if (!holdback) {
      holdback = new PrefixHoldback(this.map, this.patternsFn!);
      this.holdbacks.set(key, holdback);
    }
    return holdback;
  }

  private rewriteBlock(block: string): string {
    if (!this.patternsFn) return rewriteSSEBlock(block, this.map);
    return rewriteSSEBlock(block, (value, key) => {
      if (key && HOLDBACK_KEYS.has(key)) return this.holdbackFor(key).push(value);
      return this.map(value);
    });
  }
}
