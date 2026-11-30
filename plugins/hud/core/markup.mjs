const [OPEN, SEP, CLOSE] = ["\uFDD0", "\uFDD1", "\uFDD2"];
export const MARK = new RegExp(`${OPEN}([^${SEP}]*)${SEP}([^${CLOSE}]*)${CLOSE}`, "g");
export const mark = (style, text, colour = true) => colour && text ? `${OPEN}${style}${SEP}${text}${CLOSE}` : text;
export const unmark = (text) => text.replace(MARK, "$2");
export const STYLE = {
    dim: { dimColor: true },
    name: { bold: true },
    line: { color: "#fab387" },
    sha: { color: "#f9e2af" },
    ok: { color: "success" },
    bad: { color: "error" },
    skip: { dimColor: true },
    open: { color: "success" },
    merged: { color: "merged" },
    completed: { color: "merged" },
    not_planned: { color: "inactive" },
    closed: { color: "error" },
    draft: { color: "inactive" },
    ref: { color: "permission" },
    issue: { color: "#a6e3a1" },
    pr: { color: "#cba6f7" },
    workitem: { color: "#89b4fa" },
    host: { color: "#89b4fa" },
    time: { color: "#94e2d5" },
    secret: { color: "warning" },
};
export const escapeMd = (s) => s.replace(/[\\`*_[\]]/g, "\\$&");
const unescape = (s) => s.replace(/\\([\\`*_{}[\]()#+\-.!|<>~])/g, "$1");
const LINK = /\[((?:\\.|[^\]\\\n])*)\]\(([^)\s]*)\)/;
const OTHER_SCHEME = /\]\((?!https?:|file:)[a-z][\w+.-]*:/i;
const INLINE = new RegExp(`${MARK.source}|${LINK.source}|(\`+)([^\`]+?)\\5|\\*\\*(.+?)\\*\\*|(?<![\\w*])\\*(?![\\s*])(.+?)(?<![\\s*])\\*(?![\\w*])`, "g");
const CODE = { color: "#b4befe" };
const PLAIN_LOOK = { code: CODE };
const tinted = (base, extra) => extra && base.color === undefined ? { ...base, ...extra } : base;
function spans(s, base = {}, href, out = [], look = PLAIN_LOOK) {
    let at = 0;
    const plain = (t) => {
        if (t)
            out.push({ text: unescape(t), props: base, href });
    };
    for (const m of s.matchAll(INLINE)) {
        const idx = m.index;
        plain(s.slice(at, idx));
        at = idx + m[0].length;
        const [, style, marked, label, linkUrl, , code, bold, italic] = m;
        if (style !== undefined && marked !== undefined) {
            out.push({
                text: unescape(marked),
                props: { ...base, ...STYLE[style] },
                href,
            });
        }
        else if (linkUrl !== undefined && label !== undefined) {
            spans(label, tinted(base, look.link), linkUrl, out, look);
        }
        else if (code !== undefined) {
            out.push({ text: code, props: look.code, href });
        }
        else if (bold !== undefined) {
            spans(bold, { ...tinted(base, look.strong), bold: true }, href, out, look);
        }
        else if (italic !== undefined) {
            spans(italic, { ...tinted(base, look.strong), italic: true }, href, out, look);
        }
    }
    plain(s.slice(at));
    return out;
}
const drawRun = (r, el, base) => r.props === base ? r.text : el.Text({ ...r.props, children: [r.text] });
function draw(rs, el, base = {}) {
    const out = [];
    for (let i = 0; i < rs.length; i++) {
        const curr = rs[i];
        if (!curr)
            continue;
        const { href } = curr;
        if (!href) {
            out.push(drawRun(curr, el, base));
            continue;
        }
        let j = i;
        while (j < rs.length && rs[j]?.href === href)
            j++;
        out.push(el.Link({
            href,
            children: rs.slice(i, j).map((r) => drawRun(r, el, base)),
        }));
        i = j - 1;
    }
    return out.length ? out : [""];
}
export const inline = (s, el, base = {}, look = PLAIN_LOOK) => draw(spans(s, base, undefined, [], look), el, base);
function row(line, el) {
    const h = /^ {0,3}#{1,6}\s+(.*)$/.exec(line);
    if (h?.[1])
        return el.Text({ bold: true, children: inline(h[1], el, { bold: true }) });
    const li = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (li?.[1] !== undefined && li[2] !== undefined && li[3] !== undefined)
        return el.Text({
            children: [
                `${li[1]}${/\d/.test(li[2]) ? li[2] : "-"} `,
                ...inline(li[3], el),
            ],
        });
    const q = /^\s*>\s?(.*)$/.exec(line);
    if (q?.[1] !== undefined)
        return el.Text({ dimColor: true, children: ["▎ ", ...inline(q[1], el)] });
    return el.Text({ children: inline(line, el) });
}
const WIDE = /[\u1100-\u115F\u2E80-\u303E\u3041-\u33FF\u3400-\u4DBF\u4E00-\u9FFF\uA000-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6\u{20000}-\u{3FFFD}]|\p{Emoji_Presentation}/u;
const ZERO = /[\p{Mn}\p{Me}\u200B-\u200F\u2060\uFE00-\uFE0E]/u;
export const cellWidth = (s) => {
    let w = 0;
    for (const ch of s)
        w += ch === "\uFE0F" ? 1 : ZERO.test(ch) ? 0 : WIDE.test(ch) ? 2 : 1;
    return w;
};
const split = (line) => line
    .trim()
    .replace(/^\|/, "")
    .replace(/(?<!\\)\|$/, "")
    .split(/(?<!\\)\|/)
    .map((c) => c.trim());
const SEPARATOR = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const cells = (line) => SEPARATOR.test(line) && line.includes("-") ? null : split(line);
const ALIGN = {
    left: "flex-start",
    center: "center",
    right: "flex-end",
};
const alignOf = (sep) => /^:-+:$/.test(sep) ? "center" : sep.endsWith("-:") ? "right" : "left";
function wrap(rs, width) {
    const resultLines = [[]];
    let used = 0;
    const put = (r, text) => {
        const curLine = resultLines[resultLines.length - 1];
        if (curLine)
            curLine.push({ ...r, text });
        used += cellWidth(text);
    };
    for (const r of rs) {
        const words = r.text.split(/(\s+)/);
        for (const w of words) {
            if (!w)
                continue;
            const wlen = cellWidth(w);
            if (/^\s+$/.test(w)) {
                if (used + wlen <= width)
                    put(r, w);
                else {
                    resultLines.push([]);
                    used = 0;
                }
                continue;
            }
            if (used && used + wlen > width) {
                resultLines.push([]);
                used = 0;
            }
            if (wlen <= width) {
                put(r, w);
                continue;
            }
            for (const ch of w) {
                const clen = cellWidth(ch);
                if (used + clen > width) {
                    resultLines.push([]);
                    used = 0;
                }
                put(r, ch);
            }
        }
    }
    return resultLines;
}
function table(lines, el, room) {
    const rows = lines.map(cells);
    const sep = lines.find((_l, i) => rows[i] === null);
    const body = rows.filter((r) => r !== null);
    const n = Math.max(0, ...body.map((r) => r.length));
    const aligns = sep ? split(sep).map(alignOf) : [];
    const content = rows.map((r, i) => r
        ? Array.from({ length: n }, (_, c) => spans(r[c] ?? "", i === 0 && rows[1] === null ? { bold: true } : {}))
        : null);
    const natural = (rs) => rs.reduce((width, run) => width + cellWidth(run.text), 0);
    const longest = (rs) => Math.max(1, ...rs.flatMap((run) => run.text.split(/\s+/).map(cellWidth)));
    const validContent = content.filter((r) => r !== null);
    const w = Array.from({ length: n }, (_, c) => Math.max(1, ...validContent.map((r) => natural(r[c] ?? []))));
    const floor = w.map((x, c) => Math.min(x, Math.max(3, Math.min(12, Math.max(...validContent.map((r) => longest(r[c] ?? [])))))));
    const avail = room ? room - (3 * n + 1) : Infinity;
    while (w.reduce((a, b) => a + b, 0) > avail) {
        const c = w.reduce((best, x, i) => x > (floor[i] ?? 0) && (best < 0 || x > (w[best] ?? 0)) ? i : best, -1);
        if (c < 0)
            break;
        const curW = w[c];
        if (curW !== undefined)
            w[c] = curW - 1;
    }
    const dim = (s) => el.Text({ dimColor: true, children: [s] });
    const rule = (l, m, right) => dim(l + w.map((x) => "─".repeat(x + 2)).join(m) + right);
    const out = [rule("┌", "┬", "┐")];
    for (const r of content) {
        if (!r) {
            out.push(rule("├", "┼", "┤"));
            continue;
        }
        const wrapped = r.map((rs, c) => wrap(rs, w[c] ?? 1));
        const height = Math.max(...wrapped.map((l) => l.length));
        for (let k = 0; k < height; k++) {
            const kids = [dim("│ ")];
            wrapped.forEach((ls, c) => {
                const line = ls[k] ?? [];
                kids.push(el.Box({
                    width: w[c],
                    flexShrink: 0,
                    justifyContent: ALIGN[aligns[c] ?? "left"],
                    children: [
                        el.Text({ wrap: "truncate-end", children: draw(line, el) }),
                    ],
                }));
                kids.push(dim(c < n - 1 ? " │ " : " │"));
            });
            out.push(el.Box({ flexDirection: "row", children: kids }));
        }
    }
    out.push(rule("└", "┴", "┘"));
    return out;
}
// A fence opens with 3+ backticks or tildes and closes with a run of the same character at least as long (CommonMark).
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const closes = (open, run, rest) => run.startsWith(open.slice(0, 1)) && run.length >= open.length && !rest.trim();
const isTable = (l) => /^\s*\|/.test(l);
const startsTable = (rawLines, i) => isTable(rawLines[i] ?? "") ||
    (/(?<!\\)\|/.test(rawLines[i] ?? "") &&
        SEPARATOR.test(rawLines[i + 1] ?? "") &&
        (rawLines[i + 1]?.includes("|") ?? false));
const own = (l) => l.includes(OPEN) || OTHER_SCHEME.test(l);
export function toTree(text, el, { first = false, columns = 0, look, } = {}) {
    if (!look && !text.includes(OPEN))
        return null;
    const rawLines = text.split("\n");
    const blocks = [];
    let md = [];
    const flush = () => {
        while (md.length && !md[0]?.trim())
            md.shift();
        const gap = md.length && !md[md.length - 1]?.trim();
        while (md.length && !md[md.length - 1]?.trim())
            md.pop();
        if (md.length)
            blocks.push(el.Markdown({ text: md.join("\n") }));
        if (gap)
            blocks.push(el.Text({ children: [" "] }));
        md = [];
    };
    let fence = null;
    let held = [];
    for (let i = 0; i < rawLines.length; i++) {
        const l = rawLines[i] ?? "";
        const m = FENCE.exec(l);
        const f = m?.[1];
        if (fence || f) {
            if (fence !== null) {
                if (f && closes(fence, f, m[2] ?? ""))
                    fence = null;
            }
            else if (f)
                fence = f;
            held.push(l);
            if (!fence) {
                if (look?.fence) {
                    flush();
                    const info = (held[0] ?? "")
                        .trim()
                        .replace(/^[`~]+/, "")
                        .trim();
                    const lang = (info.split(/\s+/)[0] ?? "").toLowerCase();
                    blocks.push(...look.fence(lang, held.slice(1, -1).join("\n")));
                }
                else
                    md.push(...held);
                held = [];
            }
            continue;
        }
        if (startsTable(rawLines, i)) {
            let j = i + 1;
            while (j < rawLines.length &&
                rawLines[j]?.trim() &&
                /(?<!\\)\|/.test(rawLines[j] ?? ""))
                j++;
            const t = rawLines.slice(i, j);
            if (t.some(own)) {
                flush();
                blocks.push(...table(t, el, columns ? columns - 2 : undefined));
            }
            else
                md.push(...t);
            i = j - 1;
            continue;
        }
        if (look) {
            flush();
            if (!l.trim()) {
                if (blocks.length)
                    blocks.push(el.Text({ children: [" "] }));
            }
            else
                blocks.push(look.row(l) ?? row(l, el));
            continue;
        }
        if (!own(l)) {
            if (!l.trim() && !md.length && blocks.length)
                blocks.push(el.Text({ children: [" "] }));
            else
                md.push(l);
            continue;
        }
        flush();
        blocks.push(row(l, el));
    }
    md.push(...held);
    flush();
    return el.Box({
        flexDirection: "row",
        children: [
            el.Text({ children: [first ? "⏺ " : "  "] }),
            el.Box({ flexDirection: "column", flexShrink: 1, children: blocks }),
        ],
    });
}
