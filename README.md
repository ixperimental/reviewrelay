# ReviewRelay

**Cross-family pull-request review for Bitbucket Cloud** — Codegeist 2026
entry (judge pack: [`docs/JUDGE-RUNBOOK.md`](docs/JUDGE-RUNBOOK.md)).

## The problem

AI coding agents now write most of the diff, but the same model family usually
reviews it — so builder blind spots pass review. ReviewRelay enforces one rule
for **declared AI-built PRs**: **the builder never reviews its own work** —
every such PR is reviewed by an agent from a *different model family* than
the one declared in the commits' `Built-by:` trailers. (PRs with no trailer
are human-authored and exempt by explicit policy; a trailer whose family is
unknown must declare it — see below — or the review fails closed.)

### Why ReviewRelay?

Code-review tools can provide useful findings. ReviewRelay addresses a
different requirement: enforcing and recording a cross-family reviewer for
PRs whose commits declare an AI builder. The app selects from its configured
reviewer chain, checks the served model family when the provider returns it,
and records the model and request ID where available. This README describes
ReviewRelay's behavior; it does not assess other products' internal model
routing or disclosure practices.

ReviewRelay provides this policy and audit layer:

- builder family is **declared** (`Built-by:` trailer; unknown models must
  declare `(family: <name>)` or fail closed), reviewer family is
  **chosen by the app** — both are recorded in the verdict + PR comment,
  and external providers' returned model families are checked against the
  requested family (a mismatch discards that candidate; Forge LLM's pinned
  model is an exception because its response has no served-model identifier);
- same-family review is refused **in code** (before any API call);
- the merge gate blocks until a **fresh, head-SHA-matching, cross-family
  APPROVE** exists — push new code and the old verdict no longer counts;
  attempts per head are capped (3) and recorded, so verdicts can't be
  shopped for;
- human-authored PRs (no AI trailer) are exempt by explicit policy;
  per-repo policy (`block` / `warn` / `off`) — settable from the PR modal —
  controls rollout from day one.

Honest limits: the trailer is self-declared (a policy/audit mechanism, not
cryptography), and family detection is a name-pattern heuristic plus the
explicit `(family: …)` declaration. Adoption is one line — see
[`skills/reviewrelay-cross-review/SKILL.md`](skills/reviewrelay-cross-review/SKILL.md).

## How it works

1. Author opens a PR in Bitbucket. Commits carry trailers, e.g.
   `Built-by: codestral-latest (Mistral Vibe)`.
2. Anyone clicks **Request cross-family review** in the PR `...` menu
   (or an external MCP client calls the `request-cross-review` tool).
3. The Forge function reads the trailers, determines the builder family, and
   **refuses** any same-family review — and refuses unknown builders too
   (fail closed; *any* single trailer with an unidentifiable family poisons
   the PR identity until it declares `(family: <name>)`). No trailer at all
   = human-authored exemption (explicit policy, not a review).
4. It fetches the PR diff and reviews it in per-file chunks (≤60k chars
   each, every chunk reviewed, verdicts aggregated) with the selected
   different-family reviewer. Demo pairing: **Mistral Codestral builds →
   Muse Ember 1.1 reviews**. Runtime chain (preference order, every
   builder family in the PR always filtered): Muse Ember → other
   OpenRouter `:free` families (Gemma, GLM, Nemotron, Flint) → Mistral
   Codestral (direct API) → **Forge LLMs Claude Sonnet 5.5** (Atlassian-hosted
   last resort via `@forge/llm` — no provider key, usage billed to the app
   developer per token, reached only when enabled and the free pool is
   unavailable). External providers that return the served model are checked
   against the requested family. Forge LLM does not return a served-model
   identifier, so that path records the pinned requested Claude model rather
   than independently verifying a served-model name.
   **The Forge LLM API is disabled by default** (owner decision 2026-12-15):
   the dedicated pass returns a disclosed placeholder verdict with no API call
   or billing, and the primary chain skips the Forge candidate entirely.
   Re-enable with the `REVIEWRELAY_FORGE_LLM_ENABLED=true` app variable.
   There is no same-model fallback candidate. The
   reviewer returns structured JSON; the verdict enum is validated
   server-side and the PR comment is rendered from it. The diff travels
   delimiter-wrapped as untrusted data. If the timeout budget runs out
   mid-review, no verdict is stored.
