/**
 * Forge LLM pass as a gate satisfier (owner decision 2026-12-18):
 * the pass is pinned Claude, so when the builder is NOT Claude-family its
 * real (non-placeholder) fresh SHA-matching APPROVE satisfies the merge
 * gate in block mode. Placeholders, stale records, head mismatches,
 * REQUEST_CHANGES, and Claude-family builders must never gate via Forge.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');

const store = new Map();
let commitsImpl = async () => [{ hash: 'head1', message: 'feat\n\nBuilt-by: codestral-latest (family: mistral)' }];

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
      pr: { title: 't', source: { commit: { hash: 'head1' } } },
      workspaceSlug: 'ws',
      repoSlug: 'repo',
      repoUuid: 'repo-uuid',
      via: 'ws/repo',
    }),
    listPullRequestCommits: (...args) => commitsImpl(...args),
    prHeadSha: (pr) => pr.source.commit.hash,
    getPullRequestDiff: async () => 'diff text',
  },
};

process.env.REVIEWRELAY_TRIGGER_TOKEN = 'admin-token';
process.env.REVIEWRELAY_POLICY_MODE = 'block';

const { mergeCheckHandler } = require('../src/gate');
const { evaluateGate, forgeVerdictKey } = require('../src/core');

const event = () => ({
  workspace: { uuid: 'ws-uuid' },
  repository: { uuid: 'repo-uuid' },
  pullrequest: { id: 8 },
});

const now = Date.now();
// Forge LLM pass record: pinned Claude reviewer, real (non-placeholder) run.
const forgeRecord = (overrides = {}) => ({
  headSha: 'head1',
  builderFamily: 'mistral',
  builderFamilies: ['mistral'],
  reviewerFamily: 'anthropic-claude',
  reviewerModel: 'claude-sonnet-4-5',
  reviewerProvider: 'forge',
  verdict: 'APPROVE',
  placeholder: false,
  createdAt: new Date(now).toISOString(),
  ...overrides,
});

const put = (rec) => store.set(forgeVerdictKey('ws-uuid', 'repo-uuid', 8), rec);

test('forge gate: real cross-family Forge APPROVE satisfies the merge check (no primary record)', async () => {
  store.clear();
  put(forgeRecord());
  const out = await mergeCheckHandler(event());
  assert.equal(out.success, true);
  assert.match(out.message, /Forge LLM pass/);
});

test('forge gate: Forge APPROVE satisfies the gate when the primary record is stale', async () => {
  store.clear();
  store.set('verdict:repo-uuid:8', {
    headSha: 'head1', builderFamily: 'mistral', builderFamilies: ['mistral'],
    reviewerFamily: 'meta-muse', reviewerModel: 'muse', verdict: 'APPROVE',
    createdAt: new Date(now - 25 * 3600000).toISOString(), // >24h stale
  });
  put(forgeRecord());
  const out = await mergeCheckHandler(event());
  assert.equal(out.success, true);
  assert.match(out.message, /Forge LLM pass/);
});

test('forge gate: placeholder Forge record never gates', async () => {
  store.clear();
  put(forgeRecord({ placeholder: true }));
  const out = await mergeCheckHandler(event());
  assert.equal(out.success, false);
  assert.doesNotMatch(out.message, /Forge LLM pass/);
});

test('forge gate: stale Forge record does not gate', async () => {
  store.clear();
  put(forgeRecord({ createdAt: new Date(now - 25 * 3600000).toISOString() }));
  const out = await mergeCheckHandler(event());
  assert.equal(out.success, false);
});

test('forge gate: Forge record for an older head does not gate', async () => {
  store.clear();
  put(forgeRecord({ headSha: 'oldhead' }));
  const out = await mergeCheckHandler(event());
  assert.equal(out.success, false);
});

test('forge gate: Forge REQUEST_CHANGES does not gate', async () => {
  store.clear();
  put(forgeRecord({ verdict: 'REQUEST_CHANGES' }));
  const out = await mergeCheckHandler(event());
  assert.equal(out.success, false);
});

test('forge gate: Claude-built PR cannot be gated by the Claude Forge pass', async () => {
  store.clear();
  commitsImpl = async () => [{ hash: 'head1', message: 'feat\n\nBuilt-by: claude-sonnet-4-5 (family: anthropic-claude)' }];
  // The Forge pass records the PR's real builder families at run time; a
  // Claude-built PR's forge record therefore carries Claude builder families.
  put(forgeRecord({ builderFamily: 'anthropic-claude', builderFamilies: ['anthropic-claude'] }));
  const out = await mergeCheckHandler(event());
  assert.equal(out.success, false);
  commitsImpl = async () => [{ hash: 'head1', message: 'feat\n\nBuilt-by: codestral-latest (family: mistral)' }];
});

test('evaluateGate: forge fallback only applies in block mode (warn passes with primary message)', () => {
  store.clear();
  const out = evaluateGate({
    record: null,
    forgeRecord: forgeRecord(),
    currentHeadSha: 'head1',
    hasAiTrailer: true,
    builderFamilyKnown: true,
    policyMode: 'warn',
    nowMs: now,
  });
  assert.equal(out.success, true);
  assert.match(out.message, /warn mode: merge allowed/);
});
