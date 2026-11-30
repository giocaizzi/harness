import { firstLine, lastLine } from "../../ci-watch/core/model.mjs";
import { disarmSuffix, disarms, resultLine } from "../core/lines.mjs";
export const newEntry = (pr) => ({
    pr,
    done: false,
    res: "",
    enq: 0,
    fails: 0,
    armed: 0,
    stacked: false,
    uuid: undefined,
    tgt: pr,
    tnode: undefined,
    sarm: 0,
    last: "unknown",
    url: undefined,
    head: "",
    watch: false,
    view: undefined,
});
export class Land {
    ctx;
    config;
    slug;
    dflt;
    entries;
    /** 0 until a PR ends other than merged. */
    status = 0;
    left;
    events = true;
    /** A signal ended the run: no call goes out any more (the run is being torn down). */
    halted = false;
    constructor(ctx, config, 
    /** `<owner>/<name>` of the repo. */
    slug, 
    /** Its default branch. */
    dflt) {
        this.ctx = ctx;
        this.config = config;
        this.slug = slug;
        this.dflt = dflt;
        this.entries = config.prs.map(newEntry);
        this.left = this.entries.length;
    }
    /** gh asked to disarm the stack's top layer: the line's suffix. */
    async disarm(e, call = this.ctx.call) {
        const r = await call("gh api", [
            "api",
            "graphql",
            "-f",
            "query=mutation($id:ID!){disablePullRequestAutoMerge(input:{pullRequestId:$id}){pullRequest{number}}}",
            "-f",
            `id=${e.tnode ?? ""}`,
        ]);
        return disarmSuffix(r.code === 0 ? undefined : (lastLine(r.stderr) ?? ""));
    }
    /** Prints the entry's line, disarming an armed stack when it did not merge or close. */
    async finish(e, what) {
        const suffix = e.sarm === 2 && disarms(what) ? await this.disarm(e) : "";
        this.ctx.out(resultLine(e.pr, what, suffix));
        e.res = what;
        e.done = true;
        this.left--;
        if (!what.startsWith("MERGED"))
            this.status = 1;
    }
    /** One more gh failure in a row for the PR; the third ends it with the error's first line. */
    async strike(e, error) {
        e.fails++;
        if (e.fails >= 3)
            await this.finish(e, `ERROR ${firstLine(error)}`);
    }
    /** True when gh refused because a required check is not reported yet: the PR then waits like a pending one. */
    expected(e, v, stderr) {
        if (!/Required status check .* is expected/.test(stderr))
            return false;
        e.last = `${v.state} ${v.merge}, waiting: ${firstLine(stderr)}`;
        e.fails = 0;
        return true;
    }
}
/** True when gh refused because the PR is part of a stack, which only merge-async can land. */
export const stackRefused = (stderr) => stderr.includes("part of a stack");
