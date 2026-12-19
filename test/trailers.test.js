'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { modelFamily, parseTrailers, builderFromCommits, isCrossFamily, messageText } = require('../src/trailers');
const { pickReviewer, REVIEWER_CHAIN } = require('../src/reviewer');

test('modelFamily maps known models', () => {
  assert.equal(modelFamily('meta/muse-ember-1.1:free'), 'meta-muse');
  assert.equal(modelFamily('Muse Ember 1.1'), 'meta-muse');
  assert.equal(modelFamily('codestral-latest'), 'mistral');
  assert.equal(modelFamily('mistral-medium-3-5'), 'mistral');
  assert.equal(modelFamily('gpt-5-codex'), 'openai-gpt');
  assert.equal(modelFamily('Opus 4.5 via Claude Code'), 'anthropic-claude');
  assert.equal(modelFamily('google/gemma-4-31b-it:free'), 'google-gemma');
  assert.equal(modelFamily('devstral-2512'), 'mistral');
  assert.equal(modelFamily('command-r7b'), 'cohere-command');
  assert.equal(modelFamily('z-ai/glm-5.3:free'), 'zhipu-glm');
  assert.equal(modelFamily(''), null);
});

test('mixed known + unknown trailers: unknown poisons identity even when known family dominates', () => {
  const r = builderFromCommits([
    { message: 'new\n\nBuilt-by: banana-7' },
    { message: 'old\n\nBuilt-by: codestral-latest (Mistral Vibe)' },
    { message: 'older\n\nBuilt-by: codestral-latest (Mistral Vibe)' },
  ]);
  assert.equal(r.builderFamily, 'mistral', 'dominant known family still reported');
  assert.equal(r.hasUnknownBuilder, true);
  assert.equal(r.unknownBuilder, 'banana-7');
  const clean = builderFromCommits([{ message: 'x\n\nBuilt-by: codestral-latest' }]);
  assert.equal(clean.hasUnknownBuilder, false);
  assert.equal(clean.unknownBuilder, null);
});

test('parseTrailers extracts Built-by and Reviewed-by', () => {
  const msg = [
    'feat: thing',
    '',
    'Built-by: meta/muse-ember-1.1:free (OpenCode)',
    'Reviewed-by: codestral-latest',
  ].join('\n');
  const t = parseTrailers(msg);
  assert.equal(t.builderFamily, 'meta-muse');
  assert.equal(t.reviewerFamily, 'mistral');
});

test('Bitbucket object-shaped commit messages are parsed (message.raw)', () => {
  assert.match(messageText({ raw: 'feat: x\n\nBuilt-by: codestral-latest' }), /Built-by:/);
  const t = parseTrailers({ raw: 'feat: thing\n\nBuilt-by: codestral-latest (Mistral Vibe)' });
  assert.equal(t.builder, 'codestral-latest (Mistral Vibe)');
  assert.equal(t.builderFamily, 'mistral');
  const r = builderFromCommits([
    { message: { raw: 'feat: add calc helpers (demo)\n\nBuilt-by: codestral-latest (Mistral Vibe)' } },
  ]);
  assert.equal(r.builderFamily, 'mistral');
});

test('builderFromCommits picks dominant builder; ties go to the newest commit', () => {
  const commits = [
    { message: 'a\n\nBuilt-by: Muse Ember 1.1' },
    { message: 'b\n\nBuilt-by: Muse Ember 1.1' },
    { message: 'c\n\nBuilt-by: Gemma 4 31B' },
  ];
  const r = builderFromCommits(commits);
  assert.equal(r.builderFamily, 'meta-muse');
  assert.equal(r.trailerCount, 2);
  assert.deepEqual(r.builderFamilies, ['meta-muse', 'google-gemma']);
  assert.deepEqual(r.builders, ['Muse Ember 1.1', 'Gemma 4 31B']);

  // Bitbucket returns newest-first: the Muse fix is listed before the older Gemma commit.
  const tied = builderFromCommits([
    { message: 'new\n\nBuilt-by: meta/muse-ember-1.1:free (OpenCode)' },
    { message: 'old\n\nBuilt-by: google/gemma-4-31b-it:free' },
  ]);
  assert.equal(tied.builderFamily, 'meta-muse');
  assert.deepEqual(tied.builderFamilies, ['meta-muse', 'google-gemma']);
});

test('isCrossFamily requires both known and different', () => {
  assert.equal(isCrossFamily('meta-muse', 'mistral'), true);
  assert.equal(isCrossFamily('meta-muse', 'anthropic-claude'), true);
  assert.equal(isCrossFamily('meta-muse', 'meta-muse'), false);
  assert.equal(isCrossFamily(null, 'mistral'), false);
});

