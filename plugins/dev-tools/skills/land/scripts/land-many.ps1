# land-many.ps1 [--interval <s>] [--timeout <s>] <pr>...   land several approved PRs at once, never one after another
#
# A shim over land-many.mjs; behaviour, lines and exits in its header.
& node (Join-Path $PSScriptRoot 'land-many.mjs') @args
exit $LASTEXITCODE
