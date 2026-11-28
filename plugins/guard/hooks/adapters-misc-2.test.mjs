import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, afterEach, test } from "node:test";
import { createGuard } from "../adapters/bridge.mjs";
import { GuardPlugin } from "../adapters/opencode.mjs";
import guardExtension from "../adapters/pi.mjs";
import { guardVersion } from "../runtime/services/telemetry.mjs";
const inheritedParentSession = process.env.GUARD_PARENT_SESSION;
const inheritedAgentId = process.env.GUARD_AGENT_ID;
const dir = (files = {}) => {
    const d = mkdtempSync(join(tmpdir(), "adapter-test-"));
    for (const [name, content] of Object.entries(files)) {
        writeFileSync(join(d, name), content);
    }
    return d;
};
const genericRepo = () => {
    const cwd = dir();
    execFileSync("git", ["init", "-q", cwd]);
    execFileSync("git", [
        "-C",
        cwd,
        "remote",
        "add",
        "origin",
        "https://example.invalid/acme/app.git",
    ]);
    return cwd;
};
const deps = () => ({
    hostFacts: async () => {
        await Promise.resolve();
        return {};
    },
    run: async () => {
        await Promise.resolve();
        return null;
    },
    emit: async () => {
        await Promise.resolve();
    },
    launch: () => null,
    dataDir: dir(),
});
const fakePi = () => {
    const handlers = {};
    const sent = [];
    return {
        handlers,
        sent,
        api: {
            on: ((e, f) => {
                handlers[e] = f;
            }),
            sendUserMessage: async (m) => {
                await Promise.resolve();
                sent.push(m);
            },
        },
    };
};
// A registered run: a trusted temp manifest (out of reach of this user through the PrepareOptions probes, as
// hooks/session.test.mts does), its variables on process.env (the bridge's stop reads them there) and a data dir of
// its own. Everything is restored afterwards.
const OUT_OF_REACH = {
    writable: () => false,
    owner: () => false,
    readOnlyMount: () => false,
};
const trusted = () => ({ ...deps(), runVet: OUT_OF_REACH });
const writeManifest = (body) => {
    const file = join(dir(), "run.json");
    writeFileSync(file, JSON.stringify({ contract: 3, runner: "acme-runner", ...body }));
    return file;
};
const withEnv = async (vars, fn) => {
    const saved = Object.entries(process.env).filter(([k]) => k in vars);
    Object.assign(process.env, vars);
    try {
        await fn();
    }
    finally {
        for (const k of Object.keys(vars))
            Reflect.deleteProperty(process.env, k);
        for (const [k, v] of saved)
            process.env[k] = v;
    }
};
const registeredRun = async (manifest, fn, extra = {}) => {
    const cwd = dir();
    execFileSync("git", ["init", "-q", cwd]);
    await withEnv({
        AGENT_RUN_MANIFEST: manifest,
        AGENT_RUN_ID: "run-1",
        AGENT_RUN_TICKET: "acme/app#12",
        CLAUDE_PLUGIN_DATA: dir(),
        ...extra,
    }, () => fn(cwd));
};
const ocClient = (sent) => ({
    session: {
        get: async () => {
            await Promise.resolve();
            return null;
        },
        prompt: async (p) => {
            await Promise.resolve();
            sent?.push(p.body.parts[0]?.text ?? "");
        },
    },
    tui: {
        showToast: async () => {
            await Promise.resolve();
        },
    },
});
const piCtx = (cwd) => ({
    cwd,
    sessionManager: { getSessionId: () => "p1" },
    ui: {
        confirm: async () => {
            await Promise.resolve();
            return true;
        },
        notify: () => {
            /* noop */
        },
    },
});
const idle = (hooks) => hooks.event({
    event: { type: "session.idle", properties: { sessionID: "s" } },
});
const isOtelExportBody = (value) => typeof value === "object" &&
    value !== null &&
    "resourceLogs" in value &&
    Array.isArray(value.resourceLogs);
