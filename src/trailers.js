'use strict';

/**
 * Commit-trailer identity (locked decision Q3=B).
 * Parses `Built-by:` / `Reviewed-by:` trailers from commit messages and maps
 * model names to families so same-family review can be refused in code.
 */

// Most-specific names first; checked top to bottom against the base model name.
const FAMILY_PATTERNS = [
  // Muse is Meta's model family — keep it separate from Anthropic Claude models.
  [/muse/i, 'meta-muse'],
  [/opus|sonnet|haiku|claude/i, 'anthropic-claude'],
  [/gpt|o[1345][-\s]|codex/i, 'openai-gpt'],
  [/deepseek/i, 'deepseek'],
  [/nemotron/i, 'nvidia-nemotron'],
  [/llama/i, 'meta-llama'],
  [/qwen/i, 'qwen'],
  [/devstral|magistral|ministral|mistral|codestral/i, 'mistral'],
  [/gemma/i, 'google-gemma'],
  [/kimi/i, 'moonshot-kimi'],
  [/glm/i, 'zhipu-glm'],
  [/grok/i, 'xai-grok'],
  [/flint/i, 'recursive-flint'],
  [/command/i, 'cohere-command'],
  [/phi[-_ ]?[34]\b/i, 'microsoft-phi'],
  [/starcoder|stable[-_ ]?code/i, 'stability-starcoder'],
];

/** Normalize a declared family string: lowercase, spaces/underscores -> hyphens. */
function normalizeFamily(v) {
  const s = String(v || '').trim().toLowerCase().replace(/[\s_]+/g, '-').replace(/^-+|-+$/g, '');
  return s || null;
}

/**
 * Explicit family declaration in a trailer value, e.g.
 * `Built-by: acme-coder-2 (family: acme-coder)`. This is the ONLY way an
 * otherwise-unknown model gets a family (owner decision 2026-12-15):
 * invented names without a declaration fail closed (family null).
 */
function explicitFamily(value) {
  if (!value) return null;
  const m = String(value).match(/\(\s*family\s*:\s*([^)]+?)\)/i)
    || String(value).match(/\[\s*family\s*:\s*([^\]]+?)\]/i);
  if (!m) return null;
  const normalized = normalizeFamily(m[1]);
  return normalized && /^[a-z0-9][a-z0-9._-]*$/.test(normalized) ? normalized : null;
}

function modelFamily(modelName) {
  if (!modelName) return null;
  const explicit = explicitFamily(modelName);
  if (explicit) return explicit;
  // Match patterns against the base name (strip parenthetical/bracketed
  // annotations like "(Mistral Vibe)" or "[Mandola](url)" first).
  const base = String(modelName).replace(/\([^)]*\)|\[[^\]]*\]/g, ' ');
  for (const [re, family] of FAMILY_PATTERNS) {
    if (re.test(base)) return family;
  }
  // Unknown model: fail closed. Declare `(family: <name>)` in the trailer.
  return null;
}

/**
 * Parse trailers from a commit message.
 * @returns {{builder: string|null, builderFamily: string|null,
 *            reviewer: string|null, reviewerFamily: string|null}}
 */
function messageText(message) {
  if (!message) return '';
  if (typeof message === 'string') return message;
  if (typeof message === 'object') {
    return message.raw || message.formatted || message.html || '';
  }
  return String(message);
}

function parseTrailers(message) {
  const out = { builder: null, builderFamily: null, reviewer: null, reviewerFamily: null };
  const text = messageText(message);
  if (!text) return out;
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^(Built-by|Reviewed-by)\s*:\s*(.+?)\s*$/i);
    if (!m) continue;
    const value = m[2].trim();
    if (/^built-by$/i.test(m[1])) {
      out.builder = value;
      out.builderFamily = modelFamily(value);
    } else {
      out.reviewer = value;
      out.reviewerFamily = modelFamily(value);
    }
  }
  return out;
}

/**
 * Aggregate builder identities across a PR's commits.
 * Returns the dominant (most frequent) builder + its family.
 * Bitbucket returns PR commits newest-first, so ties are broken in favour of
 * the builder seen earliest in the list (the most recent commit). That lets a
 * newer Muse fix commit outrank an older trailer in a mixed-history PR.
 * @param {Array<{message?: string}>} commits Newest-first (Bitbucket API order)
 */
function builderFromCommits(commits) {
  const counts = new Map();
  const firstSeen = new Map();
  const builders = [];
  const builderFamilies = [];
  const list = commits || [];
  let unknownBuilder = null;
  for (let i = 0; i < list.length; i += 1) {
    const t = parseTrailers(list[i] && list[i].message);
    if (t.builder) {
      counts.set(t.builder, (counts.get(t.builder) || 0) + 1);
      if (!firstSeen.has(t.builder)) firstSeen.set(t.builder, i);
      if (!builders.includes(t.builder)) builders.push(t.builder);
      if (t.builderFamily && !builderFamilies.includes(t.builderFamily)) {
        builderFamilies.push(t.builderFamily);
      }
      // Any trailer whose family cannot be identified (unknown model with
      // no explicit `(family: x)`) poisons the PR identity: callers fail
      // closed even when a known family dominates the other commits.
      if (!t.builderFamily && !unknownBuilder) unknownBuilder = t.builder;
    }
  }
  let builder = null;
  let best = 0;
  let bestIdx = Number.POSITIVE_INFINITY;
  for (const [name, n] of counts) {
    const idx = firstSeen.get(name) || 0;
    if (n > best || (n === best && idx < bestIdx)) {
      best = n;
      bestIdx = idx;
      builder = name;
    }
  }
  return {
    builder,
    builderFamily: builder ? modelFamily(builder) : null,
    // ALL distinct builders/families in the PR (commit order). The reviewer
    // must differ from every family here, not just the dominant one.
    builders,
    builderFamilies,
    // First trailer with an unidentifiable family, if any. When set, the
    // PR identity is unclaimed territory: review/gate fail closed until
    // that trailer declares `(family: <name>)`.
    unknownBuilder,
    hasUnknownBuilder: Boolean(unknownBuilder),
    trailerCount: best,
  };
}

/** True when reviewer family differs from builder family (both known). */
function isCrossFamily(builderFamily, reviewerFamily) {
  return Boolean(builderFamily && reviewerFamily && builderFamily !== reviewerFamily);
}

module.exports = { modelFamily, messageText, parseTrailers, builderFromCommits, isCrossFamily, normalizeFamily, explicitFamily };
