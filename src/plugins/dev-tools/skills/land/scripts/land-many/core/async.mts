// The reply of the merge-async REST API (the request, or a poll of it) and what each reply means for a PR.
import { isRecord, parseJson } from "../../forge-watch/core/model.mjs";

/** The reply's fields, "-" where it has none. */
export interface AsyncReply {
  status: string;
  uuid: string;
  message: string;
  sha: string;
}

/** A string field of an object, or undefined (a missing or non-string value reads as absent). */
const field = (v: unknown, key: string): string | undefined => {
  const x = isRecord(v) ? v[key] : undefined;
  return typeof x === "string" && x !== "" ? x : undefined;
};

/**
 * The reply a request or poll printed. A 409 (a request already pending) comes with gh failing but still prints the
 * request's body, so stdout is read whatever the exit code. A body with a uuid and no status is a pending request.
 */
export function parseAsync(stdout: string): AsyncReply | undefined {
  const body = parseJson(stdout);
  if (!isRecord(body)) return undefined;
  const details = body.details;
  const uuid = field(details, "uuid") ?? field(body, "uuid") ?? "-";
  return {
    status: field(body, "status") ?? (uuid === "-" ? "-" : "pending"),
    uuid,
    message: field(details, "message") ?? field(body, "message") ?? "-",
    sha: field(details, "sha") ?? "-",
  };
}

export type AsyncAction =
  | { kind: "pending"; uuid: string }
  | { kind: "enqueued" }
  | { kind: "merged"; sha: string }
  /** A required check still running or not reported yet: not an end, request again on a later poll. */
  | { kind: "wait"; message: string }
  | { kind: "failed"; message: string }
  /** No usable status: a strike. */
  | { kind: "unexpected" };

const WAITS = /Required status check .* is (in progress|expected)/;

export function asyncAction(reply: AsyncReply | undefined): AsyncAction {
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
