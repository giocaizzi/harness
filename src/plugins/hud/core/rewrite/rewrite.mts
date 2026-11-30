import { type SettingsOutput } from "./settings.mjs";
import { rewriteSecrets } from "./masking.mjs";
import { rewriteUrls } from "./urls.mjs";
import { rewriteWorkItems } from "./work-items.mjs";
import { rewritePaths } from "./paths.mjs";
import { rewriteCommits } from "./commits.mjs";
import { rewriteTimes } from "./times.mjs";
import { rewriteStatuses } from "./statuses.mjs";
import type { RewriteContext, Facts } from "../types.mjs";

export function rewrite(
  text: string,
  o: SettingsOutput,
  ctx: RewriteContext,
  facts: Facts,
): string {
  if (!text) return text;
  const f = o.f;
  let t = text;
  if (f.replySecrets)
    t = rewriteSecrets(t, f.replySecrets, ctx.streaming === true);
  if (f.replyUrls) t = rewriteUrls(t, f.replyUrls, ctx.repo, o.refColour);
  if (f.replyRefs)
    t = rewriteWorkItems(
      t,
      f.replyRefs,
      ctx.repo,
      facts,
      f.replyState,
      o.refColour,
    );
  if (f.replyPaths || f.replyFileLinks) t = rewritePaths(t, o, facts, ctx);
  if (f.replyCommits) t = rewriteCommits(t, f.replyCommits, ctx.repo, facts);
  if (f.replyTimes)
    t = rewriteTimes(t, f.replyTimes, o.timeFormat, ctx.now ?? Date.now());
  if (f.replyStatus) t = rewriteStatuses(t, f.replyStatus);
  return t;
}
