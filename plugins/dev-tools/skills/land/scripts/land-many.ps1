# land-many.ps1 [--interval <s>] [--timeout <s>] <pr>...   land several approved PRs at once, never one after another
#
# Every round walks all PRs still open, in the repo `gh repo view` names ($env:GH_REPO selects
# another). A PR whose required checks (the base branch's rulesets and classic protection, never a hardcoded name)
# passed on its current head, with no check failing and no GitHub Actions run on that head still running (WAITING
# counts; app check suites without a workflow run do not), is enqueued with the enqueuePullRequest mutation when its
# base has a merge queue, or gets `gh pr merge --auto --squash` once when it has none; where auto-merge is not
# allowed, it is merged directly once every check passed. A repo whose plan has no rulesets or branch protection (HTTP 403
# `Upgrade to GitHub Pro`) has no required checks: the PR then waits on every check passing. A PR that falls out of the queue is enqueued again, up to
# LAND_MANY_REQUEUES (2) times. gh refusing with `Required status check ... is expected` is waited on like a pending
# check, never counted as a gh failure. A PR in a stack, which gh refuses with `part of a stack`, goes through the
# asynchronous merge REST API instead (PUT pulls/<n>/merge-async with the head sha: merge_queue with a queue, else
# default with squash), which lands the stack up to that PR atomically (that request is tried only after auto-merge
# was refused for the stack, see below); the refusal is never a gh failure, and the
# request is polled until merged, enqueued or failed. A merge-async `failed` naming a required check that is `in
# progress` or `expected` is not an end: the request is made again on a later poll. A PR based on another branch
# whose REST object carries a non-null `stack` is a layer of a native stack: one merge-async request goes to the top
# layer (the highest `position` among the open PRs of that stack, sha of its head, merge_queue when the default
# branch has a merge queue rule), which lands every layer; the other layers of that stack in the batch wait for it,
# and the server gates the checks. Nothing is bypassed.
# Before any merge-async request, once per PR, the stack's top layer (or the PR itself, when gh refused it as part of a
# stack) is armed with GraphQL enablePullRequestAutoMerge(includeStack: true, expectedHeadOid: its head, mergeMethod:
# SQUASH). Probed on github.com: on a ready top layer with pending checks it succeeds and only the top layer then reads
# an autoMergeRequest; without includeStack it fails `Auto-merge is not supported for stacked pull requests.`; a draft
# top layer and a stale head are refused too (gh exits 1, the message is in stdout `.errors[0].message`). Armed, no
# merge-async request is made, and every round reads the armed top layer again (the PR's own read, or one more read of the
# top layer) and ends the entry as for a normal PR: MERGED, CLOSED, DIRTY, FAILED on a failing check against the
# default branch's required checks; a top layer still open with no autoMergeRequest (GitHub dropped the arming) goes
# back to the merge-async request on that round. The other batch layers that top covers end when it does. An armed
# stack whose entry ends FAILED, DIRTY, ERROR or TIMEOUT is disarmed first (disablePullRequestAutoMerge on the top layer, once; the
# line says `(auto-merge disarmed)`, or `(auto-merge still armed: <gh error>)`, never fatal), and one still armed when the script exits early (Ctrl+C, a terminating error) is disarmed too. An armed top layer outside the batch that
# was CLOSED ends its layer `FAILED its stack's top layer <n> ended first (CLOSED)`, as in the batch. Any refusal is
# remembered, never retried for that PR, and the merge-async request goes out as above.
# One line per PR, as soon as it ends:
#   PR <n>: MERGED <sha> | CLOSED | DIRTY | BEHIND | STACKED <base> | FAILED <why> | ERROR <gh error> | TIMEOUT <state>
# DIRTY is a conflict; BEHIND (only without a queue) needs the base merged in; STACKED is a PR based on another
# branch than the default one and outside a native stack (retarget it as `land` step 3 says); ERROR is gh
# failing 3 polls in a row; TIMEOUT names what it waited on (pending required checks, running workflows, gh's
# refusal, a merge-async request still pending). A cancelled run superseded by a newer, non-skipped run of the same
# check (name, workflow, event) is ignored, and a cancelled newest run waits while its workflow still runs on the head, then fails. Exits 0 when every PR merged, 1 otherwise, 2 on usage. Needs gh.
# --interval (1-3600) and --timeout (1-86400) default to LAND_MANY_INTERVAL (30) and LAND_MANY_TIMEOUT (7200) seconds.
# A round runs on the first PR event (state, head, merge conflict, a check suite completing) on any PR still open,
# or after the interval, whichever is first; the interval stays the ceiling (a branch falling behind, a commit status,
# the merge queue and merge-async status have no event). Where `gh event listen` is unavailable (preview: github.com
# only, accounts with event subscriptions) it says so once on stderr (quoting gh's last stderr line: the first is its
# status line) and polls each interval. A listener still running 5 s after its --timeout is stopped and counts as
# unavailable. The listen resource is the PR's own `url`.
$ErrorActionPreference = 'Stop'
function Exit-Usage { [Console]::Error.WriteLine('usage: land-many.ps1 [--interval <1-3600 s>] [--timeout <1-86400 s>] <pr>...'); exit 2 }
function Get-Duration([string]$Value, [int]$Max) {
    if ($Value -cnotmatch '^[1-9][0-9]{0,4}\z' -or [int]$Value -gt $Max) { Exit-Usage }
    [int]$Value
}
$interval = if ($env:LAND_MANY_INTERVAL) { $env:LAND_MANY_INTERVAL } else { '30' }
$timeout = if ($env:LAND_MANY_TIMEOUT) { $env:LAND_MANY_TIMEOUT } else { '7200' }
$requeuesText = if ($env:LAND_MANY_REQUEUES) { $env:LAND_MANY_REQUEUES } else { '2' }
$prs = @()
$argv = @($args)
for ($i = 0; $i -lt $argv.Count; $i++) {
    $a = "$($argv[$i])"
    if ($a -eq '--interval' -or $a -eq '--timeout') {
        if ($i + 1 -ge $argv.Count) { Exit-Usage }
        $i++
        if ($a -eq '--interval') { $interval = "$($argv[$i])" } else { $timeout = "$($argv[$i])" }
    } elseif ($a -cmatch '^[1-9][0-9]*\z') { $prs += $a }
    else { Exit-Usage }
}
if ($prs.Count -eq 0) { Exit-Usage }
$interval = Get-Duration $interval 3600
$timeout = Get-Duration $timeout 86400
if ($requeuesText -cnotmatch '^[0-9]\z') { Exit-Usage }
$requeues = [int]$requeuesText

