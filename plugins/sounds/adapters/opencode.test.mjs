import assert from "node:assert/strict";
import { test } from "node:test";
import { soundsDefinition } from "./opencode.mjs";
// opencode 2's TUI context, with `emit` delivering one event the way `data.on` does.
const fakeTui = () => {
    const toasts = [];
    const listeners = new Map();
    const context = {
        data: {
            on: (type, cb) => {
                listeners.set(type, [...(listeners.get(type) ?? []), cb]);
                return () => {
                    listeners.set(type, (listeners.get(type) ?? []).filter((f) => f !== cb));
                };
            },
            location: {
                default: () => ({ directory: "/w" }),
                model: {
                    sync: () => Promise.resolve(),
                    list: () => [{ id: "m", providerID: "p", limit: { context: 1000 } }],
                },
            },
        },
        ui: {
            toast: {
                show: ({ message }) => {
                    toasts.push(message);
                },
            },
        },
    };
    const emit = async (type, data) => {
        for (const cb of listeners.get(type) ?? [])
            cb({ data });
        // the handlers run on a microtask and may await the model list
        for (let i = 0; i < 5; i++)
            await new Promise((r) => setImmediate(r));
    };
    return { context, toasts, emit, listeners };
};
const step = (sessionID, total) => ({
    sessionID,
    tokens: {
        input: total,
        output: 0,
        reasoning: 0,
        cache: { read: 0, write: 0 },
    },
});
void test("a finished turn plays done and toasts the context alert; a failure plays error; a subagent ticks", async () => {
    const played = [];
    let t = 0;
    let rang = 0;
    const deps = {
        play: (clip) => {
            played.push(clip);
        },
        bell: () => {
            rang++;
        },
        now: () => t,
    };
    const tui = fakeTui();
    const stop = soundsDefinition(deps).setup(tui.context);
    await tui.emit("session.execution.started", { sessionID: "s" });
    await tui.emit("session.step.started", {
        sessionID: "s",
        model: { id: "m", providerID: "p" },
    });
    await tui.emit("session.step.ended", step("s", 910));
    t = 5000;
    await tui.emit("session.execution.succeeded", { sessionID: "s" });
    assert.deepEqual(played, ["done", "alert"]);
    assert.deepEqual(tui.toasts, ["Context 91%: compact now"]);
    played.length = 0;
    await tui.emit("session.execution.started", { sessionID: "s" });
    await tui.emit("session.execution.failed", {
        sessionID: "s",
        error: { type: "api" },
    });
    assert.deepEqual(played, ["error"]);
    played.length = 0;
    await tui.emit("session.created", { sessionID: "c", parentID: "s" });
    await tui.emit("session.execution.succeeded", { sessionID: "c" });
    assert.deepEqual(played, ["tick"]);
    assert.equal(rang, 2, "the two main turns ring, the subagent does not");
    await tui.emit("session.execution.interrupted", { sessionID: "s" });
    assert.equal(rang, 2, "an interrupted turn does not ring");
    stop();
    assert.ok([...tui.listeners.values()].every((l) => l.length === 0));
});
void test("a permission prompt or a question form plays chime and rings the bell", async () => {
    const played = [];
    let rang = 0;
    const tui = fakeTui();
    soundsDefinition({
        play: (clip) => {
            played.push(clip);
        },
        bell: () => {
            rang++;
        },
    }).setup(tui.context);
    await tui.emit("permission.asked", { sessionID: "s" });
    await tui.emit("form.created", { sessionID: "s" });
    assert.deepEqual(played, ["chime", "chime"]);
    assert.equal(rang, 2);
});
