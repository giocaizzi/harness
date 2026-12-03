import assert from "node:assert/strict";
import { test } from "node:test";
import { plain } from "../look/text.mjs";
import type {
  CallStatus,
  Described,
  Glyphs,
  Line,
  Span,
  ToolCall,
} from "../look/types.mjs";
import { describe } from "./describe.mjs";
import type { DescribeContext } from "./describe.mjs";

const make = (icons: Record<string, string>): Glyphs => ({
  tool: (name) => icons[name] ?? "",
  status: () => "",
});
const unicode = make({
  Bash: "$",
  Edit: "✎",
  MultiEdit: "✎",
  Write: "✎",
  Agent: "⇶",
  Task: "⇶",
  WebFetch: "⊕",
  WebSearch: "⊕",
  NotebookEdit: "✎",
});
const ctx: DescribeContext = { cwd: "/repo", glyphs: unicode };
const none: DescribeContext = { cwd: "/repo", glyphs: make({}) };

const call = (
  tool: string,
  input: unknown,
  output?: unknown,
  status: CallStatus = output === undefined ? "running" : "ok",
): ToolCall => ({
  tool,
  input,
  output,
  status,
  elapsedMs: null,
  startedAt: null,
});

function must(d: Described | null): Described {
  assert.ok(d);
  return d;
}

const text = (rowsOf: readonly Line[]): string[] => rowsOf.map(plain);
// Looked up through functions so assert.equal on one never narrows the next lookup.
const sec = (
  d: Described,
  i: number,
): Described["sections"][number] | undefined => d.sections[i];
const at = (d: Described, s: number, r: number, c: number): Span | undefined =>
  d.sections[s]?.rows[r]?.[c];
const titleSpan = (d: Described, i: number): Span | undefined => d.title[i];
const statSpan = (d: Described, i: number): Span | undefined => d.stats[i];
const body = (d: Described, i = 0): string[] => text(d.sections[i]?.rows ?? []);

void test("no header for MCP and unknown tools", () => {
  assert.equal(describe(call("mcp__x__y", {}, "out"), ctx), null);
  assert.equal(describe(call("toString", {}), ctx), null);
});

void test("Bash: description title, command row, output then stderr, interrupted", () => {
  const d = must(
    describe(
      call(
        "Bash",
        { command: "ls -la", description: "List files" },
        { stdout: "a\nb\n", stderr: "warn\n", interrupted: true },
      ),
      ctx,
    ),
  );
  assert.equal(d.framed, true);
  assert.equal(plain(d.title), "List files");
  assert.equal(d.intent, "ls -la");
  assert.deepEqual(body(d, 0), ["$ ls -la"]);
  assert.equal(sec(d, 0)?.keep, "head");
  assert.equal(sec(d, 1)?.label, "Output");
  assert.equal(sec(d, 1)?.keep, "tail");
  assert.deepEqual(body(d, 1), ["a", "b", "warn", "interrupted"]);
  assert.equal(at(d, 1, 2, 0)?.tone, "error");
  assert.equal(at(d, 1, 3, 0)?.dim, true);
});

void test("Bash: running, empty output, error string, no glyph", () => {
  const running = must(describe(call("Bash", { command: "sleep 9" }), ctx));
  assert.equal(plain(running.title), "Bash");
  assert.equal(running.sections.length, 1);
  const empty = must(
    describe(
      call(
        "Bash",
        { command: "true" },
        { stdout: "", stderr: "", interrupted: false },
      ),
      ctx,
    ),
  );
  assert.equal(empty.sections.length, 1);
  const failed = must(
    describe(call("Bash", { command: "x" }, "boom\nbang", "error"), ctx),
  );
  assert.equal(sec(failed, 1)?.label, "Output");
  assert.deepEqual(body(failed, 1), ["boom", "bang"]);
  assert.equal(at(failed, 1, 0, 0)?.tone, "error");
  const bare = must(describe(call("Bash", { command: "ls" }), none));
  assert.deepEqual(body(bare, 0), ["ls"]);
});

