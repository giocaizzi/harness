// pi extension: the plugins' agents (scout, escalate, api-reviewer) as a `subagent` tool, since pi has no subagents.
// Each call runs the agent in its own `pi -p --no-session` process with the agent's prompt appended and its tools
// narrowed, on the session's model at the agent's effort; the final text comes back as the tool result. Loaded from the root package.json.
import { loadAgents } from "./agents.mjs";
import { depthOf, piArgs, piCommand, run } from "./child.mjs";
import { registerAskQuestionTool } from "./ask-question.mjs";
import { MAX_DEPTH } from "./constants.mjs";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { registerToolOnce } from "./tool-registration.mjs";
/** Register the `subagent` tool on a pi extension host. */
export default function subagentExtension(pi, deps = {}) {
    registerAskQuestionTool(pi);
    const agents = (deps.loadAgents ?? loadAgents)();
    if (!agents.length)
        return;
    const list = agents.map((a) => `- ${a.name}: ${a.description}`).join("\n");
    const tool = {
        name: "subagent",
        label: "Subagent",
        description: `Run a task in a separate pi session as one of these agents, and get its final answer:\n${list}`,
        parameters: {
            type: "object",
            properties: {
                agent: {
                    type: "string",
                    enum: agents.map((a) => a.name),
                    description: "Agent name",
                },
                task: {
                    type: "string",
                    description: "Self-contained brief: goal, scope, what to report",
                },
            },
            required: ["agent", "task"],
        },
        async execute(id, params, signal, onUpdate, ctx) {
            const agent = agents.find((a) => a.name === params.agent);
            if (!agent) {
                throw new Error(`Unknown agent ${params.agent}; one of ${agents.map((a) => a.name).join(", ")}`);
            }
            if (depthOf() >= MAX_DEPTH) {
                throw new Error(`Subagents nest at most ${String(MAX_DEPTH)} deep; return the split to your caller instead of spawning ${agent.name}`);
            }
            if (depthOf() > 0 &&
                (params.agent === "driver" || params.agent === "escalate")) {
                throw new Error(`A subagent cannot spawn another ${params.agent}: you are already running at the judgement tier. Plan or investigate directly, then fan edits out to workers.`);
            }
            const dir = mkdtempSync(join(tmpdir(), "pi-subagent-"));
            try {
                const file = join(dir, `${agent.name}.md`);
                writeFileSync(file, agent.prompt);
                const model = ctx?.model
                    ? `${ctx.model.provider}/${ctx.model.id}`
                    : undefined;
                // The child's model and thinking level, before it starts, for extensions that show them (hud).
                onUpdate?.({
                    content: [],
                    details: {
                        model,
                        ...(agent.thinking ? { thinking: agent.thinking } : {}),
                    },
                });
                const configuredSession = process.env.GUARD_PARENT_SESSION;
                const session = configuredSession !== undefined && configuredSession.length > 0
                    ? configuredSession
                    : ctx?.sessionManager?.getSessionId?.();
                const r = await (deps.run ?? run)([
                    ...piCommand(process.argv[1]),
                    ...piArgs(agent, params.task, file, model),
                ], ctx?.cwd, signal, { session, agent: `${agent.name}-${id}` });
                if (r.code !== 0) {
                    throw new Error(`${agent.name} failed (exit ${String(r.code)}): ${(r.err || r.out).trim().slice(-2000)}`);
                }
                return {
                    content: [{ type: "text", text: r.out.trim() || "(no output)" }],
                    details: undefined,
                };
            }
            finally {
                rmSync(dir, { recursive: true, force: true });
            }
        },
    };
    registerToolOnce(pi, "subagent", tool);
}
