'use strict';

/**
 * End-to-end smoke test of the review flow with mocked Bitbucket + OpenRouter.
 * Proves: trailer parsing -> family enforcement -> reviewer call -> verdict
 * parsing -> comment/storage shaping, without network or Forge runtime.
 * (src/index.js itself needs @forge/api; here we exercise the same logic
 *  pieces it composes: trailers + reviewer.)
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { builderFromCommits } = require('../src/trailers');
const {
  reviewWithFallback, parseReviewJson, renderReviewMarkdown, cleanInline,
  diffAnchorIndex, resolveDiffAnchor,
} = require('../src/reviewer');

/** Reviewer content in the new structured-JSON contract. */
function jsonReview(verdict, summary, findings = [], risks = []) {
  return JSON.stringify({ verdict, summary, findings, risks });
}

function fakeFetchFactory(capture) {
  return async (url, init) => {
    capture.url = url;
    capture.body = JSON.parse(init.body);
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        id: 'gen-test-1',
        model: 'meta/muse-ember-1.1:free',
        choices: [{
          message: {
            content: jsonReview(
              'REQUEST_CHANGES',
              'off-by-one in add().',
              [{ severity: 'major', file: 'src/calc.js', line: 1, problem: 'add() adds 1 spuriously', fix: 'remove the +1' }],
              ['Re-run unit tests for calc.']
            ),
          },
        }],
      }),
    };
  };
}

test('full flow: Mistral-built PR reviewed by Muse, verdict parsed (object-shaped commits)', async () => {
  const commits = [
    { message: { raw: 'feat: add calc\n\nBuilt-by: codestral-latest (Mistral Vibe)', formatted: '<p>feat</p>' } },
    { message: { raw: 'fix: typo\n\nBuilt-by: codestral-latest (Mistral Vibe)' } },
  ];
  const identity = builderFromCommits(commits);
  assert.equal(identity.builderFamily, 'mistral');

  const capture = {};
  const urlCapture = {};
  const fakeFetch = async (url, init) => {
    urlCapture.url = url;
    return fakeFetchFactory(capture)(url, init);
  };
  const res = await reviewWithFallback({
    apiKeys: { openrouter: 'test-openrouter-key' },
    diff: 'diff --git a/src/calc.js b/src/calc.js\n+function add(a,b){return a+b+1}',
    builder: identity.builder,
    builderFamily: identity.builderFamily,
    fetchImpl: fakeFetch,
  });

  assert.equal(res.family, 'meta-muse');
  assert.equal(res.model, 'meta/muse-ember-1.1:free');
  assert.equal(res.actualModel, 'meta/muse-ember-1.1:free');
  assert.equal(res.requestedModel, 'meta/muse-ember-1.1:free');
  assert.equal(res.requestId, 'gen-test-1');
  assert.equal(res.provider, 'openrouter');
  assert.equal(res.verdict, 'REQUEST_CHANGES');
  assert.equal(res.findings[0].file, 'src/calc.js');
  assert.match(res.markdown, /REQUEST_CHANGES/);
  assert.match(res.markdown, /add\(\) adds 1 spuriously/);
  assert.match(capture.body.messages[0].content, /ONLY a JSON object/);
  assert.match(capture.body.messages[1].content, /Built by:/);
  assert.equal(urlCapture.url, 'https://openrouter.ai/api/v1/chat/completions');
});

test('same-family review is refused before any network call', async () => {
  let called = false;
  await assert.rejects(
    reviewWithFallback({
      apiKeys: { mistral: 'test-mistral-key', openrouter: 'test-key-not-real' },
      diff: 'x',
      builder: 'meta/muse-ember-1.1:free (OpenCode)',
      builderFamily: 'meta-muse',
      reviewerFamily: 'meta-muse',
      fetchImpl: async () => { called = true; throw new Error('should not be called'); },
    }),
    /Same-family review refused/
  );
  assert.equal(called, false);
});

