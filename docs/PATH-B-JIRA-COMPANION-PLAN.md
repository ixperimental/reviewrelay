# Path B — Companion Jira Forge App: Implementation Plan

**Status:** spike executed 2026-12-15 — **killed at topology gate (§12)**; companion remains a developer-managed demo pairing only, not submittable. **Owner task:** T-003 (Codegeist 2026).

> **Status note (2026-12-18):** the §3 prerequisites (webtrigger `context`
> action, tiered tokens, shared `buildPrContext`) are shipped in the
> Bitbucket app; the suite is now **157 tests** (§7's "75" was the count
> at plan time). The sibling `reviewrelay-jira/` prototype referenced in
> §4/§12 lives on the developer's machine only — it is **not in this
> repo** and not part of the submission.
**Decision needed from owner before Day 0:** proceed with spike (G1/G2 kill gates below).

## 1. Goal and why a second app

**Goal:** make the declared Rovo surfaces (`rovo:agent` + `rovo:mcp` tools)
actually invocable by users, by installing a small companion Forge app on a
Jira site. The companion contains *no review logic* — it proxies the same
three actions to the existing Bitbucket app’s token-guarded webtrigger.

**Why this is forced (evidence, not preference):**

- A single Forge app cannot hold Bitbucket workspace scopes and Jira site
  scopes together — deploy validation rejects the mix (`Workspace scopes
  can not be used with site scopes`, ECO-329). Re-proven 2026-12-15 with
  `read:chat:rovo` (a site-classified scope) in our manifest.
- Multi-app compatibility (required+optional) supports **Jira + Confluence
  only** — Bitbucket is not eligible.
- Verified live 2026-12-15: our `rovo:agent` does not appear in the Jira
  Rovo picker / Browse agents on one-atlas-ogci, because the app is only
  installed on Bitbucket workspaces.
- The documented workaround (ECO-329, Codegeist community thread 103715) is
  **separate manifests with unique app IDs**, one per product family.
  Other Codegeist 2026 entrants are doing exactly this (dual-app monorepos
  connected via webtrigger).

**Non-goals:** no Jira API usage in the companion (no `requestJira` — it is
a pure proxy); no second copy of review logic; no changes to gate semantics;
Global Apps convergence is post-hackathon (EAP terms also prohibit
distributing EAP apps, so it cannot be the submission vehicle).

## 2. Architecture

```text
Jira Rovo chat / Studio agent / external MCP client
        │  invokes actions (get-pr-context, request-cross-review, get-review-verdict)
        ▼
Companion Jira Forge app (NEW appId, site install)
  rovo:agent "ReviewRelay Reviewer" + rovo:skill + rovo:mcp (same tools)
  functions: src/proxy.js — stateless, no KVS, no Atlassian API calls
        │  HTTPS POST + X-ReviewRelay-Token (COMPANION tier)
        ▼
Existing Bitbucket app webtrigger (reviewrelay-run-review)
  action=context    → PR context + builder identity + suggested reviewer
  action=run-review → full three-pass review (pass 1 gates, pass 2 Forge)
  action=verdict    → stored verdict incl. forgeReview
        │
        ▼
Bitbucket REST asApp() (unchanged) + Forge KVS verdicts (unchanged)
```

Key properties:

- **System of record stays the Bitbucket app.** Verdicts, attempt caps,
  policy modes, and the merge gate are untouched.
- **Companion holds no Bitbucket credentials.** It presents a *scoped*
  companion token (see §3.2) to the webtrigger.
- **Agent-visible behavior is identical** to today’s MCP handlers because
  the companion returns the same shapes (§3.3 contract).

## 3. Prerequisite changes in the existing Bitbucket app (ship first, independently useful)

### 3.1 Webtrigger `action=context` endpoint

Today’s webtrigger `get-pr` returns title/state/branches only — insufficient
for the companion’s `get-pr-context` (needs builder identity + suggested
reviewer). Add `action=context` (alias `get-pr-context`) returning the exact
shape of `src/mcp.js::getPrContextHandler`:

```jsonc
{ "pullRequestId": 8, "title": "...", "headSha": "...",
  "sourceBranch": "demo/clean-buggy", "destinationBranch": "main",
  "builder": "codestral-latest (Mistral Vibe)",
  "trailerPresent": true, "builderFamilyKnown": true,
  "hasUnknownBuilder": false, "unknownBuilder": null,
  "builderFamily": "mistral", "builderFamilies": ["mistral"],
  "suggestedReviewer": { "model": "...", "family": "...", "provider": "..." } }
```

Implementation: extract the shared context-building logic from
`getPrContextHandler` into a helper in `core.js` (e.g. `buildPrContext`)
used by both MCP and webtrigger — no duplicated trailer/family logic.

