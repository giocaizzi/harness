#!/usr/bin/env bash
# land-many.sh [--interval <s>] [--timeout <s>] <pr>...   land several approved PRs at once, never one after another
#
# Every round walks all PRs still open, in the repo `gh repo view` names (GH_REPO selects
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
# line says `(auto-merge disarmed)`, or `(auto-merge still armed: <gh error>)`, never fatal), and one still armed when the script exits on HUP, INT or TERM is disarmed too (stderr: `land-many: stack top <n> on exit` and that suffix). An armed top layer outside the batch that
# was CLOSED ends its layer `FAILED its stack's top layer <n> ended first (CLOSED)`, as in the batch. Any refusal is
# remembered, never retried for that PR, and the merge-async request goes out as above.
# One line per PR, as soon as it ends:
#   PR <n>: MERGED <sha> | CLOSED | DIRTY | BEHIND | STACKED <base> | FAILED <why> | ERROR <gh error> | TIMEOUT <state>
# DIRTY is a conflict; BEHIND (only without a queue) needs the base merged in; STACKED is a PR based on another
# branch than the default one and outside a native stack (retarget it as `land` step 3 says); ERROR is gh
# failing 3 polls in a row; TIMEOUT names what it waited on (pending required checks, running workflows, gh's
# refusal, a merge-async request still pending). A cancelled run superseded by a newer, non-skipped run of the same
# check (name, workflow, event) is ignored, and a cancelled newest run waits while its workflow still runs on the head, then fails. Exits 0 when every PR merged, 1 otherwise, 2 on usage. Needs gh and jq.
# --interval (1-3600) and --timeout (1-86400) default to LAND_MANY_INTERVAL (30) and LAND_MANY_TIMEOUT (7200) seconds.
# A round runs on the first PR event (state, head, merge conflict, a check suite completing) on any PR still open,
# or after the interval, whichever is first; the interval stays the ceiling (a branch falling behind, a commit status,
# the merge queue and merge-async status have no event). Where `gh event listen` is unavailable (preview: github.com
# only, accounts with event subscriptions) it says so once on stderr (quoting gh's last stderr line: the first is its
# status line) and polls each interval. A listener still running 5 s after its --timeout is stopped and counts as
# unavailable. The listen resource is the PR's own `url`.
set -u
usage() { echo "usage: land-many.sh [--interval <1-3600 s>] [--timeout <1-86400 s>] <pr>..." >&2; exit 2; }
seconds() { case $1 in [1-9]|[1-9][0-9]|[1-9][0-9][0-9]|[1-9][0-9][0-9][0-9]|[1-9][0-9][0-9][0-9][0-9]) [ "$1" -le "$2" ] || usage ;; *) usage ;; esac; }
interval=${LAND_MANY_INTERVAL:-30} timeout=${LAND_MANY_TIMEOUT:-7200} requeues=${LAND_MANY_REQUEUES:-2}
prs=()
while [ $# -gt 0 ]; do
  case $1 in
    --interval) [ $# -ge 2 ] || usage; interval=$2; shift ;;
    --timeout) [ $# -ge 2 ] || usage; timeout=$2; shift ;;
    [1-9]|[1-9][0-9]*) case $1 in *[!0-9]*) usage ;; esac; prs+=("$1") ;;
    *) usage ;;
  esac
  shift
done
[ ${#prs[@]} -gt 0 ] || usage
seconds "$interval" 3600
seconds "$timeout" 86400
case $requeues in [0-9]) ;; *) usage ;; esac

view=$(gh repo view --json nameWithOwner,defaultBranchRef --jq '.nameWithOwner + " " + .defaultBranchRef.name') \
  || { echo "land-many: gh repo view failed" >&2; exit 1; }
