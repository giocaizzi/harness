import { test } from "node:test";
import assert from "node:assert/strict";
import { newReview, parsePrReviews, reviewExit, reviewLines, } from "./review.mjs";
const review = (over) => ({
    id: "R1",
    login: "alice",
    state: "APPROVED",
    body: "",
    ...over,
});
void test("parsePrReviews reads state, url and reviews, and skips what has no id", () => {
    const raw = JSON.stringify({
        state: "OPEN",
        url: "https://github.com/acme/app/pull/1",
        reviews: [
            { id: "R1", author: { login: "bob" }, state: "COMMENTED", body: "hi" },
            { author: { login: "x" }, state: "APPROVED" },
            { id: "R2", state: "PENDING" },
        ],
    });
    assert.deepEqual(parsePrReviews(raw), {
        state: "OPEN",
        url: "https://github.com/acme/app/pull/1",
        reviews: [
            { id: "R1", login: "bob", state: "COMMENTED", body: "hi" },
            { id: "R2", login: "", state: "PENDING", body: "" },
        ],
    });
    assert.equal(parsePrReviews("{"), undefined);
    assert.equal(parsePrReviews("{}"), undefined);
});
void test("newReview skips the baseline, pending and dismissed reviews", () => {
    const reviews = [
        review({ id: "R1" }),
        review({ id: "R2", state: "PENDING" }),
        review({ id: "R3", state: "DISMISSED" }),
        review({ id: "R4", state: "CHANGES_REQUESTED" }),
    ];
    assert.equal(newReview(reviews, new Set(["R1"]))?.id, "R4");
    assert.equal(newReview(reviews.slice(0, 3), new Set(["R1"])), undefined);
});
void test("reviewLines: the verdict, then the first 20 lines of the body, indented and sanitized", () => {
    const body = Array.from({ length: 25 }, (_, i) => `l${String(i)}`).join("\n");
    const lines = reviewLines("7", review({ state: "CHANGES_REQUESTED", login: "al\u001b[31mice", body }));
    assert.equal(lines[0], "PR 7: changes requested review by alice");
    assert.equal(lines.length, 21);
    assert.equal(lines[1], "  l0");
    assert.equal(lines[20], "  l19");
    assert.deepEqual(reviewLines("7", review({ state: "COMMENTED" })), [
        "PR 7: commented review by alice",
    ]);
});
void test("reviewExit is 3 for changes requested and 0 otherwise", () => {
    assert.equal(reviewExit(review({ state: "CHANGES_REQUESTED" })), 3);
    assert.equal(reviewExit(review({ state: "APPROVED" })), 0);
    assert.equal(reviewExit(review({ state: "COMMENTED" })), 0);
});