5. Findings are posted as a PR comment (plus best-effort line-anchored
   inline comments for pass 1). Three passes exist: pass 1 is the
   cross-family review above (the only one that gates) with a manual
   Rovo Code Reviewer marker section (pass 3 — no API exists to invoke or
   read Rovo’s review programmatically); pass 2 is an informational Forge
   LLM Claude second opinion (skipped, disclosed, for Claude-family
   builders — the Forge catalog is Claude-only). The modal runs pass 1
   from its main button and pass 2 from a separate “Run Forge LLM review”
   button (separate record + comment); MCP/webtrigger combined runs
   include pass 2 in the same scorecard comment. Then the verdict (builder/reviewer families, actual
   served reviewer model + provider request id, head SHA, policy mode,
   attempt count, timestamp) is stored in Forge KVS, with a slim
   append-only attempt history. Re-requesting a review for a head SHA that
   already has a fresh verdict returns the cached verdict (no duplicate
   comment); `force=true` via MCP/webtrigger re-runs it up to **3 attempts
   per head SHA**, then returns the stored verdict.
6. The **Cross-family review merge check** runs automatically on every push.
   In `block` mode (default) it blocks merging until a fresh (<24h),
   head-SHA-matching, coverage-complete cross-family APPROVE exists —
   legacy truncated-review records and unknown-family trailers block too.
   `warn` never blocks; `off` disables. No-trailer (human) PRs are exempt
   in every mode. Set per repo from the PR modal's policy toggle, via the
   token-guarded webtrigger `?action=policy&mode=warn`, or the
   `REVIEWRELAY_POLICY` app variable as the default.

## Bonus eligibility and verified availability

The manifest declares a `rovo:agent` (**ReviewRelay Reviewer**) and `rovo:mcp`
tools, making those modules eligible for the corresponding bonus criteria.
Their availability differs by install. The Bitbucket-only app's agent does not
appear in the Jira Rovo picker. MCP was verified through a separate Jira
companion app on a developer-managed paired install, but that companion is
**not part of the submission** and its fixed webtrigger URL is tied to that
install. Judges should not expect the MCP tools to work from a fresh install
of this submission. The demonstrable judge paths are the Bitbucket PR action
and merge check. See the MCP section below and
[`docs/PATH-B-JIRA-COMPANION-PLAN.md`](docs/PATH-B-JIRA-COMPANION-PLAN.md) §12
for the companion prototype details.

## Rovo agent (`rovo:agent`, Best Agents bonus path)

The app declares a **ReviewRelay Reviewer** Rovo agent (30-char name limit
respected) bound to the same three actions
(`get-pr-context` → `request-cross-review` → `get-review-verdict`), plus a
packaged `rovo:skill` playbook. The agent does not impersonate any model;
family enforcement happens in `request-cross-review`, which runs in the
invoking user’s context (`asUser()`).

**Install-scope constraint:** the current build is installed in Bitbucket
(workspace scopes). Installing the same build into Jira fails with
“Workspace scopes can not be used with site scopes,” so the agent does not
appear in Jira Rovo Chat (verified: picker/Browse-agents searches return no
ReviewRelay agent). Bitbucket PR action + merge check are the verified paths;
the actions themselves are invocation-ready (declared outputs, `asUser`
client) for whichever surfacing Atlassian enables first (Global Apps /
Connected-apps exposure for Bitbucket installs).

## MCP tools (`rovo:mcp`, Atlassian MCP bonus path)

| Tool | Purpose |
|---|---|
| `get-pr-context` | PR title/branches, builder identity + family, suggested reviewer |
| `request-cross-review` | Run the review, post comment, store + return verdict |
| `get-review-verdict` | Latest stored verdict for a PR |

Developer-managed companion endpoint (site-admin exposure enabled 2026-12-17;
the companion proxies to this app). It is tied to that paired install and is
not a working endpoint for a judge's fresh install:
`https://mcp.atlassian.com/forge/5d0df47a-c58f-418c-9961-40ca734f0f29`

Verified live 2026-12-17 from VS Code Copilot (agent mode) on the developer
install: `get-pr-context` returned real PR context and `request-cross-review`
ran a full APPROVE review (mistral builder → zhipu-glm reviewer) with the PR
comment posted. This verifies the companion prototype, not MCP availability
on a judge's fresh install.

