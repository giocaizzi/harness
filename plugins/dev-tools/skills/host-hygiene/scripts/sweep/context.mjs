import { run } from "./process.mjs";
import { realpathSync } from "node:fs";
export function git(ctx, ...args) {
    return run("git", args, ctx.dir);
}
export function gitText(ctx, ...args) {
    const r = git(ctx, ...args);
    return r.code === 0 ? r.out.trim() : undefined;
}
export function real(path) {
    try {
        return realpathSync(path);
    }
    catch {
        return path;
    }
}
export function listWorktrees(ctx) {
    const r = git(ctx, "worktree", "list", "--porcelain");
    if (r.code !== 0)
        return [];
    return r.out
        .split(/\r?\n\r?\n/)
        .map((block) => {
        const lines = block.split(/\r?\n/);
        const path = lines
            .find((l) => l.startsWith("worktree "))
            ?.slice("worktree ".length);
        const ref = lines
            .find((l) => l.startsWith("branch refs/heads/"))
            ?.slice("branch refs/heads/".length);
        return path === undefined ? undefined : { path, branch: ref };
    })
        .filter((w) => w !== undefined);
}
export const ymd = (epoch) => new Date(epoch * 1000).toISOString().slice(0, 10).replaceAll("-", "");
export function isAncestor(ctx, oid, of) {
    return git(ctx, "merge-base", "--is-ancestor", oid, of).code === 0;
}
export function hasCommit(ctx, oid) {
    return git(ctx, "cat-file", "-e", `${oid}^{commit}`).code === 0;
}