const file = (n: number, start: number, total: number): unknown => ({
  type: "text",
  file: {
    filePath: "/repo/src/app.ts",
    content: "",
    numLines: n,
    startLine: start,
    totalLines: total,
  },
});

void test("Read: relative path, line count, partial range, error, running", () => {
  const input = { file_path: "/repo/src/app.ts" };
  const whole = must(describe(call("Read", input, file(10, 1, 10)), ctx));
  assert.equal(whole.framed, false);
  assert.equal(plain(whole.title), "Read src/app.ts");
  assert.equal(titleSpan(whole, 0)?.bold, true);
  assert.equal(titleSpan(whole, 0)?.tone, "claude");
  assert.equal(plain(whole.stats), "10 lines");
  assert.equal(whole.intent, "src/app.ts");
  assert.deepEqual(whole.sections, []);
  const one = must(describe(call("Read", input, file(1, 1, 1)), ctx));
  assert.equal(plain(one.stats), "1 line");
  const part = must(describe(call("Read", input, file(20, 5, 100)), ctx));
  assert.equal(plain(part.stats), "lines 5-24");
  const outside = must(
    describe(call("Read", { file_path: "/etc/hosts" }, file(2, 1, 2)), ctx),
  );
  assert.equal(plain(outside.title), "Read /etc/hosts");
  const bad = must(
    describe(call("Read", input, "File does not exist", "error"), ctx),
  );
  assert.deepEqual(body(bad), ["File does not exist"]);
  assert.equal(at(bad, 0, 0, 0)?.tone, "error");
  const running = must(describe(call("Read", input), ctx));
  assert.equal(plain(running.stats), "");
  assert.deepEqual(running.sections, []);
});

void test("Grep: content mode tree, stats and singulars", () => {
  const d = must(
    describe(
      call(
        "Grep",
        // The fixture greps for NOTE, not the to-do keyword: the repo's to-do workflow reads that word anywhere.
        { pattern: "NOTE", path: "/repo/src" },
        {
          mode: "content",
          filenames: [],
          numFiles: 0,
          numLines: 3,
          content:
            "/repo/src/app.ts:9:// NOTE: remove\n/repo/src/b.ts:1:NOTE a\n/repo/src/b.ts:4:\tNOTE b",
        },
      ),
      ctx,
    ),
  );
  assert.equal(d.framed, false);
  assert.equal(plain(d.title), "Grep: NOTE in src");
  assert.equal(plain(d.stats), "3 matches · 2 files");
  assert.deepEqual(body(d), [
    "├─ src/app.ts",
    "   *9│// NOTE: remove",
    "└─ src/b.ts",
    "   *1│NOTE a",
    "   *4│  NOTE b",
  ]);
  assert.equal(sec(d, 0)?.keep, "head");
  assert.equal(at(d, 0, 1, 0)?.tone, "claude");
  assert.equal(at(d, 0, 1, 1)?.dim, true);
  const one = must(
    describe(
      call(
        "Grep",
        { pattern: "x" },
        {
          mode: "content",
          filenames: [],
          numFiles: 1,
          numLines: 1,
          content: "a.ts:2:x",
        },
      ),
      ctx,
    ),
  );
  assert.equal(plain(one.title), "Grep: x in .");
  assert.equal(plain(one.stats), "1 match · 1 file");
  assert.deepEqual(body(one), ["└─ a.ts", "   *2│x"]);
});

