import { randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  normalize,
  resolve,
} from "node:path";
import { fileURLToPath } from "node:url";

const INPUT_LIMIT_BYTES = 64 * 1024;
const INPUT_DEADLINE_MS = 1000;
const LOG_LIMIT_BYTES = 1024 * 1024;
const OBSERVATION_FILE = "observations.ndjson";
const MANIFEST_FILE = "manifest.json";
const LOCK_FILE = "sequence.lock";
const PREPARE_PREFIX = "native-event-observation-";
const OBSERVATION_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const EVENTS = {
  claude: [
    "SessionStart",
    "UserPromptSubmit",
    "Stop",
    "SessionEnd",
    "Notification",
    "PostToolUseFailure",
  ],
  copilot: [
    "sessionStart",
    "userPromptSubmitted",
    "agentStop",
    "sessionEnd",
    "notification",
    "errorOccurred",
  ],
} as const;

const NOTIFICATION_TYPES = new Set([
  "permission_prompt",
  "elicitation_dialog",
  "idle_prompt",
  "auth_success",
  "task_finished",
  "queued_command",
]);
const NOTIFICATION_STATES = new Set([
  "active",
  "closed",
  "dismissed",
  "ended",
  "open",
  "pending",
  "resolved",
  "started",
]);

type ObserverHarness = "claude" | "copilot";

interface ObservationRecord {
  observationId: string;
  sequence: number;
  time: string;
  harness: ObserverHarness;
  event: string;
  notificationType?: string;
  notificationState?: string;
}

interface ObserverManifest {
  version: 1;
  observationId: string;
  outputFile: typeof OBSERVATION_FILE;
  harness: ObserverHarness;
}

type InputRead =
  | { ok: true; bytes: Buffer }
  | { ok: false; reason: "stdin limit" | "stdin deadline" | "stdin read" };

interface OwnedOutput {
  root: string;
  outputPath: string;
  observationId: string;
  harness: ObserverHarness;
}

interface OptionalAllowedValue {
  valid: boolean;
  value?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isHarness(value: string): value is ObserverHarness {
  return value === "claude" || value === "copilot";
}

function pickAllowedValue(
  payload: Record<string, unknown>,
  keys: string[],
  allowed: Set<string>,
): OptionalAllowedValue {
  const present = keys.filter((key) => Object.hasOwn(payload, key));
  if (present.length > 1) return { valid: false };
  const key = present[0];
  if (key === undefined) return { valid: true };
  const value = payload[key];
  if (typeof value !== "string" || !allowed.has(value)) {
    return { valid: false };
  }
  return { valid: true, value };
}

/**
 * Reduce one harness payload to the local observation allowlist.
 */
export function normalizeObservation(
  harness: string,
  event: string,
  payload: unknown,
  observationId: string,
  sequence: number,
  time: string,
): ObservationRecord | undefined {
  if (
    !isHarness(harness) ||
    !EVENTS[harness].some((allowedEvent) => allowedEvent === event) ||
    !isRecord(payload) ||
    !OBSERVATION_ID_PATTERN.test(observationId) ||
    !Number.isSafeInteger(sequence) ||
    sequence < 1 ||
    !Number.isFinite(Date.parse(time)) ||
    new Date(time).toISOString() !== time
  ) {
    return undefined;
  }

  const record: ObservationRecord = {
    observationId,
    sequence,
    time,
    harness,
    event,
  };
  if (
    event !== "Notification" &&
    event !== "notification"
  ) {
    return record;
  }

  const notificationType = pickAllowedValue(
    payload,
    ["notification_type", "notificationType", "type"],
    NOTIFICATION_TYPES,
  );
  const notificationState = pickAllowedValue(
    payload,
    ["notification_state", "notificationState", "state"],
    NOTIFICATION_STATES,
  );
  if (!notificationType.valid || !notificationState.valid) {
    return undefined;
  }
  if (notificationType.value !== undefined) {
    record.notificationType = notificationType.value;
  }
  if (notificationState.value !== undefined) {
    record.notificationState = notificationState.value;
  }
  return record;
}

function writeDiagnostic(message: string): void {
  process.stderr.write(`observer: dropped (${message})\n`);
}

function readBoundedStdin(): Promise<InputRead> {
  return new Promise((resolveInput) => {
    const stream = process.stdin;
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;
    let timer: NodeJS.Timeout;

    const finish = (result: InputRead): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      stream.off("data", onData);
      stream.off("end", onEnd);
      stream.off("error", onError);
      if (!result.ok) stream.destroy();
      resolveInput(result);
    };
    const onData = (chunk: Buffer | string): void => {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += bytes.byteLength;
      if (size > INPUT_LIMIT_BYTES) {
        finish({ ok: false, reason: "stdin limit" });
        return;
      }
      chunks.push(bytes);
    };
    const onEnd = (): void => {
      finish({ ok: true, bytes: Buffer.concat(chunks, size) });
    };
    const onError = (): void => {
      finish({ ok: false, reason: "stdin read" });
    };

    timer = setTimeout(() => {
      finish({ ok: false, reason: "stdin deadline" });
    }, INPUT_DEADLINE_MS);
    stream.on("data", onData);
    stream.once("end", onEnd);
    stream.once("error", onError);
    stream.resume();
  });
}

