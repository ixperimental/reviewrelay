'use strict';

/**
 * Request-parsing unit tests: MCP action context (mcpContext), webtrigger
 * force flag (parseForce), and webtrigger token extraction precedence.
 * Pure functions — stub @forge/api before requiring gate/mcp (they pull in
 * core.js, which requires @forge/api at load).
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');

const apiPath = require.resolve('@forge/api');
require.cache[apiPath] = {
  id: apiPath,
  filename: apiPath,
  loaded: true,
  exports: { storage: { get: async () => null, set: async () => {} } },
};

const { mcpContext } = require('../src/mcp');
const { parseForce, webtriggerToken } = require('../src/gate');

test('mcpContext parses ids and force variants', () => {
  assert.deepEqual(
    mcpContext({ workspaceUuid: 'w', repoUuid: 'r', prId: '7', force: 'true' }),
    { workspaceUuid: 'w', repoUuid: 'r', prId: 7, force: true }
  );
  assert.equal(mcpContext({ force: true }).force, true);
  assert.equal(mcpContext({ force: '1' }).force, true);
  assert.equal(mcpContext({ force: 'false' }).force, false);
  assert.equal(mcpContext({}).force, false);
  assert.equal(mcpContext({}).prId, null);
  assert.equal(mcpContext(null).prId, null);
});

test('parseForce accepts only true/"true"/"1"', () => {
  assert.equal(parseForce(true), true);
  assert.equal(parseForce('true'), true);
  assert.equal(parseForce('1'), true);
  assert.equal(parseForce(false), false);
  assert.equal(parseForce('false'), false);
  assert.equal(parseForce('0'), false);
  assert.equal(parseForce(0), false);
  assert.equal(parseForce(undefined), false);
  assert.equal(parseForce(null), false);
  assert.equal(parseForce('yes'), false);
});

test('webtriggerToken: header only (query/body tokens rejected by design)', () => {
  const withHeader = webtriggerToken({
    headers: { 'X-ReviewRelay-Token': 'header-secret' },
    queryParameters: { token: 'query-secret' },
    body: { token: 'body-secret' },
  });
  assert.equal(withHeader.provided, 'header-secret');

  const bearer = webtriggerToken({ headers: { authorization: 'Bearer bearer-secret' } });
  assert.equal(bearer.provided, 'bearer-secret');

  const queryOnly = webtriggerToken({ queryParameters: { token: 'query-secret' } });
  assert.equal(queryOnly.provided, '', 'query-string tokens are ignored (URLs land in logs)');

  const bodyOnly = webtriggerToken({ body: { token: 'body-secret', prId: 3 } });
  assert.equal(bodyOnly.provided, '', 'body tokens are ignored');
  assert.equal(bodyOnly.body.prId, 3);

  const none = webtriggerToken({});
  assert.equal(none.provided, '');
});
