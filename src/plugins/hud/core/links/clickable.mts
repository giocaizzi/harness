// Clickable web links for a host that routes clicks only to links whose scheme an extension claimed (OMP): the web
// links of a reply are rewritten to point at that scheme, and the click handler validates the URL again before opening
// it. Pure: no I/O; the adapter claims the scheme and runs the opener.
import { kept } from "../rewrite/scan.mjs";

/** The longest URL hud opens, as written or encoded. */
export const MAX_URL = 8192;

const CONTROL = /[\u0000-\u0020\u007f-\u009f]/;

/** `raw` as an http(s) URL that is safe to hand to the system opener, normalized; null for anything else. */
export function webUrl(raw: string): string | null {
  if (!raw || raw.length > MAX_URL || CONTROL.test(raw)) return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  if (u.username || u.password || !u.hostname) return null;
  return u.href.length > MAX_URL ? null : u.href;
}

/** The link href that carries `url` behind `scheme`. */
export const schemeHref = (scheme: string, url: string): string =>
  `${scheme}:${encodeURIComponent(url).replace(/[()]/g, (c) => (c === "(" ? "%28" : "%29"))}`;

/** The web URL a `scheme:` href carries, validated again; null when it is not one of ours or not a web URL. */
export function hrefUrl(scheme: string, href: string): string | null {
  const prefix = `${scheme.toLowerCase()}:`;
  if (
    href.length > MAX_URL * 3 + prefix.length ||
    !href.toLowerCase().startsWith(prefix)
  )
    return null;
  try {
    return webUrl(decodeURIComponent(href.slice(prefix.length)));
  } catch {
    return null;
  }
}

/** The system opener for `url` on `platform` (no shell: the URL is one argument); null where hud knows none. */
export function openCommand(
  platform: string,
  url: string,
): { file: string; args: string[] } | null {
  if (platform === "darwin") return { file: "open", args: [url] };
  if (platform === "win32")
    return { file: "rundll32.exe", args: ["url.dll,FileProtocolHandler", url] };
  if (["linux", "freebsd", "openbsd", "netbsd", "sunos"].includes(platform))
    return { file: "xdg-open", args: [url] };
  return null;
}

const escapeLabel = (s: string): string => s.replace(/[\\`*_[\]<>]/g, "\\$&");
const unescape = (s: string): string => s.replace(/\\([!-/:-@[-`{-~])/g, "$1");

interface Link {
  /** Index just past the closing `)`. */
  end: number;
  label: string;
  dest: string;
  /** What follows the destination inside the parentheses (a title), as written. */
  rest: string;
}

