import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { FD_DUP, REDIRECT } from "./segments.mjs";
// The redirect scans before #310: quadratic on a long run of digits, kept here as the oracle the linear ones must
// match exactly.
const OLD_REDIRECT = /\d*[<>]+(&\d+|\s*[^\s;&|]+)/g;
const OLD_FD_DUP = /\d*[<>]&\d+/g;
const corpus = JSON.parse(readFileSync(new URL("../corpus.json", import.meta.url), "utf8")).map(([command]) => command);
// A fixed-seed generator over the characters the scans care about, so every run checks the same strings.
function* samples(count) {
    const alphabet = "0123<>&|; \tab-";
    let seed = 310;
    const next = () => {
        seed = (seed * 1103515245 + 12345) % 2 ** 31;
        return seed;
    };
    for (let i = 0; i < count; i++) {
        let s = "";
        for (let n = next() % 14; n > 0; n--)
            s += alphabet.charAt(next() % alphabet.length);
        yield s;
    }
}
void test("the linear redirect scans drop exactly what the old ones dropped (#310)", () => {
    for (const s of [
        ...corpus,
        ...samples(50_000),
        "make 2>&1 | tee log",
        "cmd 12>out 3<&0 >>log <in",
        "a12>f",
        "x>&12 2>y",
        "1>>&-",
        "echo 1234 5>f",
    ]) {
        assert.equal(s.replace(REDIRECT, " "), s.replace(OLD_REDIRECT, " "), s);
        assert.equal(s.replace(FD_DUP, " "), s.replace(OLD_FD_DUP, " "), s);
    }
});
