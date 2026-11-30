/** The leading `gh api` arguments for a repo: its host, when it is not github.com. */
export const apiArgs = (repo) => repo.host ? ["api", "--hostname", repo.host] : ["api"];
