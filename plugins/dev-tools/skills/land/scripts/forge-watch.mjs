// forge-watch.mjs [--pr <pr> | --run <id|url> | --commit [<sha|ref>]] [--interval <s>] [--timeout <s>] [--tail <n>]
//
// Watches CI until it ends, whichever way it ends, and exits with what happened. Run it in the background where the
// harness has one: the deadline is its own, and exiting is what wakes a session that started it. stdout is the live
// view: one line per job transition (queued, a new step, done), never one per poll. Needs `gh` on PATH.
//
//   --pr <pr>       a PR (a number, URL or branch, as gh pr view takes it): wait for its state, merge state and required checks (what wait-pr.sh/.ps1 do, as a shim over this)
//   --run <id|url>  one Actions run (a URL containing /actions/runs/<id> also picks the repo)
//   --commit [<x>]  every Actions run of a commit: <x> is a sha, branch or tag; none means local HEAD
// A mode flag is a boolean and its target the one positional argument, anywhere in argv; no mode and no target mean
// `--commit HEAD`. --interval (1-3600 s) is the poll gap after the first minute (3 s before), --timeout (1-86400 s) the
// deadline, --tail (1-200) the log lines printed per failed job: plain decimal integers, no sign or leading zero.
// --pr defaults to WAIT_PR_INTERVAL (45) and WAIT_PR_TIMEOUT (5400); --run and --commit to 15 and 5400. GH_REPO picks
// another repo. HARNESS_FORGE_WATCH_DIR is where failed jobs' full logs are saved (default
// ${XDG_STATE_HOME:-~/.local/state}/harness/forge-watch, Windows %LOCALAPPDATA%\harness\forge-watch), under logs/. The
// wait-pr shims set FORGE_WATCH_LABEL=wait-pr, the prefix of stderr messages and the name in the usage line (default forge-watch).
//
// Exit codes:
//   0    --pr: merged. --run/--commit: every run succeeded (commit mode: confirmed by one more poll)
//   1    --pr: closed without merging. --commit: no workflow run for the commit 90 s after the start
//   3    --pr: a required check failed or was cancelled. --run/--commit: a run or job failed (fail-fast, with the log tail)
//   4    --pr: the branch is BEHIND its base or DIRTY (merge conflict)
//   5    gh missing, or a gh call failed 3 times in a row (rate-limit errors back off and never count)
//   124  the deadline passed; the line names the call that was killed when one did not return
//   2    usage
// The poll that falls on the deadline still runs. A gh call still running 5 s after the deadline, or after its own
// start when that is later, is killed with its process tree.
import { createGh } from "./forge-watch/adapters/gh.mjs";
import { localGit } from "./forge-watch/adapters/git.mjs";
import { systemClock } from "./forge-watch/adapters/clock.mjs";
import { flushOutput } from "./forge-watch/adapters/flush.mjs";
import { createLogs } from "./forge-watch/adapters/logs.mjs";
import { nonEmpty, parseArgs, usageLine } from "./forge-watch/core/args.mjs";
import { watch } from "./forge-watch/runtime/watch.mjs";
const label = nonEmpty(process.env.FORGE_WATCH_LABEL) ?? "forge-watch";
const config = parseArgs(process.argv.slice(2), process.env);
const gh = config && createGh(process.env, process.platform);
if (!config) {
    process.stderr.write(`${usageLine(label, process.platform)}\n`);
    process.exitCode = 2;
}
else if (!gh) {
    process.stderr.write(`${label}: gh not found on PATH\n`);
    process.exitCode = 5;
}
else {
    // A signal stops every running gh tree and flushes the output before the watch ends.
    for (const [signal, code] of [
        ["SIGTERM", 143],
        ["SIGINT", 130],
        ["SIGHUP", 129],
    ]) {
        process.on(signal, () => {
            void gh
                .stopAll()
                .then(flushOutput)
                .then(() => process.exit(code));
        });
    }
    process.exitCode = await watch({
        gh,
        clock: systemClock,
        logs: createLogs(process.env, process.platform),
        git: localGit,
        out: (line) => process.stdout.write(`${line}\n`),
        err: (line) => process.stderr.write(`${line}\n`),
        label,
    }, config).catch((e) => {
        process.stderr.write(`${label}: ${e instanceof Error ? e.message : "unexpected error"}\n`);
        return 5;
    });
}
