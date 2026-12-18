'use strict';

/**
 * Canonical repo resolution: modal sends workspace slug + unbraced repo UUID
 * (404-verified failing form); webtrigger sends slug/slug (200-verified).
 * Candidates must try slug/slug first, then braced-UUID forms, deduped.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');

// Stub @forge/api before requiring bitbucket.js (it requires @forge/api at load).
const apiPath = require.resolve('@forge/api');
require.cache[apiPath] = {
  id: apiPath,
  filename: apiPath,
  loaded: true,
  exports: {
    storage: { get: async () => null, set: async () => {} },
    route: (strings, ...vals) => strings.reduce(
      (acc, s, i) => acc + s + (i < vals.length ? encodeURIComponent(vals[i]) : ''),
      ''
    ),
  },
};

const bb = require('../src/bitbucket');

const REPO_UUID = '9f1c2b3a-0000-4000-8000-000000000001';

test('currentUserRepoPermission follows a bounded next page to find the repository', async () => {
  const seen = [];
  const pages = [
    { full_name: 'ws/target' },
    {
      values: Array.from({ length: 10 }, (_, i) => ({
        repository: { full_name: `ws/repo-${i}` }, permission: 'read',
      })),
      next: 'https://api.bitbucket.org/2.0/workspaces/ws/permissions/repositories?page=2',
    },
    {
      values: [{ repository: { full_name: 'ws/target' }, permission: 'write' }],
    },
  ];
  const client = {
    requestBitbucket: async (url) => {
      seen.push(String(url));
      return { ok: true, status: 200, text: async () => JSON.stringify(pages[seen.length - 1]) };
    },
  };

  assert.equal(await bb.currentUserRepoPermission('ws', 'target', client), 'write');
  assert.equal(seen.length, 3);
  assert.ok(seen[2].includes('permissions/repositories?page=2'));
});

test('currentUserRepoPermission stops after three pages and denies when not found', async () => {
  let calls = 0;
  const client = {
    requestBitbucket: async () => {
      calls += 1;
      const body = calls === 1
        ? { full_name: 'ws/target' }
        : {
            values: [],
            next: `https://api.bitbucket.org/2.0/workspaces/ws/permissions/repositories?page=${calls}`,
          };
      return { ok: true, status: 200, text: async () => JSON.stringify(body) };
    },
  };

  assert.equal(await bb.currentUserRepoPermission('ws', 'target', client), null);
  assert.equal(calls, 4); // repo lookup + the three-page cap
});

test('slug workspace + unbraced repo UUID: slug form first, braced second', () => {
  const cs = bb.repoPathCandidates('one-atlas-ogci', REPO_UUID);
  assert.equal(cs[0].workspace, 'one-atlas-ogci');
  assert.equal(cs[0].repo, REPO_UUID);
  assert.equal(cs[1].workspace, 'one-atlas-ogci');
  assert.equal(cs[1].repo, `{${REPO_UUID}}`);
  assert.equal(cs.length, 2);
});

test('slug/slug passes through unchanged (single candidate)', () => {
  const cs = bb.repoPathCandidates('one-atlas-ogci', 'reviewrelay-test');
  assert.deepEqual(cs, [{ workspace: 'one-atlas-ogci', repo: 'reviewrelay-test' }]);
});

test('braced UUIDs: caller form preserved, duplicates collapsed', () => {
  const cs = bb.repoPathCandidates(`{${REPO_UUID}}`, `{${REPO_UUID}}`);
  // All fallbacks dedupe to the single braced/braced form.
  assert.equal(cs.length, 1);
  assert.equal(cs[0].workspace, `{${REPO_UUID}}`);
  assert.equal(cs[0].repo, `{${REPO_UUID}}`);
  const keys = cs.map((c) => `${c.workspace}/${c.repo}`);
  assert.equal(new Set(keys).size, keys.length);
});

test('wrapUuid/unwrap round-trip', () => {
  assert.equal(bb.wrapUuid(REPO_UUID), `{${REPO_UUID}}`);
  assert.equal(bb.unwrap(`{${REPO_UUID}}`), REPO_UUID);
  assert.equal(bb.isUuidLike(`{${REPO_UUID}}`), true);
  assert.equal(bb.isUuidLike('reviewrelay-test'), false);
});

test('slugPairFromLinks parses workspace/repo from html links', () => {
  const pr = {
    links: { html: { href: 'https://bitbucket.org/one-atlas-ogci/reviewrelay-test/pull-requests/2' } },
  };
  assert.deepEqual(bb.slugPairFromLinks(pr), {
    workspace: 'one-atlas-ogci',
    repo: 'reviewrelay-test',
  });
  // UUID segments are rejected (canonical slug required for POSTs).
  const uuidLinks = {
    links: { html: { href: `https://bitbucket.org/{ws-uuid}/{${REPO_UUID}}/pull-requests/2` } },
  };
  assert.deepEqual(bb.slugPairFromLinks(uuidLinks), { workspace: null, repo: null });
});

test('slugPairFromLinks ignores api.bitbucket.org self links (2.0/repositories prefix)', () => {
  const pr = {
    links: { self: { href: `https://api.bitbucket.org/2.0/repositories/{ws-uuid}/{${REPO_UUID}}/pullrequests/2` } },
  };
  assert.deepEqual(bb.slugPairFromLinks(pr), { workspace: null, repo: null });
});

test('listPullRequestCommits follows next pages so late trailers are not dropped', async () => {
  const seen = [];
  const pages = [
    {
      values: [{ hash: 'h2', message: { raw: 'newer\n\nBuilt-by: claude-opus-4' }, author: { display_name: 'dev' } }],
      next: 'https://api.bitbucket.org/2.0/repositories/ws/repo/pullrequests/9/commits?page=2&pagelen=100',
    },
    {
      values: [{ hash: 'h1', message: 'older\n\nBuilt-by: codestral-latest', author: { name: 'bot' } }],
    },
  ];
  const client = {
    requestBitbucket: async (url) => {
      seen.push(String(url));
      return { ok: true, status: 200, text: async () => JSON.stringify(pages[seen.length - 1]) };
    },
  };
  const commits = await bb.listPullRequestCommits('ws', 'repo', 9, 100, client);
  assert.equal(seen.length, 2);
  assert.ok(seen[0].includes('/2.0/repositories/ws/repo/pullrequests/9/commits?pagelen=100'));
  assert.ok(seen[1].includes('/2.0/repositories/ws/repo/pullrequests/9/commits?page=2&pagelen=100'));
  assert.deepEqual(commits, [
    { hash: 'h2', message: 'newer\n\nBuilt-by: claude-opus-4', author: 'dev' },
    { hash: 'h1', message: 'older\n\nBuilt-by: codestral-latest', author: 'bot' },
  ]);
});

test('listPullRequestCommits fails closed past the page cap instead of truncating', async () => {
  let calls = 0;
  const client = {
    requestBitbucket: async () => {
      calls += 1;
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          values: [{ hash: `h${calls}`, message: 'x' }],
          next: `https://api.bitbucket.org/2.0/repositories/ws/repo/pullrequests/9/commits?page=${calls + 1}&pagelen=100`,
        }),
      };
    },
  };
  await assert.rejects(
    bb.listPullRequestCommits('ws', 'repo', 9, 100, client),
    (e) => e.code === 'commit_list_truncated' && e.status === 502
  );
  assert.equal(calls, bb.MAX_COMMIT_PAGES);
});

test('listPullRequestCommits fails closed on an off-origin next link', async () => {
  const client = {
    requestBitbucket: async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        values: [{ hash: 'h', message: 'x' }],
        next: 'https://evil.example/2.0/repositories/ws/repo/pullrequests/9/commits?page=2',
      }),
    }),
  };
  await assert.rejects(
    bb.listPullRequestCommits('ws', 'repo', 9, 100, client),
    (e) => e.code === 'commit_list_truncated'
  );
});

test('listPullRequestCommits fails closed on a malformed commit page', async () => {
  const client = {
    requestBitbucket: async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({}),
    }),
  };
  await assert.rejects(
    bb.listPullRequestCommits('ws', 'repo', 9, 100, client),
    (e) => e.code === 'commit_list_invalid'
  );
});

test('listPullRequestCommits fails closed on a repeated pagination cursor', async () => {
  const sameNext = 'https://api.bitbucket.org/2.0/repositories/ws/repo/pullrequests/9/commits?page=2&pagelen=100';
  const client = {
    requestBitbucket: async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ values: [{ hash: 'h', message: 'x' }], next: sameNext }),
    }),
  };
  await assert.rejects(
    bb.listPullRequestCommits('ws', 'repo', 9, 100, client),
    (e) => e.code === 'commit_list_truncated'
  );
});

test('resolveRepoUuid looks up the repository endpoint and unwraps the uuid', async () => {
  const seen = [];
  const client = {
    requestBitbucket: async (url) => {
      seen.push(String(url));
      return { ok: true, status: 200, text: async () => JSON.stringify({ uuid: `{${REPO_UUID}}` }) };
    },
  };
  const uuid = await bb.resolveRepoUuid('one-atlas-ogci', 'reviewrelay-test', client);
  assert.equal(uuid, REPO_UUID);
  assert.equal(seen.length, 1);
  assert.ok(seen[0].includes('/2.0/repositories/one-atlas-ogci/reviewrelay-test'));
});

test('resolveRepoUuid falls through to the braced candidate on 404', async () => {
  const seen = [];
  const client = {
    requestBitbucket: async (url) => {
      seen.push(String(url));
      if (seen.length === 1) return { ok: false, status: 404, text: async () => 'not found' };
      return { ok: true, status: 200, text: async () => JSON.stringify({ uuid: `{${REPO_UUID}}` }) };
    },
  };
  const uuid = await bb.resolveRepoUuid('one-atlas-ogci', REPO_UUID, client);
  assert.equal(uuid, REPO_UUID);
  assert.equal(seen.length, 2);
  assert.ok(seen[1].includes(encodeURIComponent(`{${REPO_UUID}}`)));
});

test('canonicalFromPr extracts slug + UUID; project.key is NOT workspace slug', () => {
  const pr = {
    repository: {
      slug: 'reviewrelay-test',
      uuid: `{${REPO_UUID}}`,
      project: { key: 'REV' },
    },
  };
  const c = bb.canonicalFromPr(pr);
  assert.equal(c.repoSlug, 'reviewrelay-test');
  assert.equal(c.repoUuid, REPO_UUID);
  // project.key must never be treated as the workspace slug (caused POST 404s).
  assert.equal(c.workspaceSlug, null);
});