test('pickReviewer never returns the builder family; demo pairing is Mistral-built -> Muse', () => {
  const forMistral = pickReviewer('mistral');
  assert.equal(forMistral.family, 'meta-muse');
  assert.equal(forMistral.model, 'meta/muse-ember-1.1:free');
  assert.equal(forMistral.provider, 'openrouter');

  const forMuse = pickReviewer('meta-muse');
  assert.equal(forMuse.family, 'google-gemma');
  assert.equal(forMuse.model, 'google/gemma-4-31b-it:free');

  const forClaude = pickReviewer('anthropic-claude');
  assert.equal(forClaude.family, 'meta-muse');

  // Mixed PR: reviewer must differ from EVERY builder family present.
  const forMixed = pickReviewer(['mistral', 'meta-muse']);
  assert.equal(forMixed.family, 'google-gemma');

  // Chain preference: Muse first (Mistral-built demo), then other OpenRouter
  // :free families, Mistral direct, Forge LLMs Claude last resort. No
  // same-model/demo fallback candidate exists.
  assert.equal(REVIEWER_CHAIN.length, 7);
  assert.equal(REVIEWER_CHAIN[0].provider, 'openrouter');
  assert.equal(REVIEWER_CHAIN[0].model, 'meta/muse-ember-1.1:free');
  assert.equal(REVIEWER_CHAIN.at(-2).provider, 'mistral');
  assert.equal(REVIEWER_CHAIN.at(-2).model, 'codestral-latest');
  assert.equal(REVIEWER_CHAIN.at(-1).provider, 'forge');
  assert.equal(REVIEWER_CHAIN.at(-1).model, 'claude-sonnet-5-5');
  assert.equal(REVIEWER_CHAIN.at(-1).family, 'anthropic-claude');
  assert.ok(REVIEWER_CHAIN.slice(0, 5).every((c) => c.provider === 'openrouter' && c.model.endsWith(':free')));
  assert.equal(pickReviewer(null), null);
  assert.equal(pickReviewer(''), null);
});

test('explicit (family: …) aliases canonicalise to pattern family IDs (2026-12-18 review)', () => {
  // Without canonicalisation, "(family: claude)" stayed "claude" while
  // pattern-detected Claude builders are "anthropic-claude" — exact-match
  // filters would then let the Forge Claude candidate review a Claude
  // builder that declared the short alias.
  assert.equal(modelFamily('acme-1 (family: claude)'), 'anthropic-claude');
  assert.equal(modelFamily('acme-1 (family: Anthropic)'), 'anthropic-claude');
  assert.equal(modelFamily('acme-1 (family: gpt)'), 'openai-gpt');
  assert.equal(modelFamily('acme-1 (family: codestral)'), 'mistral');
  assert.equal(modelFamily('acme-1 (family: google)'), 'google-gemma');
  assert.equal(modelFamily('acme-1 (family: glm)'), 'zhipu-glm');
  assert.equal(modelFamily('acme-1 (family: nvidia)'), 'nvidia-nemotron');
  assert.equal(modelFamily('acme-1 (family: acme-coder)'), 'acme-coder', 'unknown families pass through unchanged');
  // The chain filter must now exclude the Forge Claude candidate for a
  // Claude builder that declared the alias.
  const families = [modelFamily('acme-1 (family: claude)')];
  const { REVIEWER_CHAIN: chain } = require('../src/reviewer');
  assert.ok(chain.filter((c) => !families.includes(c.family)).every((c) => c.family !== 'anthropic-claude'));
});

test('additional OpenRouter families pattern-match (Gemini, Nova, Sonar, Palmyra)', () => {
  assert.equal(modelFamily('google/gemini-2.5-flash'), 'google-gemini');
  assert.equal(modelFamily('google/gemini-2.5-pro'), 'google-gemini');
  assert.equal(modelFamily('amazon/nova-pro-v1'), 'amazon-nova');
  assert.equal(modelFamily('amazon/nova-lite-v1'), 'amazon-nova');
  assert.equal(modelFamily('perplexity/sonar-pro'), 'perplexity-sonar');
  assert.equal(modelFamily('writer/palmyra-x5'), 'writer-palmyra');
  assert.equal(modelFamily('minimax/minimax-m2'), 'minimax');
  assert.equal(modelFamily('ibm-granite/granite-4.0-h-micro'), 'ibm-granite');
  assert.equal(modelFamily('ibm-granite/granite-3.3-70b-instruct'), 'ibm-granite');
  // Explicit declarations canonicalise onto the same IDs.
  assert.equal(modelFamily('acme-1 (family: gemini)'), 'google-gemini');
  assert.equal(modelFamily('acme-1 (family: nova)'), 'amazon-nova');
  assert.equal(modelFamily('acme-1 (family: sonar)'), 'perplexity-sonar');
  assert.equal(modelFamily('acme-1 (family: palmyra)'), 'writer-palmyra');
  assert.equal(modelFamily('acme-1 (family: minimax)'), 'minimax');
  assert.equal(modelFamily('acme-1 (family: granite)'), 'ibm-granite');
  assert.equal(modelFamily('acme-1 (family: google-gemini)'), 'google-gemini');
  // A Gemini builder is cross-family vs the Gemma reviewer candidate and
  // vice versa (distinct canonical IDs, neither filters the other out).
  assert.equal(isCrossFamily(modelFamily('google/gemini-2.5-flash'), 'google-gemma'), true);
  assert.equal(isCrossFamily(modelFamily('google/gemma-4-31b-it:free'), 'google-gemini'), true);
});
