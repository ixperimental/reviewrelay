# JUDGE-RUNBOOK — ReviewRelay (Codegeist 2026 submission pack)

> Purpose: everything a judge needs, in judge order, plus the project story
> as uploaded to Devpost (below).
>
> **Bonus eligibility: Best app with Atlassian MCP.** The verified MCP
> path, its companion-install limitation, and verbatim responses are
> documented in the "How we built it" / "Accomplishments" sections below
> and in judge-script step 9 above.

---

## Installation

Install link: https://is.gd/V8r1RH (short mirror of the signed installation
link in the Devpost submission text — both open the same Atlassian install
screen).

---

## Judge test script (10 minutes)

Prereqs: a Bitbucket Cloud workspace where you are an admin (the installer
must be a workspace admin, and running a review requires write or admin
permission on the repo), where you can enable custom merge checks. Premium
is required only to mark the merge check *Required* (repo-level check
creation itself is free); the review flow works without it. No API keys or
other configuration are needed.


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

---

## Project Story

### Inspiration

AI coding agents now write most of the diffs, but the same model family
usually reviews it, so builder blind spots pass review. Hosted reviewers are
also opaque - Rovo Dev is described as powered by "frontier AI models", with
no model name or per-request disclosure - so nobody can audit whether a
review was actually independent.

I kept coming back to a simple question: when an AI writes the code *and* an
AI reviews it, how would anyone prove the review was independent? It struck
me that independence is not a model-quality problem, it's a policy and audit
problem. Nobody was recording who built the code, who reviewed it, or whether
those were actually different families. ReviewRelay is a way to have a second
AI opinion on your AI-built pull requests - the original builder model is
specified and the app ensures a review from a completely different model
family.

### What it does

ReviewRelay is a Forge app for Bitbucket Cloud that enforces independent
review for declared AI-built pull requests: the reviewing model family must
differ from the builder's.

- The builder's model family is declared in the commit trailer (`Built-by:`).
  Unknown models must declare `(family: <name>)` or the review fails closed.
  PRs with no trailer are human-authored and exempt by explicit policy.
- The reviewer is chosen by the app from a different model family.
  Same-family review is refused in code before any API call, and the family
  of the model actually served is verified from the provider response - a
  mismatch, or a response with no served-model identifier, discards that
  candidate.
- Findings are posted as a PR comment, plus line-anchored inline comments
  validated against the real diff hunks. The verdict records both families,
  the served model and provider request ID, head SHA, policy mode and attempt
  count. Attempts per head are capped at 3, including failed runs, so
  verdicts cannot be shopped for and repeated failures cannot burn provider
  quota without bound.
- Large diffs are reviewed in full, in per-file chunks of at most 60k chars.
  Diffs over 2M chars are refused before any provider spend, and empty-diff
  PRs are exempt at the gate because there is nothing to review. The
  Cross-family review merge check then blocks merging until a fresh (<24h),
  head-SHA-matching, coverage-complete cross-family APPROVE exists - any new
  push makes the old verdict stale.
- A real Forge LLM APPROVE from the Forge pass's own standalone record also
  satisfies the gate for non-Claude builders, under the same freshness,
  head-SHA and coverage contract. Placeholder verdicts never qualify, in
  either path.
- Per-repo policy (block / warn / off) is set from the PR modal, and changing
  it requires admin permission. Running a review requires write or admin
  permission on the repo, verified as the invoking user and failing closed
  when unverifiable.

A second, optional Forge LLM pass (Claude, via `@forge/llm`) runs from its own
button, pinned to the Claude family. Because of that pinning, its real APPROVE
on a non-Claude-built PR is genuinely cross-family and can satisfy the merge
gate; on a Claude-built PR it is skipped and disclosed as same-family,
storing nothing. The pass is disabled by default on the production judge
install and then returns a disclosed placeholder verdict that can never
satisfy the gate - the demo video shows the live pass, recorded with it
enabled by the owner. A "How to compare with Rovo" panel explains manual
comparison with Rovo Code Reviewer - ReviewRelay cannot invoke Rovo.

Honest limits: the trailer is self-declared (an audit mechanism, not
cryptography), family detection is a name-pattern heuristic plus explicit
declaration, and the reviewer is an LLM. ReviewRelay makes independence
*auditable and enforced for declared agent PRs* - it does not make the review
infallible.

### How we built it

ReviewRelay is a Forge app (Node.js runtime) installed on Bitbucket Cloud:

- **`bitbucket:repoPullRequestAction`** (UI Kit latest, `render: native`,
  `@forge/react` + resolver) - the "Request cross-family review" modal with a
  one-line preview (builder, suggested reviewer first choice, and plain-words
  policy such as BLOCK - merges blocked), separate primary and Forge LLM run
  buttons, an in-modal policy toggle, and the Rovo comparison help panel.
- **`bitbucket:mergeCheck`** (`on-code-pushed`) - the gate that blocks merging
  until a fresh, head-SHA-matching, coverage-complete cross-family APPROVE
  exists, checking the primary verdict record first and then the standalone
  Forge record as a fallback.
- **`rovo:agent`** ("ReviewRelay Reviewer") and **`rovo:mcp`** with three Forge
  actions (`get-pr-context`, `request-cross-review`, `get-review-verdict`) -
  verified live from an external MCP client (details under Accomplishments).
- **Forge KVS** for verdicts, per-head attempt counters and history, per-repo
  policy, and the standalone Forge record. An atomic `FAIL_IF_EXISTS` KVS
  lease prevents duplicate concurrent reviews from double-spending provider
  quota.
- **Reviewer chain with served-model verification**: Muse Ember first, then
  other OpenRouter `:free` families (Gemma, GLM, Nemotron, Flint), direct
  Mistral Codestral, and Claude via `@forge/llm` last. Every builder family in
  a PR is filtered out before any call; whatever model a provider actually
  serves is re-derived and checked, and a mismatch discards the candidate.
  The reviewer returns structured JSON only - verdicts are never scraped from
  free text, and an APPROVE carrying critical or major findings is downgraded
  server-side.
- **Fail-closed throughout**: unknown builder families, commit-list truncation
  (bounded at 1000 commits, then refused), malformed PR IDs, oversize diffs,
  empty diffs, timeouts mid-review, placeholder verdicts in the primary path,
  and unverifiable caller permissions all refuse or block rather than guess.
  Provider keys live in encrypted Forge app variables and are called
  server-side only; the headless webtrigger is header-only and tiered (admin
  vs companion tokens, constant-time comparison).

### Challenges we ran into

**The modal that rendered nothing.** The legacy UI surfaces for the PR action
silently blanked - zero function invocations, empty logs. I had to bisect the
component tree, move to UI Kit latest (`render: native`) with an explicit
`ForgeReconciler.render`, and learn that async handlers inside `<Form>` could
crash the reconciler. The final modal is deliberately a minimal supported
tree, and it renders live in production today.

**Living inside 25 seconds.** Resolver invocations stop at 25s, but identity
resolution, diff fetching, and a multi-chunk LLM review all compete for that
budget. The fix was architectural: an entry-anchored deadline, per-chunk
budgets derived from what remains, a reserved tail for posting the comment and
storing the verdict, and structured JSON so partial results are never
half-stored. Attempt counting moved to run start for the same reason - a run
that dies mid-chunks has already spent money, so it consumes an attempt.

**The workspace/site scope split.** A single Forge app cannot hold Bitbucket
workspace scopes and Jira site scopes together, so the declared Rovo agent
does not surface in Jira Rovo Chat from a Bitbucket-only install, and MCP
exposure needed a separate developer-managed Jira companion (verified live,
but not usable from a fresh judge install). Rather than faking it, we
disclosed it - the PR action and merge gate are the judge-verifiable paths,
and the companion is documented as not part of the submission.

The Rovo surfaces were the hardest boundary to be honest. There is no
API to invoke Rovo Code Reviewer or read its result — it is manual-only,
author-only, and needs a Jira admin to enable it on a paid plan. Our declared
rovo:agent does not surface in the Jira Rovo picker from a Bitbucket-only
install, because workspace scopes and site scopes cannot be combined in one
Forge app. The rovo:mcp tools do work and were verified live, but only through
a developer-managed Jira companion proxying our webtrigger — per-workspace
site-admin exposure is Atlassian's design, so that endpoint cannot serve a
judge's fresh install. Forge's action contract caps outputs at 10 scalar
fields, which also forced a deliberate choice about which fields MCP clients
can actually surface.

**Trusting, but verifying, the trailer.** The whole identity model rests on a
self-declared trailer, so the code treats it adversarially: every trailer in
every commit is parsed (mixed-builder PRs must differ from *every* family
present), unknown families poison the identity until explicitly declared,
explicit family aliases are canonicalised (`claude` to `anthropic-claude`) so
spelling tricks cannot smuggle a same-family reviewer through, and inline
findings are only posted when their file and line exist in the real diff
hunks.