/** The inline link whose `[` is at `i` in `line`, or null. */
function linkAt(line: string, i: number): Link | null {
  let depth = 0;
  let j = i;
  for (; j < line.length; j++) {
    const c = line[j];
    if (c === "\\") j++;
    else if (c === "[") depth++;
    else if (c === "]" && --depth === 0) break;
  }
  if (depth !== 0 || line[j + 1] !== "(") return null;
  const label = line.slice(i + 1, j);
  let k = j + 2;
  while (line[k] === " ") k++;
  let dest: string;
  if (line[k] === "<") {
    const close = line.indexOf(">", k);
    if (close < 0) return null;
    dest = line.slice(k + 1, close);
    k = close + 1;
  } else {
    const start = k;
    let parens = 0;
    for (; k < line.length; k++) {
      const c = line[k];
      if (c === "\\") k++;
      else if (c === " " || c === "\t") break;
      else if (c === "(") parens++;
      else if (c === ")" && parens-- === 0) break;
    }
    dest = line.slice(start, k);
  }
  const close = /^(\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/.exec(line.slice(k));
  if (!close) return null;
  return { end: k + close[0].length, label, dest, rest: close[1] ?? "" };
}

const count = (s: string, c: string): number => s.split(c).length - 1;

/** A bare web URL starting at `i` (GFM autolink rules for its end), or null. */
function bareAt(line: string, i: number): string | null {
  if (i > 0 && /[\w/@.:='"-]/.test(line[i - 1] ?? "")) return null;
  // the destination of a link still being written
  if (/\]\(<?$/.test(line.slice(Math.max(0, i - 3), i))) return null;
  const m = /^https?:\/\/[^\s<>"`]+/i.exec(line.slice(i));
  if (!m) return null;
  let url = m[0];
  for (;;) {
    const last = url.at(-1) ?? "";
    if (/[.,:;!?'*_~]/.test(last)) url = url.slice(0, -1);
    else if (last === ")" && count(url, "(") < count(url, ")"))
      url = url.slice(0, -1);
    else if (last === "]" && count(url, "[") < count(url, "]"))
      url = url.slice(0, -1);
    else break;
  }
  return /^https?:\/\/[^/?#]/i.test(url) ? url : null;
}

export interface ClickableOptions {
  /**
   * Whether a link whose label is not its URL also shows the destination after the label (default: always). The
   * adapter answers no for links hud wrote itself, whose labels name what they point at.
   */
  showUrl?: (url: string) => boolean;
  /** Called with every web URL the text links to (labelled, autolinked or bare). */
  seen?: (url: string) => void;
}

/** Whether a link's label does not show its destination. */
function hides(l: Link, url: string): boolean {
  const label = unescape(l.label).trim();
  return label !== unescape(l.dest) && label !== url;
}

/** One line outside code blocks: its web links (inline, autolinks, bare URLs) rewritten to `scheme`. */
function line(text: string, scheme: string, o: ClickableOptions): string {
  let out = "";
  let i = 0;
  const bare = (url: string, shown: string): string =>
    `[${escapeLabel(shown)}](${schemeHref(scheme, url)})`;
  while (i < text.length) {
    const c = text[i] ?? "";
    if (c === "\\") {
      out += text.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (c === "`") {
      const run = /^`+/.exec(text.slice(i))?.[0] ?? "`";
      const close = new RegExp(`(?<!\`)${run}(?!\`)`).exec(
        text.slice(i + run.length),
      );
      const end = close
        ? i + run.length + close.index + run.length
        : i + run.length;
      out += text.slice(i, end);
      i = end;
      continue;
    }
    if (c === "[" || (c === "!" && text[i + 1] === "[")) {
      const at = c === "!" ? i + 1 : i;
      const l = linkAt(text, at);
      if (!l) {
        out += text.slice(i, at + 1);
        i = at + 1;
        continue;
      }
      const url = c === "[" ? webUrl(unescape(l.dest)) : null;
      if (!url) {
        out += text.slice(i, l.end);
      } else {
        o.seen?.(url);
        const href = schemeHref(scheme, url);
        out += `[${l.label}](${href}${l.rest})`;
        if (hides(l, url) && (o.showUrl?.(url) ?? true))
          out += ` ([${escapeLabel(unescape(l.dest))}](${href}))`;
      }
      i = l.end;
      continue;
    }
    if (c === "<") {
      const m = /^<(https?:\/\/[^\s<>]+)>/i.exec(text.slice(i));
      const url = m?.[1] ? webUrl(m[1]) : null;
      if (m?.[1] && url) {
        o.seen?.(url);
        out += bare(url, m[1]);
        i += m[0].length;
        continue;
      }
    }
    if (c === "h" || c === "H") {
      const raw = bareAt(text, i);
      const url = raw ? webUrl(raw) : null;
      if (raw && url) {
        o.seen?.(url);
        out += bare(url, raw);
        i += raw.length;
        continue;
      }
    }
    out += c;
    i++;
  }
  return out;
}

const LIST = /^\s*(?:[-*+]|\d+[.)])\s/;

/**
 * `markdown` with every web link pointing at `scheme`: `[label](https://u)` keeps its label and, unless the label is
 * the URL, shows the destination after it; a bare URL or `<https://u>` becomes a link labelled with itself. Fenced and
 * indented code, inline code, images, other schemes and links already on `scheme` are left as they are, so the rewrite
 * is idempotent.
 */
export function clickableMarkdown(
  markdown: string,
  scheme: string,
  o: ClickableOptions = {},
): string {
  if (!/https?:\/\//i.test(markdown)) return markdown;
  let prevBlank = true;
  let code = false;
  let list = false;
  return kept(markdown)
    .map(([l, keep]) => {
      if (keep) {
        code = false;
        prevBlank = false;
        return l;
      }
      if (!l.trim()) {
        prevBlank = true;
        return l;
      }
      // an indented code block starts after a blank line outside a list and runs over blank lines
      if (/^(?: {4}|\t)/.test(l) && (code || (prevBlank && !list))) {
        code = true;
        prevBlank = false;
        return l;
      }
      code = false;
      if (LIST.test(l)) list = true;
      else if (prevBlank && !/^\s/.test(l)) list = false;
      prevBlank = false;
      return line(l, scheme, o);
    })
    .join("\n");
}

/** A URL as compared across rewrites: hud's own links escape the parentheses a model may have written bare. */
export const urlKey = (url: string): string =>
  url.replace(/%28/gi, "(").replace(/%29/gi, ")");

/** The web URLs `markdown` links to, as {@link urlKey}s: what the model wrote, before hud's rewrite shortens it. */
export function webUrls(markdown: string): Set<string> {
  const found = new Set<string>();
  clickableMarkdown(markdown, "x-probe", {
    seen: (url) => found.add(urlKey(url)),
  });
  return found;
}
