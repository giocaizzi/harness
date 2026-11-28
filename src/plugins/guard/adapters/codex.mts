import { CODEX_RULES } from "../core/constants.mjs";
import { isRecord } from "../runtime/types.mjs";
import {
  openSync,
  fstatSync,
  readSync,
  closeSync,
  readFileSync,
} from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { codexRules, nativeAsk } from "../core/engine.mjs";
import { rules } from "../core/rules.mjs";

export function codexReviewer(transcript: string): string | undefined {
  const ctx = transcript
    .split("\n")
    .filter((l) => l.includes('"turn_context"'))
    .pop();
  if (!ctx) return undefined;
  try {
    const parsed: unknown = JSON.parse(ctx);
    if (
      isRecord(parsed) &&
      isRecord(parsed.payload) &&
      typeof parsed.payload.approvals_reviewer === "string"
    ) {
      return parsed.payload.approvals_reviewer;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

const TAIL_BYTES = 256 * 1024;

export function tail(path: string, bytes: number = TAIL_BYTES): string {
  const fd = openSync(path, "r");
  try {
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - bytes);
    const buf = Buffer.alloc(size - start);
    readSync(fd, buf, 0, buf.length, start);
    const text = buf.toString("utf8");
    return start ? text.slice(text.indexOf("\n") + 1) : text;
  } finally {
    closeSync(fd);
  }
}

export function codexAsks(
  env: NodeJS.ProcessEnv,
  transcriptPath?: string,
): ((command: string, rule: string) => boolean) | null {
  try {
    if (!transcriptPath) return null;
    const home = env.CODEX_HOME ?? join(homedir(), ".codex");
    if (
      readFileSync(join(home, "rules", CODEX_RULES), "utf8") !==
      codexRules(rules)
    ) {
      return null;
    }
    if (codexReviewer(tail(transcriptPath)) !== "user") return null;
    return (command: string, rule: string) => nativeAsk(command, rule, rules);
  } catch {
    return null;
  }
}
