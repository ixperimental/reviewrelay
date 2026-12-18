# ReviewRelay demo — voiceover script for the reordered cut

> **Purpose.** Production script for the AI text-to-speech voiceover.
> **Cut order (importance-first, owner decision 2026-12-18):** Rovo
> comparison → Forge LLM pass → unknown-model refusal → the full normal
> flow (request → REQUEST_CHANGES → audit comment → merge gate → re-review
> → APPROVE). The normal flow closes the video because it is the surface
> judges interact with, and it now showcases every relevant part, including
> an extended scroll through the reviewer's audit comment (the GLM
> cross-family verdict, families, served model, head SHA, attempt count).
>
> **Base cut:** `examples/video-reordered-silent.mp4` — 2:35 (155.07 s),
> silent, assembled from the verified tight-cut footage in the new order
> (the audit-comment scroll restored to its full 14.5 s length). The voiced
> cut is produced by mixing the narration cues below at the stated starts.
> Previous cuts (`video-final2-voiced.mp4` 4:51, `video-final2-voiced-tight.mp4`
> 2:46, `video-final2-voiced-final.mp4` 2:34) keep the old shot order and
> wording — superseded, do not upload.
>
> **Honesty note (unchanged from the recording log).** The modal **Run**
> presses show verdicts from runs completed moments earlier (the Forge
> resolver budget is 25 s; live reviewer calls can exceed it, so the verdict
> is pre-warmed server-side and the modal returns the stored result bound to
> the same head). Everything else — comments, inline findings, the merge
> gate, the check flip, and the refusal — is live product behaviour on the
> deployed dev install. The deliberate bug is a disclosed simulation; the
> review and gate mechanics are the real product.

## Production specification

| Item          | Specification                                                                                                                           |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Voice         | neural TTS; rate +0% nominal; per-cue tempo adjusted in mixing, never above ×1.15                                                       |
| Script length | ~340 spoken words across 14 spoken cues + 1 deliberate silent hold, with silent gaps over menu/load/scroll beats                        |
| Mix           | Narration only — no music (avoids unlicensed-audio issues); loudness normalised to −16 LUFS, true-peak ≤ −1 dB                          |
| Captions      | Burned-in or sidecar SRT generated from the cue text below (same wording, cue timings from Table 1)                                     |
| Disclosure    | YouTube description line: “A walkthrough of ReviewRelay’s cross-family pull request review, merge gate, and fail-closed behavior.”      |

**Table 1 — Time-Coded Narration Cues (reordered cut)**

| Cue | Start  | On-screen action at that moment                                                                                           | Narration (verbatim)                                                                                                                                                                                                                                                                         |
| --- | ------ | -------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0   | 0:00   | Title card: **ReviewRelay — by Ivan Petkov**                                                                               | “ReviewRelay. Because a truly independent second opinion is always appreciated.”                                                                                                                                                                                                             |
| 1   | 0:05   | **How to compare with Rovo** panel, steps 1–4 visible                                                                      | “This app is meant as something that complements Rovo, since Rovo does not disclose the exact model family behind its reviews. ReviewRelay records that information for both the builder and the review model. This panel explains the manual steps to compare with a Rovo review.”        |
| 2   | 0:22   | Modal reopened; cursor moves to the second blue button                                                                     | “Next, the separate Forge L L M button. This pass is informational only - it never changes the gate.”                                                                                                                                                                                       |
| 3   | 0:31   | Done screen: **Forge LLM verdict: APPROVE (informational)** — placeholder, API disabled                                    | “Here it is shown as a disclosed placeholder. The Forge L L M API is temporarily disabled for the demo, so no model call was made and nothing was billed. When enabled, its verdict is still informational.”                                                                                 |
| 4   | 0:44   | Long scroll down the activity feed toward the standalone Forge comment                                                     | “The Forge result is posted separately, under its own record. The primary cross-family verdict remains the only one that can satisfy the merge check.”                                                                                                                                       |
| 5   | 0:55   | PR #7 modal loading; description shows `Built-by: banana-7`                                                                | “Next, the unknown model family case. This pull request declares an invented builder, banana-seven. ReviewRelay cannot identify its model family.”                                                                                                                                           |
| 6   | 1:06   | Error screen: `unknown_builder … Refusing review (fail closed)`                                                            | “It refuses. Legitimate new models should declare their family in the trailer.”                                                                                                                                                                                                              |
| 7   | 1:13   | PR #10 opens; `⋯` menu → **Request cross-family review**; modal preview: Codestral (Mistral) → Muse Ember (Meta Muse) · BLOCK | “Now, the main event: the cross-family review that gates the merge. This pull request specifies its builder in the commit trailer, Mistral Code-stral in this case. When anyone requests a cross-family review from this menu, ReviewRelay selects a reviewer from a completely different model family, and the modal changes the policy to blocking merges.” |
| 8   | 1:32   | Idle modal held (silent beat before the run)                                                                               | *(no narration — silence)*                                                                                                                                                                                                                                                                    |
| 9   | 1:39   | Done screen: **Verdict: REQUEST_CHANGES** (Mistral → GLM/Zhipu)                                                            | “It requests changes. The reviewer that actually served was G L M, from Zhipu - a different family from Mistral - and ReviewRelay records it.”                                                                                                                                               |
| 10  | 1:48   | Extended scroll through the audit comment: inline findings, scorecard, families, served model, head SHA, attempt count     | “The comment and inline findings record the bug, both families, the served model, the head SHA, and the attempt count. That is the audit trail.”                                                                                                                                             |
| 11  | 2:02   | PR updated (2 commits shown); still `0 of 1 check passed`                                                                  | “A fix has now been pushed. That creates a new head, so the old verdict no longer counts. Let's try to merge.”                                                                                                                                                                               |
| 12  | 2:11   | **Merge pull request** dialog: “Unable to merge — required pre-merge check did not pass: Cross-family review”              | “Bitbucket refuses. The required Cross-family review check did not pass for this head. No different model family approval, no merge.”                                                                                                                                                        |
| 13  | 2:22   | Idle modal again on the fixed head; banner behind it already shows the check pending                                       | “Now re-run the cross-family review at the new head.”                                                                                                                                                                                                                                        |
| 14  | 2:26   | Done screen: **Verdict: APPROVE**; right rail: **1 of 1 check passed** — video ends 1.5 s after the last word              | “At the new head, it approves. The check flips to passed, and the pull request is ready to merge.”                                                                                                                                                                                           |

