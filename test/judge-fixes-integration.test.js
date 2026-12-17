'use strict';

/**
 * Integration test for the judge-review fix round against runCrossReview
 * with stubbed Forge storage / Bitbucket / provider fetch (sequential
 * shared state, declaration order):
 *  - anchored inline comments posted for findings with file+line,
 *  - flat audit comment still posts first and verdict stores after,
 *  - force attempts capped at 3 per head SHA (4th force returns the
 *    stored verdict with attemptLimitReached, no provider call),
 *  - attempt history appended per new review, resets on a new head.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');

const store = new Map();
const order = [];
const inlineCalls = [];
let headSha = 'head-one';
let fetchCalls = 0;

const apiPath = require.resolve('@forge/api');
require.cache[apiPath] = {
  id: apiPath,
  filename: apiPath,
  loaded: true,
  exports: {
    storage: {
      get: async (k) => (store.has(k) ? store.get(k) : null),
      set: async (k, v) => { order.push(`store:${k}`); store.set(k, v); },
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
      pr: { title: 't', source: { commit: { hash: headSha } } },
      workspaceSlug: 'ws',
      repoSlug: 'repo',
      repoUuid: 'repo-uuid',
      via: 'ws/repo',
    }),
    listPullRequestCommits: async () => [{
      hash: headSha,
      message: 'feat\n\nBuilt-by: codestral-latest (Mistral Vibe)',
    }],
    getPullRequestDiff: async () => 'diff --git a/x.js b/x.js\n+++ b/x.js\n@@ -0,0 +1 @@\n+const a = 1;\n',
    postPullRequestComment: async () => { order.push('comment'); },
    postInlinePullRequestComment: async (ws, repo, prId, md, path, line) => {
      order.push('inline');
      inlineCalls.push({ md, path, line });
    },
    prHeadSha: (pr) => pr.source.commit.hash,
  },
};

process.env.OPENROUTER_API_KEY = 'test-key';
global.fetch = async () => {
  fetchCalls += 1;
  return {
    ok: true,
    status: 200,
    text: async () => JSON.stringify({
      id: 'gen-test',
      model: 'meta/muse-ember-1.1:free',
      choices: [{
        message: {
          content: JSON.stringify({
            verdict: 'APPROVE',
            summary: 'looks fine',
            findings: [{ severity: 'major', file: 'x.js', line: 1, problem: 'p', fix: 'f' }],
            risks: [],
          }),
        },
      }],
    }),
  };
};

let forgeCalls = 0;
const forgeChatStub = async () => {
  forgeCalls += 1;
  return {
    choices: [{ message: { content: JSON.stringify({ verdict: 'APPROVE', summary: 'forge ok', findings: [], risks: [] }) } }],
    usage: { input_tokens: 5, output_tokens: 3, total_tokens: 8 },
  };
};

const { runCrossReview, MAX_ATTEMPTS_PER_SHA } = require('../src/core');

test('first review: attempts=1, inline comment posted, comment before inline before store', async () => {
  const rec = await runCrossReview({ workspaceUuid: 'ws', repoUuid: 'repo-uuid', prId: 7, forgeChat: forgeChatStub });
  assert.equal(rec.verdict, 'REQUEST_CHANGES', 'major finding must override an inconsistent provider APPROVE');
  assert.equal(rec.forgeReview.verdict, 'APPROVE', 'pass 2 Forge review ran');
  assert.equal(rec.forgeReview.reviewerFamily, 'anthropic-claude');
  assert.equal(forgeCalls, 1);
  assert.equal(rec.attempts, 1);
  assert.equal(rec.inlinePosted, 1);
  assert.equal(inlineCalls.length, 1);
  assert.deepEqual(inlineCalls[0], { md: '- major: p Fix: f', path: 'x.js', line: 1 });
  assert.ok(order.indexOf('comment') < order.indexOf('inline'), 'flat audit comment posts before inline comments');
  assert.ok(order.indexOf('inline') < order.indexOf('store:verdict:repo-uuid:7'), 'inline comments post before the verdict store');
  assert.ok(
    order.indexOf('store:verdict:repo-uuid:7') < order.indexOf('store:verdict-history:repo-uuid:7'),
    'verdict stores before attempt history'
  );
  assert.equal(store.get('verdict-history:repo-uuid:7').length, 1);
});

test('force re-reviews count attempts 2 and 3 for the same head', async () => {
  const before = fetchCalls;
  const r2 = await runCrossReview({ workspaceUuid: 'ws', repoUuid: 'repo-uuid', prId: 7, forgeChat: forgeChatStub, force: true });
  assert.equal(r2.attempts, 2);
  const r3 = await runCrossReview({ workspaceUuid: 'ws', repoUuid: 'repo-uuid', prId: 7, forgeChat: forgeChatStub, force: true });
  assert.equal(r3.attempts, 3);
  assert.equal(fetchCalls, before + 2);
  assert.equal(store.get('verdict-history:repo-uuid:7').length, 3);
});

test('force beyond the cap returns stored verdict with attemptLimitReached and no provider call', async () => {
  const before = fetchCalls;
  const forgeBefore = forgeCalls;
  const capped = await runCrossReview({ workspaceUuid: 'ws', repoUuid: 'repo-uuid', prId: 7, forgeChat: forgeChatStub, force: true });
  assert.equal(capped.cached, true);
  assert.equal(capped.attemptLimitReached, true);
  assert.equal(capped.attempts, MAX_ATTEMPTS_PER_SHA);
  assert.equal(fetchCalls, before, 'no review-shopping past the cap');
  assert.equal(forgeCalls, forgeBefore, 'no Forge pass past the cap either');
  assert.equal(store.get('verdict-history:repo-uuid:7').length, 3, 'no new attempt recorded');
});

test('a new head SHA resets the attempt budget', async () => {
  headSha = 'head-two';
  const rec = await runCrossReview({ workspaceUuid: 'ws', repoUuid: 'repo-uuid', prId: 7, forgeChat: forgeChatStub, force: true });
  assert.equal(rec.attempts, 1);
  assert.equal(rec.headSha, 'head-two');
  const history = store.get('verdict-history:repo-uuid:7');
  assert.equal(history.length, 4);
  assert.equal(history[3].headSha, 'head-two');
});
