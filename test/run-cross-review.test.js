'use strict';

/**
 * Integration test for runCrossReview with stubbed @forge/api storage, a
 * stubbed Bitbucket client, and a stubbed global fetch (reviewer provider).
 * Covers: coverage-complete chunking of oversize diffs, builder-string
 * escaping in the audit comment, comment-before-store ordering, attempt
 * history, and cached dedupe.
 * Tests run sequentially in declaration order (shared stub state).
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');

const store = new Map();
const order = [];
let capturedComment = null;
let fetchCalls = 0;
let lastFetchBody = null;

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
      pr: { title: 't', source: { commit: { hash: 'abc123head' } } },
      workspaceSlug: 'ws',
      repoSlug: 'repo',
      repoUuid: 'repo-uuid',
      via: 'ws/repo',
    }),
    listPullRequestCommits: async () => [{
      hash: 'abc123head',
      message: 'feat\n\nBuilt-by: codestral-latest [Mandola](https://evil.example)',
    }],
    getPullRequestDiff: async () => 'x'.repeat(70000),
    postPullRequestComment: async (ws, repo, prId, md) => { order.push('comment'); capturedComment = md; },
    prHeadSha: (pr) => pr.source.commit.hash,
  },
};

process.env.OPENROUTER_API_KEY = 'test-key';
const forgeChatStub = async () => ({
  choices: [{ message: { content: JSON.stringify({ verdict: 'APPROVE', summary: 'forge ok', findings: [], risks: [] }) } }],
  usage: { input_tokens: 5, output_tokens: 3, total_tokens: 8 },
});
global.fetch = async (url, init) => {
  fetchCalls += 1;
  lastFetchBody = JSON.parse(init.body);
  return {
    ok: true,
    status: 200,
    text: async () => JSON.stringify({
      id: 'gen-test',
      model: 'meta/muse-ember-1.1:free',
      choices: [{ message: { content: JSON.stringify({ verdict: 'APPROVE', summary: 'ok', findings: [], risks: [] }) } }],
    }),
  };
};

const { runCrossReview } = require('../src/core');

test('runCrossReview: oversize diff chunked in full (no truncation), builder escaped, comment before store', async () => {
  const rec = await runCrossReview({ workspaceUuid: 'ws', repoUuid: 'repo-uuid', prId: 2, forgeChat: forgeChatStub });
  assert.equal(rec.verdict, 'APPROVE');
  assert.equal(rec.forgeReview.verdict, 'APPROVE', 'pass 2 Forge review recorded');
  assert.equal(rec.forgeReview.reviewerFamily, 'anthropic-claude');
  // 70k chars with no file headers -> sliced into 60k + 10k chunks, BOTH
  // reviewed: coverage-complete (diffTruncated stays false; the gate
  // blocks legacy slice-only records that carry diffTruncated=true).
  assert.equal(rec.diffTruncated, false);
  assert.equal(rec.diffComplete, true);
  assert.equal(rec.diffChunks, 2);
  assert.ok(lastFetchBody.messages[1].content.includes('[ReviewRelay chunk 2/2'), 'second chunk is labelled for the reviewer');
  assert.ok(!lastFetchBody.messages[1].content.includes('[TRUNCATED:'), 'no slice-truncation marker under chunking');
  assert.ok(capturedComment.includes('\\[Mandola]'), 'builder link bracket escaped in comment');
  assert.ok(capturedComment.includes('**Diff:** reviewed in full in 2 chunk(s)'), 'chunked coverage disclosed in comment');
  assert.ok(capturedComment.includes('Pass 2 of 3 — Forge LLM review (informational'), 'scorecard pass 2 section present');
  assert.ok(capturedComment.includes('Pass 3 of 3 — Rovo Code Reviewer (manual)'), 'scorecard pass 3 manual section present');
  const commentAt = order.indexOf('comment');
  const verdictAt = order.indexOf('store:verdict:repo-uuid:2');
  const attemptsAt = order.indexOf('store:verdict-attempts:repo-uuid:2:abc123head');
  const historyAt = order.indexOf('store:verdict-history:repo-uuid:2');
  assert.ok(commentAt >= 0 && verdictAt > commentAt, 'comment posts before verdict store');
  // 2026-12-18 review: the attempt is consumed at run START (before any
  // provider spend), so failed/timed-out runs count against the cap too;
  // the first counter write therefore precedes the comment/verdict writes.
  assert.ok(attemptsAt >= 0 && attemptsAt < commentAt, 'attempt consumed before provider spend (comment/verdict writes)');
  assert.ok(historyAt > verdictAt, 'audit history append follows the verdict store');
  const stored = store.get('verdict:repo-uuid:2');
  assert.equal(stored.diffTruncated, false);
  assert.equal(stored.diffComplete, true);
  assert.equal(stored.reviewerRequestId, 'gen-test');
  const history = store.get('verdict-history:repo-uuid:2');
  assert.equal(history.length, 1);
  assert.equal(history[0].verdict, 'APPROVE');
});

test('runCrossReview mode=primary: no Forge pass, comment omits Pass 2 keeps Pass 3', async () => {
  let forgeCalls = 0;
  const countingForge = async () => { forgeCalls += 1; return forgeChatStub(); };
  const rec = await runCrossReview({ workspaceUuid: 'ws', repoUuid: 'repo-uuid', prId: 3, mode: 'primary', forgeChat: countingForge });
  assert.equal(rec.verdict, 'APPROVE');
  assert.equal(forgeCalls, 0, 'primary mode never invokes Forge');
  assert.equal(rec.forgeReview, null);
  assert.ok(!capturedComment.includes('Pass 2 of 3'), 'primary-only comment omits Pass 2 section');
  assert.ok(capturedComment.includes('separate button — not run here'), 'Reviews header accurately says pass 2 not run');
  assert.ok(capturedComment.includes('Pass 3 of 3'), 'primary-only comment keeps Rovo manual section');
});

test('runCrossReview: fresh verdict for same head returns cached without reviewer call', async () => {
  const before = fetchCalls;
  const orderBefore = order.length;
  const rec = await runCrossReview({ workspaceUuid: 'ws', repoUuid: 'repo-uuid', prId: 2 });
  assert.equal(rec.cached, true);
  assert.equal(rec.verdict, 'APPROVE');
  assert.equal(fetchCalls, before, 'no provider call on cached dedupe');
  assert.equal(order.length, orderBefore, 'no comment/store on cached dedupe');
});
