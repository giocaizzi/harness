import { inputText } from "../command/util.mjs";
// A subagent spawn that bypasses the typed agents: the built-in Plan agent, an untyped spawn on a judgement-tier model,
// or a typed agent whose model the spawn overrides. A once-per-session hint per case, never a deny.
// `tool`: the spawn tool, lower-cased (`spawn_agent` is Codex, whose built-in roles share bare names with ours).
export function evaluateRouting({ type, model, effort, tool, state, rules, toggles = {}, }) {
    if (toggles.hints === false)
        return { action: "allow" };
    const r = rules.routing;
    const t = inputText(type ?? "")
        .trim()
        .toLowerCase();
    const m = inputText(model ?? "").trim();
    const e = inputText(effort ?? "")
        .trim()
        .toLowerCase();
    const name = r.aliases[t] ?? t;
    const builtin = tool === "spawn_agent" && r.codexBuiltin.includes(t);
    const typed = builtin
        ? undefined
        : r.typed.find((q) => q === name || (!name.includes(":") && q.endsWith(`:${name}`)));
    let rule, say;
    if (r.plan.includes(t)) {
        rule = "routing-plan";
        say = `the built-in ${String(type)} agent runs on the session's model. Planning, design and investigation go to a \`dev-tools:driver\` spawn with a plan-only brief`;
    }
    else if (r.untyped.includes(t) || (!t && m)) {
        if (m && new RegExp(r.judgementModel, "i").test(m)) {
            rule = "routing-model";
            say = `an untyped spawn on ${m} does judgement work outside the typed agents. Give it to \`dev-tools:driver\` (\`dev-tools:escalate\` after two failures) without a \`model\``;
        }
        else if (!m && t) {
            rule = "routing-untyped";
            say = `an untyped \`${String(type)}\` spawn without a model runs on \`CLAUDE_CODE_SUBAGENT_MODEL\` or the session's model, which a \`/model\` switch re-prices. Spawn a typed agent: \`dev-tools:scout\` for lookups, \`dev-tools:worker\` for routine edits, \`dev-tools:driver\` for judgement`;
        }
    }
    else if (typed) {
        const allowed = r.overrides[typed] ?? {};
        const fits = allowed.model && new RegExp(`\\b(?:${allowed.model})\\b`, "i").test(m);
        const modelOk = fits && (!allowed.modelNeeds || e === allowed.modelNeeds);
        const over = [
            m &&
                !modelOk &&
                `\`model: ${m}\`${fits ? ` without \`effort: ${String(allowed.modelNeeds)}\`` : ""}`,
            e && !(allowed.effort ?? []).includes(e) && `\`effort: ${e}\``,
        ].filter(Boolean);
        if (over.length) {
            rule = "routing-override";
            say = `\`${String(type)}\` carries its model and effort in its definition, and this spawn's ${over.join(" and ")} overrides it. Drop ${over.length > 1 ? "them" : "it"} from the spawn`;
        }
    }
    if (!rule || state.reminded.has(rule))
        return { action: "allow" };
    state.reminded.add(rule);
    return {
        action: "allow",
        rule,
        remind: true,
        context: `Routing hint: ${String(say)} (\`${r.skill}\`).`,
    };
}
