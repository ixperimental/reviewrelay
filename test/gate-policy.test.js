'use strict';

/**
 * Gate matrix tests for evaluateGate (pure function — no Forge runtime).
 * Core PMF fixes under test: head-SHA binding, policy modes (block/warn/off),
 * and human-authored (no-trailer) exemption.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');

// Stub @forge/api before requiring core.js (it requires @forge/api at load).
const apiPath = require.resolve('@forge/api');
require.cache[apiPath] = {
  id: apiPath,
  filename: apiPath,
  loaded: true,
  exports: { storage: { get: async () => null, set: async () => {} } },
};

const { evaluateGate, resolvePolicyMode, VERDICT_TTL_MS } = require('../src/core');

const NOW = Date.parse('2026-12-12T12:00:00Z');
const HEAD = 'abc123head';
const good = {
  headSha: HEAD,
  builderFamily: 'mistral',
  reviewerFamily: 'meta-muse',
  reviewerModel: 'meta/muse-ember-1.1:free',
  verdict: 'APPROVE',
  createdAt: new Date(NOW - 60_000).toISOString(),
};

test('resolvePolicyMode: explicit > env > block default; garbage falls back', () => {
  assert.equal(resolvePolicyMode('warn'), 'warn');
  assert.equal(resolvePolicyMode('OFF'), 'off');
  assert.equal(resolvePolicyMode('nonsense'), 'block');
  assert.equal(resolvePolicyMode(null), 'block');
});

test('block + AI trailer + fresh SHA-matching APPROVE passes', () => {
  const d = evaluateGate({ record: good, currentHeadSha: HEAD, hasAiTrailer: true, policyMode: 'block', nowMs: NOW });
  assert.equal(d.success, true);
  assert.match(d.message, /approved by/);
});

test('block + head moved (SHA mismatch) blocks — old verdict cannot pass new code', () => {
  const d = evaluateGate({ record: good, currentHeadSha: 'newhead999', hasAiTrailer: true, policyMode: 'block', nowMs: NOW });
  assert.equal(d.success, false);
  assert.match(d.message, /older head commit/);
});

test('block + legacy verdict without headSha fails closed (re-review required)', () => {
  const legacy = { ...good };
  delete legacy.headSha;
  const d = evaluateGate({ record: legacy, currentHeadSha: HEAD, hasAiTrailer: true, policyMode: 'block', nowMs: NOW });
  assert.equal(d.success, false);
});

test('block + stale (>24h) blocks even with matching SHA', () => {
  const stale = { ...good, createdAt: new Date(NOW - VERDICT_TTL_MS - 1).toISOString() };
  const d = evaluateGate({ record: stale, currentHeadSha: HEAD, hasAiTrailer: true, policyMode: 'block', nowMs: NOW });
  assert.equal(d.success, false);
  assert.match(d.message, /stale/);
});

test('block + REQUEST_CHANGES blocks; warn converts every block into a passing warning', () => {
  const rc = { ...good, verdict: 'REQUEST_CHANGES' };
  assert.equal(evaluateGate({ record: rc, currentHeadSha: HEAD, hasAiTrailer: true, policyMode: 'block', nowMs: NOW }).success, false);
  const w = evaluateGate({ record: rc, currentHeadSha: HEAD, hasAiTrailer: true, policyMode: 'warn', nowMs: NOW });
  assert.equal(w.success, true);
  assert.match(w.message, /WARN/);
});

test('warn + no record yet passes with guidance (adoption-friendly)', () => {
  const d = evaluateGate({ record: null, currentHeadSha: HEAD, hasAiTrailer: true, policyMode: 'warn', nowMs: NOW });
  assert.equal(d.success, true);
});

test('off always passes, even with no record and AI trailer', () => {
  const d = evaluateGate({ record: null, currentHeadSha: HEAD, hasAiTrailer: true, policyMode: 'off', nowMs: NOW });
  assert.equal(d.success, true);
  assert.equal(d.applicable, false);
});

test('human-authored PR (no AI trailer) is exempt in block mode', () => {
  const d = evaluateGate({ record: null, currentHeadSha: HEAD, hasAiTrailer: false, policyMode: 'block', nowMs: NOW });
  assert.equal(d.success, true);
  assert.equal(d.applicable, false);
  assert.match(d.message, /not applicable/);
});

test('same-family stored verdict never passes block mode', () => {
  const same = { ...good, reviewerFamily: 'mistral' };
  const d = evaluateGate({ record: same, currentHeadSha: HEAD, hasAiTrailer: true, policyMode: 'block', nowMs: NOW });
  assert.equal(d.success, false);
});

test('UNKNOWN verdict blocks in block mode (fail closed), warns in warn mode', () => {
  const unknown = { ...good, verdict: 'UNKNOWN' };
  const d = evaluateGate({ record: unknown, currentHeadSha: HEAD, hasAiTrailer: true, policyMode: 'block', nowMs: NOW });
  assert.equal(d.success, false);
  assert.match(d.message, /not APPROVE/);
  assert.equal(evaluateGate({ record: unknown, currentHeadSha: HEAD, hasAiTrailer: true, policyMode: 'warn', nowMs: NOW }).success, true);
});

test('missing verdict blocks in block mode', () => {
  const missing = { ...good };
  delete missing.verdict;
  assert.equal(evaluateGate({ record: missing, currentHeadSha: HEAD, hasAiTrailer: true, policyMode: 'block', nowMs: NOW }).success, false);
});

test('reviewer matching ANY stored builder family blocks, even if dominant differs', () => {
  const mixed = { ...good, builderFamilies: ['mistral', 'google-gemma'], reviewerFamily: 'google-gemma', verdict: 'APPROVE' };
  const d = evaluateGate({ record: mixed, currentHeadSha: HEAD, hasAiTrailer: true, policyMode: 'block', nowMs: NOW });
  assert.equal(d.success, false);
  assert.match(d.message, /not cross-family/);
});
