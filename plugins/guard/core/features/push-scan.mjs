import { PLAIN_PATH, plainArgs } from "./deletes.mjs";
import { segments } from "../command/segments.mjs";
// ---- Push scan: gitleaks over the commits a push would add (github-pull-requests, Branch lifecycle).
const SCAN_MS = 20_000;
const PLAIN_REV = /^[\w./@+^~{}-]+$/;
// A repo's visibility is read once per process, by repo root.
const publicRepos = new Map();
export function resetPushScanCache() {
    publicRepos.clear();
}
function parseFindings(text) {
    try {
        const parsed = JSON.parse(text);
        if (!Array.isArray(parsed))
            return null;
        return parsed.map((row) => ({
            commit: typeof row.Commit === "string" ? row.Commit.slice(0, 7) : "?",
            file: typeof row.File === "string" ? row.File.replace(/^[ab]\//, "") : "?",
            line: typeof row.StartLine === "number" ? row.StartLine : 0,
            rule: typeof row.RuleID === "string" ? row.RuleID : "?",
        }));
    }
    catch {
        return null;
    }
}
function pushJob(seg) {
    const rest = /\bgit\s+push\b(.*)$/i.exec(seg)?.[1];
    if (rest === undefined)
        return {
            all: false,
            branches: false,
            remote: "origin",
            sources: [],
            tags: false,
        };
    const opts = rest.split(/\s+/);
    const deleting = opts.some((o) => o === "--delete" || o === "-d");
    const all = opts.includes("--mirror");
    const branches = opts.some((o) => o === "--all" || o === "--branches");
    const tags = opts.includes("--tags");
    const [where, ...specs] = plainArgs(rest);
    const pushed = specs.filter((sp) => !deleting && !sp.startsWith(":"));
    if (specs.length && !pushed.length)
        return null;
    return {
        all,
        branches,
        remote: where && /^[\w.-]+$/.test(where) ? where : "origin",
        sources: pushed
            .map((sp) => sp.replace(/^\+/, "").split(":")[0] ?? "")
            .filter((src) => src && src !== "HEAD"),
        tags,
    };
}
// Scan facts for every command of a command that pushes or may push (`rules.pushScan`), in the repo at its directory:
// { [dir]: { status, findings, private } }. Per pushed ref the range is `@{u}..HEAD` when an upstream exists, else the
// commits no remote-tracking ref of the remote has, or the named source the same way; an empty range passes without
// running gitleaks. gitleaks missing, crashed, over its budget or unreadable is `unavailable`. On a public repo (an
// unknown visibility counts as public) with `GITLEAKS_PRIVATE_CONFIG` in `env` (a readable file the adapter checked)
// a second pass runs with that config; a private finding keeps no rule name, which could name the private thing.
export async function pushScanFacts(command, rules, run, env = {}) {
    const re = rules.pushScan && new RegExp(rules.pushScan.match, "i");
    if (!re)
        return {};
    const jobs = new Map();
    for (const { seg, dir, remote } of segments(command, env)) {
        if (remote || !re.test(seg))
            continue;
        const job = pushJob(seg);
        if (!job)
            continue;
        const prior = jobs.get(dir);
        jobs.set(dir, !PLAIN_PATH.test(dir || ".") ||
            job.sources.some((s) => !PLAIN_REV.test(s) || s.startsWith("-")) ||
            prior === "unreadable"
            ? "unreadable"
            : [...(prior ?? []), job]);
    }
    const privateConfig = typeof env.GITLEAKS_PRIVATE_CONFIG === "string"
        ? env.GITLEAKS_PRIVATE_CONFIG
        : "";
    const entries = await Promise.all([...jobs].map(async ([dir, list]) => [
        dir,
        list === "unreadable"
            ? { findings: [], private: [], status: "unavailable" }
            : await scanRepo(dir, list, privateConfig, run),
    ]));
    return Object.fromEntries(entries);
}
async function scanRepo(dir, jobs, privateConfig, run) {
    const sh = (argv, ms) => Promise.resolve()
        .then(() => run(argv, dir || undefined, ms))
        .catch(() => null);
    const unavailable = {
        findings: [],
        private: [],
        status: "unavailable",
    };
    const upstream = (await sh([
        "git",
        "rev-parse",
        "--abbrev-ref",
        "--symbolic-full-name",
        "@{u}",
    ]))?.trim();
    // `--all` and `--tags` name every local branch or tag, so those ranges are every unpushed commit of them; a push
    // naming only tags sends no branch commit.
    const ranges = jobs.flatMap(({ all, branches, remote, sources, tags }) => {
        const found = sources.map((s) => [s, "--not", `--remotes=${remote}`]);
        if (all)
            found.push(["--all", "--not", `--remotes=${remote}`]);
        if (branches)
            found.push(["--branches", "--not", `--remotes=${remote}`]);
        if (tags)
            found.push(["--tags", "--not", `--remotes=${remote}`]);
        if (found.length)
            return found;
        return [
            upstream ? ["@{u}..HEAD"] : ["HEAD", "--not", `--remotes=${remote}`],
        ];
    });
    const leaks = (range, config) => sh([
        "gitleaks",
        "git",
        "--no-banner",
        "--redact",
        "--exit-code",
        "0",
        "--log-opts",
        // remerge shows a merge commit's own changes (a conflict resolution), which a plain log prints no diff for
        `--diff-merges=remerge ${range.join(" ")}`,
        "--report-format",
        "json",
        "--report-path",
        "-",
        ...(config ? ["--config", config] : []),
    ], SCAN_MS).then((out) => (out == null ? null : parseFindings(out)));
    const found = [];
    const named = [];
    const scanned = [];
    for (const range of ranges) {
        const count = await sh(["git", "rev-list", "--count", ...range]);
        if (count == null || !/^\d+\s*$/.test(count))
            return unavailable;
        if (Number(count) === 0)
            continue;
        scanned.push(range);
        const rows = await leaks(range);
        if (!rows)
            return unavailable;
        found.push(...rows);
    }
    if (!found.length && scanned.length && privateConfig) {
        const top = (await sh(["git", "rev-parse", "--show-toplevel"]))?.trim();
        const key = top === undefined || top === "" ? dir : top;
        let isPublic = publicRepos.get(key);
        if (isPublic === undefined) {
            const seen = (await sh([
                "gh",
                "repo",
                "view",
                "--json",
                "visibility",
                "--jq",
                ".visibility",
            ]))
                ?.trim()
                .toUpperCase();
            isPublic = seen !== "PRIVATE" && seen !== "INTERNAL";
            if (seen)
                publicRepos.set(key, isPublic);
        }
        if (isPublic)
            for (const range of scanned) {
                const rows = await leaks(range, privateConfig);
                if (!rows)
                    return unavailable;
                named.push(...rows.map((r) => ({ ...r, rule: "private-name" })));
            }
    }
    return {
        findings: found,
        private: named,
        status: found.length || named.length ? "findings" : "clean",
    };
}
const findingList = (fs) => fs
    .slice(0, 5)
    .map((f) => `${f.commit} ${f.file}:${String(f.line)} (${f.rule})`)
    .join(", ") + (fs.length > 5 ? `, +${String(fs.length - 5)} more` : "");
// The decision for a command that pushes: a finding denies (the secret is never shown), a scan that could not run asks.
export function evaluatePushScan(command, rules, scans) {
    const facts = Object.values(scans).filter((f) => f !== undefined);
    if (!rules.pushScan || !facts.length)
        return null;
    const found = facts.flatMap((f) => f.findings);
    const named = facts.flatMap((f) => f.private);
    const attrs = { findings: found.length, private_findings: named.length };
    if (found.length || named.length) {
        const first = found.length
            ? `Secret scan found ${String(found.length)} finding${found.length > 1 ? "s" : ""} in commits about to be pushed: ${findingList(found)}. Remove ${found.length > 1 ? "them" : "it"} from those commits (amend or rebase the unpushed commits), rotate ${found.length > 1 ? "them" : "it"} if ever shared, then push again. Never bypass the scan.`
            : "";
        const second = named.length
            ? `Private-name scan: ${findingList(named)} ${named.length > 1 ? "name" : "names"} something that must not reach a public repo; describe it in its own terms (\`acme/app\`).`
            : "";
        return {
            action: "deny",
            rule: rules.pushScan.id,
            reason: [first, second].filter(Boolean).join("\n"),
            attrs,
        };
    }
    if (facts.some((f) => f.status === "unavailable"))
        return {
            action: "ask",
            rule: rules.pushScan.id,
            command,
            reason: "Secret scan could not run: install gitleaks or run the push yourself.",
            attrs,
        };
    return null;
}
