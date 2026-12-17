'use strict';

/**
 * Integration tests for gate.mergeCheckHandler (the Bitbucket-facing
 * wiring around the pure evaluateGate): event parsing, policy shortcut,
 * trailer-presence semantics, and stored-verdict lookup by canonical repo.
 * Sequential shared stub state.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');

const store = new Map();
let commitsImpl = async () => [{ hash: 'head1', message: 'feat\n\nBuilt-by: codestral-latest (Mistral Vibe)' }];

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
      pr: { title: 't', source: { commit: { hash: 'head1' }, branch: { name: 'demo/x' } } },
      workspaceSlug: 'ws',
      repoSlug: 'repo',
      repoUuid: 'repo-uuid',
      via: 'ws/repo',
    }),
    listPullRequestCommits: (...args) => commitsImpl(...args),
    prHeadSha: (pr) => pr.source.commit.hash,
  },
};

const { mergeCheckHandler } = require('../src/gate');

const event = () => ({
  workspace: { uuid: 'ws-uuid' },
  repository: { uuid: 'repo-uuid' },
  pullrequest: { id: 8 },
});

const goodRecord = (overrides = {}) => ({
  headSha: 'head1',
  builderFamily: 'mistral',
  builderFamilies: ['mistral'],
  reviewerFamily: 'meta-muse',
  reviewerModel: 'meta/muse-ember-1.1:free',
  verdict: 'APPROVE',
  createdAt: new Date().toISOString(),
  ...overrides,
});

test('merge check: no-trailer (human) PR is exempt', async () => {
  commitsImpl = async () => [{ hash: 'head1', message: 'feat: human work' }];
  const out = await mergeCheckHandler(event());
  assert.equal(out.success, true);
  assert.match(out.message, /not applicable/);
});

test('merge check: AI trailer without a stored verdict blocks', async () => {
  commitsImpl = async () => [{ hash: 'head1', message: 'feat\n\nBuilt-by: codestral-latest (Mistral Vibe)' }];
  store.delete('verdict:repo-uuid:8');
  const out = await mergeCheckHandler(event());
  assert.equal(out.success, false);
  assert.match(out.message, /No cross-family review yet/);
});

test('merge check: fresh SHA-matching cross-family APPROVE passes', async () => {
  store.set('verdict:repo-uuid:8', goodRecord());
  const out = await mergeCheckHandler(event());
  assert.equal(out.success, true);
  assert.match(out.message, /approved by/);
});

test('merge check: REQUEST_CHANGES verdict blocks even with matching SHA', async () => {
  store.set('verdict:repo-uuid:8', goodRecord({ verdict: 'REQUEST_CHANGES' }));
  const out = await mergeCheckHandler(event());
  assert.equal(out.success, false);
  assert.match(out.message, /requested changes/);
});

test('merge check: policy off passes regardless of record', async () => {
  store.set('policy:repo-uuid', { mode: 'off' });
  store.delete('verdict:repo-uuid:8');
  const out = await mergeCheckHandler(event());
  assert.equal(out.success, true);
  assert.match(out.message, /OFF/);
  store.delete('policy:repo-uuid');
});

test('merge check: unknown-family trailer blocks (declared AI, not exempt)', async () => {
  commitsImpl = async () => [{ hash: 'head1', message: 'feat\n\nBuilt-by: banana-7' }];
  const out = await mergeCheckHandler(event());
  assert.equal(out.success, false);
  assert.match(out.message, /family is unknown/);
});
