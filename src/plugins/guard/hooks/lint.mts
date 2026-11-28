// PostToolUse hook: after an edit of a shell script run shellcheck, of a .ps1 PSScriptAnalyzer, and hand
// the findings back as additional context. Formatting is left to `make lint`. Missing linter: skip.

import { lintFile } from "../runtime/services/lint.mjs";
import { pathToFileURL } from "node:url";
import { readFileSync } from "node:fs";
import type { HookInput } from "../runtime/types.mjs";

const entryArg = process.argv[1];
if (entryArg && import.meta.url === pathToFileURL(entryArg).href) {
  try {
    const raw = readFileSync(0, "utf8");
    const parsed = JSON.parse(raw || "{}") as HookInput;
    const out = lintFile(parsed);
    if (out) process.stdout.write(JSON.stringify(out));
  } catch {
    // unreadable payload: nothing to lint
  }
}
