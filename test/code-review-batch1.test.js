'use strict';

/**
 * Batch-1 code review fixes:
 *  - transport fetch/body failures fall through to the next reviewer candidate
 *  - invalid policy modes are rejected (400), never coerced to default
 *  - policy writes canonicalize slug repo refs to the resolved repo UUID
 *  - unknown webtrigger actions return 400 instead of running a review
 *  - X-ReviewRelay-Token wins over Authorization regardless of header order
 *  - cleanInline strips repeated markdown markers; chunk file names drop CR
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');

const storage = new Map();
let resolveRepoCalls = [];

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

const bbStub = {
  unwrap: (u) => String(u || '').replace(/[{}]/g, ''),
  isUuidLike: (v) => /^[0-9a-fA-F-]{36}$/.test(String(v || '').replace(/[{}]/g, '')),
  resolveRepo: async (ws, repo, prId) => {
    resolveRepoCalls.push({ ws, repo, prId });
    return {
      pr: {},
      workspaceSlug: 'ws',
      repoSlug: 'repo',
      repoUuid: 'canon-uuid-1234',
      via: 'ws/repo',
    };
  },
  resolveRepoUuid: async () => { throw new Error('resolveRepoUuid should not be called when prId is present'); },
  // H-1 (2026-12-17): setPolicyModeResolver refuses non-admins; the default
  // stub grants admin so the pre-existing behavior tests keep passing. The
  // dedicated permission tests live in test/policy-permission.test.js.
  currentUserRepoPermission: async () => currentRepoPermission,
  listPullRequestCommits: async () => [],
  prHeadSha: () => null,
  postPullRequestComment: async () => { throw new Error('should not post a comment'); },
  getPullRequestDiff: async () => '',
};
let currentRepoPermission = 'admin';
const bbPath = require.resolve('../src/bitbucket');
require.cache[bbPath] = {
  id: bbPath,
  filename: bbPath,
  loaded: true,
  exports: bbStub,
};

process.env.REVIEWRELAY_TRIGGER_TOKEN = 'admin-token';
process.env.REVIEWRELAY_COMPANION_TOKEN = 'companion-token';

const { setPolicyMode, canonicalPolicyRepo } = require('../src/core');
const { webtriggerHandler, webtriggerToken, setPolicyModeResolver } = require('../src/gate');
const { reviewWithFallback, cleanInline, chunkDiff } = require('../src/reviewer');

const UUID = '9f1c2b3a-0000-4000-8000-000000000001';

function okJsonResponse(body) {
  return {
    ok: true,
    status: 200,
    text: async () => JSON.stringify(body),
  };
}

function approveContent() {
  return JSON.stringify({ verdict: 'APPROVE', summary: 'ok', findings: [], risks: [] });
}

test('transport fetch failure falls through to the next reviewer candidate', async () => {
  const models = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    models.push(body.model);
    if (models.length === 1) throw new TypeError('fetch failed');
    return okJsonResponse({
      id: 'gen-net',
      model: body.model,
      choices: [{ message: { content: approveContent() } }],
    });
  };
  const res = await reviewWithFallback({
    apiKeys: { openrouter: 'k' },
    diff: 'diff',
    builder: 'codestral-latest',
    builderFamily: 'mistral',
    fetchImpl,
  });
  assert.equal(res.verdict, 'APPROVE');
  assert.equal(res.actualModel, 'google/gemma-4-31b-it:free');
  assert.deepEqual(models, ['meta/muse-ember-1.1:free', 'google/gemma-4-31b-it:free']);
});

test('response body read failure is tagged network_error and falls through', async () => {
  let calls = 0;
  const fetchImpl = async (url, init) => {
    calls += 1;
    if (calls === 1) {
      return { ok: true, status: 200, text: async () => { throw new Error('socket hang up'); } };
    }
    const body = JSON.parse(init.body);
    return okJsonResponse({
      id: 'gen-body',
      model: body.model,
      choices: [{ message: { content: approveContent() } }],
    });
  };
  const res = await reviewWithFallback({
    apiKeys: { openrouter: 'k' },
    diff: 'diff',
    builder: 'codestral-latest',
    builderFamily: 'mistral',
    fetchImpl,
  });
  assert.equal(calls, 2);
  assert.equal(res.actualModel, 'google/gemma-4-31b-it:free');
});

test('setPolicyMode rejects invalid modes instead of coercing to default', async () => {
  storage.clear();
  await assert.rejects(
    setPolicyMode('ws', 'repo-uuid', 'warnn'),
    (e) => e.code === 'invalid_policy_mode' && e.status === 400
  );
  await assert.rejects(
    setPolicyMode('ws', 'repo-uuid', ''),
    (e) => e.code === 'invalid_policy_mode' && e.status === 400
  );
  assert.equal(storage.has('policy:repo-uuid'), false);
  const mode = await setPolicyMode('ws', 'repo-uuid', 'WARN');
  assert.equal(mode, 'warn');
  assert.equal(storage.get('policy:repo-uuid').mode, 'warn');
});

test('webtrigger rejects unknown actions (no silent run-review default)', async () => {
  const res = await webtriggerHandler({
    headers: { 'X-ReviewRelay-Token': 'admin-token' },
    queryParameters: { action: 'run-reveiw', workspaceUuid: 'ws', repoUuid: 'repo-uuid', prId: '8' },
  });
  assert.equal(res.statusCode, 400);
  assert.equal(JSON.parse(res.body).code, 'unknown_action');
});

test('webtrigger policy action rejects invalid modes with 400 and stores nothing', async () => {
  storage.clear();
  const res = await webtriggerHandler({
    headers: { 'x-reviewrelay-token': 'admin-token' },
    queryParameters: { action: 'policy', workspaceUuid: 'ws', repoUuid: 'repo-uuid', prId: '8' },
    body: { mode: 'bogus' },
  });
  assert.equal(res.statusCode, 400);
  assert.equal(JSON.parse(res.body).code, 'invalid_policy_mode');
  assert.equal(storage.size, 0);
});

test('setPolicyMode resolver works for UUID repo refs (modal toggle path)', async () => {
  storage.clear();
  resolveRepoCalls = [];
  const res = await setPolicyModeResolver({
    payload: { workspaceUuid: 'ws', repoUuid: UUID, prId: 8, mode: 'warn' },
  });
  assert.equal(res.success, true);
  assert.equal(res.mode, 'warn');
  assert.equal(res.repositoryUuid, UUID);
  assert.equal(resolveRepoCalls.length, 0, 'UUID fast path needs no network resolution');
  assert.equal(storage.get(`policy:${UUID}`).mode, 'warn');
});

test('setPolicyMode resolver canonicalizes slug refs and passes prId to resolution', async () => {
  storage.clear();
  resolveRepoCalls = [];
  const res = await setPolicyModeResolver({
    payload: { workspaceUuid: 'ws-slug', repoUuid: 'repo-slug', prId: 8, mode: 'warn' },
  });
  assert.equal(res.success, true);
  assert.equal(res.mode, 'warn');
  assert.equal(res.repositoryUuid, 'canon-uuid-1234');
  assert.equal(resolveRepoCalls.length, 1);
  assert.equal(resolveRepoCalls[0].prId, 8);
  assert.equal(storage.get('policy:canon-uuid-1234').mode, 'warn');
});

test('webtrigger policy write canonicalizes slug repo refs to the resolved UUID', async () => {
  storage.clear();
  resolveRepoCalls = [];
  const res = await webtriggerHandler({
    headers: { 'x-reviewrelay-token': 'admin-token' },
    queryParameters: { action: 'set-policy', workspaceUuid: 'ws-slug', repoUuid: 'repo-slug', prId: '8', mode: 'warn' },
  });
  assert.equal(res.statusCode, 200);
  const body = JSON.parse(res.body);
  assert.equal(body.mode, 'warn');
  assert.equal(body.repoUuid, 'canon-uuid-1234');
  assert.equal(storage.has('policy:canon-uuid-1234'), true);
  assert.equal(storage.has('policy:repo-slug'), false);
  assert.equal(resolveRepoCalls.length, 1);
});

test('webtrigger policy write with UUID-like repo skips resolution', async () => {
  storage.clear();
  resolveRepoCalls = [];
  const res = await webtriggerHandler({
    headers: { 'x-reviewrelay-token': 'admin-token' },
    queryParameters: { action: 'policy', workspaceUuid: 'ws', repoUuid: UUID, prId: '8', mode: 'block' },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(resolveRepoCalls.length, 0);
  assert.equal(storage.get(`policy:${UUID}`).mode, 'block');
});

test('canonicalPolicyRepo falls back to the repository lookup, then fails closed', async () => {
  const origRepo = bbStub.resolveRepo;
  const origUuid = bbStub.resolveRepoUuid;
  try {
    bbStub.resolveRepo = async () => ({ repoUuid: null });
    bbStub.resolveRepoUuid = async () => 'fallback-uuid-1';
    assert.equal(await canonicalPolicyRepo('ws', 'some-slug', 8), 'fallback-uuid-1');

    bbStub.resolveRepoUuid = async () => { throw new Error('404'); };
    await assert.rejects(
      canonicalPolicyRepo('ws', 'some-slug', 8),
      (e) => e.code === 'policy_repo_unresolved' && e.status === 502
    );

    let called = 0;
    bbStub.resolveRepo = async () => { called += 1; return {}; };
    bbStub.resolveRepoUuid = async () => { called += 1; return 'x'; };
    assert.equal(await canonicalPolicyRepo('ws', UUID, 8), UUID);
    assert.equal(called, 0, 'UUID-like refs never resolve over the network');
  } finally {
    bbStub.resolveRepo = origRepo;
    bbStub.resolveRepoUuid = origUuid;
  }
});

test('webtrigger policy write fails closed when a slug cannot be canonicalized', async () => {
  storage.clear();
  const origRepo = bbStub.resolveRepo;
  const origUuid = bbStub.resolveRepoUuid;
  try {
    bbStub.resolveRepo = async () => { throw new Error('not found'); };
    bbStub.resolveRepoUuid = async () => { throw new Error('not found'); };
    const res = await webtriggerHandler({
      headers: { 'x-reviewrelay-token': 'admin-token' },
      queryParameters: { action: 'set-policy', workspaceUuid: 'ws-slug', repoUuid: 'repo-slug', prId: '8', mode: 'warn' },
    });
    assert.equal(res.statusCode, 502);
    assert.equal(JSON.parse(res.body).code, 'policy_repo_unresolved');
    assert.equal(storage.size, 0);
  } finally {
    bbStub.resolveRepo = origRepo;
    bbStub.resolveRepoUuid = origUuid;
  }
});

test('get-policy is read-only even when mode is supplied', async () => {
  storage.clear();
  await setPolicyMode('ws', UUID, 'off');
  const res = await webtriggerHandler({
    headers: { 'x-reviewrelay-token': 'admin-token' },
    queryParameters: { action: 'get-policy', workspaceUuid: 'ws', repoUuid: UUID, prId: '8', mode: 'block' },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(JSON.parse(res.body).mode, 'off');
  assert.equal(storage.get(`policy:${UUID}`).mode, 'off');
});

test('webtriggerToken prefers X-ReviewRelay-Token over Authorization regardless of key order', () => {
  const t = webtriggerToken({
    headers: {
      Authorization: 'Bearer proxy-junk',
      'X-ReviewRelay-Token': 'app-token',
    },
  });
  assert.equal(t.provided, 'app-token');
  const arr = webtriggerToken({ headers: { 'x-reviewrelay-token': ['array-token', 'other'] } });
  assert.equal(arr.provided, 'array-token');
  const bearer = webtriggerToken({ headers: { Authorization: 'Bearer bearer-secret' } });
  assert.equal(bearer.provided, 'bearer-secret');
});

test('cleanInline strips repeated leading markdown markers', () => {
  assert.equal(cleanInline('- - nested bullet', 200), 'nested bullet');
  assert.equal(cleanInline('> # heading', 200), 'heading');
});

test('chunkDiff files list has no trailing carriage return on CRLF diffs', () => {
  const diff = 'diff --git a/x.js b/x.js\r\n--- a/x.js\r\n+++ b/x.js\r\n@@ -1 +1 @@\r\n+a\r\n';
  const chunks = chunkDiff(diff, 60000);
  assert.deepEqual(chunks[0].files, ['x.js']);
});