function comparablePath(path: string): string {
  let result = normalize(resolve(path));
  if (process.platform === "win32") {
    if (result.startsWith("\\\\?\\UNC\\")) {
      result = `\\\\${result.slice(8)}`;
    } else if (result.startsWith("\\\\?\\")) {
      result = result.slice(4);
    }
    return result.toLowerCase();
  }
  return result;
}

function hasExpectedPhysicalPath(path: string): boolean {
  try {
    return comparablePath(realpathSync(path)) === comparablePath(path);
  } catch {
    return false;
  }
}

function isSafeFile(path: string): boolean {
  try {
    const stats = lstatSync(path);
    return (
      stats.isFile() &&
      !stats.isSymbolicLink() &&
      stats.nlink === 1 &&
      hasExpectedPhysicalPath(path)
    );
  } catch {
    return false;
  }
}

function readOwnedOutput(outputArgument: string): OwnedOutput | undefined {
  if (!isAbsolute(outputArgument)) return undefined;
  const outputPath = resolve(outputArgument);
  if (
    outputPath !== outputArgument ||
    basename(outputPath) !== OBSERVATION_FILE
  ) {
    return undefined;
  }

  const root = dirname(outputPath);
  if (
    !basename(root).startsWith(PREPARE_PREFIX) ||
    comparablePath(dirname(root)) !== comparablePath(realpathSync(tmpdir()))
  ) {
    return undefined;
  }
  try {
    const rootStats = lstatSync(root);
    if (
      !rootStats.isDirectory() ||
      rootStats.isSymbolicLink() ||
      !hasExpectedPhysicalPath(root)
    ) {
      return undefined;
    }
  } catch {
    return undefined;
  }

  const manifestPath = join(root, MANIFEST_FILE);
  if (!isSafeFile(manifestPath) || !isSafeFile(outputPath)) {
    return undefined;
  }
  try {
    const manifestBytes = readFileSync(manifestPath);
    if (manifestBytes.byteLength > 1024) return undefined;
    const parsed: unknown = JSON.parse(manifestBytes.toString("utf8"));
    if (
      !isRecord(parsed) ||
      parsed.version !== 1 ||
      parsed.outputFile !== OBSERVATION_FILE ||
      typeof parsed.harness !== "string" ||
      !isHarness(parsed.harness) ||
      typeof parsed.observationId !== "string" ||
      !OBSERVATION_ID_PATTERN.test(parsed.observationId) ||
      Object.keys(parsed).length !== 4
    ) {
      return undefined;
    }
    return {
      root,
      outputPath,
      observationId: parsed.observationId,
      harness: parsed.harness,
    };
  } catch {
    return undefined;
  }
}

function sameFile(
  left: ReturnType<typeof lstatSync>,
  right: ReturnType<typeof fstatSync>,
): boolean {
  return (
    left.isFile() &&
    right.isFile() &&
    left.nlink === 1 &&
    right.nlink === 1 &&
    left.dev === right.dev &&
    left.ino === right.ino
  );
}

function nextSequence(
  contents: Buffer,
  owned: OwnedOutput,
): number | undefined {
  if (contents.byteLength === 0) return 1;
  if (contents[contents.byteLength - 1] !== 0x0a) return undefined;
  const lines = contents.toString("utf8").slice(0, -1).split("\n");
  let sequence = 1;
  for (const line of lines) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return undefined;
    }
    if (
      !isRecord(parsed) ||
      parsed.observationId !== owned.observationId ||
      parsed.sequence !== sequence ||
      parsed.harness !== owned.harness ||
      typeof parsed.event !== "string" ||
      typeof parsed.time !== "string"
    ) {
      return undefined;
    }
    const normalized = normalizeObservation(
      owned.harness,
      parsed.event,
      parsed,
      owned.observationId,
      sequence,
      parsed.time,
    );
    if (
      normalized === undefined ||
      JSON.stringify(normalized) !== JSON.stringify(parsed)
    ) {
      return undefined;
    }
    sequence += 1;
  }
  return Number.isSafeInteger(sequence) ? sequence : undefined;
}

