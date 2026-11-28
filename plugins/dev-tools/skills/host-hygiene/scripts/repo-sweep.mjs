#!/usr/bin/env node
// repo-sweep.mjs [--apply] [--auto] [--json] [--repo <dir>] [--remote-scope mine|all]
// repo-sweep.mjs --stores [--json]
//
// Applies the branch lifecycle (github-pull-requests skill) to one repo's worktrees, local and remote
// branches and stashes. Origin holds the work; a local copy goes once origin has it. Dry run by
// default: it prints what each item becomes; --apply does it; --auto is --apply for the session-start
// hook (no-op unless 24 h passed since the last run, one summary line, exits 0 on every failure).
// Usage errors exit 2. Needs node 22+ and git; gh (GitHub) and gitleaks are optional.
//
// --stores is the low-disk report: free space against HOST_DISK_FLOOR_GB (20), then each per-user shared
// store (Go, npm, pnpm, uv, Cargo, Playwright, ... caches) with its path, size and the command that trims
// it, largest first. It needs no git repo and never deletes anything; with --apply, --auto or
// --remote-scope it is a usage error.
//
// "On origin" means the tip is reachable from a remote-tracking ref (after `git fetch --prune`), from
// the head of a merged PR (refs/pull/<n>/head), or from a refs/archive/* ref on origin.
//
// What an item becomes (first match wins):
//   keep     the default branch, a branch checked out in the main or the current worktree, bot branches
//            (dependabot/*, renovate/*, release-please--*, SWEEP_KEEP globs), anything whose tip is
//            younger than 24 h, the head or base of an open PR.
//   delete   local branch on origin (its worktree, if any, is clean, not in use and idle 24 h: the
//            worktree is removed first, an open draft PR's included, unless it holds ignored secrets: .env*,
//            *secret*, *.key; other ignored files, build output, do not block); remote branch whose PR
//            merged, whose PR closed unmerged 7 idle days ago with the remote tip still the PR's head (a
//            reused name is listed), or, with --remote-scope all only, that has no PR and landed by content;
//            a local copy never counts a remote branch deleted in the same run as "on origin"; archive refs
//            older than SWEEP_ARCHIVE_DAYS; stashes after archiving. Every delete is compare-and-delete:
//            a tip that moved since classification is kept and logged as `moved`.
//   archive  local branch not on origin, no open PR, idle 7 days, clean worktree; stash 7 days old.
//            Pushed to refs/archive/<branch>/<yyyymmdd>-<sha12> (stash: refs/archive/stash/...; date =
//            archive day, UTC), verified with ls-remote, then removed locally. First, gitleaks scans the
//            commits origin lacks (plus a second pass with GITLEAKS_PRIVATE_CONFIG on a public repo, and
//            when the visibility is unknown); a finding, a failed scan or a missing gitleaks keeps the
//            item local and lists it.
//   list     what needs a person: dirty or in-use worktrees, unpushed work, remote branches pushed
//            without a PR (that nothing proves landed, or any on the default scope), unregistered dirs under the worktree roots (with
//            size and the commands that reclaim them; never removed by the sweep).
//
// Remote branches are touched on GitHub only (PR data from gh); elsewhere the sweep does locals and
// archives. Only PRs authored by the logged-in gh user are acted on unless --remote-scope all. A remote
// branch with no PR is never deleted on the default `mine` scope (it may be a teammate's); with
// --remote-scope all it is deleted only when its content landed on the default branch D: P1 merging it into
// D changes nothing (git 2.38+), P2 every file it changed is identical on D or was deleted on D after
// the merge base (a file it added that never landed is no proof), P3 it is inside a merged PR head
// based on D.
//
// State lives in <git-common-dir>/sweep/: stamp, lock/ (stale after 1 h), last.json (counts, summary
// text, log path) and log.jsonl, one {time, kind, name, oid, reason, restore} per action. To restore,
// run the line's `restore`: an origin fetch (then `git branch <name> <oid>`), possible while origin
// keeps the ref (archives: 90 days). Offline (fetch fails) only local branches that a remote-tracking
// ref already holds are deleted.
//
// Env: SWEEP_MIN_AGE_H (24), SWEEP_IDLE_DAYS (7), SWEEP_ARCHIVE_DAYS (90), SWEEP_REMOTE_SCOPE (mine),
// SWEEP_KEEP (comma-separated globs), SWEEP_WORKTREES_ROOT (extra roots, path-list separated),
// GITLEAKS_PRIVATE_CONFIG. Tests: SWEEP_GH_PRS (gh pr list JSON file), SWEEP_GH_USER,
// SWEEP_GH_VISIBILITY, SWEEP_NOW (epoch seconds), SWEEP_GITLEAKS (binary or .mjs stub).
import { loadConfig } from "./sweep/config.mjs";
import { openContext } from "./sweep/origin.mjs";
import { stampAge, sweep, takeLock } from "./sweep/sweep.mjs";
import { render } from "./sweep/report.mjs";
import { buildStoresReport, makeProbe, renderStores } from "./stores.mjs";
import { homedir } from "node:os";
import { AUTO_INTERVAL } from "./constants.mjs";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
/** Run the CLI; returns the exit code. */
export function main(argv, env) {
    const cfg = loadConfig(argv, env);
    if (typeof cfg === "string") {
        console.error(cfg);
        return 2;
    }
    const failure = (message) => {
        if (!cfg.auto)
            console.error(`sweep: ${message}`);
        return cfg.auto ? 0 : 1;
    };
    if (cfg.stores) {
        const report = buildStoresReport(env, process.platform, homedir(), makeProbe(process.platform));
        console.log(cfg.json
            ? JSON.stringify(report, null, 2)
            : renderStores(report).join("\n"));
        return 0;
    }
    try {
        const ctx = openContext(cfg);
        if (typeof ctx === "string")
            return failure(ctx);
        if (cfg.auto) {
            if (stampAge(ctx) < AUTO_INTERVAL)
                return 0;
            if (!takeLock(ctx))
                return 0;
        }
        try {
            const report = sweep(ctx);
            if (cfg.json)
                console.log(JSON.stringify(report, null, 2));
            else if (cfg.auto)
                console.log(report.summary);
            else
                console.log(render(report).join("\n"));
        }
        finally {
            if (cfg.auto)
                rmSync(join(ctx.sweepDir, "lock"), { recursive: true, force: true });
        }
        return 0;
    }
    catch (e) {
        return failure(e instanceof Error ? e.message : "failed");
    }
}
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
    process.exitCode = main(process.argv.slice(2), process.env);
}