const otelAttribute = (attributes, key) => attributes?.find((attribute) => attribute.key === key)?.value.stringValue;
// A run whose registration cannot be trusted (AGENT_RUN_ID without a manifest) denies every tool call and blocks the
// stop twice at most, in every adapter, with no trusted file involved.
const FAILED_RUNS = [
    {
        name: "registration",
        env: { AGENT_RUN_ID: "run-1" },
        tool: /^Run registration failed: AGENT_RUN_ID is set but AGENT_RUN_MANIFEST is not\./,
        stop: /^Run registration failed: AGENT_RUN_ID is set but AGENT_RUN_MANIFEST is not\./,
    },
];
// Tool arguments that make guard itself crash: every read throws.
const boom = () => new Proxy({}, {
    get() {
        throw new Error("boom");
    },
});
const CRASH_RUNS = [
    {
        name: "registered run",
        run: (fn) => registeredRun(writeManifest({ requires: [] }), fn),
    },
];
beforeEach(() => {
    delete process.env.GUARD_PARENT_SESSION;
    delete process.env.GUARD_AGENT_ID;
});
afterEach(() => {
    if (inheritedParentSession === undefined)
        delete process.env.GUARD_PARENT_SESSION;
    else
        process.env.GUARD_PARENT_SESSION = inheritedParentSession;
    if (inheritedAgentId === undefined)
        delete process.env.GUARD_AGENT_ID;
    else
        process.env.GUARD_AGENT_ID = inheritedAgentId;
});
delete process.env.GUARD_STOP_CHECK;
delete process.env.GUARD_UNATTENDED;
for (const k of [
    "GUARD_RESULT_GATE",
    "AGENT_RUN_MANIFEST",
    "AGENT_RUN_ID",
    "AGENT_RUN_TICKET",
    "AGENT_RUN_MODE",
    "AGENT_RUN_FILE",
    "AGENT_RUN_EVENTS_FILE",
]) {
    Reflect.deleteProperty(process.env, k);
}
void test("usage: opencode and pi emit the shared schema and omit unknowns without dropping zero", async () => {
    const sent = [];
    const report = async (event, attrs) => {
        await Promise.resolve();
        sent.push([event, attrs]);
    };
    const previousCwd = process.cwd();
    const launchCwd = dir();
    const observedCwd = genericRepo();
    process.chdir(launchCwd);
    try {
        const mockClient = {
            session: {
                get: async () => {
                    await Promise.resolve();
                    return null;
                },
                prompt: async () => {
                    await Promise.resolve();
                },
            },
            tui: {
                showToast: async () => {
                    await Promise.resolve();
                },
            },
        };
        const hooks = await GuardPlugin({ client: mockClient, directory: observedCwd }, {
            ...deps(),
            env: {
                GUARD_OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector.invalid",
            },
            report,
        });
        const info = {
            id: "m1",
            role: "assistant",
            sessionID: "s1",
            modelID: "gpt-6.1-sol",
            providerID: "openai",
            time: { completed: true },
            tokens: {
                input: 10,
                output: 5,
                reasoning: 0,
                cache: { read: 3, write: 0 },
            },
            cost: 0.002,
        };
        await hooks.event({
            event: {
                type: "message.updated",
                properties: { info: { ...info, time: {} } },
            },
        });
        await hooks.event({
            event: { type: "message.updated", properties: { info } },
        });
        await hooks.event({
            event: { type: "message.updated", properties: { info } },
        });
        await hooks.event({
            event: {
                type: "message.updated",
                properties: {
                    info: {
                        id: "m2",
                        role: "assistant",
                        sessionID: "",
                        modelID: " ",
                        providerID: "",
                        time: { completed: true },
                        tokens: {
                            input: Number.NaN,
                            output: 0,
                            reasoning: Number.NaN,
                            cache: { read: Number.NaN, write: 0 },
                        },
                        cost: Number.NaN,
                    },
                },
            },
        });
        const { handlers, api } = fakePi();
        guardExtension(api, {
            ...deps(),
            env: { GUARD_OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector.invalid" },
            report,
        });
        const ctx = {
            cwd: observedCwd,
            sessionManager: { getSessionId: () => "p1" },
            ui: {
                confirm: async () => {
                    await Promise.resolve();
                    return true;
                },
                notify: () => {
                    /* noop */
                },
            },
        };
        await handlers.message_end?.({ message: { role: "user" } }, ctx);
        await handlers.message_end?.({
            message: {
                role: "assistant",
                model: "claude-sonnet-5-5",
                provider: "anthropic",
                usage: {
                    input: 7,
                    output: 2,
                    cacheRead: 1,
                    cacheWrite: 0,
                    cost: { total: 0.0001 },
                },
            },
        }, ctx);
        await handlers.message_end?.({
            message: {
                role: "assistant",
                model: "",
                provider: " ",
                usage: {
                    input: Number.NaN,
                    output: 0,
                    cacheRead: Number.NaN,
                    cacheWrite: 0,
                    cost: { total: Number.NaN },
                },
            },
        }, { ...ctx, sessionManager: { getSessionId: () => "" } });
    }
    finally {
        process.chdir(previousCwd);
    }
    const common = {
        usage_schema: "guard.usage.v1",
        guard_version: guardVersion(),
        repo: "acme/app",
    };
    assert.deepEqual(sent, [
        [
            "api_request",
            {
                ...common,
                "session.id": "s1",
                model: "gpt-6.1-sol",
                provider: "openai",
                input_tokens: 10,
                output_tokens: 5,
                cache_read_tokens: 3,
                cache_creation_tokens: 0,
                reasoning_tokens: 0,
                cost_usd: 0.002,
                cost_source: "reported",
                harness: "opencode",
            },
        ],
        [
            "api_request",
            {
                ...common,
                output_tokens: 0,
                cache_creation_tokens: 0,
                harness: "opencode",
            },
        ],
        [
            "api_request",
            {
                ...common,
                "session.id": "p1",
                model: "claude-sonnet-5-5",
                provider: "anthropic",
                input_tokens: 7,
                output_tokens: 2,
                cache_read_tokens: 1,
                cache_creation_tokens: 0,
                cost_usd: 0.0001,
                cost_source: "reported",
                harness: "pi",
            },
        ],
        [
            "api_request",
            {
                ...common,
                output_tokens: 0,
                cache_creation_tokens: 0,
                harness: "pi",
            },
        ],
    ]);
});
void test("usage: an absent observed workspace omits repo instead of using the process cwd", async () => {
    const sent = [];
    const guard = createGuard({
        harness: "opencode",
        deps: {
            ...deps(),
            env: { GUARD_OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector.invalid" },
            report: async (_event, attrs) => {
                await Promise.resolve();
                sent.push(attrs);
            },
        },
    });
    await guard.usage({ model: "model-1" });
    assert.deepEqual(sent, [
        {
            usage_schema: "guard.usage.v1",
            guard_version: guardVersion(),
            model: "model-1",
            harness: "opencode",
        },
    ]);
});
void test("usage: injected reporters keep the common schema without enrichment when telemetry cannot transmit", async () => {
    for (const env of [
        {
            GUARD_OTEL: "off",
            GUARD_OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector.invalid",
        },
        {},
    ]) {
        const sent = [];
        const guard = createGuard({
            harness: "opencode",
            deps: {
                ...deps(),
                env,
                report: async (_event, attrs) => {
                    await Promise.resolve();
                    sent.push(attrs);
                },
            },
        });
        await guard.usage({
            model: "model-1",
            provider: "provider-1",
            tokens: { input: 0 },
        });
        assert.deepEqual(sent, [
            {
                usage_schema: "guard.usage.v1",
                model: "model-1",
                provider: "provider-1",
                input_tokens: 0,
                harness: "opencode",
            },
        ]);
    }
});
void test("usage: opencode and pi use canonical OTLP resources and inherit trace context", async () => {
    const sent = [];
    const keys = [
        "GUARD_OTEL",
        "OTEL_EXPORTER_OTLP_ENDPOINT",
        "GUARD_OTEL_EXPORTER_OTLP_ENDPOINT",
        "GUARD_TRACEPARENT",
    ];
    const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
    const realFetch = globalThis.fetch;
    const previousCwd = process.cwd();
    const launchCwd = dir();
    const observedCwd = genericRepo();
    const telemetryEnv = {
        GUARD_OTEL: "",
        GUARD_OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector.invalid",
        GUARD_TRACEPARENT: "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
    };
    process.chdir(launchCwd);
    Object.assign(process.env, telemetryEnv);
    globalThis.fetch = async (_input, init) => {
        await Promise.resolve();
        if (typeof init?.body === "string") {
            const body = JSON.parse(init.body);
            if (isOtelExportBody(body))
                sent.push(body);
        }
        return new Response(null, { status: 200 });
    };
    try {
        const mockClient = {
            session: {
                get: async () => {
                    await Promise.resolve();
                    return null;
                },
                prompt: async () => {
                    await Promise.resolve();
                },
            },
            tui: {
                showToast: async () => {
                    await Promise.resolve();
                },
            },
        };
        const hooks = await GuardPlugin({ client: mockClient, directory: observedCwd }, { ...deps(), env: telemetryEnv });
        await hooks.event({
            event: {
                type: "message.updated",
                properties: {
                    info: {
                        id: "otel-opencode",
                        role: "assistant",
                        sessionID: "oc-session",
                        modelID: "model-oc",
                        providerID: "provider-oc",
                        time: { completed: true },
                        tokens: { input: 1, output: 2, cache: { read: 3, write: 4 } },
                        cost: 0.5,
                    },
                },
            },
        });
        const { handlers, api } = fakePi();
        guardExtension(api, { ...deps(), env: telemetryEnv });
        await handlers.message_end?.({
            message: {
                role: "assistant",
                model: "model-pi",
                provider: "provider-pi",
                usage: { input: 5, output: 6, cost: { total: 0.7 } },
            },
        }, {
            cwd: observedCwd,
            sessionManager: { getSessionId: () => "pi-session" },
            ui: {
                confirm: async () => {
                    await Promise.resolve();
                    return true;
                },
                notify: () => {
                    /* noop */
                },
            },
        });
    }
    finally {
        globalThis.fetch = realFetch;
        process.chdir(previousCwd);
        for (const [key, value] of Object.entries(saved)) {
            if (value === undefined)
                Reflect.deleteProperty(process.env, key);
            else
                process.env[key] = value;
        }
    }
    const usage = sent
        .flatMap((body) => body.resourceLogs)
        .flatMap((resourceLog) => resourceLog.scopeLogs.flatMap((scopeLog) => scopeLog.logRecords.map((record) => ({
        record,
        resource: resourceLog.resource.attributes,
    }))))
        .filter(({ record }) => record.body.stringValue === "api_request");
    assert.equal(usage.length, 2);
    assert.deepEqual(usage.map(({ record, resource }) => ({
        harness: otelAttribute(record.attributes, "harness"),
        namespace: otelAttribute(resource, "service.namespace"),
        repo: otelAttribute(record.attributes, "repo"),
        service: otelAttribute(resource, "service.name"),
        spanId: record.spanId,
        traceId: record.traceId,
        usageSchema: otelAttribute(record.attributes, "usage_schema"),
    })), [
        {
            harness: "opencode",
            namespace: "opencode",
            repo: "acme/app",
            service: "opencode",
            spanId: "00f067aa0ba902b7",
            traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
            usageSchema: "guard.usage.v1",
        },
        {
            harness: "pi",
            namespace: "pi",
            repo: "acme/app",
            service: "pi",
            spanId: "00f067aa0ba902b7",
            traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
            usageSchema: "guard.usage.v1",
        },
    ]);
});
void test("opencode and pi: the approval label is denied in a registered run, allowed without", async () => {
    const command = "gh issue edit 70 --add-label acme:approved";
    const manifest = writeManifest({
        requires: ["labels"],
        labels: { approval: "acme:approved", takeover: "acme:takeover" },
    });
    const env = { AGENT_RUN_MANIFEST: manifest, AGENT_RUN_ID: "run-1" };
    const why = /`acme:approved` label is registered for this run/;
    const oc = await GuardPlugin({ client: ocClient(), directory: dir() }, { ...trusted(), env });
    await assert.rejects(oc["tool.execute.before"]({ tool: "bash", sessionID: "s", callID: "c" }, { args: { command } }), why);
    const free = await GuardPlugin({ client: ocClient(), directory: dir() }, { ...trusted(), env: {} });
    await free["tool.execute.before"]({ tool: "bash", sessionID: "s", callID: "c" }, { args: { command } });
    const { handlers, api } = fakePi();
    guardExtension(api, { ...trusted(), env });
    const blocked = (await handlers.tool_call?.({ toolName: "bash", toolCallId: "c", input: { command } }, piCtx(dir())));
    assert.ok(blocked);
    assert.equal(blocked.block, true);
    assert.match(blocked.reason ?? "", why);
    const piFree = fakePi();
    guardExtension(piFree.api, { ...trusted(), env: {} });
    const allowed = (await piFree.handlers.tool_call?.({ toolName: "bash", toolCallId: "c", input: { command } }, piCtx(dir())));
    assert.notEqual(allowed?.block, true);
});
void test("opencode and pi: the takeover label is denied in a registered run, allowed without", async () => {
    const command = "gh issue edit 70 --add-label acme:takeover";
    const manifest = writeManifest({
        requires: ["labels"],
        labels: { approval: "acme:approved", takeover: "acme:takeover" },
    });
    const env = { AGENT_RUN_MANIFEST: manifest, AGENT_RUN_ID: "run-1" };
    const why = /`acme:takeover` label is registered for this run/;
    const oc = await GuardPlugin({ client: ocClient(), directory: dir() }, { ...trusted(), env });
    await assert.rejects(oc["tool.execute.before"]({ tool: "bash", sessionID: "s", callID: "c" }, { args: { command } }), why);
    const free = await GuardPlugin({ client: ocClient(), directory: dir() }, { ...trusted(), env: {} });
    await free["tool.execute.before"]({ tool: "bash", sessionID: "s", callID: "c" }, { args: { command } });
    const { handlers, api } = fakePi();
    guardExtension(api, { ...trusted(), env });
    const blocked = (await handlers.tool_call?.({ toolName: "bash", toolCallId: "c", input: { command } }, piCtx(dir())));
    assert.ok(blocked);
    assert.equal(blocked.block, true);
    assert.match(blocked.reason ?? "", why);
    const piFree = fakePi();
    guardExtension(piFree.api, { ...trusted(), env: {} });
    const allowed = (await piFree.handlers.tool_call?.({ toolName: "bash", toolCallId: "c", input: { command } }, piCtx(dir())));
    assert.notEqual(allowed?.block, true);
});
void test("opencode and pi: a stale-plugin notice reaches the user (toast, notify) and the agent (the tool output)", async () => {
    const plugins = dir();
    const root = join(plugins, "guard");
    const manifest = (v) => {
        mkdirSync(join(root, ".claude-plugin"), { recursive: true });
        writeFileSync(join(root, ".claude-plugin", "plugin.json"), JSON.stringify({ version: v }));
    };
    manifest("1.0.0");
    const toasts = [];
    const client = {
        session: {
            get: async () => {
                await Promise.resolve();
                return null;
            },
            prompt: async () => {
                await Promise.resolve();
            },
        },
        tui: {
            showToast: async ({ body }) => {
                await Promise.resolve();
                toasts.push(body.message);
            },
        },
    };
    const oc = await GuardPlugin({ client, directory: dir() }, { ...deps(), pluginRoot: root });
    const ocCall = async (id) => {
        await oc["tool.execute.before"]({ tool: "bash", sessionID: "oc", callID: id }, { args: { command: "ls" } });
        const out = { output: "" };
        await oc["tool.execute.after"]({ tool: "bash", sessionID: "oc", callID: id, args: {} }, out);
        return out.output;
    };
    await ocCall("c1");
    const { handlers, api } = fakePi();
    const notified = [];
    guardExtension(api, { ...deps(), pluginRoot: root });
    const ctx = {
        cwd: dir(),
        hasUI: true,
        ui: {
            confirm: async () => {
                await Promise.resolve();
                return true;
            },
            notify: (t) => notified.push(t),
        },
        sessionManager: { getSessionId: () => "pi" },
    };
    await handlers.tool_call?.({ toolName: "bash", toolCallId: "t1", input: { command: "ls" } }, ctx);
    manifest("1.1.0");
    assert.match(await ocCall("c2"), /guard 1\.0\.0 → 1\.1\.0\): restart the session to load them\. Only the user can do this/);
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(toasts, [
        "Harness plugins updated (guard 1.0.0 → 1.1.0): restart the session to load them.",
    ]);
    await handlers.tool_call?.({ toolName: "bash", toolCallId: "t2", input: { command: "ls" } }, ctx);
    assert.deepEqual(notified, [
        "Harness plugins updated (guard 1.0.0 → 1.1.0): run `/reload` to load them.",
    ]);
});
void test("pi: a notify that throws does not block the call", async () => {
    const plugins = dir();
    const root = join(plugins, "guard");
    mkdirSync(join(root, ".claude-plugin"), { recursive: true });
    writeFileSync(join(root, ".claude-plugin", "plugin.json"), JSON.stringify({ version: "1.0.0" }));
    const { handlers, api } = fakePi();
    guardExtension(api, { ...deps(), pluginRoot: root });
    const ctx = {
        cwd: dir(),
        hasUI: true,
        ui: {
            confirm: async () => {
                await Promise.resolve();
                return true;
            },
            notify: () => {
                throw new Error("no UI");
            },
        },
        sessionManager: { getSessionId: () => "pi2" },
    };
    await handlers.tool_call?.({ toolName: "bash", toolCallId: "t1", input: { command: "ls" } }, ctx);
    writeFileSync(join(root, ".claude-plugin", "plugin.json"), JSON.stringify({ version: "1.1.0" }));
    assert.equal(await handlers.tool_call?.({ toolName: "bash", toolCallId: "t2", input: { command: "ls" } }, ctx), undefined);
});
void test("opencode: a child session runs as its own agent of the root session; pi: a subagent child as its own agent of the parent (#172)", async () => {
    const sessions = {
        child: { parentID: "root" },
        root: {},
    };
    const client = {
        session: {
            get: async ({ path }) => {
                await Promise.resolve();
                return {
                    data: sessions[path.id],
                };
            },
            prompt: async () => {
                await Promise.resolve();
            },
        },
        tui: {
            showToast: async () => {
                await Promise.resolve();
            },
        },
    };
    const dataDir = dir();
    const oc = await GuardPlugin({ client, directory: dir() }, { ...deps(), dataDir });
    const before = (sessionID, args) => oc["tool.execute.before"]({ tool: "skill", sessionID, callID: "c" }, { args });
    await before("child", { name: "ship" });
    const facts = readFileSync(join(dataDir, "sessions", "root.jsonl"), "utf8");
    assert.match(facts, /"loaded":"ship"/, "the child's skill counts for the root session");
    let answer = () => new Promise(() => {
        /* noop */
    });
    const hungClient = {
        session: {
            get: (q) => answer(q),
            prompt: async () => {
                await Promise.resolve();
            },
        },
        tui: {
            showToast: async () => {
                await Promise.resolve();
            },
        },
    };
    const hung = await GuardPlugin({ client: hungClient, directory: dir() }, { ...deps(), dataDir, rootTimeoutMs: 20 });
    await hung["tool.execute.before"]({ tool: "skill", sessionID: "lone", callID: "c" }, { args: { name: "land" } });
    assert.match(readFileSync(join(dataDir, "sessions", "lone.jsonl"), "utf8"), /"loaded":"land"/);
    answer = async ({ path }) => {
        await Promise.resolve();
        return {
            data: path.id === "lone" ? { parentID: "root" } : {},
        };
    };
    await hung["tool.execute.before"]({ tool: "skill", sessionID: "lone", callID: "c2" }, { args: { name: "wt" } });
    assert.match(readFileSync(join(dataDir, "sessions", "root.jsonl"), "utf8"), /"loaded":"wt"/, "retried after the server recovered");
    process.env.GUARD_PARENT_SESSION = "p1";
    process.env.GUARD_AGENT_ID = "scout-t1";
    try {
        const { handlers, api } = fakePi();
        const piData = dir();
        guardExtension(api, { ...deps(), dataDir: piData });
        await handlers.tool_call?.({ toolName: "skill", toolCallId: "t", input: { name: "land" } }, {
            cwd: dir(),
            hasUI: false,
            sessionManager: { getSessionId: () => undefined },
            ui: {
                confirm: async () => {
                    await Promise.resolve();
                    return true;
                },
                notify: () => {
                    /* noop */
                },
            },
        });
        assert.match(readFileSync(join(piData, "sessions", "p1.jsonl"), "utf8"), /"loaded":"land"/);
    }
    finally {
        delete process.env.GUARD_PARENT_SESSION;
        delete process.env.GUARD_AGENT_ID;
    }
});
void test("opencode: session.created of a root session sends guard.session, a subagent child session does not", async () => {
    const events = [];
    const mockClient = {
        session: {
            get: async () => {
                await Promise.resolve();
                return null;
            },
            prompt: async () => {
                await Promise.resolve();
            },
        },
        tui: {
            showToast: async () => {
                await Promise.resolve();
            },
        },
    };
    const hooks = await GuardPlugin({ client: mockClient, directory: dir() }, {
        ...deps(),
        emit: async (e, a) => {
            await Promise.resolve();
            events.push([e, a.session_id, a.source]);
        },
    });
    await hooks.event({
        event: {
            type: "session.created",
            properties: { info: { id: "child", parentID: "root" } },
        },
    });
    assert.deepEqual(events, []);
    await hooks.event({
        event: {
            type: "session.created",
            properties: { info: { id: "root" } },
        },
    });
    assert.deepEqual(events, [["guard.session", "root", "startup"]]);
});
void test("pi: session_start sends guard.session, a dev-tools subagent child does not", async () => {
    const events = [];
    const { handlers, api } = fakePi();
    guardExtension(api, {
        ...deps(),
        emit: async (e, a) => {
            await Promise.resolve();
            events.push([e, a.session_id]);
        },
    });
    const ctx = {
        cwd: dir(),
        sessionManager: { getSessionId: () => "p1" },
        ui: {
            confirm: async () => {
                await Promise.resolve();
                return true;
            },
            notify: () => {
                /* noop */
            },
        },
    };
    await handlers.session_start?.({}, ctx);
    assert.deepEqual(events, [["guard.session", "p1"]]);
    process.env.GUARD_PARENT_SESSION = "parent";
    try {
        await handlers.session_start?.({}, ctx);
    }
    finally {
        delete process.env.GUARD_PARENT_SESSION;
    }
    assert.equal(events.length, 1);
});
void test("opencode: a failed registration denies every tool call and re-prompts the idle twice at most", async () => {
    for (const c of FAILED_RUNS) {
        await withEnv({ ...c.env, CLAUDE_PLUGIN_DATA: dir() }, async () => {
            const sent = [];
            const hooks = await GuardPlugin({ client: ocClient(sent), directory: dir() }, deps());
            for (let i = 0; i < 2; i++) {
                await assert.rejects(hooks["tool.execute.before"]({ tool: "bash", sessionID: "s", callID: "c" }, { args: { command: "ls" } }), new RegExp(c.tool.source.replace(/^\^/, "")), c.name);
            }
            for (let i = 0; i < 3; i++)
                await idle(hooks);
            assert.equal(sent.length, 2, c.name);
            assert.match(sent[0] ?? "", c.stop);
            assert.match(sent[0] ?? "", / \(block 1 of 2\)$/);
            assert.match(sent[1] ?? "", / \(block 2 of 2\)$/);
        });
    }
});
void test("pi: a failed registration blocks every tool call and re-prompts the settle twice at most", async () => {
    for (const c of FAILED_RUNS) {
        await withEnv({ ...c.env, CLAUDE_PLUGIN_DATA: dir() }, async () => {
            const { handlers, sent, api } = fakePi();
            guardExtension(api, deps());
            for (let i = 0; i < 2; i++) {
                const blocked = (await handlers.tool_call?.({ toolName: "bash", toolCallId: "c", input: { command: "ls" } }, piCtx(dir())));
                assert.equal(blocked?.block, true, c.name);
                assert.match(blocked.reason ?? "", c.tool);
            }
            const ctx = piCtx(dir());
            for (let i = 0; i < 3; i++) {
                await handlers.agent_settled?.({ aborted: false }, ctx);
            }
            assert.equal(sent.length, 2, c.name);
            assert.match(sent[0] ?? "", c.stop);
            assert.match(sent[0] ?? "", / \(block 1 of 2\)$/);
            assert.match(sent[1] ?? "", / \(block 2 of 2\)$/);
        });
    }
});
void test("opencode: two sessions in one process keep separate registration block counters", async () => {
    await withEnv({ AGENT_RUN_ID: "run-1", CLAUDE_PLUGIN_DATA: dir() }, async () => {
        const sent = [];
        const hooks = await GuardPlugin({ client: ocClient(sent), directory: dir() }, deps());
        const idleOf = (sessionID) => hooks.event({
            event: { type: "session.idle", properties: { sessionID } },
        });
        for (const id of ["s1", "s2"]) {
            for (let i = 0; i < 3; i++)
                await idleOf(id);
        }
        assert.equal(sent.length, 4);
        assert.match(sent[2] ?? "", / \(block 1 of 2\)$/);
        assert.match(sent[3] ?? "", / \(block 2 of 2\)$/);
    });
});
void test("pi: successive sessions keep separate counters, and a subagent child's settle is exempt", async () => {
    await withEnv({ AGENT_RUN_ID: "run-1", CLAUDE_PLUGIN_DATA: dir() }, async () => {
        const { handlers, sent, api } = fakePi();
        guardExtension(api, deps());
        const cwd = dir();
        for (const id of ["p1", "p2"]) {
            const ctx = {
                ...piCtx(cwd),
                sessionManager: { getSessionId: () => id },
            };
            for (let i = 0; i < 3; i++) {
                await handlers.agent_settled?.({ aborted: false }, ctx);
            }
        }
        assert.equal(sent.length, 4);
        assert.match(sent[2] ?? "", / \(block 1 of 2\)$/);
    });
    await withEnv({
        AGENT_RUN_ID: "run-1",
        CLAUDE_PLUGIN_DATA: dir(),
        GUARD_PARENT_SESSION: "parent",
        GUARD_AGENT_ID: "child",
    }, async () => {
        const { handlers, sent, api } = fakePi();
        guardExtension(api, deps());
        await handlers.agent_settled?.({ aborted: false }, piCtx(dir()));
        assert.equal(sent.length, 0);
    });
});
void test("opencode: a guard crash denies the tool call in a run and allows it outside one", async () => {
    for (const c of CRASH_RUNS) {
        await c.run(async (cwd) => {
            const hooks = await GuardPlugin({ client: ocClient(), directory: cwd }, trusted());
            await assert.rejects(hooks["tool.execute.before"]({ tool: "bash", sessionID: "s", callID: "c" }, { args: boom() }), /The command guard failed in a registered run/, c.name);
        });
    }
    const hooks = await GuardPlugin({ client: ocClient(), directory: dir() }, trusted());
    await hooks["tool.execute.before"]({ tool: "bash", sessionID: "s", callID: "c" }, { args: boom() });
});
void test("pi: a guard crash blocks the tool call in a run and lets it through outside one", async () => {
    for (const c of CRASH_RUNS) {
        await c.run(async (cwd) => {
            const { handlers, api } = fakePi();
            guardExtension(api, trusted());
            const out = (await handlers.tool_call?.({ toolName: "bash", toolCallId: "c", input: boom() }, piCtx(cwd)));
            assert.equal(out?.block, true, c.name);
            assert.match(out.reason ?? "", /The command guard failed in a registered run/);
        });
    }
    const { handlers, api } = fakePi();
    guardExtension(api, trusted());
    const out = await handlers.tool_call?.({ toolName: "bash", toolCallId: "c", input: boom() }, piCtx(dir()));
    assert.notEqual(out?.block, true);
});
