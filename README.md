# ReviewRelay

![ReviewRelay](docs/relay-thumbnail-review-relay-russo-3x2.png)

**Cross-family pull-request review for Bitbucket Cloud** — Codegeist 2026 entry.
*Independent, auditable cross-family review for AI-built PRs.*

**Try it:** [Judge runbook](docs/JUDGE-RUNBOOK.md) ·
[Cross-review skill](skills/reviewrelay-cross-review/SKILL.md)
(Demo script and video ship with the Codegeist submission — they are
gitignored here and not in this repo.)

---

## Executive Summary

AI coding agents now write most of the diff, but the same model family usually
reviews it — so builder blind spots pass review. ReviewRelay enforces one
rule for **declared AI-built PRs**: every such PR is reviewed by an agent from
a *different model family* than the one declared in the commits' `Built-by:`
trailers.

- Builder family is **declared** in trailers; unknown families must declare
  `(family: <name>)` or the review fails closed.
- Reviewer family is **chosen by the app**; same-family review is refused in
  code, before any API call.
- The merge gate blocks until a **fresh, head-SHA-matching, cross-family
  APPROVE** exists. Any new push makes the old verdict stale; attempts per
  head are capped (3) and recorded, so verdicts cannot be shopped for.
  A real Forge LLM APPROVE (the Forge pass's own standalone record) also
  satisfies the gate for non-Claude builders under the same contract;
  placeholders never do.
- PRs with no trailer are human-authored and **exempt by explicit policy**.
  Per-repo policy (`block` / `warn` / `off`), settable from the PR modal,
  controls rollout from day one.

Honest limits are consolidated in [Limitations](#limitations-and-troubleshooting)
below: the trailer is self-declared (an audit mechanism, not cryptography),
and family detection is a name-pattern heuristic plus explicit declaration.

## Quick Start for Judges

No keys or configuration are needed — reviewer providers are preconfigured in
the production app.

1. Install the app from the [installation link](https://is.gd/V8r1RH) into a
   Bitbucket workspace (workspace admin required).
2. Open a PR whose commits carry an AI-builder trailer, e.g.
   `Built-by: codestral-latest (Mistral Vibe)`.
3. Open the PR `...` menu → **Request cross-family review**.
4. Read the posted verdict comment; to see the gate, push a fix commit and
   try to merge before re-reviewing.

Full 10-minute script with expected results:
[`docs/JUDGE-RUNBOOK.md`](docs/JUDGE-RUNBOOK.md).

## Example

Adoption is one trailer line in the head commit(s) (agents stamp commits via
[`SKILL.md`](skills/reviewrelay-cross-review/SKILL.md)):

```text
Built-by: codestral-latest (Mistral Vibe)
```

Unknown builder families declare themselves explicitly, or fail closed:

```text
Built-by: some-new-model (family: acme)
```

The stored verdict records builder and reviewer families, the actual served
reviewer model and provider request ID where available, head SHA, policy
mode, and attempt count.

## How It Works

1. The author opens a PR; commits carry `Built-by:` trailers.
2. A user with **write or admin** permission on the repo clicks
   **Request cross-family review** in the PR `...` menu (the resolver
   verifies the invoking user via `asUser()`, fail closed; an external MCP
   client calling `request-cross-review` is gated the same way).
3. The Forge function reads the trailers and determines the builder family.
   It refuses any same-family reviewer, and refuses unknown builders too —
   *any* single trailer with an unidentifiable family poisons the PR identity
   until it declares `(family: <name>)`. No trailer at all = human-authored
   exemption (explicit policy, not a review).
4. It fetches the PR diff and reviews it in per-file chunks (≤60k chars each,
   every chunk reviewed, verdicts aggregated) with the selected
   different-family reviewer. The reviewer returns structured JSON; the
   verdict enum is validated server-side and the PR comment is rendered from
   it. The diff travels delimiter-wrapped as untrusted data. If the timeout
   budget runs out mid-review, no verdict is stored.
5. Findings are posted as a PR comment, plus best-effort line-anchored inline
   comments for pass 1. The verdict is stored in Forge KVS (Forge key-value
   storage) with a slim append-only attempt history. Re-requesting a review
   for a head SHA with a fresh verdict returns the cached verdict (no
   duplicate comment); `force=true` via MCP/webtrigger re-runs it, up to
   **3 attempts per head SHA** — failed/timed-out runs consume attempts too,
   so repeated failures cannot burn provider quota without bound. Diffs over
   2M chars are refused before any provider spend; empty-diff PRs are exempt
   at the gate (nothing to review).
6. The **Cross-family review** merge check runs automatically on every push.
   In `block` mode (default) it blocks merging until a fresh (<24h),
   head-SHA-matching, coverage-complete cross-family APPROVE exists — legacy
   truncated-review records and unknown-family trailers block too. A real
   Forge-pass APPROVE (pass 2's own record) also satisfies the gate for
   non-Claude builders, under the same freshness/SHA/coverage contract. `warn`
   never blocks; `off` disables. Set per repo from the PR modal's policy
   toggle, via the token-guarded webtrigger `?action=policy&mode=warn`, or
   the `REVIEWRELAY_POLICY` app variable as the default.

**Table 1 — Review Pass Configuration and Merge-Gating Effect**

| Review Pass | Purpose | Merge-Gating Effect | Trigger Mechanism |
|---|---|---|---|
| 1. Cross-family review | Primary independent review by a different-family reviewer | **Gates merges** in `block` mode | Modal main button, MCP tool, or webtrigger |
| 2. Forge LLM review | Forge-hosted Claude review (Forge catalog is Claude-only; skipped, disclosed, for Claude-family builders) | **Gates merges for non-Claude builders** — a real (non-placeholder), fresh, head-matching Forge APPROVE from its standalone record satisfies the block-mode gate under the same contract as pass 1; never stored into the primary record | Separate modal button (own record + comment, used by the gate fallback); also included in combined MCP/webtrigger runs as a scorecard section. Placeholder unless enabled via app variable — see Security Notes |
| 3. Rovo Code Reviewer | Manual comparison help | None | **How to compare with Rovo** button - a help panel only; no API exists to invoke or read Rovo's review programmatically |

**Table 2 — Ordered Reviewer Selection and Verification Policy**

| Priority | Reviewer Candidate | Authentication Requirement | Verification Applied |
|---|---|---|---|
| 1 | Muse Ember 1.1 (`:free`) | OpenRouter key | Served-model family checked against requested family; mismatch discards the candidate |
| 2 | Other OpenRouter `:free` families (Gemma, GLM, Nemotron, Flint) | OpenRouter key | Same served-model check; every builder family in the PR always filtered |
| 3 | Mistral Codestral (direct API) | Mistral key (optional) | Served-model family checked where returned |
| 4 | Forge LLMs Claude Sonnet 5.5 (Atlassian-hosted, `@forge/llm`) | None — billed to the app developer per token | No served-model identifier is returned; the pinned requested model is recorded. **Disabled by default**; in the primary chain reached only when enabled and the free pool is unavailable, and directly via the standalone Forge button when enabled |

Demo pairing: **Mistral Codestral builds → Muse Ember 1.1 reviews**.
There is no same-model fallback candidate.

**Table 3 — Principal System Components and Responsibilities**

| Component | Responsibility |
|---|---|
| `manifest.yml` | Declares the PR action, merge check, actions/MCP tools, Rovo agent/skill, webtrigger, scopes, and egress allowlist |
| `src/frontend/index.jsx` | PR-action modal: preview, run buttons, policy toggle, result and help panels |
| `src/gate.js` | Resolver handlers, merge-check gate, token-guarded webtrigger |
| `src/core.js` | Review orchestration, verdict storage, attempt caps, policy modes, comment rendering |
| `src/reviewer.js` | Reviewer candidate chain, served-model verification, diff chunking |
| `src/trailers.js` | `Built-by:` trailer parsing and builder-family identification |
| `src/bitbucket.js` | Bitbucket REST client (PR context, diff, comments) |
| `src/mcp.js` | MCP/Rovo action handlers (`get-pr-context`, `request-cross-review`, `get-review-verdict`) |
| `src/index.js` | Entrypoint wiring manifest handlers to gate/core/mcp modules |

## Availability Status

**Table 4 — Platform Surface Availability by Installation Context**

| Capability | Availability Status | Judge-Relevant Notes |
|---|---|---|
| Bitbucket PR action | Verified — primary judge path | Modal with preview, run buttons, and policy toggle |
| Merge check (`block` mode) | Verified — primary judge path | Requires workspace-admin enablement of custom merge checks; marking it *Required* requires the applicable Bitbucket plan |
| `rovo:agent` (**ReviewRelay Reviewer**) | Declared in manifest; not reachable on a Bitbucket-only install | The agent does not appear in the Jira Rovo picker (workspace vs. site scope split). Actions are invocation-ready for whichever surfacing Atlassian enables first |
| `rovo:mcp` tools | Verified only via a separate developer-managed Jira companion | The companion is **not part of this submission** and its fixed endpoint is tied to that install; judges should not expect MCP to work from a fresh install. Verbatim verification responses: [`examples/MCP-VERIFICATION.md`](examples/MCP-VERIFICATION.md) |

### Rovo agent (`rovo:agent`)

The manifest declares a **ReviewRelay Reviewer** agent (name respects the
30-char limit) bound to the same three actions below, plus a packaged
`rovo:skill` playbook. The agent does not impersonate any model; family
enforcement happens in `request-cross-review`, which runs in the invoking
user's context (`asUser()`). See Table 4 for the install-scope constraint.

### MCP tools (`rovo:mcp`)

**Table 5 — MCP Tool Reference**

| Tool | Function |
|---|---|
| `get-pr-context` | PR title/branches, builder identity + family, suggested reviewer |
| `request-cross-review` | Run the review, post comment, store + return verdict |
| `get-review-verdict` | Latest stored verdict for a PR |

Verified live 2026-12-17/18 from VS Code Copilot (agent mode) on the developer
install: `get-pr-context` returned real PR context and `request-cross-review`
ran a full APPROVE review (Mistral builder → GLM reviewer) with the PR
comment posted. Verbatim responses: [`examples/MCP-VERIFICATION.md`](examples/MCP-VERIFICATION.md).
This verifies the companion prototype, not MCP availability
on a judge's fresh install.

## Modal Layout

The PR-action modal (Bitbucket-hosted chrome, no app title bar) has three
rows in its idle state:

1. **Preview + run buttons** — one-line builder → reviewer (first choice)
   preview with plain-words policy (`BLOCK (merge blocked)`). The preview
   reflects configured providers only; if the first choice is unavailable
   at run time (rate limit, dead alias, served-model mismatch) the run
   falls through the chain and the **served** model is what gets recorded
   in the verdict comment, separated by blank
   space from the blue primary **Run cross-family review** button, and below
   that the separate blue **Run Forge LLM review** button.
2. **Policy row** (blank-line separated) — `Policy: BLOCK — merges blocked
   until a different-family APPROVE exists. Change:` followed by
   **[Block merges] [Warn only] [Off]** toggle buttons.
3. **Help row** — bordered **How to compare with Rovo** button on its own
   row. It opens a pure help panel (numbered steps + the note that Rovo does
   not disclose its exact model family).

Result states swap the body in place: primary done (verdict + builder→reviewer
+ status line), Forge-only done (its own verdict line, noting it gates merge
for non-Claude builders; placeholder wording while the Forge API is disabled,
skipped wording for Claude builders), Rovo
help panel, and error (Try again / Close).

## Limitations and Troubleshooting

- **Self-declared identity.** The `Built-by:` trailer is a policy/audit
  mechanism, not cryptography; family detection is a name-pattern heuristic
  plus the explicit `(family: …)` declaration.
- **Single-tenant provider keys.** Provider keys are app-global today
  (demo posture). Per-install BYOK and per-workspace rate limits are the
  documented post-hackathon path.
- **Unknown builder?** The review fails closed until the trailer declares
  `(family: <name>)`.
- **Stale verdict?** Any push invalidates the previous verdict; re-run the
  review for the new head SHA.
- **Attempt limit reached?** Up to 3 attempts per head SHA are recorded;
  push a new commit for a fresh budget.
- **Merge check missing?** A workspace admin must enable custom merge checks
  (and the applicable Bitbucket plan is required to mark it *Required*).
- **Rovo panel missing?** A Jira admin must enable Code Reviewer under
  Rovo Dev → Settings → Bitbucket repositories (paid Jira/Teamwork plan;
  reviews consume Rovo credits). The ReviewRelay verdict stands on its own.
- **Policy surprises?** `warn` never blocks; `off` disables the gate.
  No-trailer (human) PRs are exempt in every mode.

## Developer Setup

These steps create and deploy **your own** Forge app. Judges installing the
submission app do not need to clone, register, or configure provider keys.

Prerequisites: Node ≥22, a Forge account (`npx forge login`), and permission
to install apps into a Bitbucket workspace. The app is Bitbucket-scoped and
installs into a **Bitbucket workspace**, not a Jira site.

**Table 6 — Configuration Variables**

| Variable | Required | Description |
|---|---|---|
| `OPENROUTER_API_KEY` | Yes | OpenRouter reviewers (primary chain) |
| `MISTRAL_API_KEY` | No | Enables the direct Mistral Codestral candidate |
| `REVIEWRELAY_TRIGGER_TOKEN` | For webtrigger use | Header-only (`X-ReviewRelay-Token`), admin tier (all actions); unset with companion also unset = webtrigger disabled (503) |
| `REVIEWRELAY_COMPANION_TOKEN` | No | Restricted tier for the Jira companion proxy: only `context` / `run-review` / `verdict` actions |
| `REVIEWRELAY_POLICY` | No | Default policy mode (`block` / `warn` / `off`) |
| `REVIEWRELAY_FORGE_LLM_ENABLED` | No | Set `true` to enable the Forge LLM pass (disabled by default) |

```bash
npm ci
npx forge login
```

The checked-in `manifest.yml` already has an app ID. To deploy a separate
app you own, register that app and update the manifest ID as Forge directs;
do not register again when deploying the existing app. Set keys as
**encrypted** Forge app variables before deploying:

```bash
forge variables set OPENROUTER_API_KEY --encrypt --read-secret-value
# Optional:
forge variables set MISTRAL_API_KEY --encrypt --read-secret-value
npx forge deploy
npx forge install           # install into a Bitbucket workspace
```

## Tests

```bash
npm test                    # node --test — full suite (160 tests): trailers incl.
                            # explicit-family fail-closed, family enforcement,
                            # served-model verification, chunking/aggregation,
                            # JSON verdicts, gate policy + merge-check handler,
                            # attempt caps (incl. failed runs), inline anchors,
                            # MCP/webtrigger tiers, Forge-only pass, placeholder,
                            # policy + run permission checks, review deadline
                            # budget, family-alias canonicalisation
npx @forge/cli@16.1.0 lint  # manifest + code lint (clean)
```

## Security Notes

- The OpenRouter key lives only in encrypted Forge app variables
  (owner-configured in prod; judges install the app and configure nothing).
- No provider secrets, customer data, or personal paths are committed. The
  repository does include the Forge app ID and a reference to the configured
  MCP endpoint.
- Diffs are reviewed in per-file chunks (≤60k chars each) with complete
  coverage; an incomplete review stores no verdict. 402/429/5xx responses —
  and served-model family mismatches — fall back through the configured
  reviewer chain, then fail closed (merge check blocks).
- Modal **Run** buttons and the MCP `request-cross-review` action require
  the invoking user to hold **write or admin** permission on the repository
  (verified via `asUser()`, fail closed when unverifiable); the policy
  toggle requires **admin**. A placeholder verdict is hard-blocked from
  ever satisfying the gate.
- Webtrigger tokens are **header-only** (`X-ReviewRelay-Token`) and tiered:
  the admin token may use every action; the restricted companion token
  (held by the Jira companion prototype) may only call
  `context`/`run-review`/`verdict`. Comparison is constant-time.
- The Forge LLM API is **disabled by default** (owner decision 2026-12-15):
  the dedicated pass returns a disclosed placeholder verdict with no API
  call or billing, and the primary chain skips the Forge candidate entirely.
  When enabled (`REVIEWRELAY_FORGE_LLM_ENABLED=true`), a real standalone
  Forge APPROVE can satisfy the block-mode gate for non-Claude builders
  (fresh, head-matching, full-coverage, cross-family); placeholders never
  qualify, in either path.
  Enabling it (`REVIEWRELAY_FORGE_LLM_ENABLED=true`) bills token usage to
  the app developer's Forge bill with no free allowance. The submission video
  shows a live Forge pass recorded while this setting was enabled; the
  production judge install keeps it disabled by default.
