import { segments } from "../command/segments.mjs";
import { defined } from "../command/util.mjs";
import { PLAIN_PATH } from "./deletes.mjs";
import { isOpenPr, isPrBranches } from "./pr-batch.mjs";
import { commandWords } from "../shell.mjs";
// The `gh pr create|merge` units of a command, for the stacked-PR hint: { verb, dir, base, pr, repo }. `base` is
// create's --base/-B, `pr` merge's operand (number, URL or branch), `repo` the -R/--repo value. Not on another host.
const STACK_VALUE = {
    create: [
        "-B",
        "--base",
        "-R",
        "--repo",
        "-t",
        "--title",
        "-b",
        "--body",
        "-F",
        "--body-file",
        "-H",
        "--head",
        "-r",
        "--reviewer",
        "-a",
        "--assignee",
        "-l",
        "--label",
        "-m",
        "--milestone",
        "-p",
        "--project",
        "-T",
        "--template",
    ],
    merge: [
        "-R",
        "--repo",
        "-t",
        "--subject",
        "-b",
        "--body",
        "-F",
        "--body-file",
        "-A",
        "--author-email",
        "--match-head-commit",
    ],
};
/** One `gh pr create|merge` unit read from its words, or null for any other command. */
export function stackTarget(words, dir) {
    const vals = commandWords(words).map((w) => w.val);
    if (vals[0] !== "gh" ||
        vals[1] !== "pr" ||
        !["create", "merge"].includes(defined(vals[2])))
        return null;
    const t = {
        verb: defined(vals[2]),
        dir,
        base: null,
        pr: null,
        repo: null,
        head: null,
    };
    const valued = new Set(STACK_VALUE[defined(vals[2])]);
    for (let k = 3; k < vals.length; k++) {
        const v = vals[k];
        const [flag, inline] = /^--[\w-]+=/.test(defined(v))
            ? [
                defined(v).slice(0, defined(v).indexOf("=")),
                defined(v).slice(defined(v).indexOf("=") + 1),
            ]
            : /^-[A-Za-z]./.test(defined(v)) && valued.has(defined(v).slice(0, 2))
                ? [defined(v).slice(0, 2), defined(v).slice(2).replace(/^=/, "")]
                : [v, undefined];
        const val = () => inline ?? vals[++k] ?? null;
        if (flag === "-B" || flag === "--base")
            t.base = val();
        else if (flag === "-R" || flag === "--repo")
            t.repo = val();
        else if (flag === "-H" || flag === "--head")
            t.head = val();
        else if (valued.has(defined(flag)))
            val();
        else if (!defined(v).startsWith("-"))
            t.pr ??= defined(v);
    }
    return t;
}
export function stackTargets(command, rules, env = {}) {
    const re = new RegExp(rules.stack.match);
    return segments(command, env)
        .filter(({ seg, remote }) => !remote && re.test(seg))
        .flatMap(({ words, dir }) => {
        const t = stackTarget(words, dir);
        return t ? [t] : [];
    });
}
// Facts for the stacked-PR deny and hint: { below: { number, branch }, base, verb, head } when a target's head builds
// on another of the user's open PR branches but targets the default branch, else {}. Each target of a chained command
// is judged on its own base and head (`gh pr create --base feat/a; gh pr create` is two PRs); a create that hits wins
// over a merge, which only gets the hint. Any failure is {} for that target (fails open).
export async function stackFacts(command, rules, run, env = {}) {
    let merge = {};
    for (const t of stackTargets(command, rules, env)) {
        if (!PLAIN_PATH.test(t.dir || "."))
            continue;
        const fact = await targetFact(t, run);
        if (!fact.below)
            continue;
        if (fact.verb === "create")
            return fact;
        if (!merge.below)
            merge = fact;
    }
    return merge;
}
async function targetFact(t, run) {
    try {
        const plain = (v) => typeof v === "string" && /^[\w./@+-]+$/.test(v) && !v.startsWith("-");
        if (t.verb === "create" && t.head != null)
            return {};
        const repo = t.repo == null
            ? []
            : /^[\w][\w.-]*(?:\/[\w.-]+){1,2}$/.test(t.repo)
                ? ["-R", t.repo]
                : null;
        if (repo === null ||
            (t.base != null && !plain(t.base)) ||
            (t.pr != null && !plain(t.pr) && !/^https:\/\/[\w.\/-]+$/.test(t.pr)))
            return {};
        const sh = (argv) => Promise.resolve()
            .then(() => run(argv, t.dir || undefined))
            .catch(() => null);
        let def = (await sh(["git", "symbolic-ref", "--short", "refs/remotes/origin/HEAD"]))
            ?.trim()
            .replace(/^origin\//, "");
        def ??= (await sh([
            "gh",
            "repo",
            "view",
            ...repo,
            "--json",
            "defaultBranchRef",
            "-q",
            ".defaultBranchRef.name",
        ]))?.trim();
        if (!plain(def))
            return {};
        let head;
        let base = t.base ?? def;
        if (t.verb === "create")
            head = (await sh(["git", "rev-parse", "--abbrev-ref", "HEAD"]))?.trim();
        else {
            const info = await sh([
                "gh",
                "pr",
                "view",
                ...(t.pr ? [t.pr] : []),
                ...repo,
                "--json",
                "headRefName,baseRefName",
            ]);
            const j = info ? JSON.parse(info) : null;
            if (!isPrBranches(j))
                return {};
            head = j.headRefName;
            base = j.baseRefName;
        }
        if (!plain(head) || head === "HEAD" || base !== def)
            return {};
        const listed = await sh([
            "gh",
            "pr",
            "list",
            "--author",
            "@me",
            "--state",
            "open",
            ...repo,
            "--json",
            "number,headRefName",
            "--limit",
            "30",
        ]);
        const parsed = listed ? JSON.parse(listed) : [];
        if (!Array.isArray(parsed))
            return {};
        const others = parsed
            .filter(isOpenPr)
            .filter((p) => p.headRefName !== head &&
            plain(p.headRefName) &&
            Number.isInteger(p.number))
            .slice(0, 10);
        const ref = t.verb === "create" ? "HEAD" : `origin/${head}`;
        const hits = await Promise.all(others.map(async (p) => (await sh([
            "git",
            "merge-base",
            "--is-ancestor",
            `origin/${p.headRefName}`,
            ref,
        ])) != null &&
            (await sh([
                "git",
                "merge-base",
                "--is-ancestor",
                `origin/${p.headRefName}`,
                `origin/${def}`,
            ])) == null));
        const i = hits.indexOf(true);
        return i < 0
            ? {}
            : {
                below: {
                    number: defined(others[i]).number,
                    branch: defined(others[i]).headRefName,
                },
                base: def,
                verb: t.verb,
                head,
            };
    }
    catch {
        return {};
    }
}
// The early stack hints read `git` commands: a new branch (`switch -c`, `checkout -b`, `branch <new>`, `worktree add -b`)
// or a push. One target per command (the first); no lookup happens here.
export function stackEarlyTargets(command, env = {}) {
    return segments(command, env)
        .filter(({ remote }) => !remote)
        .flatMap(({ words, dir }) => {
        const vals = commandWords(words).map((w) => w.val);
        if (vals[0] !== "git")
            return [];
        const sub = vals[1];
        const rest = vals.slice(2);
        const target = (kind, name, start, refspec = null) => [{ dir, kind, name, refspec, start }];
        const pos = (a) => a.filter((v) => !v.startsWith("-"));
        if (sub === "switch" || sub === "checkout") {
            const flag = sub === "switch" ? ["-c", "-C"] : ["-b", "-B"];
            const i = rest.findIndex((v) => flag.includes(v));
            if (i < 0)
                return [];
            const after = rest.slice(i + 1);
            const [name, start] = after[0]?.startsWith("-") ? [] : after;
            return name == null || start?.startsWith("-")
                ? []
                : target("branch", name, start ?? null);
        }
        if (sub === "branch") {
            if (rest.some((v) => v.startsWith("-")))
                return [];
            const [name, start, extra] = rest;
            return name == null || extra != null
                ? []
                : target("branch", name, start ?? null);
        }
        if (sub === "worktree" && rest[0] === "add") {
            const args = rest.slice(1);
            const i = args.findIndex((v) => v === "-b" || v === "-B");
            if (i < 0)
                return [];
            const name = args[i + 1];
            const others = pos([...args.slice(0, i), ...args.slice(i + 2)]);
            return name == null || name.startsWith("-") || others.length < 1
                ? []
                : target("branch", name, others[1] ?? null);
        }
        if (sub === "push") {
            const skipFlag = new Set([
                "--all",
                "--mirror",
                "--tags",
                "--delete",
                "-d",
                "--prune",
            ]);
            if (rest.some((v) => skipFlag.has(v)))
                return [];
            const p = pos(rest);
            if (p.length > 2)
                return [];
            return target("push", null, null, p[1] ?? null);
        }
        return [];
    })
        .slice(0, 1);
}
// Facts for the early stack hints, first target only: the open PR a new branch starts from, or the open PR a branch
// being pushed for the first time already carries. Hints, so any failure or a skipped case is null. `spent` tells
// whether the once-per-agent key was already shown, so a repeat costs no further lookup.
export async function stackEarlyFacts(command, run, env = {}, spent = () => false) {
    try {
        const t = stackEarlyTargets(command, env).find((x) => PLAIN_PATH.test(x.dir || "."));
        if (!t)
            return null;
        const plain = (v) => typeof v === "string" && /^[\w./@+-]+$/.test(v) && !v.startsWith("-");
        const sha = (v) => /^[0-9a-f]{7,40}$/i.test(v);
        const sh = (argv) => Promise.resolve()
            .then(() => run(argv, t.dir || undefined))
            .catch(() => null);
        const current = () => sh(["git", "rev-parse", "--abbrev-ref", "HEAD"]).then((v) => v?.trim());
        const defBranch = async () => ((await sh([
            "git",
            "symbolic-ref",
            "--short",
            "refs/remotes/origin/HEAD",
        ])) ??
            (await sh([
                "gh",
                "repo",
                "view",
                "--json",
                "defaultBranchRef",
                "-q",
                ".defaultBranchRef.name",
            ])))
            ?.trim()
            .replace(/^origin\//, "");
        const openPrs = async (skip) => {
            const listed = await sh([
                "gh",
                "pr",
                "list",
                "--author",
                "@me",
                "--state",
                "open",
                "--json",
                "number,headRefName",
                "--limit",
                "30",
            ]);
            const parsed = listed ? JSON.parse(listed) : [];
            return Array.isArray(parsed)
                ? parsed
                    .filter(isOpenPr)
                    .filter((p) => p.headRefName !== skip &&
                    plain(p.headRefName) &&
                    Number.isInteger(p.number))
                : [];
        };
        if (t.kind === "branch") {
            const name = t.name;
            if (!plain(name) || spent(`stack-branch:${name}`))
                return null;
            let start = t.start ?? (await current());
            if (start == null || !plain(start))
                return null;
            start = start.replace(/^origin\//, "");
            if (start === "HEAD" || sha(start) || start === name)
                return null;
            const def = await defBranch();
            if (!plain(def) || start === def)
                return null;
            const hit = (await openPrs(name)).find((p) => p.headRefName === start);
            return hit
                ? {
                    base: def,
                    below: { number: hit.number, branch: hit.headRefName },
                    branch: name,
                    key: `stack-branch:${name}`,
                    kind: "branch",
                    start,
                }
                : null;
        }
        // A first push: the branch has no upstream, the push is of that branch, and it carries an open PR's commits.
        const branch = await current();
        if (!plain(branch) || branch === "HEAD")
            return null;
        const key = `stack-push:${branch}`;
        if (spent(key))
            return null;
        if (t.refspec != null && t.refspec !== "HEAD" && t.refspec !== branch)
            return null;
        const upstream = await sh([
            "git",
            "rev-parse",
            "--abbrev-ref",
            "--symbolic-full-name",
            "@{u}",
        ]);
        if (upstream != null)
            return null;
        const def = await defBranch();
        if (!plain(def) || branch === def)
            return null;
        const others = (await openPrs(branch)).slice(0, 10);
        const hits = await Promise.all(others.map(async (p) => (await sh([
            "git",
            "merge-base",
            "--is-ancestor",
            `origin/${p.headRefName}`,
            "HEAD",
        ])) != null &&
            (await sh([
                "git",
                "merge-base",
                "--is-ancestor",
                `origin/${p.headRefName}`,
                `origin/${def}`,
            ])) == null));
        const i = hits.indexOf(true);
        const below = others[i];
        return below
            ? {
                base: def,
                below: { number: below.number, branch: below.headRefName },
                branch,
                key,
                kind: "push",
            }
            : null;
    }
    catch {
        return null;
    }
}
