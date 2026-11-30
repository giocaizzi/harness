#!/usr/bin/env bash
# wait-pr.sh <pr> [--interval <s>] [--timeout <s>]   wait on a PR until it ends, whichever way it ends
#
# A shim over ci-watch.mjs --pr: the contract, the exit codes and the environment (WAIT_PR_INTERVAL 45,
# WAIT_PR_TIMEOUT 5400, GH_REPO) are documented in that file's header.
set -u
interval=${WAIT_PR_INTERVAL:-45} timeout=${WAIT_PR_TIMEOUT:-5400}
WAIT_PR_INTERVAL=$interval WAIT_PR_TIMEOUT=$timeout CI_WATCH_LABEL=wait-pr exec node "$(dirname "$0")/ci-watch.mjs" --pr "$@"
