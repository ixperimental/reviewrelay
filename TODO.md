# TODO — remaining issues & submission prep (as of 2026-12-18)

Everything below is intentionally **not** in the Devpost paste text. Ordered by
submission risk. Rules reference: Codegeist 2026 official rules
(https://codegeist2026.devpost.com/rules) — submission deadline
**Dec 22, 2026, 12:00 PM PT**; judging Jan 5 – Feb 3, 2027; a submission can
win at most **one Grand Prize + one Bonus Prize**; Stage-1 pass/fail viability
gate, then five equally weighted criteria (Technological Implementation,
Design, Potential Impact, Innovation, Presentation — in that tie-break order).

## P0 — blockers for tomorrow's submission

- [ ] **Deploy the current code to prod.** Judges install the *deployed*
  Forge app, not this repo HEAD. The 2026-12-18 review fixes (test runner,
  timer `unref`, truncated-cache, verdict freshness, resolver budget, MCP
  run-permission, request-ID escaping, family-alias canonicalisation, safe
  Bitbucket JSON parsing) are in the working tree only.
  Best effort: commit + push → `forge deploy` (prod) → confirm
  `install list` shows Up-to-date in the judge sandbox → one live
  end-to-end smoke (REQUEST_CHANGES → push fix → APPROVE → gate flips) →
  record prod version + date in `docs/JUDGE-RUNBOOK.md` checklist.
- [ ] **Decide `REVIEWRELAY_FORGE_LLM_ENABLED` for the prod app and make
  video/docs match.** Code default is disabled → disclosed placeholder, no
  billing. The recorded video shows a *live* Forge pass catching the bug,
  and the runbook calls the pass "live". Rules require the project to
  function as depicted. Either (a) enable it in prod app variables —
  accept per-token billing to the developer account (attempt caps bound
  per-head spend; combined MCP/webtrigger runs also reach it), or
  (b) leave disabled and re-record/adjust that video segment + runbook
  wording. Do not ship the mismatch.
- [ ] **Fresh-account judge test (still unchecked in the runbook).**
  Best effort: second Atlassian account → install via the public share
  link → enable Custom merge checks → run the 10-minute
  `docs/JUDGE-RUNBOOK.md` script verbatim (including the `banana-7`
  refusal) → note every step that needed owner-only knowledge and fix the
  runbook. Record date/account/version/result.
- [ ] **Public YouTube upload.** Video exists locally (3:04, gitignored —
  not in this repo). Rules: <5 minutes (judges need not watch past 5),
  public, no copyrighted music/third-party material without permission.
  Best effort: upload unlisted→public, open in a logged-out browser,
  confirm the link resolves, paste that URL (not a file path) into Devpost
  and README-adjacent materials.
- [ ] **Submit on Devpost early (Dec 19 target, not Dec 22).** Participation
  prizes go to the first 300 eligible submissions; early submission also
  leaves margin for form errors. Required fields per rules: installation
  link, demo video link, category (**Apps for Software Teams**), bonus
  prize(s), text description, and an explanation of how the project meets
  the Forge technology requirement (draft ready in
  `docs/JUDGE-RUNBOOK.md`). Claim **Best app with Atlassian MCP** (primary
  evidence: `rovo:mcp` + live-verified tools) and **Best Agents**
  (eligibility: `rovo:agent` + reusable `rovo:skill`/`action` modules) —
  knowing only one bonus can be won. Verify the install link works
  logged-out before hitting submit; after the period ends the Devpost
  submission is frozen.
- [ ] **Verify prod provider configuration, then leave the app alone.**
  `OPENROUTER_API_KEY` valid; all `:free` aliases alive (Muse Ember,
  Gemma, GLM, Nemotron, Flint) with a paid fallback in mind if a free
  alias dies mid-judging; `MISTRAL_API_KEY` optional; webtrigger/companion
  tokens set if the demo path needs them; `REVIEWRELAY_POLICY` default
  `block`. Per runbook: do **not** restore the strict OpenRouter ZDR
  setting until after judging (Feb 3) — it can re-block `:free` endpoints.
- [ ] **Add a LICENSE.** The repo has none (all-rights-reserved by
  default). Best effort: owner picks MIT or Apache-2.0, commit `LICENSE`,
  confirm `@forge/*`/Atlaskit dependency licenses are compatible
  (they ship under permissive terms; keep `package-lock.json` committed).
  Rules require the work be original/owned and third-party use authorised.

## P1 — known limitations worth disclosing / fixing after submission

- [ ] **Dependency audit (20 prod findings: 8 high, 12 moderate).** All
  arrive transitively via `@forge/react` 11.x / `@forge/bridge` 5.x →
  Atlaskit (`linkify-it`, `css-what`, nested `uuid`, …); every automated
  fix demands a breaking major bump. Best effort (post-submission, in its
  own change): upgrade `@forge/react` to 12.x + `@forge/bridge` latest →
  `npm run lint:manifest` → full test suite → redeploy → modal smoke on a
  real PR (frontend render is the risk area; unit tests don't cover JSX
  rendering inside Bitbucket). Also refresh the `@forge/cli` devDependency
  (carries the 1 critical dev-only finding).
- [ ] **Marketplace bonus not claimed.** Best Marketplace published app is
  a separate $1,500 bonus (6 winners). Pursuing it means submitting a
  listing/review ticket before the deadline *and* passing Marketplace
  review readiness (license, audit fixes above, privacy/security
  questionnaire). Only chase it if P0 is comfortably done — remember only
  one bonus prize can be won per submission, and MCP has the strongest
  evidence today.
- [ ] **Single-tenant provider keys.** Keys are app-global (owner-funded
  OpenRouter/Mistral spend for every judge install; free-tier rate limits
  could degrade judging-week reviews). Post-hackathon path (already in
  README): per-workspace BYOK variables + per-workspace rate limiting.
  Interim mitigation: keep the Forge-LLM decision (above) explicit —
  enabled = developer-billed on every combined run.
- [ ] **MCP/Rovo reachability.** The `rovo:mcp` tools are verified only via
  the developer-managed Jira companion, whose fixed webtrigger URL is
  bound to the owner's installation pair (`docs/PATH-B-JIRA-COMPANION-PLAN.md`
  §12) — judges cannot use it from a fresh install. Best effort: revisit
  when Global Apps GA or Connected-apps exposure for Bitbucket installs
  lands (monitor ECO-329/ECO-629/ECO-223); until then keep the honest
  disclosure in README Table 4 — it is a credibility asset, not a gap to
  hide.
