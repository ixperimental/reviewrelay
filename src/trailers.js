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
  [/gemini/i, 'google-gemini'],
  [/nova/i, 'amazon-nova'],
  [/sonar/i, 'perplexity-sonar'],
  [/palmyra/i, 'writer-palmyra'],
  [/minimax/i, 'minimax'],
  [/granite/i, 'ibm-granite'],
];

/**
 * Canonical aliases for explicit `(family: …)` declarations. Without this,
 * `(family: claude)` stays the string "claude" while pattern-detected Claude
 * builders are "anthropic-claude" — exact-match family filters would then
 * let a Claude reviewer (Forge candidate) review a Claude builder declaring
 * the short alias. Every known shorthand maps to the family ID its
 * pattern-detected form produces, so both spellings compare equal.
 */
const FAMILY_ALIASES = {
  muse: 'meta-muse',
  claude: 'anthropic-claude',
  anthropic: 'anthropic-claude',
  gpt: 'openai-gpt',
  openai: 'openai-gpt',
  chatgpt: 'openai-gpt',
  codex: 'openai-gpt',
  google: 'google-gemma',
  gemma: 'google-gemma',
  llama: 'meta-llama',
  codestral: 'mistral',
  devstral: 'mistral',
  magistral: 'mistral',
  ministral: 'mistral',
  glm: 'zhipu-glm',
  zhipu: 'zhipu-glm',
  'z-ai': 'zhipu-glm',
  nemotron: 'nvidia-nemotron',
  nvidia: 'nvidia-nemotron',
  kimi: 'moonshot-kimi',
  moonshot: 'moonshot-kimi',
  grok: 'xai-grok',
  xai: 'xai-grok',
  flint: 'recursive-flint',
  recursive: 'recursive-flint',
  command: 'cohere-command',
  cohere: 'cohere-command',
  phi: 'microsoft-phi',
  'phi-3': 'microsoft-phi',
  'phi-4': 'microsoft-phi',
  starcoder: 'stability-starcoder',
  stability: 'stability-starcoder',
  gemini: 'google-gemini',
  nova: 'amazon-nova',
  sonar: 'perplexity-sonar',
  perplexity: 'perplexity-sonar',
  palmyra: 'writer-palmyra',
  writer: 'writer-palmyra',
  minimax: 'minimax',
  granite: 'ibm-granite',
  ibm: 'ibm-granite',
};

/** Normalize a declared family string: lowercase, spaces/underscores -> hyphens, then canonicalise known aliases. */
function normalizeFamily(v) {
  const s = String(v || '').trim().toLowerCase().replace(/[\s_]+/g, '-').replace(/^-+|-+$/g, '');
  if (!s) return null;
  if (FAMILY_ALIASES[s]) return FAMILY_ALIASES[s];
  // Pattern fallback: declarations like `(family: mistral ai)` or
  // `(family: claude sonnet)` contain a known family name but are not exact
  // aliases. Canonicalise them to the pattern family ID — collapsing toward
  // a known family is the safe direction (it can only widen same-family
  // filtering, never narrow it). Genuinely unknown names pass through.
  for (const [re, family] of FAMILY_PATTERNS) {
    if (re.test(s)) return family;
  }
  return s;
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
  const out = { builder: null, builderFamily: null, builders: [], builderFamilies: [], unknownBuilders: [], reviewer: null, reviewerFamily: null };
  const text = messageText(message);
  if (!text) return out;
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^(Built-by|Reviewed-by)\s*:\s*(.+?)\s*$/i);
    if (!m) continue;
    const value = m[2].trim();
    if (/^built-by$/i.test(m[1])) {
      out.builder = value;
      out.builderFamily = modelFamily(value);
      if (!out.builders.includes(value)) out.builders.push(value);
      if (out.builderFamily) {
        if (!out.builderFamilies.includes(out.builderFamily)) out.builderFamilies.push(out.builderFamily);
      } else if (!out.unknownBuilders.includes(value)) {
        out.unknownBuilders.push(value);
      }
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
      // Count EVERY Built-by trailer in the commit message, not just the last
      // one (2026-12-18 review): parseTrailers exposes all of them in
      // t.builders, so a commit co-built by two models credits each.
      const commitBuilders = (t.builders && t.builders.length ? t.builders : [t.builder])
        .filter(Boolean);
      for (const name of commitBuilders) {
        counts.set(name, (counts.get(name) || 0) + 1);
        if (!firstSeen.has(name)) firstSeen.set(name, i);
        if (!builders.includes(name)) builders.push(name);
      }
      for (const family of (t.builderFamilies || (t.builderFamily ? [t.builderFamily] : []))) {
        if (!builderFamilies.includes(family)) builderFamilies.push(family);
      }
      for (const name of (t.unknownBuilders || (!t.builderFamily ? [t.builder] : []))) {
        if (name && !unknownBuilder) unknownBuilder = name;
      }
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

module.exports = { modelFamily, messageText, parseTrailers, builderFromCommits, isCrossFamily, normalizeFamily, explicitFamily, FAMILY_ALIASES };
