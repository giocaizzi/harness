export const TTL_MS = { "5m": 300_000, "1h": 3_600_000 };
export function clock(ms) {
    return `${String(Math.floor(ms / 60_000))}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;
}
export const BLOCKS = "▁▂▃▄▅▆▇█";
// Nerd Font icons (BMP private use, so a Raster could take them too), checked present in JetBrainsMono Nerd Font,
// which chezmoi installs and sets in Ghostty, VS Code and Windows Terminal. Each is drawn followed by a space:
// Ghostty then draws the icon at full size instead of squeezing it into one cell.
// One icon per part, the same in the status line and the band: every part is drawn `[icon value]`.
export const ICON = {
    branch: "\ue725", // nf-dev-git_branch
    session: "\uf02b", // nf-fa-tag
    path: "\uf07c", // nf-fa-folder_open
    model: "\uf2db", // nf-fa-microchip
    cost: "\uf155", // nf-fa-usd
    pr: "\uf407", // nf-oct-git_pull_request
    merged: "\uf419", // nf-oct-git_merge
    pending: "\uf252", // nf-fa-hourglass_half
    sync: "\uf47f", // nf-oct-git_compare (ahead and behind)
    changes: "\uf448", // nf-oct-pencil
    agents: "\uf0c0", // nf-fa-users
    forecast: "\uf244", // nf-fa-battery_empty
    cache: "\uf472", // nf-oct-database
    ttl: "\uf520", // nf-oct-stopwatch
    trend: "\uf201", // nf-fa-line_chart
    hint: "\uf071", // nf-fa-warning
};
// A weather icon for how full the context is: sunny, cloudy, showers, thunderstorm, lightning (nf-weather-*).
export function glyph(ctx) {
    if (ctx == null)
        return "";
    if (ctx < 25)
        return "\ue30d";
    if (ctx < 50)
        return "\ue302";
    if (ctx < 75)
        return "\ue319";
    if (ctx < 90)
        return "\ue31d";
    return "\ue315";
}
// A battery for how much of a rate-limit window is left (nf-fa-battery_0..4, full to empty as `used` rises).
export function battery(used) {
    return String.fromCharCode(0xf244 - Math.min(4, Math.max(0, Math.round((100 - used) / 25))));
}
// The spinner's word while a tool runs: a Nerd Font icon and a verb, null for a tool with no personality.
export const ACTIVITY = {
    Bash: ["\uf489", "Running"],
    Read: ["\uf4a5", "Reading"],
    Grep: ["\uf422", "Searching"],
    Glob: ["\uf422", "Searching"],
    Edit: ["\uf448", "Editing"],
    Write: ["\uf448", "Editing"],
    NotebookEdit: ["\uf448", "Editing"],
    WebFetch: ["\uf0ac", "Browsing"],
    WebSearch: ["\uf0ac", "Browsing"],
    Agent: ["\uf0c0", "Delegating"],
};
export function activityLabel(tool) {
    if (tool === undefined || tool === null)
        return null;
    const a = ACTIVITY[tool] ?? (tool.startsWith("mcp__") ? ["\uf1e6", "Calling"] : null);
    return a ? `${a[0]} ${a[1]}` : null;
}
// Human-friendly token count: 120, 4.2k, 180k, 1.2M.
export function tokens(n) {
    if (n == null)
        return "0";
    if (n >= 1e6)
        return `${(n / 1e6).toFixed(1)}M`;
    if (n >= 1000)
        return `${(n / 1000).toFixed(1)}k`;
    return String(n);
}
// Human-friendly duration: 42s, 3m12s, 1h04m.
export function duration(ms) {
    if (ms < 1000)
        return `${String(Math.round(ms))}ms`;
    if (ms < 60_000)
        return `${(ms / 1000).toFixed(1)}s`;
    return `${String(Math.floor(ms / 60_000))}m ${String(Math.round((ms % 60_000) / 1000))}s`;
}
export function footerText(t) {
    const u = t.usage;
    const input = u.input_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens;
    const hit = input
        ? Math.round((100 * u.cache_read_input_tokens) / input)
        : null;
    return [
        `↑${tokens(input)}`,
        `↓${tokens(u.output_tokens)}`,
        hit == null ? null : `↺${String(hit)}%`,
        t.cost == null ? null : `$${t.cost.toFixed(2)}`,
    ]
        .filter((x) => x !== null)
        .join(" ");
}
export function editStat(tool, input) {
    const lines = (x) => typeof x === "string" && x ? x.split("\n").length : 0;
    if (tool === "Write")
        return `+${String(lines(input?.content))}`;
    const rawEdits = tool === "Edit"
        ? [input ?? {}]
        : tool === "MultiEdit" && Array.isArray(input?.edits)
            ? input.edits
            : null;
    if (!rawEdits)
        return null;
    const added = rawEdits.reduce((n, x) => n + lines(typeof x.new_string === "string" ? x.new_string : ""), 0);
    const removed = rawEdits.reduce((n, x) => n + lines(typeof x.old_string === "string" ? x.old_string : ""), 0);
    return `+${String(added)} -${String(removed)}`;
}
export function fullAt(samples, resetsAt) {
    let s = samples.filter((x) => x.pct != null);
    let drop = -1;
    for (let i = s.length - 1; i > 0; i--) {
        const curr = s[i]?.pct;
        const prev = s[i - 1]?.pct;
        if (curr != null && prev != null && curr < prev) {
            drop = i;
            break;
        }
    }
    if (drop > 0)
        s = s.slice(drop);
    if (s.length < 2)
        return null;
    const a = s[0];
    const b = s.at(-1);
    if (!a || !b || a.pct == null || b.pct == null)
        return null;
    const rate = (b.pct - a.pct) / (b.at - a.at);
    if (!(rate > 0) || b.pct >= 100)
        return null;
    const at = b.at + (100 - b.pct) / rate;
    return resetsAt != null && at >= resetsAt ? null : at;
}
export function when(ms, now = Date.now()) {
    const d = new Date(ms);
    const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    return new Date(now).toDateString() === d.toDateString()
        ? hm
        : `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getDay()] ?? ""} ${hm}`;
}
