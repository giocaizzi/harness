// Who a broadcast reaches. There is no subscription state: a session's topics are read off its registry entry, and
// the sender picks the filter. The default is the sender's own repository (its working directory outside a repo).

import type { SessionEntry } from "./types.mjs";

type TopicSubject = Pick<
  SessionEntry,
  "repo" | "cwd" | "branch" | "harness" | "name"
>;

/** The topics one entry answers to. */
export const topicsOf = (entry: TopicSubject): string[] => [
  `repo:${entry.repo ?? entry.cwd}`,
  `cwd:${entry.cwd}`,
  ...(entry.branch === null ? [] : [`branch:${entry.branch}`]),
  `harness:${entry.harness}`,
  `name:${entry.name}`,
];

/** What the broadcast's `--all` and `--topic` flags asked for. */
export interface TopicRequest {
  all?: boolean;
  topic?: string;
}

/**
 * The filter a broadcast from `sender` uses: `*` for the whole machine, an explicit `kind:value` topic, or the
 * sender's repository.
 */
export function topicFilter(
  sender: Pick<SessionEntry, "repo" | "cwd">,
  request: TopicRequest,
): string {
  if (request.all === true) return "*";
  const topic = request.topic?.trim() ?? "";
  if (topic.length > 0) return topic;
  return `repo:${sender.repo ?? sender.cwd}`;
}

/** Whether `entry` is addressed by `filter`. */
export const matchesTopic = (entry: TopicSubject, filter: string): boolean =>
  filter === "*" || topicsOf(entry).includes(filter);