- [ ] **Trailer trust model.** `Built-by:` is self-declared and family
  detection is a name-pattern heuristic (plus explicit `(family: …)`).
  Hardening options post-hackathon: harness-side signing/attestation of
  trailers, or mapping known agent harnesses to verified model IDs.
  Documented in README Limitations; no code change planned pre-submission.

## P2 — robustness polish (post-submission)

- [ ] **Timeout races don't cancel underlying work.** `withTimeout`
  (gate.js) and the Forge-LLM race (reviewer.js) abandon the promise at
  the deadline but the underlying call continues in a warm container.
  Core deadlines (anchored at function entry, tail reserves) keep this
  inside platform limits today. If `@forge/llm` or the Bitbucket client
  gains AbortSignal support, thread it through.
- [ ] **Diff fetch buffers the whole body.** `getPullRequestDiff`
  pre-checks `Content-Length` and now also byte-checks post-read, but an
  oversize chunked response is still fully buffered first. Streaming
  caps depend on Forge runtime response-reader support.
- [ ] **Review-lock fallback is process-local.** If the Forge fetch global
  is ever absent in a multi-instance runtime the KVS lease silently
  degrades per-instance (`src/core.js` `acquireReviewLock`). Add a log/
  metric when the fallback engages so it's visible in function logs.
- [ ] **Historical docs drift.** `docs/PATH-B-JIRA-COMPANION-PLAN.md` is a
  dated plan (75-test suite, sibling `reviewrelay-jira/` prototype not in
  this repo); `examples/DEMO-SCRIPT.md`/videos are gitignored submission
  assets. Keep the "as of" dates on these files so judges read them as
  history, not current state (status notes added 2026-12-18).

## 2026-12-18 re-review — fixed in working tree, needs deploy + smoke

Fixed in code (uncommitted/undeployed at time of writing — see P0 deploy
item above): key-aware reviewer preview + "first choice" labelling, 400/401/408
provider fallthrough, HTML-metachar escaping in `cleanInline`, surrogate-safe
diff chunk slicing, legacy family-alias normalisation in gate/cache
comparisons, `getReviewContext` prId normalisation, webtrigger query-array
flattening, debug context-keys dump removed from an error message, frontend
`#NaN` guard + policy-refresh preview guard, `error` declared in two MCP
action output schemas, `REVIEWRELAY_COMPANION_TOKEN` documented, `.env.*`
gitignored. Tests 159/159, Forge lint clean.

## Remaining issues found 2026-12-18 (not fixed — best-effort fix path)

