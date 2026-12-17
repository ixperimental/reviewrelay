'use strict';

/**
 * H-1 (2026-12-17 adversarial review): the in-modal policy toggle
 * (setPolicyModeResolver) must be restricted to repository ADMINS, verified
 * as the INVOKING user via asUser(). Permission verified as null/absent or
 * an API error fails CLOSED — an unknown caller must not be able to disable
 * the merge gate.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');

const storage = new Map();
let permissionStub = 'admin';
let permissionCalls = 0;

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
  // Not called on the UUID fast path (canonical key = the repo UUID itself).
  resolveRepo: async () => { throw new Error('resolveRepo should not be called for UUID refs'); },
  resolveRepoUuid: async () => { throw new Error('resolveRepoUuid should not be called for UUID refs'); },
  currentUserRepoPermission: async () => {
    permissionCalls += 1;
    if (permissionStub instanceof Error) throw permissionStub;
    return permissionStub;
  },
};
const bbPath = require.resolve('../src/bitbucket');
require.cache[bbPath] = {
  id: bbPath,
  filename: bbPath,
  loaded: true,
  exports: bbStub,
};

const UUID = '12345678-1234-1234-1234-1234567890ab';

const { setPolicyModeResolver } = require('../src/gate');

test('policy toggle: admin may change the mode', async () => {
  storage.clear();
  permissionStub = 'admin';
  permissionCalls = 0;
  const res = await setPolicyModeResolver({
    payload: { workspaceUuid: 'ws', repoUuid: UUID, prId: 8, mode: 'warn' },
  });
  assert.equal(res.success, true);
  assert.equal(res.mode, 'warn');
  assert.equal(storage.get(`policy:${UUID}`).mode, 'warn');
  assert.equal(permissionCalls, 1, 'permission is checked exactly once');
});

test('policy toggle: write/read users are refused (policy_forbidden), nothing stored', async () => {
  for (const perm of ['write', 'read']) {
    storage.clear();
    permissionStub = perm;
    const res = await setPolicyModeResolver({
      payload: { workspaceUuid: 'ws', repoUuid: UUID, prId: 8, mode: 'off' },
    });
    assert.equal(res.success, false, `${perm} must be refused`);
    assert.equal(res.code, 'policy_forbidden');
    assert.ok(res.error.includes(perm), 'error names the actual permission');
    assert.equal(storage.size, 0, `${perm} user must not write policy`);
  }
});

test('policy toggle: unverifiable permission (no user context) fails CLOSED', async () => {
  storage.clear();
  permissionStub = null; // asUser unavailable -> null permission
  const res = await setPolicyModeResolver({
    payload: { workspaceUuid: 'ws', repoUuid: UUID, prId: 8, mode: 'off' },
  });
  assert.equal(res.success, false);
  assert.equal(res.code, 'policy_forbidden');
  assert.equal(storage.size, 0, 'null permission must not write policy');
});

test('policy toggle: permission-check API errors fail CLOSED', async () => {
  storage.clear();
  permissionStub = new Error('Bitbucket 503 on permissions');
  const res = await setPolicyModeResolver({
    payload: { workspaceUuid: 'ws', repoUuid: UUID, prId: 8, mode: 'off' },
  });
  assert.equal(res.success, false);
  assert.equal(res.code, 'policy_permission_unverifiable');
  assert.equal(storage.size, 0, 'API error must not write policy');
});

test('policy toggle: invalid mode is still rejected before any permission call', async () => {
  storage.clear();
  permissionStub = 'admin';
  permissionCalls = 0;
  const res = await setPolicyModeResolver({
    payload: { workspaceUuid: 'ws', repoUuid: UUID, prId: 8, mode: 'bogus' },
  });
  assert.equal(res.success, false);
  assert.ok(res.error.includes('block|warn|off'));
  assert.equal(permissionCalls, 0, 'no permission round-trip for invalid input');
  assert.equal(storage.size, 0);
});
