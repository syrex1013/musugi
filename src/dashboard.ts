/**
 * Self-contained live telemetry and rewrite inspector web UI for Musugi.
 * Zero runtime dependencies; connects to /__musugi/api/state and /__musugi/api/events (SSE).
 *
 * Visual identity mirrors the README brand: charcoal ops console, monospace-first
 * ledger typography, amber transform accent for real → fiction rewrites.
 */

export function renderDashboardHtml(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Musugi — Live Rewrite Inspector</title>
<style>
  :root {
    --void: #0C0E10;
    --panel: #111417;
    --raised: #181C22;
    --ink: #ECEFF1;
    --ink-dim: #C9D1D9;
    --muted: #8B949E;
    --faint: #5C666F;
    --rule: #262C33;
    --rule-strong: #343B44;
    --amber: #E5A33D;
    --amber-soft: #2A2114;
    --amber-line: #8A6224;
    --sage: #7C9A82;
    --sage-soft: #15201A;
    --coral: #D9776C;
    --coral-soft: #2A1715;
    --font-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", "Helvetica Neue", sans-serif;
    --font-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace;
  }

  *, *::before, *::after { box-sizing: border-box; }

  html, body {
    margin: 0;
    padding: 0;
    height: 100%;
    background: var(--void);
    color: var(--ink);
    font-family: var(--font-mono);
    font-size: 12.5px;
    line-height: 1.45;
    -webkit-font-smoothing: antialiased;
  }

  .app {
    display: grid;
    grid-template-rows: auto auto auto 1fr;
    height: 100vh;
    min-height: 600px;
  }

  .topbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    padding: 14px 20px 12px;
    background: var(--panel);
    border-bottom: 1px solid var(--rule);
    flex-wrap: wrap;
  }

  .brand {
    display: flex;
    align-items: baseline;
    gap: 14px;
    min-width: 0;
  }

  .brand-word {
    margin: 0;
    font-family: var(--font-sans);
    font-size: 22px;
    font-weight: 700;
    letter-spacing: -0.04em;
    color: var(--ink);
    line-height: 1;
  }

  .brand-tag {
    font-size: 11px;
    letter-spacing: 0.14em;
    text-transform: uppercase;
    color: var(--muted);
    white-space: nowrap;
  }

  .stream-pill {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    padding: 3px 9px;
    border-radius: 999px;
    font-size: 11px;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    background: var(--sage-soft);
    color: var(--sage);
    border: 1px solid #2F4738;
  }

  .stream-pill.paused {
    background: var(--amber-soft);
    color: var(--amber);
    border-color: var(--amber-line);
  }

  .stream-pill.offline {
    background: var(--coral-soft);
    color: var(--coral);
    border-color: #5C2E2A;
  }

  .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: currentColor;
  }

  .stream-pill.live .dot {
    animation: pulse 2.2s ease-in-out infinite;
  }

  @keyframes pulse {
    0%, 100% { opacity: 1; }
    50% { opacity: 0.35; }
  }

  .mask-rail {
    height: 2px;
    background: var(--rule);
    position: relative;
    overflow: hidden;
  }

  .mask-rail::after {
    content: "";
    position: absolute;
    inset: 0 auto 0 0;
    width: 28%;
    background: linear-gradient(90deg, transparent, var(--amber), transparent);
    opacity: 0.25;
    transform: translateX(-120%);
  }

  .mask-rail.flash::after {
    animation: maskSweep 780ms ease-out;
  }

  @keyframes maskSweep {
    0% { transform: translateX(-120%); opacity: 0.9; }
    100% { transform: translateX(380%); opacity: 0; }
  }

  @media (prefers-reduced-motion: reduce) {
    .stream-pill.live .dot,
    .mask-rail.flash::after,
    tr.fresh { animation: none !important; }
    .mask-rail.flash::after { opacity: 0.55; transform: none; width: 100%; }
  }

  .env-meta {
    display: flex;
    align-items: center;
    gap: 18px;
    flex-wrap: wrap;
    color: var(--muted);
    font-size: 12px;
  }

  .env-item strong {
    color: var(--ink-dim);
    font-weight: 500;
  }

  .top-actions {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  button {
    font-family: var(--font-mono);
    font-size: 12px;
    font-weight: 500;
    padding: 6px 11px;
    border-radius: 2px;
    border: 1px solid var(--rule-strong);
    background: var(--raised);
    color: var(--ink-dim);
    cursor: pointer;
    transition: background 120ms ease, border-color 120ms ease, color 120ms ease;
  }

  button:hover {
    background: #1E242C;
    border-color: #4A5360;
    color: var(--ink);
  }

  button:focus-visible,
  input:focus-visible {
    outline: 2px solid var(--amber);
    outline-offset: 1px;
  }

  button.primary {
    background: var(--amber-soft);
    border-color: var(--amber-line);
    color: var(--amber);
  }

  button.primary:hover {
    background: #3A2D16;
    color: #F0C06A;
  }

  .stats-strip {
    display: grid;
    grid-template-columns: repeat(6, minmax(0, 1fr));
    background: var(--panel);
    border-bottom: 1px solid var(--rule);
  }

  .stat-cell {
    padding: 12px 16px;
    border-right: 1px solid var(--rule);
    min-width: 0;
  }

  .stat-cell:last-child { border-right: none; }

  .stat-label {
    font-size: 10.5px;
    letter-spacing: 0.12em;
    text-transform: uppercase;
    color: var(--faint);
    margin-bottom: 6px;
  }

  .stat-val {
    font-size: 20px;
    font-weight: 600;
    letter-spacing: -0.03em;
    color: var(--ink);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .stat-sub {
    font-size: 11px;
    color: var(--muted);
    margin-top: 4px;
  }

  .stat-val.ok { color: var(--sage); }
  .stat-val.warn { color: var(--amber); }
  .stat-val.block { color: var(--coral); }
  .stat-val.signal { color: var(--amber); }

  .workspace {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 440px;
    min-height: 0;
    overflow: hidden;
  }

  .main-pane {
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    background: var(--void);
    border-right: 1px solid var(--rule);
  }

  .toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 10px 14px;
    border-bottom: 1px solid var(--rule);
    background: var(--panel);
    flex-wrap: wrap;
  }

  .tabs {
    display: flex;
    gap: 2px;
  }

  .tab {
    border: 1px solid transparent;
    background: transparent;
    color: var(--muted);
    padding: 5px 10px;
    border-radius: 2px;
  }

  .tab:hover {
    color: var(--ink);
    background: var(--raised);
    border-color: transparent;
  }

  .tab.active {
    background: var(--raised);
    color: var(--ink);
    border-color: var(--rule-strong);
  }

  .tab-count {
    font-size: 11px;
    color: var(--faint);
    margin-left: 5px;
  }

  .filters {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }

  .search-input {
    width: 220px;
    padding: 6px 10px;
    font-size: 12px;
    font-family: var(--font-mono);
    border: 1px solid var(--rule-strong);
    border-radius: 2px;
    background: var(--void);
    color: var(--ink);
  }

  .search-input::placeholder { color: var(--faint); }

  .filter-group {
    display: inline-flex;
    border: 1px solid var(--rule-strong);
    border-radius: 2px;
    overflow: hidden;
  }

  .filter-btn {
    border: none;
    border-right: 1px solid var(--rule);
    border-radius: 0;
    padding: 5px 9px;
    background: var(--panel);
    color: var(--muted);
    font-size: 11px;
  }

  .filter-btn:last-child { border-right: none; }
  .filter-btn.active {
    background: var(--amber-soft);
    color: var(--amber);
  }

  .table-wrap {
    flex: 1;
    overflow: auto;
    min-height: 0;
    position: relative;
  }

  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 12px;
  }

  thead th {
    position: sticky;
    top: 0;
    z-index: 1;
    text-align: left;
    font-weight: 500;
    font-size: 10.5px;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    color: var(--faint);
    background: #0F1215;
    border-bottom: 1px solid var(--rule);
    padding: 9px 12px;
    white-space: nowrap;
  }

  tbody tr {
    border-bottom: 1px solid var(--rule);
    cursor: pointer;
  }

  tbody tr:hover { background: #12161A; }

  tbody tr.selected {
    background: var(--amber-soft);
    box-shadow: inset 2px 0 0 var(--amber);
  }

  tbody tr.fresh {
    animation: rowFlash 900ms ease-out;
  }

  @keyframes rowFlash {
    0% { background: #2A2114; }
    100% { background: transparent; }
  }

  td {
    padding: 9px 12px;
    vertical-align: middle;
    white-space: nowrap;
    color: var(--ink-dim);
  }

  td.mono { font-size: 12px; }

  td.path-cell {
    max-width: 280px;
    overflow: hidden;
    text-overflow: ellipsis;
    color: var(--ink);
  }

  td.wrap-cell {
    white-space: normal;
    word-break: break-word;
    max-width: 340px;
  }

  .badge {
    display: inline-flex;
    align-items: center;
    padding: 2px 7px;
    border-radius: 2px;
    font-size: 11px;
    font-weight: 500;
    border: 1px solid transparent;
  }

  .badge-rewritten {
    background: var(--amber-soft);
    color: var(--amber);
    border-color: var(--amber-line);
  }

  .badge-passthrough {
    background: var(--raised);
    color: var(--muted);
    border-color: var(--rule);
  }

  .badge-blocked {
    background: var(--coral-soft);
    color: var(--coral);
    border-color: #5C2E2A;
  }

  .badge-error {
    background: var(--amber-soft);
    color: var(--amber);
    border-color: var(--amber-line);
  }

  .badge-kind {
    background: var(--raised);
    color: var(--muted);
    border-color: var(--rule);
  }

  .status-code { font-weight: 600; }
  .status-2xx { color: var(--sage); }
  .status-4xx { color: var(--coral); }
  .status-5xx { color: var(--amber); }

  .inspector {
    display: flex;
    flex-direction: column;
    min-height: 0;
    background: #0E1114;
    overflow: auto;
  }

  .inspector-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 12px 16px;
    background: var(--panel);
    border-bottom: 1px solid var(--rule);
    position: sticky;
    top: 0;
    z-index: 2;
  }

  .inspector-head h2 {
    margin: 0;
    font-family: var(--font-sans);
    font-size: 14px;
    font-weight: 600;
    letter-spacing: -0.02em;
    color: var(--ink);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .inspector-body {
    padding: 16px;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }

  .empty-state {
    padding: 36px 22px;
    text-align: left;
    color: var(--muted);
    max-width: 460px;
  }

  .empty-state h3 {
    margin: 0 0 8px;
    font-family: var(--font-sans);
    font-size: 15px;
    color: var(--ink);
    font-weight: 600;
    letter-spacing: -0.02em;
  }

  .empty-state p {
    margin: 0;
    font-size: 12.5px;
    line-height: 1.55;
  }

  .kv-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px 12px;
    padding: 12px;
    background: var(--panel);
    border: 1px solid var(--rule);
  }

  .kv-item .k {
    font-size: 10.5px;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    color: var(--faint);
    margin-bottom: 3px;
  }

  .kv-item .v {
    font-size: 12px;
    color: var(--ink);
    word-break: break-all;
  }

  .detail-section {
    background: var(--panel);
    border: 1px solid var(--rule);
    overflow: hidden;
  }

  .detail-section-title {
    padding: 8px 12px;
    font-size: 10.5px;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    color: var(--faint);
    background: var(--raised);
    border-bottom: 1px solid var(--rule);
    display: flex;
    justify-content: space-between;
    align-items: center;
  }

  .repl-list { display: flex; flex-direction: column; }

  .repl-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr) auto;
    align-items: center;
    gap: 8px;
    padding: 8px 12px;
    border-bottom: 1px solid var(--rule);
    font-size: 11.5px;
  }

  .repl-row:last-child { border-bottom: none; }

  .tok-from {
    color: var(--coral);
    background: var(--coral-soft);
    padding: 2px 5px;
    border-radius: 2px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    text-decoration: line-through;
    text-decoration-color: #8A4540;
  }

  .tok-to {
    color: var(--amber);
    background: var(--amber-soft);
    padding: 2px 5px;
    border-radius: 2px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .tok-sep {
    color: var(--amber);
    font-weight: 600;
  }

  .diff-box {
    padding: 10px 12px;
    font-size: 11.5px;
    line-height: 1.55;
    white-space: pre-wrap;
    word-break: break-word;
    margin: 0;
  }

  .diff-before {
    background: var(--coral-soft);
    color: #E8B4AE;
    border-bottom: 1px solid var(--rule);
  }

  .diff-after {
    background: var(--amber-soft);
    color: #F0C06A;
  }

  .alert-box {
    padding: 10px 12px;
    background: var(--coral-soft);
    border: 1px solid #5C2E2A;
    color: var(--coral);
    font-size: 12px;
  }

  .alert-box code {
    color: #E8B4AE;
    font-family: var(--font-mono);
    font-size: 11.5px;
  }

  .hidden { display: none !important; }

  @media (max-width: 1080px) {
    .stats-strip { grid-template-columns: repeat(3, minmax(0, 1fr)); }
    .stat-cell { border-bottom: 1px solid var(--rule); }
    .workspace {
      grid-template-columns: 1fr;
      grid-template-rows: minmax(260px, 1fr) minmax(240px, 44vh);
    }
    .main-pane {
      border-right: none;
      border-bottom: 1px solid var(--rule);
    }
  }

  @media (max-width: 640px) {
    .stats-strip { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .search-input { width: 100%; }
    .brand-tag { display: none; }
  }
</style>
</head>
<body>
<div class="app">
  <header class="topbar">
    <div class="brand">
      <h1 class="brand-word">musugi</h1>
      <span class="brand-tag">Rewrite inspector</span>
      <span id="streamPill" class="stream-pill live">
        <span class="dot"></span>
        <span id="streamLabel">Live</span>
      </span>
    </div>
    <div class="env-meta">
      <span class="env-item">Engagement <strong id="metaEngagement">—</strong></span>
      <span class="env-item">Profile <strong id="metaProfile">—</strong></span>
      <span class="env-item">Fail-closed <strong id="metaFailClosed">—</strong></span>
      <span class="env-item">Uptime <strong id="metaUptime">0s</strong></span>
    </div>
    <div class="top-actions">
      <button id="pauseBtn" type="button">Pause stream</button>
      <button id="clearBtn" type="button">Clear log</button>
    </div>
  </header>

  <div class="mask-rail" id="maskRail" aria-hidden="true"></div>

  <section class="stats-strip" aria-label="Live proxy statistics">
    <div class="stat-cell">
      <div class="stat-label">Requests</div>
      <div class="stat-val" id="statTotal">0</div>
      <div class="stat-sub" id="statTraffic">0 B out / 0 B in</div>
    </div>
    <div class="stat-cell">
      <div class="stat-label">Rewritten</div>
      <div class="stat-val signal" id="statRewritten">0</div>
      <div class="stat-sub" id="statReplacements">0 replacements</div>
    </div>
    <div class="stat-cell">
      <div class="stat-label">Blocked locally</div>
      <div class="stat-val" id="statBlocked">0</div>
      <div class="stat-sub" id="statErrors">0 upstream errors</div>
    </div>
    <div class="stat-cell">
      <div class="stat-label">Entity mappings</div>
      <div class="stat-val ok" id="statMappings">0</div>
      <div class="stat-sub" id="statLearned">0 active learned</div>
    </div>
    <div class="stat-cell">
      <div class="stat-label">Refusal strikes</div>
      <div class="stat-val" id="statStrikes">0 / 3</div>
      <div class="stat-sub" id="statCooldown">Breaker closed</div>
    </div>
    <div class="stat-cell">
      <div class="stat-label">Average latency</div>
      <div class="stat-val" id="statLatency">0 ms</div>
      <div class="stat-sub" id="statPassthrough">0 passthrough</div>
    </div>
  </section>

  <main class="workspace">
    <section class="main-pane" aria-label="Traffic and mappings tables">
      <div class="toolbar">
        <div class="tabs" role="tablist">
          <button class="tab active" role="tab" aria-selected="true" data-tab="rewrites">
            Live rewrites<span class="tab-count" id="countRewrites">0</span>
          </button>
          <button class="tab" role="tab" aria-selected="false" data-tab="mappings">
            Mappings<span class="tab-count" id="countMappings">0</span>
          </button>
          <button class="tab" role="tab" aria-selected="false" data-tab="learned">
            Learned terms<span class="tab-count" id="countLearned">0</span>
          </button>
        </div>
        <div class="filters">
          <input id="searchInput" class="search-input" type="search" placeholder="Filter path, term, or kind (/)" aria-label="Filter table rows">
          <div class="filter-group" id="outcomeFilters" role="group" aria-label="Filter by outcome">
            <button class="filter-btn active" type="button" data-outcome="all">All</button>
            <button class="filter-btn" type="button" data-outcome="rewritten">Rewritten</button>
            <button class="filter-btn" type="button" data-outcome="blocked">Blocked</button>
            <button class="filter-btn" type="button" data-outcome="passthrough">Passthrough</button>
          </div>
        </div>
      </div>

      <div class="table-wrap" id="panelRewrites">
        <table>
          <thead>
            <tr>
              <th>Time</th>
              <th>Method</th>
              <th>Path</th>
              <th>Status</th>
              <th>Outcome</th>
              <th>Changes</th>
              <th>Latency</th>
              <th>Size</th>
            </tr>
          </thead>
          <tbody id="rewritesBody"></tbody>
        </table>
        <div class="empty-state hidden" id="rewritesEmpty">
          <h3>Waiting for proxied traffic</h3>
          <p>Requests routed through Musugi appear here live with every outbound rewrite, auto-detected mapping, and local gate decision.</p>
        </div>
      </div>

      <div class="table-wrap hidden" id="panelMappings">
        <table>
          <thead>
            <tr>
              <th>Kind</th>
              <th>Real value</th>
              <th>Fiction value</th>
              <th>Created</th>
            </tr>
          </thead>
          <tbody id="mappingsBody"></tbody>
        </table>
        <div class="empty-state hidden" id="mappingsEmpty">
          <h3>No entity mappings yet</h3>
          <p>Domains, IPs, emails, orgs, and workspace paths detected in traffic are mapped automatically into stable fiction.</p>
        </div>
      </div>

      <div class="table-wrap hidden" id="panelLearned">
        <table>
          <thead>
            <tr>
              <th>Status</th>
              <th>Pattern</th>
              <th>Fiction</th>
              <th>Score</th>
              <th>Hits</th>
              <th>Source</th>
            </tr>
          </thead>
          <tbody id="learnedBody"></tbody>
        </table>
        <div class="empty-state hidden" id="learnedEmpty">
          <h3>No learned terms yet</h3>
          <p>Musugi seeds candidate terms from traffic and promotes them after provider refusals.</p>
        </div>
      </div>
    </section>

    <aside class="inspector" aria-label="Rewrite detail inspector">
      <div class="inspector-head">
        <h2 id="inspectorTitle">Rewrite details</h2>
        <button id="copyJsonBtn" type="button" class="hidden">Copy JSON</button>
      </div>
      <div class="inspector-body" id="inspectorBody">
        <div class="empty-state">
          <h3>Select a request</h3>
          <p>Click any row in the rewrites table to inspect exact token replacements, auto-detected mappings, gate patterns, and before/after excerpts.</p>
        </div>
      </div>
    </aside>
  </main>
</div>

<script>
(() => {
  const state = {
    stats: null,
    meta: null,
    events: [],
    mappings: [],
    learned: [],
    selectedId: null,
    activeTab: "rewrites",
    outcomeFilter: "all",
    query: "",
    paused: false,
    freshId: null,
  };

  const $ = (id) => document.getElementById(id);

  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function fmtBytes(n) {
    if (!n) return "0 B";
    if (n < 1024) return n + " B";
    if (n < 1048576) return (n / 1024).toFixed(1) + " KB";
    return (n / 1048576).toFixed(2) + " MB";
  }

  function fmtTime(iso) {
    try {
      const d = new Date(iso);
      return d.toLocaleTimeString([], { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" });
    } catch {
      return iso || "";
    }
  }

  function fmtUptime(ms) {
    const s = Math.max(0, Math.floor((ms || 0) / 1000));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    if (h > 0) return h + "h " + String(m).padStart(2, "0") + "m";
    if (m > 0) return m + "m " + String(sec).padStart(2, "0") + "s";
    return sec + "s";
  }

  function outcomeBadge(outcome) {
    if (outcome === "rewritten") return '<span class="badge badge-rewritten">Rewritten</span>';
    if (outcome === "passthrough") return '<span class="badge badge-passthrough">Passthrough</span>';
    if (outcome === "blocked_leak") return '<span class="badge badge-blocked">Blocked: leak</span>';
    if (outcome === "blocked_riskgate") return '<span class="badge badge-blocked">Blocked: risk gate</span>';
    if (outcome === "blocked_cooldown") return '<span class="badge badge-blocked">Cooldown</span>';
    return '<span class="badge badge-error">Upstream error</span>';
  }

  function statusClass(code) {
    if (code >= 200 && code < 300) return "status-2xx";
    if (code >= 400 && code < 500) return "status-4xx";
    return "status-5xx";
  }

  function flashMaskRail() {
    const rail = $("maskRail");
    rail.classList.remove("flash");
    void rail.offsetWidth;
    rail.classList.add("flash");
  }

  function renderStats() {
    const st = state.stats || {};
    const m = state.meta || {};
    $("metaEngagement").textContent = m.engagement || "default";
    $("metaProfile").textContent = (m.settings && m.settings.terminologyProfile) || "balanced";
    $("metaFailClosed").textContent = m.settings && m.settings.failClosed ? "On" : "Off";
    $("metaUptime").textContent = fmtUptime(st.uptimeMs || 0);

    $("statTotal").textContent = String(st.totalRequests || 0);
    $("statTraffic").textContent = fmtBytes(st.totalReqBytes || 0) + " out / " + fmtBytes(st.totalResBytes || 0) + " in";

    $("statRewritten").textContent = String(st.rewrittenRequests || 0);
    $("statReplacements").textContent = (st.totalReplacements || 0) + " replacements";

    const blocked = st.blockedRequests || 0;
    const blockedEl = $("statBlocked");
    blockedEl.textContent = String(blocked);
    blockedEl.className = "stat-val" + (blocked > 0 ? " block" : "");
    $("statErrors").textContent = (st.upstreamErrors || 0) + " upstream errors";

    $("statMappings").textContent = String(state.mappings.length);
    $("statLearned").textContent = state.learned.filter((l) => l.status === "active").length + " active learned";

    const strikes = m.strikes || 0;
    const strikesEl = $("statStrikes");
    strikesEl.textContent = strikes + " / 3";
    strikesEl.className = "stat-val" + (strikes >= 3 ? " block" : strikes > 0 ? " warn" : "");
    $("statCooldown").textContent = m.cooldownMs > 0
      ? "Cooldown " + Math.ceil(m.cooldownMs / 1000) + "s"
      : "Breaker closed";

    $("statLatency").textContent = (st.avgLatencyMs || 0) + " ms";
    $("statPassthrough").textContent = (st.passthroughRequests || 0) + " passthrough";

    $("countRewrites").textContent = String(state.events.length);
    $("countMappings").textContent = String(state.mappings.length);
    $("countLearned").textContent = String(state.learned.length);
  }

  function filteredEvents() {
    const q = state.query.trim().toLowerCase();
    return state.events.filter((ev) => {
      if (state.outcomeFilter === "rewritten" && ev.outcome !== "rewritten") return false;
      if (state.outcomeFilter === "passthrough" && ev.outcome !== "passthrough") return false;
      if (state.outcomeFilter === "blocked" && !ev.outcome.startsWith("blocked_")) return false;
      if (!q) return true;
      if ((ev.path || "").toLowerCase().includes(q)) return true;
      if ((ev.method || "").toLowerCase().includes(q)) return true;
      if (String(ev.status).includes(q)) return true;
      if ((ev.blockReason || "").toLowerCase().includes(q)) return true;
      if ((ev.replacements || []).some((r) => r.from.toLowerCase().includes(q) || r.to.toLowerCase().includes(q) || r.kind.toLowerCase().includes(q))) return true;
      return false;
    });
  }

  function renderRewritesTable() {
    const rows = filteredEvents();
    const tbody = $("rewritesBody");
    const empty = $("rewritesEmpty");
    if (rows.length === 0) {
      tbody.innerHTML = "";
      empty.classList.remove("hidden");
      return;
    }
    empty.classList.add("hidden");
    tbody.innerHTML = rows.map((ev) => {
      const sel = ev.id === state.selectedId ? " selected" : "";
      const fresh = ev.id === state.freshId ? " fresh" : "";
      const changes = ev.replacementCount > 0
        ? ev.replacementCount + " repl" + (ev.addedMappings.length ? " +" + ev.addedMappings.length + " map" : "")
        : ev.patterns && ev.patterns.length
          ? ev.patterns.join(", ")
          : ev.leaks && ev.leaks.length
            ? ev.leaks.length + " leak(s)"
            : "0";
      return '<tr data-id="' + ev.id + '" class="' + sel + fresh + '">' +
        '<td class="mono">' + esc(fmtTime(ev.at)) + '</td>' +
        '<td class="mono">' + esc(ev.method) + '</td>' +
        '<td class="path-cell" title="' + esc(ev.path) + '">' + esc(ev.path) + (ev.stream ? ' <span class="badge badge-kind">SSE</span>' : '') + '</td>' +
        '<td><span class="status-code ' + statusClass(ev.status) + '">' + esc(ev.status) + '</span></td>' +
        '<td>' + outcomeBadge(ev.outcome) + '</td>' +
        '<td class="mono">' + esc(changes) + '</td>' +
        '<td class="mono">' + esc(ev.ms) + ' ms</td>' +
        '<td class="mono">' + esc(fmtBytes(ev.reqBytes)) + '</td>' +
      '</tr>';
    }).join("");
  }

  function renderMappingsTable() {
    const q = state.query.trim().toLowerCase();
    const rows = state.mappings.filter((m) =>
      !q || m.real.toLowerCase().includes(q) || m.fiction.toLowerCase().includes(q) || m.kind.toLowerCase().includes(q)
    );
    const tbody = $("mappingsBody");
    const empty = $("mappingsEmpty");
    if (rows.length === 0) {
      tbody.innerHTML = "";
      empty.classList.remove("hidden");
      return;
    }
    empty.classList.add("hidden");
    tbody.innerHTML = rows.map((m) =>
      '<tr>' +
        '<td><span class="badge badge-kind">' + esc(m.kind) + '</span></td>' +
        '<td class="mono wrap-cell">' + esc(m.real) + '</td>' +
        '<td class="mono wrap-cell">' + esc(m.fiction) + '</td>' +
        '<td class="mono">' + esc(fmtTime(m.createdAt)) + '</td>' +
      '</tr>'
    ).join("");
  }

  function renderLearnedTable() {
    const q = state.query.trim().toLowerCase();
    const rows = state.learned.filter((l) =>
      !q || l.pattern.toLowerCase().includes(q) || l.fiction.toLowerCase().includes(q) || l.status.toLowerCase().includes(q)
    );
    const tbody = $("learnedBody");
    const empty = $("learnedEmpty");
    if (rows.length === 0) {
      tbody.innerHTML = "";
      empty.classList.remove("hidden");
      return;
    }
    empty.classList.add("hidden");
    tbody.innerHTML = rows.map((l) => {
      const cls = l.status === "active" ? "badge-rewritten" : l.status === "rejected" ? "badge-blocked" : "badge-kind";
      return '<tr>' +
        '<td><span class="badge ' + cls + '">' + esc(l.status) + '</span></td>' +
        '<td class="mono wrap-cell">' + esc(l.pattern) + '</td>' +
        '<td class="mono wrap-cell">' + esc(l.fiction) + '</td>' +
        '<td class="mono">' + esc(l.score) + '</td>' +
        '<td class="mono">' + esc(l.hits) + '</td>' +
        '<td class="mono">' + esc(l.source) + '</td>' +
      '</tr>';
    }).join("");
  }

  function renderInspector() {
    const ev = state.events.find((e) => e.id === state.selectedId);
    const body = $("inspectorBody");
    const copyBtn = $("copyJsonBtn");
    if (!ev) {
      $("inspectorTitle").textContent = "Rewrite details";
      copyBtn.classList.add("hidden");
      body.innerHTML = '<div class="empty-state"><h3>Select a request</h3><p>Click any row in the rewrites table to inspect exact token replacements, auto-detected mappings, gate patterns, and before/after excerpts.</p></div>';
      return;
    }

    $("inspectorTitle").textContent = ev.method + " " + ev.path;
    copyBtn.classList.remove("hidden");

    const parts = [];
    parts.push(
      '<div class="kv-grid">' +
        '<div class="kv-item"><div class="k">Status</div><div class="v"><span class="status-code ' + statusClass(ev.status) + '">' + esc(ev.status) + '</span> ' + outcomeBadge(ev.outcome) + '</div></div>' +
        '<div class="kv-item"><div class="k">Latency</div><div class="v">' + esc(ev.ms) + ' ms' + (ev.stream ? ' (SSE)' : '') + '</div></div>' +
        '<div class="kv-item"><div class="k">Timestamp</div><div class="v">' + esc(ev.at) + '</div></div>' +
        '<div class="kv-item"><div class="k">Payload size</div><div class="v">' + esc(fmtBytes(ev.reqBytes)) + ' out / ' + esc(fmtBytes(ev.resBytes)) + ' in</div></div>' +
      '</div>'
    );

    if (ev.blockReason || (ev.patterns && ev.patterns.length) || (ev.leaks && ev.leaks.length)) {
      const details = [];
      if (ev.blockReason) details.push(esc(ev.blockReason));
      if (ev.patterns && ev.patterns.length) details.push("Patterns: <code>" + esc(ev.patterns.join(", ")) + "</code>");
      if (ev.leaks && ev.leaks.length) details.push("Leaks: <code>" + esc(ev.leaks.map((l) => l.kind + ":" + l.value).join(", ")) + "</code>");
      parts.push('<div class="alert-box">' + details.join("<br>") + '</div>');
    }

    if (ev.replacements && ev.replacements.length > 0) {
      parts.push(
        '<div class="detail-section">' +
          '<div class="detail-section-title"><span>Outbound replacements</span><span>' + ev.replacementCount + ' total</span></div>' +
          '<div class="repl-list">' +
            ev.replacements.map((r) =>
              '<div class="repl-row">' +
                '<span class="tok-from" title="' + esc(r.from) + '">' + esc(r.from) + '</span>' +
                '<span class="tok-sep">-&gt;</span>' +
                '<span class="tok-to" title="' + esc(r.to) + '">' + esc(r.to) + '</span>' +
                '<span class="badge badge-kind">' + esc(r.kind) + (r.count > 1 ? ' x' + r.count : '') + '</span>' +
              '</div>'
            ).join("") +
          '</div>' +
        '</div>'
      );
    }

    if (ev.addedMappings && ev.addedMappings.length > 0) {
      parts.push(
        '<div class="detail-section">' +
          '<div class="detail-section-title"><span>New auto-detected mappings</span><span>' + ev.addedMappings.length + '</span></div>' +
          '<div class="repl-list">' +
            ev.addedMappings.map((m) =>
              '<div class="repl-row">' +
                '<span class="tok-from" title="' + esc(m.real) + '">' + esc(m.real) + '</span>' +
                '<span class="tok-sep">-&gt;</span>' +
                '<span class="tok-to" title="' + esc(m.fiction) + '">' + esc(m.fiction) + '</span>' +
                '<span class="badge badge-kind">' + esc(m.kind) + '</span>' +
              '</div>'
            ).join("") +
          '</div>' +
        '</div>'
      );
    }

    if (ev.beforePreview !== undefined && ev.afterPreview !== undefined) {
      parts.push(
        '<div class="detail-section">' +
          '<div class="detail-section-title"><span>Outbound diff preview</span><span>First changed segment</span></div>' +
          '<pre class="diff-box diff-before">- ' + esc(ev.beforePreview) + '</pre>' +
          '<pre class="diff-box diff-after">+ ' + esc(ev.afterPreview) + '</pre>' +
        '</div>'
      );
    }

    if ((!ev.replacements || ev.replacements.length === 0) && !ev.blockReason && ev.beforePreview === undefined) {
      parts.push('<div class="empty-state"><h3>No content changes</h3><p>This request matched no mapped entities or hotspot terms and passed through cleanly.</p></div>');
    }

    body.innerHTML = parts.join("");
  }

  function renderAll() {
    renderStats();
    renderRewritesTable();
    renderMappingsTable();
    renderLearnedTable();
    renderInspector();
  }

  async function loadSnapshot() {
    try {
      const res = await fetch("/__musugi/api/state");
      if (!res.ok) return;
      const data = await res.json();
      state.stats = data.stats;
      state.meta = data.meta;
      state.events = data.events || [];
      state.mappings = data.mappings || [];
      state.learned = data.learned || [];
      if (state.selectedId === null && state.events.length > 0) {
        state.selectedId = state.events[0].id;
      }
      renderAll();
    } catch {
      // retry on next SSE/poll tick
    }
  }

  let es = null;
  function connectStream() {
    if (es) es.close();
    es = new EventSource("/__musugi/api/events");
    es.onopen = () => {
      if (!state.paused) setStreamStatus("live", "Live");
    };
    es.onerror = () => {
      if (!state.paused) setStreamStatus("offline", "Reconnecting");
    };
    es.addEventListener("rewrite", (e) => {
      if (state.paused) return;
      const msg = JSON.parse(e.data);
      state.stats = msg.stats;
      state.events.unshift(msg.event);
      if (state.events.length > 200) state.events.length = 200;
      state.freshId = msg.event.id;
      if (state.selectedId === null) state.selectedId = msg.event.id;
      flashMaskRail();
      if (msg.event.addedMappings && msg.event.addedMappings.length > 0) {
        void loadSnapshot();
        return;
      }
      renderAll();
    });
    es.addEventListener("cleared", (e) => {
      const msg = JSON.parse(e.data);
      state.stats = msg.stats;
      state.events = [];
      state.selectedId = null;
      renderAll();
    });
  }

  function setStreamStatus(cls, label) {
    const pill = $("streamPill");
    pill.className = "stream-pill " + cls;
    $("streamLabel").textContent = label;
  }

  $("rewritesBody").addEventListener("click", (e) => {
    const tr = e.target.closest("tr[data-id]");
    if (!tr) return;
    state.selectedId = Number(tr.dataset.id);
    state.freshId = null;
    renderRewritesTable();
    renderInspector();
  });

  document.querySelectorAll(".tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activeTab = btn.dataset.tab;
      document.querySelectorAll(".tab").forEach((b) => {
        const active = b === btn;
        b.classList.toggle("active", active);
        b.setAttribute("aria-selected", String(active));
      });
      $("panelRewrites").classList.toggle("hidden", state.activeTab !== "rewrites");
      $("panelMappings").classList.toggle("hidden", state.activeTab !== "mappings");
      $("panelLearned").classList.toggle("hidden", state.activeTab !== "learned");
      $("outcomeFilters").classList.toggle("hidden", state.activeTab !== "rewrites");
    });
  });

  document.querySelectorAll(".filter-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.outcomeFilter = btn.dataset.outcome;
      document.querySelectorAll(".filter-btn").forEach((b) => b.classList.toggle("active", b === btn));
      renderRewritesTable();
    });
  });

  $("searchInput").addEventListener("input", (e) => {
    state.query = e.target.value;
    renderRewritesTable();
    renderMappingsTable();
    renderLearnedTable();
  });

  $("pauseBtn").addEventListener("click", () => {
    state.paused = !state.paused;
    $("pauseBtn").textContent = state.paused ? "Resume stream" : "Pause stream";
    setStreamStatus(state.paused ? "paused" : "live", state.paused ? "Paused" : "Live");
    if (!state.paused) void loadSnapshot();
  });

  $("clearBtn").addEventListener("click", async () => {
    await fetch("/__musugi/api/clear", { method: "POST" });
  });

  $("copyJsonBtn").addEventListener("click", async () => {
    const ev = state.events.find((e) => e.id === state.selectedId);
    if (!ev) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(ev, null, 2));
      $("copyJsonBtn").textContent = "Copied";
      setTimeout(() => { $("copyJsonBtn").textContent = "Copy JSON"; }, 1200);
    } catch {
      // ignore clipboard errors
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "/" && document.activeElement !== $("searchInput")) {
      e.preventDefault();
      $("searchInput").focus();
      return;
    }
    if (state.activeTab !== "rewrites" || document.activeElement === $("searchInput")) return;
    const rows = filteredEvents();
    if (rows.length === 0) return;
    const idx = rows.findIndex((r) => r.id === state.selectedId);
    if (e.key === "ArrowDown") {
      e.preventDefault();
      const next = rows[Math.min(rows.length - 1, idx + 1)] || rows[0];
      state.selectedId = next.id;
      renderRewritesTable();
      renderInspector();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      const prev = rows[Math.max(0, idx - 1)] || rows[0];
      state.selectedId = prev.id;
      renderRewritesTable();
      renderInspector();
    }
  });

  setInterval(() => {
    if (state.stats && !state.paused) {
      state.stats.uptimeMs = (state.stats.uptimeMs || 0) + 1000;
      $("metaUptime").textContent = fmtUptime(state.stats.uptimeMs);
    }
  }, 1000);

  void loadSnapshot();
  connectStream();
})();
</script>
</body>
</html>`;
}