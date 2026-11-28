import { evaluateProtectedPaths, evaluateRunConfig, evaluateRunLabels, } from "./run.mjs";
import { deniedBy, evaluateRiskyCommand } from "../features/risky.mjs";
import { evaluatePushScan } from "../features/push-scan.mjs";
import { evaluatePrBatch } from "../features/pr-batch.mjs";
import { badTitle } from "../features/titles.mjs";
import { evaluateHostStrain } from "./host.mjs";
import { evaluateSkillAndToolAdvice } from "./advice.mjs";
// `readTool`: the harness has a file-read tool (all but Codex), so a shell read gets a once-per-session hint.
// `worktrees`, `branches`, `pushes`, `regenerable`: facts the adapters gather (worktreeFacts, branchFacts, pushFacts,
// regenFacts).
export function evaluateCommand({ command, loadedSkills = new Set(), state, host = {}, env = {}, worktrees = {}, branches = {}, pushes = {}, regenerable = {}, refs = {}, remoteDeletes = {}, pushScan = {}, prBatch = {}, tags = {}, stack = null, early = null, python = null, readTool = false, run = null, rules, toggles = {}, }) {
    // A rule switched off is skipped where it is evaluated, so it never hides an enabled one on the same command.
    const on = (id) => toggles[id] !== false;
    const runLabelDecision = on("run-labels")
        ? evaluateRunLabels(command, run, rules)
        : null;
    if (runLabelDecision)
        return runLabelDecision;
    const protectedPathDecision = on("protected-paths")
        ? evaluateProtectedPaths(command, run, env, rules)
        : null;
    if (protectedPathDecision)
        return protectedPathDecision;
    const runConfigDecision = on("run-labels")
        ? evaluateRunConfig(command, run, rules)
        : null;
    if (runConfigDecision)
        return runConfigDecision;
    // Hard denies come first and fire every time, like the title guard. A `when` rule denies only in a repo
    // that adopted that manager; elsewhere it lets the command through with a once-per-session note.
    const denied = on("python") ? deniedBy(command, rules) : undefined;
    if (denied && (!denied.when || denied.when === python))
        return { action: "deny", rule: denied.id, reason: denied.why };
    const note = denied && !state.reminded.has(denied.id) ? denied.id : null;
    // A secret in the push is a deny that no risky ask on the same command may hide: approving that ask would send it.
    const scanDecision = on("push-scan")
        ? evaluatePushScan(command, rules, pushScan)
        : null;
    if (scanDecision?.action === "deny")
        return scanDecision;
    const riskyDecision = on("risky")
        ? evaluateRiskyCommand(command, rules, env, worktrees, regenerable, branches, refs, pushes, remoteDeletes)
        : null;
    if (riskyDecision)
        return riskyDecision;
    if (scanDecision)
        return scanDecision;
    // A create that carries an open PR's commits to the default branch is denied before the pr-batch check: the stack
    // message names the fix.
    if (on("stack-hint") && stack?.below && stack.verb === "create") {
        const { number, branch } = stack.below;
        return {
            action: "deny",
            rule: "stack",
            reason: rules.stack.deny
                .replaceAll("<n>", String(number))
                .replaceAll("<below>", branch)
                .replaceAll("<default>", stack.base ?? "")
                .replaceAll("<head>", stack.head ?? "HEAD"),
        };
    }
    const batch = on("pr-batch") ? evaluatePrBatch(rules, prBatch) : {};
    if (batch.decision)
        return batch.decision;
    const title = on("title") ? badTitle(command, rules) : null;
    if (title !== null) {
        return {
            action: "deny",
            rule: "title",
            reason: `"${title}" is not a Conventional Commit header (${rules.titles.why}). ` +
                `Use \`type(scope): lowercase description\` with type in ${rules.titles.types.join(", ")}; footers (BREAKING CHANGE, Co-Authored-By) go in the body/PR description. Then retry.`,
        };
    }
    const hostDecision = on("host")
        ? evaluateHostStrain(command, host, rules, state)
        : null;
    if (hostDecision)
        return hostDecision;
    const advice = evaluateSkillAndToolAdvice({
        command,
        env,
        loadedSkills,
        note,
        python,
        readTool,
        rules,
        stack,
        early,
        state,
        tags,
        toggles,
    });
    const context = [batch.hint, advice.context].filter(Boolean).join("\n");
    return {
        ...advice,
        ...(context ? { context } : {}),
        ...(batch.accepted ? { prBatch: batch.accepted } : {}),
    };
}
