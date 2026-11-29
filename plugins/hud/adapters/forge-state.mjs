export function isRecord(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
export async function fetchState(run, r, { repo, sigil, n }) {
    const json = async (argv) => {
        try {
            const out = await run(argv);
            if (!out)
                return null;
            const parsed = JSON.parse(out);
            return isRecord(parsed) ? parsed : null;
        }
        catch {
            return null;
        }
    };
    if (r.forge === "github") {
        const j = await json([
            "gh",
            "api",
            "--hostname",
            r.host ?? "github.com",
            `repos/${repo ?? r.path ?? ""}/issues/${String(n)}`,
        ]);
        if (!j || typeof j.state !== "string")
            return null;
        if (!isRecord(j.pull_request))
            return {
                kind: "issue",
                state: j.state !== "closed"
                    ? "open"
                    : j.state_reason === "not_planned"
                        ? "not_planned"
                        : "completed",
            };
        const pr = j.pull_request;
        return {
            kind: "pr",
            state: pr.merged_at
                ? "merged"
                : j.state === "closed"
                    ? "closed"
                    : j.draft
                        ? "draft"
                        : "open",
        };
    }
    if (r.forge === "gitlab") {
        const mr = sigil === "!";
        const j = await json([
            "glab",
            "api",
            "--hostname",
            r.host ?? "gitlab.com",
            `projects/${encodeURIComponent(repo ?? r.path ?? "")}/${mr ? "merge_requests" : "issues"}/${String(n)}`,
        ]);
        if (!j || typeof j.state !== "string")
            return null;
        const state = j.state === "merged"
            ? "merged"
            : j.state === "closed"
                ? "closed"
                : j.draft || j.work_in_progress
                    ? "draft"
                    : "open";
        return { kind: mr ? "pr" : "issue", state };
    }
    const org = `https://dev.azure.com/${r.org ?? ""}`;
    if (sigil === "!") {
        const j = await json([
            "az",
            "repos",
            "pr",
            "show",
            "--id",
            String(n),
            "--org",
            org,
            "--output",
            "json",
        ]);
        if (!j || typeof j.status !== "string")
            return null;
        return {
            kind: "pr",
            state: j.status === "completed"
                ? "merged"
                : j.status === "abandoned"
                    ? "closed"
                    : j.isDraft
                        ? "draft"
                        : "open",
        };
    }
    const j = await json([
        "az",
        "boards",
        "work-item",
        "show",
        "--id",
        String(n),
        "--org",
        org,
        "--output",
        "json",
    ]);
    const fields = isRecord(j?.fields) ? j.fields : undefined;
    const s = typeof fields?.["System.State"] === "string"
        ? fields["System.State"]
        : undefined;
    return s
        ? {
            kind: "workitem",
            state: /closed|done|removed|resolved|completed/i.test(s)
                ? "closed"
                : "open",
        }
        : null;
}
