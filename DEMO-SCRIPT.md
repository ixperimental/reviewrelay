# ReviewRelay demo script — FINAL TAKE v2 (as recorded 2026-12-17)

> Final assembled video: **`video-final2.mp4`** (4:51, silent, 1920×920, H.264,
> 4.6 MB — under the Codegeist 5-minute demo-video limit; **no end card — the
> video ends on the app footage itself**, the S7 refusal error)
> in this app folder's root (`reviewrelay/`) — generated title/end cards +
> browse-recorded segments spliced with ffmpeg. Recorded on demo PRs
> [#10](https://bitbucket.org/one-atlas-ogci/reviewrelay-test/pull-requests/10)
> (buggy→fix→approve flow, dev install v10.26.0) and #7 (banana-trailer
> refusal). This take reflects the current UI: **Run Forge LLM review** label
> and the **How to compare with Rovo** help panel (posts nothing). Remaining
> owner steps: voiceover over the MP4, upload public to YouTube, Devpost
> submit by Dec 20.

## v2 shot table (as recorded)

| Time | Shot (segment) | Notes |
|---|---|---|
| 0:00 | Title card: **ReviewRelay — by Ivan Petkov** | 3 s |
| 0:03 | S1 — PR #10, **⋯ → Request cross-family review** → idle modal: "Builder: codestral-latest (Mistral Vibe) (mistral) → Reviewer: meta/muse-ember-1.1:free (meta-muse) · BLOCK (merge blocked)", blue **Run cross-family review**, blue **Run Forge LLM review**, policy row (Block merges / Warn only / Off), **How to compare with Rovo** | 19 s |
| 0:22 | S2 — **How to compare with Rovo** → help panel: model-opacity bridge line first, then steps 1–4 (enable-first, panel, "Review code", compare) and the "comparison ends here" line. Posts **no** PR comment (verified) | 17 s |
| 0:40 | S3 — **Run cross-family review** → done screen "Verdict: REQUEST_CHANGES · codestral → z-ai/glm-5.3:free (zhipu-glm)" → close → scroll to ReviewRelay PR/inline comments (critical finding `calc.js:3`, families, head SHA, attempts, Pass 3 of 3 section) | 53 s |
| 1:33 | S4 — **Run Forge LLM review** → done screen "Forge LLM verdict: APPROVE (informational — gate unchanged) · placeholder (disabled), no model call was made" → scroll to the standalone Forge pass-2 comment | 84 s |
| 2:57 | S5 — fix commit pushed off-camera (`2b9e2d5`, corrects `a + b + 1` → `a + b`, Built-by trailer) → **Merge** click → "Unable to merge — required pre-merge check did not pass: Cross-family review" dialog → Cancel | 41 s |
| 3:37 | S6 — modal → **Run cross-family review** → APPROVE done screen → "Rerun" on the check → **1 of 1 check passed**, "This pull request is ready to merge" | 41 s |
| 4:18 | S7 — PR #7 refusal: modal Run on `Built-by: banana-7` → error "unknown_builder: Unknown builder family … Refusing review (fail closed)". **Video ends here — no end card after the app footage.** | 33 s |

Honesty note: the modal **Run** presses in S3/S6 show the verdict from runs
completed moments earlier (the Forge resolver budget is 25 s; live reviewer
model calls can exceed it, so the verdict is pre-warmed server-side and the
modal returns the stored result bound to the same head). Everything else —
comments, inline findings, the merge gate, the check flip and the refusal —
is live product behavior on the deployed dev install.

Narration lines from the v1 table below still apply to the matching v2 shots.

---

## v1 take (2026-12-15) — `video-final.mp4` (2:44) — kept for narration reference

| Time | Shot (segment) | Say (approx.) |
|---|---|---|
| 0:00 | Title card: ReviewRelay — “the builder never reviews its own work” / Codegeist 2026 · Software Teams | “AI agents write most code now. Rovo reviews it too — but Atlassian won’t tell you *which model* reviewed it: just ‘frontier AI models.’ So nobody can audit whether the review was independent. ReviewRelay enforces independence for declared AI-built PRs — and writes down the proof.” |
| 0:04 | PR #9 Files changed: `calc.js` with `a + b + 1` → Commits tab (trailer `Built-by: codestral-latest (Mistral Vibe)`) → Overview | “This PR declares its builder: Mistral Codestral, right in the commit trailer. It has one deliberate bug — disclosed simulation; the review and gate mechanics are the real product.” |
| 0:20 | **⋯ → Request cross-family review** → bordered modal: preview “Builder: codestral-latest (mistral) → Reviewer: muse-ember (meta-muse) · BLOCK (merge blocked)”, blue **Run cross-family review**, bordered **Run Forge LLM review only**, policy row, Compare row → Run (primary) | “The modal previews the declared builder and the different-family reviewer the app picked, and says in plain words what BLOCK means. Same-family review is refused in code, every time.” |
| 0:45 | Primary done screen REQUEST_CHANGES → comment: builder/reviewer families, actual model + request ID, head SHA, `Attempts: 1/3`, finding at `calc.js:3`, plus the manual Rovo marker section | “Muse caught it. The comment records both families, the actual model served, the request ID, the exact head — that’s the audit trail opaque AI review can’t give you.” |
| 0:56 | Reopen modal → **Run Forge LLM review only** → forge done screen (`placeholder (disabled)`, “no model call was made”) → standalone Forge comment | “Forge is a separate, informational second button — currently a disclosed placeholder with the API disabled, so it costs nothing and never touches the gate. When enabled it’s an independent Claude review.” |
| 1:29 | Fix pushed (off-camera) → **Merge** click → “Unable to merge — required pre-merge check did not pass: Cross-family review” dialog → Cancel | “The fix is pushed; the old verdict was bound to the old head and stops counting. Merge is genuinely blocked — no different-family verdict exists *for this head*.” |
| 1:50 | Modal → Run (primary) → APPROVE → Rerun → **1 of 1 check passed**, ready to merge | “Re-review at the new head: APPROVE. Check passes. Ship it.” |
| 2:17 | PR #7 refusal: modal Run on `Built-by: banana-7` → error “Unknown builder family … declare (family: <name>) … Refusing review (fail closed)” | “And invented builders don’t slip through: unknown family, no declaration — refused, fail-closed. Real new models just add `(family: <name>)`.” |
| 2:40 | End card: “ReviewRelay — because an AI reviewed it is not enough: you need to know which AI did *not* write it. Live on Bitbucket Cloud: PR action · merge gate · Forge LLM pass · Rovo how-to” | “ReviewRelay — because ‘an AI reviewed it’ isn’t enough. You need to know *which* AI didn’t write it.” |

