import { type StoredSessionState } from "../services/session-store.mjs";
import {
  fire,
  note,
  preToolUse,
  togglesOf,
  type HandleResult,
} from "./respond.mjs";
import { protectFacts, slashes } from "../services/host-facts.mjs";
import {
  readingsOf,
  realish,
  relativeInside,
  touchedFiles,
} from "./payload.mjs";
import { type HookInput, type HandleDeps, isRecord } from "../types.mjs";
import type { RunContext } from "../services/run-context.mjs";
import { runFacts } from "../services/run-context.mjs";
import { appendDecision } from "../services/telemetry.mjs";
import { rules } from "../../core/rules.mjs";
import { protectedPathHit, evaluateEdit } from "../../core/engine.mjs";

export function onEdit(
  input: HookInput,
  state: StoredSessionState,
  deps: HandleDeps,
  ctx: RunContext,
): HandleResult {
  const facts =
    ctx.state === "registered" ? runFacts(ctx, protectFacts(input.cwd)) : null;
  const toggles = togglesOf(deps, ctx);
  // In an unattended registered run an edit tool never touches a protected path.
  if (facts && toggles["protected-paths"]) {
    const denyEdit = (reason: string): HandleResult => {
      appendDecision(deps.env, { decision: "deny", rule: "protected-path" });
      fire(
        deps,
        "guard.decision",
        {
          rule: "protected-path",
          action: "deny",
          cmd_class: "protected-path",
          tool: input.tool_name ?? "",
          session_id: input.session_id,
          tool_use_id: input.tool_use_id,
        },
        input.cwd,
      );
      return preToolUse("deny", reason, deps.harness);
    };
    const files = touchedFiles(input).map((f) => ({
      name: f.lex,
      raw: f.raw,
      readings: readingsOf(f),
    }));
    const loop = files.find((f) => f.readings.includes(null));
    if (loop !== undefined)
      return denyEdit(
        `${rules.run.protectedWhy} \`${loop.name}\` goes through too many symbolic links to be checked; leave it alone.`,
      );
    // the adapter could not list every file the call writes (a broad walk, a language server's own edit)
    if (isRecord(input.tool_input) && input.tool_input.pathsIncomplete === true)
      return denyEdit(
        `${rules.run.protectedWhy} This call can write files that cannot all be named before it runs; narrow it to named files, or leave it to the owner.`,
      );
    const protect = {
      globs: [...rules.run.protectedPaths, ...(facts.protect?.extra ?? [])],
      registered: facts.protect?.registered ?? [],
      exempt: facts.protect?.exempt ?? [],
    };
    const root = facts.protect?.root ?? protectFacts(input.cwd).root;
    const bases = [...new Set([slashes(root), realish(root) ?? slashes(root)])];
    for (const f of files) {
      for (const file of f.readings) {
        for (const base of bases) {
          const rel = relativeInside(file ?? "", base);
          if (rel === null) continue;
          if (protectedPathHit(rel, protect, rules.run.protectedLimits))
            return denyEdit(
              `${rules.run.protectedWhy} \`${rel}\` is a protected path in this run; leave it to the owner and say on the ticket what should change.`,
            );
        }
      }
    }
  }
  const t = isRecord(input.tool_input) ? input.tool_input : {};
  const reminded = new Set(state.reminded);
  const filePath = t.file_path ?? t.path ?? t.filePath ?? t.Path;
  // a multi-file edit (OMP's hashline headers) names every target in `paths`: each is checked for a hint
  const listed = Array.isArray(t.paths)
    ? t.paths.filter((p): p is string => typeof p === "string")
    : [];
  const candidates = [
    ...new Set([
      ...(typeof filePath === "string" ? [filePath] : []),
      ...listed,
    ]),
  ];
  const contexts: string[] = [];
  for (const path of candidates.length > 0 ? candidates : [undefined]) {
    const d = evaluateEdit({
      path,
      loadedSkills: new Set(state.loaded),
      state: { reminded },
      rules,
      toggles,
    });
    if (!d.remind) continue;
    contexts.push(d.context ?? "");
    fire(
      deps,
      "guard.reminder",
      {
        rule: d.rule,
        cmd_class: "hint",
        tool: input.tool_name ?? "",
        session_id: input.session_id,
        tool_use_id: input.tool_use_id,
      },
      input.cwd,
    );
  }
  state.reminded = [...reminded];
  return contexts.length > 0 ? note(contexts.join("\n\n")) : {};
}
