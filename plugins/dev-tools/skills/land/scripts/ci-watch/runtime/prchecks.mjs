// The reads of a PR's checks: one GraphQL query for the PR, and the required check names of its base branch.
import { hasMergeQueue, parsePrRead, requiredFromProtection, requiredFromRules, } from "../core/checks.mjs";
import { parseJson } from "../core/model.mjs";
export const PR_QUERY = [
    "query($owner:String!,$name:String!,$n:Int!){repository(owner:$owner,name:$name){pullRequest(number:$n){",
    "id url state mergeStateStatus headRefOid baseRefName autoMergeRequest{enabledAt} isInMergeQueue isMergeQueueEnabled mergeCommit{oid}",
    "commits(last:1){nodes{commit{checkSuites(first:100){nodes{status workflowRun{event workflow{name}}}}}}}",
    "statusCheckRollup{contexts(first:100){nodes{__typename",
    "... on CheckRun{databaseId name status conclusion detailsUrl checkSuite{workflowRun{event workflow{name}}}}",
    "... on StatusContext{context state targetUrl}}}}}}}",
].join(" ");
const fail = (r) => ({
    ok: false,
    error: r.stderr.trim() === "" ? `gh exited ${String(r.code)}` : r.stderr,
});
/** One PR, flattened: `slug` is `<owner>/<name>`. */
export async function readPr(call, slug, pr) {
    const [owner = "", name = ""] = slug.split("/");
    const r = await call("gh api", [
        "api",
        "graphql",
        "-f",
        `query=${PR_QUERY}`,
        "-f",
        `owner=${owner}`,
        "-f",
        `name=${name}`,
        "-F",
        `n=${pr}`,
    ]);
    if (r.code !== 0)
        return fail(r);
    const read = parsePrRead(parseJson(r.stdout));
    return read
        ? { ok: true, value: read }
        : { ok: false, error: "unexpected response from gh api graphql" };
}
/**
 * A branch's rules, parsed. A reply that is not JSON throws: nothing can be said about the branch, and the caller
 * must stop rather than guess.
 */
export async function readRules(call, slug, branch) {
    const path = `repos/${slug}/rules/branches/${branch}`;
    const r = await call("gh api", ["api", path]);
    if (r.code !== 0)
        return fail(r);
    return { ok: true, value: parseOrThrow(r.stdout, path) };
}
function parseOrThrow(raw, path) {
    try {
        return JSON.parse(raw);
    }
    catch {
        throw new Error(`gh api ${path}: the reply is not JSON`);
    }
}
/** True when the branch has a merge queue rule. */
export async function readMergeQueue(call, slug, branch) {
    const rules = await readRules(call, slug, branch);
    if (!rules.ok)
        return rules;
    const queue = hasMergeQueue(rules.value);
    return queue === undefined
        ? { ok: false, error: "unexpected response from gh api rules" }
        : { ok: true, value: queue };
}
/** gh's refusal on a plan without rulesets or branch protection: no required checks are configured. */
const FREE_PLAN = "Upgrade to GitHub Pro";
/**
 * The required check names of a branch (rulesets and classic protection, sorted, no repeat), cached per branch. The
 * Free-plan 403 on either endpoint means none configured there; any other gh error fails.
 */
export function requiredChecks(call, slug) {
    const cache = new Map();
    return async (branch) => {
        const hit = cache.get(branch);
        if (hit)
            return { ok: true, value: hit };
        const names = new Set();
        const rules = await readRules(call, slug, branch);
        if (rules.ok) {
            for (const n of requiredFromRules(rules.value) ?? [])
                names.add(n);
        }
        else if (!rules.error.includes(FREE_PLAN))
            return rules;
        const path = `repos/${slug}/branches/${branch}`;
        const protection = await call("gh api", ["api", path]);
        if (protection.code === 0) {
            const found = requiredFromProtection(parseOrThrow(protection.stdout, path));
            for (const n of found ?? [])
                names.add(n);
        }
        else if (!protection.stderr.includes(FREE_PLAN))
            return fail(protection);
        const value = [...names].sort();
        cache.set(branch, value);
        return { ok: true, value };
    };
}