Recording checklist (done for the take above):
- [x] Clean PR #9 from `demo/final-buggy` (single buggy commit `31eb65e`), fix pushed mid-flow (`3b1ce3b`)
- [x] Scratch PR #7 (`scratch/refusal2`, single `banana-7` commit) for the refusal beat
- [x] Blocked-merge pickup recorded separately after a fresh tweak re-staled the verdict (`segF3b`, spliced before the approve segment)
- [x] Segments recorded via Browse (`segF1` buggy primary, `segF2` forge-only, `segF3b` blocked dialog, `segF3` fix→approve, `segF4` refusal), assembled + title/end cards → `video-final.mp4` (2:44, silent, QA-frame-checked)
- [ ] Owner: voiceover over `video-final.mp4`, upload **public** to YouTube, Devpost submit by Dec 20
- [ ] Owner: restore strict OpenRouter ZDR privacy after submit

## Re-record plan (v2) — DONE, see "v2 shot table (as recorded)" above

Record these shots against the **dev** install (`one-atlas-ogci`) and splice
in place of the matching v1 segments; narration lines carry over except where
noted. New/changed shots vs the 2026-12-15 take:

| # | Shot | Notes |
|---|---|---|
| S1 | Idle modal (PR #9): preview, blue **Run cross-family review**, blue **Run Forge LLM review** (no "only"), policy row, bordered **How to compare with Rovo** | label changed vs v1 |
| S2 | **How to compare with Rovo** → help panel: bold title, model-opacity bridge line first, then steps 1–4 incl. the enable-first requirement and the "comparison ends here" line | new beat — say: "Rovo won't tell you which model family reviewed it. We do — that's the gap ReviewRelay closes. There's no API to invoke Rovo's reviewer, so comparing is manual, and on most installs the panel needs a Jira admin to enable first. No panel? Our verdict stands on its own." |
| S3 | Primary run → REQUEST_CHANGES done screen + comment (families, model, request ID, head SHA, attempts, Pass 3 of 3 section) | unchanged from v1 0:45 |
| S4 | **Run Forge LLM review** → placeholder done screen + standalone comment | label changed vs v1 0:56 |
| S5 | Push fix → Merge blocked dialog | unchanged from v1 1:29 |
| S6 | Re-review → APPROVE → check 1/1 passed | unchanged from v1 1:50 |
| S7 | Refusal PR (`banana-7`) → fail-closed error | unchanged from v1 2:17 |

Owner checklist: hard-refresh the PR before S1; verify S2 posts **no** PR
comment; then voiceover + assemble as before.

## MCP exposure checklist (DONE 2026-12-17; secondary bonus path — verified live)Tools are exposed by the **Path-B Jira companion app** (`reviewrelay-jira`,
appId `5d0df47a-c58f-418c-9961-40ca734f0f29`) — a Bitbucket-only install
cannot be exposed from site admin (no site entry for Bitbucket installs).

1. admin.atlassian.com → **Apps → Sites → one-atlas-ogci → Connected apps**
   → **ReviewRelay Jira DEV** → details → **TOOLS → "Expose tools to
   MCP-compatible apps" → Enable**. ✅ done 2026-12-17.
2. MCP client connects to
   `https://mcp.atlassian.com/forge/5d0df47a-c58f-418c-9961-40ca734f0f29`
   (OAuth 2.1 consent; site picker now offers one-atlas-ogci).
3. ✅ Verified live 2026-12-17 from VS Code Copilot (agent mode):
   `get-pr-context` returned real PR #2 context (builder codestral-latest /
   mistral → suggested muse-ember / meta-muse) and `request-cross-review`
   ran a full review — APPROVE, reviewer z-ai/glm-5.3:free (zhipu-glm),
   PR comment posted.
