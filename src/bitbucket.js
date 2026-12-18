'use strict';

/**
 * Minimal Bitbucket Cloud REST client for Forge functions.
 * Defaults to the Forge app installation context via @forge/api
 * `api.asApp()`; MCP/Rovo-action handlers pass an `api.asUser()` client
 * (see clientOf below).
 * Base: https://api.bitbucket.org/2.0
 *
 * Workspace/repo UUIDs arrive wrapped in {} from Forge module context;
 * the API accepts unwrapped UUIDs, so we strip braces defensively.
 */

const api = require('@forge/api');
const { route } = api;

function unwrap(uuid) {
  return String(uuid || '').replace(/[{}]/g, '');
}

function wrapUuid(uuid) {
  const u = unwrap(uuid);
  return u ? `{${u}}` : u;
}

function isUuidLike(v) {
  return /^[0-9a-fA-F-]{36}$/.test(unwrap(v));
}

/**
 * Candidate (workspace, repo) segment forms, most-proven first.
 * Webtrigger-verified live: slug/slug. Modal-verified failing: slug/unbraced-UUID (404).
 * Braced UUID forms are tried next (Bitbucket's canonical UUID-in-path form).
 */
function repoPathCandidates(workspaceRef, repoRef) {
  const wsSlug = String(workspaceRef || '');
  const seen = new Set();
  const out = [];
  const push = (w, r) => {
    if (!w || !r) return;
    const k = `${w}/${r}`;
    if (seen.has(k)) return;
    seen.add(k);
    out.push({ workspace: w, repo: r });
  };
  push(wsSlug, String(repoRef || ''));
  if (isUuidLike(repoRef)) push(wsSlug, wrapUuid(repoRef));
  if (isUuidLike(wsSlug)) {
    push(wrapUuid(wsSlug), String(repoRef || ''));
    if (isUuidLike(repoRef)) push(wrapUuid(wsSlug), wrapUuid(repoRef));
  }
  return out;
}

/** Parse "<workspace>/<repo>" from a Bitbucket html/self link, if present. */
function slugPairFromLinks(obj) {
  const candidates = [
    obj && obj.links && obj.links.html && obj.links.html.href,
    obj && obj.links && obj.self && obj.links.self.href,
    obj && obj.repository && obj.repository.links && obj.repository.links.html && obj.repository.links.html.href,
  ];
  for (const href of candidates) {
    if (!href || typeof href !== 'string') continue;
    try {
      const u = new URL(href);
      // URL pathname percent-encodes braces (%7B..%7D) — decode before checks.
      const parts = u.pathname
        .split('/')
        .filter(Boolean)
        .map((p) => {
          try { return decodeURIComponent(p); } catch { return p; }
        });
      // /<workspace>/<repo>/... (uuid segments look like {..} or bare uuids).
      // Guard against api.bitbucket.org self links (/2.0/repositories/...),
      // whose first segments are a version + literal, not slugs.
      if (parts.length >= 2 && !isUuidLike(parts[0]) && !isUuidLike(parts[1]) && !/^\d+\.\d+$/.test(parts[0]) && parts[1] !== 'repositories') {
        return { workspace: parts[0], repo: parts[1] };
      }
    } catch {}
  }
  return { workspace: null, repo: null };
}

/** Canonical identifiers from a PR object (slugs + UUIDs), best-effort. */
function canonicalFromPr(pr) {
  const repo = (pr && pr.repository) || {};
  // NOTE: repo.project.key is the PROJECT key (e.g. "REV"), NOT the workspace
  // slug — using it as the workspace segment 404s on POSTs. Only trust
  // explicit workspace fields / links; resolveRepo prefers working segments.
  const fromLinks = slugPairFromLinks(pr);
  const fromRepoLinks = slugPairFromLinks({ links: repo.links });
  return {
    workspaceSlug:
      (repo.workspace && repo.workspace.slug) ||
      fromLinks.workspace ||
      fromRepoLinks.workspace ||
      null,
    repoSlug: repo.slug || fromLinks.repo || fromRepoLinks.repo || null,
    repoUuid: repo.uuid ? unwrap(repo.uuid) : null,
  };
}

/**
 * Invocation-context client: app surfaces (PR action, merge check,
 * webtrigger) pass nothing and get asApp(); MCP/Rovo-action handlers pass
 * api.asUser() — RFC-134 prevents asApp() for MCP-invoked actions, and
 * user context keeps calls within the invoking user's permissions.
 */
function clientOf(client) {
  return client || api.asApp();
}

/** Defensive JSON parse for success bodies: a non-JSON 2xx body must not
 * throw SyntaxError past callers that treat the call as best-effort. */
function parseJsonSafe(text) {
  try { return text ? JSON.parse(text) : null; } catch { return null; }
}

