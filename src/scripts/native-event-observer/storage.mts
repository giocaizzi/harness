import { randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
  writeSync,
  type Stats,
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
import type { ObservationRecord, ObserverHarness } from "./normalize.mjs";
import { normalizeObservation } from "./normalize.mjs";

const LOG_LIMIT_BYTES = 1024 * 1024;
const OBSERVATION_FILE = "observations.ndjson";
const MANIFEST_FILE = "manifest.json";
const LOCK_FILE = "sequence.lock";
const PREPARE_PREFIX = "native-event-observation-";
const OBSERVATION_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

interface ObserverManifest {
  version: 1;
  observationId: string;
  outputFile: typeof OBSERVATION_FILE;
  harness: ObserverHarness;
}

export interface OwnedOutput {
  root: string;
  outputPath: string;
  observationId: string;
  harness: ObserverHarness;
}

export interface NewObservationOutput {
  root: string;
  outputPath: string;
  observationId: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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

export function writeJsonExclusive(path: string, value: unknown): void {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, {
    flag: "wx",
    mode: 0o600,
  });
}

export function createObservationOutput(
  harness: ObserverHarness,
): NewObservationOutput {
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
  return { root, outputPath, observationId };
}

export function readOwnedOutput(
  outputArgument: string,
): OwnedOutput | undefined {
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
      (parsed.harness !== "claude" && parsed.harness !== "copilot") ||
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

function sameFile(left: Stats, right: Stats): boolean {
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

export function addRecord(
  owned: OwnedOutput,
  record: ObservationRecord,
): boolean {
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

export function hasObservationLock(owned: OwnedOutput): boolean {
  return existsSync(join(owned.root, LOCK_FILE));
}
