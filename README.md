<p align="center">
  <img src="./assets/readme/hero.svg" width="100%" alt="Policy-violation ban reduction — musugi — anonymizing proxy for AI coding agents on authorized security engagements. Terminal proof: musugi test turns visit api.acme-corp.com into visit api.devtarget.local outbound and back inbound, with no leaks.">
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
5. **Account-ban breaker** — provider refusals are counted (persisted per
   engagement). Three strikes in 10 minutes opens a 15-minute local
   cooldown (HTTP 429 + `Retry-After`), and post-strike gate patterns arm
   after the first refusal. Refusals also feed the learner below.

Responses flow back through the inverse mapping: fiction domains, IPs, and
orgs are restored in JSON bodies and SSE streams, including fiction split
across streamed deltas.

## Quick start

Requires Node ≥ 23.6. MITM mode additionally shells out to `openssl`
(already present on macOS/Linux dev machines). No runtime dependencies.

```bash
git clone <this-repo> musugi && cd musugi

# 1. Create an engagement and map your in-scope targets
node src/cli.ts init acme --domain acme-corp.com --org Acme

# 2. Preview rewriting without any proxy running
node src/cli.ts test "visit api.acme-corp.com"

# 3. Point Muse at the local proxy (patches ~/.config/muse/settings.json)
node src/cli.ts setup --write

# 4. Run the proxy, then use Muse normally (separate terminal)
node src/cli.ts proxy --port 18080
```

Or launch Muse through the proxy in one step:

```bash
node src/cli.ts run -- exec "review the staging API"
```

Prefer zero-config interception? MITM mode terminates TLS locally for
intercepted hosts and needs no base-URL change:

```bash
node src/cli.ts proxy --mitm --host api.meta.ai
musugi setup   # prints the endpoint_transport.proxy / ca_bundle snippet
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
| `proxy [--mitm] [--host H] [--port N] [--upstream URL]` | Run the proxy |
| `run [--port N] -- <muse args…>` | Start proxy and launch Muse through it |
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
  provider-side counting is server-side and cumulative. Never rewrite
  around testing outside your program scope.
- **Opaque payloads are check-only.** Base64/hex/data-URI blobs are
  forwarded byte-for-byte when clean; their decoded text is leak-scanned
  and gate-checked, and hot content inside them is refused locally.
- **Protocol fields are forwarded verbatim** (`model`, `role`, `type`,
  `name`, ids…). Hot terms hiding there are blocked locally, not rewritten.
- **Terminology is one-way.** Dictionary fictions are not restored inbound;
  only identifier mappings round-trip.

## Development

```bash
npm test            # 105 tests: proxy, MITM, rewrite, learn, detect, SSE, CLI, store
npm run typecheck
```

State, CA material, and logs stay under `MUSUGI_HOME` (`~/.config/musugi`
by default); engagement files contain your real mappings — treat exports
as sensitive.

## License

MIT. For authorized security engagements only.