test('all cross-family candidates 402 fails closed for a Muse-built PR (no same-family fallback)', async () => {
  const seen = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    seen.push(`${url} :: ${body.model}`);
    return { ok: false, status: 402, text: async () => '{"message":"Your organization has no API plan","type":"billing_no_api_budget_configured"}' };
  };
  await assert.rejects(
    reviewWithFallback({
      apiKeys: { openrouter: 'or-key', mistral: 'mistral-key' },
      diff: 'x',
      builder: 'meta/muse-ember-1.1:free (OpenCode)',
      builderFamily: 'meta-muse',
      fetchImpl,
      // Forge LLMs is the final candidate; stub it to billing-fail too so
      // the chain exhausts at the true end.
      forgeChat: async () => { const e = new Error('forge billing'); e.status = 402; e.code = 'billing_required'; throw e; },
    }),
    (e) => e.status === 402 && e.provider === 'forge'
  );
  // Muse is the builder family, so the Muse candidate is filtered out entirely;
  // every other cross-family candidate is tried in chain order, Forge LLMs last.
  assert.ok(!seen.some((s) => s.includes('muse-ember')), 'Muse candidate must never be called');
  assert.equal(seen.at(-1), 'https://api.mistral.ai/v1/chat/completions :: codestral-latest');
  assert.ok(seen.length >= 2, 'OpenRouter cross-family candidates tried before Mistral');
});

test('unknown builder family is refused before any network call (fail closed)', async () => {
  let called = false;
  await assert.rejects(
    reviewWithFallback({
      apiKeys: { openrouter: 'or-key', mistral: 'mistral-key' },
      diff: 'x',
      builder: null,
      builderFamily: null,
      fetchImpl: async () => { called = true; throw new Error('should not be called'); },
    }),
    (e) => e.code === 'unknown_builder'
  );
  assert.equal(called, false);
});

test('Mistral-built PR is reviewed by Muse; Mistral candidate is never called', async () => {
  const seenModels = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    seenModels.push(body.model);
    if (url.includes('api.mistral.ai')) {
      return { ok: false, status: 402, text: async () => '{"message":"Your organization has no API plan"}' };
    }
    return {
      ok: true, status: 200,
      text: async () => JSON.stringify({ id: 'gen-smoke-1', model: body.model, choices: [{ message: { content: jsonReview('APPROVE', 'ok.', [{ severity: 'minor', file: null, line: null, problem: 'style.', fix: null }], []) } }] }),
    };
  };
  const res = await reviewWithFallback({
    apiKeys: { openrouter: 'or-key', mistral: 'mistral-key' },
    diff: 'x',
    builder: 'codestral-latest',
    builderFamily: 'mistral',
    fetchImpl,
  });
  assert.equal(res.provider, 'openrouter');
  assert.equal(res.family, 'meta-muse');
  // Mistral-built -> Mistral candidate is filtered out by family before any call.
  assert.deepEqual(seenModels, ['meta/muse-ember-1.1:free']);
});

test('Mistral-built PR: Muse 429 falls through to next cross-family reviewer, never same-family', async () => {
  const seenModels = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    seenModels.push(body.model);
    if (body.model === 'meta/muse-ember-1.1:free') {
      return { ok: false, status: 429, text: async () => '{}' };
    }
    return {
      ok: true, status: 200,
      text: async () => JSON.stringify({ id: 'gen-smoke-2', model: body.model, choices: [{ message: { content: jsonReview('REQUEST_CHANGES', 'bug.', [{ severity: 'major', file: 'x.js', line: 1, problem: 'x', fix: 'y' }], []) } }] }),
    };
  };
  const res = await reviewWithFallback({
    apiKeys: { openrouter: 'or-key', mistral: 'mistral-key' },
    diff: 'x',
    builder: 'codestral-latest (Mistral Vibe)',
    builderFamily: 'mistral',
    fetchImpl,
  });
  assert.equal(res.family, 'google-gemma');
  assert.equal(res.requestedModel, 'google/gemma-4-31b-it:free');
  assert.deepEqual(seenModels, ['meta/muse-ember-1.1:free', 'google/gemma-4-31b-it:free']);
});

