# ReviewRelay demo — voiceover script for `video-final2.mp4`

> **Purpose.** This is the production script for the AI text-to-speech
> voiceover recorded over the silent final cut. Every narration cue is timed
> to what is actually on screen. Shot timings were verified against the
> assembled video (frame checks at 0:08 / 0:26 / 1:10 / 1:55 / 3:20 / 4:00 /
> 4:40), not just the original shot list.
>
> **Final cut:** `video-final2.mp4` — 4:51 (290.8 s), 1920×920, H.264, silent,
> no end card. Recorded on demo PR #10 (buggy → fix → approve) and PR #7
> (banana-trailer refusal), dev install. AI narration complies with the
> Codegeist video rules (under 5 minutes, public YouTube upload, shows the
> project functioning); no rule requires a human voice. The TTS voice is a
> generic licensed neural voice — it does not clone any real person.
>
> **Honesty note (unchanged from the recording log).** The modal **Run**
> presses in S3/S6 show verdicts from runs completed moments earlier (the
> Forge resolver budget is 25 s; live reviewer calls can exceed it, so the
> verdict is pre-warmed server-side and the modal returns the stored result
> bound to the same head). Everything else — comments, inline findings, the
> merge gate, the check flip, and the refusal — is live product behaviour on
> the deployed dev install. The deliberate bug is a disclosed simulation;
> the review and gate mechanics are the real product.

## Production specification

| Item | Specification |
|---|---|
| Voice | en-US-ChristopherNeural (professional male neural TTS), rate +0% nominal; per-cue tempo adjusted in mixing, never above ×1.15 |
| Script length | ~300 spoken words across 15 cues, with deliberate silent gaps over menu/load/scroll beats |
| Mix | Narration only — no music (avoids unlicensed-audio issues); loudness normalised to −16 LUFS, true-peak ≤ −1 dB |
| Captions | Burned-in or sidecar SRT generated from the cue text below (same wording, cue timings from Table 1) |
| Disclosure | YouTube description line: “Narration generated with AI text-to-speech.” |

**Table 1 — Time-Coded Narration Cues Matched to On-Screen Action**

| Cue | Start | On-screen action at that moment | Narration (verbatim) |
|---|---|---|---|
| 0 | 0:00 | Title card: **ReviewRelay — by Ivan Petkov** | “ReviewRelay. The builder never reviews its own work.” |
| 1 | 0:05 | PR #10 opens; `⋯` menu → **Request cross-family review**; modal preview: Codestral (Mistral) → Muse Ember (Meta Muse) · BLOCK | “This pull request declares its builder, Mistral Codestral, in the commit trailer. Anyone can request a cross-family review from this menu. ReviewRelay selects a reviewer from a different model family, and the modal states the policy plainly: BLOCK — merges blocked.” |
| 2 | 0:24 | **How to compare with Rovo** panel, steps 1–4 visible | “Compare that with Rovo. Rovo does not disclose the exact model family behind its reviews. ReviewRelay records both families. With no API to invoke Rovo here, this panel explains the manual steps — and posts nothing.” |
| 3a | 0:41 | Back at the idle modal on PR #10 | “Back to the main button. This is the review that gates the merge.” |
| 3b | 1:07 | Done screen: **Verdict: REQUEST_CHANGES** (Mistral → GLM/Zhipu) | “It requests changes. The reviewer that actually served was GLM, from Zhipu — a different family from Mistral — and ReviewRelay records it.” |
| 3c | 1:18 | Modal closed; scrolling the inline findings and scorecard comment | “The comment and inline findings record the bug, both families, the served model, the head SHA, and the attempt count. That is the audit trail.” |
| 4a | 1:35 | Modal reopened; cursor moves to the second blue button | “Next, the separate Forge L L M button. This pass is informational only — it never changes the gate.” |
| 4b | 1:53 | Done screen: **Forge LLM verdict: APPROVE (informational)** — placeholder, API disabled | “Here it is shown as a disclosed placeholder. The Forge L L M API is disabled, so no model call was made and nothing was billed. When enabled, its verdict would still be informational.” |
| 4c | 2:48 | Long scroll down the activity feed toward the standalone Forge comment | “The Forge result is posted separately, under its own record. The primary cross-family verdict remains the only one that can satisfy the merge check.” |
| 5a | 2:59 | PR updated (2 commits shown); still `0 of 1 check passed` | “A fix has now been pushed. That creates a new head, so the old verdict no longer counts. Let's try to merge.” |
| 5b | 3:18 | **Merge pull request** dialog: “Unable to merge — required pre-merge check did not pass: Cross-family review” | “Bitbucket refuses. The required Cross-family review check did not pass for this head. No different-family approval, no merge.” |
| 6a | 3:38 | Idle modal again on the fixed head; banner behind it already shows the check pending | “Now re-run the cross-family review at the new head.” |
| 6b | 4:01 | Done screen: **Verdict: APPROVE**; right rail: **1 of 1 check passed** | “At the new head, it approves. The check flips to passed, and the pull request is ready to merge.” |
| 7a | 4:19 | PR #7 modal loading; description shows `Built-by: banana-7` | “Finally, the fail-closed case. This pull request declares an invented builder, banana-seven. ReviewRelay cannot identify its model family.” |
| 7b | 4:32 | Error screen: `unknown_builder … Refusing review (fail closed)` — video ends here | “It refuses — fail closed. Real new models declare their family in the trailer. ReviewRelay: because an AI reviewed it is not enough. You need to know which A I did not write it.” |

