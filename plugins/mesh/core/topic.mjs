// Who a broadcast reaches. There is no subscription state: a session's topics are read off its registry entry, and
// the sender picks the filter. The default is the sender's own repository, which spans all its worktrees (its
// working directory outside a repo); `worktree:<path>` narrows it to one.
/** The topics one entry answers to. */
export const topicsOf = (entry) => [
    `repo:${entry.repo ?? entry.cwd}`,
    ...(entry.worktree === null ? [] : [`worktree:${entry.worktree}`]),
    `cwd:${entry.cwd}`,
    ...(entry.branch === null ? [] : [`branch:${entry.branch}`]),
    `harness:${entry.harness}`,
    `name:${entry.name}`,
];
/**
 * The filter a broadcast from `sender` uses: `*` for the whole machine, an explicit `kind:value` topic, or the
 * sender's repository.
 */
export function topicFilter(sender, request) {
    if (request.all === true)
        return "*";
    const topic = request.topic?.trim() ?? "";
    if (topic.length > 0)
        return topic;
    return `repo:${sender.repo ?? sender.cwd}`;
}
/** Whether `entry` is addressed by `filter`. */
export const matchesTopic = (entry, filter) => filter === "*" || topicsOf(entry).includes(filter);
