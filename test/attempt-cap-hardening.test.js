'use strict';

/**
 * Attempt-cap hardening (#7):
 *  - a stale verdict (force=false) cannot bypass the per-head cap,
 *  - pruning the capped audit history never restores a head's attempt budget,
 *  - a stale verdict BELOW the cap still re-runs without force,
 *  - concurrent runs for the same PR/head are refused with 409 and do not
 *    issue duplicate billed provider calls.
 * Tests share stub state and run sequentially in declaration order.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');

const store = new Map();
const heads = new Map();
let fetchCalls = 0;
let providerDelayMs = 0;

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
    resolveRepo: async (ws, repo, prId) => ({
      pr: { title: 't', source: { commit: { hash: heads.get(Number(prId)) } } },
      workspaceSlug: 'ws',
      repoSlug: 'repo',
      repoUuid: 'repo-uuid',
      via: 'ws/repo',
    }),
    listPullRequestCommits: async (ws, repo, prId) => [{
      hash: heads.get(Number(prId)),
      message: 'feat\n\nBuilt-by: codestral-latest (Mistral Vibe)',
    }],
    getPullRequestDiff: async () => 'x'.repeat(20),
    postPullRequestComment: async () => {},
    prHeadSha: (pr) => pr.source.commit.hash,
  },
};

process.env.OPENROUTER_API_KEY = 'test-key';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
global.fetch = async () => {
  fetchCalls += 1;
  if (providerDelayMs > 0) await sleep(providerDelayMs);
  return {
    ok: true,
    status: 200,
    text: async () => JSON.stringify({
      id: 'gen-attempt-test',
      model: 'meta/muse-ember-1.1:free',
      choices: [{
        message: {
          content: JSON.stringify({ verdict: 'APPROVE', summary: 'ok', findings: [], risks: [] }),
        },
      }],
    }),
  };
};

const { runCrossReview, MAX_ATTEMPTS_PER_SHA, HISTORY_CAP } = require('../src/core');

test('stale stored verdict cannot bypass the attempt cap when force=false', async () => {
  heads.set(22, 'head-stale-cap');
  await runCrossReview({ workspaceUuid: 'ws', repoUuid: 'repo-uuid', prId: 22, mode: 'primary' });
  await runCrossReview({ workspaceUuid: 'ws', repoUuid: 'repo-uuid', prId: 22, mode: 'primary', force: true });
  const third = await runCrossReview({ workspaceUuid: 'ws', repoUuid: 'repo-uuid', prId: 22, mode: 'primary', force: true });
  assert.equal(third.attempts, MAX_ATTEMPTS_PER_SHA);
  assert.equal(store.get('verdict-attempts:repo-uuid:22:head-stale-cap').attempts, MAX_ATTEMPTS_PER_SHA);

  const key = 'verdict:repo-uuid:22';
  store.set(key, { ...store.get(key), createdAt: new Date(Date.now() - 25 * 3600 * 1000).toISOString() });
  const before = fetchCalls;
  const capped = await runCrossReview({ workspaceUuid: 'ws', repoUuid: 'repo-uuid', prId: 22, mode: 'primary' });
  assert.equal(capped.cached, true);
  assert.equal(capped.attemptLimitReached, true, 'staleness never unlocks an extra attempt past the cap');
  assert.equal(capped.attempts, MAX_ATTEMPTS_PER_SHA);
  assert.equal(fetchCalls, before, 'no provider call past the cap');
});

test('pruning the attempt history does not restore a revisited head budget', async () => {
  heads.set(23, 'head-prune');
  await runCrossReview({ workspaceUuid: 'ws', repoUuid: 'repo-uuid', prId: 23, mode: 'primary' });
  await runCrossReview({ workspaceUuid: 'ws', repoUuid: 'repo-uuid', prId: 23, mode: 'primary', force: true });
  await runCrossReview({ workspaceUuid: 'ws', repoUuid: 'repo-uuid', prId: 23, mode: 'primary', force: true });

  // Simulate HISTORY_CAP pruning: the head's entries are gone from the
  // audit list, but the authoritative per-head counter remains.
  const historyKey = 'verdict-history:repo-uuid:23';
  store.set(historyKey, Array.from({ length: HISTORY_CAP }, (_, i) => ({
    headSha: `other-head-${i}`,
    verdict: 'APPROVE',
  })));
  const before = fetchCalls;
  const capped = await runCrossReview({ workspaceUuid: 'ws', repoUuid: 'repo-uuid', prId: 23, mode: 'primary', force: true });
  assert.equal(capped.cached, true);
  assert.equal(capped.attemptLimitReached, true);
  assert.equal(capped.attempts, MAX_ATTEMPTS_PER_SHA);
  assert.equal(fetchCalls, before, 'no provider call after history pruning');
});

test('stale verdict below the cap still re-runs without force', async () => {
  heads.set(24, 'head-stale-under');
  const first = await runCrossReview({ workspaceUuid: 'ws', repoUuid: 'repo-uuid', prId: 24, mode: 'primary' });
  assert.equal(first.attempts, 1);
  const key = 'verdict:repo-uuid:24';
  store.set(key, { ...store.get(key), createdAt: new Date(Date.now() - 25 * 3600 * 1000).toISOString() });
  const before = fetchCalls;
  const rec = await runCrossReview({ workspaceUuid: 'ws', repoUuid: 'repo-uuid', prId: 24, mode: 'primary' });
  assert.equal(rec.cached, undefined);
  assert.equal(rec.attempts, 2);
  assert.equal(fetchCalls, before + 1);
});

test('concurrent runs for the same PR/head: one review, one 409 review_in_progress', async () => {
  heads.set(25, 'head-concurrent');
  const before = fetchCalls;
  providerDelayMs = 40;
  try {
    const results = await Promise.allSettled([
      runCrossReview({ workspaceUuid: 'ws', repoUuid: 'repo-uuid', prId: 25, mode: 'primary' }),
      runCrossReview({ workspaceUuid: 'ws', repoUuid: 'repo-uuid', prId: 25, mode: 'primary' }),
    ]);
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    assert.equal(fulfilled.length, 1, 'exactly one run acquires the lease');
    assert.equal(rejected.length, 1, 'the concurrent run is refused');
    assert.equal(rejected[0].reason.code, 'review_in_progress');
    assert.equal(rejected[0].reason.status, 409);
    assert.equal(fulfilled[0].value.attempts, 1);
    assert.equal(fetchCalls, before + 1, 'no duplicate billed provider call');
  } finally {
    providerDelayMs = 0;
  }
});
