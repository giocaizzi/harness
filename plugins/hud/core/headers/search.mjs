import { accent, dim, errorSection, field, num, plural, rel, text, } from "./common.mjs";
const branch = (last, name) => [
    dim(last ? "└─ " : "├─ "),
    { text: name },
];
const strings = (v) => Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
// "·"-joined stats, each part dim.
function joined(parts) {
    const out = [];
    parts.forEach((p, i) => {
        if (i)
            out.push(dim(" · "));
        out.push(dim(p));
    });
    return out;
}
// `file:12:text` rows of ripgrep's content mode, grouped by file in first-seen order; a row that is not one
// (context lines, separators) is skipped.
function groupMatches(content) {
    const groups = new Map();
    for (const row of content.split("\n")) {
        const m = /^(.+?):(\d+):(.*)$/.exec(row);
        const [, file, line, body] = m ?? [];
        if (file === undefined || line === undefined || body === undefined)
            continue;
        const list = groups.get(file) ?? [];
        list.push({ line, text: body.replace(/\t/g, "  ") });
        groups.set(file, list);
    }
    return groups;
}
export function grep(call, cwd) {
    const pattern = text(call.input, "pattern") ?? "";
    const where = text(call.input, "path");
    const title = [
        accent("Grep:"),
        { text: ` ${pattern} in ${where ? rel(where, cwd) : "."}` },
    ];
    const base = { framed: false, title, intent: pattern };
    const out = call.output;
    if (typeof out === "string")
        return { ...base, stats: [], sections: errorSection(out) };
    if (!field(out, "filenames") && field(out, "content") === undefined)
        return { ...base, stats: [], sections: [] };
    const mode = text(out, "mode") ?? text(call.input, "output_mode");
    const content = text(out, "content") ?? "";
    const files = strings(field(out, "filenames")).map((f) => rel(f, cwd));
    const rows = [];
    let matches = null;
    let fileCount = num(out, "numFiles") ?? files.length;
    if (mode === "content") {
        const groups = groupMatches(content);
        fileCount = groups.size;
        matches = 0;
        let i = 0;
        for (const [file, list] of groups) {
            rows.push(branch(++i === groups.size, rel(file, cwd)));
            for (const m of list) {
                matches++;
                rows.push([
                    { text: `   *${m.line}`, tone: "claude" },
                    dim("│"),
                    { text: m.text },
                ]);
            }
        }
    }
    else if (mode === "count") {
        const counted = [];
        for (const row of content.split("\n")) {
            const [, file, n] = /^(.+):(\d+)$/.exec(row) ?? [];
            if (file !== undefined && n !== undefined)
                counted.push({ file: rel(file, cwd), n: Number(n) });
        }
        fileCount = counted.length;
        matches = counted.reduce((sum, c) => sum + c.n, 0);
        counted.forEach((c, i) => {
            rows.push([
                dim(i === counted.length - 1 ? "└─ " : "├─ "),
                { text: `${c.file}  ` },
                dim(String(c.n)),
            ]);
        });
    }
    else {
        files.forEach((f, i) => rows.push(branch(i === files.length - 1, f)));
    }
    const stats = joined([
        ...(matches === null ? [] : [plural(matches, "match", "matches")]),
        plural(fileCount, "file", "files"),
    ]);
    return {
        ...base,
        stats,
        sections: rows.length ? [{ rows, keep: "head" }] : [],
    };
}
export function glob(call, cwd) {
    const pattern = text(call.input, "pattern") ?? "";
    const base = {
        framed: false,
        title: [accent("Find:"), { text: ` "${pattern}"` }],
        intent: pattern,
    };
    const out = call.output;
    if (typeof out === "string")
        return { ...base, stats: [], sections: errorSection(out) };
    if (out === undefined)
        return { ...base, stats: [], sections: [] };
    const files = strings(field(out, "filenames")).map((f) => rel(f, cwd));
    return {
        ...base,
        stats: [dim(plural(files.length, "hit", "hits"))],
        sections: files.length
            ? [{ rows: files.map((f) => [{ text: f }]), keep: "head" }]
            : [],
    };
}
