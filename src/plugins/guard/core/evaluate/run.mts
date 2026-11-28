import {
  changesLabels,
  ghBuildsLabelFlag,
  touchesApprovalLabel,
} from "../features/label-guard.mjs";
import { ghHidden, ghUnseen } from "../features/gh-obfuscation.mjs";
import { protectedWrite } from "../features/protected-paths.mjs";
import type {
  RunFacts,
  GuardRules,
  CommandDecision,
  GuardEnv,
} from "../types.mjs";

export function evaluateRunLabels(
  command: string,
  run: RunFacts | null | undefined,
  rules: GuardRules,
): CommandDecision | null {
  if (!run) return null;
  // In a registered unattended run the agent never touches the approval label: with an owner token it would count as the owner's.
  const labelDeny = (name: string): CommandDecision => ({
    action: "deny",
    rule: "run-label",
    reason: `${rules.run.labelWhy} The \`${name}\` label is registered for this run; it is the owner's to apply or remove, so ask on the ticket instead.`,
  });
  const approvalHit = run.labels?.approval;
  if (approvalHit && touchesApprovalLabel(command, approvalHit))
    return labelDeny(approvalHit);
  if (ghHidden(command))
    return {
      action: "deny",
      rule: "run-label",
      reason: `${rules.run.labelWhy} This command may run \`gh\` under a spelling the guard cannot read (another letter case, an escape, a glob or brace list); spell \`gh\` literally.`,
    };
  if (ghUnseen(command, rules))
    return {
      action: "deny",
      rule: "run-label",
      reason: `${rules.run.ghUnseenWhy} Use gh's own subcommand (\`gh issue|pr|api …\`) instead of an alias or extension.`,
    };
  // Nor the protected labels, nor the takeover label: an approver sets it to hand the ticket to an attended run.
  const otherHit = [
    ...(run.labels?.protected ?? []),
    ...(run.labels?.takeover === undefined ? [] : [run.labels.takeover]),
  ].find((name) => touchesApprovalLabel(command, name));
  if (otherHit !== undefined) return labelDeny(otherHit);
  return null;
}

export function evaluateProtectedPaths(
  command: string,
  run: RunFacts | null | undefined,
  env: GuardEnv,
  rules: GuardRules,
): CommandDecision | null {
  if (!run) return null;
  // Nor a protected path (the floor, the registration's globs, AGENT_RUN_PROTECTED_PATHS) through a shell write.
  const shielded = protectedWrite(
    command,
    {
      ...run.protect,
      globs: [...rules.run.protectedPaths, ...(run.protect?.extra ?? [])],
      registered: run.protect?.registered ?? [],
      exempt: run.protect?.exempt ?? [],
    },
    env,
    rules.run.protectedLimits,
  );
  if (shielded?.target)
    return {
      action: "deny",
      rule: "protected-path",
      reason: `${rules.run.protectedWhy} \`${shielded.target}\` is a protected path in this run; leave it to the owner and say on the ticket what should change.`,
    };
  if (shielded?.unsure)
    return {
      action: "deny",
      rule: "protected-path",
      reason: `${rules.run.protectedWhy} The guard could not check this command's writes within its limits (${shielded.unsure}), so it denies them; split the command into smaller ones.`,
    };
  return null;
}

export function evaluateRunConfig(
  command: string,
  run: RunFacts | null | undefined,
  rules: GuardRules,
): CommandDecision | null {
  if (!run?.unsure) return null;
  // A registration that requires labels but names none fails closed: every label change is denied.
  if (changesLabels(command))
    return {
      action: "deny",
      rule: "run-config",
      reason: `${rules.run.unsureWhy} Every label change is denied in this run until the registration names its labels; ask on the ticket instead.`,
    };
  if (ghBuildsLabelFlag(command))
    return {
      action: "deny",
      rule: "run-config",
      reason: `${rules.run.unsureWhy} This \`gh issue|pr create|edit\` has a subcommand or flag the shell builds at run time, which could add a label. Spell the subcommand and flags literally, quote every value, and pass a body as a value or with a literal \`--body-file\` path.`,
    };
  return null;
}
