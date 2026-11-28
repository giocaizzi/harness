import { defined } from "../command/util.mjs";
import { NO_TARGET, segments } from "../command/segments.mjs";
import { GIT_VALUE } from "./titles.mjs";
import { PLAIN_PATH, branchKey } from "./deletes.mjs";
import type {
  GuardRules,
  GuardEnv,
  BranchTarget,
  RunnerFn,
  TagFact,
} from "../types.mjs";
import { commandWords } from "../shell.mjs";

// Tags a `git tag -f <name> [<commit>]` or `git tag -d <name>…` moves or deletes: { dir, name }. Any other release step
// (creating a tag, an annotated or signed one, a tag named like a version, release-please, npm version, another
// host's) has no name, so it never rides on a local one.
const VERSION_TAG = /^v?\d+(?:\.\d+)+/i;
export function tagTargets(
  command: string,
  rules: GuardRules,
  env: GuardEnv = {},
): BranchTarget[] {
  const re = new RegExp(
    defined(rules.skills.find((r) => r.id === "release")).match,
    "i",
  );
  return segments(command, env)
    .filter(({ seg }) => re.test(seg))
    .flatMap(({ words, dir, remote }) => {
      let vals = commandWords(words).map((w) => w.val);
      if (vals[0] === "git") {
        let k = 1;
        while (vals[k]?.startsWith("-"))
          k += GIT_VALUE.has(defined(vals[k])) ? 2 : 1;
        vals = vals.slice(k);
      }
      const opts = vals.slice(1).filter((v) => v.startsWith("-"));
      const names = vals.slice(1).filter((v) => !v.startsWith("-"));
      const del =
        opts.length > 0 && opts.every((o) => /^(?:-d|--delete)$/.test(o));
      const force =
        opts.length > 0 && opts.every((o) => /^(?:-f|--force)$/.test(o));
      const named = del ? names : force ? names.slice(0, 1) : [];
      const ok =
        vals[0] === "tag" &&
        !remote &&
        named.length > 0 &&
        named.every((n) => /^[\w./@+-]+$/.test(n) && !VERSION_TAG.test(n));
      return ok
        ? named.map((name) => ({ dir, name }))
        : [{ dir, name: NO_TARGET }];
    });
}
// A tag no remote has: `git remote` lists none, or `git ls-remote --tags <remote> refs/tags/<name>` is empty on each.
// A failed lookup (offline, auth) counts as on a remote.
export async function tagFact(
  dir: string,
  name: string,
  run: RunnerFn,
): Promise<TagFact> {
  const sh = (argv: string[]) =>
    Promise.resolve()
      .then(() => run(argv))
      .catch(() => null);
  const remotes = await sh(["git", "-C", dir || ".", "remote"]);
  if (remotes == null) return { local: false, why: "git check failed" };
  const found = await Promise.all(
    remotes
      .split(/\r?\n/)
      .filter(Boolean)
      .map((r) =>
        sh([
          "git",
          "-C",
          dir || ".",
          "ls-remote",
          "--tags",
          r,
          `refs/tags/${name}`,
        ]),
      ),
  );
  if (found.some((f) => f == null))
    return { local: false, why: "ls-remote failed" };
  return found.every((f) => !defined(f).trim())
    ? { local: true, why: "" }
    : { local: false, why: "on a remote" };
}
// Tag facts for every tag a command moves or deletes: { [dir|name]: { local, why } }.
export async function tagFacts(
  command: string,
  rules: GuardRules,
  run: RunnerFn,
  env: GuardEnv = {},
): Promise<Record<string, TagFact | undefined>> {
  const targets = [
    ...new Map(
      tagTargets(command, rules, env).map((t): [string, BranchTarget] => [
        branchKey(t),
        t,
      ]),
    ).values(),
  ].filter((t) => t.name !== NO_TARGET && PLAIN_PATH.test(t.dir || "."));
  const facts = await Promise.all(
    targets.map((t) => tagFact(t.dir, t.name, run)),
  );
  return Object.fromEntries(
    targets.map((t, i): [string, TagFact | undefined] => [
      branchKey(t),
      facts[i],
    ]),
  );
}
// Never with a push, a release or a `gh api` write in the same command: `git tag -f foo && git push origin foo`
// publishes it, and a ref write can sit in a quoted field or an `--input` file the text does not show (#208).
const GH_API_WRITE =
  /\bgh\s+api\b[^|;&]*(?:(?:-X|--method)\s*=?\s*(?:POST|PATCH|PUT|DELETE)\b|(?:^|\s)(?:-[fF]|--field|--raw-field|--input)(?:[\s=]|\S)|refs\/tags)/i;
export const localTagsOnly = (
  command: string,
  rules: GuardRules,
  tags: Record<string, TagFact | undefined>,
  env: GuardEnv,
) => {
  const targets = tagTargets(command, rules, env);
  if (
    segments(command, env).some(
      ({ seg }) =>
        /\bgit\b[^|;&]*\bpush\b|\bgh\s+release\b/.test(seg) ||
        GH_API_WRITE.test(seg.replace(/['"\\]/g, "")),
    )
  )
    return false;
  return (
    targets.length > 0 &&
    targets.every((t) => tags[branchKey(t)]?.local === true)
  );
};