void test("Grep: files_with_matches, count, empty, error, running", () => {
  const files = must(
    describe(
      call(
        "Grep",
        { pattern: "x" },
        {
          mode: "files_with_matches",
          filenames: ["/repo/a.ts", "/repo/b.ts"],
          numFiles: 2,
        },
      ),
      ctx,
    ),
  );
  assert.equal(plain(files.stats), "2 files");
  assert.deepEqual(body(files), ["├─ a.ts", "└─ b.ts"]);
  const count = must(
    describe(
      call(
        "Grep",
        { pattern: "x" },
        {
          mode: "count",
          filenames: [],
          numFiles: 2,
          content: "/repo/a.ts:3\n/repo/b.ts:1",
        },
      ),
      ctx,
    ),
  );
  assert.equal(plain(count.stats), "4 matches · 2 files");
  assert.deepEqual(body(count), ["├─ a.ts  3", "└─ b.ts  1"]);
  const empty = must(
    describe(
      call(
        "Grep",
        { pattern: "x" },
        { mode: "files_with_matches", filenames: [], numFiles: 0 },
      ),
      ctx,
    ),
  );
  assert.equal(plain(empty.stats), "0 files");
  assert.deepEqual(empty.sections, []);
  const bad = must(
    describe(call("Grep", { pattern: "(" }, "regex error", "error"), ctx),
  );
  assert.deepEqual(body(bad), ["regex error"]);
  const running = must(describe(call("Grep", { pattern: "x" }), ctx));
  assert.deepEqual(running.sections, []);
  assert.equal(plain(running.stats), "");
});

void test("Glob: title, hits, singular, empty, error", () => {
  const d = must(
    describe(
      call(
        "Glob",
        { pattern: "**/*.ts" },
        { filenames: ["/repo/a.ts", "/x/b.ts"], numFiles: 2 },
      ),
      ctx,
    ),
  );
  assert.equal(d.framed, false);
  assert.equal(plain(d.title), 'Find: "**/*.ts"');
  assert.equal(plain(d.stats), "2 hits");
  assert.deepEqual(body(d), ["a.ts", "/x/b.ts"]);
  const one = must(
    describe(call("Glob", { pattern: "a" }, { filenames: ["/repo/a"] }), ctx),
  );
  assert.equal(plain(one.stats), "1 hit");
  const none0 = must(
    describe(call("Glob", { pattern: "a" }, { filenames: [] }), ctx),
  );
  assert.equal(plain(none0.stats), "0 hits");
  assert.deepEqual(none0.sections, []);
  const bad = must(
    describe(call("Glob", { pattern: "a" }, "nope", "error"), ctx),
  );
  assert.deepEqual(body(bad), ["nope"]);
});

const patch = [
  {
    oldStart: 1,
    oldLines: 3,
    newStart: 1,
    newLines: 4,
    lines: [" a", "-b", "+B", "+C", " d"],
  },
];

void test("Edit: framed title, plus/minus stats, patch, path; MultiEdit alike", () => {
  const input = { file_path: "/repo/src/app.ts" };
  const d = must(
    describe(
      call("Edit", input, {
        filePath: "/repo/src/app.ts",
        structuredPatch: patch,
      }),
      ctx,
    ),
  );
  assert.equal(d.framed, true);
  assert.equal(plain(d.title), "✎ Edit: src/app.ts");
  assert.equal(titleSpan(d, 1)?.bold, true);
  assert.equal(plain(d.stats), "⟨+2/-1⟩");
  assert.equal(statSpan(d, 1)?.tone, "success");
  assert.equal(statSpan(d, 3)?.tone, "error");
  assert.equal(d.patch?.length, 1);
  assert.equal(d.path, "/repo/src/app.ts");
  assert.deepEqual(d.sections, []);
  const multi = must(
    describe(call("MultiEdit", input, { structuredPatch: patch }), ctx),
  );
  assert.equal(plain(multi.title), "✎ Edit: src/app.ts");
  const running = must(describe(call("Edit", input), ctx));
  assert.equal(plain(running.stats), "");
  assert.equal(running.patch, undefined);
  const bad = must(
    describe(call("Edit", input, "String not found", "error"), ctx),
  );
  assert.deepEqual(body(bad), ["String not found"]);
  const invalid = must(
    describe(call("Edit", input, { structuredPatch: [{ lines: 1 }] }), ctx),
  );
  assert.equal(invalid.patch, undefined);
  const bare = must(
    describe(call("Edit", input, { structuredPatch: patch }), none),
  );
  assert.equal(plain(bare.title), "Edit: src/app.ts");
});

