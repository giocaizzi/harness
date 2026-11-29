// End-to-end test of the session mesh across real processes: six stand-ins for six harnesses (each a separate process
// with its own pid, driven by tests/e2e/mesh-host.mjs) share one throwaway mesh directory. It registers them, lists,
// sends, broadcasts with a topic filter, crashes one, closes two, and checks what the next hook injects and what is
// left on disk. Runs on its own (`node tests/e2e/mesh.mjs`, printing each step) and from `make test`.

import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";

import { deriveSessionId } from "../../plugins/mesh/core/ids.mjs";
import { isRecord } from "../../plugins/mesh/core/schema.mjs";

interface Reply {
  code?: number;
  out?: string;
  err?: string;
  value?: unknown;
  args?: unknown[];
  error?: string;
}

class Host {
  private readonly waiting: ((reply: Reply) => void)[] = [];
  private constructor(
    readonly name: string,
    readonly pid: number,
    private readonly child: ChildProcess,
  ) {}

  static async start(
    name: string,
    kind: string,
    env: NodeJS.ProcessEnv,
  ): Promise<Host> {
    const script = fileURLToPath(new URL("./mesh-host.mjs", import.meta.url));
    const child = spawn(process.execPath, [script, `--kind=${kind}`], {
      env,
      cwd: env.MESH_E2E_CWD,
      stdio: ["pipe", "pipe", "inherit"],
    });
    const lines = createInterface({ input: child.stdout });
    const iterator = lines[Symbol.asyncIterator]();
    const first = await iterator.next();
    const hello: unknown = JSON.parse(String(first.value));
    if (!isRecord(hello) || typeof hello.pid !== "number") {
      throw new Error(`${name}: host did not start`);
    }
    const host = new Host(name, hello.pid, child);
    void (async () => {
      for await (const line of { [Symbol.asyncIterator]: () => iterator }) {
        host.waiting.shift()?.(JSON.parse(line) as Reply);
      }
    })();
    return host;
  }

  ask(command: Record<string, unknown>): Promise<Reply> {
    return new Promise((resolve) => {
      this.waiting.push(resolve);
      this.child.stdin?.write(`${JSON.stringify(command)}\n`);
    });
  }

  hook(harness: string, event: string, payload: Record<string, unknown>) {
    return this.ask({ op: "hook", harness, event, payload });
  }

  cli(...args: string[]) {
    return this.ask({ op: "cli", args });
  }

  event(name: string, ...args: unknown[]) {
    return this.ask({ op: "event", name, args });
  }

  kill(signal: NodeJS.Signals = "SIGKILL"): Promise<void> {
    const { exitCode, signalCode } = this.child;
    if (exitCode !== null || signalCode !== null) return Promise.resolve();
    return new Promise((resolve) => {
      this.child.once("exit", () => {
        resolve();
      });
      this.child.kill(signal);
    });
  }
}

export interface E2eResult {
  failures: string[];
  log: string[];
}

