import {} from "./settings.mjs";
import { STATE } from "./glyphs.mjs";
import { glyphed, link, pass } from "./scan.mjs";
import { REF } from "./urls.mjs";
import { target, KIND } from "../forge/links.mjs";
import { mark, escapeMd as esc } from "../markup.mjs";
export function refKey(r, { repo, sigil, n }) {
    return `${r.forge}:${r.host ?? r.org ?? ""}:${repo ?? r.path ?? r.project ?? ""}:${sigil}${String(n)}`;
}
function formatWorkItemToken(all, repo, ab, sigil, n, ft, here, facts, st, refColour) {
    if (!all)
        return "";
    if (ab && sigil !== "#")
        return all;
    if (!sigil || !n)
        return all;
    const ref = { repo, sigil: ab ? "AB#" : sigil, n };
    const t = target(here, ref);
    if (!t)
        return all;
    const s = st ? facts.state(here, ref) : undefined;
    const kind = s?.kind ?? t.kind;
    const fallbackIcon = kind in KIND ? KIND[kind].icon : KIND.workitem.icon;
    const icon = (s && STATE[kind]?.[s.state]) ?? fallbackIcon;
    const colour = s ? (st?.colour ?? ft.colour) : ft.colour;
    const unsure = !s && Boolean(st) && here.forge === "github" && ref.sigil === "#";
    return link(mark(s ? s.state : refColour ? "ref" : kind, unsure ? esc(all) : glyphed(icon, ft, esc(all)), colour), t.url);
}
export function rewriteWorkItems(text, ft, here, facts, st, refColour = true) {
    if (!here)
        return text;
    return pass(text, REF, (all, repo, ab, sigil, n) => formatWorkItemToken(all, repo, ab, sigil, n, ft, here, facts, st, refColour));
}
export const refs = rewriteWorkItems;
export function refsRule(here, o) {
    if (!here || !o.f.replyRefs)
        return null;
    const name = here.forge === "azure"
        ? `${here.org ?? ""}/${here.project ?? ""}`
        : (here.path ?? "");
    const other = here.forge === "gitlab"
        ? "`group/project#N` (`!N` for a merge request)"
        : here.forge === "azure"
            ? "its full URL"
            : "`owner/repo#N`";
    return `Work-item references: a bare \`#N\` means an issue or pull request of ${name}, this session's repository. For one of any other repository write ${other}, never a bare \`#N\`.`;
}
export const PATH = /(?<![\w.~/\\:@$-])(~[/\\](?:[\w.@+-]+[/\\])*[\w.@+-]+|(?:[A-Za-z]:)?[/\\](?:[\w.@+-]+[/\\])+[\w.@+-]*|(?:\.{1,2}\/)?(?:[\w.@+-]+\/)*[\w@+-][\w.@+-]*\.[A-Za-z]\w*(?=:\d))(?::(\d+)(?::(\d+))?)?(?![\w/\\])/g;
