// The OMP adapter over a fake native extension API: the guard's decisions reach OMP's tool_call, tool_result,
// input and session_stop events. Isolated: every test has its own data dir and cwd, and nothing runs the tool.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import type { SpawnSyncReturns } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";

import {
  HARNESS_CONFIGS,
  canonicalHarnessName,
  isShellTool,
  isTaskTool,
} from "../runtime/services/harnesses.mjs";
import ompGuardExtension, { guardCall } from "./omp.mjs";
import {
  astEditTargets,
  editInputTargets,
  hostReadings,
} from "./omp-targets.mjs";
import type {
  OmpApi,
  OmpConfirmOptions,
  OmpContext,
  OmpSessionStopResult,
  OmpToolCallResult,
} from "./omp.mjs";
import type { GuardDeps } from "../runtime/types.mjs";

for (const k of [
  "GUARD_STOP_CHECK",
  "GUARD_UNATTENDED",
  "GUARD_ASK_TIMEOUT_MS",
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

const LINT_ROOT = fileURLToPath(new URL("./.omp-lint-test/", import.meta.url));
after(() => {
  rmSync(LINT_ROOT, { recursive: true, force: true });
});

const dir = (files: Record<string, string> = {}): string => {
  const d = mkdtempSync(join(tmpdir(), "omp-test-"));
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(d, name), content);
  }
  return d;
};

type Emitted = [string, Record<string, unknown>];

const deps = (emitted: Emitted[] = []): GuardDeps => ({
  hostFacts: async () => {
    await Promise.resolve();
    return {};
  },
  run: async () => {
    await Promise.resolve();
    return null;
  },
  emit: async (event, attrs) => {
    await Promise.resolve();
    emitted.push([event, attrs]);
  },
  launch: () => null,
  dataDir: dir(),
});

const OUT_OF_REACH = {
  writable: () => false,
  owner: () => false,
  readOnlyMount: () => false,
};

const withEnv = async (
  vars: Record<string, string>,
  fn: () => Promise<void>,
): Promise<void> => {
  const saved = Object.entries(process.env).filter(([k]) => k in vars);
  Object.assign(process.env, vars);
  try {
    await fn();
  } finally {
    for (const k of Object.keys(vars)) Reflect.deleteProperty(process.env, k);
    for (const [k, v] of saved) process.env[k] = v;
  }
};

const writeManifest = (body: Record<string, unknown>): string => {
  const file = join(dir(), "run.json");
  writeFileSync(
    file,
    JSON.stringify({ contract: 3, runner: "acme-runner", ...body }),
  );
  return file;
};

const registeredRun = async (
  manifest: string,
  fn: (cwd: string) => Promise<void>,
): Promise<void> => {
  const cwd = dir();
  execFileSync("git", ["init", "-q", cwd]);
  await withEnv(
    {
      AGENT_RUN_MANIFEST: manifest,
      AGENT_RUN_ID: "run-1",
      AGENT_RUN_TICKET: "acme/app#12",
      CLAUDE_PLUGIN_DATA: dir(),
    },
    () => fn(cwd),
  );
};

const protectedManifest = (): string =>
  writeManifest({
    requires: ["protected-paths"],
    protected_paths: { globs: [".factory/**"] },
  });

const TEMPLATE = ".acme/runs/{ticket_number}/result.json";
const resultManifest = (): string =>
  writeManifest({ requires: ["result-gate"], result: { file: TEMPLATE } });

type Handler = (event: unknown, ctx: OmpContext) => Promise<unknown>;

interface FakeOmp {
  api: OmpApi;
  handlers: Record<string, Handler>;
}

// Only the events the adapter registers: a handler for anything else would be a Pi-ism.
const fakeOmp = (): FakeOmp => {
  const handlers: Record<string, Handler> = {};
  return {
    handlers,
    api: {
      on: ((e: string, f: Handler) => {
        handlers[e] = f;
      }) as OmpApi["on"],
    },
  };
};

type ConfirmFn = (
  title: string,
  message?: string,
  options?: OmpConfirmOptions,
) => Promise<boolean | undefined>;

const ctxOf = (
  cwd: string,
  extra: Partial<OmpContext> & { confirm?: ConfirmFn } = {},
): OmpContext => {
  const { confirm, ...rest } = extra;
  return {
    cwd,
    hasUI: confirm !== undefined,
    agent: { kind: "main", id: "main-1", name: "main" },
    sessionManager: { getSessionId: () => "0b7c1a52-main" },
    ui: {
      confirm:
        confirm ??
        (() => {
          throw new Error("no UI: confirm must not be called");
        }),
      notify: () => {
        /* noop */
      },
    },
    ...rest,
  };
};

const toolCall = async (
  omp: FakeOmp,
  ctx: OmpContext,
  toolName: string,
  input: Record<string, unknown>,
  more: Record<string, unknown> = {},
): Promise<OmpToolCallResult | undefined> =>
  (await omp.handlers.tool_call?.(
    { toolName, toolCallId: "t1", input, ...more },
    ctx,
  )) as OmpToolCallResult | undefined;

