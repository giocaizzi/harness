# wait-pr.ps1 <pr> [--interval <s>] [--timeout <s>]   wait on a PR until it ends, whichever way it ends
#
# Reads `gh pr view` and `gh pr checks --required` ($env:GH_REPO selects another repo), then waits for the next PR event
# (state change, new head, merge conflict, a check suite completing) or the interval, whichever comes first, and
# reads again. The interval is the ceiling: a branch falling behind or a commit status has no event. Where
# `gh event listen` is unavailable (a preview: github.com only, accounts with event subscriptions) it says so once
# on stderr (quoting gh's last stderr line: the first is its status line) and polls each interval. It exits on the first terminal outcome, printing one line on what happened:
#   0    merged
#   1    closed without merging
#   3    a required check failed or was cancelled (each one's name and link follow)
#   4    mergeStateStatus BEHIND (update the branch) or DIRTY (resolve the conflict)
#   5    `gh pr view` failed 3 polls in a row (bad PR, auth, network; its error follows)
#   124  timeout, with the last state and the required checks still pending
#   2    usage
# --interval (1-3600) and --timeout (1-86400) default to WAIT_PR_INTERVAL (45) and WAIT_PR_TIMEOUT (5400) seconds.
# The deadline is the script's own: exiting is what wakes a session that started it in the background.
# The poll that falls on the deadline still runs. A gh call still running 5 s after the deadline, or after its
# own start when that is later, is killed with its children, and the timeout line names it.
$ErrorActionPreference = 'Stop'
function Exit-Usage { [Console]::Error.WriteLine('usage: wait-pr.ps1 <pr> [--interval <1-3600 s>] [--timeout <1-86400 s>]'); exit 2 }
# A plain decimal integer from 1 to $Max: no sign, no leading zero, no trailing newline, nothing too large for [int].
function Get-Duration([string]$Value, [int]$Max) {
    if ($Value -cnotmatch '^[1-9][0-9]{0,4}\z' -or [int]$Value -gt $Max) { Exit-Usage }
    [int]$Value
}
$pr = ''
$interval = if ($null -ne $env:WAIT_PR_INTERVAL -and $env:WAIT_PR_INTERVAL -ne '') { $env:WAIT_PR_INTERVAL } else { '45' }
$timeout = if ($null -ne $env:WAIT_PR_TIMEOUT -and $env:WAIT_PR_TIMEOUT -ne '') { $env:WAIT_PR_TIMEOUT } else { '5400' }
$argv = @($args)
for ($i = 0; $i -lt $argv.Count; $i++) {
    $a = "$($argv[$i])"
    if ($a -eq '--interval' -or $a -eq '--timeout') {
        if ($i + 1 -ge $argv.Count) { Exit-Usage }
        $i++
        if ($a -eq '--interval') { $interval = "$($argv[$i])" } else { $timeout = "$($argv[$i])" }
    } elseif ($a.StartsWith('-') -or $pr) { Exit-Usage }
    else { $pr = $a }
}
if (-not $pr) { Exit-Usage }
$interval = Get-Duration $interval 3600
$timeout = Get-Duration $timeout 86400
$gh = (Get-Command gh -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source
if (-not $gh) { [Console]::Error.WriteLine('wait-pr: gh not found on PATH'); exit 5 }

$deadline = [DateTime]::UtcNow.AddSeconds($timeout)
$fails = 0; $state = ''; $merge = ''; $pending = ''; $url = ''; $events = $true
$tmp = Join-Path ([IO.Path]::GetTempPath()) ([Guid]::NewGuid())
New-Item -ItemType Directory -Path $tmp | Out-Null
$outFile = Join-Path $tmp 'out'; $errFile = Join-Path $tmp 'err'
function Exit-Timeout([string]$Hung) {
    $s = if ($state) { $state } else { 'unknown' }
    $m = if ($merge) { $merge } else { 'unknown' }
    $p = if ($pending) { $pending } else { 'none' }
    $h = if ($Hung) { " ($Hung did not return)" } else { '' }
    "PR ${pr}: timed out after ${timeout}s, state $s, mergeStateStatus $m, pending required checks: $p$h"
    exit 124
}
# gh's stdout in $outFile, stderr in $errFile, its exit code returned.
$script:proc = $null
function Close-Call {
    if ($script:proc -and -not $script:proc.HasExited) { try { $script:proc.Kill($true) } catch { try { $script:proc.Kill() } catch { $null = $_ } } }
}
function Invoke-Gh([string]$Label, [string[]]$GhArgs) {
    $now = [DateTime]::UtcNow
    $limit = $(if ($now -gt $deadline) { $now } else { $deadline }).AddSeconds(5)
    $ms = [int][Math]::Ceiling(($limit - $now).TotalMilliseconds)
    $script:proc = $proc = Start-Process -FilePath $gh -ArgumentList $GhArgs -NoNewWindow -PassThru -RedirectStandardOutput $outFile -RedirectStandardError $errFile
    $null = $proc.Handle
    if (-not $proc.WaitForExit($ms)) {
        Close-Call
        Exit-Timeout $Label
    }
    $proc.WaitForExit()
    $proc.ExitCode
}
try {
    while ($true) {
        $viewExit = Invoke-Gh 'gh pr view' @('pr', 'view', $pr, '--json', 'state,mergeStateStatus,url')
        if ($viewExit -eq 0) {
            $fails = 0
            $v = ConvertFrom-Json -InputObject (Get-Content -Raw $outFile)
            $state = $v.state; $merge = $v.mergeStateStatus; $url = $v.url
            if ($state -eq 'MERGED') { "PR $pr merged"; exit 0 }
            if ($state -eq 'CLOSED') { "PR $pr closed without merging"; exit 1 }
            # Exits non-zero while checks are pending or failed, and prints nothing when the PR has none: read the output only.
            $null = Invoke-Gh 'gh pr checks' @('pr', 'checks', $pr, '--required', '--json', 'name,bucket,link')
            $checks = @()
            try { $checks = @(ConvertFrom-Json -InputObject (Get-Content -Raw $outFile)) | Where-Object { $_ } } catch { $checks = @() }
            $failed = @($checks | Where-Object { $_.bucket -in 'fail', 'cancel' })
            if ($failed.Count -gt 0) {
                "PR ${pr}: required check failed"
                foreach ($c in $failed) { "  $($c.name) $($c.link)" }
                exit 3
            }
            $pending = (@($checks | Where-Object { $_.bucket -eq 'pending' }) | ForEach-Object { $_.name }) -join ','
            if ($merge -eq 'BEHIND') { "PR $pr is behind its base: update the branch"; exit 4 }
            if ($merge -eq 'DIRTY') { "PR $pr has a merge conflict: resolve it"; exit 4 }
        } else {
            $fails++
            if ($fails -ge 3) {
                [Console]::Error.WriteLine("wait-pr: gh pr view $pr failed $fails times in a row:")
                [Console]::Error.WriteLine((Get-Content -Raw $errFile))
                exit 5
            }
        }
        $left = [int][Math]::Ceiling(($deadline - [DateTime]::UtcNow).TotalSeconds)
        if ($left -le 0) { Exit-Timeout '' }
        $wait = [Math]::Min($interval, $left)
        if ($events -and $url) {
            # An event (0) or its timeout (8) just means: read again. Its stdout is not needed.
            $rc = Invoke-Gh 'gh event listen' @('event', 'listen', '--resource', $url, '--timeout', "$wait",
                '--event', 'com.github.pull_request.state.changed.v1,com.github.pull_request.head.changed.v1,com.github.pull_request.merge_conflict.v1,com.github.pull_request.check_suite.status.changed.v1')
            if ($rc -eq 0 -or $rc -eq 8) { continue }
            $events = $false
            $why = @(Get-Content -Path $errFile | Where-Object { $_.Trim() })[-1]
            if (-not $why) { $why = "exit $rc" }
            [Console]::Error.WriteLine("wait-pr: gh event listen unavailable ($why), polling every ${interval}s")
            $left = [int][Math]::Ceiling(($deadline - [DateTime]::UtcNow).TotalSeconds)
            if ($left -le 0) { Exit-Timeout '' }
            $wait = [Math]::Min($interval, $left)
        }
        Start-Sleep -Seconds $wait
    }
} finally {
    Close-Call
    Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $tmp
}
