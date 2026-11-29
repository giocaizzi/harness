import assert from "node:assert/strict";
import { test } from "node:test";
import { enroll, rig, T0 } from "./testkit.mjs";
void test("register: a default name from harness and repo, a clash gets a suffix, a refresh keeps the rename and the mode", () => {
    const r = rig();
    const a = enroll(r, { id: "claude-a", harness: "claude" });
    const b = enroll(r, { id: "claude-b", harness: "claude" });
    assert.equal(a.name, "claude-app");
    assert.equal(b.name, "claude-app-2");
    r.mesh.rename("claude-a", "boss");
    r.mesh.setInbound("claude-a", "hold");
    r.clock.now += 5000;
    const again = enroll(r, { id: "claude-a", branch: "feat" });
    assert.deepEqual([again.name, again.inbound, again.branch, again.startedAt, again.updatedAt], ["boss", "hold", "feat", T0, T0 + 5000]);
    r.cleanup();
});
void test("rename validates the name and refuses a taken one", () => {
    const r = rig();
    enroll(r, { id: "claude-a" });
    enroll(r, { id: "claude-b" });
    assert.equal(r.mesh.rename("claude-a", "Bad Name").ok, false);
    assert.equal(r.mesh.rename("claude-a", "ok-name").ok, true);
    assert.deepEqual(r.mesh.rename("claude-b", "ok-name"), {
        ok: false,
        reason: "the name ok-name is taken",
    });
    assert.equal(r.mesh.rename("ghost-1", "x").ok, false);
    r.cleanup();
});
void test("a crashed session (dead pid) disappears at the next read; a recycled pid does too", () => {
    const r = rig();
    const a = enroll(r, { id: "claude-a", pid: 11, pidStartedAt: 1_000_000 });
    enroll(r, { id: "claude-b", pid: 12 });
    assert.deepEqual(r.mesh.live().map((e) => e.id), ["claude-a", "claude-b"]);
    r.procs.delete(12); // killed
    assert.deepEqual(r.mesh.live().map((e) => e.id), ["claude-a"]);
    r.procs.set(11, 9_000_000); // pid 11 now belongs to another process
    assert.deepEqual(r.mesh.live(), []);
    assert.equal(r.store.readEntry(a.id), null);
    r.cleanup();
});
void test("send by id, name and prefix; self, unknown and ambiguous targets are refused", () => {
    const r = rig();
    enroll(r, { id: "claude-a" });
    enroll(r, {
        id: "omp-b",
        harness: "omp",
        repo: "/work/lib",
        cwd: "/work/lib",
    });
    enroll(r, {
        id: "omp-c",
        harness: "omp",
        repo: "/work/lib",
        cwd: "/work/lib",
    });
    assert.equal(r.mesh.send("claude-a", "omp-b", "hello").ok, true);
    assert.equal(r.mesh.send("claude-a", "omp-lib-2", "hello").ok, true);
    assert.equal(!r.mesh.send("claude-a", "claude-a", "me").ok && "self", "self");
    assert.deepEqual(r.mesh.send("claude-a", "nobody", "x"), {
        ok: false,
        reason: "no-target",
    });
    const amb = r.mesh.send("claude-a", "omp-", "x");
    assert.equal(!amb.ok && amb.reason, "ambiguous");
    assert.deepEqual(r.mesh.send("ghost", "omp-b", "x"), {
        ok: false,
        reason: "no-sender",
    });
    assert.equal(r.mesh.send("claude-a", "omp-b", "  ").ok, false);
    r.cleanup();
});
void test("refuse drops sends and broadcasts; hold keeps mail and reports a count on a prompt only", () => {
    const r = rig();
    enroll(r, { id: "claude-a" });
    enroll(r, { id: "omp-b", harness: "omp" });
    r.mesh.setInbound("omp-b", "refuse");
    assert.deepEqual(r.mesh.send("claude-a", "omp-b", "x"), {
        ok: false,
        reason: "refused",
    });
    assert.equal(r.mesh.receive("omp-b", "prompt").text, "");
    r.mesh.setInbound("omp-b", "hold");
    r.mesh.send("claude-a", "omp-b", "held text");
    r.clock.now += 1;
    r.mesh.send("claude-a", "omp-b", "held two");
    assert.match(r.mesh.receive("omp-b", "prompt").text, /2 messages are held/);
    assert.equal(r.mesh.receive("omp-b", "tool").text, "", "hold says nothing mid-turn");
    assert.equal(r.store.pending("omp-b").length, 2, "and keeps the mail");
    const read = r.mesh.receive("omp-b", "read");
    assert.equal(read.count, 2);
    assert.match(read.text, /held text/);
    assert.equal(r.store.pending("omp-b").length, 0);
    r.cleanup();
});
void test("broadcast fans out to the repo by default, --all to the machine, a topic to its match; skips are reported", () => {
    const r = rig();
    enroll(r, { id: "claude-a" });
    enroll(r, { id: "omp-b", harness: "omp" });
    enroll(r, {
        id: "pi-c",
        harness: "pi",
        repo: "/work/other",
        cwd: "/work/other",
    });
    enroll(r, {
        id: "codex-d",
        harness: "codex",
        repo: "/work/other",
        cwd: "/work/other",
        branch: "feat",
    });
    const repo = r.mesh.broadcast("claude-a", "to repo");
    assert.ok("sent" in repo);
    assert.deepEqual(repo.sent.map((p) => p.id), ["omp-b"]);
    const all = r.mesh.broadcast("claude-a", "to all", { all: true });
    assert.ok("sent" in all);
    assert.deepEqual(all.sent.map((p) => p.id), ["codex-d", "omp-b", "pi-c"]);
    r.mesh.setInbound("pi-c", "refuse");
    const topic = r.mesh.broadcast("claude-a", "to branch", {
        topic: "branch:feat",
    });
    assert.ok("sent" in topic);
    assert.deepEqual(topic.sent.map((p) => p.id), ["codex-d"]);
    const refused = r.mesh.broadcast("claude-a", "to pi", {
        topic: "harness:pi",
    });
    assert.ok("sent" in refused);
    assert.deepEqual(refused.skipped.map((s) => [s.peer.id, s.reason]), [["pi-c", "refused"]]);
    const mail = r.mesh.receive("omp-b", "prompt");
    assert.match(mail.text, /broadcast repo:\/work\/app/);
    assert.deepEqual(r.mesh.broadcast("ghost", "x"), {
        ok: false,
        reason: "no-sender",
    });
    r.cleanup();
});
void test("receive: accept delivers once, formats the sender, and an empty inbox says nothing", () => {
    const r = rig("node mesh.mjs");
    enroll(r, { id: "claude-a" });
    enroll(r, { id: "omp-b", harness: "omp" });
    assert.equal(r.mesh.receive("omp-b", "prompt").text, "");
    r.mesh.send("claude-a", "omp-b", "does the build pass?");
    const got = r.mesh.receive("omp-b", "tool");
    assert.equal(got.count, 1);
    assert.match(got.text, /from claude-a "claude-app" \(claude, \/work\/app @ main\)/);
    assert.match(got.text, /To reply, run: node mesh\.mjs send/);
    assert.equal(r.mesh.receive("omp-b", "tool").count, 0);
    assert.equal(r.mesh.receive("ghost", "prompt").text, "");
    r.cleanup();
});
void test("deregister removes the entry and the inbox; an unsafe id is ignored", () => {
    const r = rig();
    enroll(r, { id: "claude-a" });
    enroll(r, { id: "omp-b" });
    r.mesh.send("claude-a", "omp-b", "x");
    r.mesh.deregister("omp-b");
    r.mesh.deregister("../../etc");
    assert.deepEqual(r.mesh.live().map((e) => e.id), ["claude-a"]);
    assert.deepEqual(r.mesh.send("claude-a", "omp-b", "x"), {
        ok: false,
        reason: "no-target",
    });
    r.cleanup();
});
void test("a delivery channel other than the inbox directory plugs in without touching the use-cases", async () => {
    const { Mesh } = await import("./mesh.mjs");
    const r = rig();
    enroll(r, { id: "claude-a" });
    enroll(r, { id: "omp-b" });
    const seen = [];
    const mesh = new Mesh({
        store: r.store,
        probe: () => ({ alive: true, startedAt: null }),
        cli: "mesh",
        channel: {
            deliver: (peer, message) => {
                seen.push(`${peer.id}:${message.parts[0]?.text ?? ""}`);
                return { ok: true, value: message.messageId };
            },
        },
    });
    assert.equal(mesh.send("claude-a", "omp-b", "via socket").ok, true);
    assert.deepEqual(seen, ["omp-b:via socket"]);
    assert.equal(r.store.pending("omp-b").length, 0);
    r.cleanup();
});