- [ ] **MCP action output budget exhausted (manifest).** Forge allows max
  10 scalar output fields per action (`string|integer|boolean` only);
  handlers return ~20 fields. `attempts`, `reviewerRequestId`,
  `builderFamilies` (array — undeclareable), `suggestedReviewer` (object —
  undeclareable), Forge-pass fields and `code` on error shapes are not in
  the manifest contract, so Rovo/MCP clients may only surface declared
  fields. Best effort: verify live what an MCP client actually receives
  for undeclared fields (companion endpoint, success + unknown-builder
  error paths); then deliberately re-pick the 10 fields per action
  (candidates to swap in: `attempts`, `reviewerRequestId`, `error`, `code`;
  candidates to drop: `policyMode`) in the same change as a redeploy +
  MCP smoke. Do not churn this the morning of submission without the
  live check.
- [ ] **Resolver preview (`getPolicyInfo`) has no read-permission check.**
  Run/policy resolvers verify the invoking user, but the preview resolver
  reads PR metadata (builder identity, head SHA, verdict summary) via
  `asApp()`. Severity is low (metadata only, no diff/code content, and
  the invoker must be able to invoke the module), but a crafted payload
  could enumerate verdict metadata across repos in the installation.
  Best effort: add a read-level check (`currentUserRepoPermission` !=
  null) that fails soft to the existing "preview unavailable" shape —
  deliberately not done pre-submission to avoid breaking the judge
  modal path if the permission endpoint quirks with slug-based
  workspace refs; test with read/write/admin/none users first.
- [ ] **`canonicalRepoUuidFor` degrades silently.** On resolution failure
  it falls back to the raw ref as the storage key, so a slug-keyed read
  misses UUID-keyed verdicts and reports "no review" instead of erroring
  (policy writes fail closed by contrast). Best effort: log the fallback
  (function logs) and surface a distinct `unresolved` code path in the
  MCP verdict handler once observed in prod logs.
- [x] **Repo-permission lookup pagination.** `currentUserRepoPermission`
  follows same-origin `next` links for up to three pages when the repository
  is not present on the first `pagelen=10` response; it still fails closed
  when the bounded lookup cannot find a matching permission.
- [ ] **No frontend render tests.** The modal JSX is covered only by
  Forge lint + manual smokes; unit tests stub the backend. Best effort:
  a Forge UI Kit render smoke (deploy dev → open modal) is already in
  the runbook checklist — keep it mandatory after any frontend change,
  and consider a lightweight bridge-stub render test post-hackathon.
- [x] **Demo scripts default branch and PowerShell 5.1 UTF-8.**
  `scripts/demo-pr.ps1` detects the target branch from
  `refs/remotes/origin/HEAD` and both demo scripts write `calc.js` with
  `UTF8Encoding($false)` to avoid a BOM. Owner-demo tooling only, not
  judge-facing.
- [ ] **Pipelines example installs packages every run.** `apt-get install
  curl ca-certificates python3` on each PR pipeline is slow/fragile;
  prebuilt-image variants (or Bitbucket pipe syntax) would be cleaner.
  Example-only; the pinned `debian:bookworm-slim` already ships curl in
  most cases — verify before simplifying.
- [ ] **Forge LLM model id is unverifiable from this repo.**
  `FORGE_REVIEWER_CANDIDATE.model = 'claude-sonnet-5-5'` while the
  installed `@forge/llm` README examples use `claude-sonnet-4-20250514`;
  the manifest declares the `claude` catalog module. Best effort: one
  live enabled-Forge call in dev (with the P0 enable/disable decision)
  confirms the pinned id resolves; if it 404s, fallthrough already
  degrades to the primary chain, but the dedicated pass would always
  error — fix the id and redeploy.

## Owner task progress ? 2026-12-18

- Commit `ef4da62` pushed to `main`; demo scripts now detect the repository
  default branch and write UTF-8 without a BOM. Permission lookup follows
  same-origin pagination for up to three pages. Tests: 159/159; Forge lint
  clean.
- Build deployed to development as version 10.32.0. `forge install list`
  reports the development install Up-to-date. The production judge sandbox
  remains on version 4; production deployment is held until the Forge LLM
  setting matches the submission video.
- Production variables include `OPENROUTER_API_KEY`,
  `REVIEWRELAY_COMPANION_TOKEN`, and `REVIEWRELAY_TRIGGER_TOKEN`. Values
  were not read; key validity and provider availability remain unverified.
- Public YouTube/Devpost work remains blocked by unavailable browser access
  in this session. The required MIT vs Apache-2.0 license choice remains
  with the owner.