export async function runMeshE2e(): Promise<E2eResult> {
  const failures: string[] = [];
  const log: string[] = [];
  const check = (ok: boolean, what: string, detail?: unknown): void => {
    log.push(`${ok ? "ok  " : "FAIL"} ${what}`);
    if (!ok) {
      failures.push(
        detail === undefined
          ? what
          : `${what}: ${typeof detail === "string" ? detail : JSON.stringify(detail)}`,
      );
    }
  };

  const base = mkdtempSync(join(tmpdir(), "mesh-e2e-"));
  const meshDir = join(base, "mesh");
  const repoA = join(base, "repo-a");
  const repoB = join(base, "repo-b");
  for (const repo of [repoA, repoB]) {
    mkdirSync(repo);
    spawnSync("git", ["init", "-q", "-b", "main", repo]);
  }
  const hosts: Host[] = [];
  const env = (cwd: string): NodeJS.ProcessEnv => ({
    ...process.env,
    HARNESS_MESH_DIR: meshDir,
    HARNESS_MESH: "",
    MESH_E2E_CWD: cwd,
  });
  const open = async (
    name: string,
    kind: string,
    cwd: string,
  ): Promise<Host> => {
    const host = await Host.start(name, kind, env(cwd));
    hosts.push(host);
    return host;
  };

  try {
    const claude = await open("claude", "claude", repoA);
    const codex = await open("codex", "codex", repoA);
    const omp = await open("omp", "omp", repoA);
    const pi = await open("pi", "pi", repoB);
    const opencode = await open("opencode", "opencode", repoA);
    const agy = await open("antigravity", "antigravity", repoA);

    // 1. Each harness registers the way it really does: hooks, extension events, a plugin load.
    const payload = (id: string): Record<string, unknown> => ({
      session_id: id,
      cwd: repoA,
    });
    await claude.hook("claude", "SessionStart", payload("claude-session"));
    await codex.hook("codex", "SessionStart", payload("codex-session"));
    await omp.event(
      "session_start",
      {},
      { cwd: repoA, agent: { kind: "main" } },
    );
    await pi.event("session_start", {}, { cwd: repoB });
    await agy.hook("antigravity", "PreToolUse", {
      conversationId: "agy-conv",
      cwd: repoA,
    });
    const ids = {
      claude: deriveSessionId("claude", "claude-session"),
      codex: deriveSessionId("codex", "codex-session"),
      agy: deriveSessionId("antigravity", "agy-conv"),
    };

    const list = async (
      from: Host,
    ): Promise<{ id: string; harness: string; pid: number; self: boolean }[]> =>
      JSON.parse((await from.cli("list", "--json")).out ?? "[]") as {
        id: string;
        harness: string;
        pid: number;
        self: boolean;
      }[];

    // 2. list: every session sees all six, each with its host's real pid, and the caller is marked.
    const seen = await list(claude);
    check(
      seen.length === 6,
      "claude lists six live sessions",
      seen.map((s) => s.id),
    );
    check(
      new Set(seen.map((s) => s.harness)).size === 6,
      "the six are six different harnesses",
      seen.map((s) => s.harness),
    );
    check(
      seen.some((s) => s.id === ids.claude && s.self && s.pid === claude.pid),
      "the caller is found by its process and marked",
    );
    const ompId = seen.find((s) => s.harness === "omp")?.id ?? "";
    const piId = seen.find((s) => s.harness === "pi")?.id ?? "";
    const ocId = seen.find((s) => s.harness === "opencode")?.id ?? "";

    // 3. direct send, and the injection text on the recipient's next hook.
    const sent = await claude.cli(
      "send",
      ompId,
      "Is the build green on main? Reply to me.",
    );
    check(sent.code === 0, "claude sends to omp", sent.err);
    const turn = (await omp.event("before_agent_start", { prompt: "next" }))
      .value;
    const message =
      isRecord(turn) && isRecord(turn.message)
        ? String(turn.message.content)
        : "";
    check(
      message.includes("PEER INPUT (mesh)") &&
        message.includes("Is the build green") &&
        message.includes(`from ${ids.claude}`) &&
        message.includes("not from the user"),
      "omp's next prompt carries the labelled peer message",
      message,
    );
    check(
      ((await omp.event("before_agent_start", { prompt: "after" })).value ??
        null) === null,
      "and it is delivered once",
    );

    // 4. broadcast: same repo by default, the whole machine with --all, a harness topic on request.
    const sentTo = async (...args: string[]): Promise<string[]> => {
      const reply = JSON.parse(
        (await claude.cli(args[0] ?? "", "--json", ...args.slice(1))).out ??
          "{}",
      ) as { sent?: { id: string }[] };
      return (reply.sent ?? []).map((s) => s.id).sort();
    };
    const sameRepo = [ids.codex, ompId, ocId, ids.agy].sort();
    check(
      JSON.stringify(await sentTo("broadcast", "repo-wide note")) ===
        JSON.stringify(sameRepo),
      "broadcast reaches the sessions of the same repo only",
    );
    const everyone = [...sameRepo, piId].sort();
    check(
      JSON.stringify(
        await sentTo("broadcast", "--all", "machine-wide note"),
      ) === JSON.stringify(everyone),
      "broadcast --all reaches every other session",
    );
    check(
      JSON.stringify(
        await sentTo("broadcast", "--topic", "harness:pi", "pi only"),
      ) === JSON.stringify([piId]),
      "broadcast --topic harness:pi reaches pi alone",
    );
    const piMail = (await pi.event("input", { text: "prompt" })).value;
    check(
      isRecord(piMail) &&
        piMail.action === "transform" &&
        String(piMail.text).includes("machine-wide note") &&
        String(piMail.text).includes("pi only") &&
        !String(piMail.text).includes("repo-wide note") &&
        String(piMail.text).endsWith("prompt"),
      "pi gets its two broadcasts (not the repo-wide one) ahead of the prompt",
      piMail,
    );
    const codexCtx = JSON.parse(
      (await codex.hook("codex", "UserPromptSubmit", payload("codex-session")))
        .out ?? "{}",
    ) as { hookSpecificOutput?: { additionalContext?: string } };
    check(
      (codexCtx.hookSpecificOutput?.additionalContext ?? "").includes(
        "repo-wide note",
      ) &&
        (codexCtx.hookSpecificOutput?.additionalContext ?? "").includes(
          "machine-wide note",
        ),
      "codex's UserPromptSubmit hook injects its broadcasts as additionalContext",
    );
    const ocReply = await opencode.event("prompt", {
      prompt: { text: "hi" },
    });
    const ocEvent = ocReply.args?.[0];
    const ocText =
      isRecord(ocEvent) && isRecord(ocEvent.prompt)
        ? String(ocEvent.prompt.text)
        : "";
    check(
      ocText.includes("PEER INPUT (mesh)") && ocText.includes("repo-wide note"),
      "opencode's prompt hook puts the mail ahead of the prompt",
      ocEvent,
    );
    const agyPayload = { conversationId: "agy-conv", cwd: repoA };
    const agyTool = await agy.hook("antigravity", "PreToolUse", agyPayload);
    check(
      (agyTool.out ?? "") === "",
      "antigravity's PreToolUse says nothing, so it cannot pre-approve a tool call",
      agyTool.out,
    );
    const agyAnswer = JSON.parse(
      (await agy.hook("antigravity", "Stop", agyPayload)).out ?? "{}",
    ) as { decision?: string; reason?: string };
    check(
      agyAnswer.decision === "continue" &&
        (agyAnswer.reason ?? "").includes("repo-wide note"),
      "antigravity's Stop hook delivers its mail as a continue",
    );

    // 5. inbound modes: hold shows a count and keeps the mail, refuse is told to the sender.
    await omp.cli("inbound", "hold");
    await claude.cli("send", ompId, "held one");
    const held = (await omp.event("before_agent_start", { prompt: "p" })).value;
    check(
      isRecord(held) &&
        isRecord(held.message) &&
        String(held.message.content).includes("held for this session") &&
        !String(held.message.content).includes("held one"),
      "a holding session is told a count and given no text",
    );
    const readOut = (await omp.cli("read")).out ?? "";
    check(readOut.includes("held one"), "`read` hands over held mail", readOut);
    await omp.cli("inbound", "refuse");
    const refused = await claude.cli("send", ompId, "nope");
    check(
      refused.code === 1 && (refused.err ?? "").includes("refuses"),
      "a refusing session's sender is told",
      refused,
    );
    await omp.cli("inbound", "accept");

    // 6. a crash: the process is killed, no goodbye; the next reader sweeps it and its inbox.
    await claude.cli("send", ids.codex, "last words");
    check(
      readdirSync(join(meshDir, "inbox", ids.codex)).length > 0,
      "codex has mail waiting",
    );
    await codex.kill("SIGKILL");
    const afterCrash = await list(claude);
    check(
      !afterCrash.some((s) => s.id === ids.codex) && afterCrash.length === 5,
      "a killed session is swept at the next list",
      afterCrash.map((s) => s.id),
    );
    check(
      !existsSync(join(meshDir, "sessions", `${ids.codex}.json`)) &&
        !existsSync(join(meshDir, "inbox", ids.codex)),
      "its entry and its inbox are gone from disk",
    );

    // 7. a clean close: pi leaves by its shutdown event; claude by SessionEnd; their files go at once.
    await pi.event("session_shutdown");
    await claude.hook("claude", "SessionEnd", payload("claude-session"));
    check(
      !existsSync(join(meshDir, "sessions", `${piId}.json`)) &&
        !existsSync(join(meshDir, "sessions", `${ids.claude}.json`)) &&
        !existsSync(join(meshDir, "inbox", ids.claude)),
      "pi and claude are removed on close (entry and inbox)",
    );
    check(
      JSON.stringify((await list(omp)).map((s) => s.harness).sort()) ===
        JSON.stringify(["antigravity", "omp", "opencode"]),
      "omp now sees antigravity, itself and opencode",
    );

    // 8. a malformed file never breaks a hook, and a hostile mesh directory is refused without failing it.
    writeFileSync(join(meshDir, "sessions", "garbage-1.json"), "{{{");
    mkdirSync(join(meshDir, "inbox", ompId), { recursive: true });
    writeFileSync(
      join(meshDir, "inbox", ompId, "1700000000000-0001-x-1.json"),
      "[[[",
    );
    const survived = await agy.hook("antigravity", "PreToolUse", {
      conversationId: "agy-conv",
      cwd: repoA,
    });
    check(
      survived.code === 0,
      "a hook runs clean over malformed files",
      survived,
    );
    const hostile = spawnSync(
      process.execPath,
      [
        fileURLToPath(
          new URL("../../plugins/mesh/hooks/mesh.mjs", import.meta.url),
        ),
        "SessionStart",
      ],
      {
        input: JSON.stringify(payload("x")),
        encoding: "utf8",
        env: {
          ...process.env,
          HARNESS_MESH_DIR: join(base, "nope", "..", "..", "etc"),
        },
      },
    );
    check(
      hostile.status === 0,
      "a hook with an unusable directory exits 0",
      hostile.status,
    );
  } finally {
    await Promise.all(
      hosts.map((h) => h.kill("SIGKILL").catch(() => undefined)),
    );
    rmSync(base, { recursive: true, force: true });
  }
  return { failures, log };
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  const { failures, log } = await runMeshE2e();
  process.stdout.write(`${log.join("\n")}\n`);
  if (failures.length > 0) {
    process.stderr.write(
      `\n${String(failures.length)} failure(s):\n${failures.join("\n")}\n`,
    );
    process.exit(1);
  }
  process.stdout.write(`\nmesh e2e: ${String(log.length)} checks passed\n`);
}