function addRecord(owned: OwnedOutput, record: ObservationRecord): boolean {
  const lockPath = join(owned.root, LOCK_FILE);
  const lockToken = `${randomUUID()}\n`;
  try {
    writeFileSync(lockPath, lockToken, { flag: "wx", mode: 0o600 });
  } catch {
    return false;
  }

  try {
    const before = lstatSync(owned.outputPath);
    if (
      !before.isFile() ||
      before.isSymbolicLink() ||
      before.nlink !== 1 ||
      !hasExpectedPhysicalPath(owned.outputPath) ||
      before.size > LOG_LIMIT_BYTES
    ) {
      return false;
    }
    const contents = readFileSync(owned.outputPath);
    if (contents.byteLength !== before.size) return false;
    const sequence = nextSequence(contents, owned);
    if (sequence === undefined) return false;
    const normalized = normalizeObservation(
      record.harness,
      record.event,
      record,
      record.observationId,
      sequence,
      new Date().toISOString(),
    );
    if (normalized === undefined) return false;
    const line = Buffer.from(`${JSON.stringify(normalized)}\n`, "utf8");
    if (contents.byteLength + line.byteLength > LOG_LIMIT_BYTES) return false;

    const descriptor = openSync(
      owned.outputPath,
      constants.O_WRONLY | constants.O_APPEND,
    );
    try {
      const opened = fstatSync(descriptor);
      const current = lstatSync(owned.outputPath);
      if (
        !sameFile(before, opened) ||
        !sameFile(current, opened) ||
        opened.size !== contents.byteLength ||
        !hasExpectedPhysicalPath(owned.outputPath)
      ) {
        return false;
      }
      return writeSync(descriptor, line) === line.byteLength;
    } finally {
      closeSync(descriptor);
    }
  } catch {
    return false;
  } finally {
    try {
      if (readFileSync(lockPath, "utf8") === lockToken) unlinkSync(lockPath);
    } catch {
      // Abandon the disposable observation if local files become unsafe.
    }
  }
}

function writeJsonExclusive(path: string, value: unknown): void {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, {
    flag: "wx",
    mode: 0o600,
  });
}

function windowsCommandQuote(value: string): string {
  return `"${value}"`;
}

