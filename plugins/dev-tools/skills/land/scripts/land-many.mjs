// land-many.mjs [--interval <s>] [--timeout <s>] <pr>...   land several approved PRs at once, never one after another
//
// Every round walks all PRs still open, in the repo `gh repo view` names (GH_REPO selects
// another). A PR whose required checks (the base branch's rulesets and classic protection, never a hardcoded name)
// passed on its current head, with no check failing and no GitHub Actions run on that head still running (WAITING
// counts; app check suites without a workflow run do not), is enqueued with the enqueuePullRequest mutation when its
// base has a merge queue, or gets `gh pr merge --auto --squash` once when it has none; where auto-merge is not
// allowed, it is merged directly once every check passed. A repo whose plan has no rulesets or branch protection (HTTP 403
// `Upgrade to GitHub Pro`) has no required checks: the PR then waits on every check passing. A PR that falls out of the queue is enqueued again, up to
// LAND_MANY_REQUEUES (2) times. gh refusing with `Required status check ... is expected` is waited on like a pending
// check, never counted as a gh failure. A PR in a stack, which gh refuses with `part of a stack`, goes through the
// asynchronous merge REST API instead (PUT pulls/<n>/merge-async with the head sha: merge_queue with a queue, else
// default with squash), which lands the stack up to that PR atomically (that request is tried only after auto-merge
// was refused for the stack, see below); the refusal is never a gh failure, and the
// request is polled until merged, enqueued or failed. A merge-async `failed` naming a required check that is `in
// progress` or `expected` is not an end: the request is made again on a later poll. A PR based on another branch
// whose REST object carries a non-null `stack` is a layer of a native stack: one merge-async request goes to the top
// layer (the highest `position` among the open PRs of that stack, sha of its head, merge_queue when the default
// branch has a merge queue rule), which lands every layer; the other layers of that stack in the batch wait for it,
// and the server gates the checks. Nothing is bypassed.
// Before any merge-async request, once per PR, the stack's top layer (or the PR itself, when gh refused it as part of a
// stack) is armed with GraphQL enablePullRequestAutoMerge(includeStack: true, expectedHeadOid: its head, mergeMethod:
// SQUASH). Probed on github.com: on a ready top layer with pending checks it succeeds and only the top layer then reads
// an autoMergeRequest; without includeStack it fails `Auto-merge is not supported for stacked pull requests.`; a draft
// top layer and a stale head are refused too (gh exits 1, the message is in stdout `.errors[0].message`). Armed, no
// merge-async request is made, and every round reads the armed top layer again (the PR's own read, or one more read of the
// top layer) and ends the entry as for a normal PR: MERGED, CLOSED, DIRTY, FAILED on a failing check against the
// default branch's required checks; a top layer still open with no autoMergeRequest (GitHub dropped the arming) goes
// back to the merge-async request on that round. The other batch layers that top covers end when it does. An armed
// stack whose entry ends FAILED, DIRTY, ERROR or TIMEOUT is disarmed first (disablePullRequestAutoMerge on the top layer, once; the
// line says `(auto-merge disarmed)`, or `(auto-merge still armed: <gh error>)`, never fatal), and one still armed when the script exits on HUP, INT or TERM is disarmed too (stderr: `land-many: stack top <n> on exit` and that suffix). So is one still armed when
// an uncaught error ends the run (the error goes to stderr after that, exit 1, nothing more on stdout). An armed top layer outside the batch that
// was CLOSED ends its layer `FAILED its stack's top layer <n> ended first (CLOSED)`, as in the batch. Any refusal is
// remembered, never retried for that PR, and the merge-async request goes out as above.
// One line per PR, as soon as it ends:
//   PR <n>: MERGED <sha> | CLOSED | DIRTY | BEHIND | STACKED <base> | FAILED <why> | ERROR <gh error> | TIMEOUT <state>
// DIRTY is a conflict; BEHIND (only without a queue) needs the base merged in; STACKED is a PR based on another
// branch than the default one and outside a native stack (retarget it as `land` step 3 says); ERROR is gh
// failing 3 polls in a row; TIMEOUT names what it waited on (pending required checks, running workflows, gh's
// refusal, a merge-async request still pending). A cancelled run superseded by a newer, non-skipped run of the same
// check (name, workflow, event) is ignored, and a cancelled newest run waits while its workflow still runs on the head, then fails. Exits 0 when every PR merged, 1 otherwise, 2 on usage. Needs gh (no jq).
// While a PR's required checks are pending, the runs of its head are polled meanwhile (forge-watch's step view: every 3 s for
// the first minute, then every 30 s here, where forge-watch --pr keeps 15 s, to bound the cost of many PRs; each step-view call has its own
// 15 s limit, and a hung one skips that poll, holding a round at most 15 s) and each job transition goes to stdout as `  PR <n> · <job line>` (two leading
// spaces, so it never reads as a result line); those polls' gh errors are silent and never count against the PR.
// --interval (1-3600) and --timeout (1-86400) default to LAND_MANY_INTERVAL (30) and LAND_MANY_TIMEOUT (7200) seconds.
// A round runs on the first PR event (state, head, merge conflict, a check suite completing) on any PR still open,
// or after the interval, whichever is first; the interval stays the ceiling (a branch falling behind, a commit status,
// the merge queue and merge-async status have no event). Where `gh event listen` is unavailable (preview: github.com
// only, accounts with event subscriptions) it says so once on stderr (quoting gh's last stderr line: the first is its
// status line) and polls each interval. A listener still running 5 s after its --timeout is stopped and counts as
// unavailable. The listen resource is the PR's own `url`.
import { systemClock } from "./forge-watch/adapters/clock.mjs";
import { localGit } from "./forge-watch/adapters/git.mjs";
import { createGh } from "./forge-watch/adapters/gh.mjs";
import { flushOutput } from "./forge-watch/adapters/flush.mjs";
import { createLogs } from "./forge-watch/adapters/logs.mjs";
import { parseArgs, USAGE } from "./land-many/core/args.mjs";
import { LandMany } from "./land-many/runtime/run.mjs";
const label = "land-many";
const config = parseArgs(process.argv.slice(2), process.env);
const gh = config && createGh(process.env, process.platform);
if (!config) {
    process.stderr.write(`${USAGE}\n`);
    process.exitCode = 2;
}
else if (!gh) {
    process.stderr.write(`${label}: gh not found on PATH\n`);
    process.exitCode = 1;
}
else {
    const err = (line) => {
        process.stderr.write(`${line}\n`);
    };
    const land = new LandMany({
        gh,
        clock: systemClock,
        logs: createLogs(process.env, process.platform),
        git: localGit,
        out: (line) => process.stdout.write(`${line}\n`),
        err,
        label,
    }, config);
    // A signal disarms every stack still armed and stops every running gh tree before the run ends.
    for (const [signal, code] of [
        ["SIGTERM", 143],
        ["SIGINT", 130],
        ["SIGHUP", 129],
    ]) {
        process.on(signal, () => {
            void land
                .abort()
                .then(() => gh.stopAll())
                .then(flushOutput)
                .then(() => process.exit(code));
        });
    }
    process.exitCode = await land.run().catch(async (e) => {
        await land.abort();
        err(`${label}: ${e instanceof Error ? e.message : "unexpected error"}`);
        return 1;
    });
    await gh.stopAll();
}
