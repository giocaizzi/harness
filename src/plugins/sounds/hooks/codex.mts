#!/usr/bin/env node
// Codex Stop hook: sounds' turn and context alerts. Codex's Stop payload names the turn and its rollout
// (`transcript_path`); the rollout holds the turn's start (`task_started`), errors and token counts against the
// model's context window. The finished turn plays its default clip (macOS only) and the notices go back as
// `systemMessage`, which Codex shows as a warning. Named only by .generated/codex/hooks.json (from
// hooks/codex-only.json); never fails the hook.
import { isCodexHookPayload, isRecord, stop } from "../adapters/codex.mjs";
import { pathToFileURL } from "node:url";
import type { CodexStopResult } from "../adapters/types.mjs";
import { CLIPS } from "../core/alerts.mjs";
import { afplay } from "../adapters/play.mjs";
import { join } from "node:path";
import { tmpdir } from "node:os";

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  let input = "";
  process.stdin.on("data", (chunk: Buffer | string) => {
    input += typeof chunk === "string" ? chunk : chunk.toString("utf8");
  });
  process.stdin.on("end", () => {
    let out: CodexStopResult = {};
    try {
      const parsed: unknown = JSON.parse(input);
      if (isRecord(parsed) && parsed.hook_event_name === "PermissionRequest") {
        const clip = CLIPS.soundNeedsInput;
        if (clip !== null) afplay(clip); // no decision: Codex prompts
      } else if (isCodexHookPayload(parsed)) {
        const dataDir =
          [process.env.PLUGIN_DATA, process.env.CLAUDE_PLUGIN_DATA].find(
            (value) => value !== undefined && value.length > 0,
          ) ?? join(tmpdir(), "giocaizzi-sounds");
        out = stop(parsed, { dataDir });
      }
    } catch {
      // fail open: a missing rollout or bad payload plays nothing
    }
    process.stdout.write(JSON.stringify(out));
  });
}