function powershellQuote(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function claudeSettings(scriptPath: string, outputPath: string): unknown {
  const hooks = Object.fromEntries(
    EVENTS.claude.map((event) => [
      event,
      [
        {
          hooks: [
            {
              type: "command",
              command: [
                windowsCommandQuote(process.execPath),
                windowsCommandQuote(scriptPath),
                "record",
                "claude",
                event,
                windowsCommandQuote(outputPath),
              ].join(" "),
              timeout: 3,
            },
          ],
        },
      ],
    ]),
  );
  return { hooks };
}

function copilotHooks(scriptPath: string, outputPath: string): unknown {
  const hooks = Object.fromEntries(
    EVENTS.copilot.map((event) => [
      event,
      [
        {
          type: "command",
          powershell: [
            "&",
            powershellQuote(process.execPath),
            powershellQuote(scriptPath),
            "record",
            "copilot",
            event,
            powershellQuote(outputPath),
          ].join(" "),
          timeoutSec: 3,
        },
      ],
    ]),
  );
  return { version: 1, hooks };
}

function prepare(harness: ObserverHarness): string {
  if (process.platform !== "win32") {
    throw new Error("Windows only");
  }
  const createdRoot = mkdtempSync(join(tmpdir(), PREPARE_PREFIX));
  const root = realpathSync(createdRoot);
  const rootStats = lstatSync(root);
  if (!rootStats.isDirectory() || rootStats.isSymbolicLink()) {
    throw new Error("Unsafe observation root");
  }
  const outputPath = join(root, OBSERVATION_FILE);
  const observationId = randomUUID();
  writeJsonExclusive(join(root, MANIFEST_FILE), {
    version: 1,
    observationId,
    outputFile: OBSERVATION_FILE,
    harness,
  } satisfies ObserverManifest);
  writeFileSync(outputPath, "", { flag: "wx", mode: 0o600 });

  const scriptPath = fileURLToPath(import.meta.url);
  if (harness === "claude") {
    writeJsonExclusive(
      join(root, "claude-settings.json"),
      claudeSettings(scriptPath, outputPath),
    );
    process.stdout.write(
      [
        "Windows-only disposable native-event observation prepared.",
        `Observation root: ${root}`,
        `Claude per-session settings: ${join(root, "claude-settings.json")}`,
        `Local NDJSON output: ${outputPath}`,
        'Per-session only: claude --settings "<settings path>"',
        "Do not use an existing account or provider.",
        "Use only an explicitly isolated, account-free test environment.",
        "If unavailable, do not launch.",
        "No CLI launched; trust was not auto-accepted; native UI is unverified.",
        "Delete this disposable directory when finished.",
      ].join("\n") + "\n",
    );
    return root;
  }

  const copilotHome = join(root, "copilot-home");
  const hooksDirectory = join(copilotHome, "hooks");
  mkdirSync(copilotHome, { mode: 0o700 });
  mkdirSync(hooksDirectory, { mode: 0o700 });
  writeJsonExclusive(
    join(hooksDirectory, "hooks.json"),
    copilotHooks(scriptPath, outputPath),
  );
  process.stdout.write(
    [
      "Windows-only disposable native-event observation prepared.",
      `Observation root: ${root}`,
      `Throwaway COPILOT_HOME: ${copilotHome}`,
      `Copilot hooks config: ${join(hooksDirectory, "hooks.json")}`,
      `Local NDJSON output: ${outputPath}`,
      `$env:COPILOT_HOME = ${powershellQuote(copilotHome)}`,
      "Set COPILOT_HOME in this PowerShell session only.",
      "Do not use an existing account or provider.",
      "Use only an explicitly isolated, account-free test environment.",
      "If unavailable, do not launch.",
      "No CLI launched; trust was not auto-accepted; native UI is unverified.",
      "Delete this disposable directory when finished.",
    ].join("\n") + "\n",
  );
  return root;
}

async function record(
  harness: string,
  event: string,
  outputArgument: string,
): Promise<void> {
  if (process.platform !== "win32") {
    writeDiagnostic("Windows only");
    return;
  }
  if (!isHarness(harness)) {
    writeDiagnostic("invalid event configuration");
    return;
  }
  const owned = readOwnedOutput(outputArgument);
  if (owned === undefined || owned.harness !== harness) {
    writeDiagnostic("unsafe output");
    return;
  }

  const input = await readBoundedStdin();
  if (!input.ok) {
    writeDiagnostic(input.reason);
    return;
  }
  let payload: unknown;
  try {
    payload = JSON.parse(input.bytes.toString("utf8"));
  } catch {
    writeDiagnostic("invalid payload");
    return;
  }

  const candidate = normalizeObservation(
    harness,
    event,
    payload,
    owned.observationId,
    1,
    new Date().toISOString(),
  );
  if (candidate === undefined) {
    writeDiagnostic("event not allowlisted");
    return;
  }
  if (!addRecord(owned, candidate)) {
    writeDiagnostic(
      existsSync(join(owned.root, LOCK_FILE))
        ? "output busy or capped"
        : "unsafe output",
    );
  }
}

function usage(): string {
  return [
    "Usage:",
    "  node scripts/observe-native-events.mjs prepare claude|copilot",
    "  node scripts/observe-native-events.mjs record claude|copilot " +
      "<event> <owned-output-file>",
  ].join("\n");
}

async function main(args: string[]): Promise<number> {
  const [action, harness, event, outputPath] = args;
  const selectedHarness = harness ?? "";
  if (action === "prepare" && args.length === 2 && isHarness(selectedHarness)) {
    try {
      prepare(selectedHarness);
      return 0;
    } catch {
      process.stderr.write("observer: preparation failed\n");
      return 1;
    }
  }
  if (
    action === "record" &&
    harness !== undefined &&
    event !== undefined &&
    outputPath !== undefined &&
    args.length === 4
  ) {
    try {
      await record(harness, event, outputPath);
      return 0;
    } catch {
      writeDiagnostic("recording failed");
      return 0;
    }
  }
  process.stderr.write(`${usage()}\n`);
  return 2;
}

const isEntry =
  process.argv[1] !== undefined &&
  comparablePath(process.argv[1]) ===
    comparablePath(fileURLToPath(import.meta.url));

if (isEntry) {
  process.exitCode = await main(process.argv.slice(2));
}
