// The reply of the merge-async REST API (the request, or a poll of it) and what each reply means for a PR.
import { isRecord, parseJson } from "../../forge-watch/core/model.mjs";
/** A string field of an object, or undefined (a missing or non-string value reads as absent). */
const field = (v, key) => {
    const x = isRecord(v) ? v[key] : undefined;
    return typeof x === "string" && x !== "" ? x : undefined;
};
/**
 * The reply a request or poll printed. A 409 (a request already pending) comes with gh failing but still prints the
 * request's body, so stdout is read whatever the exit code. A body with a uuid and no status is a pending request.
 */
export function parseAsync(stdout) {
    const body = parseJson(stdout);
    if (!isRecord(body))
        return undefined;
    const details = body.details;
    const uuid = field(details, "uuid") ?? field(body, "uuid") ?? "-";
    return {
        status: field(body, "status") ?? (uuid === "-" ? "-" : "pending"),
        uuid,
        message: field(details, "message") ?? field(body, "message") ?? "-",
        sha: field(details, "sha") ?? "-",
    };
}
const WAITS = /Required status check .* is (in progress|expected)/;
export function asyncAction(reply) {
    switch (reply?.status) {
        case "pending":
            return { kind: "pending", uuid: reply.uuid };
        case "enqueued":
            return { kind: "enqueued" };
        case "merged":
            return { kind: "merged", sha: reply.sha };
        case "failed":
            return WAITS.test(reply.message)
                ? { kind: "wait", message: reply.message }
                : { kind: "failed", message: reply.message };
        default:
            return { kind: "unexpected" };
    }
}