void test("Write: create shows numbered rows, update carries the patch", () => {
  const input = { file_path: "/repo/new.txt", content: "one\ntwo\n" };
  const d = must(
    describe(
      call("Write", input, {
        type: "create",
        filePath: "/repo/new.txt",
        content: "one\ntwo\n",
        structuredPatch: [],
      }),
      ctx,
    ),
  );
  assert.equal(plain(d.title), "✎ Write: new.txt");
  assert.equal(plain(d.stats), "2 lines");
  assert.deepEqual(body(d), ["1│one", "2│two"]);
  assert.equal(sec(d, 0)?.keep, "head");
  assert.equal(at(d, 0, 0, 0)?.dim, true);
  assert.equal(d.patch, undefined);
  const ten = must(
    describe(
      call("Write", input, {
        type: "create",
        content: Array.from({ length: 10 }, (_, i) => `l${String(i)}`).join(
          "\n",
        ),
        structuredPatch: [],
      }),
      ctx,
    ),
  );
  assert.deepEqual(body(ten).slice(0, 2), [" 1│l0", " 2│l1"]);
  const update = must(
    describe(
      call("Write", input, {
        type: "update",
        content: "x\n",
        structuredPatch: patch,
      }),
      ctx,
    ),
  );
  assert.deepEqual(update.sections, []);
  assert.equal(update.patch?.length, 1);
  assert.equal(plain(update.stats), "1 line");
  const running = must(describe(call("Write", input), ctx));
  assert.equal(plain(running.stats), "2 lines");
  const empty = must(
    describe(
      call(
        "Write",
        { file_path: "/repo/e" },
        { type: "create", content: "", structuredPatch: [] },
      ),
      ctx,
    ),
  );
  assert.deepEqual(empty.sections, []);
  assert.equal(plain(empty.stats), "0 lines");
  const bad = must(describe(call("Write", input, "denied", "error"), ctx));
  assert.deepEqual(body(bad), ["denied"]);
});

void test("NotebookEdit: framed title with the notebook path, no body", () => {
  const d = must(
    describe(
      call(
        "NotebookEdit",
        { notebook_path: "/repo/n.ipynb" },
        { new_source: "x" },
      ),
      ctx,
    ),
  );
  assert.equal(plain(d.title), "✎ Notebook: n.ipynb");
  assert.deepEqual(d.sections, []);
  assert.equal(d.path, "/repo/n.ipynb");
});

void test("Agent and Task: subagent title, dim description, result tail", () => {
  const out = {
    status: "completed",
    content: [
      { type: "text", text: "found it\nin a.ts" },
      { type: "text", text: "done" },
    ],
  };
  for (const tool of ["Agent", "Task"]) {
    const d = must(
      describe(
        call(tool, { subagent_type: "scout", description: "Find x" }, out),
        ctx,
      ),
    );
    assert.equal(plain(d.title), "⇶ Task: scout");
    assert.equal(d.intent, "Find x");
    assert.deepEqual(body(d, 0), ["Find x"]);
    assert.equal(at(d, 0, 0, 0)?.dim, true);
    assert.equal(sec(d, 1)?.label, "Result");
    assert.equal(sec(d, 1)?.keep, "tail");
    assert.deepEqual(body(d, 1), ["found it", "in a.ts", "", "done"]);
  }
  const hand = must(
    describe(
      call(
        "Agent",
        { description: "d" },
        { content: [], handbackReport: { text: "report" } },
      ),
      ctx,
    ),
  );
  assert.equal(plain(hand.title), "⇶ Task: agent");
  assert.deepEqual(body(hand, 1), ["report"]);
  const running = must(describe(call("Agent", { description: "d" }), ctx));
  assert.equal(running.sections.length, 1);
  const async = must(
    describe(
      call("Agent", { description: "d" }, { status: "async_launched" }),
      ctx,
    ),
  );
  assert.equal(async.sections.length, 1);
  const bad = must(
    describe(call("Agent", { description: "d" }, "failed", "error"), ctx),
  );
  assert.equal(sec(bad, 1)?.label, "Result");
  assert.deepEqual(body(bad, 1), ["failed"]);
  const bare = must(describe(call("Agent", {}), none));
  assert.equal(plain(bare.title), "Task: agent");
  assert.deepEqual(bare.sections, []);
});

