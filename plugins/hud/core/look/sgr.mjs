// Tool output with its SGR colours kept (`toolOutputColor`). A command's output is untrusted text, so this is a
// sanitizer, not a terminal: it tokenises with the escapes `rows` drops (look/text.mts CONTROL) and keeps only
// foreground colours, bold, dim, italic and underline from plain `ESC [ <digits and ;> m` sequences. Everything else
// (cursor moves, erases, OSC titles and links, backgrounds, inverse, conceal, blink, private or colon forms, C0, C1,
// DEL) is dropped with no state change, so the text of every row equals what `rows` returns.
//
// With the `ansi16` palette (the default) a 256-colour or truecolor foreground becomes the nearest of the 16 ANSI
// colours, which the terminal's own palette draws: output cannot pick an exact colour equal to the card's fill and
// hide its text from the person while the model still reads it. `full` keeps the exact colours.
import { CONTROL } from "./text.mjs";
const MAX_PARAMS = 32;
const MAX_DIGITS = 3;
const fresh = () => ({
    bold: false,
    dim: false,
    italic: false,
    underline: false,
});
// A 0-255 colour channel; null for anything else (empty, too long, out of range).
function channel(param) {
    if (param === undefined || !/^[0-9]{1,3}$/.test(param))
        return null;
    const n = Number(param);
    return n <= 255 ? n : null;
}
const hex = (n) => n.toString(16).padStart(2, "0");
// xterm's default values for the 16 ANSI colours: the reference the nearest colour is measured against.
const ANSI16 = [
    [0, 0, 0],
    [205, 0, 0],
    [0, 205, 0],
    [205, 205, 0],
    [0, 0, 238],
    [205, 0, 205],
    [0, 205, 205],
    [229, 229, 229],
    [127, 127, 127],
    [255, 0, 0],
    [0, 255, 0],
    [255, 255, 0],
    [92, 92, 255],
    [255, 0, 255],
    [0, 255, 255],
    [255, 255, 255],
];
const CUBE = [0, 95, 135, 175, 215, 255];
// The RGB value of xterm's colour `n` (16-255: the 6x6x6 cube, then the 24 greys).
function rgb256(n) {
    if (n >= 232) {
        const v = 8 + 10 * (n - 232);
        return [v, v, v];
    }
    const i = n - 16;
    return [
        CUBE[Math.floor(i / 36)] ?? 0,
        CUBE[Math.floor(i / 6) % 6] ?? 0,
        CUBE[i % 6] ?? 0,
    ];
}
// The ANSI colour (0-15) nearest to an RGB value.
export function nearest16(r, g, b) {
    let best = 0;
    let bestDistance = Infinity;
    ANSI16.forEach(([cr, cg, cb], n) => {
        const d = (r - cr) ** 2 + (g - cg) ** 2 + (b - cb) ** 2;
        if (d < bestDistance) {
            best = n;
            bestDistance = d;
        }
    });
    return best;
}
const ansi = (n) => `ansi256(${String(n)})`;
// The parameters of one SGR sequence applied to `style`.
function apply(style, params, palette) {
    let i = 0;
    while (i < params.length) {
        const code = Number(params[i] === "" ? "0" : params[i]);
        i += 1;
        if (code === 38 || code === 48 || code === 58) {
            const mode = params[i];
            let colour = null;
            if (mode === "5") {
                const n = channel(params[i + 1]);
                if (n !== null)
                    colour =
                        palette === "full" || n < 16
                            ? ansi(n)
                            : ansi(nearest16(...rgb256(n)));
                i += 2;
            }
            else if (mode === "2") {
                const r = channel(params[i + 1]);
                const g = channel(params[i + 2]);
                const b = channel(params[i + 3]);
                if (r !== null && g !== null && b !== null)
                    colour =
                        palette === "full"
                            ? `#${hex(r)}${hex(g)}${hex(b)}`
                            : ansi(nearest16(r, g, b));
                i += 4;
            }
            else {
                return;
            }
            if (colour === null)
                return;
            if (code === 38)
                style.fg = colour;
            continue;
        }
        if (code === 0) {
            Object.assign(style, fresh());
            delete style.fg;
        }
        else if (code === 1)
            style.bold = true;
        else if (code === 2)
            style.dim = true;
        else if (code === 3)
            style.italic = true;
        else if (code === 4)
            style.underline = true;
        else if (code === 22) {
            style.bold = false;
            style.dim = false;
        }
        else if (code === 23)
            style.italic = false;
        else if (code === 24)
            style.underline = false;
        else if (code >= 30 && code <= 37)
            style.fg = `ansi256(${String(code - 30)})`;
        else if (code >= 90 && code <= 97)
            style.fg = `ansi256(${String(code - 90 + 8)})`;
        else if (code === 39)
            delete style.fg;
    }
}
const same = (a, b) => a.fg === b.fg &&
    a.tone === b.tone &&
    a.bold === b.bold &&
    a.dim === b.dim &&
    a.italic === b.italic &&
    a.underline === b.underline;
// Printable rows of a tool's text output with SGR colours kept; `tone` colours the text that has no foreground.
// The row texts equal `rows(text)`; style carries across rows, but every row's spans are explicit.
export function colourRows(text, tone, palette = "ansi16") {
    const out = [[]];
    const style = fresh();
    const put = (chunk) => {
        const parts = chunk.replace(/\t/g, "  ").split("\n");
        parts.forEach((part, n) => {
            if (n > 0)
                out.push([]);
            if (!part)
                return;
            const row = out[out.length - 1] ?? [];
            const span = {
                text: part,
                ...(style.fg === undefined
                    ? tone === undefined
                        ? {}
                        : { tone }
                    : { fg: style.fg }),
                ...(style.bold ? { bold: true } : {}),
                ...(style.dim ? { dim: true } : {}),
                ...(style.italic ? { italic: true } : {}),
                ...(style.underline ? { underline: true } : {}),
            };
            const last = row[row.length - 1];
            if (last !== undefined && same(last, span))
                row[row.length - 1] = { ...last, text: last.text + part };
            else
                row.push(span);
        });
    };
    let at = 0;
    for (const m of text.matchAll(new RegExp(CONTROL.source, "g"))) {
        put(text.slice(at, m.index));
        at = m.index + m[0].length;
        const body = /^\x1b\[([0-9;]*)m$/.exec(m[0])?.[1];
        if (body === undefined)
            continue;
        if (body.length > MAX_PARAMS * (MAX_DIGITS + 1))
            continue;
        const params = body.split(";");
        if (params.length > MAX_PARAMS || params.some((p) => p.length > MAX_DIGITS))
            continue;
        apply(style, params, palette);
    }
    put(text.slice(at));
    while (out.length) {
        const last = out[out.length - 1] ?? [];
        if (last
            .map((s) => s.text)
            .join("")
            .trim())
            break;
        out.pop();
    }
    return out;
}