repo=${view% *} default=${view#* }
owner=${repo%/*} name=${repo#*/}
tmp=$(mktemp -d) lp=()
# stop_listeners: stop every running `gh event listen` and its children, and reap them.
stop_listeners() {
  local i
  for ((i = 0; i < n; i++)); do
    [ -n "${lp[i]:-}" ] || continue
    pkill -P "${lp[i]}" 2>/dev/null; kill "${lp[i]}" 2>/dev/null; wait "${lp[i]}" 2>/dev/null
    lp[i]=
  done
}
cleanup() { stop_listeners; rm -rf "$tmp"; }
# on_signal <code>: disarm every stack still armed for an entry not done, so it cannot land after the script ended.
on_signal() {
  local i
  for ((i = 0; i < n; i++)); do
    [ "${done_[i]:-1}" = 0 ] && [ "${sarm[i]:-0}" = 2 ] || continue
    echo "land-many: stack top ${tgt[i]} on exit$(disarm "$i")" >&2
  done
  exit "$1"
}
trap cleanup EXIT; trap 'on_signal 129' HUP; trap 'on_signal 130' INT; trap 'on_signal 143' TERM
api_version=2026-03-10 # the REST version whose docs define merge-async

# shellcheck disable=SC2016 # GraphQL variables, not shell ones
query='query($owner:String!,$name:String!,$n:Int!){repository(owner:$owner,name:$name){pullRequest(number:$n){
id url state mergeStateStatus headRefOid baseRefName autoMergeRequest{enabledAt} isInMergeQueue isMergeQueueEnabled mergeCommit{oid}
commits(last:1){nodes{commit{checkSuites(first:100){nodes{status workflowRun{event workflow{name}}}}}}}
statusCheckRollup{contexts(first:100){nodes{__typename
... on CheckRun{databaseId name status conclusion detailsUrl checkSuite{workflowRun{event workflow{name}}}} ... on StatusContext{context state targetUrl}}}}}}}'
# One tab-separated line: state merge head id base queued queue sha amr url, the workflows still running on the head
# (comma-separated, "-" for none: an empty field would collapse), then the rollup as name<US>bucket<US>link<RS>...
# A cancelled check run with a newer, non-skipped run of the same check (name, workflow and event, joined by U+001F so
# names holding "/" cannot collide) is superseded: left out. A cancelled run left over reads pending, not fail, while a
# suite of its workflow and event is still not completed on the head (its newer run's check run may not exist yet).
# shellcheck disable=SC2016 # jq variables, not shell ones
flat='def w: [(.checkSuite.workflowRun.workflow.name // ""), (.checkSuite.workflowRun.event // "")] | join("\u001f");
  def k: [.name, (.checkSuite.workflowRun.workflow.name // ""), (.checkSuite.workflowRun.event // "")] | join("\u001f");
  .data.repository.pullRequest | ([(.commits.nodes[0].commit.checkSuites.nodes // [])[]
    | select(.workflowRun != null and .status != "COMPLETED")
    | [.workflowRun.workflow.name, (.workflowRun.event // "")] | join("\u001f")]) as $R
  | [.state, .mergeStateStatus, .headRefOid, .id, .baseRefName,
  (.isInMergeQueue | tostring), (.isMergeQueueEnabled | tostring), (.mergeCommit.oid // "-"),
  (.autoMergeRequest.enabledAt // "-"), .url,
  ([(.commits.nodes[0].commit.checkSuites.nodes // [])[] | select(.workflowRun != null and .status != "COMPLETED")
    | .workflowRun.workflow.name] | unique | if length == 0 then "-" else join(",") end),
  ((.statusCheckRollup.contexts.nodes // []) as $n | [$n[]
    | select((.__typename == "CheckRun" and .status == "COMPLETED" and .conclusion == "CANCELLED" and (. as $c
      | any($n[]; .__typename == "CheckRun" and k == ($c | k) and .databaseId > $c.databaseId
        and (.status != "COMPLETED" or .conclusion != "SKIPPED")))) | not)
    | if .__typename == "CheckRun"
    then [.name, (if .status != "COMPLETED" or (.conclusion == "CANCELLED" and (w | IN($R[]))) then "pending" elif (.conclusion | IN("SUCCESS", "NEUTRAL", "SKIPPED")) then "pass" else "fail" end), (.detailsUrl // "")]
    else [.context, (if .state == "SUCCESS" then "pass" elif (.state | IN("PENDING", "EXPECTED")) then "pending" else "fail" end), (.targetUrl // "")] end
    | join("\u001f")] | join("\u001e"))] | @tsv'
# fetch_pr <n>: the PR's line (see above); gh or jq failing leaves its error in $tmp/err.
fetch_pr() {
  gh api graphql -f query="$query" -f owner="$owner" -f name="$name" -F n="$1" >"$tmp/out" 2>"$tmp/err" \
    && jq -er "$flat" <"$tmp/out" 2>>"$tmp/err"
}
# required <base>: the required check names on that branch (rulesets and classic protection), one per line, cached.
# A 403 "Upgrade to GitHub Pro" (a private repo on a plan without rulesets or branch protection) means none are
# configured: an empty list. Any other gh error fails.
required() {
  local f; f="$tmp/req-$(printf '%s' "$1" | tr -c 'A-Za-z0-9._-' _)"
  if [ ! -f "$f" ]; then
    : >"$f.new"
    gh api "repos/$repo/rules/branches/$1" \
      --jq '.[] | select(.type == "required_status_checks") | .parameters.required_status_checks[].context' >>"$f.new" 2>"$tmp/err" \
      || grep -q 'Upgrade to GitHub Pro' "$tmp/err" || return 1
    gh api "repos/$repo/branches/$1" --jq '.protection.required_status_checks.contexts // [] | .[]' >>"$f.new" 2>"$tmp/err" \
      || grep -q 'Upgrade to GitHub Pro' "$tmp/err" || return 1
    sort -u "$f.new" >"$f"
  fi
  cat "$f"
}
# verdict <rollup> <required names>: "fail <name link, ...>" when any check on the head failed, else
# "pending <names>" while a required one is pending or missing, else "pass" (every check passed) or "pass-required".
verdict() {
  printf '%s' "$1" | jq -Rr --arg req "$2" '
    [split("\u001e")[] | select(. != "") | split("\u001f") | {name: .[0], s: .[1], link: .[2]}] as $c
    | [$req | split("\n")[] | select(. != "")] as $r
    | if any($c[]; .s == "fail") then "fail " + ([$c[] | select(.s == "fail") | (.name + " " + .link)] | join(", "))
      else [$r[] as $n | select(([$c[] | select(.name == $n and .s == "pass")] | length) == 0 or any($c[]; .name == $n and .s == "pending")) | $n] as $p
      | if ($p | length) > 0 then "pending " + ($p | join(","))
        elif any($c[]; .s == "pending") then "pass-required" else "pass" end end'
}

n=${#prs[@]} left=$n status=0
done_=() enq=() fails=() armed=() last=() stacked=() uuid=() tgt=() res=() sarm=() tnode=() url=()
for ((i = 0; i < n; i++)); do done_[i]=0 enq[i]=0 fails[i]=0 armed[i]=0 last[i]='unknown' stacked[i]=0 uuid[i]=- tgt[i]=${prs[i]} sarm[i]=0 tnode[i]=- url[i]=- res[i]=; done
# disarm <i>: send disablePullRequestAutoMerge for the armed stack's target once; prints the line's suffix.
disarm() {
  # shellcheck disable=SC2016
  if gh api graphql -f query='mutation($id:ID!){disablePullRequestAutoMerge(input:{pullRequestId:$id}){pullRequest{number}}}' \
    -f id="${tnode[$1]}" >/dev/null 2>"$tmp/disarm-err"; then echo " (auto-merge disarmed)"
  else echo " (auto-merge still armed: $(grep . "$tmp/disarm-err" | tail -n 1))"; fi
}
# finish <i> <what>: print the entry's line, disarming an armed stack when it did not merge or close.
finish() {
  local suffix=
  if [ "${sarm[$1]}" = 2 ]; then case $2 in FAILED* | DIRTY* | TIMEOUT* | ERROR*) suffix=$(disarm "$1") ;; esac; fi
  echo "PR ${prs[$1]}: $2$suffix"; res[$1]=$2 done_[$1]=1 left=$((left - 1)); case $2 in MERGED*) ;; *) status=1 ;; esac
}
# expected <i>: true when gh refused because a required check is not reported yet; the PR then waits like a pending one.
expected() {
  grep -q 'Required status check .* is expected' "$tmp/err" || return 1
  last[$1]="$state $merge, waiting: $(head -n 1 "$tmp/err")" fails[$1]=0
}
# strike <i>: one more gh failure in a row for that PR; the third ends it with the error.
strike() { fails[$1]=$((fails[$1] + 1)); [ "${fails[$1]}" -lt 3 ] || finish "$1" "ERROR $(head -n 1 "$tmp/err")"; }
# stack_refused: true when gh refused because the PR is part of a stack, which only merge-async can land.
stack_refused() { grep -q 'part of a stack' "$tmp/err"; }
# async_result <i>: act on the merge-async reply in $tmp/async (the request or a poll of it): pending keeps its uuid,
# enqueued counts as one enqueue, merged and failed end the PR; a reply without a status is a strike. A 409 (a request
# already pending) carries that request's uuid, so gh failing is read the same way.
async_result() {
  local r s u m c
  r=$(jq -r '(.details.uuid // .uuid // "-") as $u | [(.status // (if $u != "-" then "pending" else "-" end)), $u,
    (.details.message // .message // "-"), (.details.sha // "-")] | @tsv' "$tmp/async" 2>/dev/null) || r=-
  IFS=$'\t' read -r s u m c <<<"$r"
  case $s in
    pending) uuid[$1]=$u last[$1]="$state $merge, merge-async pending $u" ;;
    enqueued) uuid[$1]=- enq[$1]=$((enq[$1] + 1)) last[$1]="$state $merge, queued through merge-async" ;;
    merged) finish "$1" "MERGED $c" ;;
    failed)
      # A required check still running or not reported yet is a wait, not an end: request again on a later poll.
      if printf '%s' "$m" | grep -Eq 'Required status check .* is (in progress|expected)'; then
        uuid[$1]=- armed[$1]=0 last[$1]="$state $merge, waiting: $m"
      else finish "$1" "FAILED merge-async: $m"; fi ;;
    *) [ -s "$tmp/err" ] || echo "merge-async: unexpected reply $(head -c 200 "$tmp/async")" >"$tmp/err"; strike "$1"; return ;;
  esac
  fails[$1]=0
}
# merge_async <i> [<pr> <sha> <queue> <node id>]: land that PR's stack (the PR itself by default). First, once per PR,
# arm auto-merge on it with includeStack (sarm: 0 untried, 1 refused, 2 armed); armed, later rounds only wait on the PR
# states. Refused: request the asynchronous merge of its head (enqueue with a queue, else the default action). A stack
# layer passes its top layer's number, head, the default branch's queue flag and node id instead.
merge_async() {
  local pr=${2:-${prs[$1]}} sha=${3:-$head} q=${4:-$queue} node=${5:-$id}
  local action=(-f merge_action=merge_queue)
  [ "$q" = true ] || action=(-f merge_action=default -f merge_method=squash)
  stacked[$1]=1 armed[$1]=async tgt[$1]=$pr tnode[$1]=$node
  if [ "${sarm[$1]}" = 0 ]; then
    sarm[$1]=1
    # shellcheck disable=SC2016
    if gh api graphql -f query='mutation($id:ID!,$head:GitObjectID!){enablePullRequestAutoMerge(input:{pullRequestId:$id,expectedHeadOid:$head,includeStack:true,mergeMethod:SQUASH}){pullRequest{number autoMergeRequest{enabledAt}}}}' \
      -f id="$node" -f head="$sha" >/dev/null 2>"$tmp/err"; then sarm[$1]=2; fi
  fi
  if [ "${sarm[$1]}" = 2 ]; then last[$1]="$state $merge, auto-merge armed on stack top $pr" fails[$1]=0; return; fi
  gh api -X PUT "repos/$repo/pulls/$pr/merge-async" -H "X-GitHub-Api-Version: $api_version" \
    "${action[@]}" -f sha="$sha" >"$tmp/async" 2>"$tmp/err"
  async_result "$1"
}
# stack_top <pr>: for a PR whose REST object has a non-null `stack`, prints "<top number> <top head sha> <top node id>" (the highest
# position among the open PRs of that stack); returns 1 when the PR is in no stack, 2 when gh failed.
stack_top() {
  local s
  s=$(gh api "repos/$repo/pulls/$1" --jq '.stack | if . == null then "-" else .number end' 2>"$tmp/err") || return 2
  [ "$s" != - ] || return 1
  gh api "repos/$repo/pulls?per_page=100" --paginate \
    --jq ".[] | select(.stack.number == $s) | [.stack.position, .number, .head.sha, .node_id] | @tsv" >"$tmp/layers" 2>"$tmp/err" || return 2
  sort -k1,1nr "$tmp/layers" | head -n 1 | cut -f2,3,4 | grep . || { echo "stack $s lists no open layer" >"$tmp/err"; return 2; }
}
# default_queue: true when the default branch has a merge queue rule (a layer's own base is a branch without one).
default_queue() {
  gh api "repos/$repo/rules/branches/$default" --jq 'any(.[]; .type == "merge_queue")' 2>"$tmp/err"
}
events=on
event_types=com.github.pull_request.state.changed.v1,com.github.pull_request.head.changed.v1,com.github.pull_request.merge_conflict.v1,com.github.pull_request.check_suite.status.changed.v1
# wait_round <s>: wait up to that many seconds for the first event on a PR still open (one `gh event listen` each); the
# first exit, 0 (an event) or 8 (its timeout), ends the wait; a listener still running at w + 5 s is stopped and counts
# as unavailable. Any other exit turns events off for the run, says so once,
# and sleeps the rest.
wait_round() {
  local w=$1 t0 i first=-1 rc msg rest
  t0=$(date +%s)
  local started=0
  # A PR never read yet has no url to listen on; with none to listen on, this round just sleeps.
  for ((i = 0; i < n; i++)); do [ "${done_[i]}" != 0 ] || [ "${url[i]}" = - ] || started=1; done
  if [ "$events" = on ] && [ "$started" = 1 ]; then
    for ((i = 0; i < n; i++)); do
      [ "${done_[i]}" = 0 ] && [ "${url[i]}" != - ] || continue
      gh event listen --resource "${url[i]}" --event "$event_types" --timeout "$w" \
        >/dev/null 2>"$tmp/listen-$i" &
      lp[i]=$!
    done
    while [ "$first" -lt 0 ]; do
      for ((i = 0; i < n; i++)); do
        [ -n "${lp[i]:-}" ] || continue
        kill -0 "${lp[i]}" 2>/dev/null || { first=$i; break; }
      done
      [ "$first" -lt 0 ] || break
      # gh ignoring its own --timeout: stop at w + 5 s, as wait-pr kills a call.
      [ $(($(date +%s) - t0)) -lt $((w + 5)) ] || break
      sleep 0.2
    done
    if [ "$first" -ge 0 ]; then
      wait "${lp[first]}"; rc=$?; lp[first]=
      stop_listeners
      case $rc in 0 | 8) return ;; esac
      msg=$(grep . "$tmp/listen-$first" 2>/dev/null | tail -n 1)
    else
      stop_listeners
      rc=124 msg="still running 5s after its timeout"
    fi
    events=off
    echo "land-many: gh event listen unavailable (${msg:-exit $rc}), polling every ${interval}s" >&2
  fi
  rest=$((w - ($(date +%s) - t0)))
  [ "$rest" -le 0 ] || sleep "$rest"
}
deadline=$(($(date +%s) + timeout))
while :; do
  for ((i = 0; i < n; i++)); do
    [ "${done_[i]}" = 0 ] || continue
    pr=${prs[i]}
    line=$(fetch_pr "$pr") || { strike "$i"; continue; }
    IFS=$'\t' read -r state merge head id base queued queue sha amr purl runs rollup <<<"$line"
    url[i]=$purl
    last[i]="$state $merge"
    case $state in
      MERGED) finish "$i" "MERGED $sha"; continue ;;
      CLOSED) finish "$i" "CLOSED"; continue ;;
    esac
    # An armed stack: read its target (the top layer) again and end as for a normal PR; the arming dropped goes back to merge-async.
    if [ "${sarm[i]}" = 2 ]; then
      if [ "${tgt[i]}" = "$pr" ]; then t_state=$state t_merge=$merge t_queued=$queued t_amr=$amr t_rollup=$rollup
      else
        tl=$(fetch_pr "${tgt[i]}") || { strike "$i"; continue; }
        IFS=$'\t' read -r t_state t_merge _ _ _ t_queued _ _ t_amr _ _ t_rollup <<<"$tl"
      fi
      req=$(required "$default") || { strike "$i"; continue; }
      v=$(verdict "$t_rollup" "$req")
      if [ "$t_state" = CLOSED ]; then
        if [ "${tgt[i]}" = "$pr" ]; then finish "$i" "CLOSED"
        else sarm[i]=1; finish "$i" "FAILED its stack's top layer ${tgt[i]} ended first (CLOSED)"; fi
        continue
      fi
      if [ "$t_state" = OPEN ]; then
        [ "$t_merge" != DIRTY ] || { finish "$i" "DIRTY"; continue; }
        case $v in fail*) finish "$i" "FAILED check ${v#fail }"; continue ;; esac
        if [ "$t_amr" = - ] && [ "$t_queued" = false ]; then sarm[i]=1; fi
      fi
      if [ "${sarm[i]}" = 2 ]; then fails[i]=0; last[i]="$state $merge, auto-merge armed on stack top ${tgt[i]}"; continue; fi
    fi
    # A merge-async request still pending: poll it until it ends.
    if [ "${uuid[i]}" != - ]; then
      gh api "repos/$repo/pulls/${tgt[i]}/merge-async/${uuid[i]}" -H "X-GitHub-Api-Version: $api_version" >"$tmp/async" 2>"$tmp/err"
      async_result "$i"; continue
    fi
    if [ "$base" != "$default" ]; then
      # A layer of a native stack: one merge-async request on the top layer lands the whole stack.
      top=$(stack_top "$pr"); rc=$?
      [ "$rc" != 1 ] || { finish "$i" "STACKED on $base: retarget it (land step 3)"; continue; }
      [ "$rc" = 0 ] || { strike "$i"; continue; }
      IFS=$'\t' read -r top_pr top_head top_node <<<"$top"
      if [ "$top_pr" != "$pr" ]; then
        j=-; for ((k = 0; k < n; k++)); do [ "${prs[k]}" != "$top_pr" ] || j=$k; done
        if [ "$j" != - ]; then
          # The top layer's own request covers this one.
          case ${res[j]} in
            '') ;;
            MERGED*) ;;
            *) finish "$i" "FAILED its stack's top layer $top_pr ended first (${res[j]})"; continue ;;
          esac
          last[i]="$state $merge, covered by the merge of stack layer $top_pr"; fails[i]=0; continue
        fi
      fi
      [ "$queued" = false ] || { fails[i]=0; continue; }
      if [ "${enq[i]}" -gt "$requeues" ]; then finish "$i" "FAILED left the merge queue ${enq[i]} times (read its merge_group run)"; continue; fi
      sq=$(default_queue) || { strike "$i"; continue; }
      merge_async "$i" "$top_pr" "$top_head" "$sq" "$top_node"; continue
    fi
    [ "$merge" != DIRTY ] || { finish "$i" "DIRTY"; continue; }
    [ "$merge" != BEHIND ] || [ "$queue" = true ] || { finish "$i" "BEHIND"; continue; }
    req=$(required "$base") || { strike "$i"; continue; }
    v=$(verdict "$rollup" "$req")
    case $v in
      fail*) finish "$i" "FAILED check ${v#fail }"; continue ;;
      pending*) last[i]="$state $merge, pending: ${v#pending }"; fails[i]=0; continue ;;
    esac
    # Any workflow run on the head still running holds the PR, even with every required check green.
    [ "$runs" = - ] || { last[i]="$state $merge, running: $runs"; fails[i]=0; continue; }
    if [ "$queue" = true ]; then
      [ "$queued" = false ] || { fails[i]=0; continue; }
      if [ "${enq[i]}" -gt "$requeues" ]; then finish "$i" "FAILED left the merge queue ${enq[i]} times (read its merge_group run)"; continue; fi
      [ "${stacked[i]}" = 0 ] || { merge_async "$i"; continue; }
      # shellcheck disable=SC2016
      gh api graphql -f query='mutation($id:ID!,$head:GitObjectID!){enqueuePullRequest(input:{pullRequestId:$id,expectedHeadOid:$head}){mergeQueueEntry{position}}}' \
        -f id="$id" -f head="$head" >/dev/null 2>"$tmp/err" || { if stack_refused; then merge_async "$i"; else expected "$i" || strike "$i"; fi; continue; }
      enq[i]=$((enq[i] + 1)) last[i]="$state $merge, queued"
    elif [ "${stacked[i]}" = 1 ]; then merge_async "$i"; continue
    elif [ "${armed[i]}" = 0 ]; then
      if ! gh pr merge "$pr" --auto --squash --match-head-commit "$head" >/dev/null 2>"$tmp/err"; then
        if stack_refused; then merge_async "$i"; continue; fi
        grep -q 'Auto merge is not allowed' "$tmp/err" || { expected "$i" || strike "$i"; continue; }
        armed[i]=direct
      else
        armed[i]=1 last[i]="$state $merge, auto-merge armed"
      fi
    fi
    # Auto-merge unavailable: merge directly once every check on the head passed, as `land` step 4 does.
    if [ "${armed[i]}" = direct ]; then
      [ "$v" = pass ] || { last[i]="$state $merge, waiting for every check before a direct merge"; fails[i]=0; continue; }
      gh pr merge "$pr" --squash --match-head-commit "$head" >/dev/null 2>"$tmp/err" || { if stack_refused; then merge_async "$i"; else expected "$i" || strike "$i"; fi; continue; }
    fi
    fails[i]=0
  done
  [ "$left" -gt 0 ] || exit "$status"
  wait_left=$((deadline - $(date +%s)))
  if [ "$wait_left" -le 0 ]; then
    for ((i = 0; i < n; i++)); do [ "${done_[i]}" = 1 ] || finish "$i" "TIMEOUT after ${timeout}s, ${last[i]}"; done
    exit "$status"
  fi
  wait_round $((interval < wait_left ? interval : wait_left))
done