$errFile = [IO.Path]::GetTempFileName()
# Invoke-Gh <args>: gh's stdout as one string, $null when it failed (its stderr in $errFile).
function Invoke-Gh([string[]]$GhArgs) {
    $out = & gh @GhArgs 2>$errFile
    if ($LASTEXITCODE -ne 0) { return $null }
    ($out -join "`n")
}
# Invoke-GhBody <args>: gh's stdout as one string even when it failed (a merge-async 409 carries a pending request).
function Invoke-GhBody([string[]]$GhArgs) {
    $out = & gh @GhArgs 2>$errFile
    ($out -join "`n")
}
$events = $true
$listeners = @{}
# Start-Process needs gh's file: a bare 'gh' finds only gh.exe, never a gh.cmd wrapper.
$ghFile = (Get-Command gh -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source
$eventTypes = 'com.github.pull_request.state.changed.v1,com.github.pull_request.head.changed.v1,com.github.pull_request.merge_conflict.v1,com.github.pull_request.check_suite.status.changed.v1'
# Stop every running `gh event listen` with its children, reap them and remove their temp files.
function Close-Listener {
    foreach ($l in @($script:listeners.Values)) {
        if (-not $l.Proc.HasExited) {
            try { $l.Proc.Kill($true) } catch { try { $l.Proc.Kill() } catch { $null = $_ } }
            try { $null = $l.Proc.WaitForExit(2000) } catch { $null = $_ }
        }
        Remove-Item -Force -ErrorAction SilentlyContinue $l.Err, $l.Out
    }
    $script:listeners = @{}
}
# Wait up to $W seconds for the first event on a PR still open (one `gh event listen` each); the first exit, 0 (an
# event) or 8 (its timeout), ends the wait; a listener still running at $W + 5 s is stopped and counts as unavailable.
# Any other exit turns events off for the run, says so once, and sleeps the rest.
function Wait-Round([int]$W) {
    $t0 = [DateTime]::UtcNow
    # A PR never read yet has no url to listen on; with none to listen on, this round just sleeps.
    $started = $false
    for ($i = 0; $i -lt $n; $i++) { if (-not $done[$i] -and $prUrl[$i] -and $prUrl[$i] -ne '-') { $started = $true } }
    if ($script:events -and $started) {
        $rc = 0; $msg = ''; $hung = $false
        try {
            for ($i = 0; $i -lt $n; $i++) {
                if ($done[$i] -or -not $prUrl[$i] -or $prUrl[$i] -eq '-') { continue }
                $l = @{ Err = [IO.Path]::GetTempFileName(); Out = [IO.Path]::GetTempFileName() }
                $script:listeners[$i] = $l
                $l.Proc = Start-Process -FilePath $ghFile -NoNewWindow -PassThru -RedirectStandardOutput $l.Out -RedirectStandardError $l.Err `
                    -ArgumentList "event listen --resource $($prUrl[$i]) --event $eventTypes --timeout $W"
                $null = $l.Proc.Handle
            }
            $first = $null
            while ($null -eq $first -and -not $hung) {
                foreach ($k in @($script:listeners.Keys)) { if ($script:listeners[$k].Proc.HasExited) { $first = $k; break } }
                if ($null -ne $first) { break }
                # gh ignoring its own --timeout: stop at $W + 5 s, as wait-pr kills a call.
                if ([DateTime]::UtcNow -ge $t0.AddSeconds($W + 5)) { $hung = $true } else { Start-Sleep -Milliseconds 200 }
            }
            if ($hung) { $rc = 124; $msg = 'still running 5s after its timeout' }
            else {
                $rc = $script:listeners[$first].Proc.ExitCode
                $msg = @(Get-Content $script:listeners[$first].Err -ErrorAction SilentlyContinue | Where-Object { $_.Trim() })[-1]
            }
        } catch { $rc = 127; $msg = $_.Exception.Message }
        finally { Close-Listener }
        if ($rc -eq 0 -or $rc -eq 8) { return }
        $script:events = $false
        if (-not $msg) { $msg = "exit $rc" }
        [Console]::Error.WriteLine("land-many: gh event listen unavailable ($msg), polling every ${interval}s")
    }
    $rest = $W - [int][Math]::Floor(([DateTime]::UtcNow - $t0).TotalSeconds)
    if ($rest -gt 0) { Start-Sleep -Seconds $rest }
}
function Get-ErrLast { $e = @(Get-Content $errFile -ErrorAction SilentlyContinue | Where-Object { $_.Trim() }); if ($e.Count) { $e[-1] } else { 'unknown error' } }
function Get-Err { $e = @(Get-Content $errFile -ErrorAction SilentlyContinue); if ($e.Count) { $e[0] } else { 'unknown error' } }
$view = Invoke-Gh @('repo', 'view', '--json', 'nameWithOwner,defaultBranchRef')
if (-not $view) { [Console]::Error.WriteLine('land-many: gh repo view failed'); exit 1 }
$view = ConvertFrom-Json -InputObject $view
$repo = $view.nameWithOwner; $default = $view.defaultBranchRef.name
$owner, $name = $repo -split '/', 2
$query = 'query($owner:String!,$name:String!,$n:Int!){repository(owner:$owner,name:$name){pullRequest(number:$n){' +
    'id url state mergeStateStatus headRefOid baseRefName autoMergeRequest{enabledAt} isInMergeQueue isMergeQueueEnabled mergeCommit{oid} ' +
    'commits(last:1){nodes{commit{checkSuites(first:100){nodes{status workflowRun{event workflow{name}}}}}}} ' +
    'statusCheckRollup{contexts(first:100){nodes{__typename ' +
    '... on CheckRun{databaseId name status conclusion detailsUrl checkSuite{workflowRun{event workflow{name}}}} ... on StatusContext{context state targetUrl}}}}}}}'
$apiVersion = '2026-03-10' # the REST version whose docs define merge-async
$armMutation = 'mutation($id:ID!,$head:GitObjectID!){enablePullRequestAutoMerge(input:{pullRequestId:$id,expectedHeadOid:$head,includeStack:true,mergeMethod:SQUASH}){pullRequest{number autoMergeRequest{enabledAt}}}}'
$disarmMutation = 'mutation($id:ID!){disablePullRequestAutoMerge(input:{pullRequestId:$id}){pullRequest{number}}}'
$mutation = 'mutation($id:ID!,$head:GitObjectID!){enqueuePullRequest(input:{pullRequestId:$id,expectedHeadOid:$head}){mergeQueueEntry{position}}}'
$requiredByBase = @{}
# The required check names on a branch, from its rulesets and classic protection; $null when gh failed. A 403
# "Upgrade to GitHub Pro" (a private repo on a plan without rulesets or branch protection) means none are configured.
function Test-NoProtectionPlan { [bool](Select-String -Quiet -SimpleMatch 'Upgrade to GitHub Pro' -Path $errFile) }
function Get-Required([string]$Base) {
    if (-not $requiredByBase.ContainsKey($Base)) {
        $r = Invoke-Gh @('api', "repos/$repo/rules/branches/$Base")
        if ($null -eq $r -and -not (Test-NoProtectionPlan)) { return $null }
        $b = Invoke-Gh @('api', "repos/$repo/branches/$Base")
        if ($null -eq $b -and -not (Test-NoProtectionPlan)) { return $null }
        $names = @()
        if ($null -ne $r) {
            $names += @(ConvertFrom-Json -InputObject $r | Where-Object { $_.type -eq 'required_status_checks' } |
                ForEach-Object { $_.parameters.required_status_checks } | ForEach-Object { $_.context })
        }
        if ($null -ne $b) {
            $names += @((ConvertFrom-Json -InputObject $b).protection.required_status_checks.contexts | Where-Object { $_ })
        }
        $requiredByBase[$Base] = @($names | Sort-Object -Unique -CaseSensitive)
    }
    , $requiredByBase[$Base]
}
# A check run's key: name, workflow name and event, joined by U+001F so names holding "/" cannot collide.
function Get-RunKey($C) { (@($C.name, $C.checkSuite.workflowRun.workflow.name, $C.checkSuite.workflowRun.event) | ForEach-Object { "$_" }) -join [string][char]0x1f }
# Each rollup entry as name, bucket (pass, pending, fail) and link; a cancelled check run with a newer, non-skipped
# run of the same key is superseded and left out; one left over reads pending, not fail, while a suite of its
# workflow and event is still not completed on the head (its newer run's check run may not exist yet).
function Get-Rollup($Pr) {
    $nodes = @($Pr.statusCheckRollup.contexts.nodes | Where-Object { $_ })
    $running = @(@($Pr.commits.nodes) | Where-Object { $_ } | ForEach-Object { @($_.commit.checkSuites.nodes) } |
        Where-Object { $_ -and $null -ne $_.workflowRun -and $_.status -cne 'COMPLETED' } |
        ForEach-Object { (@($_.workflowRun.workflow.name, $_.workflowRun.event) | ForEach-Object { "$_" }) -join [string][char]0x1f })
    foreach ($c in $nodes) {
        if ($c.__typename -eq 'CheckRun') {
            $key = Get-RunKey $c
            $cancelled = $c.status -eq 'COMPLETED' -and $c.conclusion -eq 'CANCELLED'
            if ($cancelled) {
                $id = [long]$c.databaseId
                if (@($nodes | Where-Object { $_.__typename -eq 'CheckRun' -and (Get-RunKey $_) -ceq $key -and [long]$_.databaseId -gt $id -and ($_.status -ne 'COMPLETED' -or $_.conclusion -ne 'SKIPPED') }).Count -gt 0) { continue }
            }
            $wf = (@($c.checkSuite.workflowRun.workflow.name, $c.checkSuite.workflowRun.event) | ForEach-Object { "$_" }) -join [string][char]0x1f
            $s = if ($c.status -ne 'COMPLETED' -or ($cancelled -and ($running -ccontains $wf))) { 'pending' } elseif ($c.conclusion -in 'SUCCESS', 'NEUTRAL', 'SKIPPED') { 'pass' } else { 'fail' }
            [pscustomobject]@{ name = $c.name; s = $s; link = "$($c.detailsUrl)" }
        } else {
            $s = if ($c.state -eq 'SUCCESS') { 'pass' } elseif ($c.state -in 'PENDING', 'EXPECTED') { 'pending' } else { 'fail' }
            [pscustomobject]@{ name = $c.context; s = $s; link = "$($c.targetUrl)" }
        }
    }
}

$n = $prs.Count
$left = $n; $status = 0
$done = @(0) * $n; $enq = @(0) * $n; $fails = @(0) * $n; $armed = @('0') * $n; $last = @('unknown') * $n
$stacked = @(0) * $n; $uuid = @('') * $n; $tgt = @($prs); $res = @('') * $n; $sarm = @(0) * $n; $tnode = @('-') * $n; $prUrl = @('-') * $n
# Send disablePullRequestAutoMerge for an armed stack's target once; the suffix for the entry's line.
function Invoke-Disarm([int]$I) {
    if ($null -ne (Invoke-Gh @('api', 'graphql', '-f', "query=$disarmMutation", '-f', "id=$($script:tnode[$I])"))) { return ' (auto-merge disarmed)' }
    " (auto-merge still armed: $(Get-ErrLast))"
}
# Print the entry's line, disarming an armed stack when it did not merge or close.
function Complete-Pr([int]$I, [string]$What) {
    $suffix = ''
    if ($script:sarm[$I] -eq 2 -and $What -cmatch '^(FAILED|DIRTY|TIMEOUT|ERROR)') { $suffix = Invoke-Disarm $I }
    "PR $($prs[$I]): $What$suffix"
    $script:res[$I] = $What
    $script:done[$I] = 1; $script:left--
    if (-not $What.StartsWith('MERGED')) { $script:status = 1 }
}
# True when gh refused because a required check is not reported yet; the PR then waits like a pending one.
function Test-Expected([int]$I, $Pr) {
    if (-not (Select-String -Quiet -Pattern 'Required status check .* is expected' -Path $errFile)) { return $false }
    $script:last[$I] = "$($Pr.state) $($Pr.mergeStateStatus), waiting: $(Get-Err)"; $script:fails[$I] = 0
    $true
}
function Add-Strike([int]$I) {
    $script:fails[$I]++
    if ($script:fails[$I] -ge 3) { Complete-Pr $I "ERROR $(Get-Err)" }
}
# True when gh refused because the PR is part of a stack, which only merge-async can land.
function Test-Stacked { Select-String -Quiet -SimpleMatch 'part of a stack' -Path $errFile }
# Act on a merge-async reply (the request or a poll of it): pending keeps its uuid, enqueued counts as one enqueue,
# merged and failed end the PR; a reply without a status is a strike. A 409 (a request already pending) carries that
# request's uuid, so gh failing is read the same way.
function Complete-Async([int]$I, [string]$Body, $Pr) {
    $r = $null
    try { $r = ConvertFrom-Json -InputObject $Body } catch { $r = $null }
    $u = ''; $s = ''; $m = '-'; $c = '-'
    if ($null -ne $r) {
        $u = if ($r.details.uuid) { "$($r.details.uuid)" } elseif ($r.uuid) { "$($r.uuid)" } else { '' }
        $s = if ($r.status) { "$($r.status)" } elseif ($u) { 'pending' } else { '' }
        $m = if ($r.details.message) { "$($r.details.message)" } elseif ($r.message) { "$($r.message)" } else { '-' }
        $c = if ($r.details.sha) { "$($r.details.sha)" } else { '-' }
    }
    $state = "$($Pr.state) $($Pr.mergeStateStatus)"
    if ($s -ceq 'pending') { $script:uuid[$I] = $u; $script:last[$I] = "$state, merge-async pending $u" }
    elseif ($s -ceq 'enqueued') { $script:uuid[$I] = ''; $script:enq[$I]++; $script:last[$I] = "$state, queued through merge-async" }
    elseif ($s -ceq 'merged') { Complete-Pr $I "MERGED $c" }
    elseif ($s -ceq 'failed') {
        # A required check still running or not reported yet is a wait, not an end: request again on a later poll.
        if ($m -cmatch 'Required status check .* is (in progress|expected)') { $script:uuid[$I] = ''; $script:armed[$I] = '0'; $script:last[$I] = "$state, waiting: $m" }
        else { Complete-Pr $I "FAILED merge-async: $m" }
    }
    else {
        if (-not (Get-Content $errFile -ErrorAction SilentlyContinue)) {
            $b = if ($Body.Length -gt 200) { $Body.Substring(0, 200) } else { $Body }
            Set-Content -Path $errFile -Value "merge-async: unexpected reply $b"
        }
        Add-Strike $I; return
    }
    $script:fails[$I] = 0
}
# Land that PR's stack (the PR itself by default). First, once per PR, arm auto-merge on it with includeStack ($sarm: 0
# untried, 1 refused, 2 armed); armed, later rounds only wait on the PR states. Refused: request the asynchronous merge
# of its head (enqueue with a queue, else the default action). A stack layer passes its top layer's number, head, the
# default branch's queue flag and node id instead.
function Request-MergeAsync([int]$I, $Pr, [string]$Target = $prs[$I], [string]$Sha = $Pr.headRefOid, $Queue = $Pr.isMergeQueueEnabled, [string]$Node = $Pr.id) {
    $script:stacked[$I] = 1; $script:armed[$I] = 'async'; $script:tgt[$I] = $Target; $script:tnode[$I] = $Node
    if ($script:sarm[$I] -eq 0) {
        $script:sarm[$I] = 1
        if ($null -ne (Invoke-Gh @('api', 'graphql', '-f', "query=$armMutation", '-f', "id=$Node", '-f', "head=$Sha"))) { $script:sarm[$I] = 2 }
    }
    if ($script:sarm[$I] -eq 2) { $script:last[$I] = "$($Pr.state) $($Pr.mergeStateStatus), auto-merge armed on stack top $Target"; $script:fails[$I] = 0; return }
    $action = if ($Queue) { @('-f', 'merge_action=merge_queue') } else { @('-f', 'merge_action=default', '-f', 'merge_method=squash') }
    $body = Invoke-GhBody (@('api', '-X', 'PUT', "repos/$repo/pulls/$Target/merge-async", '-H', "X-GitHub-Api-Version: $apiVersion") + $action + @('-f', "sha=$Sha"))
    Complete-Async -I $I -Body $body -Pr $Pr
}
# For a PR whose REST object has a non-null `stack`: its top layer (the highest position among the open PRs of that
# stack) as number, head sha and node id; 'none' when the PR is in no stack, $null when gh failed.
function Get-StackTop([string]$Pr) {
    $r = Invoke-Gh @('api', "repos/$repo/pulls/$Pr")
    if ($null -eq $r) { return $null }
    $s = (ConvertFrom-Json -InputObject $r).stack
    if ($null -eq $s) { return 'none' }
    $l = Invoke-Gh @('api', "repos/$repo/pulls?per_page=100", '--paginate')
    if ($null -eq $l) { return $null }
    $top = @((ConvertFrom-Json -InputObject $l) | Where-Object { $_.stack -and $_.stack.number -eq $s.number } | Sort-Object { [int]$_.stack.position } -Descending | Select-Object -First 1)
    if ($top.Count -eq 0) { Set-Content -Path $errFile -Value "stack $($s.number) lists no open layer"; return $null }
    [pscustomobject]@{ number = "$($top[0].number)"; sha = "$($top[0].head.sha)"; node = "$($top[0].node_id)" }
}
# True when the default branch has a merge queue rule (a layer's own base is a branch without one); $null when gh failed.
function Get-DefaultQueue {
    $r = Invoke-Gh @('api', "repos/$repo/rules/branches/$default")
    if ($null -eq $r) { return $null }
    @(ConvertFrom-Json -InputObject $r | Where-Object { $_.type -eq 'merge_queue' }).Count -gt 0
}
$deadline = [DateTime]::UtcNow.AddSeconds($timeout)
try {
    while ($true) {
        for ($i = 0; $i -lt $n; $i++) {
            if ($done[$i]) { continue }
            $pr = $prs[$i]
            $raw = Invoke-Gh @('api', 'graphql', '-f', "query=$query", '-f', "owner=$owner", '-f', "name=$name", '-F', "n=$pr")
            $p = $null
            if ($null -ne $raw) { try { $p = (ConvertFrom-Json -InputObject $raw).data.repository.pullRequest } catch { $p = $null } }
            if (-not $p) { Add-Strike $i; continue }
            $last[$i] = "$($p.state) $($p.mergeStateStatus)"
            $prUrl[$i] = "$($p.url)"
            if ($p.state -ceq 'MERGED') { $sha = if ($p.mergeCommit.oid) { $p.mergeCommit.oid } else { '-' }; Complete-Pr $i "MERGED $sha"; continue }
            if ($p.state -ceq 'CLOSED') { Complete-Pr $i 'CLOSED'; continue }
            # An armed stack: read its target (the top layer) again and end as for a normal PR; the arming dropped goes back to merge-async.
            if ($sarm[$i] -eq 2) {
                if ($tgt[$i] -ceq $pr) { $t = $p }
                else {
                    $traw = Invoke-Gh @('api', 'graphql', '-f', "query=$query", '-f', "owner=$owner", '-f', "name=$name", '-F', "n=$($tgt[$i])")
                    $t = $null
                    if ($null -ne $traw) { try { $t = (ConvertFrom-Json -InputObject $traw).data.repository.pullRequest } catch { $t = $null } }
                    if (-not $t) { Add-Strike $i; continue }
                }
                if ($null -eq (Get-Required $default)) { Add-Strike $i; continue }
                if ($t.state -ceq 'CLOSED') {
                    if ($tgt[$i] -ceq $pr) { Complete-Pr $i 'CLOSED' }
                    else { $sarm[$i] = 1; Complete-Pr $i "FAILED its stack's top layer $($tgt[$i]) ended first (CLOSED)" }
                    continue
                }
                if ($t.state -ceq 'OPEN') {
                    if ($t.mergeStateStatus -ceq 'DIRTY') { Complete-Pr $i 'DIRTY'; continue }
                    $tf = @(Get-Rollup $t | Where-Object { $_.s -ceq 'fail' } | ForEach-Object { "$($_.name) $($_.link)" })
                    if ($tf.Count) { Complete-Pr $i "FAILED check $($tf -join ', ')"; continue }
                    if (-not $t.autoMergeRequest -and -not $t.isInMergeQueue) { $sarm[$i] = 1 }
                }
                if ($sarm[$i] -eq 2) { $last[$i] = "$($p.state) $($p.mergeStateStatus), auto-merge armed on stack top $($tgt[$i])"; $fails[$i] = 0; continue }
            }
            # A merge-async request still pending: poll it until it ends.
            if ($uuid[$i]) {
                $body = Invoke-GhBody @('api', "repos/$repo/pulls/$($tgt[$i])/merge-async/$($uuid[$i])", '-H', "X-GitHub-Api-Version: $apiVersion")
                Complete-Async -I $i -Body $body -Pr $p
                continue
            }
            if ($p.baseRefName -cne $default) {
                # A layer of a native stack: one merge-async request on the top layer lands the whole stack.
                $top = Get-StackTop $pr
                if ($null -eq $top) { Add-Strike $i; continue }
                if ($top -is [string]) { Complete-Pr $i "STACKED on $($p.baseRefName): retarget it (land step 3)"; continue }
                if ($top.number -cne $pr) {
                    $j = [array]::IndexOf($prs, $top.number)
                    if ($j -ge 0) {
                        # The top layer's own request covers this one.
                        if ($res[$j] -and -not $res[$j].StartsWith('MERGED')) { Complete-Pr $i "FAILED its stack's top layer $($top.number) ended first ($($res[$j]))"; continue }
                        $last[$i] = "$($p.state) $($p.mergeStateStatus), covered by the merge of stack layer $($top.number)"; $fails[$i] = 0; continue
                    }
                }
                if ($p.isInMergeQueue) { $fails[$i] = 0; continue }
                if ($enq[$i] -gt $requeues) { Complete-Pr $i "FAILED left the merge queue $($enq[$i]) times (read its merge_group run)"; continue }
                $sq = Get-DefaultQueue
                if ($null -eq $sq) { Add-Strike $i; continue }
                Request-MergeAsync -I $i -Pr $p -Target $top.number -Sha $top.sha -Queue $sq -Node $top.node
                continue
            }
            if ($p.mergeStateStatus -ceq 'DIRTY') { Complete-Pr $i 'DIRTY'; continue }
            if ($p.mergeStateStatus -ceq 'BEHIND' -and -not $p.isMergeQueueEnabled) { Complete-Pr $i 'BEHIND'; continue }
            $req = Get-Required $p.baseRefName
            if ($null -eq $req) { Add-Strike $i; continue }
            $rollup = @(Get-Rollup $p)
            # Any failing check on the head ends the PR; a required one pending or missing keeps it waiting.
            $failed = @($rollup | Where-Object { $_.s -ceq 'fail' } | ForEach-Object { "$($_.name) $($_.link)" })
            if ($failed.Count) { Complete-Pr $i "FAILED check $($failed -join ', ')"; continue }
            $pending = @($req | Where-Object {
                    $r = $_
                    $c = @($rollup | Where-Object { $_.name -ceq $r })
                    @($c | Where-Object { $_.s -ceq 'pass' }).Count -eq 0 -or @($c | Where-Object { $_.s -ceq 'pending' }).Count })
            if ($pending.Count) { $last[$i] = "$($p.state) $($p.mergeStateStatus), pending: $($pending -join ',')"; $fails[$i] = 0; continue }
            # Any workflow run on the head still running holds the PR, even with every required check green.
            $running = @(@($p.commits.nodes) | Where-Object { $_ } | ForEach-Object { @($_.commit.checkSuites.nodes) } |
                Where-Object { $_ -and $null -ne $_.workflowRun -and $_.status -cne 'COMPLETED' } |
                ForEach-Object { $_.workflowRun.workflow.name } | Sort-Object -Unique -CaseSensitive)
            if ($running.Count) { $last[$i] = "$($p.state) $($p.mergeStateStatus), running: $($running -join ',')"; $fails[$i] = 0; continue }
            $allPassed = @($rollup | Where-Object { $_.s -ceq 'pending' }).Count -eq 0
            if ($p.isMergeQueueEnabled) {
                if ($p.isInMergeQueue) { $fails[$i] = 0; continue }
                if ($enq[$i] -gt $requeues) { Complete-Pr $i "FAILED left the merge queue $($enq[$i]) times (read its merge_group run)"; continue }
                if ($stacked[$i]) { Request-MergeAsync $i $p; continue }
                if ($null -eq (Invoke-Gh @('api', 'graphql', '-f', "query=$mutation", '-f', "id=$($p.id)", '-f', "head=$($p.headRefOid)"))) {
                    if (Test-Stacked) { Request-MergeAsync $i $p } elseif (-not (Test-Expected $i $p)) { Add-Strike $i }
                    continue
                }
                $enq[$i]++; $last[$i] = "$($p.state) $($p.mergeStateStatus), queued"
            } elseif ($stacked[$i]) { Request-MergeAsync $i $p; continue
            } elseif ($armed[$i] -ceq '0') {
                if ($null -eq (Invoke-Gh @('pr', 'merge', $pr, '--auto', '--squash', '--match-head-commit', $p.headRefOid))) {
                    if (Test-Stacked) { Request-MergeAsync $i $p; continue }
                    if (-not (Select-String -Quiet -SimpleMatch 'Auto merge is not allowed' -Path $errFile)) { if (-not (Test-Expected $i $p)) { Add-Strike $i }; continue }
                    $armed[$i] = 'direct'
                } else { $armed[$i] = '1'; $last[$i] = "$($p.state) $($p.mergeStateStatus), auto-merge armed" }
            }
            # Auto-merge unavailable: merge directly once every check on the head passed, as `land` step 4 does.
            if ($armed[$i] -ceq 'direct') {
                if (-not $allPassed) { $last[$i] = "$($p.state) $($p.mergeStateStatus), waiting for every check before a direct merge"; $fails[$i] = 0; continue }
                if ($null -eq (Invoke-Gh @('pr', 'merge', $pr, '--squash', '--match-head-commit', $p.headRefOid))) {
                    if (Test-Stacked) { Request-MergeAsync $i $p } elseif (-not (Test-Expected $i $p)) { Add-Strike $i }
                    continue
                }
            }
            $fails[$i] = 0
        }
        if ($left -le 0) { exit $status }
        $waitLeft = [int][Math]::Ceiling(($deadline - [DateTime]::UtcNow).TotalSeconds)
        if ($waitLeft -le 0) {
            for ($i = 0; $i -lt $n; $i++) { if (-not $done[$i]) { Complete-Pr $i "TIMEOUT after ${timeout}s, $($last[$i])" } }
            exit $status
        }
        Wait-Round ([Math]::Min($interval, $waitLeft))
    }
} finally {
    # An exit on Ctrl+C leaves entries not done: disarm every stack still armed for them, so it cannot land after the script ended.
    for ($i = 0; $i -lt $n; $i++) {
        if (-not $done[$i] -and $sarm[$i] -eq 2) { [Console]::Error.WriteLine("land-many: stack top $($tgt[$i]) on exit$(Invoke-Disarm $i)") }
    }
    Close-Listener
    Remove-Item -Force -ErrorAction SilentlyContinue $errFile
}