### 3.2 Tiered webtrigger tokens

Current single `REVIEWRELAY_TRIGGER_TOKEN` grants everything currently
exposed over the webtrigger, including `action=policy&mode=off` and
`set-pr-description`. A second leaked copy (in a second app’s variables)
must not widen that blast radius.

- New variable `REVIEWRELAY_COMPANION_TOKEN`, accepted **only** for
  `context`, `run-review`, `verdict` actions. `force` is allowed (the
  per-head attempt cap in `runCrossReview` still bounds abuse).
- Existing `REVIEWRELAY_TRIGGER_TOKEN` (admin tier) unchanged for
  Pipelines/demo use.
- Auth: constant-time comparison (`crypto.timingSafeEqual` with length
  guard) against both values; resolve tier first, then action allowlist
  per tier → `403` for companion-tier calls to `policy`/`get-policy`/
  `set-pr-description`/`get-pr` legacy action (keep `get-pr` admin-only;
  `context` supersedes it for the companion).
- Disabled semantics preserved: both vars unset → `503` (endpoint off);
  one set → only that tier works.
- Rotation: set new value in Bitbucket app dev+prod variables and companion
  app dev+prod variables in the same operation; old value stops working
  immediately (stateless comparison, no grace window needed).

### 3.3 Response contract (companion depends on this — treat as API)

| Companion action | Webtrigger action | Response fields the companion forwards verbatim |
|---|---|---|
| `get-pr-context` | `context` | §3.1 shape; errors as `{error, code}` |
| `request-cross-review` | `run-review` | Existing summary incl. `forgeVerdict/forgeSkipped/forgeError`, `attempts`, `attemptLimitReached`, `cached` |
| `get-review-verdict` | `verdict` | Stored record slice incl. `forgeReview` verdict fields |

Errors from the Bitbucket app (`{error, code, status}`) are forwarded
as-is so agent-facing error semantics stay identical to today’s MCP tools.

## 4. Companion app specification (sibling `reviewrelay-jira/` prototype)

Sibling folder at repo root (dual-app monorepo precedent). Own
`manifest.yml`, `package.json`, `node_modules` — never nested inside the
Bitbucket app directory (Forge packages the manifest’s directory).

**Registration (owner/CLI):** `forge register` a *new* app (e.g. name
“ReviewRelay Jira”) → new `app.id` in its manifest. Runtime `nodejs26.x`
(matches main app).

**Manifest modules:**

- `function`: `ctx-fn`, `review-fn`, `verdict-fn` → handlers in `src/index.js`
- `action`: the same three actions — **copy the manifest blocks verbatim**
  from `reviewrelay/manifest.yml` (keys, names, descriptions, inputs,
  outputs, outputContext). Drift control: §7 contract test.
- `rovo:agent`: copy of the existing agent (prompt, starters, actions) +
  `skills: [reviewrelay-cross-review]`
- `rovo:skill`: duplicate of `skills/reviewrelay-cross-review/` (must live
  inside the companion dir; sync checklist in §8)
- `rovo:mcp`: same three tools (enables Studio/external clients once the
  companion is site-installed and exposure is enabled — see §6 step 6)
- **No** Bitbucket modules, **no** `llm` module (pass 2 runs inside the
  Bitbucket app), **no** `read:repository:bitbucket` etc.

**Permissions:**

- scopes: `read:chat:rovo` (customer-built-agent registration; valid here
  because this is a site-scoped app) — evaluate `storage:app` as *absent*
  initially (stateless proxy needs no KVS; add only if a handler grows state)
- `external.fetch.backend`: the Bitbucket app’s webtrigger host for each
  environment is discovered at deploy time (`forge webtrigger` output /
  Developer Console) and set as an exact `address:` entry. Dev and prod
  webtriggers have different hosts → manifest must list both, or use the
  wildcard only if Forge permits it for this host pattern (verify at G1).
- `app.rovo` metadata: distinct tag ≤8 chars (e.g. `revrelay`), description
  ≤100 chars, keywords — required from 2027-01-05 for `rovo:mcp`/`rovo:skill`
  apps (main app already complies; copy the pattern).

**Handlers (`src/proxy.js`):**

- Read `process.env.COMPANION_WEBTRIGGER_URL` + `COMPANION_TRIGGER_TOKEN`
  (Forge app variables, per environment; missing → `{error, code:
  'missing_companion_config'}`).
- `fetch(url, { method:'POST', headers:{'X-ReviewRelay-Token': token,
  'Content-Type':'application/json'}, body: JSON.stringify({action, ...ids,
  force}), signal: AbortSignal.timeout(50_000) })` — 50s cap sits inside
  the 55s action limit and above the webtrigger’s own 52s budget.
