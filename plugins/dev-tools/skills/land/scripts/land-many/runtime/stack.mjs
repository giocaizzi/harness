// A PR's native stack: which of its layers is the top one, whose merge lands them all.
import { isRecord, list, parseJson, text, } from "../../forge-watch/core/model.mjs";
const PAGE = 100;
function layer(v) {
    if (!isRecord(v) || typeof v.number !== "number")
        return undefined;
    const s = v.stack;
    const head = isRecord(v.head) ? v.head : {};
    return {
        stack: isRecord(s) && typeof s.number === "number"
            ? {
                number: s.number,
                position: typeof s.position === "number" ? s.position : 0,
            }
            : undefined,
        number: v.number,
        sha: text(head.sha),
        node: text(v.node_id),
    };
}
const failed = (error) => ({
    ok: false,
    error,
});
/**
 * For a PR whose REST object has a non-null `stack`: its top layer (the highest `position` among the open PRs of that
 * stack) as a merge target without the queue flag; undefined when the PR is in no stack.
 */
export async function stackTop(call, slug, pr) {
    const own = await call("gh api", ["api", `repos/${slug}/pulls/${pr}`]);
    if (own.code !== 0)
        return failed(own.stderr);
    const mine = layer(parseJson(own.stdout));
    if (!mine)
        return failed("unexpected response from gh api pulls");
    if (!mine.stack)
        return { ok: true, value: undefined };
    const id = mine.stack.number;
    const layers = [];
    for (let page = 1;; page++) {
        const r = await call("gh api", [
            "api",
            `repos/${slug}/pulls?per_page=${String(PAGE)}&page=${String(page)}`,
        ]);
        if (r.code !== 0)
            return failed(r.stderr);
        const rows = list(parseJson(r.stdout));
        for (const row of rows) {
            const l = layer(row);
            if (l?.stack?.number === id)
                layers.push(l);
        }
        if (rows.length < PAGE)
            break;
    }
    const top = layers.reduce((best, l) => best === undefined ||
        (l.stack?.position ?? 0) > (best.stack?.position ?? 0)
        ? l
        : best, undefined);
    return top
        ? {
            ok: true,
            value: { pr: String(top.number), sha: top.sha, node: top.node },
        }
        : failed(`stack ${String(id)} lists no open layer`);
}
