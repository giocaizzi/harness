import { defined } from "../command/util.mjs";

// `python`: the Python manager of the repo in cwd ('uv', 'poetry', 'pipenv', 'pip'; null for none), for deny rules with `when`.
// A whole command that only prints files (`cat f`, `head -n 5 f`, `sed -n 1,20p f`): the harness's read tool does it better.
export const SHELL_READ =
  /^\s*(?:(?:cat|head|tail|less|more)(?:\s+-[\w-]+(?:\s+\d+)?)*|sed\s+-n\s+\S+)(?:\s+[^\s|;&<>()`$]+)+\s*$/;
// A command that only prints project files: `cat`, `head`, `tail`, `less`, `more` or `sed -n <range>p` of plain relative
// paths (no leading `/` or `~`, no `:` or `\` (a Windows drive, a PowerShell `env:`), no `..`, no empty or `.` segment), optionally after one `cd <dir> &&` of the same form.
// No quotes, variables, globs, redirections or pipes, no sed script but a line range, and no path that looks like a
// secret (`.env*`, keys, tokens, `.git/config`, Terraform state, ...). The guard allows these outright, so a harness
// prompt never stalls a read; anything outside the working tree goes through the harness's own permission flow.
const PLAIN_TOKEN = /^[\w./@%+=:,~-]+$/;
const SED_RANGE = /^(?:\d+|\$)(?:,(?:\d+|\$))?p$/;
const RELATIVE_PATH = (p: string) =>
  !/^[/~]|[:\\]/.test(p) &&
  p
    .split("/")
    .every(
      (x, i, all) =>
        (x !== "" || i === all.length - 1) && x !== "." && x !== "..",
    );
const SECRET_PATH =
  /(?:^|\/)(?:\.git\/config|[^/]*\.tf(?:state|vars)(?:\.[\w.-]+)?|[^/]*\.env|auth\.json|[^/]*history|\.env(?:rc)?(?:\.[\w.-]+)?|\.netrc|\.npmrc|\.pypirc|\.pgpass|\.git-credentials|id_[\w-]+|[^/]*(?:secret|token|credential|passw|private)[^/]*|[^/]*\.(?:pem|key|p12|pfx|kdbx|keychain(?:-db)?|jks|asc|gpg)|kubeconfig|[^/]*\.kubeconfig)$|(?:^|\/)\.(?:ssh|gnupg|aws|azure|kube|docker|password-store|config\/gh|config\/gcloud)(?:\/|$)|^\/(?:dev|proc|sys)\//i;
export function pureRead(command: string): boolean {
  const m = /^\s*(?:cd\s+(\S+)\s*&&\s*)?(\S+)((?:[ \t]+\S+)+)\s*$/.exec(
    command,
  );
  if (
    !m ||
    (m[1] &&
      (!PLAIN_TOKEN.test(m[1]) ||
        !RELATIVE_PATH(m[1]) ||
        SECRET_PATH.test(m[1])))
  )
    return false;
  const [tool, words] = [m[2], defined(m[3]).trim().split(/\s+/)];
  if (!words.every((w) => PLAIN_TOKEN.test(w))) return false;
  let paths;
  if (tool === "sed") {
    if (words[0] !== "-n" || !SED_RANGE.test(words[1] ?? "")) return false;
    paths = words.slice(2);
  } else if (/^(?:cat|head|tail|less|more)$/.test(defined(tool))) {
    paths = words.filter(
      (w, i) =>
        !w.startsWith("-") &&
        !(/^\d+$/.test(w) && /^-[nc]$/.test(words[i - 1] ?? "")),
    );
  } else return false;
  // Judged joined to the `cd` dir, so `cd .config && cat gh/hosts.yml` is `.config/gh/hosts.yml`.
  return (
    paths.length > 0 &&
    paths.every(
      (p) =>
        !p.startsWith("-") &&
        RELATIVE_PATH(p) &&
        !SECRET_PATH.test(
          (m[1] ? `${m[1].replace(/\/+$/, "")}/${p}` : p).replace(/\/+$/, ""),
        ),
    )
  );
}
