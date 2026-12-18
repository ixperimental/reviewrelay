'use strict';

/**
 * 2026-12-18 review hardening:
 *  - modal run resolvers require write/admin invoker permission (fail closed)
 *  - responses with no served-model identifier are discarded (fall through)
 *  - failed/timed-out runs consume the per-head attempt cap
 *  - oversize diffs are refused before any provider spend
 *  - placeholder verdicts can never pass the gate
 *  - empty-diff PRs are exempt in the merge check (nothing to review)
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');

const store = new Map();
let currentPermission = 'admin';
let permissionThrows = false;
let diffText = 'diff --git a/a.js b/a.js\n+const a = 1;\n';
let fetchMode = 'ok'; // ok | error500
let fetchCalls = 0;
let commentsPosted = 0;

const apiPath = require.resolve('@forge/api');
require.cache[apiPath] = {
  id: apiPath,
  filename: apiPath,
  loaded: true,
  exports: {
    storage: {
      get: async (k) => (store.has(k) ? store.get(k) : null),
      set: async (k, v) => { store.set(k, v); },
    },
  },
};

const bbPath = require.resolve('../src/bitbucket');
require.cache[bbPath] = {
  id: bbPath,
  filename: bbPath,
  loaded: true,
  exports: {
    unwrap: (u) => String(u || '').replace(/[{}]/g, ''),
    isUuidLike: (v) => /^[0-9a-fA-F-]{36}$/.test(String(v || '').replace(/[{}]/g, '')),
    resolveRepo: async () => ({
      pr: { title: 't', source: { commit: { hash: 'head-1' } } },
      workspaceSlug: 'ws',
      repoSlug: 'repo',
      repoUuid: 'repo-uuid',
      via: 'ws/repo',
    }),
    listPullRequestCommits: async () => [{ hash: 'head-1', message: 'feat\n\nBuilt-by: codestral-latest' }],
    getPullRequestDiff: async () => diffText,
    postPullRequestComment: async () => { commentsPosted += 1; },
    prHeadSha: (pr) => pr.source.commit.hash,
    currentUserRepoPermission: async () => {
      if (permissionThrows) throw new Error('permission API unavailable');
      return currentPermission;
    },
  },
};

process.env.OPENROUTER_API_KEY = 'test-key';

global.fetch = async (url, init) => {
  fetchCalls += 1;
  const body = JSON.parse(init.body);
  if (fetchMode === 'error500') {
    return { ok: false, status: 500, text: async () => '{"error":{"message":"upstream boom"}}' };
  }
  return {
    ok: true,
    status: 200,
    text: async () => JSON.stringify({
      id: 'gen-hardening',
      model: body.model,
      choices: [{ message: { content: JSON.stringify({ verdict: 'APPROVE', summary: 'ok', findings: [], risks: [] }) } }],
    }),
  };
};

const { runCrossReview, evaluateGate, MAX_DIFF_TOTAL_CHARS } = require('../src/core');
const { runReviewResolver, runForgeOnlyResolver, mergeCheckHandler } = require('../src/gate');
const { reviewWithFallback } = require('../src/reviewer');

const reqFor = (prId) => ({
  payload: { workspaceUuid: 'ws', repoUuid: 'repo-uuid', prId },
  context: { extension: {} },
});

test('resolver runReview: read-only invoker is refused before any provider call', async () => {
  currentPermission = 'read';
  const before = fetchCalls;
  const res = await runReviewResolver(reqFor(11));
  assert.equal(res.success, false);
  assert.equal(res.code, 'run_forbidden');
  assert.equal(fetchCalls, before, 'no provider spend for a forbidden run');
});

test('resolver runReview: unverifiable permission fails closed', async () => {
  permissionThrows = true;
  const res = await runReviewResolver(reqFor(11));
  assert.equal(res.success, false);
  assert.equal(res.code, 'run_permission_unverifiable');
  permissionThrows = false;
});

test('resolver runForgeOnly: read-only invoker is refused too', async () => {
  currentPermission = 'read';
  const res = await runForgeOnlyResolver(reqFor(11));
  assert.equal(res.success, false);
  assert.equal(res.code, 'run_forbidden');
});

test('resolver runReview: write invoker can run (judge path unaffected)', async () => {
  currentPermission = 'write';
  const res = await runReviewResolver(reqFor(12));
  assert.equal(res.success, true, JSON.stringify(res));
  assert.equal(res.verdict, 'APPROVE');
  currentPermission = 'admin';
});

test('served-model identifier missing: candidate discarded, next candidate serves', async () => {
  const seen = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    seen.push(body.model);
    const withModel = seen.length > 1;
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        id: 'gen-nomodel',
        ...(withModel ? { model: body.model } : {}),
        choices: [{ message: { content: JSON.stringify({ verdict: 'APPROVE', summary: 'ok', findings: [], risks: [] }) } }],
      }),
    };
  };
  const res = await reviewWithFallback({
    apiKeys: { openrouter: 'k' },
    diff: 'x',
    builder: 'codestral-latest',
    builderFamily: 'mistral',
    fetchImpl,
  });
  assert.equal(seen.length, 2, 'first candidate discarded for missing served model');
  assert.equal(res.family, 'google-gemma');
  assert.equal(res.actualModel, 'google/gemma-4-31b-it:free');
});

test('failed runs consume the per-head attempt cap (3) and then refuse', async () => {
  fetchMode = 'error500';
  const key = 'verdict-attempts:repo-uuid:13:head-1';
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    await assert.rejects(
      runCrossReview({ workspaceUuid: 'ws', repoUuid: 'repo-uuid', prId: 13 }),
      (e) => e.status === 500,
    );
    assert.equal(store.get(key).attempts, attempt, `attempt ${attempt} consumed despite failure`);
  }
  const before = fetchCalls;
  await assert.rejects(
    runCrossReview({ workspaceUuid: 'ws', repoUuid: 'repo-uuid', prId: 13 }),
    (e) => e.code === 'attempt_limit_reached',
  );
  assert.equal(fetchCalls, before, 'no provider spend once the failed-run cap is reached');
  fetchMode = 'ok';
});

test('oversize diff is refused before any provider spend and consumes no attempt', async () => {
  diffText = 'x'.repeat(MAX_DIFF_TOTAL_CHARS + 1);
  const before = fetchCalls;
  await assert.rejects(
    runCrossReview({ workspaceUuid: 'ws', repoUuid: 'repo-uuid', prId: 14 }),
    (e) => e.code === 'diff_too_large' && e.status === 413,
  );
  assert.equal(fetchCalls, before);
  assert.equal(store.get('verdict-attempts:repo-uuid:14:head-1'), undefined);
  diffText = 'diff --git a/a.js b/a.js\n+const a = 1;\n';
});

test('evaluateGate: a stored placeholder verdict can never pass', () => {
  const decision = evaluateGate({
    record: {
      verdict: 'APPROVE',
      placeholder: true,
      createdAt: new Date().toISOString(),
      headSha: 'head-1',
      builderFamily: 'mistral',
      reviewerFamily: 'anthropic-claude',
      reviewerModel: 'placeholder (disabled)',
    },
    currentHeadSha: 'head-1',
    hasAiTrailer: true,
    builderFamilyKnown: true,
    policyMode: 'block',
    nowMs: Date.now(),
  });
  assert.equal(decision.success, false);
  assert.match(decision.message, /placeholder/);
});

test('merge check: empty-diff PR is exempt instead of permanently blocked', async () => {
  diffText = '';
  const res = await mergeCheckHandler({
    workspace: { uuid: 'ws' },
    repository: { uuid: 'repo-uuid' },
    pullrequest: { id: 15 },
  });
  assert.equal(res.success, true);
  assert.match(res.message, /empty diff/);
  diffText = 'diff --git a/a.js b/a.js\n+const a = 1;\n';
});
