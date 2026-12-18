'use strict';

/**
 * Merge-check gate + PR-action resolver handlers + webtrigger test endpoint.
 * The gate passes only when a fresh (<24h) cross-family verdict exists and
 * is not a REQUEST_CHANGES verdict.
 *
 * The webtrigger is the headless trigger (demo/testing fallback + Pipelines
 * auto-trigger; see examples/bitbucket-pipelines.yml) — the PR-action modal
 * above is the primary manual path.
 * It requires the REVIEWRELAY_TRIGGER_TOKEN header/query value matching the
 * Forge app variable of the same name; unset token = endpoint disabled.
 */

const { makeResolver } = require('@forge/resolver');
const api = require('@forge/api');
// NOTE: legacy @forge/ui (UI Kit 1) function-rendered PR action was removed
// in the audit pass — the supported surface is render:native (@forge/react
// frontend + resolver below). No @forge/ui imports remain in this file.

const {
  VERDICT_TTL_MS,
  verdictKey,
  runCrossReview,
  runForgeOnly: runForgeOnlyCore,
  evaluateGate,
  getPolicyMode,
  setPolicyMode: storePolicyMode,
  resolvePolicyMode,
  POLICY_MODES,
  getStoredVerdict,
  getForgeVerdict,
  getApiKeys,
  canonicalRepoUuidFor,
  canonicalPolicyRepo,
  buildPrContext,
} = require('./core');
const crypto = require('crypto');
const bb = require('./bitbucket');
const { builderFromCommits } = require('./trailers');
const { pickReviewer } = require('./reviewer');

// ---------------------------------------------------------------------------
// Resolver handlers (PR action modal helpers; wired via makeResolver below)
// ---------------------------------------------------------------------------

/**
 * Extract PR context defensively: Bitbucket module contexts have varied by
 * product version, so probe every plausible shape instead of assuming one.
 */
function extractContext(req) {
  const ctx = (req && req.context) || {};
  const ext = ctx.extension || {};
  const payload = (req && req.payload) || {};
  const data = payload.data || payload || {};

  const repo =
    ext.repository ||
    ext.repo ||
    ctx.repository ||
    data.repository ||
    {};
  const pr =
    ext.pullRequest ||
    ext.pullrequest ||
    ctx.pullRequest ||
    data.pullRequest ||
    {};
  const workspace =
    ext.workspace ||
    ctx.workspace ||
    data.workspace ||
    {};

  // bitbucket:repoPullRequestAction context has NO workspace field (docs:
  // type, repository.uuid, pullRequest.id, location). The page URL in
  // `location` is https://bitbucket.org/<workspace>/<repo>/pull-requests/<id>
  // — parse the workspace slug from there as the reliable fallback.
  const location =
    ext.location || ctx.location || data.location || workspace.location || '';
  const locationSlug = parseWorkspaceSlugFromLocation(location);

  return {
    workspaceUuid:
      data.workspaceUuid ||
      workspace.uuid ||
      workspace.id ||
      ctx.workspaceUuid ||
      ext.workspaceUuid ||
      locationSlug ||
      null,
    repoUuid: repo.uuid || repo.id || data.repoUuid || data.repositoryUuid || null,
    prId:
      pr.id != null
        ? Number(pr.id)
        : data.prId != null
          ? Number(data.prId)
          : data.pullRequestId != null
            ? Number(data.pullRequestId)
            : null,
  };
}

