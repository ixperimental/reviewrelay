'use strict';

/**
 * PR-action context has NO workspace UUID (docs: type, repository.uuid,
 * pullRequest.id, location). The workspace slug must be recovered from the
 * page URL in `location`, then resolved slug->UUID in core.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');

// Stub @forge/api before requiring gate.js (it requires @forge/api at load).
const apiPath = require.resolve('@forge/api');
require.cache[apiPath] = {
  id: apiPath,
  filename: apiPath,
  loaded: true,
  exports: { storage: { get: async () => null, set: async () => {} } },
};

const { extractContext, parseWorkspaceSlugFromLocation } = require('../src/gate');

test('parseWorkspaceSlugFromLocation extracts workspace from PR URL', () => {
  assert.equal(
    parseWorkspaceSlugFromLocation('https://bitbucket.org/one-atlas-ogci/reviewrelay-test/pull-requests/2'),
    'one-atlas-ogci'
  );
  assert.equal(parseWorkspaceSlugFromLocation('https://bitbucket.org/ws/repo/src/main/calc.js'), 'ws');
  assert.equal(parseWorkspaceSlugFromLocation(''), null);
  assert.equal(parseWorkspaceSlugFromLocation(null), null);
  assert.equal(parseWorkspaceSlugFromLocation('not a url'), null);
});

test('extractContext falls back to location slug when workspace is absent (real PR-action shape)', () => {
  const req = {
    context: {
      extension: {
        type: 'bitbucket:repoPullRequestAction',
        repository: { uuid: '{repo-uuid}' },
        pullRequest: { id: 2 },
        location: 'https://bitbucket.org/one-atlas-ogci/reviewrelay-test/pull-requests/2',
      },
    },
    payload: {},
  };
  const c = extractContext(req);
  assert.equal(c.workspaceUuid, 'one-atlas-ogci');
  assert.equal(c.repoUuid, '{repo-uuid}');
  assert.equal(c.prId, 2);
});

test('extractContext prefers explicit workspace UUID over location slug', () => {
  const req = {
    context: {
      extension: {
        workspace: { uuid: '{real-uuid}' },
        repository: { uuid: '{repo}' },
        pullRequest: { id: 7 },
        location: 'https://bitbucket.org/sluggy/repo/pull-requests/7',
      },
    },
    payload: {},
  };
  assert.equal(extractContext(req).workspaceUuid, '{real-uuid}');
});

test('extractContext accepts frontend invoke payload identifiers', () => {
  const req = {
    context: {},
    payload: { workspaceUuid: 'one-atlas-ogci', repoUuid: 'r1', prId: 2 },
  };
  const c = extractContext(req);
  assert.equal(c.workspaceUuid, 'one-atlas-ogci');
  assert.equal(c.repoUuid, 'r1');
  assert.equal(c.prId, 2);
});
