/**
 * Batch-2 code review fixes (2026-12-18 external review):
 *  - withTimeout clears its timer when the wrapped promise settles early
 *    (no dangling 24s/52s timers in warm Forge containers)
 *  - builderFromCommits counts EVERY Built-by trailer in a commit, not just
 *    the last one (multi-trailer commits credit each builder)
 *  - malformed prIds (-1, 1.5) are rejected (webtrigger 400 / mcp null)
 *  - an empty diff fails closed with 'empty_diff' instead of spending an
 *    LLM call on an empty chunk
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');

const storage = new Map();

const apiPath = require.resolve('@forge/api');
require.cache[apiPath] = {
  id: apiPath,
  filename: apiPath,
  loaded: true,
  exports: {
    storage: {
      get: async (k) => (storage.has(k) ? storage.get(k) : null),
      set: async (k, v) => { storage.set(k, v); },
    },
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
    isUuidLike: (v) => /^[0-9a-fA-F-]{36}$/.test(String(v || '').replace(/[{}]/g, '')),
    resolveRepo: async () => ({
      pr: { title: 't', source: { commit: { hash: 'abc123head' } } },
      workspaceSlug: 'ws',
      repoSlug: 'repo',
      repoUuid: 'repo-uuid',
      via: 'ws/repo',
    }),
    resolveRepoUuid: async () => ({ repoUuid: 'repo-uuid', workspaceSlug: 'ws', repoSlug: 'repo', via: 'uuid' }),
    currentUserRepoPermission: async () => 'admin',
    listPullRequestCommits: async () => [{
      hash: 'abc123head',
      message: 'feat\n\nBuilt-by: codestral-latest (family: mistral)',
    }],
    getPullRequestDiff: async () => '',
    postPullRequestComment: async () => { throw new Error('should not post a comment'); },
    prHeadSha: (pr) => pr.source.commit.hash,
  },
};

process.env.REVIEWRELAY_TRIGGER_TOKEN = 'admin-token';
process.env.OPENROUTER_API_KEY = 'test-key';
global.fetch = async () => {
  throw new Error('LLM must not be called for an empty diff');
};

const { withTimeout } = require('../src/gate');
const { webtriggerHandler } = require('../src/gate');
const { mcpContext } = require('../src/mcp');
const { builderFromCommits } = require('../src/trailers');
const { runCrossReview } = require('../src/core');

test('withTimeout: clears the timer when the wrapped promise settles early', async () => {
  const realClearTimeout = global.clearTimeout;
  let cleared = 0;
  global.clearTimeout = (...args) => { cleared += 1; return realClearTimeout(...args); };
  try {
    const out = await withTimeout(Promise.resolve('fast'), 60000, 'test');
    assert.equal(out, 'fast');
    assert.ok(cleared >= 1, 'clearTimeout called after early settlement');
  } finally {
    global.clearTimeout = realClearTimeout;
  }
});

test('withTimeout: clears the timer when the wrapped promise rejects early', async () => {
  const realClearTimeout = global.clearTimeout;
  let cleared = 0;
  global.clearTimeout = (...args) => { cleared += 1; return realClearTimeout(...args); };
  try {
    await assert.rejects(
      withTimeout(Promise.reject(new Error('boom')), 60000, 'test'),
      /boom/
    );
    assert.ok(cleared >= 1, 'clearTimeout called after early rejection');
  } finally {
    global.clearTimeout = realClearTimeout;
  }
});

test('withTimeout: still rejects with timeout code when the promise hangs', async () => {
  await assert.rejects(
    withTimeout(new Promise(() => {}), 20, 'hang'),
    (e) => e.code === 'timeout' && e.status === 503
  );
});

test('builderFromCommits: two Built-by trailers in one commit both count', () => {
  // Commit 1 co-built by a+b; commit 2 by a alone. 'a' is dominant (2 vs 1).
  // Pre-fix behavior counted only the LAST trailer of commit 1 ('b'),
  // producing a 1-1 tie that firstSeen resolved in favour of 'b'.
  const commits = [
    { message: 'feat: one\n\nBuilt-by: model-a (family: mistral)\nBuilt-by: model-b (family: zhipu-glm)' },
    { message: 'fix: two\n\nBuilt-by: model-a (family: mistral)' },
  ];
  const id = builderFromCommits(commits);
  // Trailer values keep their raw annotation suffix; match on the model name.
  assert.ok(id.builder && id.builder.startsWith('model-a'), `dominant builder is model-a, got ${id.builder}`);
  assert.equal(id.builderFamily, 'mistral');
  assert.ok(id.builders.some((b) => b.startsWith('model-a')) && id.builders.some((b) => b.startsWith('model-b')));
  assert.deepEqual(id.builderFamilies.slice().sort(), ['mistral', 'zhipu-glm']);
});

test('webtrigger: malformed prId (-1) rejected with 400 invalid_pr_id', async () => {
  const res = await webtriggerHandler({
    headers: { 'X-ReviewRelay-Token': 'admin-token' },
    queryParameters: { action: 'get-pr', workspaceUuid: 'ws', repoUuid: 'repo-uuid', prId: '-1' },
  });
  assert.equal(res.statusCode, 400);
  assert.equal(JSON.parse(res.body).code, 'invalid_pr_id');
});

test('webtrigger: non-integer prId (1.5) rejected with 400 invalid_pr_id', async () => {
  const res = await webtriggerHandler({
    headers: { 'X-ReviewRelay-Token': 'admin-token' },
    queryParameters: { action: 'get-pr', workspaceUuid: 'ws', repoUuid: 'repo-uuid', prId: '1.5' },
  });
  assert.equal(res.statusCode, 400);
  assert.equal(JSON.parse(res.body).code, 'invalid_pr_id');
});

test('mcp: malformed prId (-1) normalizes to null (fail closed as missing)', () => {
  const ctx = mcpContext({ payload: { workspaceUuid: 'ws', repoUuid: 'repo', prId: '-1' } });
  assert.equal(ctx.prId, null);
  const ctx2 = mcpContext({ payload: { workspaceUuid: 'ws', repoUuid: 'repo', prId: '1.5' } });
  assert.equal(ctx2.prId, null);
  const ok = mcpContext({ payload: { workspaceUuid: 'ws', repoUuid: 'repo', prId: '42' } });
  assert.equal(ok.prId, 42);
});

test('runCrossReview: empty diff fails closed with empty_diff, no LLM call', async () => {
  await assert.rejects(
    runCrossReview({ workspaceUuid: 'ws', repoUuid: 'repo-uuid', prId: 2, forgeChat: async () => { throw new Error('no LLM'); } }),
    (e) => e.code === 'empty_diff' && /empty/i.test(e.message)
  );
});
