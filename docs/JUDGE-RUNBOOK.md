# JUDGE-RUNBOOK — ReviewRelay (Codegeist 2026 submission pack)

> Purpose: everything a judge needs, in judge order, plus the Devpost text
> draft. Internal owner checklist is at the bottom — do not paste that part
> into Devpost.
>
> **Bonus targeting (primary: Best app with Atlassian MCP).** The manifest
> declares `rovo:mcp` + three Forge actions (`get-pr-context`,
> `request-cross-review`, `get-review-verdict`) — the submission's MCP
> story. **Verified live 2026-12-17/18** from VS Code Copilot (agent mode)
> against the developer-managed Jira companion install: real PR context via
> `get-pr-context`, and a full cross-family review via
> `request-cross-review` (mistral builder → zhipu-glm reviewer, APPROVE,
> PR comment posted). That companion is not part of the submission and its
> fixed endpoint is not usable from a judge's fresh install (MCP exposure
> requires site-admin enablement per workspace — Atlassian's design);
> this is disclosed as an ecosystem limitation, and the judge-facing demo
> paths remain the Bitbucket PR action and merge check.
> Verbatim tool responses: [`examples/MCP-VERIFICATION.md`](../examples/MCP-VERIFICATION.md).
> The manifest also declares `rovo:agent` (Best Agents eligibility), but the
> agent does not appear in the Jira Rovo picker on a Bitbucket-only install
> (verified live) — it is claimed for eligibility only, with MCP as the
> bonus the submission can actually evidence. One submission can win at
> most one bonus prize.**

---

## Devpost text (paste-ready, edit only bracketed bits)

**Title:** ReviewRelay — the builder never reviews its own work

**Category:** Apps for Software Teams

**Bonus prizes claimed:** Best app with Atlassian MCP (primary) · Best Agents

### The problem

AI coding agents now write most of the diff, but the same model family
usually reviews it — so builder blind spots pass review. Worse, the hosted
reviewers are opaque: Atlassian describes Rovo Dev as powered by "frontier
AI models" via "LLM providers" — no model name, no version, no per-request
disclosure, no picker. Even a careful team cannot prove the reviewer was
independent of the builder. Independent review is a *policy* claim, and
today nobody can audit it.

### The solution

ReviewRelay enforces one rule for **declared AI-built PRs**: the builder
never reviews its own work.

- The builder's model family is **declared** in commit trailers
  (`Built-by: codestral-latest (Mistral Vibe)`; unknown families must
  declare `(family: <name>)` or fail closed).
- The reviewer is **chosen by the app** from a different model family;
  same-family review is refused in code before any API call, and the served
  model's family is re-derived from the provider response (a mismatch
  discards that candidate).
- Findings are posted as a PR comment (plus best-effort line-anchored
  inline comments); the verdict — builder/reviewer families, actual served
  model + provider request ID, head SHA, policy mode, attempt count — is
  stored in Forge KVS. Attempts per head SHA are capped (3) and recorded,
  so a verdict can't be shopped for.
- The **Cross-family review merge check** blocks merging until a fresh
  (<24h), head-SHA-matching, cross-family APPROVE exists (a real
  Forge-pass APPROVE also qualifies for non-Claude builders, under the
  same contract). Any new push makes the old verdict stale. Large diffs
  are reviewed in full per-file chunks; a review that cannot cover the
  whole diff stores no verdict.
- Per-repo policy (`block` / `warn` / `off`) is set from the PR modal;
  human PRs (no trailer) are exempt by explicit policy.
- Adoption is one line: agents stamp commits via the shipped
  `skills/reviewrelay-cross-review/SKILL.md` / AGENTS.md snippet.

Honest limits: the trailer is self-declared (a policy/audit mechanism, not
cryptography), family detection is a name-pattern heuristic plus explicit
declaration, and the reviewer is an LLM — ReviewRelay makes independence
*auditable and enforced for declared agent PRs*, it does not make the
review infallible.

### How it meets the Forge technology requirement

Forge app (Node.js runtime) installed on Bitbucket Cloud with:

- `bitbucket:repoPullRequestAction` (UI Kit latest, `render: native` +
  `@forge/react` resource + resolver) — "Request cross-family review" modal
  with policy preview and in-modal policy toggle.
- `bitbucket:mergeCheck` (`on-code-pushed`) — the merge gate described above.
- `rovo:agent` — **ReviewRelay Reviewer** Rovo agent bound to the three
  actions below (Best Agents bonus).
