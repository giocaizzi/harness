// A file path in a header title, per `toolPathStyle`. repo: `<repo> › dir/file` under the session's directory (a
// worktree as `<repo>[<name>]`), `~/dir/file` under home, else absolute; the directory part is dim and shrinks from its
// left when the title is too wide, so the file name stays. relative: the path relative to the session's directory, as
// before.
import { shortPath } from "../rewrite/paths.mjs";
import type { Span } from "../look/types.mjs";
import type { DescribeContext } from "../cards/generic.mjs";
import { rel } from "./common.mjs";

const slash = (p: string): string => p.replace(/\\/g, "/");

export function pathTitle(
  path: string,
  ctx: Pick<DescribeContext, "cwd" | "home" | "pathStyle">,
): Span[] {
  if (ctx.pathStyle !== "repo" || !path) return [{ text: rel(path, ctx.cwd) }];
  const abs = slash(path);
  const root = ctx.cwd ? slash(ctx.cwd).replace(/\/+$/, "") : "";
  const under = root !== "" && abs.startsWith(root + "/");
  const { prefix, name } = shortPath(
    abs,
    under ? root : null,
    ctx.home ?? undefined,
  );
  return prefix
    ? [{ text: prefix, dim: true, shrink: true }, { text: name }]
    : [{ text: name }];
}
