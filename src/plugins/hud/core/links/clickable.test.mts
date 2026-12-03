import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MAX_URL,
  clickableMarkdown,
  hrefUrl,
  urlKey,
  webUrls,
  openCommand,
  schemeHref,
  webUrl,
} from "./clickable.mjs";

const S = "hud-open";
const href = (u: string): string => schemeHref(S, u);
const md = (t: string): string => clickableMarkdown(t, S);

void test("webUrl takes http and https only, without credentials, control characters or excess length", () => {
  assert.equal(
    webUrl("https://example.com/a?b=1#c"),
    "https://example.com/a?b=1#c",
  );
  assert.equal(webUrl("http://Example.COM"), "http://example.com/");
  for (const bad of [
    "file:///etc/passwd",
    "javascript:alert(1)",
    "ftp://example.com",
    "https://user:pw@example.com",
    "https://user@example.com",
    "https://exa mple.com",
    "https://example.com/\u0007",
    "https://example.com/\n",
    "https://",
    "example.com",
    "",
    `https://example.com/${"a".repeat(MAX_URL)}`,
  ])
    assert.equal(webUrl(bad), null, bad);
});

void test("hrefUrl decodes only its own scheme and validates the URL again", () => {
  const u = "https://example.com/a_(b)?q=x&y=z";
  assert.equal(
    hrefUrl(S, href(u).replace(S, "HUD-OPEN")),
    u,
    "the scheme is case-insensitive",
  );
  assert.equal(
    hrefUrl(S, `${S}:${encodeURIComponent("file:///etc/passwd")}`),
    null,
  );
  assert.equal(
    hrefUrl(S, `${S}:${encodeURIComponent("https://u:p@example.com")}`),
    null,
  );
  assert.equal(
    hrefUrl(S, `${S}:%E0%A4%A`),
    null,
    "a broken escape is not a URL",
  );
  assert.equal(hrefUrl(S, `other:${encodeURIComponent(u)}`), null);
  assert.ok(
    !href(u).includes("(") && !href(u).includes(")"),
    "parentheses are escaped so the destination stays one",
  );
});

void test("openCommand hands the URL to the system opener as one argument, never through a shell", () => {
  const u = "https://example.com/?a=1&b=2";
  assert.deepEqual(openCommand("darwin", u), { file: "open", args: [u] });
  assert.deepEqual(openCommand("linux", u), { file: "xdg-open", args: [u] });
  assert.deepEqual(openCommand("win32", u), {
    file: "rundll32.exe",
    args: ["url.dll,FileProtocolHandler", u],
  });
  assert.equal(openCommand("aix", u), null);
});

void test("a labelled link keeps its label, points at the scheme and shows its destination after it", () => {
  assert.equal(
    md("See [the docs](https://example.com/docs) now."),
    `See [the docs](${href("https://example.com/docs")}) ([https://example.com/docs](${href("https://example.com/docs")})) now.`,
  );
  assert.equal(
    md("[https://example.com/](https://example.com/)"),
    `[https://example.com/](${href("https://example.com/")})`,
    "a label that is the URL shows nothing more",
  );
  assert.equal(
    md('[a](https://example.com "Title")'),
    `[a](${href("https://example.com/")} "Title") ([https://example.com](${href("https://example.com/")}))`,
    "a title is kept",
  );
});

void test("showUrl decides the destination suffix of labelled links", () => {
  assert.equal(
    clickableMarkdown("[#12](https://github.com/o/r/issues/12)", S, {
      showUrl: () => false,
    }),
    `[#12](${href("https://github.com/o/r/issues/12")})`,
  );
});

void test("balanced parentheses stay in the URL; an unbalanced closing one ends it", () => {
  const u = "https://en.wikipedia.org/wiki/Foo_(bar)";
  assert.equal(
    md(`[Foo](${u})`),
    `[Foo](${href(u)}) ([https://en.wikipedia.org/wiki/Foo\\_(bar)](${href(u)}))`,
  );
  assert.equal(
    md(`(see ${u})`),
    `(see [https://en.wikipedia.org/wiki/Foo\\_(bar)](${href(u)}))`,
  );
  assert.equal(
    md("(see https://example.com/a)."),
    `(see [https://example.com/a](${href("https://example.com/a")})).`,
  );
});

void test("bare URLs and autolinks become links labelled with themselves; trailing punctuation stays outside", () => {
  assert.equal(
    md("Go to https://example.com/a_b, then <https://example.org>."),
    `Go to [https://example.com/a\\_b](${href("https://example.com/a_b")}), then [https://example.org](${href("https://example.org/")}).`,
  );
  assert.equal(
    md("xhttps://example.com"),
    "xhttps://example.com",
    "inside a word: left alone",
  );
  assert.equal(
    md('<a href="https://example.com">'),
    '<a href="https://example.com">',
    "an HTML attribute: left alone",
  );
});

void test("code, images, other schemes and already rewritten links are left alone; the rewrite is idempotent", () => {
  const text = [
    "Use `curl https://example.com` or ``a ` https://x.example``.",
    "![logo](https://example.com/logo.png)",
    "[mail](mailto:a@example.com) [file](file:///tmp/a) [ftp](ftp://example.com)",
    "",
    "```",
    "https://example.com/in-fence [a](https://example.com)",
    "```",
    "",
    "    https://example.com/indented",
    "",
    "- item",
    "    https://example.com/in-list",
    "\\[not](https://example.com/escaped)",
  ].join("\n");
  const once = md(text);
  const lines = once.split("\n");
  assert.equal(
    lines[0],
    "Use `curl https://example.com` or ``a ` https://x.example``.",
  );
  assert.equal(lines[1], "![logo](https://example.com/logo.png)");
  assert.equal(
    lines[2],
    "[mail](mailto:a@example.com) [file](file:///tmp/a) [ftp](ftp://example.com)",
  );
  assert.equal(
    lines[5],
    "https://example.com/in-fence [a](https://example.com)",
  );
  assert.equal(lines[8], "    https://example.com/indented");
  assert.equal(
    lines[11],
    `    [https://example.com/in-list](${href("https://example.com/in-list")})`,
    "list continuation is not code",
  );
  assert.ok(lines[12]?.startsWith("\\[not]("), "an escaped bracket is no link");
  assert.equal(md(once), once);
  assert.equal(md("no links here"), "no links here");
});

void test("a link in the middle of streaming is left until it closes", () => {
  assert.equal(md("see [docs](https://exa"), "see [docs](https://exa");
  assert.equal(
    md("see [docs](<https://example.com/a b"),
    "see [docs](<https://example.com/a b",
  );
});

void test("webUrls lists every web URL the text links to, labelled, autolinked or bare, outside code", () => {
  const found = webUrls(
    "[docs](https://example.com/d) https://example.com/a_(b) <https://example.com/s> `[c](https://example.com/c)`",
  );
  assert.deepEqual(
    [...found],
    [
      "https://example.com/d",
      "https://example.com/a_(b)",
      "https://example.com/s",
    ],
  );
  assert.ok(
    found.has(urlKey("https://example.com/a_%28b%29")),
    "hud's escaped parentheses compare equal",
  );
});