- `rovo:mcp` + three Forge `action`s (`get-pr-context`,
  `request-cross-review`, `get-review-verdict`) — the same actions exposed
  as MCP tools for Rovo Studio / external MCP clients (MCP bonus, the
  submission's primary bonus claim). **Verified live** 2026-12-17/18 from
  VS Code Copilot agent mode: real PR context, then a full cross-family
  review (mistral → zhipu-glm, APPROVE, PR comment posted) through MCP
  tool calls.
- Forge KVS (`storage:app`) for verdicts, attempt history, and per-repo
  policy; resolver/webtrigger timeout budgets threaded through provider
  calls; server-side-egress-only provider calls (OpenRouter / Mistral,
  keys in Forge app variables, never in code).

### Judge test script (10 minutes)

Prereqs: a Bitbucket Cloud workspace where you can install apps and enable
custom merge checks. Premium is required only to mark the merge check
*Required* (repo-level check creation itself is free); the review flow
works without it.

1. Install ReviewRelay from the install link on this page.
2. (Optional, for the blocking demo) Workspace settings -> enable
   **Custom merge checks**; on the test repo add **Cross-family review**
   as a required check (Premium) — otherwise skip to step 4.
3. Create a branch with one small change and a deliberate bug, commit with
   trailer `Built-by: codestral-latest (Mistral Vibe)`, open a PR.
4. PR page -> `...` menu -> **Request cross-family review**. Expect:
   one-line preview (builder -> suggested cross-family reviewer · BLOCK),
   then a REQUEST_CHANGES comment with the actual reviewer model + request
   ID recorded. The separate blue **Run Forge LLM review** button below
   the main Run executes the separate Forge pass (real calls only when
   enabled via the `REVIEWRELAY_FORGE_LLM_ENABLED` app variable in the
   deployed app; otherwise a disclosed placeholder verdict):
   it is pinned to the Claude family, so on a non-Claude-built PR a real
   APPROVE from it is genuinely cross-family and satisfies the merge gate;
   on a Claude-built PR it is skipped and disclosed (same-family catalog),
   storing nothing and posting no comment. It posts its own standalone
   comment and never modifies the primary verdict record. **How to compare with Rovo** (lower on the panel) shows manual
   steps for running Rovo Code Reviewer yourself and comparing — ReviewRelay
   cannot invoke Rovo, and no comment is posted by that button.

   **Recording note:** the submitted demo video captured the live Forge pass
   while `REVIEWRELAY_FORGE_LLM_ENABLED=true`. The production judge install
   keeps this setting unset (disabled by default), so that button returns a
   disclosed placeholder unless the owner explicitly enables the pass.
5. Fix the bug, push (same trailer). Expect: merge blocked — the stored
   verdict is bound to the old head SHA.
6. Re-request the review (main Run button) at the new head. Expect
   APPROVE; the merge check passes (rerun it if the panel is stale).
7. Refusal check (30s): commit with `Built-by: banana-7` (no family
   declaration) on a scratch PR and request a review. Expect a refusal
   telling you to declare `(family: <name>)`.
8. Rovo check (Best Agents — expected limitation): search the Rovo agent
   picker for "ReviewRelay". **On this Bitbucket-only install expect no
   match** (verified live 2026-12-15 on one-atlas-ogci: picker search and
   Browse agents both return nothing) — the `rovo:agent` module is declared
    and lint-clean, but a workspace-scoped Bitbucket install cannot surface
    in Jira Rovo Chat. The Jira companion below does not make this agent
    available on a judge's fresh install.
9. Optional MCP check (developer-managed companion only): if you have access
    to the paired Jira companion install, connect an MCP client to its
   endpoint `https://mcp.atlassian.com/forge/5d0df47a-c58f-418c-9961-40ca734f0f29`
    (enabled by the site admin 2026-12-17), then call `get-pr-context` /
    `request-cross-review`. This endpoint is bound to that install and is not
    part of the submission; judges should skip this step if they only have
    their fresh install. **Verified live 2026-12-17** from VS Code Copilot
    (agent mode): real PR context plus a full APPROVE review (mistral builder
    → zhipu-glm reviewer, PR comment posted).

### Known limitations

- Bitbucket-only install (workspace scopes can't mix with Jira site
  scopes in one app), so the Bitbucket app itself has no Jira/Rovo/MCP
  presence. A separate Path-B Jira companion prototype (`5d0df47a-…`,
  installed on the developer site) exposes tools to Rovo Studio agents and
  external MCP clients and proxies to the Bitbucket app's webtrigger. It was
  verified live 2026-12-17 from VS Code Copilot, but it is not part of this
  submission and its fixed endpoint is not available on a judge's fresh
  install. The Bitbucket app's Rovo agent remains untestable from Jira Rovo
  Chat; the PR action + merge gate are verified end-to-end on the judge
  install.
- The demo PR's trailer and planted bug are simulated (disclosed) — the
  mechanics under test (family enforcement, SHA-bound gate) are the real
  product paths.
- Reviewer calls use owner-configured provider keys held in Forge app
  variables; judges need no keys or extra configuration.
- The Forge LLM pass is **family-pinned and opt-in**: real calls happen
  only when the deployed app sets `REVIEWRELAY_FORGE_LLM_ENABLED=true`
  (usage billed to the app developer; when unset the pass returns a
  disclosed placeholder that can never gate). It always reviews with the
  Claude family. On a non-Claude-built PR its real APPROVE satisfies the
  merge gate (it is a genuinely cross-family review under the same
  contract as the primary: fresh, head-SHA-matching, full-diff
  coverage); on a Claude-built PR it is skipped and disclosed (never
  stored). Judges need no configuration for either mode.
- Optional and **separate from ReviewRelay**: judges/users may also connect
  their own MCP client to Atlassian’s Rovo MCP server
  (`https://mcp.atlassian.com/v2/mcp`) to explore linked PR/Jira context.
  That catalog is Atlassian’s, not this app’s tools, and is not required
  for any step above.

---

## Owner pre-submission / pre-judging checklist (internal)

- [x] Deploy final code + live smokes (2026-12-15): dev v10.10.0 /
      prod v4.9.0 — modal render, policy toggle, primary + separate Forge
      placeholder runs, fresh review cycles (REQUEST_CHANGES → fix →
      stale-blocked → APPROVE → check passed; refusal on PR #7). Judge-
      sandbox prod install upgraded through the v4 line (CLI-verified
      Up-to-date). Remaining: fresh-account install test (next item).
- [x] Deploy code-review hardening (2026-12-17): dev v10.13.0 / prod
      v4.10.0 — CR #2–#10 fixes (network/body fallthrough, strict policy
      modes + canonical UUID writes + modal `prId` regression, commit
      pagination fail-closed, per-head attempt caps + review lease, validated
      inline anchors, unknown webtrigger action 400, header precedence).
      Live dev webtrigger smoke: invalid policy 400, warn↔block toggle under
      canonical repo UUID, X-token precedence 200, live fresh run-review
      APPROVE (Nemotron fallback, placeholder Forge pass) + cached rerun;
      prod deploy ✔ and installs Up-to-date. CR #1 (run authorization) was
      addressed in the 2026-12-18 batch: modal Run buttons require
      repo write/admin (verified as the invoking user) and the MCP
      `request-cross-review` action applies the same check — deployment
      of that batch is tracked in TODO.md (P0).
- [x] Deploy submission build (2026-12-18): production v4.24.0, installed
      on `reviewrelay-judge-sandbox` (Forge CLI reports Up-to-date). The
      Forge LLM pass remains disabled by default; the live Forge pass in the
      submission video was recorded while the setting was enabled. The
      end-to-end UI smoke remains pending because browser access was
      unavailable during this deployment.
- [ ] Fresh-workspace judge test with the script above, from a clean
      Atlassian account; record date / account / prod version / result.
      (Prior prod-v2.1.0 pass on reviewrelay-judge-sandbox predates this build.)
- [x] Final functionality take recorded + assembled. **Submission video:
      `examples/rr-demo-voiced-v3-tight.mp4`** (3:04, AI narration; segments:
      Rovo compare panel → live Forge pass (catches the bug) → unknown-builder
      refusal → cross-family REQUEST_CHANGES + audit comment → merge blocked
      → re-run at the fixed head → APPROVE → check flips green). Silent
      master: `examples/rr-silent-master-v3.mp4`. Script:
      `examples/DEMO-SCRIPT.md`. Rovo-agent beat **dropped** — verified
      2026-12-15 the agent does not surface in the Rovo picker on this
      Bitbucket-only install. Remaining: public YouTube upload only
      (voiceover done; no copyrighted music).
- [ ] Before the Jan 5 judging window: verify prod provider keys in Forge
      app variables (rotate/add paid keys if any `:free` alias died),
      run one live end-to-end review, then leave the app untouched.
- [ ] Restore the strict OpenRouter ZDR privacy setting **after judging
      ends (Feb 3)** — restoring it in December can re-block `:free`
      endpoints during the judging window.
- [ ] Devpost form: category Software Teams; claim Best Agents and Best app
       with Atlassian MCP; paste the text above;
      confirm install link + public video link resolve logged-out.
      **Devpost deadline: Dec 22, 2026, 12:00 PM PST** (owner target Dec 20
      for margin); judging Jan 5 – Feb 3; public YouTube demo must be
      under 5 minutes (tight cut is 3:04 ✓); a project may win at most one
      bonus prize (both are claimed for eligibility).
