import { type FeatureOptions } from "./settings.mjs";
import { GLYPH } from "./glyphs.mjs";
import { glyphed, link, pass } from "./scan.mjs";
import type { ForgeRepoInfo } from "../types.mjs";
import { mark, escapeMd as esc } from "../markup.mjs";

const forgeOfHost = (host: string): string | null =>
  /github/i.test(host)
    ? "github"
    : /gitlab/i.test(host)
      ? "gitlab"
      : /dev\.azure\.com|visualstudio\.com/i.test(host)
        ? "azure"
        : null;

export interface ShortUrlResult {
  label: string;
  kind: string;
  forge: string | null;
}

export function shortUrl(
  href: string,
  here: ForgeRepoInfo | null,
): ShortUrlResult | null {
  let u: URL;
  try {
    u = new URL(href);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(u.protocol)) return null;
  const forge = forgeOfHost(u.host);
  const p = u.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  const line = /^#L(\d+)/.exec(u.hash)?.[1];
  const at = (path: string, sha: string): string =>
    `${path.split("/").at(-1) ?? ""}@${sha.slice(0, 7)}`;
  const file = (path: string, rest: string[]): string =>
    `${path.split("/").at(-1) ?? ""} › ${rest.join("/")}${line ? `:${line}` : ""}`;
  const own = (path: string): boolean =>
    here?.host === u.host && here.path === path;

  if (forge === "github" && p.length >= 2) {
    const repo = `${p[0] ?? ""}/${p[1] ?? ""}`;
    const [kind, n] = [p[2], p[3]];
    if ((kind === "issues" || kind === "pull") && /^\d+$/.test(n ?? ""))
      return {
        label: `${own(repo) ? "" : repo}#${n ?? ""}`,
        kind: kind === "pull" ? "pr" : "issue",
        forge,
      };
    if (kind === "commit" && n)
      return { label: at(repo, n), kind: "commit", forge };
    if ((kind === "blob" || kind === "tree") && p.length > 4)
      return { label: file(repo, p.slice(4)), kind: "file", forge };
    if (p.length === 2) return { label: repo, kind: "page", forge };
  }
  if (forge === "gitlab") {
    const dash = p.indexOf("-");
    if (dash > 1) {
      const repo = p.slice(0, dash).join("/");
      const [kind, n] = [p[dash + 1], p[dash + 2]];
      if (
        (kind === "issues" || kind === "merge_requests") &&
        /^\d+$/.test(n ?? "")
      )
        return {
          label: `${own(repo) ? "" : repo}${kind === "issues" ? "#" : "!"}${n ?? ""}`,
          kind: kind === "issues" ? "issue" : "pr",
          forge,
        };
      if (kind === "commit" && n)
        return { label: at(repo, n), kind: "commit", forge };
      if ((kind === "blob" || kind === "tree") && p.length > dash + 3)
        return { label: file(repo, p.slice(dash + 3)), kind: "file", forge };
    }
  }
  if (forge === "azure") {
    const git = p.indexOf("_git");
    const repo = git > 0 ? p[git + 1] : null;
    if (repo && p[git + 2] === "pullrequest" && /^\d+$/.test(p[git + 3] ?? ""))
      return { label: `${repo}!${p[git + 3] ?? ""}`, kind: "pr", forge };
    if (repo && p[git + 2] === "commit" && p[git + 3])
      return { label: at(repo, p[git + 3] ?? ""), kind: "commit", forge };
    if (repo && u.searchParams.get("path")) {
      const lineParam = u.searchParams.get("line");
      return {
        label: `${repo} › ${u.searchParams.get("path")?.replace(/^\//, "") ?? ""}${lineParam ? `:${lineParam}` : ""}`,
        kind: "file",
        forge,
      };
    }
    const wi = p.indexOf("_workitems");
    if (wi > 0 && p[wi + 1] === "edit" && /^\d+$/.test(p[wi + 2] ?? ""))
      return { label: `AB#${p[wi + 2] ?? ""}`, kind: "workitem", forge };
  }
  if (href.length <= 40) return null;
  const host = u.host.replace(/^www\./, "");
  const path =
    p.length > 2
      ? `/${p[0] ?? ""}/…/${p.at(-1) ?? ""}`
      : p.length
        ? `/${p.join("/")}`
        : "";
  return { label: `${host}${path}`, kind: "page", forge };
}

const URL_KIND_STYLE: Record<string, string> = {
  issue: "issue",
  pr: "pr",
  workitem: "workitem",
  commit: "sha",
};

const REF_KINDS = new Set(["issue", "pr", "workitem"]);

function formatUrlToken(
  href: string,
  here: ForgeRepoInfo | null,
  ft: FeatureOptions,
  refColour: boolean,
  tail = "",
): string | null {
  const s = shortUrl(href, here);
  if (!s) return null;
  const g = (s.forge ? GLYPH[s.forge] : null) ?? GLYPH.globe;
  const style =
    refColour && REF_KINDS.has(s.kind)
      ? "ref"
      : (URL_KIND_STYLE[s.kind] ?? "host");
  return (
    link(mark(style, glyphed(g, ft, esc(s.label)), ft.colour), href) + tail
  );
}

export function rewriteUrls(
  text: string,
  ft: FeatureOptions,
  here: ForgeRepoInfo | null,
  refColour = true,
): string {
  return pass(text, /(?!)/, null, (span) => {
    let m = /^[a-z][\w+.-]*:\/\/\S+$/i.exec(span);
    if (m) {
      const execRes = /^(.*?)([.,;:!?]*)$/.exec(span);
      if (execRes?.[1] !== undefined && execRes[2] !== undefined) {
        return (
          formatUrlToken(execRes[1], here, ft, refColour, execRes[2]) ?? span
        );
      }
    }
    m = /^<(https?:[^>]+)>$/.exec(span);
    if (m?.[1]) return formatUrlToken(m[1], here, ft, refColour) ?? span;
    m = /^\[(https?:[^\]]+)\]\((https?:[^)]+)\)$/.exec(span);
    if (m?.[1] && m[2] && m[1] === m[2])
      return formatUrlToken(m[2], here, ft, refColour) ?? span;
    return span;
  });
}

export const urls = rewriteUrls;

export const REF =
  /(?<![\w&#/#!@.\\-])(?:([\w-]+(?:\/[\w.-]+)+)|(AB))?([#!])(\d+)(?![\w-])/g;
