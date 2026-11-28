// Shared rule engine for the Claude Code mod and the Copilot adapters.
// Pure functions: adapters gather facts (command, loaded skills, host, usage) and
// apply the decision. `state.reminded` (a Set) is mutated: each rule fires once
// per session ("remind once, then let it through").

export { OPAQUE, analysis, executable, gitPlain } from "./command/analysis.mjs";
export { badTitle, titlesOf } from "./features/titles.mjs";
export { deniedBy, deniedDir } from "./features/risky.mjs";
export { cdDirs, expandLoops } from "./command/segments.mjs";
export {
  branchFact,
  branchFacts,
  branchTargets,
  regenFacts,
  regenerableName,
  removalEntries,
  removalTargets,
  worktreeFact,
  worktreeFacts,
} from "./features/deletes.mjs";
export { isTempPath } from "./command/temp-paths.mjs";
export { tagFact, tagFacts, tagTargets } from "./features/tags.mjs";
export {
  refFact,
  refFacts,
  refTargets,
  remoteDeleteFact,
  remoteDeleteFacts,
  remoteDeleteTargets,
} from "./features/remote-refs.mjs";
export { pushScanFacts, resetPushScanCache } from "./features/push-scan.mjs";
export { prBatchFacts } from "./features/pr-batch.mjs";
export {
  stackEarlyFacts,
  stackEarlyTargets,
  stackFacts,
  stackTargets,
} from "./features/stack.mjs";
export { pushFacts } from "./features/lease-push.mjs";
export { unattendedSet } from "./features/unattended.mjs";
export { shellEdit } from "./features/shell-edit.mjs";
export {
  protectedPathHit,
  protectedWrite,
} from "./features/protected-paths.mjs";
export { pureRead } from "./features/pure-read.mjs";
export { ghHidden, ghUnseen } from "./features/gh-obfuscation.mjs";
export { touchesApprovalLabel } from "./features/label-guard.mjs";
export { evaluateCommand } from "./evaluate/command.mjs";
export { evaluateEdit } from "./evaluate/edit.mjs";
export { evaluateRouting } from "./evaluate/routing.mjs";
export { evaluateSpawn, throttleMode, usageLevel } from "./evaluate/spawn.mjs";
export { hostJudged, isHeavy, isRisky } from "./evaluate/host.mjs";
export { codexRules, nativeAsk, opencodeAsks } from "./features/native-ask.mjs";
export { previewCommand, withPreview } from "./features/preview.mjs";
export { cmdClass } from "./telemetry-class.mjs";