void test("harness config: omp is in-process with OMP's tool names, and native task is not a shell task tool", () => {
  const omp = HARNESS_CONFIGS.omp;
  assert.equal(omp.kind, "in-process");
  assert.deepEqual(omp.shellTools, ["bash"]);
  assert.deepEqual(omp.readTools, ["read"]);
  assert.deepEqual(omp.editTools, ["edit", "write", "ast_edit", "tts"]);
  assert.equal(omp.supportsNativeAsk, true);
  assert.deepEqual(omp.taskTools, []);
  assert.equal(canonicalHarnessName("omp"), "omp");
  assert.equal(isTaskTool("task", "omp"), false);
  assert.equal(isTaskTool("task"), false);
  assert.equal(isShellTool("task", "omp"), false);
});

void test("editInputTargets: every header form, envelope and label, tags and quotes, MV, patch rows and magic sections", () => {
  const input = [
    "\ufeff[src/a.ts#A1B2]",
    "PUT 1.=1:",
    "+body",
    "\u00b6\u00b6  docs/b.md#c3d4  ",
    '["with space.txt#0000"]',
    '["tag outside.txt"#BEEF]',
    "\u00b6'.factory/quoted.md'#0a0b",
    "[plain/no-tag.txt]",
    "[*** Begin Patch] [src/enveloped.ts#1A2B]",
    "[*** Update File: src/labelled.ts#1A2B]",
    "MV .factory/moved.txt",
    "CUT 1.=2",
    "*** Add File: added.txt",
    "*** Update File: updated.txt",
    "*** Delete File: deleted.txt",
    "*** Move to: moved-to.txt",
    "*** Edit File: sloppy-edit.ts",
    "*** edit file sloppy-lower.ts all",
    '*** Edit File: "sloppy quoted.ts"',
    "*** Begin Edit File: sloppy-begin-edit.ts",
    "*** Begin File: sloppy-begin.ts",
    "*** Input - File: sloppy-input.ts",
    "*** Patch File: sloppy-patch.ts",
    "*** Find",
    "*** Replace",
    "# magic/section.ts",
    "```",
    "# fenced, not a file",
    "```",
    "not a header",
  ].join("\n");
  const out = editInputTargets(input);
  for (const want of [
    "src/a.ts",
    "docs/b.md",
    "with space.txt",
    "tag outside.txt",
    ".factory/quoted.md",
    "plain/no-tag.txt",
    "src/enveloped.ts",
    "src/labelled.ts",
    ".factory/moved.txt",
    "added.txt",
    "updated.txt",
    "deleted.txt",
    "moved-to.txt",
    "sloppy-edit.ts",
    "sloppy-lower.ts",
    "sloppy quoted.ts",
    "sloppy-begin-edit.ts",
    "sloppy-begin.ts",
    "sloppy-input.ts",
    "sloppy-patch.ts",
    "magic/section.ts",
  ]) {
    assert.ok(out.includes(want), want);
  }
  assert.equal(out.includes("fenced, not a file"), false);
  assert.equal(out.includes("not a header"), false);
  assert.deepEqual(editInputTargets("no headers here\n"), []);
});

void test("hostReadings: OMP's path aliases resolve as the host resolves them; host URLs by their scheme", async () => {
  const cwd = dir();
  const home = dir();
  const scope = { cwd };
  await withEnv({ HOME: home, USERPROFILE: home }, async () => {
    await Promise.resolve();
    const has = (raw: string, want: string): void => {
      assert.ok(
        hostReadings(raw, scope).paths.includes(want),
        `${raw} → ${want}`,
      );
    };
    has("@/etc/x", "/etc/x");
    has("@~/x", join(home, "x"));
    has("~", home);
    has("~/x", join(home, "x"));
    has("~x", join(home, "x"));
    has(":./x", join(cwd, "x"));
    has(":/abs/x", "/abs/x");
    has("file:///abs/a%20b", "/abs/a b");
    has("/", cwd);
    has("[src/a.ts#A1B2]", join(cwd, "src/a.ts"));
    has("a\u00a0b.txt", join(cwd, "a b.txt"));
    // a literal `@name` is a file of that name, not an alias
    has("@my-file.txt", join(cwd, "@my-file.txt"));
  });
  const sandbox = { cwd, localRoots: [join(home, "local")] };
  for (const raw of [
    "local://notes.md",
    "local:/notes.md",
    "@local://notes.md",
  ]) {
    const r = hostReadings(raw, sandbox);
    assert.equal(r.complete, true, raw);
    assert.ok(r.paths.includes(join(home, "local", "notes.md")), raw);
  }
  // the sandbox cannot be named without the host's artifacts directory
  assert.equal(hostReadings("local://notes.md", scope).complete, false);
  // writes that reach no file: read-only schemes, peer messages, replies, a job cancel
  for (const raw of [
    "skill://x/SKILL.md",
    "agent://peer-1",
    "out://reply",
    "proc://job-1/kill",
  ]) {
    assert.equal(hostReadings(raw, scope).complete, true, raw);
  }
  // writes that land where only the host knows: never a complete set
  for (const raw of [
    "conflict://1",
    "src/a.ts:conflict://1",
    "vault://notes/x.md",
    "cfg://edit.mode",
    "ssh://host/repo/a.ts",
    "proc://job-1",
    "plugin-scheme://x",
  ]) {
    assert.equal(hostReadings(raw, scope).complete, false, raw);
  }
});

