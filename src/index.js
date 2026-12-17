'use strict';

/**
 * ReviewRelay entrypoint — manifest handlers point here (src/index.<export>).
 * Logic lives in core.js (review flow), gate.js (resolver + merge check),
 * and mcp.js (Rovo MCP tools).
 */

const { resolverHandler, mergeCheckHandler, webtriggerHandler } = require('./gate');
const {
  getPrContextHandler,
  requestCrossReviewHandler,
  getReviewVerdictHandler,
} = require('./mcp');

module.exports = {
  webtriggerHandler,
  resolverHandler,
  mergeCheckHandler,
  getPrContextHandler,
  requestCrossReviewHandler,
  getReviewVerdictHandler,
};
