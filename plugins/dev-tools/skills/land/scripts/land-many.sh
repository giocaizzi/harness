#!/usr/bin/env bash
# land-many.sh [--interval <s>] [--timeout <s>] <pr>...   land several approved PRs at once, never one after another
#
# A shim over land-many.mjs; behaviour, lines and exits in its header.
exec node "$(dirname "$0")/land-many.mjs" "$@"