## Voiceover-only text (for TTS generation and captions)

> ReviewRelay. The builder never reviews its own work.
>
> This pull request declares its builder, Mistral Codestral, in the commit trailer. Anyone can request a cross-family review from this menu. ReviewRelay selects a reviewer from a different model family, and the modal states the policy plainly: BLOCK — merges blocked.
>
> Compare that with Rovo. Rovo does not disclose the exact model family behind its reviews. ReviewRelay records both families. With no API to invoke Rovo here, this panel explains the manual steps — and posts nothing.
>
> Back to the main button. This is the review that gates the merge.
>
> It requests changes. The reviewer that actually served was GLM, from Zhipu — a different family from Mistral — and ReviewRelay records it.
>
> The comment and inline findings record the bug, both families, the served model, the head SHA, and the attempt count. That is the audit trail.
>
> Next, the separate Forge L L M button. This pass is informational only — it never changes the gate.
>
> Here it is shown as a disclosed placeholder. The Forge L L M API is disabled, so no model call was made and nothing was billed. When enabled, its verdict would still be informational.
>
> The Forge result is posted separately, under its own record. The primary cross-family verdict remains the only one that can satisfy the merge check.
>
> A fix has now been pushed. That creates a new head, so the old verdict no longer counts. Let's try to merge.
>
> Bitbucket refuses. The required Cross-family review check did not pass for this head. No different-family approval, no merge.
>
> Now re-run the cross-family review at the new head.
>
> At the new head, it approves. The check flips to passed, and the pull request is ready to merge.
>
> Finally, the fail-closed case. This pull request declares an invented builder, banana-seven. ReviewRelay cannot identify its model family.
>
> It refuses — fail closed. Real new models declare their family in the trailer. ReviewRelay: because an AI reviewed it is not enough. You need to know which A I did not write it.

## Pronunciation and delivery notes

- **ReviewRelay** — “review-relay” (one word, stress on *re*).
- **L L M / A I** — spelled out so the TTS voice does not mangle the acronyms.
- **Codestral** — “code-stroll”; **Zhipu** — “jee-poo”; **SHA** — let the voice
  say it as a word; emphasis is on *head*, not the hash itself.
- Delivery: start each cue a fraction late rather than early — narration
  must never announce a verdict before it appears on screen (3b, 4b, 5b, 6b,
  7b are the hard sync points). Silence over scrolling (3c, 4c) is intended.
- No end card exists in the cut, so cue 7b carries the closing line over the
  refusal error itself.

## Remaining owner steps

1. Listen to the generated narration pass (`video-final2-voiced.mp4`) end to
   end; flag any mispronunciation before upload.
2. Upload **public** to YouTube (respond to any synthetic-media disclosure
   prompt; add the TTS disclosure line to the description).
3. Verify logged-out playback and that duration shows under 5:00.
4. Paste the YouTube link into the Devpost form and submit by **Dec 20**.

---

## Appendix — earlier takes (reference only)

### v2 shot table (as recorded)

| Time | Shot (segment) | Notes |
|---|---|---|
| 0:00 | Title card: **ReviewRelay — by Ivan Petkov** | 3 s |
| 0:03 | S1 — PR #10, **⋯ → Request cross-family review** → idle modal | 19 s |
| 0:22 | S2 — **How to compare with Rovo** → help panel (posts **no** PR comment) | 17 s |
| 0:40 | S3 — **Run cross-family review** → REQUEST_CHANGES → comments scroll | 53 s |
| 1:33 | S4 — **Run Forge LLM review** → placeholder done screen → comment scroll | 84 s |
| 2:57 | S5 — fix pushed off-camera → **Merge** blocked dialog | 41 s |
| 3:37 | S6 — re-run → APPROVE → **1 of 1 check passed** | 41 s |
| 4:18 | S7 — PR #7 `Built-by: banana-7` → fail-closed refusal. Video ends here | 33 s |

### v1 take (2026-12-15) — `video-final.mp4` (2:44)

Superseded by v2 above. Its narration lines were the basis for cues 0, 1,
3b, 4b, 5a/5b, 6b, and 7b after being re-timed and re-worded for the v2
shots (notably: the Forge button is now labelled **Run Forge LLM review**,
and the Rovo beat is the help-only **How to compare with Rovo** panel).