function parseWorkspaceSlugFromLocation(location) {
  if (!location || typeof location !== 'string') return null;
  try {
    const u = new URL(location);
    const parts = u.pathname.split('/').filter(Boolean);
    // /<workspace>/<repo>/pull-requests/<id>  (or similar suffixes)
    if (parts.length >= 2 && parts[0]) return parts[0];
  } catch {}
  const m = location.match(/bitbucket\.org\/([^/]+)\//i);
  return m ? m[1] : null;
}

/**
 * Compare-with-Rovo is help-only in the modal: Rovo Code Reviewer has NO API
 * to invoke it or read its result (verified in Atlassian docs — manual trigger
 * is the Code Reviewer panel "Review code" button, PR author only). No marker
 * comment is posted and no Bitbucket call is made; the frontend renders the
 * steps and the model-opacity note directly.
 */

async function getReviewContext(req) {
  const c = extractContext(req);
  return {
    workspaceUuid: c.workspaceUuid,
    repositoryUuid: c.repoUuid,
    // Same positive-integer normalisation as every other handler: a raw
    // Number(pr.id) here let 1.5 / -1 / NaN flow to the frontend.
    pullRequestId: normalizePrId(c.prId),
  };
}

/**
 * Pre-run policy preview for the modal: mode + applicability + suggested
 * reviewer. Never throws for missing context — returns applicable:false
 * with a reason so the modal can explain itself before any run.
 */
async function getPolicyInfo(req) {
  try {
    const c = extractContext(req || {});
    const p = (req && req.payload) || {};
    const workspaceRef = p.workspaceUuid || c.workspaceUuid;
    const repoRef = p.repoUuid || p.repositoryUuid || c.repoUuid;
    const prId = normalizePrId(p.prId != null ? p.prId : c.prId);
    if (!workspaceRef || !repoRef || !prId) {
      return { applicable: false, mode: resolvePolicyMode(null), message: 'Missing PR context.' };
    }
    const resolved = await bb.resolveRepo(workspaceRef, repoRef, prId);
    const canonicalRepo = resolved.repoUuid || bb.unwrap(repoRef);
    const [commits, record] = await Promise.all([
      bb.listPullRequestCommits(resolved.workspaceSlug, resolved.repoSlug, prId),
      getStoredVerdict(workspaceRef, canonicalRepo, prId),
    ]);
    const identity = builderFromCommits(commits);
    const mode = resolvePolicyMode(await getPolicyMode(workspaceRef, canonicalRepo));
    // Configuration-aware preview: skip candidates with no provider key /
    // disabled Forge. Still first choice only — live fallthrough (429 etc.)
    // is decided at run time; the served model is recorded in the verdict.
    const reviewer = identity.builderFamily && !identity.hasUnknownBuilder
      ? pickReviewer(identity.builderFamilies || identity.builderFamily, undefined, { apiKeys: await getApiKeys() }) : null;
    const currentHeadSha =
      bb.prHeadSha(resolved.pr) || (commits[0] && commits[0].hash) || null;
    const ageMs = record ? Date.now() - new Date(record.createdAt).getTime() : null;
    const verdictSummary = record
      ? {
          verdict: record.verdict || null,
          reviewerModel: record.reviewerModel || null,
          reviewerRequestedModel: record.reviewerRequestedModel || null,
          reviewerRequestId: record.reviewerRequestId || null,
          reviewerFamily: record.reviewerFamily || null,
          builderFamily: record.builderFamily || null,
          builderFamilies: record.builderFamilies || null,
          headSha: record.headSha || null,
          headMatches: Boolean(record.headSha) && record.headSha === currentHeadSha,
          ageHours: Number.isFinite(ageMs) ? Math.round((ageMs / 3600000) * 10) / 10 : null,
          createdAt: record.createdAt || null,
        }
      : null;
    return {
      // Trailer-PRESENT (not family-known): an unknown-family trailer is a
      // declared AI PR that fails closed, not a human exemption.
      applicable: Boolean(identity.builder),
      mode,
      verdictSummary,
      builder: identity.builder,
      builderFamily: identity.builderFamily,
      builderFamilyKnown: Boolean(identity.builderFamily) && !identity.hasUnknownBuilder,
      hasUnknownBuilder: Boolean(identity.hasUnknownBuilder),
      unknownBuilder: identity.unknownBuilder || null,
      builderFamilies: identity.builderFamilies || null,
      suggestedReviewer: reviewer
        ? { model: reviewer.model, family: reviewer.family, provider: reviewer.provider }
        : null,
      headSha: bb.prHeadSha(resolved.pr) || (commits[0] && commits[0].hash) || null,
      message: !identity.builder
        ? 'No Built-by trailer — gate exempt (human PR).'
        : !identity.builderFamily || identity.hasUnknownBuilder
          ? 'Built-by trailer present but family unknown — add (family: <name>) or a known model name.'
          : mode === 'off'
            ? 'Off — reviews never block merge.'
            : mode === 'warn'
              ? 'Warn — reviews advise only.'
              : 'Block — merge requires a fresh APPROVE at this head.',
    };
  } catch (e) {
    return { applicable: false, mode: resolvePolicyMode(null), message: `Policy preview unavailable: ${e.message}` };
  }
}

// Forge runtime ceilings (verified 2026-12-14, invocation limits doc):
// UI/resolver invocations stop at 25s, webtrigger/action at 55s. Keep 1-3s
// of headroom and pass the budget down so provider fetches abort in time.
const RESOLVER_TIMEOUT_MS = 24000;
const WEBTRIGGER_TIMEOUT_MS = 52000;

function parseForce(v) {
  return v === true || v === 'true' || v === '1';
}

// (2026-12-18 review) prId must be a positive integer. Number() alone lets
// '-1' or '1.5' through the `!prId` truthiness checks and into Bitbucket API
// calls; anything malformed normalizes to null so callers fail closed with
// their existing missing-context errors.
function normalizePrId(raw) {
  const n = raw != null ? Number(raw) : null;
  return n != null && Number.isInteger(n) && n > 0 ? n : null;
}

function withTimeout(promise, ms, label) {
  let t;
  const guard = new Promise((_, reject) => {
    t = setTimeout(() => {
      const err = new Error(`${label} timed out after ${ms}ms`);
      err.code = 'timeout';
      err.status = 503;
      reject(err);
    }, ms);
    // Deliberately NOT unref'd: the timer is cleared in `finally` when the
    // wrapped promise settles, and when the wrapped promise hangs this timer
    // is the only thing that can reject the race. An unref'd timer let the
    // event loop drain first (tests cancelled / hanging awaits never fired).
  });
  // Clear the timer as soon as the wrapped promise settles, so warm Forge
  // containers do not accumulate dangling 24s/52s timers (2026-12-18 review).
  return Promise.race([promise, guard]).finally(() => {
    if (t) clearTimeout(t);
  });
}

/**
 * Run-permission gate for the modal Run buttons (2026-12-18 review): the
 * resolvers execute as the app and post comments / spend provider quota, so
 * the INVOKING user must hold write (or admin) permission on the target
 * repository — verified via asUser(), fail closed when unverifiable. This
 * mirrors the setPolicyMode admin check; without it, any PR viewer could
 * tamper with the invoke payload to trigger app-identity reviews (and
 * quota burn) on arbitrary repos/PRs the app is installed in. Read-only
 * fork contributors are the known casualty: a maintainer can run it instead.
 * Returns null when allowed, or an error response object when refused.
 */
async function requireRunPermission(workspaceRef, repoRef) {
  if (typeof bb.currentUserRepoPermission !== 'function') {
    return {
      success: false,
      code: 'run_permission_unverifiable',
      error: 'Could not verify your repository permission (permission check unavailable); review refused.',
    };
  }
  let permission = null;
  try {
    permission = await bb.currentUserRepoPermission(workspaceRef, repoRef);
  } catch (e) {
    return {
      success: false,
      code: 'run_permission_unverifiable',
      error: `Could not verify your repository permission (${e.message}); review refused.`,
    };
  }
  if (permission !== 'write' && permission !== 'admin') {
    return {
      success: false,
      code: 'run_forbidden',
      error: `Only users with write or admin permission on this repository can run a review (your permission: ${permission || 'none'}). Ask a maintainer to run it.`,
    };
  }
  return null;
}

/** Remaining resolver budget measured from handler entry. The permission
 * check runs BEFORE runCrossReview/runForgeOnlyCore anchor their own
 * deadlines, so handing them a fresh full RESOLVER_TIMEOUT_MS after that
 * round-trip could overrun the 25s platform cap mid-store. */
function resolverBudgetRemaining(startedAt) {
  return RESOLVER_TIMEOUT_MS - (Date.now() - startedAt);
}

async function runReview(req) {
  const startedAt = Date.now();
  try {
    const c = extractContext(req);
    // Custom UI frontend passes explicit identifiers in the invoke payload.
    const p = (req && req.payload) || {};
    const workspaceUuid = p.workspaceUuid || c.workspaceUuid;
    const repoUuid = p.repoUuid || p.repositoryUuid || c.repoUuid;
    const prId = normalizePrId(p.prId != null ? p.prId : c.prId);
    if (!repoUuid || !prId) {
      return {
        success: false,
        error: `Missing PR context (repoUuid=${repoUuid}, prId=${prId}, ws=${workspaceUuid}).`,
      };
    }
    const refused = await requireRunPermission(workspaceUuid, repoUuid);
    if (refused) return refused;
    const budgetMs = resolverBudgetRemaining(startedAt);
    if (budgetMs <= 1000) {
      return { success: false, code: 'timeout', error: 'timeout: repository permission check consumed the resolver budget; try again' };
    }
    const record = await withTimeout(
      runCrossReview({
        workspaceUuid, // may be null -> core fails fast with a clear error
        repoUuid,
        prId,
        force: parseForce(p.force),
        timeoutMs: budgetMs,
        // Modal main Run is PRIMARY-ONLY (2026-12-15): Forge pass 2 has its
        // own button/handler below. MCP/webtrigger callers keep 'combined'.
        mode: 'primary',
      }),
      budgetMs,
      'runReview'
    );
    return {
      success: true,
      verdict: record.verdict,
      builder: record.builder,
      builderFamily: record.builderFamily,
      builderFamilies: record.builderFamilies || null,
      reviewerModel: record.reviewerModel,
      reviewerRequestedModel: record.reviewerRequestedModel || null,
      reviewerFamily: record.reviewerFamily,
      reviewerRequestId: record.reviewerRequestId || null,
      diffTruncated: Boolean(record.diffTruncated),
      diffChunks: record.diffChunks || 1,
      diffComplete: record.diffComplete !== false,
      attempts: record.attempts || null,
      attemptLimitReached: Boolean(record.attemptLimitReached),
      forgeVerdict: (record.forgeReview && record.forgeReview.verdict) || null,
      forgeSkipped: Boolean(record.forgeReview && record.forgeReview.skipped),
      forgeError: (record.forgeReview && record.forgeReview.error) || null,
      forgePlaceholder: Boolean(record.forgeReview && record.forgeReview.placeholder),
      inlinePosted: record.inlinePosted || 0,
      cached: Boolean(record.cached),
    };
  } catch (e) {
    return {
      success: false,
      error: `${e.code || 'error'}: ${e.message}`,
    };
  }
}

/**
 * In-modal policy toggle (owner decision 2026-12-15): lets a repo admin in
 * the PR modal switch block/warn/off without the token webtrigger. The
 * modal payload carries the repo UUID from product context, which is the
 * key getPolicyMode resolves against at merge-check time.
 * H-1 hardening (2026-12-17 review): policy is repo-wide and gate-defining,
 * so only repository ADMINS may change it — verified as the INVOKING user
 * via asUser() (the app's own permission proves nothing about the user).
 * Unverifiable permission fails closed.
 */
async function setPolicyModeResolver(req) {
  try {
    const c = extractContext(req || {});
    const p = (req && req.payload) || {};
    const workspaceRef = p.workspaceUuid || c.workspaceUuid;
    const repoRef = p.repoUuid || p.repositoryUuid || c.repoUuid;
    const prId = normalizePrId(p.prId != null ? p.prId : c.prId);
    const modeInput = String(p.mode || '').trim().toLowerCase();
    if (!repoRef) {
      return { success: false, error: 'Missing repository context.' };
    }
    if (!POLICY_MODES.includes(modeInput)) {
      return { success: false, error: `Invalid policy mode "${p.mode}"; expected block|warn|off.` };
    }
    let permission = null;
    try {
      permission = await bb.currentUserRepoPermission(workspaceRef, repoRef);
    } catch (e) {
      // Unresolvable permission (API error, missing user context) fails
      // CLOSED: an unknown caller must not be able to disable the gate.
      return {
        success: false,
        code: 'policy_permission_unverifiable',
        error: `Could not verify your repository permission (${e.message}); policy change refused.`,
      };
    }
    if (permission !== 'admin') {
      return {
        success: false,
        code: 'policy_forbidden',
        error: `Only repository admins can change the review policy (your permission: ${permission || 'none'}).`,
      };
    }
    const canonicalRepo = await canonicalPolicyRepo(workspaceRef, repoRef, prId);
    const mode = await storePolicyMode(workspaceRef, canonicalRepo, modeInput);
    return { success: true, mode, repositoryUuid: canonicalRepo };
  } catch (e) {
    return { success: false, error: `${e.code || 'error'}: ${e.message}` };
  }
}

/**
 * Modal Forge-only button: pass 2 on its own (separate storage +
 * comment; never touches the primary gate record, though its own record
 * can satisfy the gate for non-Claude builders). Always force=true
 * from the frontend so repeated clicks re-run until the per-head cap (3)
 * returns the stored Forge verdict with attemptLimitReached.
 */
async function runForgeOnly(req) {
  const startedAt = Date.now();
  try {
    const c = extractContext(req);
    const p = (req && req.payload) || {};
    const workspaceUuid = p.workspaceUuid || c.workspaceUuid;
    const repoUuid = p.repoUuid || p.repositoryUuid || c.repoUuid;
    const prId = normalizePrId(p.prId != null ? p.prId : c.prId);
    if (!repoUuid || !prId) {
      return {
        success: false,
        error: `Missing PR context (repoUuid=${repoUuid}, prId=${prId}, ws=${workspaceUuid}).`,
      };
    }
    const refused = await requireRunPermission(workspaceUuid, repoUuid);
    if (refused) return refused;
    const budgetMs = resolverBudgetRemaining(startedAt);
    if (budgetMs <= 1000) {
      return { success: false, code: 'timeout', error: 'timeout: repository permission check consumed the resolver budget; try again' };
    }
    const record = await withTimeout(
      runForgeOnlyCore({
        workspaceUuid,
        repoUuid,
        prId,
        force: parseForce(p.force),
        timeoutMs: budgetMs,
      }),
      budgetMs,
      'runForgeOnly'
    );
    return {
      success: true,
      verdict: record.verdict || null,
      placeholder: Boolean(record.placeholder),
      skipped: Boolean(record.skipped),
      reason: record.reason || null,
      builder: record.builder || null,
      builderFamily: record.builderFamily || null,
      builderFamilies: record.builderFamilies || null,
      reviewerModel: record.reviewerModel || null,
      reviewerFamily: record.reviewerFamily || null,
      headSha: record.headSha || null,
      attempts: record.attempts || null,
      attemptLimitReached: Boolean(record.attemptLimitReached),
      cached: Boolean(record.cached),
      diffChunks: record.diffChunks || 1,
    };
  } catch (e) {
    return {
      success: false,
      error: `${e.code || 'error'}: ${e.message}`,
    };
  }
}

// @forge/resolver 1.8: makeResolver(handlers) returns the definitions
// function Forge invokes. The old `new Resolver()` + `.define()` API
// crashed every function at load ("Resolver is not a constructor"),
// which is why the PR modal/webtrigger returned blank/424.
const resolverHandler = makeResolver({ getReviewContext, getPolicyInfo, runReview, runForgeOnly, setPolicyMode: setPolicyModeResolver });

// ---------------------------------------------------------------------------
// Merge check gate
// ---------------------------------------------------------------------------
async function mergeCheckHandler(event) {
  try {
    const ws = event && event.workspace && event.workspace.uuid;
    const repo = event && event.repository && event.repository.uuid;
    const prId = event && event.pullrequest && event.pullrequest.id;
    if (!ws || !repo || !prId) {
      return { success: false, message: 'ReviewRelay: missing PR context in merge-check event.' };
    }

    const policyMode = resolvePolicyMode(await getPolicyMode(ws, repo));
    if (policyMode === 'off') {
      return { success: true, message: 'ReviewRelay policy is OFF for this repository.' };
    }

    const resolved = await bb.resolveRepo(ws, repo, prId);
    const pr = resolved.pr;
    const canonicalRepo = resolved.repoUuid || bb.unwrap(repo);
    const [commits, record, forgeRecord] = await Promise.all([
      bb.listPullRequestCommits(resolved.workspaceSlug, resolved.repoSlug, prId),
      getStoredVerdict(ws, canonicalRepo, prId),
      getForgeVerdict(ws, canonicalRepo, prId),
    ]);
    const identity = builderFromCommits(commits);
    const currentHeadSha = bb.prHeadSha(pr) || (commits[0] && commits[0].hash) || null;

    const decision = evaluateGate({
      record,
      forgeRecord,
      currentHeadSha,
      // Trailer presence (not family-known) decides applicability: an
      // unknown-family trailer is a declared AI PR and fails closed.
      hasAiTrailer: Boolean(identity.builder),
      builderFamilyKnown: Boolean(identity.builderFamily) && !identity.hasUnknownBuilder,
      policyMode,
      nowMs: Date.now(),
    });
    // Empty-diff exemption (2026-12-18 review): a PR with no diff can never
    // obtain a verdict (runs fail closed with empty_diff), so blocking it
    // would make it permanently unmergeable. Only checked on the blocking
    // path, and any diff-fetch failure keeps the blocking decision.
    if (!decision.success && identity.builder && typeof bb.getPullRequestDiff === 'function') {
      try {
        const diffText = await bb.getPullRequestDiff(resolved.workspaceSlug, resolved.repoSlug, prId);
        if (!String(diffText).trim()) {
          return { success: true, message: 'ReviewRelay not applicable: empty diff (nothing to review).' };
        }
      } catch { /* keep the blocking decision */ }
    }
    return { success: decision.success, message: decision.message };
  } catch (e) {
    return { success: false, message: `ReviewRelay merge check error: ${e.message}` };
  }
}

function webtriggerToken(event) {
  const headers = (event && event.headers) || {};
  // Forge webtrigger headers may arrive lowercased or as arrays; scan all
  // keys case-insensitively. X-ReviewRelay-Token wins over Authorization
  // regardless of header iteration order (a proxy-injected Authorization
  // header must not shadow the app token).
  const pick = (name) => {
    const key = Object.keys(headers).find((k) => String(k).toLowerCase() === name);
    if (key === undefined) return undefined;
    const v = headers[key];
    return Array.isArray(v) ? v[0] : v;
  };
  const headerToken = pick('x-reviewrelay-token') ?? pick('authorization');
  let query =
    (event && (event.queryParameters || event.query || event.queryStringParameters)) || {};
  // Some runtimes pass the raw URL only; parse it defensively.
  if ((!query || !Object.keys(query).length) && event && (event.url || event.requestUrl || event.path)) {
    try {
      const u = new URL(event.url || event.requestUrl || event.path, 'https://webtrigger.invalid');
      query = Object.fromEntries(u.searchParams.entries());
    } catch { query = {}; }
  }
  // Some runtimes deliver query values as single-element arrays; flatten
  // so downstream String()/Number() coercions see scalars, not "a,b".
  if (query && typeof query === 'object') {
    for (const k of Object.keys(query)) {
      if (Array.isArray(query[k])) query[k] = query[k][0];
    }
  }
  const body = (event && event.body) || {};
  let parsedBody = body;
  if (typeof body === 'string' && body) {
    try { parsedBody = JSON.parse(body); } catch { parsedBody = {}; }
  }
  return {
    // Header-only token (2026-12-15 review fix): query-string/body tokens
    // land in access logs and pipeline output; all internal callers
    // (Pipelines example, Jira companion) already send the header.
    provided:
      (typeof headerToken === 'string' && headerToken.replace(/^Bearer\s+/i, '').trim()) || '',
    body: parsedBody && typeof parsedBody === 'object' ? parsedBody : {},
    query,
  };
}

function jsonResponse(statusCode, obj) {
  return {
    statusCode,
    headers: { 'Content-Type': ['application/json'] },
    body: JSON.stringify(obj),
  };
}

/** Constant-time token comparison (length-guarded; timingSafeEqual throws on length mismatch). */
function tokenMatches(provided, expected) {
  if (!provided || !expected) return false;
  const a = Buffer.from(String(provided));
  const b = Buffer.from(String(expected));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * Token tiers (Path B, 2026-12-15): admin token (REVIEWRELAY_TRIGGER_TOKEN)
 * may use every action; companion token (REVIEWRELAY_COMPANION_TOKEN, held
 * by the Jira companion app) may only use COMPANION_ACTIONS. Returns
 * 'admin' | 'companion' | 'disabled' (neither variable set) | null.
 */
const COMPANION_ACTIONS = ['context', 'run-review', 'verdict', 'get-review-verdict'];
const WEBTRIGGER_ACTIONS = [
  'run-review', 'verdict', 'get-review-verdict', 'context',
  'get-pr', 'get-pr-context', 'set-pr-description', 'update-pr-description',
  'policy', 'get-policy', 'set-policy',
];
function tokenTierFor(provided) {
  const admin = process.env.REVIEWRELAY_TRIGGER_TOKEN || '';
  const companion = process.env.REVIEWRELAY_COMPANION_TOKEN || '';
  if (!admin && !companion) return 'disabled';
  if (tokenMatches(provided, admin)) return 'admin';
  if (tokenMatches(provided, companion)) return 'companion';
  return null;
}

/**
 * Token-guarded webtrigger: headless trigger for automation (Pipelines
 * auto-trigger, see examples/bitbucket-pipelines.yml, demo/testing) and
 * the Path B Jira companion app (companion-tier token, restricted actions).
 * GET  /webtrigger/reviewrelay-run-review?workspaceUuid=..&repoUuid=..&prId=..
 * POST same, JSON body { workspaceUuid, repoUuid, prId }.
 * Actions: run-review (default), verdict, context (shared buildPrContext
 * shape), get-pr (legacy, admin), set-pr-description (admin), policy (admin).
 * Header: X-ReviewRelay-Token: <token> (header only — query/body tokens
 * are rejected so secrets never land in URLs/logs).
 * Disabled (503) until a token app variable is set.
 */
async function webtriggerHandler(event) {
  const { provided, body, query } = webtriggerToken(event || {});
  const action = String(body.action || query.action || 'run-review').toLowerCase();
  const tier = tokenTierFor(provided);
  if (tier === 'disabled') {
    return jsonResponse(503, {
      error: 'webtrigger disabled: set REVIEWRELAY_TRIGGER_TOKEN app variable',
    });
  }
  if (!tier) {
    return jsonResponse(401, { error: 'unauthorized: missing/invalid reviewrelay token' });
  }
  if (tier === 'companion' && !COMPANION_ACTIONS.includes(action)) {
    return jsonResponse(403, { error: 'unauthorized: companion token cannot perform this action', code: 'forbidden_action' });
  }
  if (!WEBTRIGGER_ACTIONS.includes(action)) {
    return jsonResponse(400, { error: `unknown action "${action}"`, code: 'unknown_action' });
  }

  const workspaceUuid =
    body.workspaceUuid || query.workspaceUuid || null;
  const repoUuid = body.repoUuid || body.repositoryUuid || query.repoUuid || query.repositoryUuid || null;
  const prIdRaw = body.prId != null ? body.prId : body.pullRequestId != null ? body.pullRequestId : query.prId;
  const prId = prIdRaw != null ? Number(prIdRaw) : null;
  // (2026-12-18 review) A malformed prId must never reach Bitbucket API
  // calls — fail closed with 400 instead of passing '-1' or '1.5' through.
  if (prIdRaw != null && (!Number.isInteger(prId) || prId <= 0)) {
    return jsonResponse(400, {
      error: `invalid prId "${prIdRaw}" (expected a positive integer)`,
      code: 'invalid_pr_id',
    });
  }
  try {
    if (action === 'policy' || action === 'get-policy' || action === 'set-policy') {
      if (!workspaceUuid || !repoUuid) {
        return jsonResponse(400, { error: 'workspaceUuid and repoUuid are required' });
      }
      const canonicalRepo = await canonicalPolicyRepo(workspaceUuid, repoUuid, prId);
      // get-policy is read-only; policy / set-policy apply `mode` when given.
      // Invalid modes are rejected by storePolicyMode (400), never coerced.
      const rawRequested = action === 'get-policy'
        ? null
        : body.mode != null && body.mode !== ''
          ? body.mode
          : query.mode != null && query.mode !== ''
            ? query.mode
            : null;
      const mode = rawRequested != null
        ? await storePolicyMode(workspaceUuid, canonicalRepo, rawRequested)
        : resolvePolicyMode(await getPolicyMode(workspaceUuid, canonicalRepo));
      return jsonResponse(200, {
        workspaceUuid,
        repoUuid: canonicalRepo,
        mode,
        modes: ['block', 'warn', 'off'],
        note: 'block=require fresh SHA-matching cross-family APPROVE; warn=comment only; off=disabled. NO-trailer (human) PRs are exempt in block mode.',
      });
    }

    if (action === 'context') {
      if (!workspaceUuid || !repoUuid || !prId) {
        return jsonResponse(400, { error: 'workspaceUuid, repoUuid and prId are required' });
      }
      const ctx = await buildPrContext({ workspaceUuid, repoUuid, prId });
      return jsonResponse(200, ctx);
    }

    if (action === 'get-pr' || action === 'get-pr-context') {
      if (!workspaceUuid || !repoUuid || !prId) {
        return jsonResponse(400, { error: 'workspaceUuid, repoUuid and prId are required' });
      }
      const resolvedPr = await bb.resolveRepo(workspaceUuid, repoUuid, prId);
      const pr = resolvedPr.pr;
      return jsonResponse(200, {
        pullRequestId: prId,
        title: (pr && pr.title) || null,
        state: (pr && pr.state) || null,
        description: (pr && pr.description) || '',
        sourceBranch: pr && pr.source && pr.source.branch && pr.source.branch.name,
        destinationBranch: pr && pr.destination && pr.destination.branch && pr.destination.branch.name,
        headSha: bb.prHeadSha(pr),
        resolvedVia: resolvedPr.via,
      });
    }

    if (action === 'set-pr-description' || action === 'update-pr-description') {
      if (!workspaceUuid || !repoUuid || !prId) {
        return jsonResponse(400, { error: 'workspaceUuid, repoUuid and prId are required' });
      }
      const description = body.description != null ? body.description : query.description;
      if (description == null) {
        return jsonResponse(400, { error: 'description is required (body or query)' });
      }
      const resolvedDesc = await bb.resolveRepo(workspaceUuid, repoUuid, prId);
      const existing = resolvedDesc.pr;
      const updated = await bb.updatePullRequestDescription(
        resolvedDesc.workspaceSlug, resolvedDesc.repoSlug, prId, String(description)
      );
      return jsonResponse(200, {
        pullRequestId: prId,
        previousDescription: (existing && existing.description) || '',
        description: (updated && updated.description) || String(description),
      });
    }

    if (action === 'verdict' || action === 'get-review-verdict') {
      if (!workspaceUuid || !repoUuid || !prId) {
        return jsonResponse(400, { error: 'workspaceUuid, repoUuid and prId are required' });
      }
      const canonicalRepo = await canonicalRepoUuidFor(workspaceUuid, repoUuid, prId);
      const record = await getStoredVerdict(workspaceUuid, canonicalRepo, prId);
      return jsonResponse(200, record || { verdict: null, message: 'No review recorded for this PR yet.' });
    }

    if (!workspaceUuid || !repoUuid || !prId) {
      return jsonResponse(400, { error: 'workspaceUuid, repoUuid and prId are required' });
    }
    const record = await withTimeout(
      runCrossReview({
        workspaceUuid,
        repoUuid,
        prId,
        force: parseForce(body.force != null ? body.force : query.force),
        timeoutMs: WEBTRIGGER_TIMEOUT_MS,
      }),
      WEBTRIGGER_TIMEOUT_MS,
      'webtrigger'
    );
    return jsonResponse(200, {
      pullRequestId: prId,
      verdict: record.verdict,
      builder: record.builder,
      builderFamily: record.builderFamily,
      builderFamilies: record.builderFamilies || null,
      reviewerModel: record.reviewerModel,
      reviewerRequestedModel: record.reviewerRequestedModel || null,
      reviewerFamily: record.reviewerFamily,
      reviewerProvider: record.reviewerProvider || null,
      reviewerRequestId: record.reviewerRequestId || null,
      diffTruncated: Boolean(record.diffTruncated),
      diffComplete: record.diffComplete !== false,
      attempts: record.attempts || null,
      attemptLimitReached: Boolean(record.attemptLimitReached),
      forgeVerdict: (record.forgeReview && record.forgeReview.verdict) || null,
      forgeSkipped: Boolean(record.forgeReview && record.forgeReview.skipped),
      forgeError: (record.forgeReview && record.forgeReview.error) || null,
      forgePlaceholder: Boolean(record.forgeReview && record.forgeReview.placeholder),
      cached: Boolean(record.cached),
      createdAt: record.createdAt,
    });
  } catch (e) {
    return jsonResponse(e.status && e.status >= 400 && e.status < 600 ? e.status : 500, {
      error: `${e.code || 'error'}: ${e.message}`,
      code: e.code || 'review_failed',
    });
  }
}

module.exports = { resolverHandler, mergeCheckHandler, webtriggerHandler, extractContext, parseWorkspaceSlugFromLocation, parseForce, webtriggerToken, setPolicyModeResolver, tokenTierFor, tokenMatches, COMPANION_ACTIONS, withTimeout, normalizePrId, requireRunPermission, resolverBudgetRemaining, runReviewResolver: runReview, runForgeOnlyResolver: runForgeOnly };
