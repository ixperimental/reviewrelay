'use strict';

/**
 * MCP handler tests with stubbed @forge/api storage and Bitbucket client.
 * Regression: getPrContextHandler must return the same structured
 * {error, code} shape as requestCrossReviewHandler instead of throwing
 * raw Bitbucket errors to the MCP runtime.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');

// Preview suggestion is configuration-aware (keyless providers skipped):
// a configured OpenRouter key makes Muse the expected first choice.
process.env.OPENROUTER_API_KEY = 'test-key';

const apiPath = require.resolve('@forge/api');
require.cache[apiPath] = {
  id: apiPath,
  filename: apiPath,
  loaded: true,
  exports: { storage: { get: async () => null, set: async () => {} } },
};

let resolveImpl = null;
let listImpl = null;
const bbPath = require.resolve('../src/bitbucket');
require.cache[bbPath] = {
  id: bbPath,
  filename: bbPath,
  loaded: true,
  exports: {
    unwrap: (u) => String(u || '').replace(/[{}]/g, ''),
    resolveRepo: (...args) => resolveImpl(...args),
    listPullRequestCommits: (...args) => listImpl(...args),
    prHeadSha: (pr) => pr && pr.source && pr.source.commit && pr.source.commit.hash,
  },
};

const { getPrContextHandler } = require('../src/mcp');

test('getPrContext returns structured error shape on repo resolution failure', async () => {
  resolveImpl = async () => {
    const err = new Error('Bitbucket repo resolution failed for PR 9');
    err.code = 'repo_not_found';
    err.status = 404;
    throw err;
  };
  const out = await getPrContextHandler({ payload: { workspaceUuid: 'ws', repoUuid: 'r', prId: 9 } });
  assert.deepEqual(out, { error: 'Bitbucket repo resolution failed for PR 9', code: 'repo_not_found' });
});

test('getPrContext returns builder identity and suggested cross-family reviewer', async () => {
  resolveImpl = async () => ({
    pr: {
      title: 'feat: demo',
      source: { commit: { hash: 'abc123head' }, branch: { name: 'demo/x' } },
      destination: { branch: { name: 'main' } },
    },
    workspaceSlug: 'ws',
    repoSlug: 'repo',
    repoUuid: 'repo-uuid',
  });
  listImpl = async () => [{ hash: 'abc123head', message: 'feat\n\nBuilt-by: codestral-latest (Mistral Vibe)' }];
  const out = await getPrContextHandler({ payload: { workspaceUuid: 'ws', repoUuid: 'r', prId: 9 } });
  assert.equal(out.pullRequestId, 9);
  assert.equal(out.headSha, 'abc123head');
  assert.equal(out.builderFamily, 'mistral');
  assert.deepEqual(out.builderFamilies, ['mistral']);
  assert.equal(out.suggestedReviewer.model, 'meta/muse-ember-1.1:free');
  assert.equal(out.suggestedReviewer.family, 'meta-muse');
});

test('getPrContext validates required ids', async () => {
  const out = await getPrContextHandler({ payload: {} });
  assert.deepEqual(out, { error: 'workspaceUuid, repoUuid and prId are required.' });
});

test('direct-payload invocation shape (real Forge action calling convention)', async () => {
  resolveImpl = async () => ({
    pr: {
      title: 'feat: demo',
      source: { commit: { hash: 'abc123head' }, branch: { name: 'demo/x' } },
      destination: { branch: { name: 'main' } },
    },
    workspaceSlug: 'ws',
    repoSlug: 'repo',
    repoUuid: 'repo-uuid',
  });
  listImpl = async () => [{ hash: 'abc123head', message: 'feat\n\nBuilt-by: codestral-latest (Mistral Vibe)' }];
  // Real action invocation: inputs are the first argument directly, no wrapper.
  const out = await getPrContextHandler({ workspaceUuid: 'ws', repoUuid: 'repo-uuid', prId: 8 });
  assert.equal(out.pullRequestId, 8);
  assert.equal(out.builderFamily, 'mistral');
  assert.equal(out.suggestedReviewer.family, 'meta-muse');
});
