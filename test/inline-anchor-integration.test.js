'use strict';

/**
 * Inline-anchor validation (#10): core validates model-supplied file/line
 * against the actual diff hunks before posting inline comments.
 *  - fabricated paths, removed/old-side lines, out-of-hunk lines, and
 *    non-positive lines are skipped (flat audit comment still posts),
 *  - invalid findings do NOT consume the 5-comment inline cap,
 *  - valid anchors post in finding order with normalized paths,
 *  - skipped anchors are not counted as posted or failed.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');

const store = new Map();
const inlineCalls = [];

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

const DIFF = [
  'diff --git a/src/a.js b/src/a.js',
  '--- a/src/a.js',
  '+++ b/src/a.js',
  '@@ -10,3 +20,4 @@',
  ' context old10/new20',
  '-removed old11',
  '+added new21',
  '+added new22',
  ' context old12/new23',
  'diff --git a/src/b.js b/src/b.js',
  '--- /dev/null',
  '+++ b/src/b.js',
  '@@ -0,0 +1 @@',
  '+export const b = 1;',
].join('\n');

const bbPath = require.resolve('../src/bitbucket');
require.cache[bbPath] = {
  id: bbPath,
  filename: bbPath,
  loaded: true,
  exports: {
    unwrap: (u) => String(u || '').replace(/[{}]/g, ''),
    resolveRepo: async () => ({
      pr: { title: 't', source: { commit: { hash: 'head-anchors' } } },
      workspaceSlug: 'ws',
      repoSlug: 'repo',
      repoUuid: 'repo-uuid',
      via: 'ws/repo',
    }),
    listPullRequestCommits: async () => [{
      hash: 'head-anchors',
      message: 'feat\n\nBuilt-by: codestral-latest (Mistral Vibe)',
    }],
    getPullRequestDiff: async () => DIFF,
    postPullRequestComment: async () => {},
    postInlinePullRequestComment: async (ws, repo, prId, md, path, line) => {
      inlineCalls.push({ md, path, line });
    },
    prHeadSha: (pr) => pr.source.commit.hash,
  },
};

process.env.OPENROUTER_API_KEY = 'test-key';
global.fetch = async () => ({
  ok: true,
  status: 200,
  text: async () => JSON.stringify({
    id: 'gen-anchor-test',
    model: 'meta/muse-ember-1.1:free',
    choices: [{
      message: {
        content: JSON.stringify({
          verdict: 'REQUEST_CHANGES',
          summary: 'findings mixed valid and invalid anchors',
          findings: [
            { severity: 'major', file: 'src/evil.js', line: 1, problem: 'fabricated file', fix: null },
            { severity: 'major', file: 'src/a.js', line: 11, problem: 'removed old-side line', fix: null },
            { severity: 'major', file: 'src/a.js', line: 99, problem: 'outside hunk', fix: null },
            { severity: 'major', file: 'src/a.js', line: 10, problem: 'old hunk start', fix: null },
            { severity: 'major', file: 'src/a.js', line: 0, problem: 'zero line', fix: null },
            { severity: 'major', file: 'src/b.js', line: 1, problem: 'valid new file', fix: 'fix b' },
            { severity: 'major', file: './src/a.js', line: 20, problem: 'valid context', fix: null },
            { severity: 'major', file: 'src/a.js', line: 21, problem: 'valid added one', fix: null },
            { severity: 'major', file: 'src/a.js', line: 22, problem: 'valid added two', fix: null },
            { severity: 'major', file: 'src/a.js', line: 23, problem: 'valid context two', fix: null },
            { severity: 'major', file: 'src/b.js', line: 2, problem: 'invalid after cap', fix: null },
          ],
          risks: [],
        }),
      },
    }],
  }),
});

const { runCrossReview } = require('../src/core');

test('inline anchors are validated against diff hunks before posting (invalid findings do not consume the cap)', async () => {
  const rec = await runCrossReview({
    workspaceUuid: 'ws',
    repoUuid: 'repo-uuid',
    prId: 31,
    mode: 'primary',
    forgeChat: async () => { throw new Error('primary mode must not invoke Forge'); },
  });
  assert.equal(rec.verdict, 'REQUEST_CHANGES');
  assert.equal(inlineCalls.length, 5, 'first 5 VALID anchors post; five invalid findings before them are skipped');
  assert.deepEqual(
    inlineCalls.map((c) => ({ path: c.path, line: c.line })),
    [
      { path: 'src/b.js', line: 1 },
      { path: 'src/a.js', line: 20 },
      { path: 'src/a.js', line: 21 },
      { path: 'src/a.js', line: 22 },
      { path: 'src/a.js', line: 23 },
    ]
  );
  assert.ok(!inlineCalls.some((c) => c.path === 'src/evil.js'), 'fabricated file never reaches Bitbucket');
  assert.equal(inlineCalls[0].md, '- major: valid new file Fix: fix b');
  assert.equal(rec.inlinePosted, 5);
  assert.equal(rec.inlineFailed, 0);
});
