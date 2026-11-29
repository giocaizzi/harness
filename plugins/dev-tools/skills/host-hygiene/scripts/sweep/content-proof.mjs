import { git, gitText, hasCommit, isAncestor } from "./context.mjs";
// ---------------------------------------------------------------- content proof
/** Why the remote tip's content already landed on the default branch, or undefined. */
export function landedByContent(ctx, tip) {
    const d = ctx.defaultOid;
    const [major, minor] = ctx.gitVersion;
    if (major > 2 || (major === 2 && minor >= 38)) {
        const merged = git(ctx, "merge-tree", "--write-tree", d, tip);
        const tree = gitText(ctx, "rev-parse", `${d}^{tree}`);
        if (merged.code === 0 && merged.out.split("\n")[0]?.trim() === tree) {
            return "merging it into the default branch changes nothing";
        }
    }
    const base = gitText(ctx, "merge-base", d, tip);
    if (base !== undefined) {
        const changed = gitText(ctx, "diff", "--name-only", "--no-renames", "-z", base, tip);
        const apart = git(ctx, "diff", "--raw", "--no-renames", "-z", d, tip);
        if (changed !== undefined && apart.code === 0) {
            const mine = new Set(changed.split("\0").filter(Boolean));
            const fields = apart.out.split("\0").filter(Boolean);
            const differing = [];
            for (let i = 0; i + 1 < fields.length; i += 2) {
                const status = (fields[i] ?? "").trim().slice(-1);
                const path = fields[i + 1] ?? "";
                if (mine.has(path))
                    differing.push({ status, path });
            }
            const proven = differing.length <= 200 &&
                differing.every(
                // D->tip: A = the tip has a file D lacks (deleted on D after the base only if the base had it)
                ({ status, path }) => status === "A" &&
                    git(ctx, "cat-file", "-e", `${base}:${path}`).code === 0);
            if (proven) {
                return "every file it changed is identical on the default branch or was deleted there";
            }
        }
    }
    for (const pr of ctx.prs ?? []) {
        if (pr.state === "MERGED" &&
            pr.baseRefName === ctx.defaultBranch &&
            hasCommit(ctx, pr.headRefOid) &&
            isAncestor(ctx, tip, pr.headRefOid)) {
            return `inside merged PR #${String(pr.number)}`;
        }
    }
    return undefined;
}
