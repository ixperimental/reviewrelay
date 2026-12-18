'use strict';

/**
 * ReviewRelay core flow: trailer identity -> reviewer selection ->
 * reviewer call -> verdict storage -> PR comment.
 * Secrets come from Forge app variables; verdicts live in Forge KVS.
 * Fail closed: unknown builder (no Built-by trailer) is refused, never guessed.
 */

const api = require('@forge/api');
const { kvs } = require('@forge/kvs');
// Storage split (2026-12-18 review): @forge/kvs is used ONLY for the review
// lock, which needs its atomic FAIL_IF_EXISTS conditional write that the
// legacy api.storage surface does not offer. All other verdict/policy/
// history reads and writes use api.storage; both APIs hit the same hosted
// Forge KVS, so keys are interchangeable across the two call styles.
// Node-only unit tests have no Forge storage runtime. Keep their lock state
// process-local; deployed Forge invocations always use atomic hosted KVS.
const localReviewLocks = new Map();
const { builderFromCommits, isCrossFamily, normalizeFamily } = require('./trailers');

/** Canonicalise stored family strings (legacy records may hold pre-alias
 * spellings like "claude" or "mistral-ai") so gate comparisons always run
 * on current family IDs. Idempotent for records written by this build. */
function canonicalFamilies(list, fallbackSingular) {
  const raw = Array.isArray(list) && list.length ? list : (fallbackSingular ? [fallbackSingular] : []);
  return [...new Set(raw.map((f) => normalizeFamily(f) || String(f)).filter(Boolean))];
}
const {
  reviewWithFallback, pickReviewer, cleanInline, chunkDiff, aggregateReviews, runReview,
  diffAnchorIndex, resolveDiffAnchor, FORGE_REVIEWER_CANDIDATE,
} = require('./reviewer');
const bb = require('./bitbucket');

const MAX_DIFF_CHARS = 60000; // stay well inside free-model context + request budgets
// Total-diff ceiling (2026-12-18 review): chunking bounds each provider call,
// not the amount fetched or the number of calls. Beyond this size a run
// cannot finish inside the platform timeout anyway, so refuse BEFORE any
// provider spend with a clear error instead of burning the whole budget on
// partial chunks that are then discarded.
const MAX_DIFF_TOTAL_CHARS = 2000000;
const VERDICT_TTL_MS = 24 * 60 * 60 * 1000; // a verdict older than this does not pass the gate (block mode)

/**
 * Freshness for stored verdicts: age within [0, TTL]. The lower bound
 * matters — a future-dated record has negative age, which is trivially
 * `<= TTL`, so without it a mis-dated (or tampered) verdict dated years
 * ahead would satisfy the gate/cache forever instead of expiring.
 */
function isFreshVerdict(createdAt, nowMs) {
  const t = new Date(createdAt).getTime();
  if (!Number.isFinite(t)) return false;
  const ageMs = (nowMs == null ? Date.now() : nowMs) - t;
  return ageMs >= 0 && ageMs <= VERDICT_TTL_MS;
}

// Tail reserve (H-2, 2026-12-17 review): seconds held back from the run
// deadline for the post-review comment + KVS writes inside the caller's
// platform timeout (resolver 25s / webtrigger+action 55s). The deadline
// itself is anchored at FUNCTION ENTRY (runDeadlineMs), not at post-diff
// fetch time — identity resolution + commit walks + diff fetch can consume
// seconds, and a relative post-fetch budget let the reviewer run into the
// platform cap with the comment/store still pending.
const RUN_TAIL_RESERVE_MS = 4000;
const FORGE_TAIL_RESERVE_MS = 2000;

const POLICY_MODES = ['block', 'warn', 'off'];
const DEFAULT_POLICY_MODE = 'block';

/** Policy mode for a repo: explicit override, else env, else default block. */
function resolvePolicyMode(explicit) {
  const pick = (v) => {
    const m = String(v || '').trim().toLowerCase();
    return POLICY_MODES.includes(m) ? m : null;
  };
  return pick(explicit) || pick(process.env.REVIEWRELAY_POLICY) || DEFAULT_POLICY_MODE;
}

// Workspace-independent keys: PR-action context supplies repo UUID but no
// workspace UUID, and slug-vs-UUID key divergence previously split storage.
// Repo UUIDs are globally unique, so they alone namespace verdicts/policies.
function policyKey(_workspaceUuid, repoUuid) {
  return `policy:${bb.unwrap(repoUuid)}`;
}

function verdictKey(_workspaceUuid, repoUuid, prId) {
  return `verdict:${bb.unwrap(repoUuid)}:${prId}`;
}

/** Append-only attempt history (slim entries, capped) — the verdict key above
 * always holds the LATEST attempt for gate compatibility; history proves how
 * many attempts a head SHA took (anti review-shopping audit, owner 2026-12-15). */
function historyKey(_workspaceUuid, repoUuid, prId) {
  return `verdict-history:${bb.unwrap(repoUuid)}:${prId}`;
}
const MAX_ATTEMPTS_PER_SHA = 3;
const HISTORY_CAP = 20;

/** Attempts already made for one head SHA; a pre-history verdict counts as 1. */
function countAttemptsForSha(history, headSha, existingVerdict) {
  if (!headSha) return 0;
  const entries = Array.isArray(history) ? history.filter((h) => h && h.headSha === headSha) : [];
  if (entries.length) return entries.length;
  if (existingVerdict && existingVerdict.headSha === headSha
    && (existingVerdict.verdict === 'APPROVE' || existingVerdict.verdict === 'REQUEST_CHANGES')) {
    return 1; // legacy record written before attempt history existed
  }
  return 0;
}

/** Return a new capped history array with `entry` appended (oldest dropped). */
function appendAttempt(history, entry) {
  const list = Array.isArray(history) ? history.slice() : [];
  list.push(entry);
  return list.slice(-HISTORY_CAP);
}

/**
 * Per-head-SHA attempt counters (authoritative cap source). Keeping these
 * per SHA — instead of relying on the capped audit history — means a
 * revisited head never regains attempts after history pruning, and legacy
 * records without the counter still seed from history/existing verdict.
 */
