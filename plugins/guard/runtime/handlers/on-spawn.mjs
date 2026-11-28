import {} from "../services/session-store.mjs";
import { fire, note, togglesOf } from "./respond.mjs";
import { isRecord } from "../types.mjs";
import { rules } from "../../core/rules.mjs";
import { evaluateRouting } from "../../core/engine.mjs";
export function onSpawn(input, state, deps, ctx) {
    const t = isRecord(input.tool_input) ? input.tool_input : {};
    const reminded = new Set(state.reminded);
    const typeVal = t.subagent_type ?? t.agent_type ?? t.agentName ?? t.TypeName;
    const modelVal = t.model ?? t.Model;
    const d = evaluateRouting({
        type: typeof typeVal === "string" ? typeVal : undefined,
        model: typeof modelVal === "string" ? modelVal : undefined,
        effort: typeof t.effort === "string" ? t.effort : undefined,
        tool: (input.tool_name ?? "").toLowerCase(),
        state: { reminded },
        rules,
        toggles: togglesOf(deps, ctx),
    });
    state.reminded = [...reminded];
    if (!d.remind)
        return {};
    fire(deps, "guard.reminder", {
        rule: d.rule,
        cmd_class: "routing",
        tool: input.tool_name ?? "",
        session_id: input.session_id,
        tool_use_id: input.tool_use_id,
    }, input.cwd);
    return note(d.context ?? "");
}
