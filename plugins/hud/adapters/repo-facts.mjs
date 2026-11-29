import { execFile } from "node:child_process";
import { forgeOf, githubPr, gitlabMr, azurePr, repoState, } from "../core/forge/payloads.mjs";
import { linkRepo } from "../core/forge/links.mjs";
export const run = (argv, cwd) => new Promise((resolve) => execFile(argv[0] ?? "", argv.slice(1), { cwd, timeout: 8000, windowsHide: true }, (err, out) => {
    resolve(err ? null : out);
}));
export async function readRepo(cwd, exec = run) {
    const j = async (argv) => {
        try {
            return JSON.parse((await exec(argv, cwd)) ?? "null");
        }
        catch {
            return null;
        }
    };
    const forge = forgeOf((await exec(["git", "remote", "get-url", "origin"], cwd))?.trim());
    let pr = null;
    if (forge === "github")
        pr = githubPr((await j([
            "gh",
            "pr",
            "view",
            "--json",
            "number,url,state,statusCheckRollup",
        ])));
    if (forge === "gitlab")
        pr = gitlabMr((await j(["glab", "mr", "view", "--output", "json"])));
    if (forge === "azure") {
        const branch = (await exec(["git", "branch", "--show-current"], cwd))?.trim();
        const list = branch
            ? (await j([
                "az",
                "repos",
                "pr",
                "list",
                "--source-branch",
                branch,
                "--status",
                "all",
                "--top",
                "1",
                "--output",
                "json",
            ]))
            : null;
        const id = list?.[0]
            ?.pullRequestId;
        pr = azurePr(list, id
            ? (await j([
                "az",
                "repos",
                "pr",
                "policy",
                "list",
                "--id",
                String(id),
                "--output",
                "json",
            ]))
            : null);
    }
    const counts = await exec(["git", "rev-list", "--left-right", "--count", "@{u}...HEAD"], cwd);
    return {
        ...repoState(pr, counts, await exec(["git", "diff", "--shortstat", "HEAD"], cwd), await exec(["git", "status", "--porcelain"], cwd)),
        links: await linkRepo((argv) => exec(argv, cwd)),
    };
}
