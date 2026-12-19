# JUDGE-RUNBOOK — ReviewRelay (Codegeist 2026 submission pack)

> Purpose: everything a judge needs, in judge order, plus the Devpost text
> draft (paste-ready text above).
>
> **Bonus eligibility: Best app with Atlassian MCP.** The verified MCP
> path, its companion-install limitation, and verbatim responses are
> documented where they are relevant: "How it meets the Forge technology
> requirement" and judge-script step 9 below.

---

## Devpost text (paste-ready, edit only bracketed bits)

**Title:** ReviewRelay — cross-family AI review for Bitbucket Cloud

**Category:** Apps for Software Teams

**Bonus eligibility:** Best app with Atlassian MCP

### The problem

AI coding agents now write most of the diff, but the same model family
usually reviews it — so builder blind spots pass review. Worse, the hosted
reviewers are opaque: at the time this runbook was last verified, Atlassian’s Rovo documentation described the service in terms of frontier models and LLM providers, without identifying a specific model for each review. Check Atlassian’s current documentation for updates. Even a careful team cannot prove the reviewer was independent of the builder. Independent review is a *policy* claim, and
today nobody can audit it.

### The solution

ReviewRelay enforces independent review for **declared AI-built PRs**: the
reviewing model family must differ from the builder's.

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
  actions below.
- `rovo:mcp` + three Forge `action`s (`get-pr-context`,
  `request-cross-review`, `get-review-verdict`) — the same actions exposed
  as MCP tools for Rovo Studio / external MCP clients (the submission's
  eligible bonus surface). **Verified live** 2026-12-17/18 from
  VS Code Copilot agent mode: real PR context, then a full cross-family
  review (mistral → zhipu-glm, APPROVE, PR comment posted) through MCP
  tool calls.
- Forge KVS (`storage:app`) for verdicts, attempt history, and per-repo
  policy; resolver/webtrigger timeout budgets threaded through provider
  calls; server-side-egress-only provider calls (OpenRouter / Mistral,
  keys in Forge app variables, never in code).

### Judge test script (10 minutes)

Prereqs: a Bitbucket Cloud workspace where you are an admin (the installer
must be a workspace admin, and running a review requires write or admin
permission on the repo), where you can enable custom merge checks. Premium
is required only to mark the merge check *Required* (repo-level check
creation itself is free); the review flow works without it. No API keys or
other configuration are needed.

Installation link: https://is.gd/V8r1RH (short mirror of the signed
installation link in the Devpost submission text — both open the same
Atlassian install screen).

1. Install ReviewRelay from the installation link above: sign in to
   Atlassian, choose your workspace on the install screen, and confirm the
   app permissions (**Get app**).
2. (Optional, for the blocking demo) Confirm custom merge checks are
   available in your workspace: **Workspace settings** -> search
   "merge checks" -> **Custom merge checks** should list ReviewRelay.
   Then on the test repo: **Repository settings** -> search
   "merge checks" -> **Custom merge checks** -> **Add check** -> select
   **Cross-family review** for the target branch and set it **Required**
   if your plan allows (Premium) — otherwise skip to step 4.
3. Create a branch with one small change and a deliberate bug, commit with
   trailer `Built-by: codestral-latest (Mistral Vibe)`, open a PR. A
   reliable choice is this off-by-one in a new `calc.js`:

   ```js
   export function add(a, b) {
     return a + b + 1;
   }
   ```

   (Optional exemption check: open another PR with no `Built-by:` trailer —
   it is treated as human-authored and ReviewRelay does not review or gate
   it, in any policy mode.)
