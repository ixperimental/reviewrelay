---
name: reviewrelay-cross-review
description: Stamp AI-built commits with a Built-by trailer and get the PR reviewed by a different model family via ReviewRelay (Forge MCP tools / Rovo agent). Use after an agent finishes a change destined for a Bitbucket PR in a ReviewRelay-enabled repo.
---

# ReviewRelay cross-family review

ReviewRelay enforces independent review for declared AI-built PRs: **the
reviewing model family must differ from the builder's.** The builder's model family is declared in commit
trailers; ReviewRelay refuses any same-family review in code, posts the
findings, and (in `block` policy repos) blocks merge until a fresh,
head-SHA-matching, different-family APPROVE exists.

## 1. Stamp every AI-authored commit

Append a trailer to each commit message the agent authors:

```text
Built-by: <actual model id or name> (<harness>)
```

Examples:

```text
Built-by: codestral-latest (Mistral Vibe)
Built-by: meta/muse-ember-1.1:free (OpenCode)
Built-by: claude-opus-4-8 (Claude Code)
```

Rules:

- Declare the model that **actually wrote the code**. Never invent a trailer.
- If your model is not a well-known family (GPT/Claude/Gemma/Llama/Qwen/
  Mistral/Nemotron/DeepSeek/GLM/Kimi/Grok/Phi/...), declare the family
  explicitly — unknown families fail closed:

  ```text
  Built-by: acme-coder-2 (family: acme-coder)
  ```

- One trailer per commit; a PR may contain several builders — the reviewer
  must differ from **every** family present in the PR.

## 2. Request the cross-family review

Prefer the ReviewRelay surfaces, in this order:

1. Bitbucket PR page: `...` menu -> **Request cross-family review**, or
2. Rovo chat with the **ReviewRelay Reviewer** agent: "Review this pull
   request" (it calls `get-pr-context` then `request-cross-review`), or
3. MCP client: `get-pr-context` -> `request-cross-review` ->
   `get-review-verdict` against
   `https://mcp.atlassian.com/forge/5d0df47a-c58f-418c-9961-40ca734f0f29`
   (the Jira companion endpoint; verified live 2026-12-17).

Never ask the *same* model family that built the PR to review it, and never
retry-loop `force=true` to shop for an APPROVE: attempts per head SHA are
capped (3), successful runs record the attempt count in the PR audit
comment, and failed/timed-out runs consume attempts too. The invoking user
needs repo write/admin permission to run a review (modal and direct MCP);
a read-only contributor should ask a maintainer to run it.

## 3. Act on the verdict

- `REQUEST_CHANGES`: fix the findings, push (new head SHA resets the
  attempt budget), re-request the review.
- `APPROVE` at the current head: the merge gate passes (block mode).
  Any new push makes the old verdict stale by SHA binding — re-review.
- Unknown-family / missing-trailer refusal: fix the trailer (step 1), do
  not work around the gate by omitting the declaration on AI-built PRs.
  Human PRs without a trailer are exempt by explicit policy.
