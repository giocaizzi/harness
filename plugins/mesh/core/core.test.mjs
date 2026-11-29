import assert from "node:assert/strict";
import { test } from "node:test";
import { messageFileName, deriveSessionId, defaultName, isMessageFile, parseMessageName, } from "./ids.mjs";
import { isLive, parseEtime } from "./liveness.mjs";
import { admit, takeCount } from "./policy.mjs";
import { findSession, resolveTarget } from "./resolve.mjs";
import { isSafeId, parseEntry, parseMessage } from "./schema.mjs";
import { matchesTopic, topicFilter } from "./topic.mjs";
import { DEFAULT_LIMITS, } from "./types.mjs";
const entry = (over = {}) => ({
    version: 1,
    id: "claude-aaaa1111",
    name: "claude-app",
    harness: "claude",
    pid: 10,
    pidStartedAt: null,
    cwd: "/w/app",
    repo: "/w/app",
    worktree: "/w/app",
    branch: "main",
    startedAt: 1,
    updatedAt: 1,
    inbound: "accept",
    ...over,
});
const message = (over = {}) => ({
    version: 1,
    messageId: "m1",
    role: "agent",
    parts: [{ text: "hi" }],
    from: "omp-bbbb2222",
    to: "claude-aaaa1111",
    topic: "direct",
    sentAt: 5,
    ...over,
});
void test("ids: derived ids are stable, distinct per key and file-name safe", () => {
    const a = deriveSessionId("claude", "s1");
    assert.equal(a, deriveSessionId("claude", "s1"));
    assert.notEqual(a, deriveSessionId("claude", "s2"));
    assert.notEqual(a, deriveSessionId("codex", "s1"));
    assert.ok(isSafeId(a));
    for (const bad of [
        "../x",
        "a/b",
        "A",
        "",
        ".hidden",
        "a..b",
        "x".repeat(65),
    ]) {
        assert.equal(isSafeId(bad), false, bad);
    }
});
void test("ids: message names sort by time, round-trip sender and time, and refuse strays", () => {
    const early = messageFileName(5, "00ff", "omp-1");
    const late = messageFileName(1_700_000_000_000, "0001", "omp-1");
    assert.ok(early < late);
    assert.deepEqual(parseMessageName(late), {
        sentAt: 1_700_000_000_000,
        from: "omp-1",
    });
    for (const stray of [".tmp-1-abc", "x.json", "../../etc.json"]) {
        assert.equal(isMessageFile(stray), false, stray);
        assert.equal(parseMessageName(stray), null);
    }
    assert.equal(defaultName("omp", "/w/My App", "/w/My App/sub"), "omp-my-app");
    assert.equal(defaultName("omp", null, "/"), "omp");
});
void test("liveness: a dead pid is dead; a recycled pid (other start time) is dead; unknown facts trust the pid", () => {
    const e = { pidStartedAt: 1_000_000 };
    assert.equal(isLive(e, { alive: false, startedAt: null }), false);
    assert.equal(isLive(e, { alive: true, startedAt: 1_002_000 }), true);
    assert.equal(isLive(e, { alive: true, startedAt: 9_000_000 }), false);
    assert.equal(isLive(e, { alive: true, startedAt: null }), true);
    assert.equal(isLive({ pidStartedAt: null }, { alive: true, startedAt: 5 }), true);
    assert.equal(parseEtime("05:09"), 309);
    assert.equal(parseEtime("1-02:03:04"), 93784);
    assert.equal(parseEtime("garbage"), null);
});
void test("schema: an entry written before worktrees were recorded parses with worktree null; a non-string worktree is refused", () => {
    const old = { ...entry() };
    delete old.worktree;
    assert.equal("worktree" in old, false);
    const parsed = parseEntry(old);
    assert.deepEqual(parsed, { ok: true, value: entry({ worktree: null }) });
    assert.equal(parseEntry({ ...entry(), worktree: 3 }).ok, false);
    assert.equal(parseEntry({ ...entry(), worktree: null }).ok, true);
});
void test("topic: a worktree topic names one worktree; the repo topic spans them all", () => {
    const here = entry({ worktree: "/w/app" });
    const there = entry({ worktree: "/w/wt/feat" });
    assert.ok(matchesTopic(here, "worktree:/w/app"));
    assert.equal(matchesTopic(there, "worktree:/w/app"), false);
    assert.ok(matchesTopic(there, "repo:/w/app"));
    assert.equal(matchesTopic(entry({ worktree: null }), "worktree:/w/app"), false);
});
void test("schema: a valid entry and message parse; every malformed shape is refused with a reason", () => {
    assert.deepEqual(parseEntry(JSON.parse(JSON.stringify(entry()))), {
        ok: true,
        value: entry(),
    });
    assert.deepEqual(parseMessage(JSON.parse(JSON.stringify(message()))), {
        ok: true,
        value: message(),
    });
    const bad = [
        null,
        [],
        "x",
        {},
        { ...entry(), version: 2 },
        { ...entry(), id: "../x" },
        { ...entry(), pid: 0 },
        { ...entry(), pid: "1" },
        { ...entry(), inbound: "maybe" },
        { ...entry(), repo: 3 },
        { ...entry(), pidStartedAt: "x" },
        { ...entry(), updatedAt: NaN },
    ];
    for (const raw of bad)
        assert.equal(parseEntry(raw).ok, false, JSON.stringify(raw));
    const badMessages = [
        {},
        { ...message(), parts: [] },
        { ...message(), parts: [{}] },
        { ...message(), parts: "x" },
        { ...message(), from: "../x" },
        { ...message(), to: "bad id" },
        { ...message(), role: "user" },
        { ...message(), sentAt: "now" },
        { ...message(), version: 0 },
    ];
    for (const raw of badMessages)
        assert.equal(parseMessage(raw).ok, false, JSON.stringify(raw));
    assert.equal(parseMessage({ ...message(), to: "*" }).ok, true);
});
void test("topic: default is the sender's repo, --all the machine, an explicit topic wins; filters match derived topics", () => {
    const sender = { repo: "/w/app", cwd: "/w/app/sub" };
    assert.equal(topicFilter(sender, {}), "repo:/w/app");
    assert.equal(topicFilter({ repo: null, cwd: "/tmp/x" }, {}), "repo:/tmp/x");
    assert.equal(topicFilter(sender, { all: true, topic: "harness:omp" }), "*");
    assert.equal(topicFilter(sender, { topic: " harness:omp " }), "harness:omp");
    const peer = entry({ harness: "omp", branch: "feat" });
    assert.ok(matchesTopic(peer, "*"));
    assert.ok(matchesTopic(peer, "repo:/w/app"));
    assert.ok(matchesTopic(peer, "harness:omp"));
    assert.ok(matchesTopic(peer, "branch:feat"));
    assert.ok(matchesTopic(peer, "name:claude-app"));
    assert.equal(matchesTopic(peer, "repo:/w/other"), false);
    assert.equal(matchesTopic(entry({ repo: null, cwd: "/tmp/x" }), "repo:/tmp/x"), true);
});
void test("resolve: id, then name, then unique prefix; ties are ambiguous, never guessed", () => {
    const a = entry({ id: "omp-aaaa1111", name: "scout" });
    const b = entry({ id: "omp-aaaa2222", name: "worker" });
    const c = entry({ id: "pi-cccc3333", name: "worker" });
    const all = [a, b, c];
    assert.deepEqual(resolveTarget(all, "omp-aaaa1111"), {
        kind: "found",
        entry: a,
    });
    assert.deepEqual(resolveTarget(all, "SCOUT"), { kind: "found", entry: a });
    assert.deepEqual(resolveTarget(all, "pi-"), { kind: "found", entry: c });
    assert.equal(resolveTarget(all, "worker").kind, "ambiguous");
    assert.equal(resolveTarget(all, "omp-aaaa").kind, "ambiguous");
    assert.equal(resolveTarget(all, "om").kind, "none");
    assert.equal(resolveTarget([], "x").kind, "none");
});
void test("policy: size, rate and inbox caps; delivery budget always takes one message", () => {
    const limits = {
        ...DEFAULT_LIMITS,
        maxTextChars: 10,
        maxInbox: 3,
        maxPerSender: 2,
        rateWindowMs: 1000,
        maxDeliverMessages: 2,
        maxDeliverChars: 5,
    };
    const pending = [
        { from: "a", sentAt: 900 },
        { from: "a", sentAt: 950 },
        { from: "b", sentAt: 100 },
    ];
    assert.deepEqual(admit(limits, [], "a", "  ", 1000), {
        ok: false,
        reason: "empty",
    });
    assert.deepEqual(admit(limits, [], "a", "x".repeat(11), 1000), {
        ok: false,
        reason: "too-long",
    });
    assert.deepEqual(admit(limits, pending, "a", "hi", 1000), {
        ok: false,
        reason: "rate-limited",
    });
    assert.deepEqual(admit(limits, pending, "a", "hi", 2000), {
        ok: true,
        drop: 1,
    });
    assert.deepEqual(admit(limits, [], "a", "hi", 1000), { ok: true, drop: 0 });
    const long = { parts: [{ text: "123456" }] };
    assert.equal(takeCount(limits, [long, long]), 1);
    assert.equal(takeCount(limits, [
        { parts: [{ text: "a" }] },
        { parts: [{ text: "b" }] },
        { parts: [{ text: "c" }] },
    ]), 2);
    assert.equal(takeCount(limits, []), 0);
});
void test("findSession: a named session wins, else the nearest ancestor's; shared and outside callers are not guessed", () => {
    const a = entry({ id: "claude-a", name: "alpha", pid: 10 });
    const b = entry({ id: "omp-b", name: "beta", pid: 20 });
    const twin = entry({ id: "omp-t", name: "twin", pid: 20 });
    assert.deepEqual(findSession([a, b], { ancestors: [99, 20, 10], wanted: "alpha" }), { kind: "found", entry: a });
    assert.deepEqual(findSession([a, b], { ancestors: [99, 20, 10] }), {
        kind: "found",
        entry: b,
    });
    assert.deepEqual(findSession([a, b], { ancestors: [99, 10, 20] }), {
        kind: "found",
        entry: a,
    });
    assert.deepEqual(findSession([a, b], { ancestors: [99], wanted: "nope" }), {
        kind: "unknown",
        wanted: "nope",
    });
    assert.equal(findSession([a, b, twin], { ancestors: [20] }).kind, "shared");
    assert.deepEqual(findSession([a], { ancestors: [1, 2] }), {
        kind: "outside",
    });
    assert.equal(findSession([a], { ancestors: [10], wanted: "" }).kind, "found");
});
