# wait-pr.ps1 <pr> [--interval <s>] [--timeout <s>]   wait on a PR until it ends, whichever way it ends
#
# A shim over forge-watch.mjs --pr: the contract, the exit codes and the environment (WAIT_PR_INTERVAL 45,
# WAIT_PR_TIMEOUT 5400, GH_REPO) are documented in that file's header.
$interval = if ($null -ne $env:WAIT_PR_INTERVAL -and $env:WAIT_PR_INTERVAL -ne '') { $env:WAIT_PR_INTERVAL } else { '45' }
$timeout = if ($null -ne $env:WAIT_PR_TIMEOUT -and $env:WAIT_PR_TIMEOUT -ne '') { $env:WAIT_PR_TIMEOUT } else { '5400' }
if (-not (Get-Command node -CommandType Application -ErrorAction SilentlyContinue)) { [Console]::Error.WriteLine('wait-pr: node not found on PATH'); exit 5 }
$env:WAIT_PR_INTERVAL = $interval
$env:WAIT_PR_TIMEOUT = $timeout
$env:FORGE_WATCH_LABEL = 'wait-pr'
& node (Join-Path $PSScriptRoot 'forge-watch.mjs') --pr @args
exit $LASTEXITCODE
