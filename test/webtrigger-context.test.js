'use strict';

/**
 * Path B prerequisites in the Bitbucket app:
 *  - webtrigger action=context returns the shared buildPrContext shape
 *    (parity with the MCP get-pr-context handler),
 *  - tiered tokens: companion token may use context/run-review/verdict
 *    only (403 on policy/description), admin token everything, wrong
 *    token 401, neither configured 503, constant-time comparison.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');

const apiPath = require.resolve('@forge/api');
require.cache[apiPath] = {
  id: apiPath,
  filename: apiPath,
  loaded: true,
  exports: {
    storage: { get: async () => null, set: async () => {} },
    route: () => ({}),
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
      pr: {
        title: 'feat: demo',
        source: { commit: { hash: 'h1' }, branch: { name: 'demo/x' } },
        destination: { branch: { name: 'main' } },
      },
      workspaceSlug: 'ws',
      repoSlug: 'repo',
      repoUuid: 'repo-uuid',
      via: 'ws/repo',
    }),
    listPullRequestCommits: async () => [{
      hash: 'h1',
      message: 'feat\n\nBuilt-by: codestral-latest (Mistral Vibe)',
    }],
    prHeadSha: (pr) => pr.source.commit.hash,
  },
};

process.env.OPENROUTER_API_KEY = 'test-key'; // key-aware preview: Muse is first choice
process.env.REVIEWRELAY_TRIGGER_TOKEN = 'admin-test-token';
process.env.REVIEWRELAY_COMPANION_TOKEN = 'companion-test-token';

const { webtriggerHandler, tokenTierFor, tokenMatches } = require('../src/gate');

function ctxEvent(token, query) {
  return {
    headers: { 'x-reviewrelay-token': token },
    queryParameters: { workspaceUuid: 'ws', repoUuid: 'repo-uuid', prId: '8', ...query },
  };
}

test('tokenTierFor matrix + tokenMatches length guard', () => {
  assert.equal(tokenTierFor('admin-test-token'), 'admin');
  assert.equal(tokenTierFor('companion-test-token'), 'companion');
  assert.equal(tokenTierFor('wrong'), null);
  assert.equal(tokenTierFor(''), null);
  assert.equal(tokenMatches('abc', 'abd'), false);
  assert.equal(tokenMatches('abc', 'abcd'), false);
  assert.equal(tokenMatches('abc', 'abc'), true);
  const admin = process.env.REVIEWRELAY_TRIGGER_TOKEN;
  const companion = process.env.REVIEWRELAY_COMPANION_TOKEN;
  delete process.env.REVIEWRELAY_TRIGGER_TOKEN;
  delete process.env.REVIEWRELAY_COMPANION_TOKEN;
  try {
    assert.equal(tokenTierFor('anything'), 'disabled');
  } finally {
    process.env.REVIEWRELAY_TRIGGER_TOKEN = admin;
    process.env.REVIEWRELAY_COMPANION_TOKEN = companion;
  }
});

test('webtrigger context with companion token returns shared buildPrContext shape', async () => {
  const res = await webtriggerHandler(ctxEvent('companion-test-token', { action: 'context' }));
  assert.equal(res.statusCode, 200);
  const body = JSON.parse(res.body);
  assert.equal(body.pullRequestId, 8);
  assert.equal(body.builderFamily, 'mistral');
  assert.equal(body.trailerPresent, true);
  assert.equal(body.builderFamilyKnown, true);
  assert.equal(body.suggestedReviewer.family, 'meta-muse');
  assert.equal(body.headSha, 'h1');
});

test('companion token is forbidden from policy and description actions (403)', async () => {
  const policy = await webtriggerHandler(ctxEvent('companion-test-token', { action: 'policy' }));
  assert.equal(policy.statusCode, 403);
  assert.equal(JSON.parse(policy.body).code, 'forbidden_action');
  const desc = await webtriggerHandler(ctxEvent('companion-test-token', { action: 'set-pr-description', description: 'x' }));
  assert.equal(desc.statusCode, 403);
  const legacy = await webtriggerHandler(ctxEvent('companion-test-token', { action: 'get-pr' }));
  assert.equal(legacy.statusCode, 403);
});

test('admin token passes tier gate for policy action (400 on missing mode is downstream)', async () => {
  // With ids present and no mode, policy action reads stored mode via stub
  // storage (null) and resolves env/default without touching Bitbucket.
  const res = await webtriggerHandler(ctxEvent('admin-test-token', { action: 'policy' }));
  assert.equal(res.statusCode, 200);
  assert.equal(JSON.parse(res.body).mode, 'block');
});

test('query-string token alone is rejected (header-only tokens)', async () => {
  const res = await webtriggerHandler({
    headers: {},
    queryParameters: { action: 'context', workspaceUuid: 'ws', repoUuid: 'repo-uuid', prId: '8', token: 'companion-test-token' },
  });
  assert.equal(res.statusCode, 401);
  const bodyToken = await webtriggerHandler({
    headers: {},
    body: { action: 'context', workspaceUuid: 'ws', repoUuid: 'repo-uuid', prId: 8, token: 'companion-test-token' },
  });
  assert.equal(bodyToken.statusCode, 401);
});

test('wrong token -> 401; both tokens unset -> 503', async () => {
  const wrong = await webtriggerHandler(ctxEvent('nope', { action: 'context' }));
  assert.equal(wrong.statusCode, 401);
  const admin = process.env.REVIEWRELAY_TRIGGER_TOKEN;
  const companion = process.env.REVIEWRELAY_COMPANION_TOKEN;
  delete process.env.REVIEWRELAY_TRIGGER_TOKEN;
  delete process.env.REVIEWRELAY_COMPANION_TOKEN;
  try {
    const disabled = await webtriggerHandler(ctxEvent('anything', { action: 'context' }));
    assert.equal(disabled.statusCode, 503);
  } finally {
    process.env.REVIEWRELAY_TRIGGER_TOKEN = admin;
    process.env.REVIEWRELAY_COMPANION_TOKEN = companion;
  }
});
