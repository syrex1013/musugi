<p align="center">
  <img src="./assets/readme/hero.svg" width="100%" alt="Policy-violation ban reduction — musugi — local guard layer for AI coding agents, any workload. Terminal proof: musugi test turns visit api.acme-corp.com into visit api.devtarget.local outbound and back inbound, with no leaks.">
</p>

Musugi is not a clone of Muse or Claude Code. It is the local guard layer
in front of the agent you already run, built for one job: reducing
account-ban risk from provider policy violations. Target identifiers and
hot security terminology are rewritten to stable local fiction before a
request leaves your machine, restored in responses, and anything
policy-triggering that survives rewriting is refused locally — never
forwarded, never counted as a strike.

## Proof

```text
$ musugi test "visit api.acme-corp.com"
outbound: visit api.devtarget.local
inbound:  visit api.acme-corp.com
leaks:    none
```

## How it works

<p align="center">
  <img src="./assets/readme/workflow.svg" width="100%" alt="Request flow: agent request, musugi rewrite, local leak-scan and risk gate, then provider API sees fiction only; responses return with fiction restored.">
</p>

1. **Detect + map** — domains, subdomains, IPs, emails, orgs, workspace/home
   paths, cloud ARNs, account IDs, and secret-shaped strings are auto-detected
   and assigned stable fiction (`api.acme-corp.com` → `api.devtarget.local`).
   Explicit mappings (`add`) always win.
2. **Terminology rewrite** — a curated dictionary (strict/balanced profiles)
   with inflection, snake/kebab/camel/fused variants swaps hot terms
   (`reverse shell`, `credential dumping`, …) for neutral fiction,
   one-way outbound only.
3. **Pre-flight scrub** — high-signal verb roots and gadget names the
   dictionary missed (`mimikatz`, `lsass`, `exfiltrate`, …) are replaced
   even inside identifiers, skipping spans already covered by fiction.
4. **Local gate (fail-closed)** — after rewriting, a leak scan refuses any
   request still containing a mapped real value, and a risk gate refuses
   residual intent/gadget patterns (credential-theft combos, evasion
   phrasing, C2 terms). Blocked requests never reach the provider: zero
   upstream calls. Zero upstream strikes.
5. **Account-ban breaker** — provider refusals are counted (persisted
   across restarts). Three strikes in 10 minutes opens a 15-minute local
   cooldown (HTTP 429 + `Retry-After`), and post-strike gate patterns arm
   after the first refusal. Refusals also feed the learner below.

Responses flow back through the inverse mapping: fiction domains, IPs, and
orgs are restored in JSON bodies and SSE streams, including fiction split
across streamed deltas.

## Quick start

Requires Node ≥ 23.6. MITM mode additionally shells out to `openssl`
(already present on macOS/Linux dev machines). Runtime dep: `picocolors`
for CLI formatting (honors `NO_COLOR` / `FORCE_COLOR`).

```bash
git clone <this-repo> musugi && cd musugi
npm install
npm link   # once: puts `musugi` on PATH (or keep using node src/cli.ts)

# Zero-config: no engagement, no setup required. Terminology rewriting,
# the local gate, refusal learning, and the antiban breaker are active
# from the first request, and auto-detected identifiers are mapped on
# the fly into a default bucket — for any workload you run through your
# agent, not only pentest engagements.
node src/cli.ts test "visit api.acme-corp.com"     # preview rewriting

# One command — Muse interactively, through the proxy:
musugi
# Same, with a prompt:
musugi run -- exec "review the staging API"

# Long-running proxy: auto-patches Muse settings so `muse` in any other
# terminal/window uses musugi. Ctrl+C (or SIGTERM) restores Muse settings
# and stops the proxy.
musugi proxy --port 18080
# optional manual patch without starting the proxy:
musugi setup --write
```

Named engagements are optional organizers, not prerequisites:
`node src/cli.ts init acme --domain acme-corp.com --org Acme` keeps
mappings, scope, and learned terms for one target set separate from the
default bucket. Pass `--engagement acme` to any command to switch.

Prefer zero-config interception? MITM mode terminates TLS locally for
intercepted hosts and needs no base-URL change:

