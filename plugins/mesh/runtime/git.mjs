// Where a session works, as git sees it. The runner is injected, so tests need no repository.
import { realpathSync } from "node:fs";
const canonical = (path) => {
    try {
        return realpathSync(path);
    }
    catch {
        return path;
    }
};
/** The canonical working directory, its git toplevel and its branch (null outside a repository or detached). */
export function workFacts(cwd, runner) {
    const here = canonical(cwd);
    const top = runner("git", ["rev-parse", "--show-toplevel"], {
        cwd: here,
    })?.trim();
    if (top === undefined || top.length === 0) {
        return { cwd: here, repo: null, branch: null };
    }
    const head = runner("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
        cwd: here,
    })?.trim();
    return {
        cwd: here,
        repo: canonical(top),
        branch: head === undefined || head.length === 0 || head === "HEAD" ? null : head,
    };
}
