import { gitDirs } from "../command/analysis.mjs";
import { defined } from "../command/util.mjs";
import { removalEntries } from "./deletes.mjs";
import type { GuardRules, GuardEnv, StringValue } from "../types.mjs";

// Blast radius: a read-only argv (no shell) that shows what a risky command would touch, or null.
// Only plain path tokens are passed through; anything with shell syntax gets no preview.
const SAFE_TOKEN = /^[\w./~@%+=:,-]+$/;

export function previewCommand(
  ruleId: string,
  command: string,
  rules?: GuardRules,
  env: GuardEnv = {},
): string[] | null {
  // `git -C DIR` previews DIR; a DIR with shell syntax gets no preview.
  const dirs = gitDirs(command);
  if (
    ["reset", "force"].includes(ruleId) &&
    !dirs.every((d) => SAFE_TOKEN.test(defined(d)))
  )
    return null;
  const git = ["git", ...dirs.flatMap((d) => ["-C", d])];
  if (ruleId === "reset") return [...git, "status", "--short"];
  if (ruleId === "force")
    return [...git, "log", "--oneline", "-n", "10", "HEAD..@{u}"];
  if (ruleId === "rm" && rules) {
    // The delete's own targets, resolved through cd, ~ and variables; this machine's only.
    const entries = removalEntries(command, rules, env).filter(
      (e) => !e.remote,
    );
    const paths = entries.map((e) => e.target);
    if (
      !paths.length ||
      !paths.every((p) => SAFE_TOKEN.test(p) && !p.startsWith("~"))
    )
      return null;
    return ["du", "-sh", "--", ...paths];
  }
  return null;
}

// Append a preview (first 12 lines) to an ask reason.
export function withPreview(reason: string, output: StringValue): string {
  const lines = String(output ?? "")
    .trim()
    .split("\n")
    .filter(Boolean);
  if (!lines.length) return reason;
  const more = lines.length > 12 ? `\n… ${String(lines.length - 12)} more` : "";
  return `${reason}\nWould affect:\n${lines.slice(0, 12).join("\n")}${more}`;
}