async function bbJson(url, pathForError, client) {
  const res = await clientOf(client).requestBitbucket(url, { headers: { Accept: 'application/json' } });
  const text = await res.text();
  const data = parseJsonSafe(text);
  if (!res.ok) {
    const err = new Error(`Bitbucket ${res.status} on ${pathForError}: ${text.slice(0, 200)}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

/** Low-level PR JSON fetch for one concrete (workspace, repo) path pair. */
async function fetchPrJson(workspaceSeg, repoSeg, prId, client) {
  return bbJson(
    route`/2.0/repositories/${workspaceSeg}/${repoSeg}/pullrequests/${prId}`,
    'getPullRequest',
    client
  );
}

/**
 * Resolve any (workspaceRef, repoRef) identifiers the caller supplied
 * (slugs and/or UUIDs, braced or not) to canonical slug pair + repo UUID
 * by fetching the PR with the first candidate form Bitbucket accepts.
 * Throws an identifying error listing tried forms on total failure.
 */
async function resolveRepo(workspaceRef, repoRef, prId, client) {
  const candidates = repoPathCandidates(workspaceRef, repoRef);
  const tried = [];
  let lastErr = null;
  for (const c of candidates) {
    tried.push(`${c.workspace}/${c.repo}`);
    try {
      const pr = await fetchPrJson(c.workspace, c.repo, prId, client);
      const canon = canonicalFromPr(pr);
      // Prefer canonical SLUG segments from the payload (POST-proven form);
      // fall back to the working candidate segments only when payload has
      // no slug (GET tolerated UUID form, POST may 404 — slug wins if known).
      const workspaceSlug =
        isUuidLike(c.workspace) && canon.workspaceSlug
          ? canon.workspaceSlug
          : c.workspace;
      const repoSlug = !isUuidLike(c.repo) ? c.repo : canon.repoSlug || c.repo;
      return {
        pr,
        workspaceSlug,
        repoSlug,
        repoUuid: canon.repoUuid || (isUuidLike(c.repo) ? unwrap(c.repo) : null),
        via: `${c.workspace}/${c.repo}`,
      };
    } catch (e) {
      lastErr = e;
      if (!(e.status === 404 || e.status === 403)) throw e;
    }
  }
  const err = new Error(
    `Bitbucket repo resolution failed for PR ${prId} (tried: ${tried.join(', ')}): ${lastErr ? lastErr.message.slice(0, 220) : 'no candidates'}`
  );
  err.code = 'repo_not_found';
  err.status = lastErr && lastErr.status;
  throw err;
}

/**
 * (H-1, 2026-12-17 review) The INVOKING user's permission on a repository,
 * verified via asUser(): 'admin' | 'write' | 'read' | null. Two GETs: the
 * repo (accepts slug or braced UUID, yields full_name) then the workspace
 * repo-permissions page filtered to that full_name — this covers both
 * repo-level and workspace-level grants. asUser is REQUIRED (the app's own
 * permission is irrelevant to what a user may change); when no user context
 * exists this returns null and callers must fail closed.
 */
async function currentUserRepoPermission(workspaceRef, repoRef, client) {
  if (!workspaceRef || !repoRef) return null;
  const userClient = client || (api && typeof api.asUser === 'function' ? api.asUser() : null);
  if (!userClient) return null;
  const candidates = repoPathCandidates(workspaceRef, repoRef);
  let repo = null;
  let lastErr = null;
  for (const c of candidates) {
    try {
      repo = await bbJson(
        route`/2.0/repositories/${c.workspace}/${c.repo}`,
        'getRepoForPermission',
        userClient
      );
      break;
    } catch (e) {
      lastErr = e;
      if (!(e.status === 404 || e.status === 403)) throw e;
    }
  }
  if (!repo) {
    if (lastErr) throw lastErr;
    return null;
  }
  const fullName = (repo && repo.full_name) || '';
  if (!fullName || !fullName.includes('/')) return null;
  // q must go through the route template unencoded — route URI-encodes each
  // interpolation itself (a pre-encoded value would be double-encoded).
  const q = `repository.full_name="${fullName}"`;
  let next = route`/2.0/workspaces/${fullName.split('/')[0]}/permissions/repositories?q=${q}&pagelen=10`;
  const seen = new Set();
  // The q filter should normally return one item. Follow a few pages in case
  // Bitbucket returns an unfiltered or unexpectedly large permission list.
  for (let page = 0; page < 3; page += 1) {
    const key = String(next);
    if (seen.has(key)) break;
    seen.add(key);
    const data = await bbJson(next, 'getRepoPermission', userClient);
    const values = (data && data.values) || [];
    const match = values.find((v) => v && v.repository && v.repository.full_name === fullName);
    if (match) return match.permission || null;
    if (!data || !data.next) return null;
    const following = nextPagePath(data.next);
    if (!following) return null;
    next = following;
  }
  return null;
}

/**
 * Resolve a repo ref (slug or UUID, braced or not) to its canonical UUID
 * via GET /2.0/repositories/{workspace}/{repo}. Used when a caller has no
 * PR id to route through resolveRepo (policy writes keyed by repo UUID).
 */
async function resolveRepoUuid(workspaceRef, repoRef, client) {
  const candidates = repoPathCandidates(workspaceRef, repoRef);
  const tried = [];
  let lastErr = null;
  for (const c of candidates) {
    tried.push(`${c.workspace}/${c.repo}`);
    try {
      const data = await bbJson(
        route`/2.0/repositories/${c.workspace}/${c.repo}`,
        'getRepository',
        client
      );
      const id = (data && (data.uuid || data.id)) || null;
      if (id) return unwrap(id);
    } catch (e) {
      lastErr = e;
      if (!(e.status === 404 || e.status === 403)) throw e;
    }
  }
  const err = new Error(
    `Bitbucket repository resolution failed (tried: ${tried.join(', ')}): ${lastErr ? lastErr.message.slice(0, 220) : 'no candidates'}`
  );
  err.code = 'repo_not_found';
  err.status = lastErr && lastErr.status;
  throw err;
}
function commitMessage(c) {
  if (!c) return '';
  if (typeof c.message === 'string') return c.message;
  if (c.message && typeof c.message === 'object') {
    return c.message.raw || c.message.formatted || '';
  }
  if (typeof c.summary === 'string') return c.summary;
  if (c.summary && typeof c.summary === 'object') return c.summary.raw || '';
  return '';
}

/** Head SHA of the PR source branch (from PR detail), if present. */
function prHeadSha(pr) {
  return (pr && pr.source && pr.source.commit && pr.source.commit.hash) || null;
}

// Pull-request commit pagination is bounded: 10 pages x pagelen (100) = 1000
// commits. Beyond the cap the list is refused (fail closed) instead of being
// silently truncated — a dropped Built-by trailer would make the merge gate
// treat an AI-built PR as an exempt human PR.
const MAX_COMMIT_PAGES = 10;

/** Path+query from a Bitbucket `next` link (same-origin API URL) or a raw path. */
function nextPagePath(next) {
  if (!next || typeof next !== 'string') return null;
  try {
    const u = new URL(next, 'https://api.bitbucket.org');
    if (u.origin !== 'https://api.bitbucket.org') return null;
    return `${u.pathname}${u.search}`;
  } catch {
    return next.startsWith('/') ? next : null;
  }
}

/**
 * Commits on the PR source branch (for Built-by trailers), following all
 * pages up to MAX_COMMIT_PAGES. Throws commit_list_truncated (fail closed)
 * when a PR has more commits than the bounded walk can cover.
 */
async function listPullRequestCommits(workspaceUuid, repoUuid, prId, limit = 100, client) {
  let next = route`/2.0/repositories/${unwrap(workspaceUuid)}/${unwrap(repoUuid)}/pullrequests/${prId}/commits?pagelen=${limit}`;
  const values = [];
  const seen = new Set();
  for (let page = 0; page < MAX_COMMIT_PAGES; page += 1) {
    const key = String(next);
    if (seen.has(key)) break;
    seen.add(key);
    const data = await bbJson(next, 'listPullRequestCommits', client);
    if (!data || !Array.isArray(data.values)) {
      const err = new Error(`Bitbucket commit list for PR ${prId} returned no values array; refusing to evaluate builder identity (fail closed)`);
      err.code = 'commit_list_invalid';
      err.status = 502;
      throw err;
    }
    for (const c of data.values) values.push(c);
    const rawNext = data.next;
    if (!rawNext) {
      return values.map((c) => ({
        hash: c.hash,
        message: commitMessage(c),
        author: c.author && (c.author.display_name || c.author.name),
      }));
    }
    // A next link we cannot follow safely (unparseable or off-origin) must
    // fail closed below, never silently truncate the list.
    const following = nextPagePath(rawNext);
    if (!following) break;
    next = following;
  }
  const err = new Error(
    `PR commit list for PR ${prId} exceeds ${MAX_COMMIT_PAGES} pages (or repeats its pagination cursor); refusing to evaluate builder identity on an incomplete list (fail closed)`
  );
  err.code = 'commit_list_truncated';
  err.status = 502;
  throw err;
}

// Hard ceiling on a fetched diff body (mirrors MAX_DIFF_TOTAL_CHARS in
// core.js, which enforces the same limit on the returned text before any
// provider spend). Checked via Content-Length when the runtime exposes it,
// so an oversize diff is refused without buffering the whole body first.
const MAX_DIFF_BYTES = 2000000;

/** Unified diff of the PR (capped by caller if needed). */
async function getPullRequestDiff(workspaceUuid, repoUuid, prId, client) {
  const res = await clientOf(client).requestBitbucket(
    route`/2.0/repositories/${unwrap(workspaceUuid)}/${unwrap(repoUuid)}/pullrequests/${prId}/diff`,
    { headers: { Accept: 'text/plain' } }
  );
  const declared = res.headers && typeof res.headers.get === 'function'
    ? Number(res.headers.get('content-length'))
    : NaN;
  if (Number.isFinite(declared) && declared > MAX_DIFF_BYTES) {
    const err = new Error(`Bitbucket diff too large (${declared} bytes; limit ${MAX_DIFF_BYTES}). Split the PR into smaller changes.`);
    err.code = 'diff_too_large';
    err.status = 413;
    throw err;
  }
  const text = await res.text();
  if (!res.ok) {
    const err = new Error(`Bitbucket diff ${res.status}: ${text.slice(0, 200)}`);
    err.status = res.status;
    throw err;
  }
  // Post-read byte check: the Content-Length pre-check above only fires when
  // the runtime exposes the header. Enforce the same byte ceiling on the
  // buffered body so both paths refuse identically (core.js re-checks the
  // char count before any provider spend).
  if (Buffer.byteLength(text, 'utf8') > MAX_DIFF_BYTES) {
    const err = new Error(`Bitbucket diff too large (over ${MAX_DIFF_BYTES} bytes; limit ${MAX_DIFF_BYTES}). Split the PR into smaller changes.`);
    err.code = 'diff_too_large';
    err.status = 413;
    throw err;
  }
  return text;
}

/** Post a PR comment. */
async function postPullRequestComment(workspaceUuid, repoUuid, prId, markdown, client) {
  const res = await clientOf(client).requestBitbucket(
    route`/2.0/repositories/${unwrap(workspaceUuid)}/${unwrap(repoUuid)}/pullrequests/${prId}/comments`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ content: { raw: markdown } }),
    }
  );
  const text = await res.text();
  if (!res.ok) {
    const err = new Error(`Bitbucket comment ${res.status}: ${text.slice(0, 200)}`);
    err.status = res.status;
    throw err;
  }
  return parseJsonSafe(text);
}

/**
 * Post a diff-anchored inline comment on one new-file line.
 * Bitbucket Cloud shape: inline { from, to, path } where `to` is the head
 * (new) line and `from` the base line; from=to anchors a context/added
 * line on the head side. Best-effort by design: callers swallow failures
 * (the flat verdict comment remains the canonical audit record). An empty
 * path is rejected client-side — the API has historically broken PR
 * activity rendering on malformed inline payloads (BCLOUD-23317).
 */
async function postInlinePullRequestComment(workspaceUuid, repoUuid, prId, markdown, path, line, client) {
  const file = String(path || '').trim();
  const ln = Number(line);
  if (!file || !Number.isFinite(ln) || ln <= 0) {
    const err = new Error(`Invalid inline anchor (path=${JSON.stringify(path)}, line=${line})`);
    err.code = 'invalid_inline_anchor';
    throw err;
  }
  const res = await clientOf(client).requestBitbucket(
    route`/2.0/repositories/${unwrap(workspaceUuid)}/${unwrap(repoUuid)}/pullrequests/${prId}/comments`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        content: { raw: markdown },
        inline: { from: Math.round(ln), to: Math.round(ln), path: file },
      }),
    }
  );
  const text = await res.text();
  if (!res.ok) {
    const err = new Error(`Bitbucket inline comment ${res.status}: ${text.slice(0, 200)}`);
    err.status = res.status;
    throw err;
  }
  return parseJsonSafe(text);
}

/** Update a PR's description (edited from the webtrigger for demo hygiene). */
async function updatePullRequestDescription(workspaceUuid, repoUuid, prId, description, client) {
  const res = await clientOf(client).requestBitbucket(
    route`/2.0/repositories/${unwrap(workspaceUuid)}/${unwrap(repoUuid)}/pullrequests/${prId}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ description }),
    }
  );
  const text = await res.text();
  if (!res.ok) {
    const err = new Error(`Bitbucket PR update ${res.status}: ${text.slice(0, 200)}`);
    err.status = res.status;
    throw err;
  }
  return parseJsonSafe(text);
}

module.exports = { MAX_COMMIT_PAGES, MAX_DIFF_BYTES, unwrap, wrapUuid, isUuidLike, repoPathCandidates, canonicalFromPr, slugPairFromLinks, resolveRepo, resolveRepoUuid, currentUserRepoPermission, commitMessage, prHeadSha, listPullRequestCommits, getPullRequestDiff, postPullRequestComment, postInlinePullRequestComment, updatePullRequestDescription };