## Modal layout

The PR-action modal (Bitbucket-hosted chrome, no app title bar) has three rows
in its idle state:

1. **Preview + run buttons** — one-line builder → suggested reviewer preview
   with plain-words policy (`BLOCK (merge blocked)`), separated by blank
   space from the blue primary **Run cross-family review** button, and
   below that the separate blue **Run Forge LLM review** button.
2. **Policy row** (blank-line separated) — `Policy: BLOCK — merges blocked
   until a different-family APPROVE exists. Change:` followed by bordered
   **[Block merges] [Warn only] [Off]** toggle buttons.
3. **Compare row** — bordered **How to compare with Rovo** button on
   its own row (a pure help panel — no PR comment is posted).

Result states swap the body in place: primary done (verdict + builder→reviewer
+ status line), Forge-only done (its own verdict line, labelled informational;
placeholder wording while the Forge API is disabled), Rovo how-to panel
(help-only: numbered steps + model-opacity note, nothing posted), and error
(Try again / Close). All secondary buttons use the bordered
`default` appearance; only the primary Run is filled blue.

## Judges: start here

[`docs/JUDGE-RUNBOOK.md`](docs/JUDGE-RUNBOOK.md) has the paste-ready Devpost
text, the 10-minute judge test script with expected results, bonus targeting,
and known limitations. Short version: install from the submission link ->
open a PR whose commits carry `Built-by: codestral-latest (Mistral Vibe)` ->
PR `...` menu -> **Request cross-family review**. No keys or configuration
needed — reviewer providers are preconfigured in the prod app.

## Developer setup for a fresh clone

These steps create and deploy your own Forge app. Judges installing the
submission app should use the install link above; they do not need to clone,
register, or configure provider keys.

```bash
npm ci
npx forge login
```

The checked-in `manifest.yml` already has an app ID. To deploy a separate
app you own, register that app and update the manifest ID as Forge directs;
do not register again when deploying the existing app. Configure provider
keys as Forge app variables before deploying. `OPENROUTER_API_KEY` is needed
for the OpenRouter reviewers; `MISTRAL_API_KEY` is optional and enables the
direct Mistral candidate.

```bash
forge variables set OPENROUTER_API_KEY <key>
# Optional:
forge variables set MISTRAL_API_KEY <key>
npx forge deploy
npx forge install           # install into a Bitbucket workspace
```

The app is Bitbucket-scoped and installs into a **Bitbucket workspace**, not a
Jira site. To demonstrate merge blocking, a workspace admin must enable
**Custom merge checks**; marking *Cross-family review* as Required on the test
repo also requires the applicable Bitbucket plan.

## Tests

```bash
npm test                    # node --test — 131 tests (trailers incl. explicit-family fail-closed,
                            # family enforcement, served-model verification, chunking/aggregation,
                            # JSON verdicts, gate policy + merge-check handler, attempt caps,
                            # inline anchors, MCP/webtrigger tiers, Forge-only pass, placeholder,
                            # policy permission checks, review deadline budget)
npx @forge/cli@16.1.0 lint  # manifest + code lint (clean)
```

## Security notes

- The OpenRouter key lives only in Forge app variables (owner-configured in
  prod; judges install the app and configure nothing).
- No provider secrets, customer data, or personal paths are committed. The
  repository does include the Forge app ID and the configured MCP endpoint.
- Diffs are reviewed in per-file chunks (≤60k chars each) with complete
  coverage; an incomplete review stores no verdict. 402/429/5xx responses —
  and served-model family mismatches — fall back through the configured
  reviewer chain, then fail closed (merge check blocks).
- Provider keys are app-global today (single-tenant demo posture): per-install
  BYOK and per-workspace rate limits are the documented post-hackathon path.
- Webtrigger tokens are **header-only** (`X-ReviewRelay-Token`) and tiered:
  the admin token may use every action; the restricted companion token
  (held by the Jira companion prototype) may only call
  `context`/`run-review`/`verdict`. Comparison is constant-time.
- The Forge LLM API is **disabled by default** (placeholder pass, no calls,
  no billing); enabling it (`REVIEWRELAY_FORGE_LLM_ENABLED=true`) bills
  token usage to the app developer’s Forge bill with no free allowance.
