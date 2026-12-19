<#
.SYNOPSIS
  Push the Mistral-built FIX on top of the Mistral-built demo commit, so the
  re-review must come from a different family than Mistral (Muse Ember).
  Run AFTER the first verdict (REQUEST_CHANGES) is posted on the PR.

.NOTES
  Prereqs: demo-pr.ps1 has run; the demo PR (e.g. PR #2 on reviewrelay-test) exists on demo/cross-review with a REQUEST_CHANGES verdict.
  Usage:
    .\examples\demo-fix.ps1 -RepoUrl https://bitbucket.org/<workspace>/<repo>.git
  The fix removes the deliberate off-by-one. Trailer declares the real builder
  for honesty: Built-by: codestral-latest (Mistral Vibe).
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$RepoUrl,
  [string]$WorkDir = (Join-Path $env:TEMP 'reviewrelay-demo-pr')
)
$ErrorActionPreference = 'Stop'
# PS 5.1 + $ErrorActionPreference='Stop' turns native stderr text into errors.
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
Invoke-Git fetch origin
Invoke-Git switch demo/cross-review
Invoke-Git merge --ff-only origin/demo/cross-review

$content = @'
export function add(a, b) {
  return a + b;
}

export function greet(name) {
  return `Hello, ${name}`;
}
'@
[System.IO.File]::WriteAllText((Join-Path $WorkDir 'calc.js'), $content, [System.Text.UTF8Encoding]::new($false))

Invoke-Git add calc.js
Invoke-Git -c user.name=reviewrelay-demo -c user.email=owner@example.invalid commit -m @'
fix: correct add() off-by-one (Cycle 2)

Built-by: codestral-latest (Mistral Vibe)
'@

Invoke-Git push origin demo/cross-review

Write-Host ''
Write-Host 'Cycle 2 fix pushed: demo/cross-review'
Write-Host 'Next (browser): PR page -> ... menu -> "Request cross-family review"'
Write-Host 'Expected reviewer: Muse Ember 1.1 if available (chain falls through to other families, never Mistral)'