function attemptKey(_workspaceUuid, repoUuid, prId, headSha) {
  return `verdict-attempts:${bb.unwrap(repoUuid)}:${prId}:${headSha}`;
}
function forgeAttemptKey(_workspaceUuid, repoUuid, prId, headSha) {
  return `forge-attempts:${bb.unwrap(repoUuid)}:${prId}:${headSha}`;
}
function storedAttemptCount(v) {
  const n = Number(v && typeof v === 'object' ? v.attempts : v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}
async function getAttemptsForSha(workspaceUuid, repoUuid, prId, headSha, existingVerdict, history) {
  if (!headSha) return 0;
  const stored = storedAttemptCount(await api.storage.get(attemptKey(workspaceUuid, repoUuid, prId, headSha)));
  if (stored > 0) return stored;
  const fromHistory = countAttemptsForSha(history || [], headSha, existingVerdict);
  const fromRecord = existingVerdict && existingVerdict.headSha === headSha
    ? storedAttemptCount(existingVerdict.attempts)
    : 0;
  return Math.max(fromHistory, fromRecord);
}
async function getForgeAttemptsForSha(workspaceUuid, repoUuid, prId, headSha, existing) {
  if (!headSha) return 0;
  const stored = storedAttemptCount(await api.storage.get(forgeAttemptKey(workspaceUuid, repoUuid, prId, headSha)));
  if (stored > 0) return stored;
  return existing && existing.headSha === headSha ? (storedAttemptCount(existing.attempts) || 1) : 0;
}

/**
 * Consume one attempt at run START (2026-12-18 review): the per-head cap
 * must bound provider spend, not only stored verdicts. Previously the
 * counter moved only after a successful store, so repeated timed-out or
 * failed runs (e.g. oversize diffs dying mid-chunks) burned quota forever
 * without ever approaching the cap. Best-effort like the post-store write:
 * a storage failure must not break the review itself (the audit history
 * append remains as a secondary record on success).
 */
async function consumeAttempt(key, headSha, attempts) {
  if (!headSha) return;
  try {
    await api.storage.set(key, { headSha, attempts, updatedAt: new Date().toISOString() });
  } catch { /* best-effort: see above */ }
}

function diffTooLargeError(chars) {
  const err = new Error(
    `Diff is too large to review (${chars} chars; limit ${MAX_DIFF_TOTAL_CHARS}). Split the PR into smaller changes so every chunk can be reviewed within the run budget.`
  );
  err.code = 'diff_too_large';
  err.status = 413;
  return err;
}

// Atomic in-flight review lease: FAIL_IF_EXISTS makes acquisition a single
// conditional KVS write, so concurrent runs cannot both own the same lease.
// Crashed runs expire after the TTL.
const REVIEW_LOCK_TTL_MS = 120000;
function reviewLockKey(_workspaceUuid, repoUuid, prId, headSha, kind = 'primary') {
  return `review-lock-v2:${bb.unwrap(repoUuid)}:${prId}:${kind}:${headSha || 'nohead'}`;
}
// Lock backend selection (2026-12-18 review): prefer the atomic hosted-KVS
// lease. The previous heuristic trusted `global.__forge_fetch__` alone — if
// a runtime ever lacked that global, locks silently degraded to
// process-local (per-instance) with no signal. Now: try KVS unless the
// backend is already known-local; on a non-409 KVS failure when the Forge
// fetch global is absent, fall back to process-local for this process and
// remember it. When the global IS present (normal Forge runtime), KVS
// errors still throw, exactly as before.
let lockBackend = null; // null (undecided) | 'kvs' | 'local'
function forgeFetchAvailable() {
  return typeof global.__forge_fetch__ === 'function';
}
async function acquireReviewLock(workspaceUuid, repoUuid, prId, headSha, kind = 'primary') {
  if (!headSha) return { acquired: true, key: null, token: null };
  const key = reviewLockKey(workspaceUuid, repoUuid, prId, headSha, kind);
  const now = Date.now();
  const token = `${now}-${Math.random().toString(36).slice(2)}`;
  const localAcquire = () => {
    const current = localReviewLocks.get(key);
    if (current && current.expiresAt > now) return { acquired: false, key, token: null, backend: 'local' };
    localReviewLocks.set(key, { token, expiresAt: now + REVIEW_LOCK_TTL_MS });
    return { acquired: true, key, token, backend: 'local' };
  };
  if (lockBackend === 'local') return localAcquire();
  try {
    await kvs.set(key, { token, createdAt: new Date(now).toISOString() }, {
      keyPolicy: 'FAIL_IF_EXISTS',
      ttl: { unit: 'SECONDS', value: Math.ceil(REVIEW_LOCK_TTL_MS / 1000) },
    });
    lockBackend = 'kvs';
    return { acquired: true, key, token, backend: 'kvs' };
  } catch (e) {
    if (e && e.responseDetails && e.responseDetails.status === 409) {
      lockBackend = 'kvs';
      return { acquired: false, key, token: null, backend: 'kvs' };
    }
    if (!forgeFetchAvailable()) {
      // No Forge egress global in this process (unit tests, or a runtime
      // shape we did not expect): process-local lease is the safe fallback.
      lockBackend = 'local';
      return localAcquire();
    }
    throw e;
  }
}
async function releaseReviewLock(lock) {
  if (!lock || !lock.acquired || !lock.key) return;
  try {
    if (lock.backend === 'local' || lockBackend === 'local') {
      const current = localReviewLocks.get(lock.key);
      if (current && current.token === lock.token) localReviewLocks.delete(lock.key);
      return;
    }
    const current = await kvs.get(lock.key);
    if (current && current.token === lock.token) {
      await kvs.delete(lock.key);
    }
  } catch { /* lease expires on its own */ }
}
function reviewInProgressError(prId, headSha, kind) {
  const err = new Error(
    `A ${kind === 'forge' ? 'Forge LLM' : 'cross-family'} review is already in progress for PR ${prId} head ${headSha ? headSha.slice(0, 12) : '(unknown)'}; retry after it completes`
  );
  err.code = 'review_in_progress';
  err.status = 409;
  return err;
}
function attemptLimitError(headSha) {
  const err = new Error(
    `Attempt limit (${MAX_ATTEMPTS_PER_SHA}) reached for head ${headSha ? headSha.slice(0, 12) : '(unknown)'}; push a new commit for a fresh review budget`
  );
  err.code = 'attempt_limit_reached';
  err.status = 429;
  return err;
}

/**
 * Pure gate decision (unit-testable without Forge runtime).
 * Rules:
 *  - off: always pass.
 *  - warn: never block; message explains what block mode would require.
 *  - block + no AI trailer (human-authored): pass as not-applicable.
 *  - block + AI trailer: require fresh (<TTL), head-SHA-matching, cross-family APPROVE.
 *    Any other stored verdict (REQUEST_CHANGES, UNKNOWN, missing) blocks.
 * Legacy verdicts without headSha: treated as stale in block mode (fail closed),
 * so pre-upgrade records must be re-reviewed — intentional.
 */
function evaluateGate({ record, forgeRecord, currentHeadSha, hasAiTrailer, builderFamilyKnown, policyMode, nowMs }) {
  const mode = resolvePolicyMode(policyMode);
  if (mode === 'off') {
    return { success: true, applicable: false, message: 'ReviewRelay policy is OFF for this repository.' };
  }
  if (!hasAiTrailer) {
    return { success: true, applicable: false, message: 'ReviewRelay not applicable: no Built-by AI trailer (human-authored PR, explicit exemption).' };
  }
  // Trailer present but family unidentifiable (unknown model without an
  // explicit `(family: x)` declaration): declared-AI PR, fail closed.
  if (builderFamilyKnown === false) {
    const msg = 'Built-by trailer present but its model family is unknown. Use a known model name or declare `(family: <name>)` in the trailer.';
    return mode === 'warn'
      ? { success: true, applicable: true, message: `WARN (not blocking): ${msg}` }
      : { success: false, applicable: true, message: msg };
  }
  if (!record) {
    // Forge LLM pass fallback (owner decision 2026-12-18): a real, fresh,
    // head-matching cross-family Forge APPROVE gates in block mode even
    // with no primary review yet.
    if (mode === 'block' && forgePassSatisfiesGate(forgeRecord, currentHeadSha, nowMs)) {
      return { success: true, applicable: true, message: `Cross-family review approved by ${forgeRecord.reviewerModel} (Forge LLM pass).` };
    }
    return mode === 'warn'
      ? { success: true, applicable: true, message: 'No cross-family review yet (warn mode: merge allowed). Run "Request cross-family review".' }
      : { success: false, applicable: true, message: 'No cross-family review yet. Use the PR menu: "Request cross-family review".' };
  }
  const fresh = isFreshVerdict(record.createdAt, nowMs);
  const shaMatches = Boolean(record.headSha) && Boolean(currentHeadSha) && record.headSha === currentHeadSha;
  // Cross-family = reviewer differs from EVERY builder family on the PR
  // (legacy records only carry the dominant builderFamily).
  const recordBuilderFamilies = canonicalFamilies(record.builderFamilies, record.builderFamily);
  // Every reviewer family that touched this PR (chunked reviews can span
  // families on fallthrough) must differ from every builder family.
  const recordReviewerFamilies = canonicalFamilies(record.reviewerFamilies, record.reviewerFamily);
  const crossFamily = Boolean(
    recordReviewerFamilies.length && recordBuilderFamilies.length
    && recordReviewerFamilies.every((f) => !recordBuilderFamilies.includes(f))
  );

  let problem = null;
  if (!fresh) problem = 'Cross-family review is stale (>24h). Re-run "Request cross-family review".';
  else if (!shaMatches) problem = 'Cross-family review is for an older head commit. Re-run "Request cross-family review" for the latest code.';
  else if (!crossFamily) problem = 'Stored verdict is not cross-family (missing or same builder/reviewer family). Re-run the review.';
  else if (record.diffTruncated || record.diffComplete === false) problem = 'Cross-family review did not cover the full diff (truncated/incomplete review). Re-run "Request cross-family review" after deploying the chunked-review build.';
  // Defence in depth: a placeholder (Forge-disabled) verdict must NEVER
  // satisfy the gate, even if one is somehow stored as a primary record.
  else if (record.placeholder) problem = 'Stored verdict is a Forge LLM placeholder (no model call was made) and cannot pass the cross-family gate. Re-run "Request cross-family review".';
  else if (record.verdict === 'REQUEST_CHANGES') problem = `Cross-family review requested changes by ${record.reviewerModel}. See PR comments.`;
  else if (record.verdict !== 'APPROVE') problem = `Cross-family review verdict is ${record.verdict || 'missing'} (not APPROVE) by ${record.reviewerModel}. Re-run the review.`;

  if (!problem) {
    return { success: true, applicable: true, message: `Cross-family review approved by ${record.reviewerModel}.` };
  }

  // Forge LLM pass fallback (owner decision 2026-12-18): the pass is pinned
  // Claude, so when the builder is NOT Claude-family its real APPROVE is
  // genuinely cross-family and satisfies the same contract as the primary
  // review. Block mode only — in warn mode the primary decision passes.
  if (mode === 'block' && forgePassSatisfiesGate(forgeRecord, currentHeadSha, nowMs)) {
    return {
      success: true,
      applicable: true,
      message: `Cross-family review approved by ${forgeRecord.reviewerModel} (Forge LLM pass).`,
    };
  }

  return mode === 'warn'
    ? { success: true, applicable: true, message: `WARN (not blocking): ${problem}` }
    : { success: false, applicable: true, message: problem };
}

/**
 * Forge LLM pass as a gate satisfier (owner decision 2026-12-18): the pass
 * is pinned Claude, so when the builder is NOT Claude-family its real
 * (non-placeholder) APPROVE is genuinely cross-family and must satisfy the
 * same contract as the primary review — fresh, matching the current head,
 * full-diff coverage. Placeholders (Forge-disabled runs) never qualify.
 */
function forgePassSatisfiesGate(forgeRecord, currentHeadSha, nowMs) {
  if (!forgeRecord || forgeRecord.verdict !== 'APPROVE' || forgeRecord.placeholder) return false;
  const fresh = isFreshVerdict(forgeRecord.createdAt, nowMs);
  const shaMatches = Boolean(forgeRecord.headSha) && Boolean(currentHeadSha) && forgeRecord.headSha === currentHeadSha;
  const builderFamilies = canonicalFamilies(forgeRecord.builderFamilies, forgeRecord.builderFamily);
  const reviewerFamilies = canonicalFamilies(forgeRecord.reviewerFamilies, forgeRecord.reviewerFamily);
  const crossFamily = Boolean(
    reviewerFamilies.length && builderFamilies.length
    && reviewerFamilies.every((f) => !builderFamilies.includes(f))
  );
  const complete = !forgeRecord.diffTruncated && forgeRecord.diffComplete !== false;
  return fresh && shaMatches && crossFamily && complete;
}

/**
 * Primary-mode preservation: carry forward a previous forgeReview ONLY when
 * it belongs to the same head SHA (a stale head's Forge verdict must never
 * be attributed to the new head's record).
 */
function preservedForgeReview(existingVerdict, headSha) {
  if (!existingVerdict || !headSha || existingVerdict.headSha !== headSha) return null;
  return existingVerdict.forgeReview || null;
}

async function getApiKeys() {
  return {
    openrouter: process.env.OPENROUTER_API_KEY || null,
    mistral: process.env.MISTRAL_API_KEY || null,
  };
}

/**
 * Shared identity prelude for runCrossReview + runForgeOnly: resolve the
 * repo, read PR commits, parse Built-by trailers (fail closed on unknown
 * builder family / any unidentifiable trailer). Callers must have already
 * rejected a missing workspaceUuid (see runCrossReview).
 */
async function loadPrIdentity({ workspaceUuid, repoUuid, prId, client }) {
  const resolved = await bb.resolveRepo(workspaceUuid, repoUuid, prId, client);
  const pr = resolved.pr;
  const wsSeg = resolved.workspaceSlug;
  const repoSeg = resolved.repoSlug;
  const canonicalRepoUuid = resolved.repoUuid || bb.unwrap(repoUuid);
  const commits = await bb.listPullRequestCommits(wsSeg, repoSeg, prId, 100, client);
  const identity = builderFromCommits(commits);
  if (!identity.builderFamily || identity.hasUnknownBuilder) {
    const unknownName = identity.unknownBuilder || identity.builder;
    const err = new Error(unknownName
      ? `Unknown builder family: trailer "${unknownName}" matches no known model family; declare (family: <name>) in the Built-by trailer. Refusing review (fail closed)`
      : 'Unknown builder: no Built-by trailer found in PR commits; refusing review (fail closed)');
    err.code = 'unknown_builder';
    throw err;
  }
  // Reviewer must differ from EVERY builder family present in the PR.
  const builderFamilies = Array.isArray(identity.builderFamilies) && identity.builderFamilies.length
    ? identity.builderFamilies
    : [identity.builderFamily];
  const headSha = bb.prHeadSha(pr) || (commits[0] && commits[0].hash) || null;
  return { pr, wsSeg, repoSeg, canonicalRepoUuid, commits, identity, builderFamilies, headSha };
}

/** Forge-only verdict storage key (separate from the gate verdict key). */
function forgeVerdictKey(_workspaceUuid, repoUuid, prId) {
  return `forge-verdict:${bb.unwrap(repoUuid)}:${prId}`;
}

async function getForgeVerdict(workspaceUuid, repoUuid, prId) {
  return api.storage.get(forgeVerdictKey(workspaceUuid, repoUuid, prId));
}

/**
 * Pass 2 — Forge LLM second opinion (owner decision 2026-12-15, revised
 * 2026-12-18): inside a combined run it never alters the primary verdict
 * or record fields (failures/timeouts are disclosed in the scorecard and
 * the primary verdict stands). Its STANDALONE record (runForgeOnly) is a
 * different matter: a real, fresh, head-matching cross-family Forge
 * APPROVE satisfies the merge gate for non-Claude builders (see
 * forgePassSatisfiesGate); placeholders never do. Skipped when any
 * builder family is Anthropic Claude (Forge LLMs catalog is Claude-only
 * — same-family). If the primary pass itself fell through to the Forge
 * candidate, its result is reused instead of paying for a duplicate call.
 */
async function runForgePass({ chunks, builder, builderFamilies, primaryReview, deadlineMs, forgeChat }) {
  if ((builderFamilies || []).includes(FORGE_REVIEWER_CANDIDATE.family)) {
    return {
      skipped: true,
      reason: 'Builder family is Anthropic Claude — Forge LLMs catalog is Claude-only, so a same-family Forge pass is skipped',
    };
  }
  if (primaryReview && primaryReview.provider === 'forge') {
    return {
      verdict: primaryReview.verdict,
      summary: primaryReview.summary || '',
      findings: primaryReview.findings || [],
      risks: primaryReview.risks || [],
      markdown: primaryReview.markdown,
      reviewerModel: primaryReview.actualModel || primaryReview.model,
      reviewerFamily: primaryReview.family,
      requestId: primaryReview.requestId || null,
      usage: primaryReview.usage || null,
      reused: true,
      placeholder: Boolean(primaryReview.placeholder),
    };
  }
  try {
    const reviews = [];
    for (let i = 0; i < chunks.length; i += 1) {
      const remainingMs = deadlineMs ? deadlineMs - Date.now() : undefined;
      if (deadlineMs && remainingMs <= 1000) {
        const err = new Error(`Forge pass timeout budget exhausted before chunk ${i + 1}/${chunks.length}; Forge review incomplete`);
        err.code = 'timeout';
        err.status = 503;
        throw err;
      }
      const chunkHeader = chunks.length > 1
        ? `[ReviewRelay chunk ${i + 1}/${chunks.length} (file(s): ${chunks[i].files.join(', ') || 'unknown'})]\n`
        : '';
      reviews.push(await runReview({
        reviewer: FORGE_REVIEWER_CANDIDATE,
        forgeChat,
        diff: chunkHeader + chunks[i].text,
        builder,
        timeoutMs: remainingMs,
      }));
    }
    const agg = aggregateReviews(reviews);
    return {
      verdict: agg.verdict,
      summary: agg.summary || '',
      findings: agg.findings || [],
      risks: agg.risks || [],
      markdown: agg.markdown,
      reviewerModel: agg.actualModel || agg.model,
      reviewerFamily: agg.family,
      requestId: agg.requestId || null,
      usage: agg.usage || null,
      placeholder: Boolean(agg.placeholder),
    };
  } catch (e) {
    return { error: `${(e && e.code) || 'error'}: ${(e && e.message) || e}`.slice(0, 300) };
  }
}

/** Scorecard section for pass 2 (Forge LLM, informational). */
function renderForgePassSection(forgePass) {
  const lines = ['## Pass 2 of 3 — Forge LLM review (Claude — cross-family for non-Claude builders)', ''];
  if (!forgePass) {
    lines.push('- Not run.');
  } else if (forgePass.skipped) {
    lines.push(`Skipped: ${cleanInline(forgePass.reason, 300)}`);
  } else if (forgePass.error) {
    lines.push(`Forge review unavailable (primary verdict unaffected): ${cleanInline(forgePass.error, 300)}`);
  } else {
    if (forgePass.placeholder) lines.push('**Forge LLM placeholder review — API disabled by owner; no model call was made or billed.**', '');
    lines.push(forgePass.markdown || '');
  }
  return lines;
}

/** Scorecard section for pass 3: Rovo’s own reviewer is manual-only (no API
 * exists to invoke or read it from a Forge app — see JUDGE-RUNBOOK). */
function renderRovoPassSection() {
  return [
    '## Pass 3 of 3 — Rovo Code Reviewer (manual)',
    '',
    'Not run by ReviewRelay. The PR author can run Rovo’s own Code Reviewer from the Code Reviewer panel on this PR (a Jira admin must first enable it under Rovo Dev → Settings → Bitbucket repositories; runs consume Rovo credits). Compare its verdict with passes 1–2 above.',
  ];
}

/**
 * Standalone Forge-only run (modal "Run Forge LLM review" button):
 * executes ONLY pass 2, stores it under its own key, posts its own
 * comment. Never reads or writes the primary gate verdict record (its
 * own record can satisfy the gate — see forgePassSatisfiesGate).
 * Attempt-capped per head SHA (MAX_ATTEMPTS_PER_SHA) like the primary path.
 */
async function runForgeOnly({ workspaceUuid, repoUuid, prId, force = false, timeoutMs, bitbucketClient, forgeChat }) {
  // Absolute deadline anchored at function entry (H-2) — same rationale as
  // runCrossReview: pre-review work must not consume the comment/store tail.
  const runDeadlineMs = Number.isFinite(timeoutMs) && timeoutMs > 0
    ? Date.now() + timeoutMs
    : null;
  if (!repoUuid || !prId) {
    const err = new Error(`Missing repo/PR context (repoUuid=${repoUuid}, prId=${prId})`);
    err.code = 'missing_context';
    throw err;
  }
  if (!workspaceUuid) {
    const err = new Error(
      'Could not determine workspace UUID for this PR from module context; refusing to call Bitbucket with a null workspace'
    );
    err.code = 'missing_workspace';
    throw err;
  }
  const {
    pr, wsSeg, repoSeg, canonicalRepoUuid, identity, builderFamilies, headSha,
  } = await loadPrIdentity({ workspaceUuid, repoUuid, prId, client: bitbucketClient });

  if (builderFamilies.includes(FORGE_REVIEWER_CANDIDATE.family)) {
    return {
      skipped: true,
      reason: 'Builder family is Anthropic Claude — Forge LLMs catalog is Claude-only, so a same-family Forge pass is skipped',
      prId,
      headSha,
      builder: identity.builder,
      builderFamilies,
      verdict: null,
    };
  }

  const existing = headSha ? await getForgeVerdict(wsSeg, canonicalRepoUuid, prId) : null;
  const priorAttempts = headSha
    ? await getForgeAttemptsForSha(wsSeg, canonicalRepoUuid, prId, headSha, existing)
    : 0;
  if (existing && headSha && existing.headSha === headSha && !force) {
    if (isFreshVerdict(existing.createdAt)) {
      return { ...existing, cached: true, attempts: Math.max(priorAttempts, 1) };
    }
  }
  // Cap applies to every new run for this head (force, stale or legacy) —
  // staleness never unlocks extra attempts. Return the stored verdict only
  // when it belongs to this head; a different head's verdict is not ours.
  if (headSha && priorAttempts >= MAX_ATTEMPTS_PER_SHA) {
    if (existing && existing.headSha === headSha) {
      return { ...existing, cached: true, attemptLimitReached: true, attempts: priorAttempts };
    }
    throw attemptLimitError(headSha);
  }

  const lock = await acquireReviewLock(wsSeg, canonicalRepoUuid, prId, headSha, 'forge');
  if (!lock.acquired) throw reviewInProgressError(prId, headSha, 'forge');
  try {
  const diffRaw = await bb.getPullRequestDiff(wsSeg, repoSeg, prId, bitbucketClient);
  // (2026-12-18 review) An empty diff has nothing to review: fail closed with
  // a clear error instead of spending an LLM call on an empty chunk (an
  // LLM-free synthetic verdict could never pass the gate anyway — it would
  // carry no reviewer family).
  if (!String(diffRaw).trim()) {
    const err = new Error('Nothing to review: the PR diff is empty (no changes between source and destination).');
    err.code = 'empty_diff';
    err.status = 400;
    throw err;
  }
  if (String(diffRaw).length > MAX_DIFF_TOTAL_CHARS) throw diffTooLargeError(String(diffRaw).length);
  // Consume the attempt BEFORE spending provider calls (see consumeAttempt).
  await consumeAttempt(forgeAttemptKey(wsSeg, canonicalRepoUuid, prId, headSha), headSha, priorAttempts + 1);
  const chunks = chunkDiff(String(diffRaw), MAX_DIFF_CHARS);
  const deadlineMs = runDeadlineMs ? runDeadlineMs - FORGE_TAIL_RESERVE_MS : null;
  const reviews = [];
  for (let i = 0; i < chunks.length; i += 1) {
    const remainingMs = deadlineMs ? deadlineMs - Date.now() : undefined;
    if (deadlineMs && remainingMs <= 1000) {
      const err = new Error(`Forge review timeout budget exhausted before chunk ${i + 1}/${chunks.length}; review incomplete, no verdict stored`);
      err.code = 'timeout';
      err.status = 503;
      throw err;
    }
    const chunkHeader = chunks.length > 1
      ? `[ReviewRelay chunk ${i + 1}/${chunks.length} (file(s): ${chunks[i].files.join(', ') || 'unknown'})]\n`
      : '';
    reviews.push(await runReview({
      reviewer: FORGE_REVIEWER_CANDIDATE,
      forgeChat,
      diff: chunkHeader + chunks[i].text,
      builder: identity.builder,
      timeoutMs: remainingMs,
    }));
  }
  const agg = aggregateReviews(reviews);
  const record = {
    prId,
    title: (pr && pr.title) || null,
    headSha,
    builder: identity.builder,
    builderFamily: identity.builderFamily,
    builderFamilies,
    verdict: agg.verdict,
    summary: agg.summary || '',
    findings: agg.findings || [],
    risks: agg.risks || [],
    reviewerModel: agg.actualModel || agg.model,
    reviewerFamily: agg.family,
    reviewerProvider: 'forge',
    reviewerRequestId: agg.requestId || null,
    usage: agg.usage || null,
    placeholder: Boolean(agg.placeholder),
    diffChunks: chunks.length,
    attempts: headSha ? priorAttempts + 1 : 1,
    createdAt: new Date().toISOString(),
  };
  const builderDisplay = cleanInline(identity.builder, 200);
  const familiesDisplay = builderFamilies.map((f) => cleanInline(f, 200)).join(', ');
  const comment = [
    '## ReviewRelay — Forge LLM review (pass 2)',
    '',
    `- **Builder:** ${builderDisplay} (${familiesDisplay})`,
    `- **Reviewer:** ${cleanInline(record.reviewerModel, 300)} (${FORGE_REVIEWER_CANDIDATE.family}) via forge`
      + (record.reviewerRequestId ? ` · request ${cleanInline(record.reviewerRequestId, 200)}` : ''),
    `- **Head:** ${headSha ? headSha.slice(0, 12) : '(unknown)'}`,
    ...(chunks.length > 1 ? [`- **Diff:** reviewed in full in ${chunks.length} chunk(s) (${String(diffRaw).length} chars)`] : []),
    ...(headSha ? [`- **Attempts:** ${record.attempts}/${MAX_ATTEMPTS_PER_SHA} for this head`] : []),
    `- **Verdict:** ${agg.verdict} (${agg.placeholder ? 'placeholder — cannot gate' : 'gates the merge when the builder is not Claude-family'})`,
    ...(agg.placeholder ? ['- **Forge LLM placeholder review** — API disabled by owner; no model call was made or billed.'] : []),
    '',
    agg.markdown,
  ].join('\n');
  // Comment FIRST, then store (same ordering invariant as the primary path).
  await bb.postPullRequestComment(wsSeg, repoSeg, prId, comment, bitbucketClient);
  if (headSha) {
    await api.storage.set(forgeAttemptKey(wsSeg, canonicalRepoUuid, prId, headSha), {
      headSha,
      attempts: record.attempts,
      updatedAt: record.createdAt,
    });
  }
  await api.storage.set(forgeVerdictKey(wsSeg, canonicalRepoUuid, prId), record);
  return record;
  } finally {
    await releaseReviewLock(lock);
  }
}

async function runCrossReview({ workspaceUuid, repoUuid, prId, force = false, timeoutMs, bitbucketClient, forgeChat, mode = 'combined' }) {
  // Absolute run deadline anchored at FUNCTION ENTRY (H-2): every downstream
  // budget (chunk reviews, Forge pass) derives from this, so pre-review work
  // cannot eat into the comment/store tail.
  const runDeadlineMs = Number.isFinite(timeoutMs) && timeoutMs > 0
    ? Date.now() + timeoutMs
    : null;
  if (!repoUuid || !prId) {
    const err = new Error(`Missing repo/PR context (repoUuid=${repoUuid}, prId=${prId})`);
    err.code = 'missing_context';
    throw err;
  }
  // Sequential on purpose: first failure surfaces immediately (no hanging
  // Promise.all), which keeps the modal responsive with a real error.
  //
  // Workspace resolution: the context usually supplies the workspace UUID.
  // If it does not, we must NOT call Bitbucket with a null workspace (that
  // call can hang). Instead, fail fast with a diagnosable error; the resolver
  // logs the raw context keys for the next debugging round.
  if (!workspaceUuid) {
    const err = new Error(
      'Could not determine workspace UUID for this PR from module context; refusing to call Bitbucket with a null workspace'
    );
    err.code = 'missing_workspace';
    throw err;
  }

  // Resolve caller identifiers (slugs and/or UUIDs in any bracing) to the
  // canonical slug pair Bitbucket accepts. Modal path sends slug + unbraced
  // repo UUID (404-verified); webtrigger path sends slug/slug (200-verified).
  // resolveRepo tries proven forms first, braced-UUID forms next.
  const {
    pr, wsSeg, repoSeg, canonicalRepoUuid, identity, builderFamilies, headSha,
  } = await loadPrIdentity({ workspaceUuid, repoUuid, prId, client: bitbucketClient });

  // Dedupe (owner decision 2026-12-14): a fresh verdict already stored for
  // this exact head is returned as-is — no reviewer call, no duplicate PR
  // comment/quota burn. force=true deliberately bypasses (MCP/webtrigger),
  // but only up to MAX_ATTEMPTS_PER_SHA attempts per head (owner decision
  // 2026-12-15, anti review-shopping): beyond the cap the stored verdict
  // is returned with attemptLimitReached instead of burning more quota.
  const existingVerdict = headSha ? await getStoredVerdict(wsSeg, canonicalRepoUuid, prId) : null;
  const history = headSha ? await getVerdictHistory(wsSeg, canonicalRepoUuid, prId) : [];
  // Authoritative per-head counter (survives the HISTORY_CAP prune); legacy
  // records with only history / an attempts field seed from those.
  const priorAttempts = headSha
    ? await getAttemptsForSha(wsSeg, canonicalRepoUuid, prId, headSha, existingVerdict, history)
    : 0;
  if (headSha && existingVerdict && existingVerdict.headSha === headSha && !force) {
    const fresh = isFreshVerdict(existingVerdict.createdAt);
    const existingFamilies = canonicalFamilies(existingVerdict.builderFamilies, existingVerdict.builderFamily);
    const existingReviewers = canonicalFamilies(existingVerdict.reviewerFamilies, existingVerdict.reviewerFamily);
    const crossFromAll = existingReviewers.length > 0
      && existingReviewers.every((f) => builderFamilies.every((b) => b !== f));
    const sameBuilders = existingFamilies.length === builderFamilies.length && builderFamilies.every((f) => existingFamilies.includes(f));
    // Only GATE-ELIGIBLE records may be served from cache: a legacy
    // truncated record (or a placeholder, or an incomplete-coverage record)
    // blocks the gate by design — serving it as the cached verdict would
    // make every non-force re-run (the modal) return the same blocking
    // record forever, with no way to obtain a fresh review at this head.
    // Such records fall through to a real re-review (attempt-cap bound).
    const gateEligible = !existingVerdict.placeholder
      && !existingVerdict.diffTruncated
      && existingVerdict.diffComplete !== false;
    if (fresh && gateEligible && sameBuilders && crossFromAll && (existingVerdict.verdict === 'APPROVE' || existingVerdict.verdict === 'REQUEST_CHANGES')) {
      return { ...existingVerdict, cached: true, attempts: Math.max(priorAttempts, 1) };
    }
  }
  // The cap applies to EVERY new run for this head — force, stale cache, or
  // dedupe-invalid records alike. Staleness never unlocks extra attempts.
  // Return the stored verdict only when it belongs to this head; a verdict
  // for a different head must not be presented as this head's.
  if (headSha && priorAttempts >= MAX_ATTEMPTS_PER_SHA) {
    if (existingVerdict && existingVerdict.headSha === headSha) {
      return { ...existingVerdict, cached: true, attemptLimitReached: true, attempts: priorAttempts };
    }
    throw attemptLimitError(headSha);
  }

  const reviewer = pickReviewer(builderFamilies, undefined, { apiKeys: await getApiKeys(), forgeChat });
  if (!reviewer) {
    const err = new Error(`No reviewer family available (builder families: ${builderFamilies.join(', ')})`);
    err.code = 'no_reviewer';
    throw err;
  }
  if (!isCrossFamily(identity.builderFamily, reviewer.family) || builderFamilies.includes(reviewer.family)) {
    const err = new Error('Same-family review refused');
    err.code = 'same_family';
    throw err;
  }

  // In-flight lease: a concurrent run for the same PR/head is refused with
  // 409 instead of issuing duplicate billed provider calls. Released in
  // finally below (normal return or failure); stale leases expire by TTL.
  const lock = await acquireReviewLock(wsSeg, canonicalRepoUuid, prId, headSha, 'primary');
  if (!lock.acquired) throw reviewInProgressError(prId, headSha, 'primary');
  try {

  const diffRaw = await bb.getPullRequestDiff(wsSeg, repoSeg, prId, bitbucketClient);

  const apiKeys = await getApiKeys();
  // No early missing-key throw: reviewWithFallback skips keyless candidates
  // and the Forge LLMs candidate needs no provider key (usage billed to the
  // app developer), so a keyless deployment still reviews via Forge.

  // Reserve the tail (comment + up to 5 inline comments + 3 KVS writes) from
  // the FUNCTION-ENTRY deadline (H-2): slow identity/diff fetches shorten the
  // reviewer budget instead of silently overrunning the platform cap.
  // Chunked review (owner decision 2026-12-15): the diff is split into
  // per-file chunks of at most MAX_DIFF_CHARS and EVERY chunk is reviewed,
  // so coverage is complete by construction — no silent truncation. If the
  // caller's timeout budget runs out mid-review the whole run throws
  // (incomplete) and no verdict is stored. Legacy records written by the
  // old slice-only build carry diffTruncated=true and the gate blocks them.
  const diffText = String(diffRaw);
  // (2026-12-18 review) An empty diff has nothing to review: fail closed with
  // a clear error instead of spending an LLM call on an empty chunk (an
  // LLM-free synthetic verdict could never pass the gate anyway — it would
  // carry no reviewer family).
  if (!diffText.trim()) {
    const err = new Error('Nothing to review: the PR diff is empty (no changes between source and destination).');
    err.code = 'empty_diff';
    err.status = 400;
    throw err;
  }
  if (diffText.length > MAX_DIFF_TOTAL_CHARS) throw diffTooLargeError(diffText.length);
  // Consume the attempt BEFORE spending provider calls (see consumeAttempt):
  // timed-out/failed runs count against the per-head cap like successful
  // ones, so repeated failures cannot burn quota without bound.
  await consumeAttempt(attemptKey(wsSeg, canonicalRepoUuid, prId, headSha), headSha, priorAttempts + 1);
  const chunks = chunkDiff(diffText, MAX_DIFF_CHARS);
  const chunksDeadlineMs = runDeadlineMs ? runDeadlineMs - RUN_TAIL_RESERVE_MS : null;
  const chunkReviews = [];
  for (let i = 0; i < chunks.length; i += 1) {
    const remainingMs = chunksDeadlineMs ? chunksDeadlineMs - Date.now() : undefined;
    if (chunksDeadlineMs && remainingMs <= 1000) {
      const err = new Error(`Reviewer timeout budget exhausted before chunk ${i + 1}/${chunks.length}; review incomplete, no verdict stored`);
      err.code = 'timeout';
      err.status = 503;
      throw err;
    }
    const chunkHeader = chunks.length > 1
      ? `[ReviewRelay chunk ${i + 1}/${chunks.length} (file(s): ${chunks[i].files.join(', ') || 'unknown'})]\n`
      : '';
    chunkReviews.push(await reviewWithFallback({
      apiKeys,
      diff: chunkHeader + chunks[i].text,
      builder: identity.builder,
      builderFamily: identity.builderFamily,
      builderFamilies,
      reviewerModel: reviewer.model,
      reviewerFamily: reviewer.family,
      timeoutMs: remainingMs,
      forgeChat,
    }));
  }
  const review = aggregateReviews(chunkReviews);
  // Defence in depth (2026-12-18 review): a placeholder verdict (Forge LLM
  // disabled — no model call made) must never be stored as the gating
  // primary record, even if a future chain/config change lets one through.
  // The primary chain already skips the Forge candidate while disabled;
  // this guard makes the invariant hold regardless of how it was produced.
  if (review.placeholder) {
    const err = new Error('Reviewer returned a placeholder verdict (no model call was made); refusing to store it as a gating verdict');
    err.code = 'placeholder_review';
    err.status = 502;
    throw err;
  }
  const diffTruncated = false; // coverage-complete; see chunking note above
  const diffChunks = chunks.length;
  // Pass 2 (informational Forge LLM second opinion) shares the chunk
  // deadline; its outcome never alters the primary verdict/record fields.
  // mode='primary' (modal main Run button): skip pass 2 entirely — the
  // previously stored forgeReview (if any) is preserved on the record for
  // API continuity, and the comment omits the Pass 2 section.
  const forgePass = mode === 'primary'
    ? preservedForgeReview(existingVerdict, headSha)
    : await runForgePass({
        chunks,
        builder: identity.builder,
        builderFamilies,
        primaryReview: review,
        deadlineMs: chunksDeadlineMs,
        forgeChat,
      });

  // Structured verdict validated in reviewer.js — never scraped from text.
  const verdict = review.verdict;
  const storedPolicy = await getPolicyMode(wsSeg, canonicalRepoUuid);
  const record = {
    prId,
    title: (pr && pr.title) || null,
    headSha,
    builder: identity.builder,
    builderFamily: identity.builderFamily,
    builderFamilies,
    builders: identity.builders || [identity.builder],
    reviewerModel: (review.models && review.models.length ? review.models.join(', ') : (review.actualModel || review.model)),
    reviewerRequestedModel: review.requestedModel || reviewer.model,
    reviewerFamily: review.family,
    reviewerFamilies: review.families || [review.family],
    reviewerProvider: review.provider,
    reviewerRequestId: review.requestId || null,
    reviewerRequestIds: review.requestIds || [],
    attempts: headSha ? priorAttempts + 1 : 1,
    verdict,
    summary: review.summary || '',
    findings: review.findings || [],
    risks: review.risks || [],
    diffTruncated,
    diffComplete: true,
    diffChunks,
    // Pass 2 stored separately (no markdown — rendered into the comment at
    // run time); evaluateGate deliberately ignores this field.
    forgeReview: forgePass ? {
      verdict: forgePass.verdict || null,
      summary: forgePass.summary || '',
      findings: forgePass.findings || [],
      risks: forgePass.risks || [],
      reviewerModel: forgePass.reviewerModel || null,
      reviewerFamily: forgePass.reviewerFamily || null,
      requestId: forgePass.requestId || null,
      usage: forgePass.usage || null,
      skipped: Boolean(forgePass.skipped),
      reason: forgePass.reason || null,
      error: forgePass.error || null,
      reused: Boolean(forgePass.reused),
      placeholder: Boolean(forgePass.placeholder),
    } : null,
    markdown: review.markdown,
    policyMode: resolvePolicyMode(storedPolicy),
    createdAt: new Date().toISOString(),
  };

  // Builder/family strings come from commit trailers (author-controlled):
  // escape them before embedding in the audit-comment markdown. The stored
  // record keeps the raw values for gate comparisons.
  const builderDisplay = cleanInline(identity.builder, 200);
  const familiesDisplay = builderFamilies.map((f) => cleanInline(f, 200)).join(', ');
  const comment = [
    '## ReviewRelay — cross-family review',
    '',
    `- **Builder:** ${builderDisplay} (${familiesDisplay})`,
    `- **Reviewer:** ${cleanInline(record.reviewerModel, 300)} (${(record.reviewerFamilies || []).map((f) => cleanInline(f, 200)).join(', ')}) via ${review.provider}` +
      (record.reviewerRequestId ? ` · request ${cleanInline(record.reviewerRequestId, 200)}` : ''),
    '- **Mode:** cross-family review (declared families; different-family enforced)',
    mode === 'primary'
      ? '- **Reviews:** 1) ReviewRelay cross-family (gates merge) · 2) Forge LLM Claude (separate button — not run here) · 3) Rovo Code Reviewer (manual)'
      : '- **Reviews:** 1) ReviewRelay cross-family (gates merge) · 2) Forge LLM Claude (gates merge for non-Claude builders) · 3) Rovo Code Reviewer (manual)',
    `- **Head:** ${headSha ? headSha.slice(0, 12) : '(unknown)'} · **Policy:** ${record.policyMode}`,
    ...(diffChunks > 1 ? [`- **Diff:** reviewed in full in ${diffChunks} chunk(s) (${diffText.length} chars)`] : []),
    ...(headSha ? [`- **Attempts:** ${record.attempts}/${MAX_ATTEMPTS_PER_SHA} for this head`] : []),
    `- **Verdict:** ${verdict}`,
    '',
    review.markdown,
    ...(mode === 'primary' ? [] : ['', ...renderForgePassSection(forgePass)]),
    '',
    ...renderRovoPassSection(),
  ].join('\n');
  // Comment FIRST, then store: a verdict must never exist in KVS (and pass
  // the gate) without its visible audit comment on the PR.
  await bb.postPullRequestComment(wsSeg, repoSeg, prId, comment, bitbucketClient);
  // Best-effort anchored inline comments for findings with a concrete
  // file+line (cap 5). Failures never fail the review — the flat audit
  // comment above is canonical. Counts land on the stored record.
  let inlinePosted = 0;
  let inlineFailed = 0;
  if (typeof bb.postInlinePullRequestComment === 'function') {
    // Validate every model-supplied anchor against the real diff hunks before
    // posting; invalid/fabricated file+line findings are skipped (the flat
    // audit comment above is canonical). Only the first 5 VALID anchors post.
    const anchorIndex = diffAnchorIndex(diffText);
    const anchored = [];
    for (const f of review.findings || []) {
      const anchor = resolveDiffAnchor(anchorIndex, f.file, f.line);
      if (!anchor) continue;
      anchored.push({ finding: f, path: anchor.path, line: anchor.line });
      if (anchored.length >= 5) break;
    }
    for (const { finding: f, path, line } of anchored) {
      if (runDeadlineMs && runDeadlineMs - Date.now() <= 1500) break;
      try {
        await bb.postInlinePullRequestComment(
          wsSeg, repoSeg, prId,
          `- ${f.severity}: ${f.problem}${f.fix ? ` Fix: ${f.fix}` : ''}`,
          path, line, bitbucketClient
        );
        inlinePosted += 1;
      } catch { inlineFailed += 1; }
    }
  }
  record.inlinePosted = inlinePosted;
  record.inlineFailed = inlineFailed;
  await api.storage.set(verdictKey(wsSeg, canonicalRepoUuid, prId), record);
  // Persist the authoritative per-head attempt counter (never pruned) before
  // the audit history append. A history write failure must not fail a review
  // whose verdict is already stored; the counter is the cap source of truth.
  if (headSha) {
    try {
      await api.storage.set(attemptKey(wsSeg, canonicalRepoUuid, prId, headSha), {
        headSha,
        attempts: record.attempts,
        updatedAt: record.createdAt,
      });
    } catch { /* history append below still preserves the audit trail */ }
  }
  // Append the slim attempt-history entry (audit aid only; a history write
  // failure must not retroactively fail a review whose verdict is stored).
  if (headSha) {
    try {
      await api.storage.set(historyKey(wsSeg, canonicalRepoUuid, prId), appendAttempt(history, {
        createdAt: record.createdAt,
        headSha,
        verdict,
        reviewerModel: record.reviewerModel,
        reviewerFamily: record.reviewerFamily,
        reviewerFamilies: record.reviewerFamilies,
        builderFamilies,
        reviewerRequestId: record.reviewerRequestId,
        force: Boolean(force),
      }));
    } catch { /* verdict already stored; history is best-effort */ }
  }

  return record;
  } finally {
    await releaseReviewLock(lock);
  }
}

async function getStoredVerdict(workspaceUuid, repoUuid, prId) {
  const byRepo = await api.storage.get(verdictKey(workspaceUuid, repoUuid, prId));
  if (byRepo) return byRepo;
  // Legacy fallback: records written before workspace-independent keys.
  return api.storage.get(
    `verdict:${bb.unwrap(workspaceUuid)}:${bb.unwrap(repoUuid)}:${prId}`
  );
}

/** Slim append-only attempt history for a PR ([] when none recorded). */
async function getVerdictHistory(workspaceUuid, repoUuid, prId) {
  const v = await api.storage.get(historyKey(workspaceUuid, repoUuid, prId));
  return Array.isArray(v) ? v : [];
}

/** Stored per-repo policy mode, or null (→ env/default resolution). */
async function getPolicyMode(workspaceUuid, repoUuid) {
  const v = await api.storage.get(policyKey(workspaceUuid, repoUuid));
  if (v && v.mode) return v.mode;
  const legacy = await api.storage.get(
    `policy:${bb.unwrap(workspaceUuid)}:${bb.unwrap(repoUuid)}`
  );
  return legacy && legacy.mode ? legacy.mode : null;
}

/** Persist per-repo policy mode. Rejects invalid modes (never coerces to
 * the env/default fallback) and returns the stored mode. */
async function setPolicyMode(workspaceUuid, repoUuid, mode) {
  const normalized = String(mode || '').trim().toLowerCase();
  if (!POLICY_MODES.includes(normalized)) {
    const err = new Error(`Invalid policy mode "${mode}"; expected block|warn|off`);
    err.code = 'invalid_policy_mode';
    err.status = 400;
    throw err;
  }
  await api.storage.set(policyKey(workspaceUuid, repoUuid), {
    mode: normalized,
    updatedAt: new Date().toISOString(),
  });
  return normalized;
}

/**
 * Canonical repo UUID for policy reads/writes when the caller may hold a
 * slug (verdict keys already canonicalize; policy keys must match the UUID
 * mergeCheckHandler resolves). Fast path: UUID-like refs need no network.
 * Non-UUID refs try PR resolution, then the repository endpoint; if neither
 * resolves, fail closed (policy_repo_unresolved) rather than silently
 * writing/reading under a slug key that the merge check never sees.
 */
async function canonicalPolicyRepo(workspaceRef, repoRef, prId, client) {
  if (!repoRef) return bb.unwrap(repoRef);
  if (typeof bb.isUuidLike === 'function' && bb.isUuidLike(repoRef)) return bb.unwrap(repoRef);
  let resolved = null;
  if (prId) {
    try {
      const r = await bb.resolveRepo(workspaceRef, repoRef, prId, client);
      if (r && r.repoUuid) resolved = bb.unwrap(r.repoUuid);
    } catch { /* fall through to repository-endpoint lookup */ }
  }
  if (!resolved && typeof bb.resolveRepoUuid === 'function') {
    try {
      const u = await bb.resolveRepoUuid(workspaceRef, repoRef, client);
      if (u) resolved = bb.unwrap(u);
    } catch { /* fail closed below */ }
  }
  if (resolved) return resolved;
  const err = new Error(
    `Could not resolve repository "${repoRef}" to its canonical UUID; refusing to store policy under a non-canonical key`
  );
  err.code = 'policy_repo_unresolved';
  err.status = 502;
  throw err;
}

/**
 * Shared PR-context shape for the MCP get-pr-context action AND the
 * webtrigger `context` action (Path B companion proxy depends on this
 * contract — see docs/PATH-B-JIRA-COMPANION-PLAN.md §3.1/3.3).
 */
async function buildPrContext({ workspaceUuid, repoUuid, prId, client }) {
  const resolved = await bb.resolveRepo(workspaceUuid, repoUuid, prId, client);
  const pr = resolved.pr;
  const commits = await bb.listPullRequestCommits(
    resolved.workspaceSlug,
    resolved.repoSlug,
    prId,
    100,
    client
  );
  const identity = builderFromCommits(commits);
  // Preview is configuration-aware (skips keyless providers / disabled
  // Forge), but still only the FIRST CHOICE: live availability (429/404/
  // served-model routing) is decided per run in reviewWithFallback.
  const reviewer = identity.hasUnknownBuilder
    ? null
    : pickReviewer(identity.builderFamilies || identity.builderFamily, undefined, { apiKeys: await getApiKeys() });
  return {
    pullRequestId: prId,
    title: (pr && pr.title) || null,
    headSha: bb.prHeadSha(pr) || (commits[0] && commits[0].hash) || null,
    sourceBranch: pr && pr.source && pr.source.branch && pr.source.branch.name,
    destinationBranch: pr && pr.destination && pr.destination.branch && pr.destination.branch.name,
    builder: identity.builder,
    trailerPresent: Boolean(identity.builder),
    builderFamilyKnown: Boolean(identity.builderFamily) && !identity.hasUnknownBuilder,
    hasUnknownBuilder: Boolean(identity.hasUnknownBuilder),
    unknownBuilder: identity.unknownBuilder || null,
    builderFamily: identity.builderFamily,
    builderFamilies: identity.builderFamilies || null,
    suggestedReviewer: reviewer
      ? {
          model: reviewer.model,
          family: reviewer.family,
          provider: reviewer.provider || 'openrouter',
        }
      : null,
  };
}

/**
 * Canonical repo UUID for storage reads when the caller only has slugs:
 * resolve via PR fetch (slug/slug proven). Returns null on any failure so
 * reads degrade to the direct key instead of erroring.
 */
async function canonicalRepoUuidFor(workspaceRef, repoRef, prId, client) {
  try {
    const r = await bb.resolveRepo(workspaceRef, repoRef, prId, client);
    return r.repoUuid || bb.unwrap(repoRef);
  } catch {
    return bb.unwrap(repoRef);
  }
}

module.exports = {
  MAX_DIFF_CHARS,
  MAX_DIFF_TOTAL_CHARS,
  MAX_ATTEMPTS_PER_SHA,
  HISTORY_CAP,
  VERDICT_TTL_MS,
  POLICY_MODES,
  DEFAULT_POLICY_MODE,
  resolvePolicyMode,
  policyKey,
  verdictKey,
  historyKey,
  countAttemptsForSha,
  appendAttempt,
  preservedForgeReview,
  evaluateGate,
  isFreshVerdict,
  canonicalFamilies,
  getApiKeys,
  runForgePass,
  runForgeOnly,
  forgeVerdictKey,
  getForgeVerdict,
  renderForgePassSection,
  renderRovoPassSection,
  runCrossReview,
  getStoredVerdict,
  getVerdictHistory,
  getPolicyMode,
  setPolicyMode,
  canonicalPolicyRepo,
  canonicalRepoUuidFor,
  buildPrContext,
};
