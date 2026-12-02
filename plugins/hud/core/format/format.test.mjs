import { test } from "node:test";
import assert from "node:assert/strict";
import { activityLabel, battery, duration, editStat, footerText, fullAt, tokens, when, glyph, ICON, TTL_MS, } from "./display.mjs";
import { azurePr, forgeOf, githubPr, gitlabMr, repoState, } from "../forge/payloads.mjs";
import { forecast, sparkCells, sparkRange } from "./forecast.mjs";
const usage = (read, create, input) => ({
    cache_read_input_tokens: read,
    cache_creation_input_tokens: create,
    input_tokens: input,
});
void test("warm cache and roomy context: plain line with the TTL countdown", () => {
    const f = forecast({
        percent: 34.4,
        usage: usage(900, 50, 50),
        turns: 3,
        ttlMs: TTL_MS["5m"],
        sinceMs: 55_000,
    });
    assert.equal(f.text, "ctx 34% · cache 90% · ttl 4:05");
    assert.deepEqual(f.hints, []);
});
void test("full context and cold cache add hints after the first turn", () => {
    const f = forecast({ percent: 85, usage: usage(100, 800, 100), turns: 2 });
    assert.equal(f.text, "ctx 85% · cache 10% · compact soon · cache cold");
});
void test('turn one writes the cache: no false "cache cold"', () => {
    assert.deepEqual(forecast({ percent: 5, usage: usage(0, 900, 100), turns: 1 }).hints, []);
});
void test("past the TTL the cache is expired", () => {
    const f = forecast({
        usage: usage(900, 0, 100),
        turns: 4,
        ttlMs: TTL_MS["1h"],
        sinceMs: 3_600_000,
    });
    assert.equal(f.text, "cache 90% · cache expired");
});
void test("missing facts are left out", () => {
    assert.equal(forecast({ percent: undefined, usage: usage(1, 0, 0), turns: 2 }).text, "cache 100%");
    assert.equal(forecast({ percent: 10, usage: undefined, ttlMs: TTL_MS["5m"], sinceMs: 0 })
        .text, "ctx 10%");
    assert.equal(forecast({}).text, "");
});
void test("showCtx false leaves the context out; segments carry the tone", () => {
    const f = forecast({
        percent: 85,
        usage: usage(100, 800, 100),
        turns: 2,
        showCtx: false,
    });
    assert.equal(f.text, "cache 10% · compact soon · cache cold");
    assert.deepEqual(f.segments.map((x) => x.tone), ["bad", "warn", "bad"]);
});
void test("glyph by context fullness", () => {
    assert.deepEqual([10, 30, 60, 80, 95].map(glyph), [
        "\ue30d",
        "\ue302",
        "\ue319",
        "\ue31d",
        "\ue315",
    ]);
    assert.equal(glyph(null), "");
});
void test("sparkCells: one column per value, the bar filling the rows from the bottom", () => {
    const cells = sparkCells([100, 0], 2);
    assert.equal(cells.length, 2 * 2 * 3);
    assert.equal(cells[0], 0x2588); // top row, full value: full block
    assert.equal(cells[3], 32); // top row, empty value: space
    assert.equal(cells[6], 0x2588); // bottom row, full value
    assert.equal(sparkCells([50], 1)[0], 0x2584); // half of one row: ▄
});
void test("sparkline range: the history's spread, at least 10 points; the lowest bar still shows", () => {
    assert.deepEqual(sparkRange([13, 20, 34]), [11, 34]);
    assert.deepEqual(sparkRange([30, 31]), [28, 38]);
    const [lo, hi] = sparkRange([13, 34]);
    assert.equal(sparkCells([13, 34], 1, lo, hi)[0], 0x2581); // lowest: ▁, not a blank
    assert.equal(sparkCells([13, 34], 1, lo, hi)[3], 0x2588); // highest: █
});
void test("battery: full when unused, empty when spent", () => {
    assert.deepEqual([0, 30, 50, 75, 100].map(battery), [
        "\uf240",
        "\uf241",
        "\uf242",
        "\uf243",
        "\uf244",
    ]);
});
const plain = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");
void test("Claude status line: two lines of `[icon value]` parts", async () => {
    const { claudeStatusline } = await import("../statusline.mjs");
    const status = {
        workspace: { current_dir: "/Users/me/code/app" },
        model: { display_name: "Sonnet 5.5" },
        context_window: { used_percentage: 41.7 },
        rate_limits: {
            five_hour: {
                used_percentage: 62.2,
                resets_at: 1000 + 2 * 3600 + 15 * 60,
            },
            seven_day: { used_percentage: 5, resets_at: 1000 + 3 * 86400 + 4 * 3600 },
        },
        cost: { total_cost_usd: 1.8449 },
    };
    const facts = {
        git: { branch: "main", dirty: true },
        now: 1000,
        home: "/Users/me",
    };
    const [m, p, b, co] = [
        ICON.model ?? "",
        ICON.path ?? "",
        ICON.branch ?? "",
        ICON.cost ?? "",
    ];
    const usage = `[${glyph(41.7)} 41%] [${battery(62)} 5h 62% 2h15m] [${battery(5)} 7d 5% 3d4h] [${co} 1.84]`;
    assert.equal(plain(claudeStatusline({ ...status, effort: { level: "high" } }, facts)), `┌[${m} Sonnet 5.5 · high] ${usage}\n└[${p} ~/code/app] [${b} main *]\n`);
    const bare = status;
    assert.equal(plain(claudeStatusline(bare, {
        ...facts,
        git: { branch: "dev", dirty: false },
    })), `┌[${m} Sonnet 5.5] ${usage}\n└[${p} ~/code/app] [${b} dev]\n`);
    assert.equal(plain(claudeStatusline({}, { now: 0 })), `┌\n└[${p} ~]\n`);
});
void test("modelName and elapsed read ids and durations", async () => {
    const { elapsed, modelName } = await import("../statusline.mjs");
    assert.equal(modelName("claude-opus-5-5"), "Opus 5.5");
    assert.equal(modelName("claude-haiku-4-5-20251001"), "Haiku 4.5");
    assert.equal(modelName("gpt-x"), "gpt-x");
    assert.deepEqual([34_900, 229_000, 4_320_000].map(elapsed), [
        "34s",
        "3m 49s",
        "1h 12m",
    ]);
});
void test("subagentRow aligns the name, label and right side to the columns", async () => {
    const { subagentRow } = await import("../statusline.mjs");
    const running = {
        id: "a",
        name: "ticket-103",
        agentType: "general-purpose",
        status: "running",
        label: "Ticket-run #103\nsecond line",
        startTime: 1000,
        model: "claude-sonnet-5-5",
        effort: "high",
        tokenCount: 286_100,
    };
    const done = {
        id: "b",
        agentType: "Explore",
        status: "completed",
        label: "Find the status line config and its tests",
        startTime: 0,
        tokenCount: 40_800,
    };
    const opts = { now: 230_000, columns: 80, nameWidth: 10 };
    const a = plain(subagentRow(running, opts));
    const b = plain(subagentRow(done, opts));
    assert.equal(a, `ticket-103  Ticket-run #103${" ".repeat(9)}Sonnet 5.5 · high · 3m 49s · ↓ 286.1k tokens`);
    assert.equal(b, `Explore     Find the status line config and its tests${" ".repeat(6)}done · ↓ 40.8k tokens`);
    assert.equal(a.length, 80);
    assert.equal(b.length, 80);
    // The name column defaults to the row's own name; no columns: a gap of two.
    assert.equal(plain(subagentRow(done, { now: 0 })), "Explore  Find the status line config and its tests  done · ↓ 40.8k tokens");
    // A label too long for the room is cut with an ellipsis.
    const cut = plain(subagentRow(done, { now: 0, columns: 40 }));
    assert.equal(cut.length, 40);
    assert.match(cut, /^Explore {2}Find th…/);
    assert.match(cut, / {2}done · ↓ 40\.8k tokens$/);
});
void test("subagentRow says the state, tools and cost, and shows the effort a request carried", async () => {
    const { subagentRow } = await import("../statusline.mjs");
    const base = { agentType: "scout", label: "x", tokenCount: 10 };
    const row = (extra) => plain(subagentRow({ ...base, ...extra }, { now: 5000 }));
    assert.equal(row({ status: "running", startTime: 2000 }), "scout  x  3s · ↓ 10 tokens");
    assert.equal(row({ status: "idle", cost: 0.004 }), "scout  x  idle · ↓ 10 tokens");
    assert.equal(row({ status: "idle", cost: 0.005 }), "scout  x  idle · ↓ 10 tokens · $0.01");
    assert.equal(row({ status: "waiting" }), "scout  x  waiting · ↓ 10 tokens");
    assert.equal(row({ status: "failed" }), "scout  x  failed · ↓ 10 tokens");
    assert.equal(row({ status: "killed" }), "scout  x  killed · ↓ 10 tokens");
    assert.equal(row({ status: "idle" }), "scout  x  idle · ↓ 10 tokens");
    assert.equal(row({ status: "pending" }), "scout  x  pending · ↓ 10 tokens");
    assert.equal(row({ status: "completed", tools: 12, cost: 0.456 }), "scout  x  done · ↓ 10 tokens · 12 tools · $0.46");
    assert.equal(row({ tools: 0 }), "scout  x  ↓ 10 tokens");
    assert.equal(row({ effort: 32_000 }), "scout  x  32.0k · ↓ 10 tokens");
    // The status words are coloured: red for a failure, yellow for a wait.
    const raw = subagentRow({ ...base, status: "failed" }, { now: 0 });
    assert.ok(raw.includes("\x1b[38;2;243;139;168mfailed"));
});
void test("agentTask reads an agent as a row item", async () => {
    const { agentTask } = await import("../statusline.mjs");
    const info = {
        id: "a1",
        type: "scout",
        status: "running",
        label: "Reading\nmore",
        description: "find the bug",
        startTime: 7,
        model: "claude-haiku-4-5",
        tokenCount: 99,
        lastRequest: { effort: "medium" },
        cost: { usd: 0.5 },
    };
    assert.deepEqual(agentTask(info, 3), {
        id: "a1",
        agentType: "scout",
        model: "claude-haiku-4-5",
        effort: "medium",
        status: "running",
        startTime: 7,
        tokenCount: 99,
        label: "Reading",
        description: "find the bug",
        cost: 0.5,
        tools: 3,
    });
    const bare = agentTask({
        ...info,
        name: "n",
        label: "",
        effort: 8000,
        lastRequest: undefined,
        cost: undefined,
    });
    assert.equal(bare.name, "n");
    assert.equal(bare.label, "find the bug");
    assert.equal(bare.effort, 8000);
    assert.ok(!("cost" in bare) && !("tools" in bare));
});
void test("statusInput maps the session's facts, converting an ISO reset to epoch seconds", async () => {
    const { statusInput } = await import("../statusline.mjs");
    assert.deepEqual(statusInput({}), {});
    const input = statusInput({
        model: "claude-opus-5-5",
        effort: 32_000,
        cwd: "/r",
        usage: {
            context: { percent: 41.5 },
            rateLimits: [
                {
                    kind: "five_hour",
                    percentUsed: 30,
                    resetsAt: "2030-01-01T00:00:00Z",
                },
                { kind: "seven_day", percentUsed: 5, resetsAt: "nonsense" },
                { kind: "other", percentUsed: 9 },
            ],
            cost: { usd: 1.234 },
        },
    });
    assert.deepEqual(input, {
        model: { display_name: "Opus 5.5" },
        effort: { level: "32.0k" },
        workspace: { current_dir: "/r" },
        context_window: { used_percentage: 41.5 },
        rate_limits: {
            five_hour: { used_percentage: 30, resets_at: 1_893_456_000 },
            seven_day: { used_percentage: 5 },
        },
        cost: { total_cost_usd: 1.234 },
    });
    assert.equal(statusInput({ effort: "high" }).effort?.level, "high");
});
void test("a statusInput feeds claudeStatusline end to end", async () => {
    const { claudeStatusline, statusInput } = await import("../statusline.mjs");
    const now = 1_893_456_000 - 3 * 3600;
    const out = plain(claudeStatusline(statusInput({
        model: "claude-opus-5-5",
        effort: "high",
        cwd: "/home/u/r",
        usage: {
            context: { percent: 41 },
            rateLimits: [
                {
                    kind: "five_hour",
                    percentUsed: 30,
                    resetsAt: "2030-01-01T00:00:00Z",
                },
            ],
            cost: { usd: 2 },
        },
    }), { now, home: "/home/u", git: { branch: "main", dirty: true } }));
    assert.match(out, /Opus 5\.5 · high/);
    assert.match(out, /41%/);
    assert.match(out, /5h 30% 3h0m/);
    assert.match(out, /2\.00\]/);
    assert.match(out, /~\/r\]/);
    assert.match(out, /main \*/);
});
void test("spinner activity: an icon and a verb per tool, nothing for the rest", () => {
    assert.equal(activityLabel("Bash"), "\uf489 Running");
    assert.equal(activityLabel("Grep"), "\uf422 Searching");
    assert.equal(activityLabel("mcp__x__y"), "\uf1e6 Calling");
    assert.equal(activityLabel("TodoWrite"), null);
    assert.equal(activityLabel(null), null);
});
void test("forges: the remote names one, and each CLI's answer reads as the same PR", () => {
    assert.equal(forgeOf("git@github.com:o/r.git"), "github");
    assert.equal(forgeOf("https://dev.azure.com/org/proj/_git/r"), "azure");
    assert.equal(forgeOf("https://org.visualstudio.com/proj/_git/r"), "azure");
    assert.equal(forgeOf("git@gitlab.example.com:g/r.git"), "gitlab");
    assert.equal(forgeOf("https://example.com/r.git"), null);
    const run = (conclusion, status = "COMPLETED") => ({
        conclusion: conclusion ?? undefined,
        status,
    });
    assert.deepEqual(githubPr({
        number: 7,
        url: "u",
        state: "OPEN",
        statusCheckRollup: [
            run("SUCCESS"),
            run(null, "IN_PROGRESS"),
            run("FAILURE"),
            { state: "PENDING" },
        ],
    }), {
        number: 7,
        url: "u",
        state: "open",
        checks: ["pass", "pending", "fail", "pending"],
    });
    assert.deepEqual(gitlabMr({
        iid: 4,
        web_url: "w",
        state: "merged",
        head_pipeline: { status: "running" },
    }), { number: 4, url: "w", state: "merged", checks: ["pending"] });
    assert.deepEqual(gitlabMr({ iid: 4, web_url: "w", state: "opened", head_pipeline: null })
        ?.checks, []);
    assert.deepEqual(azurePr([
        {
            pullRequestId: 9,
            status: "active",
            repository: { webUrl: "https://dev.azure.com/o/p/_git/r" },
        },
    ], [{ status: "approved" }, { status: "rejected" }, { status: "running" }]), {
        number: 9,
        url: "https://dev.azure.com/o/p/_git/r/pullrequest/9",
        state: "open",
        checks: ["pass", "fail", "pending"],
    });
    assert.equal(azurePr([], []), null);
    assert.equal(githubPr(null), null);
});
void test("repoState: the PR and its checks, unpushed work and uncommitted changes", () => {
    const pr = (checks, state = "open") => ({
        number: 7,
        url: null,
        state,
        checks,
    });
    assert.deepEqual(repoState(pr(["pass", "pass"]), "0\t2"), {
        pr: {
            number: 7,
            url: null,
            state: "open",
            ci: "pass",
            passed: 2,
            total: 2,
        },
        ahead: 2,
        behind: 0,
        changes: { files: 0, added: 0, removed: 0, untracked: 0 },
    });
    assert.equal(repoState(pr(["pass", "fail"]), null).pr?.ci, "fail");
    assert.equal(repoState(pr(["pending", "pass"]), null).pr?.ci, "pending");
    assert.equal(repoState(pr([]), null).pr?.ci, null);
    assert.equal(repoState(pr([], "merged"), null).pr?.state, "merged");
    assert.equal(repoState(null, "3\t0").behind, 3);
    assert.deepEqual(repoState(null, null, " 3 files changed, 120 insertions(+), 30 deletions(-)\n", "?? a\n?? b\n M c\n").changes, { files: 3, added: 120, removed: 30, untracked: 2 });
    assert.deepEqual(repoState(null, null, " 1 file changed, 1 insertion(+)\n", "").changes, { files: 1, added: 1, removed: 0, untracked: 0 });
});
void test("footer text, durations and token counts", () => {
    assert.equal(footerText({
        usage: {
            input_tokens: 100,
            cache_read_input_tokens: 9000,
            cache_creation_input_tokens: 900,
            output_tokens: 1200,
        },
        cost: 0.041,
    }), "↑10.0k ↓1.2k ↺90% $0.04");
    assert.equal(footerText({
        usage: {
            input_tokens: 0,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 0,
            output_tokens: 5,
        },
        cost: null,
    }), "↑0 ↓5");
    assert.deepEqual([850, 4200, 64_000].map(duration), [
        "850ms",
        "4.2s",
        "1m 4s",
    ]);
    assert.deepEqual([950, 12_300, 1_200_000].map(tokens), [
        "950",
        "12.3k",
        "1.2M",
    ]);
});
void test("editStat: lines an edit adds and removes", () => {
    assert.equal(editStat("Edit", { old_string: "a\nb", new_string: "a\nb\nc" }), "+3 -2");
    assert.equal(editStat("MultiEdit", {
        edits: [
            { old_string: "a", new_string: "b\nc" },
            { old_string: "d", new_string: "" },
        ],
    }), "+2 -2");
    assert.equal(editStat("Write", { content: "x\ny" }), "+2");
    assert.equal(editStat("Bash", { command: "ls" }), null);
});
void test("fullAt: the pace of the samples since the last reset, only when it beats the reset", () => {
    const h = 3_600_000;
    // 10% an hour from 50% at t=0 to 60% at 1h: full at 5h.
    assert.equal(fullAt([
        { at: 0, pct: 50 },
        { at: h, pct: 60 },
    ], 10 * h), 5 * h);
    assert.equal(fullAt([
        { at: 0, pct: 50 },
        { at: h, pct: 60 },
    ], 2 * h), null); // resets first
    assert.equal(fullAt([
        { at: 0, pct: 90 },
        { at: h, pct: 5 },
        { at: 2 * h, pct: 15 },
    ], 100 * h), 2 * h + 8.5 * h); // after a reset
    assert.equal(fullAt([
        { at: 0, pct: 50 },
        { at: h, pct: 50 },
    ], null), null); // no pace
    assert.equal(fullAt([{ at: 0, pct: 50 }], null), null);
});
void test("when: the time today, the weekday and time later", () => {
    const now = new Date(2026, 9, 13, 10, 0).getTime();
    assert.equal(when(new Date(2026, 9, 13, 16, 40).getTime(), now), "16:40");
    assert.equal(when(new Date(2026, 9, 15, 9, 5).getTime(), now), "Thu 09:05");
});
