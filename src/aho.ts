export interface Entry {
  pattern: string;
  value: string;
}

export interface Match {
  start: number;
  end: number;
  pattern: string;
  value: string;
}

interface Node {
  next: Map<number, number>;
  fail: number;
  out: number[];
}

/**
 * Single-pass multi-pattern matcher. Patterns are matched literally; the
 * caller controls case handling by normalising input and patterns.
 */
export class AhoCorasick {
  private readonly entries: Entry[];
  private nodes: Node[] = [];
  private built = false;

  constructor(entries: Entry[]) {
    this.entries = entries;
  }

  get size(): number {
    return this.entries.length;
  }

  build(): void {
    this.nodes = [{ next: new Map(), fail: 0, out: [] }];
    this.entries.forEach((entry, index) => {
      if (!entry.pattern) return;
      let state = 0;
      for (let i = 0; i < entry.pattern.length; i += 1) {
        const code = entry.pattern.charCodeAt(i);
        let next = this.nodes[state]!.next.get(code);
        if (next === undefined) {
          next = this.nodes.length;
          this.nodes.push({ next: new Map(), fail: 0, out: [] });
          this.nodes[state]!.next.set(code, next);
        }
        state = next;
      }
      this.nodes[state]!.out.push(index);
    });

    const queue: number[] = [];
    for (const child of this.nodes[0]!.next.values()) {
      this.nodes[child]!.fail = 0;
      queue.push(child);
    }
    while (queue.length > 0) {
      const state = queue.shift()!;
      for (const [code, child] of this.nodes[state]!.next) {
        queue.push(child);
        let fail = this.nodes[state]!.fail;
        while (fail > 0 && !this.nodes[fail]!.next.has(code)) {
          fail = this.nodes[fail]!.fail;
        }
        const candidate = this.nodes[fail]!.next.get(code);
        this.nodes[child]!.fail =
          candidate !== undefined && candidate !== child ? candidate : 0;
        const inherited = this.nodes[this.nodes[child]!.fail]!.out;
        if (inherited.length > 0) this.nodes[child]!.out.push(...inherited);
      }
    }
    this.built = true;
  }

  find(text: string): Match[] {
    if (!this.built) this.build();
    if (this.entries.length === 0 || text.length === 0) return [];

    const raw: Match[] = [];
    let state = 0;
    for (let i = 0; i < text.length; i += 1) {
      const code = text.charCodeAt(i);
      while (state > 0 && !this.nodes[state]!.next.has(code)) {
        state = this.nodes[state]!.fail;
      }
      state = this.nodes[state]!.next.get(code) ?? 0;
      const outputs = this.nodes[state]!.out;
      for (const index of outputs) {
        const entry = this.entries[index]!;
        const start = i - entry.pattern.length + 1;
        if (start < 0) continue;
        raw.push({
          start,
          end: i + 1,
          pattern: entry.pattern,
          value: entry.value,
        });
      }
    }
    return selectNonOverlapping(raw);
  }
}

function selectNonOverlapping(matches: Match[]): Match[] {
  matches.sort(
    (a, b) =>
      a.start - b.start || b.end - b.start - (a.end - a.start)
  );
  const selected: Match[] = [];
  let cursor = 0;
  for (const match of matches) {
    if (match.start < cursor) continue;
    selected.push(match);
    cursor = match.end;
  }
  return selected;
}

export function applyMatches(text: string, matches: Match[]): string {
  let out = "";
  let cursor = 0;
  for (const match of matches) {
    out += text.slice(cursor, match.start);
    out += match.value;
    cursor = match.end;
  }
  out += text.slice(cursor);
  return out;
}

export function mergeMatches(...groups: Match[][]): Match[] {
  return selectNonOverlapping(groups.flat());
}
