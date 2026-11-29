import { git, hasCommit, isAncestor, listWorktrees, real, } from "./context.mjs";
import { inUse, modifiedSince, treeSize } from "./fsutil.mjs";
import { heldByOrigin, refs } from "./origin.mjs";
import { landedByContent } from "./content-proof.mjs";
import { DAY } from "../constants.mjs";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, dirname, basename } from "node:path";
// ---------------------------------------------------------------- classification
const ageOf = (ctx, epoch) => ctx.cfg.now - epoch;
const daysAgo = (seconds) => `${String(Math.floor(seconds / DAY))} d`;
function isKept(ctx, name) {
    return ctx.cfg.keep.some((re) => re.test(name));
}
function inScope(ctx, pr) {
    return (ctx.cfg.remoteScope === "all" ||
        pr.author.toLowerCase() === ctx.user?.toLowerCase());
}
// The guard's NEVER_REGEN pattern (plugins/guard/core/engine.mts), copied: an ignored path with such a segment
// is a local secret that origin does not hold.
const SECRET_SEGMENT = /^\.env|secret|\.key$/i;
const MAX_IGNORED_FILES = 20000;
export function worktreeState(ctx, path) {
    if (!existsSync(path))
        return { verdict: "ok", reason: "" };
    const status = git({ dir: path }, "status", "--porcelain");
    if (status.code !== 0)
        return { verdict: "list", reason: "git status failed in its worktree" };
    if (status.out.trim() !== "") {
        return { verdict: "list", reason: "its worktree has uncommitted changes" };
    }
    // `status --ignored` folds an ignored directory into one line, so list the ignored files one by one.
    const ignored = git({ dir: path }, "ls-files", "--others", "--ignored", "--exclude-standard", "-z");
    if (ignored.code !== 0)
        return { verdict: "list", reason: "git ls-files failed in its worktree" };
    const secrets = [];
    let seen = 0;
    for (const p of ignored.out.split("\0")) {
        if (p === "")
            continue;
        if (++seen > MAX_IGNORED_FILES) {
            return {
                verdict: "keep",
                reason: "too many ignored files to check for secrets",
            };
        }
        if (p.split("/").some((seg) => SECRET_SEGMENT.test(seg)))
            secrets.push(p);
        if (secrets.length >= 3)
            break;
    }
    if (secrets.length > 0) {
        return {
            verdict: "list",
            reason: `ignored secrets: ${secrets.join(", ")}`,
        };
    }
    if (modifiedSince(path, ctx.cfg.now - ctx.cfg.minAgeSeconds)) {
        return {
            verdict: "keep",
            reason: "its worktree was modified in the last 24 h",
        };
    }
    if (inUse(path)) {
        return { verdict: "list", reason: "its worktree is in use by a process" };
    }
    return { verdict: "ok", reason: "" };
}
export function classifyLocal(ctx, items) {
    const trees = listWorktrees(ctx);
    const held = (branch) => trees.find((w) => w.branch === branch);
    const prs = ctx.prs ?? [];
    for (const b of refs(ctx, "refs/heads", 2)) {
        const base = { kind: "local-branch", name: b.name, oid: b.oid };
        const tree = held(b.name);
        const worktree = tree === undefined ? {} : { worktree: tree.path };
        const done = (verdict, reason, extra = {}) => {
            items.push({ ...base, ...worktree, verdict, reason, ...extra });
        };
        if (b.name === ctx.defaultBranch) {
            done("keep", "default branch");
            continue;
        }
        if (isKept(ctx, b.name)) {
            done("keep", "bot or SWEEP_KEEP branch");
            continue;
        }
        if (tree !== undefined &&
            [ctx.main, ctx.current].includes(real(tree.path))) {
            done("keep", "checked out in the main or the current worktree");
            continue;
        }
        if (ageOf(ctx, b.date) < ctx.cfg.minAgeSeconds) {
            done("keep", "tip younger than 24 h");
            continue;
        }
        const origin = heldByOrigin(ctx, b.oid);
        const state = tree === undefined
            ? { verdict: "ok", reason: "" }
            : worktreeState(ctx, tree.path);
        if (origin !== undefined) {
            if (state.verdict === "ok") {
                done("delete", `on origin (${origin.via})`, { ref: origin.ref });
            }
            else {
                done(state.verdict, `on origin (${origin.via}) but ${state.reason}`, {
                    ref: origin.ref,
                });
            }
            continue;
        }
        const open = prs.find((p) => p.state === "OPEN" && p.headRefName === b.name);
        if (open !== undefined) {
            done("list", `open PR #${String(open.number)} lacks commits origin does not have: push them`, { pr: open.number });
        }
        else if (ageOf(ctx, b.date) < ctx.cfg.idleSeconds) {
            done("list", `not on origin; idle ${daysAgo(ageOf(ctx, b.date))}, archived after ${daysAgo(ctx.cfg.idleSeconds)}`);
        }
        else if (state.verdict !== "ok") {
            done("list", `not on origin and ${state.reason}`);
        }
        else if (ctx.offline) {
            done("list", "not on origin; offline, cannot archive");
        }
        else {
            done("archive", "not on origin, no open PR, idle");
        }
    }
}
export function classifyRemote(ctx, items) {
    const prs = ctx.prs;
    for (const b of refs(ctx, "refs/remotes/origin", 3)) {
        if (b.name === "HEAD" || b.name === ctx.defaultBranch)
            continue;
        const base = {
            kind: "remote-branch",
            name: b.name,
            oid: b.oid,
            ref: `refs/heads/${b.name}`,
        };
        const say = (verdict, reason, extra = {}) => {
            items.push({ ...base, verdict, reason, ...extra });
        };
        if (isKept(ctx, b.name)) {
            say("keep", "bot or SWEEP_KEEP branch");
            continue;
        }
        if (ageOf(ctx, b.date) < ctx.cfg.minAgeSeconds) {
            say("keep", "tip younger than 24 h");
            continue;
        }
        if (prs === undefined || ctx.offline) {
            say("keep", "no PR data: remote branches are swept on GitHub only");
            continue;
        }
        const open = prs.find((p) => p.state === "OPEN" &&
            (p.headRefName === b.name || p.baseRefName === b.name));
        if (open !== undefined) {
            say("keep", `head or base of open PR #${String(open.number)}`);
            continue;
        }
        const own = prs.filter((p) => p.headRefName === b.name);
        const merged = own.find((p) => p.state === "MERGED" &&
            hasCommit(ctx, p.headRefOid) &&
            isAncestor(ctx, b.oid, p.headRefOid));
        if (merged !== undefined) {
            if (inScope(ctx, merged))
                say("delete", `PR #${String(merged.number)} merged`, {
                    pr: merged.number,
                });
            else
                say("keep", `PR #${String(merged.number)} is by ${merged.author}: --remote-scope all`);
            continue;
        }
        const closed = own
            .filter((p) => p.state === "CLOSED")
            .sort((x, y) => (y.closedAt ?? 0) - (x.closedAt ?? 0))[0];
        if (closed !== undefined) {
            const idle = Math.min(ageOf(ctx, closed.closedAt ?? ctx.cfg.now), ageOf(ctx, b.date));
            if (idle < ctx.cfg.idleSeconds) {
                say("keep", `PR #${String(closed.number)} closed ${daysAgo(idle)} ago: waits ${daysAgo(ctx.cfg.idleSeconds)}`, { pr: closed.number });
            }
            else if (!inScope(ctx, closed)) {
                say("keep", `PR #${String(closed.number)} is by ${closed.author}: --remote-scope all`, { pr: closed.number });
            }
            else if (b.oid !== closed.headRefOid &&
                !(hasCommit(ctx, closed.headRefOid) &&
                    isAncestor(ctx, b.oid, closed.headRefOid))) {
                say("list", `reused branch name: tip differs from closed PR #${String(closed.number)}`, { pr: closed.number });
            }
            else {
                say("delete", `PR #${String(closed.number)} closed unmerged, idle ${daysAgo(idle)}`, { pr: closed.number });
            }
            continue;
        }
        const proof = landedByContent(ctx, b.oid);
        if (proof !== undefined && ctx.cfg.remoteScope === "all")
            say("delete", `no PR; ${proof}`);
        else if (proof !== undefined)
            say("list", `no PR; ${proof}; deleted only with --remote-scope all (its author is not checked)`);
        else
            say("list", "pushed without a PR, not proven landed");
    }
}
export function classifyArchives(ctx, items) {
    for (const a of ctx.archives) {
        const stamp = /\/(\d{4})(\d{2})(\d{2})-[0-9a-f]{12}$/.exec(a.ref);
        const made = stamp
            ? Date.UTC(Number(stamp[1]), Number(stamp[2]) - 1, Number(stamp[3])) /
                1000
            : undefined;
        const base = {
            kind: "archive-ref",
            name: a.ref,
            oid: a.oid,
            ref: a.ref,
        };
        if (made === undefined)
            items.push({ ...base, verdict: "keep", reason: "no date in its name" });
        else if (ctx.cfg.now - made > ctx.cfg.archiveSeconds) {
            items.push({
                ...base,
                verdict: "delete",
                reason: `archived ${daysAgo(ctx.cfg.now - made)} ago, expires after ${daysAgo(ctx.cfg.archiveSeconds)}`,
            });
        }
        else
            items.push({ ...base, verdict: "keep", reason: "archive not expired" });
    }
}
export function classifyStashes(ctx, items) {
    const r = git(ctx, "stash", "list", "--format=%gd%x09%H%x09%ct");
    if (r.code !== 0)
        return;
    for (const line of r.out.split("\n").filter(Boolean)) {
        const [name = "", oid = "", date = "0"] = line.split("\t");
        const age = ageOf(ctx, Number(date));
        const base = { kind: "stash", name, oid };
        if (age < ctx.cfg.idleSeconds)
            items.push({
                ...base,
                verdict: "keep",
                reason: `stash is ${daysAgo(age)} old`,
            });
        else if (ctx.offline)
            items.push({
                ...base,
                verdict: "list",
                reason: "offline, cannot archive",
            });
        else
            items.push({
                ...base,
                verdict: "archive",
                reason: `stash is ${daysAgo(age)} old`,
            });
    }
}
export function classifyDirs(ctx, items) {
    const trees = listWorktrees(ctx).map((w) => w.path);
    const registered = new Set(trees.map(real));
    const roots = new Set();
    for (const t of [ctx.main, ...trees])
        roots.add(join(t, ".claude", "worktrees"));
    for (const r of ctx.cfg.roots)
        roots.add(r);
    const seen = new Set();
    for (const root of roots) {
        let names;
        try {
            names = readdirSync(root);
        }
        catch {
            continue;
        }
        for (const name of names) {
            const dir = real(join(root, name));
            if (seen.has(dir) || registered.has(dir))
                continue;
            seen.add(dir);
            let pointer;
            try {
                pointer = readFileSync(join(dir, ".git"), "utf8");
            }
            catch {
                continue;
            }
            const target = /^gitdir:\s*(.+)$/m.exec(pointer)?.[1]?.trim();
            const entries = join(real(ctx.common), "worktrees");
            if (target === undefined || existsSync(target))
                continue;
            if (!join(real(dirname(target)), basename(target)).startsWith(entries))
                continue;
            const windows = process.platform === "win32";
            const commands = windows
                ? `Remove-Item -LiteralPath '${dir}' -Recurse -Force`
                : `chmod -R u+w '${dir}' && rm -rf '${dir}'`;
            items.push({
                kind: "unregistered-dir",
                name: dir,
                oid: "",
                verdict: "list",
                reason: "not a registered worktree",
                size: treeSize(dir),
                commands,
            });
        }
    }
}