- Map non-2xx JSON `{error, code}` through unchanged; transport failures →
  `{error, code:'companion_unreachable'}`.
- Never log the token; never accept token/user input from the payload.

## 5. Install and enable sequence

**Development (spike environment, one-atlas-ogci):**

1. Bitbucket app first: ship §3, deploy dev, set `REVIEWRELAY_COMPANION_TOKEN`
   in dev variables; capture dev webtrigger URL.
2. Companion: `forge register` → manifest → `forge variables set` (dev:
   URL + token) → `forge deploy -e development`.
3. `forge install -e development -p Jira -s one-atlas-ogci.atlassian.net`.
4. **G2 check:** Rovo chat → agent selector → Browse agents → search
   “ReviewRelay” → agent appears → **Enable** it.
5. Chat smoke: *“Review PR 8 in workspace one-atlas-ogci, repo
   reviewrelay-test”* → agent calls `get-pr-context` (proxy), then
   `request-cross-review` → verdict matches the Bitbucket comment
   (pass 1 + Forge pass 2 sections).
6. (Optional, same deploy) Admin → Apps → Sites → Connected apps → enable
   the companion’s tools for external MCP clients; connect a scratch MCP
   client and call `get-review-verdict`.

**Production (only after G1–G3 pass):**

7. Set prod variables in both apps; deploy companion prod; install on the
   judge-sandbox Jira site; confirm `install list` shows latest version
   “Up-to-date” (major-upgrade consent via CLI `--confirm-scopes` if needed).
8. Distribution sharing for the companion (Developer Console → Distribution
   → Sharing, anyone-with-link; **no `licensing` entry in its manifest** —
   that kills link generation).
9. Fresh-account install test from both links (second Atlassian account),
   mirroring the Dec 14 Bitbucket judge test.

## 6. Submission packaging (if gates pass)

- **Two links, primary first.** Bitbucket app link remains the primary
  (verified) path; companion link presented as the Rovo add-on with its own
  setup steps. Each app must work alone.
- **Organiser risk (open):** threads 103715/104686 have *no organiser reply*
  on two-link acceptability as of 2026-12-15. Community consensus format
  (both links, separate steps, one entry) is the defensible default, but it
  is unconfirmed — see gate G0.
- Devpost/runbook additions: companion install → enable agent in Browse
  agents → chat prompt example (PR URL or workspace/repo/PR IDs — handlers
  accept slugs). Prerequisites stated plainly: Rovo activated on the judge
  org, installer is admin on both the Jira site and Bitbucket workspace.
- Video: optional 30–45s pickup (agent chat → verdict) spliced before the
  end card; not required for the entry to stand.

## 7. Testing plan

- **Bitbucket app (existing suite — 75 tests at plan time, 157 as of 2026-12-18 — must stay green):** new
  webtrigger tests — `context` shape parity with MCP handler output for a
  stubbed PR; token-tier matrix (companion token: context/run/verdict OK,
  policy/description/legacy-get-pr → 403; admin token: all OK; wrong
  token → 401; both unset → 503); timing-safe comparison present by
  construction (no `!==` on tokens).
- **Companion unit tests** (`node --test`, fetch stubbed): request shaping
  (URL, header name, action/body per tool), error mapping incl. transport
  failure, timeout abort at 50s, missing-config error. No `@forge/api`
  storage/API calls exist to stub — handlers are pure fetch proxies.
- **Contract test:** one shared fixture file (`test/fixtures/pr-context.json`
  in each app, or a root-level fixture both read) asserted against both
  the webtrigger `context` response and the companion’s forwarded shape.
- **E2E dev checklist:** §5 steps 4–5 verbatim, plus force-cap behavior
  through the agent (4th force returns cached + `attemptLimitReached`).

## 8. Sync and drift control

Manifest action blocks, agent prompt, and SKILL.md exist in two apps.
Until convergence (Global Apps), treat the **Bitbucket app as source of
truth** and copy changes companion-ward in the same commit; the contract
test (§7) fails loudly on shape drift. Skill directory is duplicated
wholesale (Forge packages only within the manifest’s directory).

## 9. Security considerations

- **Least privilege:** companion token cannot set policy or edit PR
  descriptions (§3.2); companion manifest requests no Jira data scopes.
- **Token blast radius:** compromise of the companion token yields
  review-triggering + PR-context reads under the Bitbucket app — bounded by
  per-head attempt caps (3) and tier restrictions. Rotate per §3.2.
- **LLM-extracted inputs are never authorization** (per action-module
  docs): the agent may hallucinate PR IDs; the Bitbucket app resolves and
  validates them, and the token — not the payload — is the credential.
