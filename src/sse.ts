import { walkStrings } from "./jsonwalk.ts";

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

export class SSEStreamRewriter {
  private buffer = "";
  private readonly map: (value: string) => string;
  private readonly holdback: PrefixHoldback | undefined;

  constructor(
    map: (value: string) => string,
    options?: { patterns?: () => string[] }
  ) {
    this.map = map;
    this.holdback = options?.patterns
      ? new PrefixHoldback(map, options.patterns)
      : undefined;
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
        output += `${this.rewriteBlock(block)}\n\n`;
      }
    }
    return output;
  }

  flush(): string {
    let output = "";
    const remaining = this.buffer;
    this.buffer = "";
    if (remaining.trim() !== "") {
      output += `${this.rewriteBlock(remaining)}\n\n`;
    }
    if (this.holdback) {
      const tail = this.holdback.flush();
      if (tail) {
        // Emit residual held text as a trailing data event so the client
        // still receives a complete remapping at stream end.
        output += `data: ${JSON.stringify({ delta: tail })}\n\n`;
      }
    }
    return output;
  }

  private rewriteBlock(block: string): string {
    if (!this.holdback) return rewriteSSEBlock(block, this.map);
    return rewriteSSEBlock(block, (value, key) => {
      if (key && HOLDBACK_KEYS.has(key)) return this.holdback!.push(value);
      return this.map(value);
    });
  }
}
