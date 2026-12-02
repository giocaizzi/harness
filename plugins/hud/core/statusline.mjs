import { ICON, glyph, battery, tokens } from "./format/display.mjs";
const rgb = (hex) => `\x1b[38;2;${String((hex >> 16) & 255)};${String((hex >> 8) & 255)};${String(hex & 255)}m`;
const C = {
    blue: rgb(0x89b4fa),
    pink: rgb(0xcba6f7),
    white: rgb(0xcdd6f4),
    red: rgb(0xf38ba8),
    yellow: rgb(0xf9e2af),
    grey: rgb(0x6c7086),
};
const RESET = "\x1b[0m";
const paint = (color, text) => `${color}${text}${RESET}`;
const tone = (pct) => pct >= 80 ? C.red : pct >= 50 ? C.yellow : C.blue;
export function remaining(resetsAt, now) {
    const s = resetsAt - now;
    if (s <= 0)
        return "now";
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    return d
        ? `${String(d)}d${String(h)}h`
        : h
            ? `${String(h)}h${String(m)}m`
            : `${String(m)}m`;
}
export function claudeStatusline(status, facts) {
    const cwd = status.workspace?.current_dir ?? status.cwd;
    const path = cwd
        ? facts.home && cwd.startsWith(facts.home)
            ? `~${cwd.slice(facts.home.length)}`
            : cwd
        : "~";
    const part = (icon, value, color) => `${paint(C.grey, "[")}${paint(color, `${icon} ${value}`)}${paint(C.grey, "]")}`;
    const line1 = [];
    if (status.session_name)
        line1.push(part(ICON.session ?? "", status.session_name, C.blue));
    if (status.model?.display_name) {
        const effort = status.effort?.level;
        line1.push(part(ICON.model ?? "", `${status.model.display_name}${effort ? ` · ${effort}` : ""}`, C.white));
    }
    const ctx = status.context_window?.used_percentage;
    if (ctx != null)
        line1.push(part(glyph(ctx), `${String(Math.trunc(ctx))}%`, tone(ctx)));
    const windows = [
        ["5h", status.rate_limits?.five_hour],
        ["7d", status.rate_limits?.seven_day],
    ];
    for (const [label, w] of windows) {
        if (w?.used_percentage == null)
            continue;
        const pct = Math.trunc(w.used_percentage);
        line1.push(part(battery(pct), `${label} ${String(pct)}%${w.resets_at ? ` ${remaining(w.resets_at, facts.now)}` : ""}`, tone(pct)));
    }
    const line2 = [part(ICON.path ?? "", path, C.pink)];
    if (facts.git?.branch)
        line2.push(part(ICON.branch ?? "", `${facts.git.branch}${facts.git.dirty ? " *" : ""}`, C.red));
    const usd = status.cost?.total_cost_usd;
    if (usd != null)
        line1.push(part(ICON.cost ?? "", usd.toFixed(2), C.grey));
    return `${paint(C.blue, "┌")}${line1.join(" ")}\n${paint(C.blue, "└")}${line2.join(" ")}\n`;
}
export function modelName(id) {
    const m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?!\d)/.exec(id);
    if (!m)
        return id;
    const name = m[1] ?? "";
    const first = name.charAt(0).toUpperCase();
    const rest = name.slice(1);
    const major = m[2] ?? "";
    const minor = m[3] ? `.${m[3]}` : "";
    return `${first}${rest} ${major}${minor}`;
}
export function elapsed(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    return s < 60
        ? `${String(s)}s`
        : s < 3600
            ? `${String(Math.floor(s / 60))}m ${String(s % 60)}s`
            : `${String(Math.floor(s / 3600))}h ${String(Math.floor((s % 3600) / 60))}m`;
}
const SGR = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");
const visible = (text) => text.replace(SGR, "").length;
const STATUS_WORD = {
    completed: ["done", C.grey],
    failed: ["failed", C.red],
    killed: ["killed", C.red],
    waiting: ["waiting", C.yellow],
    idle: ["idle", C.grey],
    pending: ["pending", C.grey],
};
const firstLine = (text) => (text ?? "").split("\n", 1)[0] ?? "";
export function agentTask(info, tools) {
    const effort = info.effort ?? info.lastRequest?.effort;
    return {
        id: info.id,
        ...(info.name === undefined ? {} : { name: info.name }),
        agentType: info.type,
        ...(info.model === undefined ? {} : { model: info.model }),
        ...(effort === undefined ? {} : { effort }),
        status: info.status,
        startTime: info.startTime,
        tokenCount: info.tokenCount,
        label: firstLine(info.label) || firstLine(info.description),
        description: info.description,
        ...(info.cost === undefined ? {} : { cost: info.cost.usd }),
        ...(tools === undefined ? {} : { tools }),
    };
}
// One row's body: the name, the label, then the model, effort, state, time, tokens, tools and cost at the right.
export function subagentRow(task, opts) {
    const own = task.name ?? task.agentType ?? "";
    const name = own.padEnd((opts.nameWidth ?? own.length) + 2);
    const parts = [];
    if (task.model)
        parts.push([modelName(task.model), C.grey]);
    if (task.effort != null)
        parts.push([
            typeof task.effort === "number" ? tokens(task.effort) : task.effort,
            C.grey,
        ]);
    const word = task.status ? STATUS_WORD[task.status] : undefined;
    if (word)
        parts.push(word);
    if (task.status === "running" && task.startTime != null)
        parts.push([elapsed(opts.now - task.startTime), C.grey]);
    parts.push([`↓ ${tokens(task.tokenCount ?? 0)} tokens`, C.grey]);
    if (task.tools)
        parts.push([
            `${String(task.tools)} ${task.tools === 1 ? "tool" : "tools"}`,
            C.grey,
        ]);
    if (task.cost != null)
        parts.push([`$${task.cost.toFixed(2)}`, C.grey]);
    const right = parts
        .map(([text, color]) => paint(color, text))
        .join(paint(C.grey, " · "));
    const rightWidth = visible(right);
    let label = firstLine(task.label ?? task.description);
    if (opts.columns) {
        const room = opts.columns - name.length - rightWidth - 2;
        if (label.length > room)
            label = room > 1 ? `${label.slice(0, room - 1)}…` : "";
    }
    const gap = opts.columns
        ? Math.max(2, opts.columns - name.length - label.length - rightWidth)
        : 2;
    return `${name}${label}${" ".repeat(gap)}${right}`;
}
// What a settings status-line command would be handed, from what the mod reads.
export function statusInput(facts) {
    const input = {};
    if (facts.model)
        input.model = { display_name: modelName(facts.model) };
    if (facts.effort != null)
        input.effort = {
            level: typeof facts.effort === "number" ? tokens(facts.effort) : facts.effort,
        };
    if (facts.cwd)
        input.workspace = { current_dir: facts.cwd };
    const percent = facts.usage?.context?.percent;
    if (percent != null)
        input.context_window = { used_percentage: percent };
    const limits = {};
    for (const r of facts.usage?.rateLimits ?? []) {
        const reset = r.resetsAt ? Date.parse(r.resetsAt) : NaN;
        const window = {
            used_percentage: r.percentUsed,
            ...(Number.isNaN(reset) ? {} : { resets_at: Math.floor(reset / 1000) }),
        };
        if (r.kind === "five_hour")
            limits.five_hour = window;
        if (r.kind === "seven_day")
            limits.seven_day = window;
    }
    if (limits.five_hour ?? limits.seven_day)
        input.rate_limits = limits;
    const usd = facts.usage?.cost?.usd;
    if (usd != null)
        input.cost = { total_cost_usd: usd };
    return input;
}