4. PR page -> `...` menu -> **Request cross-family review** (allow a few
   seconds for the preview to load). Expect:
   one-line preview (builder -> Reviewer (first choice) · BLOCK (merge
   blocked)), then expect the review to finish within about 25 seconds. The
   planted bug is intended to produce a REQUEST_CHANGES verdict; the exact
   verdict and findings depend on the reviewer model. Inline comments are
   best effort, so check the main PR comment for the full result. The comment
   records the model that actually served + request ID. The served model may
   differ from the first choice if that candidate is unavailable; it is
   always a different family than Mistral for this trailer. The separate blue **Run Forge LLM review** button below
   the main Run executes the separate Forge pass (real calls only when
   enabled via the `REVIEWRELAY_FORGE_LLM_ENABLED` app variable in the
   deployed app; otherwise a disclosed placeholder verdict):
   it is pinned to the Claude family, so on a non-Claude-built PR a real
   APPROVE from it is genuinely cross-family and satisfies the merge gate;
   on a Claude-built PR it is skipped and disclosed (same-family catalog),
   storing nothing and posting no comment. It posts its own standalone
   comment and never modifies the primary verdict record. **How to compare with Rovo** (lower on the panel) shows manual
   steps for running Rovo Code Reviewer yourself and comparing — ReviewRelay
   cannot invoke Rovo.

   **Recording note:** the submitted demo video captured the live Forge pass
   while `REVIEWRELAY_FORGE_LLM_ENABLED=true`. The production judge install
   keeps this setting unset (disabled by default), so that button returns a
   disclosed placeholder unless the owner explicitly enables the pass.
5. Fix the bug, push (same trailer). If you completed step 2, expect:
   merge blocked — the stored verdict is bound to the old head SHA. (If you
   skipped step 2, the check panel instead shows Cross-family review not
   passed.) Optional policy check (admin): in the modal, click
   **Warn only** — merges are no longer blocked by ReviewRelay — then click
   **Block merges** to restore the gate.
6. Re-request the review (main Run button) at the new head. Expect
   APPROVE; the merge check passes (rerun it if the panel is stale).
7. Refusal check (30s): commit with `Built-by: banana-7` (no family
   declaration) on a scratch PR and request a review. Expect a refusal
   telling you to declare `(family: <name>)`.
8. Rovo agent check (expected limitation): search the Rovo agent
   picker for "ReviewRelay". In our verification on Dec 15, 2026, the agent did not appear in the Rovo picker for the tested Bitbucket-only installation (picker search and Browse agents both returned no match). Availability may vary by Atlassian setup; the judge flow does not depend on the Rovo agent or companion MCP install.
9. Optional MCP check (eligible bonus surface: Best app with Atlassian
    MCP; developer-managed companion only): if you have access
    to the paired Jira companion install, connect an MCP client to its
   endpoint `https://mcp.atlassian.com/forge/5d0df47a-c58f-418c-9961-40ca734f0f29`
    (enabled by the site admin 2026-12-17), then call `get-pr-context` /
    `request-cross-review`. This endpoint is bound to that install and is not
    part of the submission; judges should skip this step if they only have
    their fresh install. **Verified live 2026-12-17/18** from VS Code Copilot
    (agent mode): real PR context plus a full APPROVE review (mistral builder
    → zhipu-glm reviewer, PR comment posted).

    In short: the manifest declares `rovo:mcp` plus the three actions above,
    which is the submission's MCP story and its eligible bonus surface. The
    companion endpoint is bound to the developer-managed Jira companion
    install, is not part of the submission, and is not usable from a judge's
    fresh install because MCP exposure requires site-admin enablement per
    workspace (Atlassian's design) — disclosed as an ecosystem limitation;
    the judge-facing demo paths remain the Bitbucket PR action and merge
    check. Verbatim tool responses:
    [`examples/MCP-VERIFICATION.md`](../examples/MCP-VERIFICATION.md).

### If something looks off

- **No "Request cross-family review" menu item:** confirm ReviewRelay is
  installed in *this* workspace (not just another one), then refresh the
  PR page.
- **Preview stuck on "Loading…":** reopen the modal; the Run buttons work
  even if the preview fails to load.
- **Permission error on Run:** you need write or admin permission on the
  repository (a read-only member cannot run reviews) — ask a maintainer.
- **Attempt limit reached:** 3 attempts per head SHA (failed runs count
  too) — push a fix commit; the new head gets a fresh budget.
- **Unknown-builder refusal:** the trailer's family isn't recognised —
  declare it explicitly, e.g. `Built-by: my-model (family: my-model)`.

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