- **Data:** companion is stateless; no new PII/data-residency surface.
  Rovo agent usage consumes the *customer site’s* Rovo credits (per
  Atlassian staff, Nov 2026) — state this in judge instructions.
- **AUP screening:** Rovo agents are safety-screened by Atlassian; the
  existing prompt is declarative and policy-focused (no impersonation
  claims) — keep it that way.

## 10. Gates, timeline, effort

| Gate | Test | Kill criteria |
|---|---|---|
| **G0 — Format** | Organiser word on two links (threads 103715/104686) | If answered *no* before submission: ship Bitbucket-only (current plan stands alone) |
| **G1 — Egress proof** (Day 0 spike) | Jira-context function fetches Bitbucket webtrigger (dev) with backend allowlist | Egress blocked for webtrigger host → stop |
| **G2 — Visibility** | Agent appears in Browse agents after dev install | Absent → stop (would imply Global-only surfacing) |
| **G3 — E2E** | Chat-driven review on demo PR matches Bitbucket comment | Timeout/shape failures → fix or stop |
| **G4 — Judge install** | Fresh-account install of both links | Any step needing owner-only knowledge → fix instructions or drop companion link |

**Effort:** §3 ≈ ½ day · companion scaffold + handlers ≈ ½ day ·
install/enable/smoke ≈ ½ day · prod + docs + optional video pickup ≈ ½ day.
**Window:** start by Dec 17 for a Dec 20 internal submission; after Dec 18 the
risk/benefit flips — ship the current single-app submission instead.

## 11. Risks and open questions

- Egress allowlist may not accept the webtrigger’s per-app host pattern (G1).
- Double-hop timeouts: agent→companion (55s) wraps webtrigger (52s) wraps
  reviewer budget — multi-chunk reviews via agent may surface pass-2
  timeouts (disclosed, primary unaffected by design).
- Two-link format unconfirmed by organisers (G0) — the only submission-format risk.
- Judge sites without Rovo activated: companion link simply won’t surface
  the agent; instructions must degrade gracefully (primary path unaffected).
- Preview churn: `rovo:skill`/`rovo:mcp` are Preview (shorter deprecation
  windows); `app.rovo` metadata required from 2027-01-05 (already in both
  manifests by construction).
- Post-hackathon convergence: Global Apps ≥ GA, or Connected-apps exposure
  for Bitbucket installs — either lets the companion be retired and the
  Bitbucket app’s existing surfaces light up with no code change (Path A
  already removed the latent breakages). Monitor threads 103715/104686 and
  ECO-629/ECO-223.

## 12. Spike outcome 2026-12-15 — KILLED at topology gate (G4 precheck)

Dev spike results: **G1 egress ✅** (Jira-context companion function fetched
the Bitbucket webtrigger), **G2 visibility ✅** (“ReviewRelay Reviewer (Jira)”
in picker, skill loaded, Enable flow works), **G3 e2e ✅** (chat-driven
forced re-review completed via proxy; agent reported primary + Forge
verdicts APPROVE, gate passed). The direct-payload invocation bug this
smoke exposed was fixed in both apps and regression-tested.

**Fatal topology flaw found before prod deploy:** Forge webtrigger URLs are
**per-installation** (host = installation routing ID, e.g. prod
`72843a6d-….webtrigger.atlassian.app` created for the judge-sandbox
installation). Companion variables are per-environment, so a fixed
`COMPANION_WEBTRIGGER_URL` can only ever reach the developer’s own paired
installation. Proof: prod webtrigger (sandbox context) called with
one-atlas workspace/repo/PR 8 returned `404 repo_not_found` — `asApp()`
in that context has no access to another workspace’s repos. A judge
installing both apps in *their* org would hit the same 404 from the agent,
because the URL in our variables points at our installation, and judges
cannot mint a webtrigger URL for our app (developer-only CLI/console action).

Consequences:

- The companion **cannot be submitted as a judge-facing install link** in
  this architecture. It remains a developer-managed demo pairing
  (dev pair on one-atlas proven live; a prod pair on the sandbox org would
  work the same way) — useful for owner demos, invalid as submission.
- No prod companion deploy/install/sharing was performed.
- Fix requires a per-installation routing primitive that does not exist
  today: Global Apps (single app, unit install) or Connected-apps exposure
  for Bitbucket installs. Revisit when either lands; the companion code
  (handlers, manifest blocks, skill) is kept in the sibling `reviewrelay-jira/` prototype as the
  proven starting point, and the Bitbucket-side prerequisites (webtrigger
  `context` action, tiered tokens, direct-payload fix) remain shipped and
  useful regardless.
- **Decision: ship the single-app Bitbucket submission as packaged**
  (kill gate met early, 2026-12-15, ahead of the Dec 18 deadline).
