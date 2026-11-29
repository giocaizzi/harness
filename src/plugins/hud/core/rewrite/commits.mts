import { type FeatureOptions } from "./settings.mjs";
import { glyphed, link, pass } from "./scan.mjs";
import { GLYPH } from "./glyphs.mjs";
import { SHA } from "./paths.mjs";
import type { ForgeRepoInfo, Facts } from "../types.mjs";
import { mark } from "../markup.mjs";

export function commitUrl(r: ForgeRepoInfo | null, sha: string): string | null {
  if (!r) return null;
  if (r.forge === "github")
    return `https://${r.host ?? "github.com"}/${r.path ?? ""}/commit/${sha}`;
  if (r.forge === "gitlab")
    return `https://${r.host ?? "gitlab.com"}/${r.path ?? ""}/-/commit/${sha}`;
  return `https://dev.azure.com/${r.org ?? ""}/${r.project ?? ""}/_git/${r.repo ?? ""}/commit/${sha}`;
}

function formatCommitToken(
  sha: string,
  ft: FeatureOptions,
  here: ForgeRepoInfo | null,
  facts: Facts,
): string {
  if (!sha) return "";
  if (facts.commit(sha) !== true) return sha;
  const label = mark("sha", glyphed(GLYPH.commit, ft, sha), ft.colour);
  const url = commitUrl(here, sha);
  return url ? link(label, url) : label;
}

export function rewriteCommits(
  text: string,
  ft: FeatureOptions,
  here: ForgeRepoInfo | null,
  facts: Facts,
): string {
  return pass(text, SHA, (sha) => formatCommitToken(sha, ft, here, facts));
}

export const commits = rewriteCommits;

export const ISO =
  /(?<![\w:-])(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?(?![\w:])/g;
export const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;
