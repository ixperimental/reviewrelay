'use strict';

/**
 * Forge-only run (modal separate button path): stubbed storage/Bitbucket,
 * injected forgeChat. Covers: standalone run stores ONLY the forge record
 * (gate record untouched), posts its own comment, per-head attempt cap,
 * and same-family (Claude builder) skip with no call/comment/storage.
 * Tests run sequentially in declaration order (shared stub state).
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');

const store = new Map();
let capturedComment = null;
let builderTrailer = 'Built-by: codestral-latest (Mistral Vibe)';
let forgeCalls = 0;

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
      pr: { title: 't', source: { commit: { hash: 'forge-head' }, branch: { name: 'demo/x' } } },
      workspaceSlug: 'ws',
      repoSlug: 'repo',
      repoUuid: 'repo-uuid',
      via: 'ws/repo',
    }),
    listPullRequestCommits: async () => [{ hash: 'forge-head', message: `feat\n\n${builderTrailer}` }],
    getPullRequestDiff: async () => 'diff --git a/x.js b/x.js\n+++ b/x.js\n@@ -0,0 +1 @@\n+const a = 1;\n',
    postPullRequestComment: async (ws, repo, prId, md) => { capturedComment = md; },
    prHeadSha: (pr) => pr.source.commit.hash,
  },
};

const forgeChatStub = async () => {
  forgeCalls += 1;
  return {
    choices: [{ message: { content: JSON.stringify({ verdict: 'APPROVE', summary: 'forge ok', findings: [], risks: [] }) } }],
    usage: { input_tokens: 5, output_tokens: 3, total_tokens: 8 },
  };
};

const { runForgeOnly } = require('../src/core');

test('forge-only run: stores separate record, posts own comment, gate record untouched', async () => {
  const rec = await runForgeOnly({ workspaceUuid: 'ws', repoUuid: 'repo-uuid', prId: 9, forgeChat: forgeChatStub });
  assert.equal(rec.verdict, 'APPROVE');
  assert.equal(rec.attempts, 1);
  assert.equal(rec.reviewerFamily, 'anthropic-claude');
  assert.equal(forgeCalls, 1);
  assert.ok(capturedComment.includes('Forge LLM review (pass 2, informational)'));
  assert.ok(!capturedComment.includes('Pass 3 of 3'), 'standalone forge comment has no Rovo section');
  assert.equal(store.get('forge-verdict:repo-uuid:9').verdict, 'APPROVE');
  assert.equal(store.get('verdict:repo-uuid:9'), undefined, 'gate verdict record untouched');
});

test('forge-only force re-runs count attempts and respect the per-head cap', async () => {
  const r2 = await runForgeOnly({ workspaceUuid: 'ws', repoUuid: 'repo-uuid', prId: 9, force: true, forgeChat: forgeChatStub });
  assert.equal(r2.attempts, 2);
  const r3 = await runForgeOnly({ workspaceUuid: 'ws', repoUuid: 'repo-uuid', prId: 9, force: true, forgeChat: forgeChatStub });
  assert.equal(r3.attempts, 3);
  const before = forgeCalls;
  const capped = await runForgeOnly({ workspaceUuid: 'ws', repoUuid: 'repo-uuid', prId: 9, force: true, forgeChat: forgeChatStub });
  assert.equal(capped.attemptLimitReached, true);
  assert.equal(capped.attempts, 3);
  assert.equal(forgeCalls, before, 'no billed call past the cap');
});

test('forge-only stale cache (>24h) cannot bypass the per-head cap without force', async () => {
  const key = 'forge-verdict:repo-uuid:9';
  const stale = { ...store.get(key), createdAt: new Date(Date.now() - 25 * 3600 * 1000).toISOString() };
  store.set(key, stale);
  const before = forgeCalls;
  const rec = await runForgeOnly({ workspaceUuid: 'ws', repoUuid: 'repo-uuid', prId: 9, forgeChat: forgeChatStub });
  assert.equal(rec.cached, true);
  assert.equal(rec.attemptLimitReached, true, 'staleness never unlocks an extra attempt past the cap');
  assert.equal(rec.attempts, 3);
  assert.equal(forgeCalls, before, 'no billed Forge call past the cap even when the stored record is stale');
});

test('Claude-built PR: forge-only skips without calling, commenting, or storing', async () => {
  builderTrailer = 'Built-by: claude-opus-4-8 (Claude Code)';
  const commentBefore = capturedComment;
  const callsBefore = forgeCalls;
  const rec = await runForgeOnly({ workspaceUuid: 'ws', repoUuid: 'repo-uuid', prId: 9, force: true, forgeChat: forgeChatStub });
  assert.equal(rec.skipped, true);
  assert.match(rec.reason, /Claude-only/);
  assert.equal(forgeCalls, callsBefore);
  assert.equal(capturedComment, commentBefore, 'no comment posted for a skipped pass');
});
