# MCP verification — `rovo:mcp` tools exercised live (Best app with Atlassian MCP)

> Purpose: record of the live verification of ReviewRelay's three MCP tools,
> run from an external MCP client (VS Code Copilot, agent mode) against the
> developer-managed Jira companion install (`5d0df47a-c58f-418c-9961-40ca734f0f29`,
> MCP exposure enabled by the site admin 2026-12-17). Outputs below are the
> verbatim tool responses as returned at the time.
>
> Scope note (honest limitation): the companion install is not part of this
> submission and its fixed endpoint is not usable from a judge's fresh
> install — per-workspace MCP exposure requires site-admin enablement
> (Atlassian's design). The judge-facing demo paths are the Bitbucket PR
> action and merge check; this document evidences that the MCP integration
> itself works end to end.

## Setup

- Client: VS Code Copilot Chat, agent mode, MCP server `reviewrelay`
  (HTTP, `https://mcp.atlassian.com/forge/5d0df47a-c58f-418c-9961-40ca734f0f29`),
  signed in via Atlassian OAuth.
- Target: the paired Bitbucket install (`one-atlas-ogci`), PR #2
  `feat: add calc helpers (demo)`, builder declared via commit trailer
  `Built-by: codestral-latest (Mistral Vibe)`.

## 1. `get-pr-context` — 2026-12-18

Call: `get-pr-context` with the workspace / repo / PR id.

Verbatim response:

```
Called `get-pr-context` successfully.

* PR: `2` — **feat: add calc helpers (demo)**
* Source: `demo/cross-review`
* Destination: `main`
* Builder: `codestral-latest (Mistral Vibe)`
* Builder family: `mistral`
* Suggested reviewer: `meta/muse-ember-1.1:free` (`meta-muse`)
```

What this evidences: the MCP tool reaches the Forge app, reads the real PR
from Bitbucket, parses the `Built-by:` trailer, and derives the builder
family — the same context the in-PR modal shows.

## 2. `request-cross-review` — 2026-12-18

Call: `request-cross-review` for the same PR.

Verbatim response:

```
Cross-review requested successfully.

* PR: `2`
* Verdict: **APPROVE**
* Builder family: `mistral`
* Reviewer: `z-ai/glm-5.3:free`
* Reviewer family: `zhipu-glm`
* Diff: complete and not truncated
* Cached: no
```

What this evidences: the full review pipeline executes from an MCP client —
cross-family reviewer selection (mistral builder → zhipu-glm reviewer),
a live OpenRouter review of the complete diff, and the APPROVE verdict
returned to the external client (the PR comment was posted by the app in
the same run).

## Corroborating runs

- Same flow re-verified on a fresh head: "Verdict: APPROVE … Already
  reviewed at this head — no new comment posted" (dedupe by head SHA works
  over MCP too).
- Earlier verification (2026-12-17, VS Code Copilot): `request-cross-review`
  with verdict APPROVE, reviewer `z-ai/glm-5.3:free` (`zhipu-glm`), PR
  comment posted.
