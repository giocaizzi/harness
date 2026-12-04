// `--review`: the reviews of a PR as `gh pr view --json state,url,reviews` gives them, and what the watch prints.
// Pure: no I/O.
import { isRecord, list, parseJson, text } from "./model.mjs";
import { sanitize } from "./render.mjs";

export interface Review {
  id: string;
  login: string;
  /** APPROVED, CHANGES_REQUESTED, COMMENTED, DISMISSED or PENDING. */
  state: string;
  body: string;
}

export interface ReviewsView {
  state: string;
  url: string;
  reviews: Review[];
}

/** Undefined when the output is not a PR view with a state. */
export function parsePrReviews(raw: string): ReviewsView | undefined {
  const v = parseJson(raw);
  if (!isRecord(v) || typeof v.state !== "string") return undefined;
  const reviews: Review[] = [];
  for (const r of list(v.reviews)) {
    if (!isRecord(r) || text(r.id) === "") continue;
    reviews.push({
      id: text(r.id),
      login: isRecord(r.author) ? text(r.author.login) : "",
      state: text(r.state),
      body: text(r.body),
    });
  }
  return { state: v.state, url: text(v.url), reviews };
}

/** The first review that is not in the baseline and is neither pending nor dismissed. */
export const newReview = (
  reviews: readonly Review[],
  baseline: ReadonlySet<string>,
): Review | undefined =>
  reviews.find(
    (r) =>
      !baseline.has(r.id) && r.state !== "PENDING" && r.state !== "DISMISSED",
  );

/** The lines of a review that ended the watch: its verdict, then the first 20 lines of its body. */
export function reviewLines(pr: string, r: Review): string[] {
  const state = r.state.toLowerCase().replaceAll("_", " ");
  const body = r.body === "" ? [] : r.body.split(/\r?\n/).slice(0, 20);
  return [
    `PR ${pr}: ${state} review by ${sanitize(r.login, 120)}`,
    ...body.map((l) => `  ${sanitize(l, 500)}`),
  ];
}

/** 3 for a review that asks for changes, 0 for any other. */
export const reviewExit = (r: Review): number =>
  r.state === "CHANGES_REQUESTED" ? 3 : 0;
