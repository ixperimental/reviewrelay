# Examples

## Demo videos and script

All demo video assets and the narration script live in this folder:

- `DEMO-SCRIPT.md` — time-coded shot table + voiceover script (tight-cut timings in Table 1)
- `video-final2-voiced-tight.mp4` — **submission cut** (2:46, AI narration, US voice)
- `video-final2-voiced-tight-uk.mp4` — same cut/timings with UK male voice (en-GB-RyanNeural)
- `video-final3-tight-silent.mp4` — silent tight cut, identical timings (re-record base)
- `video-final2-voiced.mp4` — full-length voiced cut (4:51)
- `video-final2.mp4` — original silent full cut; `video-final.mp4` / `video-clean.mp4` — v1 takes; `*.mkv` — raw recordings

## MCP client config — `mcp-client.example.json`

Example MCP client configuration for the `rovo:mcp` bonus path. Note the
endpoint in the file is the developer-managed Path-B Jira companion — it is
**not** usable from a judge's fresh install of this submission (see the
availability table in `../README.md`).

## Bitbucket Pipelines auto-trigger — `bitbucket-pipelines.yml`

Copy `bitbucket-pipelines.yml` to the root of a target repo (e.g. the demo repo
`one-atlas-ogci/reviewrelay-test`) to auto-run the cross-family review on every
PR push, via the token-guarded Forge webtrigger (`src/gate.js` → `webtriggerHandler`).

Setup (owner, once per target repo):

1. In the Forge app (development env), make sure these app variables are set:
   `OPENROUTER_API_KEY`, `REVIEWRELAY_TRIGGER_TOKEN`
   (`forge variables set ...` — never commit values; see HANDOVER §7).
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
- **Cost cap:** the diff sent to the reviewer is capped server-side
  (`MAX_DIFF_CHARS` in `../src/core.js`).

This is the pre-hackathon stand-in for a native PR trigger. Post-hackathon,
Forge consumer events (pullrequest created/updated) would replace it
(see the app backlog in `../docs/JUDGE-RUNBOOK.md` → post-hackathon path).
