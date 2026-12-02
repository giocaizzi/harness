import assert from "node:assert/strict";
import { test } from "node:test";
import { colourRows, nearest16 } from "./sgr.mjs";
import { plain, rows } from "./text.mjs";
const E = "\x1b";
const one = (text, tone) => colourRows(text, tone)[0] ?? [];
void test("16, bright, 256 and truecolour foregrounds are kept with the full palette", () => {
    const full = (text) => colourRows(text, undefined, "full")[0] ?? [];
    assert.deepEqual(full(`${E}[31mr`), [{ text: "r", fg: "ansi256(1)" }]);
    assert.deepEqual(full(`${E}[97mw`), [{ text: "w", fg: "ansi256(15)" }]);
    assert.deepEqual(full(`${E}[90mg`), [{ text: "g", fg: "ansi256(8)" }]);
    assert.deepEqual(full(`${E}[38;5;208mo`), [
        { text: "o", fg: "ansi256(208)" },
    ]);
    assert.deepEqual(full(`${E}[38;2;137;180;250mb`), [
        { text: "b", fg: "#89b4fa" },
    ]);
    assert.deepEqual(full(`${E}[38;2;1;2;3mb`), [{ text: "b", fg: "#010203" }]);
});
void test("by default 256-colour and truecolour foregrounds map to the nearest ANSI colour", () => {
    assert.deepEqual(one(`${E}[31mr`), [{ text: "r", fg: "ansi256(1)" }]);
    assert.deepEqual(one(`${E}[38;5;9mr`), [{ text: "r", fg: "ansi256(9)" }]);
    assert.deepEqual(one(`${E}[38;5;208mo`), [{ text: "o", fg: "ansi256(3)" }]);
    assert.deepEqual(one(`${E}[38;5;255mw`), [{ text: "w", fg: "ansi256(7)" }]);
    assert.deepEqual(one(`${E}[38;5;16mk`), [{ text: "k", fg: "ansi256(0)" }]);
    assert.deepEqual(one(`${E}[38;2;137;180;250mb`), [
        { text: "b", fg: "ansi256(12)" },
    ]);
    // The shipped theme's finished-card fill (#181825) cannot be asked for exactly.
    assert.deepEqual(one(`${E}[38;2;24;24;37mh`), [
        { text: "h", fg: "ansi256(0)" },
    ]);
    assert.equal(nearest16(255, 255, 255), 15);
    assert.equal(nearest16(0, 200, 0), 2);
});
void test("a parameter list over the bound is skipped before it is split", () => {
    assert.deepEqual(one(`${E}[31m${E}[${";".repeat(5_000_000)}mx`), [
        { text: "x", fg: "ansi256(1)" },
    ]);
    assert.deepEqual(one(`${E}[${";".repeat(5_000_000)}mx`), [{ text: "x" }]);
    const atBound = Array(32).fill("1").join(";");
    assert.deepEqual(one(`${E}[${atBound}mx`), [{ text: "x", bold: true }]);
});
void test("attributes and their partial resets", () => {
    assert.deepEqual(one(`${E}[1ma${E}[2mb${E}[22mc`), [
        { text: "a", bold: true },
        { text: "b", bold: true, dim: true },
        { text: "c" },
    ]);
    assert.deepEqual(one(`${E}[3;4ma${E}[23mb${E}[24mc`), [
        { text: "a", italic: true, underline: true },
        { text: "b", underline: true },
        { text: "c" },
    ]);
    assert.deepEqual(one(`${E}[31;1ma${E}[39mb${E}[0mc${E}[1;31md${E}[me`), [
        { text: "a", fg: "ansi256(1)", bold: true },
        { text: "b", bold: true },
        { text: "c" },
        { text: "d", fg: "ansi256(1)", bold: true },
        { text: "e" },
    ]);
});
void test("nested colours replace each other and adjacent equal runs merge", () => {
    assert.deepEqual(one(`${E}[31ma${E}[31mb${E}[32mc`), [
        { text: "ab", fg: "ansi256(1)" },
        { text: "c", fg: "ansi256(2)" },
    ]);
});
void test("the tone is the base for text with no foreground", () => {
    assert.deepEqual(one(`a${E}[31mb${E}[0mc`, "error"), [
        { text: "a", tone: "error" },
        { text: "b", fg: "ansi256(1)" },
        { text: "c", tone: "error" },
    ]);
});
const dropped = [
    ["inverse", "7"],
    ["conceal", "8"],
    ["blink", "5"],
    ["rapid blink", "6"],
    ["strike", "9"],
    ["double underline", "21"],
    ["background 41", "41"],
    ["background 107", "107"],
    ["default background", "49"],
    ["256 background", "48;5;9"],
    ["truecolour background", "48;2;1;2;3"],
    ["underline colour", "58;5;9"],
    ["underline colour rgb", "58;2;1;2;3"],
    ["59", "59"],
    ["unknown 12", "12"],
    ["unknown 200", "200"],
];
for (const [name, params] of dropped) {
    void test(`${name} is dropped`, () => {
        assert.deepEqual(one(`${E}[${params}mx`), [{ text: "x" }]);
    });
}
void test("a foreground after a dropped background in one sequence applies", () => {
    assert.deepEqual(one(`${E}[48;2;1;2;3;31mx`), [
        { text: "x", fg: "ansi256(1)" },
    ]);
    assert.deepEqual(one(`${E}[48;5;9;32mx`), [{ text: "x", fg: "ansi256(2)" }]);
    assert.deepEqual(one(`${E}[41;1mx`), [{ text: "x", bold: true }]);
});
void test("a malformed 38 is ignored and ends its sequence", () => {
    assert.deepEqual(one(`${E}[38;2;999;0;0;1mx`), [{ text: "x" }]);
    assert.deepEqual(one(`${E}[38;5;256;1mx`), [{ text: "x" }]);
    assert.deepEqual(one(`${E}[38;5mx`), [{ text: "x" }]);
    assert.deepEqual(one(`${E}[38;2;1;2mx`), [{ text: "x" }]);
    assert.deepEqual(one(`${E}[38;9;1mx`), [{ text: "x" }]);
    assert.deepEqual(one(`${E}[1;38;2;;;1mx`), [{ text: "x", bold: true }]);
});
void test("cursor moves, erases and private modes are dropped", () => {
    for (const seq of ["[2K", "[1A", "[?25l", "[H", "[2J", "[3;4H", "[?1049h"])
        assert.deepEqual(one(`a${E}${seq}b`), [{ text: "ab" }], seq);
    assert.deepEqual(one(`${E}[31ma${E}[2Kb`), [
        { text: "ab", fg: "ansi256(1)" },
    ]);
});
void test("sequences with private markers, intermediates or colons are no SGR", () => {
    const seqs = [
        "[?1m",
        "[<1m",
        "[=1m",
        "[>1m",
        "[1 m",
        "[1:2m",
        "[38:2::255:0:0m",
        "[38:5:9m",
    ];
    for (const seq of seqs)
        assert.deepEqual(one(`${E}[31m${E}${seq}x`), [{ text: "x", fg: "ansi256(1)" }], seq);
});
void test("OSC sequences with BEL or ST terminators are dropped", () => {
    assert.deepEqual(one(`${E}]8;;http://x\x07link${E}]8;;\x07`), [
        { text: "link" },
    ]);
    assert.deepEqual(one(`${E}]8;;http://x${E}\\link${E}]8;;${E}\\`), [
        { text: "link" },
    ]);
    assert.deepEqual(one(`${E}]0;title\x07x`), [{ text: "x" }]);
    assert.deepEqual(one(`${E}]0;title${E}\\x`), [{ text: "x" }]);
});
void test("BEL, C0, C1, DEL and carriage returns are dropped", () => {
    assert.deepEqual(one("a\x07b\x00c\x1fd\x7fe\x85f\x9bg\rh"), [
        { text: "abcdefgh" },
    ]);
    assert.deepEqual(one("a\x9b31mb"), [{ text: "a31mb" }]);
});
void test("tabs are two spaces", () => {
    assert.deepEqual(one("a\tb"), [{ text: "a  b" }]);
});
void test("truncated sequences leave only their printable tail", () => {
    assert.deepEqual(one(`x${E}[31`), [{ text: "x[31" }]);
    assert.deepEqual(one(`x${E}[`), [{ text: "x[" }]);
    assert.deepEqual(one(`x${E}]8;;http`), [{ text: "x]8;;http" }]);
    assert.deepEqual(one(`a${E}[31b`), [{ text: "a" }]);
    assert.deepEqual(one(`a${E}`), [{ text: "a" }]);
});
void test("more than 32 parameters, or one over 3 digits, ignores the sequence", () => {
    assert.deepEqual(one(`${E}[${"1;".repeat(5000)}mx`), [{ text: "x" }]);
    assert.deepEqual(one(`${E}[${"1;".repeat(32)}1mx`), [{ text: "x" }]);
    assert.deepEqual(one(`${E}[${"1;".repeat(31)}1mx`), [
        { text: "x", bold: true },
    ]);
    assert.deepEqual(one(`${E}[38;2;999;0;0mx`), [{ text: "x" }]);
    assert.deepEqual(one(`${E}[0000031mx`), [{ text: "x" }]);
    assert.deepEqual(one(`${E}[1000mx`), [{ text: "x" }]);
    assert.deepEqual(one(`${E}[031mx`), [{ text: "x", fg: "ansi256(1)" }]);
});
void test("style carries across newlines but each row is explicit", () => {
    assert.deepEqual(colourRows(`${E}[31ma\nb${E}[0m\nc`), [
        [{ text: "a", fg: "ansi256(1)" }],
        [{ text: "b", fg: "ansi256(1)" }],
        [{ text: "c" }],
    ]);
});
void test("an escape sequence spanning a newline is dropped whole, as rows does", () => {
    const t = `a${E}]0;ti\ntle\x07b\nc`;
    assert.deepEqual(colourRows(t).map(plain), rows(t));
});
void test("empty rows are [] and trailing blank rows are dropped", () => {
    assert.deepEqual(colourRows(""), []);
    assert.deepEqual(colourRows(`\n${E}[31m  \n\n`), []);
    assert.deepEqual(colourRows("a\n\nb\n\n"), [
        [{ text: "a" }],
        [],
        [{ text: "b" }],
    ]);
});
void test("fuzz: row texts equal rows() and no span holds a control", () => {
    let seed = 0x2545f491;
    const rand = (n) => {
        seed ^= seed << 13;
        seed ^= seed >>> 17;
        seed ^= seed << 5;
        return (seed >>> 0) % n;
    };
    const alphabet = [
        "\x1b",
        "\x1b",
        "{ text: ",
        " }",
        "0",
        "1",
        "2",
        "3",
        "8",
        "9",
        ";",
        ":",
        "?",
        "m",
        "\x07",
        "\x00",
        "\x08",
        "\x0b",
        "\x1f",
        "\x7f",
        "\x80",
        "\x85",
        "\x9b",
        "\x9f",
        "\n",
        "\t",
        "\r",
        "a",
        "Z",
        " ",
        "\\",
        "漢",
        "😀",
        "\x1b[",
        "\x1b]",
        "\x1b[31m",
        "\x1b[0m",
        "\x1b[38;2;1;2;3m",
    ];
    const control = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/;
    for (let n = 0; n < 4000; n++) {
        let t = "";
        const len = rand(40);
        for (let i = 0; i < len; i++)
            t += alphabet[rand(alphabet.length)] ?? "";
        const got = colourRows(t, n % 2 ? "error" : undefined);
        assert.deepEqual(got.map(plain), rows(t), JSON.stringify(t));
        for (const line of got)
            for (const span of line) {
                assert.ok(span.text.length > 0, JSON.stringify(t));
                assert.doesNotMatch(span.text, control, JSON.stringify(t));
            }
    }
});
