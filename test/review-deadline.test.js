'use strict';

/**
 * H-2 (2026-12-17 adversarial review): the review deadline must be anchored
 * at FUNCTION ENTRY, not at post-diff-fetch time. Pre-review work (identity
 * resolution, commit walk, diff fetch) previously consumed the tail reserve,
 * so a slow fetch let the reviewer run into the platform 25s cap while the
 * comment/store tail was still pending.
 *
 * Regression: with timeoutMs=5000 and a 1.5s diff fetch, the old relative
 * budget granted the reviewer a fresh 5s AFTER the fetch (run succeeds);
 * the entry-anchored deadline (5000-4000=1000ms tail-inclusive) is already
 * exhausted by the fetch, so the run fails fast with no verdict stored.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');

const store = new Map();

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
    resolveRepo: async () => ({
      pr: { title: 't', source: { commit: { hash: 'abc123head' } } },
      workspaceSlug: 'ws',
      repoSlug: 'repo',
      repoUuid: 'repo-uuid',
      via: 'ws/repo',
    }),
    listPullRequestCommits: async () => [{
      hash: 'abc123head',
      message: 'feat\n\nBuilt-by: codestral-latest',
    }],
    // Simulates a slow identity/diff phase (1.5s of the 5s budget).
    getPullRequestDiff: async () => {
      await new Promise((r) => setTimeout(r, 1500));
      return 'diff';
    },
    postPullRequestComment: async () => { throw new Error('no comment should be posted on a timed-out run'); },
    prHeadSha: (pr) => pr.source.commit.hash,
  },
};

process.env.OPENROUTER_API_KEY = 'test-key';

const { runCrossReview } = require('../src/core');

test('runCrossReview: entry-anchored deadline — slow pre-review work exhausts the budget and fails fast', async () => {
  await assert.rejects(
    runCrossReview({ workspaceUuid: 'ws', repoUuid: 'repo-uuid', prId: 2, timeoutMs: 5000, mode: 'primary' }),
    (e) => {
      assert.equal(e.code, 'timeout', 'fails with the reviewer-budget timeout, not a platform kill');
      assert.ok(e.message.includes('budget exhausted'), `unexpected message: ${e.message}`);
      return true;
    }
  );
  assert.equal(store.get('verdict:repo-uuid:2'), undefined, 'no verdict stored on a timed-out run');
});
