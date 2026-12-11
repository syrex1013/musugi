export type Kind =
  | "domain"
  | "subdomain"
  | "ip"
  | "email"
  | "org"
  | "path"
  | "cloud"
  | "account"
  | "secret"
  | "rule";

export interface Mapping {
  real: string;
  fiction: string;
  kind: Kind;
  createdAt: string;
}

export type LearnedStatus = "candidate" | "active" | "rejected";
export type LearnedSource = "refusal" | "manual" | "heuristic";

/** Outbound-only soft term learned from traffic or refusals. */
export interface LearnedTerm {
  pattern: string;
  fiction: string;
  score: number;
  hits: number;
  status: LearnedStatus;
  source: LearnedSource;
  createdAt: string;
  updatedAt: string;
}

export interface Engagement {
  name: string;
  createdAt: string;
  orgFiction: string;
  scope: string[];
  mappings: Mapping[];
  learned: LearnedTerm[];
  /** Epoch ms timestamps of recent provider AUP refusals (antiban breaker). */
  aupStrikes?: number[];
  /** Epoch ms until which outbound requests are locally refused. */
  aupCooldownUntil?: number;
}

export interface Settings {
  terminologyProfile: "off" | "balanced" | "strict";
  failClosed: boolean;
  autoDetect: boolean;
  ignoreDomains: string[];
  /** Observe provider refusals and grow a soft lexicon. */
  learnEnabled: boolean;
  /** Promote high-score candidates into active rewrites automatically. */
  learnAutoPromote: boolean;
  /** Score threshold before auto-promote (each refusal hit +1). */
  learnPromoteScore: number;
}

export interface State {
  version: 1;
  active: string;
  settings: Settings;
  engagements: Record<string, Engagement>;
}

export interface Leak {
  kind: Kind;
  value: string;
}