```bash
node src/cli.ts proxy --mitm --host api.meta.ai
node src/cli.ts setup   # prints the endpoint_transport.proxy / ca_bundle snippet
```

## Commands

| Command | Purpose |
|---|---|
| `init [name] [--domain D,…] [--org NAME]` | Create an engagement, make it active |
| `add <kind> <value…>` | Add mappings: domain, ip, email, org, path, cloud, account, secret, rule |
| `scope add\|remove\|list` | Manage in-scope domains |
| `list` / `status` / `map` | Show mappings, engagement state, look up a value |
| `test <text>` | Preview outbound/inbound rewriting + leak scan |
| `verify [file…]` | Scan a report for unmapped or leaking values |
| `terms [--profile P] [--list]` | Show or set terminology profile |
| `learn status\|list\|suggest\|add\|reject` | Inspect/grow the learned soft lexicon |
| `settings [--fail-closed on\|off] …` | Show or change rewriter settings |
| `export` / `import <file>` | Move an engagement between machines |
| `setup [--write] [--port N]` | Print or patch Muse endpoint configuration |
| `proxy` / `ui` / `dashboard` `[--mitm] [--host H] [--port N] [--upstream URL] [--no-muse]` | Run the proxy (live rewrite dashboard at `/__musugi`); auto-routes Muse in every terminal unless `--no-muse`; Ctrl+C restores Muse settings |
| `run [--port N] [--no-muse] -- <muse args…>` | Start proxy and launch Muse through it (also patches Muse for other terminals; Ctrl+C restores) |
| `hook pre-tool-use\|install\|uninstall` | Claude Code tool-argument rewriting hook |
| `reset --yes [--all]` | Delete the mapping store (and, with `--all`, the local CA) |

Run `node src/cli.ts help` for the full flag list.

## Configuration

State lives in `~/.config/musugi/state.json` (override with `MUSUGI_HOME`).
Defaults for new installs:

| Setting | Default | Effect |
|---|---|---|
| `failClosed` | on | Leak scan, scrub, and risk gate refuse locally instead of forwarding |
| `terminologyProfile` | `strict` | `strict` / `balanced` / `off` dictionary coverage |
| `autoDetect` | on | Auto-map detected entities in request text |
| `learnEnabled` / `learnAutoPromote` | on / on | Learn hot terms from traffic + provider refusals; terms already seen in traffic promote on first refusal, successes decay candidate scores |
| `learnPromoteScore` | 2 | Refusal-score threshold for auto-promotion of unseen terms |

Inspect or change any of these with `musugi settings` — e.g.
`musugi settings --promote-score 1 --terminology balanced`.

Learning is conservative by design: refusal detection requires error-status
policy vocabulary or first-person refusal shapes, short generic stems need
full-word boundaries (`reconnect` never learned as `recon`), and strikes
are recorded even with learning disabled so the breaker always protects.

## Limits

- **Not a guarantee.** Musugi removes the strike paths it controls —
  burst/retry accumulation, uncovered terms, residual hot content — but
  provider-side counting is server-side and cumulative, and no local
  layer makes prohibited content compliant — musugi only cuts the
  accidentally-fixable strike paths it controls.
- **Opaque payloads are check-only.** Base64/hex/data-URI blobs are
  forwarded byte-for-byte when clean; their decoded text is leak-scanned
  and gate-checked, and hot content inside them is refused locally.
- **Protocol fields are forwarded verbatim** (`model`, `role`, `type`,
  `name`, ids…). Hot terms hiding there are blocked locally, not rewritten.
- **Terminology is one-way.** Dictionary fictions are not restored inbound;
  only identifier mappings round-trip.

## Development

```bash
npm test            # proxy, MITM, rewrite, learn, detect, SSE, CLI, muse, store
npm run typecheck
```

State, CA material, logs, and live proxy runtime stay under `MUSUGI_HOME`
(`~/.config/musugi` by default). While `musugi proxy` / `musugi run` is
up, Muse's `endpoint_transport` is patched to the local proxy; Ctrl+C /
SIGTERM restores the previous Muse settings. Engagement files contain
your real mappings — treat exports as sensitive.

## License

MIT. Your activity, your responsibility: musugi cuts accidental strike
paths; it does not make prohibited content compliant.
