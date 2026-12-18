'use strict';

/**
 * Rovo MCP tool handlers (actions). MCP callers pass explicit identifiers;
 * there is no Forge module context, so workspaceUuid/repoUuid/prId are inputs.
 */

const api = require('@forge/api');
const { runCrossReview, getStoredVerdict, canonicalRepoUuidFor, buildPrContext } = require('./core');
const bb = require('./bitbucket');

/**
 * MCP/Rovo-action invocations run in the invoking user's context:
 * asApp() is actively prevented for MCP-invoked actions (RFC-134), and
 * asUser() keeps Bitbucket calls within the caller's own permissions.
 * Guarded for unit-test stubs that provide no asUser.
 */
function userClient() {
  return api && typeof api.asUser === 'function' ? api.asUser() : undefined;
}

/**
 * Unwrap action inputs from either invocation shape:
 *  - real Forge action invocation: handler(payload, context) — inputs are
 *    the FIRST argument directly (verified live via Rovo agent 2026-12-15;
 *    assuming a {payload} wrapper made every real invocation report
 *    "fields are required").
 *  - resolver-style {payload: {...}} (unit tests, older callers).
 */
function mcpContext(input) {
  const wrapped = input && typeof input === 'object' ? input.payload : null;
  const p = (wrapped && typeof wrapped === 'object'
    && ('workspaceUuid' in wrapped || 'repoUuid' in wrapped || 'prId' in wrapped || 'force' in wrapped))
    ? wrapped
    : (input || {});
  return {
    workspaceUuid: p.workspaceUuid,
    repoUuid: p.repoUuid,
    // (2026-12-18 review) Malformed prIds (-1, 1.5, 'abc') normalize to null
    // so handlers fail closed with their missing-context error instead of
    // reaching Bitbucket API calls.
    prId: (function () {
      const n = p.prId != null ? Number(p.prId) : null;
      return n != null && Number.isInteger(n) && n > 0 ? n : null;
    })(),
    force: p.force === true || p.force === 'true' || p.force === '1',
  };
}

// Forge action modules stop at 55s (verified 2026-12-14); stay inside it.
const ACTION_TIMEOUT_MS = 52000;

async function getPrContextHandler(req) {
  const { workspaceUuid, repoUuid, prId } = mcpContext(req);
  if (!workspaceUuid || !repoUuid || !prId) {
    return { error: 'workspaceUuid, repoUuid and prId are required.' };
  }
  try {
    return await buildPrContext({ workspaceUuid, repoUuid, prId, client: userClient() });
  } catch (e) {
    return { error: e.message, code: e.code || 'review_failed' };
  }
}

async function requestCrossReviewHandler(req) {
  const { workspaceUuid, repoUuid, prId, force } = mcpContext(req);
  if (!workspaceUuid || !repoUuid || !prId) {
    return { error: 'workspaceUuid, repoUuid and prId are required.' };
  }
  // Run-permission gate, mirroring the modal resolvers (gate.js
  // requireRunPermission): the review spends the app-global provider key
  // before any asUser() Bitbucket write is attempted, so without this check
  // any user able to invoke the action could burn provider quota (bounded
  // only by the per-head attempt cap) on arbitrary PRs. Verified as the
  // INVOKING user; unverifiable permission fails closed.
  let permission = null;
  try {
    permission = await bb.currentUserRepoPermission(workspaceUuid, repoUuid, userClient());
  } catch (e) {
    return { error: `Could not verify your repository permission (${e.message}); review refused.`, code: 'run_permission_unverifiable' };
  }
  if (permission !== 'write' && permission !== 'admin') {
    return {
      error: `Only users with write or admin permission on this repository can run a review (your permission: ${permission || 'none'}). Ask a maintainer to run it.`,
      code: 'run_forbidden',
    };
  }
  try {
    const record = await runCrossReview({ workspaceUuid, repoUuid, prId, force, timeoutMs: ACTION_TIMEOUT_MS, bitbucketClient: userClient() });
    return {
      pullRequestId: prId,
      verdict: record.verdict,
      headSha: record.headSha || null,
      builder: record.builder,
      builderFamily: record.builderFamily,
      builderFamilies: record.builderFamilies || null,
      reviewerModel: record.reviewerModel,
      reviewerRequestedModel: record.reviewerRequestedModel || null,
      reviewerFamily: record.reviewerFamily,
      reviewerProvider: record.reviewerProvider || null,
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
      policyMode: record.policyMode || null,
      createdAt: record.createdAt,
    };
  } catch (e) {
    return { error: e.message, code: e.code || 'review_failed' };
  }
}

async function getReviewVerdictHandler(req) {
  const { workspaceUuid, repoUuid, prId } = mcpContext(req);
  if (!workspaceUuid || !repoUuid || !prId) {
    return { error: 'workspaceUuid, repoUuid and prId are required.' };
  }
  let record;
  try {
    const canonicalRepo = await canonicalRepoUuidFor(workspaceUuid, repoUuid, prId, userClient());
    record = await getStoredVerdict(workspaceUuid, canonicalRepo, prId);
  } catch (e) {
    return { error: e.message, code: e.code || 'review_failed' };
  }
  if (!record) return { pullRequestId: prId, verdict: null, message: 'No review recorded for this PR yet.' };
  return {
    pullRequestId: prId,
    verdict: record.verdict,
    headSha: record.headSha || null,
    builder: record.builder,
    builderFamily: record.builderFamily,
    builderFamilies: record.builderFamilies || null,
    reviewerModel: record.reviewerModel,
    reviewerRequestedModel: record.reviewerRequestedModel || null,
    reviewerFamily: record.reviewerFamily,
    reviewerProvider: record.reviewerProvider || null,
    reviewerRequestId: record.reviewerRequestId || null,
    diffTruncated: Boolean(record.diffTruncated),
    diffChunks: record.diffChunks || 1,
    diffComplete: record.diffComplete !== false,
    attempts: record.attempts || null,
    inlinePosted: record.inlinePosted || 0,
    forgeVerdict: (record.forgeReview && record.forgeReview.verdict) || null,
    forgeSkipped: Boolean(record.forgeReview && record.forgeReview.skipped),
    forgeError: (record.forgeReview && record.forgeReview.error) || null,
    forgePlaceholder: Boolean(record.forgeReview && record.forgeReview.placeholder),
    policyMode: record.policyMode || null,
    createdAt: record.createdAt,
  };
}

module.exports = {
  getPrContextHandler,
  requestCrossReviewHandler,
  getReviewVerdictHandler,
  mcpContext,
  userClient,
};