// One field of a gate-only tool input.
const field = (v: unknown, key: string): unknown =>
  v && typeof v === "object" ? Reflect.get(v, key) : undefined;

const listed = (v: unknown): unknown[] => {
  const paths = field(v, "paths");
  return Array.isArray(paths) ? paths : [];
};

void test("guardCall: an edit keeps its raw input and lists every target; lsp writes are edits; other tools pass", async () => {
  const cwd = dir();
  const scope = { cwd };
  const out = await guardCall(
    "edit",
    {
      path: "src/ok.ts",
      _path: "src/injected.ts",
      input: "[src/ok.ts#A1B2]\n+x\n\u00b6.factory/secret.txt#C3D4\n",
    },
    scope,
  );
  assert.equal(out.tool, "edit");
  assert.match(String(field(out.input, "input")), /^\[src\/ok\.ts#A1B2\]/);
  for (const p of ["src/ok.ts", "src/injected.ts", ".factory/secret.txt"]) {
    assert.ok(listed(out.input).includes(join(cwd, p)), p);
  }
  assert.equal(field(out.input, "pathsIncomplete"), undefined);
  const patch = await guardCall(
    "edit",
    { path: "a.ts", edits: [{ op: "update", rename: "b.ts", diff: "" }] },
    scope,
  );
  assert.ok(listed(patch.input).includes(join(cwd, "b.ts")));
  const conflict = await guardCall(
    "edit",
    { input: "[conflict://2#A1B2]\n+x\n" },
    scope,
  );
  assert.equal(field(conflict.input, "pathsIncomplete"), true);
  const lsp = await guardCall(
    "lsp",
    { action: "rename", file: "a.ts", new_name: "b" },
    scope,
  );
  assert.equal(lsp.tool, "edit");
  assert.equal(field(lsp.input, "pathsIncomplete"), true);
  for (const t of [
    { action: "hover", file: "a.ts" },
    { action: "rename", file: "a.ts", apply: false },
    { action: "code_actions", file: "a.ts" },
  ]) {
    assert.equal((await guardCall("lsp", t, scope)).tool, "lsp");
  }
  const bash = { command: "ls" };
  assert.deepEqual(await guardCall("bash", bash, scope), {
    tool: "bash",
    input: bash,
  });
});

void test("omp: a blocked command is denied with the reason, never asks, and a tool_result is not needed to stop it", async () => {
  const emitted: Emitted[] = [];
  const omp = fakeOmp();
  ompGuardExtension(omp.api, deps(emitted));
  const cwd = dir({ "uv.lock": "" });
  const ctx = ctxOf(cwd);
  const direct = await toolCall(omp, ctx, "bash", {
    command: "pip install fixture",
  });
  assert.equal(direct?.block, true);
  assert.match(direct.reason ?? "", /uses uv/);
  // the same command dispatched from eval's `tool.bash(...)` arrives as a programmatic call under a parent
  const nested = await toolCall(
    omp,
    ctx,
    "bash",
    { command: "pip install fixture" },
    { parentToolCallId: "eval-1" },
  );
  assert.equal(nested?.block, true);
  assert.match(nested.reason ?? "", /uses uv/);
  // a plain command passes and adds nothing
  assert.equal(await toolCall(omp, ctx, "bash", { command: "ls" }), undefined);
  assert.equal(
    emitted.filter(([e]) => e === "guard.ask_result").length,
    0,
    "a deny is never an ask",
  );
});

const protectedDeps = (): GuardDeps => ({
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
  runVet: OUT_OF_REACH,
});

const deny = (r: OmpToolCallResult | undefined, why: string): void => {
  assert.equal(r?.block, true, why);
  assert.match(r.reason ?? "", /protected path|cannot all be named/, why);
};

void test("omp: a write to a host URL is denied in a protected run unless the host proves it reaches no repo file", async () => {
  await registeredRun(protectedManifest(), async (cwd) => {
    const omp = fakeOmp();
    ompGuardExtension(omp.api, protectedDeps());
    const outside = dir();
    const sandboxed = ctxOf(cwd, {
      sessionManager: {
        getSessionId: () => "0b7c1a52-main",
        getArtifactsDir: () => join(outside, "0b7c1a52-main"),
      },
    });
    const write = (ctx: OmpContext, path: string) =>
      toolCall(omp, ctx, "write", { path, content: "" });
    for (const path of [
      "conflict://1",
      "src/a.ts:conflict://1",
      "vault://notes/x.md",
      "cfg://edit.mode",
      "ssh://host/repo/a.ts",
      "proc://job-1",
      "plugin-scheme://x",
    ]) {
      deny(await write(sandboxed, path), path);
    }
    deny(
      await toolCall(omp, sandboxed, "ast_edit", {
        ops: [{ pat: "x", out: "y" }],
        paths: ["vault://notes/*.md"],
      }),
      "ast_edit on a vault glob",
    );
    // without the artifacts directory the sandbox cannot be named
    deny(await write(ctxOf(cwd), "local://plan.md"), "local without a root");
    for (const path of [
      "local://plan.md",
      "agent://peer-1",
      "out://reply",
      "proc://job-1/kill",
      "skill://x/SKILL.md",
    ]) {
      assert.equal(await write(sandboxed, path), undefined, path);
    }
    // a sandbox inside the repo is checked like any other path
    const inside = ctxOf(cwd, {
      sessionManager: {
        getSessionId: () => "0b7c1a52-main",
        getArtifactsDir: () => join(cwd, ".factory", "session"),
      },
    });
    deny(await write(inside, "local://plan.md"), "sandbox under .factory");
  });
});

void test("omp: an edit naming several files is checked on every target in every edit mode, not only the first or the injected path", async () => {
  await registeredRun(protectedManifest(), async (cwd) => {
    const omp = fakeOmp();
    ompGuardExtension(omp.api, protectedDeps());
    const ctx = ctxOf(cwd);
    const edit = (input: Record<string, unknown>) =>
      toolCall(omp, ctx, "edit", input);
    // the innocent `path` is what a naive adapter would check; the header names the protected file
    deny(
      await edit({
        path: "src/ok.ts",
        input: "[src/ok.ts#A1B2]\n+x\n\u00b6.factory/state.json#C3D4\n+y\n",
      }),
      "second header",
    );
    deny(
      await edit({
        path: "src/ok.ts",
        input: "[src/ok.ts#A1B2]\n+x\n[.github/workflows/ci.yml#C3D4]\n+y\n",
      }),
      "built-in floor, bracket header",
    );
    deny(
      await edit({ input: "[src/ok.ts#A1B2]\nMV .factory/moved.ts\n" }),
      "MV destination",
    );
    deny(
      await edit({
        input: "[*** Begin Patch] [.factory/enveloped.ts#1A2B]\n+x\n",
      }),
      "header behind a bracketed envelope marker",
    );
    deny(
      await edit({
        path: "src/ok.ts",
        _path: ".factory/injected.ts",
        input: "[src/ok.ts#A1B2]\n+x\n",
      }),
      "injected _path",
    );
    deny(
      await edit({
        input:
          "*** Begin Patch\n*** Update File: src/ok.ts\n*** Move to: .factory/moved.ts\n@@\n-a\n+b\n*** End Patch\n",
      }),
      "apply_patch move",
    );
    deny(
      await edit({
        input:
          "*** Begin Patch\n*** Delete File: .factory/gone.ts\n*** End Patch\n",
      }),
      "apply_patch delete",
    );
    deny(
      await edit({
        input: "*** Update File: .factory/sloppy.ts\n@@\n-a\n+b\n",
      }),
      "sloppy update",
    );
    for (const p of [
      ".factory/x.ts",
      "./.factory/x.ts",
      "src/../.factory/x.ts",
      ".factory/x.ts/../x.ts",
    ]) {
      deny(
        await edit({
          input: `*** Edit File: ${p}\n*** Find\na\n*** Replace\nb\n`,
        }),
        `sloppy edit file ${p}`,
      );
    }
    deny(
      await edit({
        path: "src/ok.ts",
        edits: [{ op: "update", rename: ".factory/renamed.ts" }],
      }),
      "patch rename",
    );
    deny(
      await edit({ input: "# .factory/magic.ts\n- Drop it\n" }),
      "magic section",
    );
    deny(
      await toolCall(omp, ctx, "write", { path: ".factory/new.txt" }),
      "write",
    );
    deny(
      await toolCall(omp, ctx, "tts", {
        text: "x",
        output_path: ".factory/out.mp3",
      }),
      "tts output",
    );
    // every target allowed: nothing is returned, in particular no rewritten input
    assert.equal(
      await edit({
        path: "src/ok.ts",
        input: "[src/ok.ts#A1B2]\n+x\n\u00b6src/two.ts#C3D4\n+y\n",
      }),
      undefined,
    );
    assert.equal(
      await edit({ path: "src/ok.ts", old_string: "a", new_string: "b" }),
      undefined,
    );
  });
});

void test("omp: a write through any host path alias of a protected file is denied", async () => {
  await registeredRun(protectedManifest(), async (cwd) => {
    const omp = fakeOmp();
    ompGuardExtension(omp.api, protectedDeps());
    const ctx = ctxOf(cwd);
    const target = join(cwd, ".factory", "x.txt");
    const parent = join(cwd, "..");
    const leaf = cwd.slice(parent.length + 1);
    await withEnv({ HOME: parent, USERPROFILE: parent }, async () => {
      for (const path of [
        `@${target}`,
        `:${target}`,
        ":./.factory/x.txt",
        `file://${target}`,
        `file://${target.replace(".factory", "%2Efactory")}`,
        `~/${leaf}/.factory/x.txt`,
        `@~/${leaf}/.factory/x.txt`,
        "[.factory/x.txt#A1B2]",
        ".factory/state.db:users",
        ".factory/x.txt:raw",
      ]) {
        deny(await toolCall(omp, ctx, "write", { path, content: "" }), path);
      }
    });
    assert.equal(
      await toolCall(omp, ctx, "write", { path: "src/ok.txt", content: "" }),
      undefined,
    );
  });
});

void test("omp: ast_edit is checked on every file its paths, globs and default scope match; an unresolvable set is denied", async () => {
  await registeredRun(protectedManifest(), async (cwd) => {
    mkdirSync(join(cwd, "src"), { recursive: true });
    mkdirSync(join(cwd, ".factory"), { recursive: true });
    writeFileSync(join(cwd, "src", "a.ts"), "x\n");
    writeFileSync(join(cwd, ".factory", "b.ts"), "x\n");
    const omp = fakeOmp();
    ompGuardExtension(omp.api, protectedDeps());
    const ctx = ctxOf(cwd);
    const ast = (input: Record<string, unknown>) =>
      toolCall(omp, ctx, "ast_edit", {
        ops: [{ pat: "x", out: "y" }],
        ...input,
      });
    for (const paths of [
      ["**/*.ts"],
      ["*.ts"],
      [".factory"],
      [".factory/b.ts"],
      ["src/a.ts;.factory/b.ts"],
      ["{src,.factory}/*.ts"],
      ["."],
    ]) {
      deny(await ast({ paths }), paths.join(" "));
    }
    deny(await ast({}), "no paths: the workspace");
    assert.equal(await ast({ paths: ["src/*.ts"] }), undefined);
    assert.equal(await ast({ paths: ["src"] }), undefined);
    // the home directory is never walked: the set cannot be named, so it is denied
    await withEnv({ HOME: cwd, USERPROFILE: cwd }, async () => {
      deny(await ast({ paths: ["~"] }), "home walk");
    });
    // a walk past its entry limit leaves the set incomplete; within it, the matched files are named
    assert.equal(
      (await astEditTargets({ paths: ["."] }, { cwd }, 1)).complete,
      false,
    );
    const full = await astEditTargets({ paths: ["**/*.ts"] }, { cwd });
    assert.equal(full.complete, true);
    assert.ok(full.paths.includes(join(cwd, ".factory", "b.ts")));
    assert.ok(full.paths.includes(join(cwd, "src", "a.ts")));
  });
});

void test("omp: an lsp action that writes is denied in a protected run; reads and previews pass", async () => {
  await registeredRun(protectedManifest(), async (cwd) => {
    const omp = fakeOmp();
    ompGuardExtension(omp.api, protectedDeps());
    const ctx = ctxOf(cwd);
    const lsp = (input: Record<string, unknown>) =>
      toolCall(omp, ctx, "lsp", input);
    for (const input of [
      { action: "rename", file: "src/a.ts", line: 1, new_name: "b" },
      { action: "rename_file", file: "src/a.ts", new_name: "src/b.ts" },
      { action: "code_actions", file: "src/a.ts", apply: true },
      { action: "request", payload: "{}" },
    ]) {
      deny(await lsp(input), input.action);
    }
    for (const input of [
      { action: "hover", file: "src/a.ts", line: 1 },
      { action: "rename", file: "src/a.ts", new_name: "b", apply: false },
      { action: "code_actions", file: "src/a.ts" },
    ]) {
      assert.equal(await lsp(input), undefined, input.action);
    }
  });
});

void test("omp: reading skill://name or a .omp skill file counts as loading the skill; an unread one is hinted once per file rule", async () => {
  const hint = async (
    before: [string, Record<string, unknown>][],
    paths: string[],
  ): Promise<string> => {
    const omp = fakeOmp();
    ompGuardExtension(omp.api, deps());
    const ctx = ctxOf(dir());
    for (const [tool, input] of before) {
      assert.equal(await toolCall(omp, ctx, tool, input), undefined);
    }
    const out = await toolCall(omp, ctx, "edit", {
      input: paths.map((p) => `[${p}#A1B2]\n+x`).join("\n"),
    });
    return out?.additionalContext ?? "";
  };
  const adr = "docs/adr/0001-x.md";
  // control: nothing read, the ADR edit is hinted toward system-design
  assert.match(await hint([], [adr]), /system-design/);
  const skillFile =
    "/home/fixture/.omp/agent/plugins/cache/h/foundations/1.0.0/skills/system-design/SKILL.md";
  for (const path of [
    "skill://system-design",
    "skill://system-design/SKILL.md",
    "skill://system-design:1-80",
    "skill://system-design:2-4:raw",
    "skill://system-design:raw:2-4",
    "skill://system-design:raw",
    "skill://system-design:-60",
    "skill://system-design:50-",
    "skill://system-design:50+10",
    "skill://system-design:5-16,960-973",
    "skill://system-design:1-30,:-30",
    "skill://system-design:1-3:raw,9:raw",
    "skill://system-design/SKILL.md:19,59:raw",
    "@skill://system-design",
    skillFile,
    `${skillFile}:raw:1-5`,
    `${skillFile}:1-30,:-30`,
  ]) {
    assert.equal(await hint([["read", { path }]], [adr]), "", path);
  }
  // a different skill, a reference file under the skill, or a non-selector suffix is not the skill
  for (const path of [
    "skill://api-design",
    "skill://system-design/references/x.md",
    "skill://system-design/references/x.md:1-5",
    "skill://system-design:bogus",
    "skill://system-design/SKILL.md.bak",
    `${skillFile}:notes`,
  ]) {
    assert.match(
      await hint([["read", { path }]], [adr]),
      /system-design/,
      path,
    );
  }
  // every header is checked for a hint: both rules fire in one note
  const both = await hint([], [adr, "db/migrate/001_init.sql"]);
  assert.match(both, /ADR/);
  assert.match(both, /expand\/contract/);
});

void test("omp: a child agent is its own agent id under its own real session id; the main agent has none", async () => {
  const emitted: Emitted[] = [];
  const omp = fakeOmp();
  ompGuardExtension(omp.api, deps(emitted));
  const cwd = dir({ "uv.lock": "" });
  const child = ctxOf(cwd, {
    agent: { kind: "sub", id: "reviewer-7", name: "reviewer" },
    sessionManager: { getSessionId: () => "9f3d-child-session" },
  });
  const blocked = await toolCall(omp, child, "bash", {
    command: "pip install x",
  });
  assert.equal(blocked?.block, true);
  await omp.handlers.session_start?.({}, child);
  const main = ctxOf(cwd);
  await toolCall(omp, main, "bash", { command: "pip install x" });
  await omp.handlers.session_start?.({}, main);
  const decisions = emitted.filter(([e]) => e === "guard.decision");
  assert.deepEqual(
    decisions.map(([, a]) => a.session_id),
    ["9f3d-child-session", "0b7c1a52-main"],
  );
  // a child's start is not a session record; the main agent's is
  assert.equal(emitted.filter(([e]) => e === "guard.session").length, 1);
  assert.equal(
    emitted.some(([, a]) => a.session_id === "reviewer-7"),
    false,
    "an agent registry id is never a session id",
  );
});

void test("omp: a risky ask blocks with no UI (fail closed) and never calls the dialog", async () => {
  const emitted: Emitted[] = [];
  const omp = fakeOmp();
  ompGuardExtension(omp.api, deps(emitted));
  const out = await toolCall(omp, ctxOf(dir()), "bash", {
    command: "rm -rf ~/x",
  });
  assert.equal(out?.block, true);
  assert.match(out.reason ?? "", /No UI to confirm/);
  const asks = emitted.filter(([e]) => e === "guard.ask_result");
  assert.equal(asks.length, 1);
  assert.equal(asks[0]?.[1].result, "unavailable");
  assert.equal(asks[0][1].via, "no-ui");
});

void test("omp: confirm gets a timeout, an abort signal and a timeout callback; allow, deny, timeout and cancel are each recorded", async () => {
  const emitted: Emitted[] = [];
  const omp = fakeOmp();
  ompGuardExtension(omp.api, deps(emitted));
  const cwd = dir();
  const seen: { options?: OmpConfirmOptions } = {};
  const ask = (confirm: ConfirmFn) =>
    toolCall(omp, ctxOf(cwd, { confirm }), "bash", { command: "rm -rf ~/x" });

  assert.equal(
    await ask(async (_t, _m, options) => {
      seen.options = options;
      await Promise.resolve();
      return true;
    }),
    undefined,
  );
  assert.equal(seen.options?.timeout, 60_000);
  assert.equal(seen.options.signal instanceof AbortSignal, true);
  assert.equal(typeof seen.options.onTimeout, "function");

  const denied = await ask(async () => {
    await Promise.resolve();
    return false;
  });
  assert.equal(denied?.block, true);
  assert.match(denied.reason ?? "", /The user denied this command/);

  // OMP reports a timeout through the callback; the dialog's own value afterwards may be false or undefined
  for (const value of [false, undefined]) {
    const timedOut = await ask(async (_t, _m, options) => {
      options?.onTimeout?.();
      await Promise.resolve();
      return value;
    });
    assert.equal(timedOut?.block, true);
    assert.match(
      timedOut.reason ?? "",
      /No answer: nobody confirmed this command within 60s/,
    );
  }

  // dismissed or aborted with no timeout is a cancel, not a denial and not a timeout
  const cancelled = await ask(async () => {
    await Promise.resolve();
    return undefined;
  });
  assert.equal(cancelled?.block, true);
  assert.match(cancelled.reason ?? "", /cancelled/);

  const thrown = await ask(() => Promise.reject(new Error("dialog gone")));
  assert.equal(thrown?.block, true);

  assert.deepEqual(
    emitted
      .filter(([e]) => e === "guard.ask_result")
      .map(([, a]) => [a.result, a.via]),
    [
      ["allow", undefined],
      ["deny", undefined],
      ["timeout", undefined],
      ["timeout", undefined],
      ["unavailable", "cancelled"],
      ["unavailable", "cancelled"],
    ],
  );
});

void test("omp: GUARD_ASK_TIMEOUT_MS=0 asks with no timeout", async () => {
  const omp = fakeOmp();
  ompGuardExtension(omp.api, deps());
  const seen: { options?: OmpConfirmOptions } = {};
  await withEnv({ GUARD_ASK_TIMEOUT_MS: "0" }, async () => {
    await toolCall(
      omp,
      ctxOf(dir(), {
        confirm: async (_t, _m, options) => {
          seen.options = options;
          await Promise.resolve();
          return true;
        },
      }),
      "bash",
      { command: "rm -rf ~/x" },
    );
  });
  assert.equal(seen.options?.timeout, undefined);
  assert.equal(seen.options?.onTimeout, undefined);
  assert.equal(seen.options?.signal instanceof AbortSignal, true);
});

void test("omp: shutdown aborts a dialog still open, which then blocks as cancelled; a child's shutdown ends no session", async () => {
  const emitted: Emitted[] = [];
  const omp = fakeOmp();
  ompGuardExtension(omp.api, deps(emitted));
  let opened!: () => void;
  const open = new Promise<void>((resolve) => {
    opened = resolve;
  });
  const held: { signal?: AbortSignal } = {};
  const ctx = ctxOf(dir(), {
    confirm: (_t, _m, options) =>
      new Promise<boolean | undefined>((resolve) => {
        held.signal = options?.signal;
        held.signal?.addEventListener("abort", () => {
          resolve(undefined);
        });
        opened();
      }),
  });
  const call = toolCall(omp, ctx, "bash", { command: "rm -rf ~/x" });
  await open;
  assert.equal(held.signal?.aborted, false);
  await omp.handlers.session_shutdown?.(
    {},
    { ...ctx, agent: { kind: "sub", id: "c1" } },
  );
  assert.equal(held.signal.aborted, true, "any shutdown closes open dialogs");
  const out = await call;
  assert.equal(out?.block, true);
  assert.match(out.reason ?? "", /cancelled/);
  assert.equal(
    emitted.filter(([e]) => e === "guard.ask_result").at(-1)?.[1].via,
    "cancelled",
  );
});

void test("omp: input is processed and passes through untouched", async () => {
  const omp = fakeOmp();
  ompGuardExtension(omp.api, deps());
  const out = await omp.handlers.input?.(
    { text: "/skill:system-design go", source: "interactive" },
    ctxOf(dir()),
  );
  assert.equal(out, undefined);
});

void test("omp: a failing make check on session_stop blocks it with the reason, once; an aborted or already-active stop is left alone", async () => {
  const omp = fakeOmp();
  ompGuardExtension(omp.api, deps());
  const ctx = ctxOf(dir({ Makefile: "check:\n\t@false\n" }));
  process.env.GUARD_STOP_CHECK = "force";
  try {
    const aborted = new AbortController();
    aborted.abort();
    assert.equal(
      await omp.handlers.session_stop?.(
        { stop_hook_active: false, signal: aborted.signal },
        ctx,
      ),
      undefined,
    );
    const stop = (await omp.handlers.session_stop?.(
      { stop_hook_active: false, session_id: "ignored" },
      ctx,
    )) as OmpSessionStopResult | undefined;
    assert.equal(stop?.decision, "block");
    assert.match(stop.reason, /make check failed/);
    assert.equal(
      await omp.handlers.session_stop?.({ stop_hook_active: true }, ctx),
      undefined,
    );
  } finally {
    delete process.env.GUARD_STOP_CHECK;
  }
});

void test("omp: a registered run's result gate blocks the main agent's stop past OMP's continuation cap; a child's stop is exempt", async () => {
  await registeredRun(resultManifest(), async (cwd) => {
    const omp = fakeOmp();
    ompGuardExtension(omp.api, protectedDeps());
    const stop = (await omp.handlers.session_stop?.(
      { stop_hook_active: false },
      ctxOf(cwd),
    )) as OmpSessionStopResult | undefined;
    assert.equal(stop?.decision, "block");
    assert.match(stop.reason, /^Run result gate \(block 1; /);
    // OMP caps `continue` answers at eight; a block is uncapped, so the gate still holds on the tenth stop
    for (let n = 2; n <= 10; n++) {
      const again = (await omp.handlers.session_stop?.(
        { stop_hook_active: true },
        ctxOf(cwd),
      )) as OmpSessionStopResult | undefined;
      assert.equal(again?.decision, "block", `stop ${String(n)}`);
      assert.match(again.reason, new RegExp(`\\(block ${String(n)}; `));
    }
    assert.equal(
      await omp.handlers.session_stop?.(
        { stop_hook_active: false },
        ctxOf(cwd, {
          agent: { kind: "sub", id: "c1" },
          sessionManager: { getSessionId: () => "child-session" },
        }),
      ),
      undefined,
    );
  });
});

void test("omp: tool_result lints every file an edit named, and skips an error result and a non-edit tool", async () => {
  mkdirSync(LINT_ROOT, { recursive: true });
  const root = mkdtempSync(join(LINT_ROOT, "x-"));
  const a = join(root, "a.sh");
  const b = join(root, "b.sh");
  writeFileSync(a, "echo $x\n");
  writeFileSync(b, "echo $y\n");
  const omp = fakeOmp();
  ompGuardExtension(omp.api, {
    ...deps(),
    spawnSync: (_cmd: string, args: readonly string[]) =>
      ({
        status: 1,
        stdout: `SC2086 in ${String(args[0])}\n`,
        stderr: "",
      }) as unknown as SpawnSyncReturns<string>,
  });
  const ctx = ctxOf(root);
  const result = (
    toolName: string,
    input: Record<string, unknown>,
    isError = false,
  ) =>
    omp.handlers.tool_result?.(
      { toolName, toolCallId: "t", input, content: [], isError },
      ctx,
    ) as Promise<{ additionalContext?: string } | undefined>;
  const lint = await result("edit", {
    path: a,
    input: `[${a}#A1B2]\n+x\n\u00b6${b}#C3D4\n+y\n`,
  });
  assert.match(lint?.additionalContext ?? "", /a\.sh/);
  assert.match(lint?.additionalContext ?? "", /b\.sh/);
  assert.equal(
    await result("edit", { path: a, input: `[${a}#A1B2]\n+x\n` }, true),
    undefined,
  );
  assert.equal(await result("bash", { command: "ls" }), undefined);
  assert.equal(existsSync(a), true);
  // tts output goes through the same extension-based lint selection
  assert.match(
    (await result("tts", { text: "x", output_path: a }))?.additionalContext ??
      "",
    /a\.sh/,
  );
  const audio = join(root, "out.mp3");
  writeFileSync(audio, "");
  assert.equal(
    await result("tts", { text: "x", output_path: audio }),
    undefined,
  );
});

void test("omp: an applied ast_edit is linted on the files its resolve reports from the set named before the call", async () => {
  mkdirSync(LINT_ROOT, { recursive: true });
  const root = mkdtempSync(join(LINT_ROOT, "ast-"));
  for (const name of ["a.sh", "b.sh", "c.sh"])
    writeFileSync(join(root, name), "echo $x\n");
  const omp = fakeOmp();
  ompGuardExtension(omp.api, {
    ...deps(),
    spawnSync: (_cmd: string, args: readonly string[]) =>
      ({
        status: 1,
        stdout: `SC2086 in ${String(args[0])}\n`,
        stderr: "",
      }) as unknown as SpawnSyncReturns<string>,
  });
  const ctx = ctxOf(root);
  const result = (
    toolName: string,
    toolCallId: string,
    details: Record<string, unknown>,
    input: Record<string, unknown> = {},
  ) =>
    omp.handlers.tool_result?.(
      { toolName, toolCallId, input, details, content: [], isError: false },
      ctx,
    ) as Promise<{ additionalContext?: string } | undefined>;
  const call = { ops: [{ pat: "x", out: "y" }], paths: ["{a,b}.sh"] };
  assert.equal(
    await omp.handlers.tool_call?.(
      { toolName: "ast_edit", toolCallId: "ast-1", input: call },
      ctx,
    ),
    undefined,
  );
  // the preview writes nothing, so nothing is linted yet
  assert.equal(
    await result(
      "ast_edit",
      "ast-1",
      { totalReplacements: 2, applied: false },
      call,
    ),
    undefined,
  );
  // the details OMP's resolve returns: its own, with the applied action's as `sourceResultDetails`
  const apply = (files: string[]) => ({
    action: "apply",
    reason: "r",
    sourceToolName: "ast_edit",
    sourceResultDetails: { applied: true, files },
  });
  // a discarded or failed resolve lints nothing
  assert.equal(
    await result("resolve", "r-0", { action: "discard", reason: "r" }),
    undefined,
  );
  // a file outside the set named before the call is not this preview's: nothing is linted
  assert.equal(
    await result("resolve", "r-1", apply(["a.sh", "c.sh"])),
    undefined,
  );
  const lint = await result("resolve", "r-2", apply(["a.sh", "b.sh"]));
  assert.match(lint?.additionalContext ?? "", /a\.sh/);
  assert.match(lint?.additionalContext ?? "", /b\.sh/);
  assert.doesNotMatch(lint?.additionalContext ?? "", /c\.sh/);
  // the preview is consumed: a second apply has nothing to lint
  assert.equal(await result("resolve", "r-3", apply(["a.sh"])), undefined);
});

void test("omp: resolve applies a staged action nobody can name, so a protected run denies it; reject and unprotected runs pass", async () => {
  const omp = fakeOmp();
  ompGuardExtension(omp.api, protectedDeps());
  const resolveCall = (ctx: OmpContext, id: string) =>
    toolCall(omp, ctx, "resolve", { reason: "apply it" }, { toolCallId: id });
  // previews staged before the run registered, and more than the adapter keeps
  const before = ctxOf(dir({ "a.ts": "x\n" }));
  for (let i = 0; i < 20; i++) {
    assert.equal(
      await toolCall(
        omp,
        before,
        "ast_edit",
        { ops: [{ pat: "x", out: "y" }], paths: ["a.ts"] },
        { toolCallId: `ast-${String(i)}` },
      ),
      undefined,
    );
  }
  // with no protected run, applying is the user's call as before
  assert.equal(await resolveCall(before, "r-free"), undefined);
  await registeredRun(protectedManifest(), async (cwd) => {
    const ctx = ctxOf(cwd);
    // a preview made under the old policy, an evicted one, or one the adapter never saw: all denied
    deny(await resolveCall(ctx, "r-1"), "resolve after registration");
    const fresh = fakeOmp();
    ompGuardExtension(fresh.api, protectedDeps());
    deny(
      await toolCall(fresh, ctx, "resolve", { reason: "restored" }),
      "resolve with no preview the adapter knows",
    );
    // discarding writes nothing
    assert.equal(
      await toolCall(omp, ctx, "reject", { reason: "not needed" }),
      undefined,
    );
  });
});

void test("omp: registers only OMP's native events, none of Pi's", () => {
  const omp = fakeOmp();
  ompGuardExtension(omp.api, deps());
  assert.deepEqual(Object.keys(omp.handlers).sort(), [
    "input",
    "session_shutdown",
    "session_start",
    "session_stop",
    "tool_call",
    "tool_result",
  ]);
});
