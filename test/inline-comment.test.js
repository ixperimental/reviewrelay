'use strict';

/**
 * Real Bitbucket client: anchored inline comment request shape.
 * Bitbucket Cloud inline anchor = { from, to, path } (to = head line);
 * from=to anchors on the head side. Empty path is rejected client-side
 * (malformed inline payloads have historically broken PR activity).
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');

let captured = null;
const apiPath = require.resolve('@forge/api');
require.cache[apiPath] = {
  id: apiPath,
  filename: apiPath,
  loaded: true,
  exports: {
    storage: { get: async () => null, set: async () => {} },
    route: (strings, ...values) => strings.reduce(
      (acc, s, i) => acc + s + (i < values.length ? values[i] : ''), ''
    ),
    asApp: () => ({
      requestBitbucket: async (url, init) => {
        captured = { url, init };
        return { ok: true, status: 201, text: async () => '{"id":42}' };
      },
    }),
  },
};

const bb = require('../src/bitbucket');

test('postInlinePullRequestComment sends inline {from,to,path} with content.raw', async () => {
  await bb.postInlinePullRequestComment('ws', 'repo', 3, '- major: p Fix: f', 'src/x.js', 7);
  assert.match(captured.url, /pullrequests\/3\/comments/);
  const body = JSON.parse(captured.init.body);
  assert.equal(body.content.raw, '- major: p Fix: f');
  assert.deepEqual(body.inline, { from: 7, to: 7, path: 'src/x.js' });
});

test('postInlinePullRequestComment uses the supplied invocation client (asUser path)', async () => {
  let customUsed = null;
  const fakeClient = {
    requestBitbucket: async (url, init) => {
      customUsed = { url, init };
      return { ok: true, status: 201, text: async () => '{"id":7}' };
    },
  };
  captured = null;
  await bb.postInlinePullRequestComment('ws', 'repo', 3, 'hi', 'src/y.js', 4, fakeClient);
  assert.ok(customUsed, 'custom client was used');
  assert.equal(captured, null, 'asApp client was not used');
  assert.deepEqual(JSON.parse(customUsed.init.body).inline, { from: 4, to: 4, path: 'src/y.js' });
});

test('postInlinePullRequestComment rejects empty path / bad line before any API call', async () => {
  captured = null;
  await assert.rejects(
    bb.postInlinePullRequestComment('ws', 'repo', 3, 'x', '', 7),
    (e) => e.code === 'invalid_inline_anchor'
  );
  await assert.rejects(
    bb.postInlinePullRequestComment('ws', 'repo', 3, 'x', 'src/x.js', 0),
    (e) => e.code === 'invalid_inline_anchor'
  );
  assert.equal(captured, null);
});