## Voiceover-only text (for TTS generation and captions)

> ReviewRelay. Because a truly independent second opinion is always appreciated.
>
> This app is meant as something that complements Rovo, since Rovo does not disclose the exact model family behind its reviews. ReviewRelay records that information for both the builder and the review model. This panel explains the manual steps to compare with a Rovo review.
>
> Next, the separate Forge L L M button. This pass is informational only - it never changes the gate.
>
> Here it is shown as a disclosed placeholder. The Forge L L M API is temporarily disabled for the demo, so no model call was made and nothing was billed. When enabled, its verdict is still informational.
>
> The Forge result is posted separately, under its own record. The primary cross-family verdict remains the only one that can satisfy the merge check.
>
> Next, the unknown model family case. This pull request declares an invented builder, banana-seven. ReviewRelay cannot identify its model family.
>
> It refuses. Legitimate new models should declare their family in the trailer.
>
> Now, the main event: the cross-family review that gates the merge. This pull request specifies its builder in the commit trailer, Mistral Code-stral in this case. When anyone requests a cross-family review from this menu, ReviewRelay selects a reviewer from a completely different model family, and the modal changes the policy to blocking merges.
>
> It requests changes. The reviewer that actually served was G L M, from Zhipu - a different family from Mistral - and ReviewRelay records it.
>
> The comment and inline findings record the bug, both families, the served model, the head SHA, and the attempt count. That is the audit trail.
>
> A fix has now been pushed. That creates a new head, so the old verdict no longer counts. Let's try to merge.
>
> Bitbucket refuses. The required Cross-family review check did not pass for this head. No different model family approval, no merge.
>
> Now re-run the cross-family review at the new head.
>
> At the new head, it approves. The check flips to passed, and the pull request is ready to merge.

## Pronunciation and delivery notes

- **ReviewRelay** — “review-relay” (one word, stress on *re*).
- **L L M** — spelled out so the TTS voice does not mangle the acronym.
- **Codestral** — “code-stroll”; **Zhipu** — “jee-poo”; **SHA** — let the voice
  say it as a word; emphasis is on *head*, not the hash itself.
- Delivery: start each cue a fraction late rather than early — narration
  must never announce a verdict before it appears on screen (cues 3, 9, 12,
  14 are the hard sync points). Silence over scrolling (cue 10) and the
  deliberate hold (cue 8) are intended.
- The video ends on the APPROVE screen with a 1.5 s hold after the last
  word — no end card.

## Remaining owner steps

1. Generate the narration from the voiceover-only text above (one clip per
   cue), mix at the Table 1 start times over
   `examples/video-reordered-silent.mp4`, normalise to −16 LUFS.
2. Add the 1.5 s end hold is already in the cut — verify the last cue
   finishes before 2:33.5.
3. Listen end to end; flag any mispronunciation or jarring join.
4. Upload **public** to YouTube (respond to any synthetic-media disclosure
   prompt; add the TTS disclosure line to the description).
5. Verify logged-out playback and that duration shows under 5:00.
6. Paste the YouTube link into the Devpost form and submit by **Dec 20**.

---

## Appendix — earlier takes (reference only)

### v2 shot order (as originally recorded, superseded)

Title → S1 request+modal → S2 Rovo panel → S3 REQUEST_CHANGES + comment
scroll → S4 Forge LLM placeholder + comment → S5 fix push + merge blocked →
S6 re-run APPROVE → S7 banana-trailer refusal. The reordered cut above
re-uses exactly this footage; only the order, the extended audit-comment
scroll, and three transition lines changed (“Next/Finally/Back to the main
button” → cues 2, 5, 7 above).

### v1 take (2026-12-15) — `video-final.mp4` (2:44)

Superseded. Its narration lines were the basis for several cues after
re-timing and re-wording for the v2 shots.
