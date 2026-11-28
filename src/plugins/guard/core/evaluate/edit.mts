import { bare, inputText } from "../command/util.mjs";
import { hint } from "./advice.mjs";
import type { EditEvaluationInput, CommandDecision } from "../types.mjs";

// An edit (any harness's edit or write tool) to a path a `files` rule watches: a once-per-session skill hint.
export function evaluateEdit({
  path,
  loadedSkills = new Set<string>(),
  state,
  rules,
  toggles = {},
}: EditEvaluationInput): CommandDecision {
  if (toggles.skills === false) return { action: "allow" };
  const p = inputText(path ?? "").replace(/\\/g, "/");
  const rule = (rules.files ?? []).find((r) =>
    new RegExp(r.match, "i").test(p),
  );
  const loaded = new Set([...loadedSkills].map(bare));
  if (
    !rule ||
    rule.skills.some((s) => loaded.has(s)) ||
    state.reminded.has(rule.id)
  )
    return { action: "allow" };
  state.reminded.add(rule.id);
  return { action: "allow", rule: rule.id, remind: true, context: hint(rule) };
}
