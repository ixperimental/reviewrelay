<#
.SYNOPSIS
  One-shot demo PR generator for the Bitbucket test repo (Day-1 gate / Day-8 video).
  Creates a branch with a trailer-stamped commit, pushes it, and prints the
  exact `bitbucket` CLI / web instructions to open the PR. Idempotent-ish:
  if the branch exists locally it is reused.

.NOTES
  Prereqs (owner, browser): Bitbucket workspace + test repo exist,
  and `forge install` has completed against that workspace.
  Usage:
    .\examples\demo-pr.ps1 -RepoUrl https://bitbucket.org/<workspace>/<repo>.git
  Demo pairing:
    Built-by: codestral-latest (Mistral Vibe)
    Reviewed-by: Muse Ember 1.1 (different family; chain tries Muse
             first, then other OpenRouter :free families, then Mistral
             direct, then Forge Claude — same-family is always filtered)
  The fix commit (demo-fix.ps1) keeps the same Mistral builder trailer so the
  re-review after the fix is also Muse-reviewed.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$RepoUrl,
  [string]$WorkDir = (Join-Path $env:TEMP 'reviewrelay-demo-pr')
)
$ErrorActionPreference = 'Stop'
# PS 5.1 + $ErrorActionPreference='Stop' turns native stderr text into errors.
# Use this wrapper for git calls instead of raw redirection.
function Invoke-Git {
  param([Parameter(ValueFromRemainingArguments = $true)][string[]]$GitArgs)
  $prev = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  & git @GitArgs
  $code = $LASTEXITCODE
  $ErrorActionPreference = $prev
  if ($code -ne 0) { throw "git $($GitArgs -join ' ') failed with exit code $code" }
}

if (-not (Test-Path (Join-Path $WorkDir '.git'))) {
  Invoke-Git clone $RepoUrl $WorkDir
}
Set-Location $WorkDir
$defaultBranchRef = Invoke-Git symbolic-ref --quiet --short refs/remotes/origin/HEAD
if (-not $defaultBranchRef -or $defaultBranchRef -notmatch '^origin/(.+)$') {
  throw 'Could not detect the demo repository default branch. Run: git remote set-head origin --auto'
}
$defaultBranch = $Matches[1]
Invoke-Git switch $defaultBranch
Invoke-Git switch -C demo/cross-review

$content = @'
export function add(a, b) {
  // Demo bug injected for ReviewRelay video: off-by-one (should be a + b).
  return a + b + 1;
}

export function greet(name) {
  return `Hello, ${name}`;
}
'@
[System.IO.File]::WriteAllText((Join-Path $WorkDir 'calc.js'), $content, [System.Text.UTF8Encoding]::new($false))

Invoke-Git add calc.js
Invoke-Git -c user.name=reviewrelay-demo -c user.email=owner@example.invalid commit -m @'
feat: add calc helpers (demo)

Built-by: codestral-latest (Mistral Vibe)
'@

Invoke-Git push -u origin demo/cross-review

Write-Host ''
Write-Host 'Branch pushed: demo/cross-review'
Write-Host 'Next (browser): open the repo -> Pull requests -> Create pull request'
Write-Host "  source: demo/cross-review  target: $defaultBranch"
Write-Host 'Your repo URL:'; Write-Host $RepoUrl
Write-Host 'Then on the PR page: ... menu -> "Request cross-family review"'
