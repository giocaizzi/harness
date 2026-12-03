// The focus view's summary line: a whole run of tool calls as one line, as Claude Code's focus view draws a turn
// (`Searched for 1 pattern, read 3 files, ran 1 shell command · 1 failed`, `Edited 2 files +11 -5`).
const plural = (n, one, many = `${one}s`) => `${String(n)} ${n === 1 ? one : many}`;
const SEARCH = {
    phrase: (n) => `searched for ${plural(n, "pattern")}`,
};
const KINDS = {
    grep: SEARCH,
    glob: SEARCH,
    find: SEARCH,
    ast_grep: SEARCH,
    read: { phrase: (n) => `read ${plural(n, "file")}`, byPath: true },
    edit: {
        phrase: (n) => `edited ${plural(n, "file")}`,
        byPath: true,
        stat: true,
    },
    multiedit: {
        phrase: (n) => `edited ${plural(n, "file")}`,
        byPath: true,
        stat: true,
    },
    ast_edit: {
        phrase: (n) => `edited ${plural(n, "file")}`,
        byPath: true,
        stat: true,
    },
    write: { phrase: (n) => `wrote ${plural(n, "file")}`, byPath: true },
    bash: { phrase: (n) => `ran ${plural(n, "shell command")}` },
    eval: { phrase: (n) => `ran ${plural(n, "eval cell")}` },
    task: { phrase: (n) => `ran ${plural(n, "task")}` },
    agent: { phrase: (n) => `ran ${plural(n, "agent")}` },
    web_search: { phrase: (n) => `searched the web ${plural(n, "time")}` },
    websearch: { phrase: (n) => `searched the web ${plural(n, "time")}` },
    fetch: { phrase: (n) => `fetched ${plural(n, "page")}` },
    webfetch: { phrase: (n) => `fetched ${plural(n, "page")}` },
};
/** Lines a unified diff adds and removes; the `---`/`+++` file headers are not counted. */
export function diffStat(diff) {
    let added = 0;
    let removed = 0;
    for (const line of diff.split("\n")) {
        if (line.startsWith("+") && !line.startsWith("+++"))
            added += 1;
        else if (line.startsWith("-") && !line.startsWith("---"))
            removed += 1;
    }
    return { added, removed };
}
/** The run's calls as one line; same-kind calls share one phrase, in the order their kind first ran. */
export function focusSummary(calls) {
    const groups = new Map();
    for (const call of calls) {
        const tool = call.tool.toLowerCase();
        const known = Object.hasOwn(KINDS, tool) ? KINDS[tool] : undefined;
        // Same-phrase tools (grep and glob) share one group.
        const key = known ? known.phrase(2) : `tool:${call.tool}`;
        let group = groups.get(key);
        if (!group) {
            group = {
                kind: known ?? {
                    phrase: (n) => n === 1
                        ? `called ${call.tool}`
                        : `called ${call.tool} ${String(n)} times`,
                },
                calls: 0,
                paths: new Set(),
                added: 0,
                removed: 0,
                stat: false,
            };
            groups.set(key, group);
        }
        group.calls += 1;
        for (const p of call.paths ?? [])
            group.paths.add(p);
        if (call.added !== undefined || call.removed !== undefined) {
            group.stat = true;
            group.added += call.added ?? 0;
            group.removed += call.removed ?? 0;
        }
    }
    const phrases = [...groups.values()].map((g) => {
        const n = g.kind.byPath && g.paths.size > 0 ? g.paths.size : g.calls;
        const stat = g.kind.stat && g.stat ? ` +${String(g.added)} -${String(g.removed)}` : "";
        return `${g.kind.phrase(n)}${stat}`;
    });
    if (phrases.length === 0)
        return "";
    const text = phrases.join(", ");
    const running = calls.some((c) => c.status === "running") ? "…" : "";
    const failed = calls.filter((c) => c.status === "failed").length;
    return `${text.charAt(0).toUpperCase()}${text.slice(1)}${running}${failed ? ` · ${String(failed)} failed` : ""}`;
}