### Accomplishments that we're proud of

- **The full loop works in production, live.** Production v4.24.0 is deployed
  and verified: a deliberately buggy AI-built PR gets REQUEST_CHANGES from a
  different family with the bug pinpointed at `calc.js:3`; after pushing the
  fix, merging is genuinely blocked (the verdict is bound to the old head);
  re-review at the new head returns APPROVE and the check flips green. The
  submitted demo video (3:04) is exactly this flow against real deployments,
  and it also shows the live Forge pass catching the bug.
- **Fail-closed is demonstrable, not just claimed.** A PR declaring
  `Built-by: banana-7` is refused with instructions to declare its family -
  you can watch it refuse in the video.
- **Served-model verification caught reality.** In the final production smoke
  (2026-12-19), the modal preview suggested Muse Ember as first choice, but
  Muse was unavailable and the chain served Nemotron instead - the audit
  comment records what *actually* served, because the app re-derives it from
  the provider response rather than trusting the request. The same smoke
  verified the permission gate live: the modal ran as the signed-in owner,
  posted a fresh APPROVE comment, and the merge check still passed.
- **Placeholder discipline held up live.** The production Forge button
  returned its disclosed placeholder (API disabled, no model call made), and
  that placeholder correctly cannot satisfy the gate - while the enabled live
  pass in the video does.
- **MCP verified end-to-end.** From VS Code Copilot agent mode,
  `get-pr-context` returned real PR context and `request-cross-review`
  executed a full cross-family review (Mistral builder to GLM reviewer,
  APPROVE, comment posted) through MCP tool calls. On that basis the project
  is eligible for Best app with Atlassian MCP. Verbatim responses:
  [examples/MCP-VERIFICATION.md](https://github.com/ixperimental/reviewrelay/blob/main/examples/MCP-VERIFICATION.md)
- **160 automated tests** cover trailer parsing and alias canonicalisation,
  family enforcement, served-model verification, chunking and aggregation,
  attempt-cap hardening (including failed runs), gate policy and the Forge
  fallback, permission checks, inline-anchor validation against real diff
  hunks, and the webtrigger/MCP contracts.

### What we learned

The biggest lesson was that on Forge, platform constraints *are* the
architecture: resolver timeouts shape the review pipeline, KVS conditional
writes shape concurrency control, and the workspace/site scope split shapes
what "available in Rovo" can honestly mean. Designing fail-closed around each
limit - instead of around the happy path - produced a smaller, more
trustworthy system than any single model's review quality could.

I also learned that an audit trail is a feature, not a by-product. Recording
the builder family, the *served* reviewer model, the request ID, the head SHA
and the attempt count turns "trust us, it was independent" into something a
reviewer can check in the PR itself. And I learned to verify the unglamorous
paths - permission checks on the invoking user, oversize diffs, placeholder
verdicts that must never gate - because those are exactly where a
policy-enforcing app can quietly stop enforcing.

### What's next for ReviewRelay

- **Per-workspace BYOK and rate limiting**, replacing today's app-global
  provider keys, so teams bring their own OpenRouter/Mistral credentials and
  each workspace gets its own spend guardrails.
- **Finish the MCP surface**: re-pick the declared output fields within
  Forge's per-action budget now that live client behaviour is understood, and
  revisit Rovo agent/MCP reachability as Global Apps and Connected-apps
  exposure for Bitbucket installs mature.
- **Stronger trailer trust**: harness-side trailer signing/attestation, or
  mapping known agent harnesses to verified model IDs, so builder identity
  becomes provable rather than declared.
- **Dependency and platform upkeep**: upgrade `@forge/react`/`@forge/bridge`
  majors with a full redeploy and modal smoke, thread AbortSignal support
  through provider calls when the platform offers it, and stream diff
  fetching so oversize PRs are refused without buffering.
- **A lightweight frontend render test** (bridge-stubbed modal smoke in CI),
  so the UI surface that unit tests cannot reach gets regression coverage too.

ReviewRelay started from a simple suspicion - that AI reviewing AI needs proof
of independence, not just another opinion. The next step is making that proof
stronger: verified identity, customer-owned keys, and first-class Rovo/MCP
reachability, without ever weakening its fail-closed enforcement.