void test("WebFetch and WebSearch: framed, result text as body", () => {
  const f = must(
    describe(
      call(
        "WebFetch",
        { url: "https://x.dev/a" },
        { result: "line1\nline2", url: "https://x.dev/a" },
      ),
      ctx,
    ),
  );
  assert.equal(plain(f.title), "⊕ Fetch: https://x.dev/a");
  assert.deepEqual(body(f), ["line1", "line2"]);
  assert.equal(sec(f, 0)?.keep, "head");
  const s = must(
    describe(
      call(
        "WebSearch",
        { query: "hud look" },
        {
          query: "hud look",
          results: [
            "plain note",
            {
              tool_use_id: "t",
              content: [{ title: "T1", url: "https://a.dev" }],
            },
          ],
        },
      ),
      ctx,
    ),
  );
  assert.equal(plain(s.title), "⊕ Search: hud look");
  assert.deepEqual(body(s), ["plain note", "T1", "  https://a.dev"]);
  const running = must(describe(call("WebSearch", { query: "q" }), ctx));
  assert.deepEqual(running.sections, []);
  const bad = must(
    describe(call("WebFetch", { url: "u" }, "timeout", "error"), ctx),
  );
  assert.deepEqual(body(bad), ["timeout"]);
  const bare = must(describe(call("WebFetch", { url: "u" }), none));
  assert.equal(plain(bare.title), "Fetch: u");
});

const meta: DescribeContext = { ...ctx, commandMeta: true };
const repo: DescribeContext = {
  ...ctx,
  cwd: "/home/u/code/app",
  home: "/home/u",
  pathStyle: "repo",
};

void test("Bash with commandMeta: annotated row and exit meta", () => {
  const failed: ToolCall = {
    ...call(
      "Bash",
      { command: "make t 2>&1 | head -5" },
      "Exit code 2\nboom",
      "error",
    ),
    elapsedMs: 4200,
  };
  const d = must(describe(failed, meta));
  assert.deepEqual(body(d, 0), ["$ make t +err ↑ first 5  exit 2 · 4.2s"]);
  assert.equal(at(d, 0, 0, 0)?.text, "$ ");
  assert.equal(at(d, 0, 0, 1)?.tone, "claude");
  assert.deepEqual(d.sections[0]?.rows[0]?.at(-1), {
    text: "exit 2 · 4.2s",
    tone: "error",
    keep: true,
  });
  assert.equal(d.intent, "make t 2>&1 | head -5");
  const ok = must(
    describe(call("Bash", { command: "ls -a" }, { stdout: "" }), meta),
  );
  assert.deepEqual(body(ok, 0), ["$ ls -a"]);
  const multi = must(
    describe(call("Bash", { command: "a\nb" }, "Exit code 1", "error"), meta),
  );
  assert.deepEqual(body(multi, 0), ["$ a  exit 1", "b"]);
  const off = must(
    describe(call("Bash", { command: "a | b" }, "x", "error"), ctx),
  );
  assert.deepEqual(body(off, 0), ["$ a | b"]);
});

void test("repo path style: Read, Edit and Write titles", () => {
  const read = must(
    describe(call("Read", { file_path: "/home/u/code/app/src/a.ts" }), repo),
  );
  assert.equal(plain(read.title), "Read app › src/a.ts");
  assert.deepEqual(read.title[2], {
    text: "app › src/",
    dim: true,
    shrink: true,
  });
  assert.deepEqual(read.title[3], { text: "a.ts" });
  assert.equal(read.intent, "src/a.ts");
  const out = must(
    describe(call("Read", { file_path: "/home/u/.zshrc" }), repo),
  );
  assert.equal(plain(out.title), "Read ~/.zshrc");
  const edit = must(
    describe(call("Edit", { file_path: "/home/u/code/app/src/a.ts" }), repo),
  );
  assert.equal(plain(edit.title), "✎ Edit: app › src/a.ts");
  assert.equal(edit.intent, "src/a.ts");
  const write = must(
    describe(
      call("Write", { file_path: "/home/u/notes/b.md", content: "x" }),
      repo,
    ),
  );
  assert.equal(plain(write.title), "✎ Write: ~/notes/b.md");
});
