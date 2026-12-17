# Agent trailer snippet — copy into your repo's AGENTS.md

Adoption is one line: agents that author commits declare who built them, and
ReviewRelay routes the review to a different model family.

```markdown
## Commit trailers (ReviewRelay)

Every commit you author MUST end with a trailer declaring the model that
wrote the code:

    Built-by: <actual model id or name> (<your harness>)

Examples: `Built-by: codestral-latest (Mistral Vibe)`,
`Built-by: meta/muse-ember-1.1:free (OpenCode)`.

If your model family is not a well-known one (GPT, Claude, Gemma, Llama,
Qwen, Mistral, Nemotron, DeepSeek, GLM, Kimi, Grok, Phi), declare it
explicitly: `Built-by: acme-coder-2 (family: acme-coder)`. Unknown families
fail closed. Never omit the trailer on AI-authored commits and never claim
a different model built your code.
```

Optional enforcement hook (`scripts/commit-msg` in the target repo, wire with
`git config core.hooksPath scripts`):

```sh
#!/bin/sh
# Warn (never block) when a commit has neither a Built-by trailer nor a
# human sign-off — ReviewRelay treats no-trailer PRs as human-authored.
grep -qiE '^Built-by:' "$1" || grep -qiE '^Signed-off-by:' "$1" || \
  echo "warning: no Built-by trailer (ReviewRelay will treat this PR as human-authored)" >&2
exit 0
```