test('mixed builder families: reviewer matching ANY builder family is refused before any call', async () => {
  let called = false;
  await assert.rejects(
    reviewWithFallback({
      apiKeys: { openrouter: 'or-key' },
      diff: 'x',
      builder: 'codestral-latest',
      builderFamilies: ['mistral', 'meta-muse'],
      reviewerFamily: 'meta-muse',
      fetchImpl: async () => { called = true; throw new Error('should not be called'); },
    }),
    (e) => e.code === 'same_family'
  );
  assert.equal(called, false);
});

test('parseReviewJson: fenced JSON accepted, verdict enum enforced, garbage rejected', () => {
  const fenced = '```json\n' + jsonReview('approve', 'ok', [], []) + '\n```';
  const parsed = parseReviewJson(fenced);
  assert.equal(parsed.verdict, 'APPROVE');
  assert.match(renderReviewMarkdown(parsed), /## Verdict\nAPPROVE/);
  assert.throws(() => parseReviewJson('## Verdict\nAPPROVE — free text only'), (e) => e.code === 'invalid_response' && e.status === 502);
  assert.throws(() => parseReviewJson(jsonReview('SHIPS_IT_ANYWAY', 'no', [], [])), (e) => e.code === 'invalid_response');
  assert.throws(() => parseReviewJson(''), (e) => e.code === 'invalid_response');
});

test('parseReviewJson: markdown injection neutralized, text capped, lists bounded', () => {
  const longSummary = 'x'.repeat(400);
  const manyFindings = Array.from({ length: 25 }, (_, i) => ({
    severity: 'minor', file: 'x.js', line: i + 1,
    problem: '# Heading\n[click](https://evil.example) `code` ' + 'y'.repeat(600),
    fix: 'fix\n- injected bullet',
  }));
  const manyRisks = Array.from({ length: 15 }, (_, i) => 'risk ' + i);
  const parsed = parseReviewJson(jsonReview('REQUEST_CHANGES', longSummary, manyFindings, manyRisks));
  assert.ok(parsed.summary.length <= 300, 'summary capped');
  assert.equal(parsed.findings.length, 20, 'findings capped at 20');
  assert.equal(parsed.risks.length, 10, 'risks capped at 10');
  const f = parsed.findings[0];
  assert.ok(!f.problem.includes('\n'), 'newline collapsed to single line');
  assert.ok(f.problem.includes('\\[click'), 'link bracket escaped');
  assert.ok(!f.problem.includes('`'), 'backticks neutralized');
  assert.ok(f.problem.length <= 500, 'problem capped');
  assert.ok(!f.fix.includes('\n'), 'fix collapsed to single line');
  const md = renderReviewMarkdown(parsed);
  assert.ok(!md.includes('\n# Heading'), 'no injected heading line');
  assert.ok(md.includes('- minor:'), 'rendered as bullet list');
});

test('parseReviewJson: finding lines are positive integers or null', () => {
  const p = parseReviewJson(jsonReview('APPROVE', 'ok', [
    { severity: 'minor', file: 'a.js', line: 3.7, problem: 'p1', fix: null },
    { severity: 'minor', file: 'a.js', line: -2, problem: 'p2', fix: null },
    { severity: 'minor', file: 'a.js', line: '5', problem: 'p3', fix: null },
    { severity: 'minor', file: 'a.js', line: 0, problem: 'p4', fix: null },
    { severity: 'minor', file: 'a.js', line: 'x', problem: 'p5', fix: null },
  ], []));
  assert.deepEqual(p.findings.map((f) => f.line), [4, null, 5, null, null]);
});

test('parseReviewJson: critical or major findings override provider APPROVE', () => {
  for (const severity of ['critical', 'major']) {
    const parsed = parseReviewJson(jsonReview('APPROVE', 'looks good', [
      { severity, problem: 'Blocking defect' },
    ], []));
    assert.equal(parsed.verdict, 'REQUEST_CHANGES');
  }
  assert.equal(parseReviewJson(jsonReview('APPROVE', 'minor only', [
    { severity: 'minor', problem: 'Small issue' },
  ], [])).verdict, 'APPROVE');
});

test('cleanInline escapes brackets, collapses newlines, caps length', () => {
  const out = cleanInline('[evil](https://x.example)\n`code`', 100);
  assert.ok(out.includes('\\[evil]'));
  assert.ok(!out.includes('\n'));
  assert.ok(!out.includes('`'));
  assert.equal(cleanInline('y'.repeat(500), 100).length, 100);
});

test('diffAnchorIndex maps only real new-side hunk lines; headers in content cannot forge files', () => {
  const diff = [
    'diff --git a/src/a.js b/src/a.js',
    '--- a/src/a.js',
    '+++ b/src/a.js',
    '@@ -10,3 +20,4 @@',
    ' context old10/new20',
    '-removed old11',
    '+added new21',
    '+added new22',
    ' context old12/new23',
    '@@ -50 +60 @@',
    '-old50',
    '+new60',
    'diff --git a/src/b.js b/src/b.js',
    '--- /dev/null',
    '+++ b/src/b.js',
    '@@ -0,0 +1,2 @@',
    '+line1',
    '+line2',
    'diff --git a/src/tricky.js b/src/tricky.js',
    '--- a/src/tricky.js',
    '+++ b/src/tricky.js',
    '@@ -1,2 +1,3 @@',
    ' ctx1',
    '+++ b/fake.js',
    ' ctx2',
    'diff --git a/src/gone.js b/src/gone.js',
    '--- a/src/gone.js',
    '+++ /dev/null',
    '@@ -1,2 +0,0 @@',
    '-old1',
    '-old2',
  ].join('\n');
  const index = diffAnchorIndex(diff);

  assert.deepEqual(resolveDiffAnchor(index, 'src/a.js', 20), { path: 'src/a.js', line: 20 });
  assert.deepEqual(resolveDiffAnchor(index, './src/a.js', 21), { path: 'src/a.js', line: 21 }, 'added line normalized');
  assert.deepEqual(resolveDiffAnchor(index, 'src\\a.js', 22), { path: 'src/a.js', line: 22 }, 'backslash path normalized');
  assert.deepEqual(resolveDiffAnchor(index, 'src/a.js', 23), { path: 'src/a.js', line: 23 }, 'context line in hunk');
  assert.deepEqual(resolveDiffAnchor(index, 'src/a.js', 60), { path: 'src/a.js', line: 60 }, 'second hunk with implicit counts');
  assert.equal(resolveDiffAnchor(index, 'src/a.js', 10), null, 'old-side line number is not a head anchor');
  assert.equal(resolveDiffAnchor(index, 'src/a.js', 11), null, 'removed line old number is not a head anchor');
  assert.equal(resolveDiffAnchor(index, 'src/a.js', 24), null, 'line outside hunks is rejected');
  assert.equal(resolveDiffAnchor(index, 'src/a.js', 50), null, 'old hunk start is rejected');
  assert.equal(resolveDiffAnchor(index, 'src/a.js', 0), null);
  assert.equal(resolveDiffAnchor(index, 'src/a.js', 'x'), null);
  assert.equal(resolveDiffAnchor(index, 'src/fake.js', 1), null, 'fabricated file is rejected');
  assert.deepEqual(resolveDiffAnchor(index, 'src/tricky.js', 2), { path: 'src/tricky.js', line: 2 });
  assert.equal(resolveDiffAnchor(index, 'src/fake.js', 2), null, '+++ header text inside a hunk does not create a file');
  assert.equal(resolveDiffAnchor(index, 'src/b.js', 1).line, 1);
  assert.equal(resolveDiffAnchor(index, 'src/b.js', 2).line, 2);
  assert.equal(resolveDiffAnchor(index, 'src/b.js', 3), null);
  assert.equal(resolveDiffAnchor(index, 'src/gone.js', 1), null, 'deleted (/dev/null) file has no head-side anchor');

  const crlfIndex = diffAnchorIndex(diff.replace(/\n/g, '\r\n'));
  assert.deepEqual(resolveDiffAnchor(crlfIndex, 'src/a.js', 21), { path: 'src/a.js', line: 21 });
});

