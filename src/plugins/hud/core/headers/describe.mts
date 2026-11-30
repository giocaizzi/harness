// The per-tool headers: what each built-in tool's call shows, as a Described (title, stats, body sections). A tool
// without a header here (MCP tools, the rest) gets the cards' generic one.
import type { Described, Glyphs, ToolCall } from "../look/types.mjs";
import { edit, notebook, write } from "./edits.mjs";
import { agent, webFetch, webSearch } from "./remote.mjs";
import { glob, grep } from "./search.mjs";
import { bash, read } from "./shell.mjs";

// Declared here until the cards' generic.mts (unit S1) lands; the same shape as its export.
export interface DescribeContext {
  readonly cwd: string | null;
  readonly glyphs: Glyphs;
}

type Strategy = (
  call: ToolCall,
  ctx: DescribeContext,
  glyph: string,
) => Described;

const STRATEGIES: Readonly<Record<string, Strategy>> = {
  Bash: (call, _ctx, glyph) => bash(call, glyph),
  Read: (call, ctx) => read(call, ctx.cwd),
  Grep: (call, ctx) => grep(call, ctx.cwd),
  Glob: (call, ctx) => glob(call, ctx.cwd),
  Edit: (call, ctx, glyph) => edit(call, glyph, ctx.cwd),
  MultiEdit: (call, ctx, glyph) => edit(call, glyph, ctx.cwd),
  Write: (call, ctx, glyph) => write(call, glyph, ctx.cwd),
  NotebookEdit: (call, ctx, glyph) => notebook(call, glyph, ctx.cwd),
  Agent: (call, _ctx, glyph) => agent(call, glyph),
  Task: (call, _ctx, glyph) => agent(call, glyph),
  WebFetch: (call, _ctx, glyph) => webFetch(call, glyph),
  WebSearch: (call, _ctx, glyph) => webSearch(call, glyph),
};

export function describe(
  call: ToolCall,
  ctx: DescribeContext,
): Described | null {
  const strategy = Object.hasOwn(STRATEGIES, call.tool)
    ? STRATEGIES[call.tool]
    : undefined;
  return strategy ? strategy(call, ctx, ctx.glyphs.tool(call.tool)) : null;
}
