import { bare } from "../command/util.mjs";
import { matchable } from "../command/analysis.mjs";
import { localTagsOnly } from "../features/tags.mjs";
import { SHELL_READ } from "../features/pure-read.mjs";
import { shellEdit } from "../features/shell-edit.mjs";
import type {
  SkillRule,
  GuardEnv,
  GuardRules,
  StackFact,
  StackEarlyFact,
  SessionState,
  TagFact,
  CommandDecision,
} from "../types.mjs";
import type { RuleId } from "../toggles.mjs";

export const hint = (rule: Pick<SkillRule, "why" | "skills">) =>
  `Skill hint (${rule.why}): load ${rule.skills.map((s) => `\`${s}\``).join(" or ")} if this task is that work.`;

interface SkillAndToolAdviceInput {
  command: string;
  env: GuardEnv;
  loadedSkills: Iterable<string>;
  note: string | null;
  python: string | null;
  readTool: boolean;
  rules: GuardRules;
  stack: StackFact | null;
  early: StackEarlyFact | null;
  state: SessionState;
  tags: Record<string, TagFact | undefined>;
  toggles: Partial<Record<RuleId, boolean>>;
}

export function evaluateSkillAndToolAdvice({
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
}: SkillAndToolAdviceInput): CommandDecision {
  const on = (id: RuleId): boolean => toggles[id] !== false;
  const loaded = new Set([...loadedSkills].map(bare));
  // Moving or deleting a tag no remote has is local bookkeeping, not a release.
  const rule = on("skills")
    ? rules.skills.find(
        (r) =>
          new RegExp(r.match, "i").test(matchable(command)) &&
          !(r.id === "release" && localTagsOnly(command, rules, tags, env)),
      )
    : undefined;
  if (
    rule &&
    !rule.skills.some((s) => loaded.has(s)) &&
    !state.reminded.has(rule.id)
  ) {
    state.reminded.add(rule.id);
    if (rule.remind)
      return {
        action: "allow",
        rule: rule.id,
        remind: true,
        context: hint(rule),
      };
    return {
      action: "deny",
      rule: rule.id,
      reason:
        `AGENTS.md requires a skill here (${rule.why}). Load ${rule.skills.map((s) => `\`${s}\``).join(" or ")} ` +
        "first, then retry the same command.",
    };
  }
  if (
    !note &&
    on("stack-hint") &&
    stack?.below &&
    stack.verb !== "create" &&
    !state.reminded.has("stack")
  ) {
    state.reminded.add("stack");
    const { number, branch } = stack.below;
    const context = `Stack hint: ${rules.stack.why}`
      .replaceAll("<n>", String(number))
      .replaceAll("<below>", branch)
      .replaceAll("<default>", stack.base ?? "");
    return { action: "allow", rule: "stack", remind: true, context };
  }
  if (!note && on("stack-hint") && early && !state.reminded.has(early.key)) {
    state.reminded.add(early.key);
    const text =
      early.kind === "branch" ? rules.stack.branch : rules.stack.push;
    const context = `Stack hint: ${text}`
      .replaceAll("<n>", String(early.below.number))
      .replaceAll("<below>", early.below.branch)
      .replaceAll("<start>", early.start ?? "")
      .replaceAll("<new>", early.branch)
      .replaceAll("<branch>", early.branch)
      .replaceAll("<default>", early.base);
    return {
      action: "allow",
      rule: early.kind === "branch" ? "stack-branch" : "stack-push",
      remind: true,
      context,
    };
  }
  if (
    !note &&
    on("hints") &&
    readTool &&
    !state.reminded.has("read") &&
    SHELL_READ.test(command)
  ) {
    state.reminded.add("read");
    return {
      action: "allow",
      rule: "read",
      remind: true,
      context:
        "Read files with the harness's read tool, not cat/head/tail/sed: it shows line numbers, pages large files and a wrong path is a plain error, not a failed shell command.",
    };
  }
  if (
    !note &&
    on("hints") &&
    !state.reminded.has("edit") &&
    shellEdit(command, env)
  ) {
    state.reminded.add("edit");
    return {
      action: "allow",
      rule: "edit",
      remind: true,
      context:
        "Edit files with the harness's edit tool, not sed -i, perl -pi, inline Python or shell redirects: the post-edit lint and the docs and skill hints run only on edit tools.",
    };
  }
  if (!note) return { action: "allow" };
  state.reminded.add(note);
  const uses = python
    ? `This repo uses ${python}`
    : "This directory has no uv project";
  return {
    action: "allow",
    rule: note,
    context: `${uses}, so \`${note}\` is allowed here; uv is preferred where the repo adopts it.`,
  };
}
