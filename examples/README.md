# Examples

## Demo videos and script

All demo video assets and the narration script live in this folder on the
owner's machine — they are **gitignored and not present in a fresh clone**
(they ship with the Codegeist Devpost submission; the public YouTube link
on the submission form is canonical):

- `DEMO-SCRIPT.md` — time-coded shot table + voiceover script (tight-cut timings in Table 1)
- `rr-demo-voiced-v3-tight.mp4` — **submission cut** (3:04, AI narration, en-US-ChristopherNeural, −16 LUFS)
- `rr-silent-master-v3.mp4` — silent master the tight cut was built from (4:38, no narration)

## MCP client config — `mcp-client.example.json`

Example MCP client configuration for the `rovo:mcp` bonus path — the
submission's **eligible bonus surface (Best app with Atlassian MCP)**. Note the
endpoint in the file is the developer-managed Path-B Jira companion — it is
**not** usable from a judge's fresh install of this submission (MCP exposure
requires site-admin enablement per workspace; see the availability table in
`../README.md`).

The live verification record — verbatim tool responses from the VS Code
Copilot session (2026-12-17/18): [`MCP-VERIFICATION.md`](MCP-VERIFICATION.md).

## Demo PR helpers — `demo-pr.ps1` / `demo-fix.ps1`

PowerShell helpers to recreate the demo scenario in any Bitbucket repo:
`demo-pr.ps1 -RepoUrl <repo>` pushes a trailer-stamped buggy commit on
`demo/cross-review`; after the first REQUEST_CHANGES verdict, `demo-fix.ps1`
pushes the fix commit (same `Built-by:` trailer) for re-review.

## Bitbucket Pipelines auto-trigger — `bitbucket-pipelines.yml`

Copy `bitbucket-pipelines.yml` to the root of a target repo (e.g. the demo repo
`one-atlas-ogci/reviewrelay-test`) to auto-run the cross-family review on every
PR push, via the token-guarded Forge webtrigger (`src/gate.js` → `webtriggerHandler`).

Setup (owner, once per target repo):

1. In the Forge app (development env), make sure these app variables are set:
   `OPENROUTER_API_KEY`, `REVIEWRELAY_TRIGGER_TOKEN`
   (`forge variables set ...` — never commit values).
2. Get the webtrigger URL for key `reviewrelay-run-review` (shown by
   `forge deploy` output / Developer Console).
3. In the target repo: **Repository settings → Repository variables** — add as
   *secured* variables:
   - `REVIEWRELAY_TRIGGER_TOKEN` = same value as the Forge app variable
   - `REVIEWRELAY_WEBTRIGGER_URL` = the URL from step 2
4. Commit the copied `bitbucket-pipelines.yml` to the target repo and push a
   PR branch — the pipeline should post a ReviewRelay comment.

Behavior:

- Runs only on pull-request pipelines (`BITBUCKET_PR_ID` present); otherwise skips.
- **Policy guard:** if the repo policy is `off`, it skips entirely.
- **Dedupe:** if a verdict already exists for the current head SHA
  (`BITBUCKET_COMMIT`), it skips — no duplicate comments/quota burn on re-runs.
- **Cost cap:** diffs over `MAX_DIFF_TOTAL_CHARS` (2M chars) are refused
  server-side before any provider spend (`../src/core.js`); within that,
  each reviewer call sees a ≤60k-char chunk (`MAX_DIFF_CHARS`).

This is the pre-hackathon stand-in for a native PR trigger. Post-hackathon,
Forge consumer events (pullrequest created/updated) would replace it
(see the app backlog in `../docs/JUDGE-RUNBOOK.md` → post-hackathon path).
