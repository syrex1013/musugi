import type { ServerResponse } from "node:http";
import type { Kind, Mapping } from "./types.ts";

export interface RewriteReplacement {
  from: string;
  to: string;
  kind: Kind | "terminology" | "learned" | "scrub";
  count: number;
}

export type RewriteOutcome =
  | "rewritten"
  | "passthrough"
  | "blocked_leak"
  | "blocked_riskgate"
  | "blocked_cooldown"
  | "upstream_error";

export interface RewriteEvent {
  id: number;
  at: string;
  method: string;
  path: string;
  status: number;
  outcome: RewriteOutcome;
  ms: number;
  stream: boolean;
  reqBytes: number;
  resBytes: number;
  addedMappings: Array<{ kind: Kind; real: string; fiction: string }>;
  replacements: RewriteReplacement[];
  replacementCount: number;
  blockReason?: string;
  patterns?: string[];
  leaks?: Array<{ kind: Kind; value: string }>;
  beforePreview?: string;
  afterPreview?: string;
}

export interface TelemetryStats {
  startedAt: string;
  uptimeMs: number;
  totalRequests: number;
  rewrittenRequests: number;
  passthroughRequests: number;
  blockedRequests: number;
  upstreamErrors: number;
  totalReplacements: number;
  totalReqBytes: number;
  totalResBytes: number;
  avgLatencyMs: number;
}

const MAX_EVENTS = 200;

export class ProxyTelemetry {
  private readonly startedAtMs = Date.now();
  private readonly startedAtIso = new Date(this.startedAtMs).toISOString();
  private nextId = 1;
  private events: RewriteEvent[] = [];
  private totalRequests = 0;
  private rewrittenRequests = 0;
  private passthroughRequests = 0;
  private blockedRequests = 0;
  private upstreamErrors = 0;
  private totalReplacements = 0;
  private totalReqBytes = 0;
  private totalResBytes = 0;
  private totalLatencyMs = 0;
  private readonly subscribers = new Set<ServerResponse>();

  record(input: Omit<RewriteEvent, "id" | "at" | "replacementCount">): RewriteEvent {
    const replacementCount = input.replacements.reduce((sum, r) => sum + r.count, 0);
    const event: RewriteEvent = {
      ...input,
      id: this.nextId++,
      at: new Date().toISOString(),
      replacementCount,
    };

    this.totalRequests += 1;
    this.totalReqBytes += event.reqBytes;
    this.totalResBytes += event.resBytes;
    this.totalLatencyMs += event.ms;
    this.totalReplacements += replacementCount;

    if (event.outcome === "rewritten") this.rewrittenRequests += 1;
    else if (event.outcome === "passthrough") this.passthroughRequests += 1;
    else if (event.outcome === "upstream_error") this.upstreamErrors += 1;
    else this.blockedRequests += 1;

    this.events.unshift(event);
    if (this.events.length > MAX_EVENTS) {
      this.events.length = MAX_EVENTS;
    }

    this.broadcast("rewrite", { event, stats: this.stats() });
    return event;
  }

  stats(): TelemetryStats {
    return {
      startedAt: this.startedAtIso,
      uptimeMs: Date.now() - this.startedAtMs,
      totalRequests: this.totalRequests,
      rewrittenRequests: this.rewrittenRequests,
      passthroughRequests: this.passthroughRequests,
      blockedRequests: this.blockedRequests,
      upstreamErrors: this.upstreamErrors,
      totalReplacements: this.totalReplacements,
      totalReqBytes: this.totalReqBytes,
      totalResBytes: this.totalResBytes,
      avgLatencyMs:
        this.totalRequests > 0
          ? Math.round(this.totalLatencyMs / this.totalRequests)
          : 0,
    };
  }

  recentEvents(): RewriteEvent[] {
    return this.events;
  }

  clearEvents(): void {
    this.events = [];
    this.broadcast("cleared", { stats: this.stats() });
  }

  subscribe(res: ServerResponse): void {
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
    });
    res.write(`event: hello\ndata: ${JSON.stringify({ stats: this.stats() })}\n\n`);
    this.subscribers.add(res);
    const heartbeat = setInterval(() => {
      if (res.writableEnded || res.destroyed) {
        clearInterval(heartbeat);
        this.subscribers.delete(res);
        return;
      }
      res.write(`: ping\n\n`);
    }, 15_000);
    heartbeat.unref?.();
    res.on("close", () => {
      clearInterval(heartbeat);
      this.subscribers.delete(res);
    });
  }

  closeAll(): void {
    for (const res of this.subscribers) {
      if (!res.writableEnded) res.end();
    }
    this.subscribers.clear();
  }

  private broadcast(eventName: string, payload: unknown): void {
    if (this.subscribers.size === 0) return;
    const frame = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of this.subscribers) {
      if (res.writableEnded || res.destroyed) {
        this.subscribers.delete(res);
        continue;
      }
      res.write(frame);
    }
  }
}

export function summarizeAddedMappings(
  added: Mapping[]
): Array<{ kind: Kind; real: string; fiction: string }> {
  return added.map((m) => ({ kind: m.kind, real: m.real, fiction: m.fiction }));
}
