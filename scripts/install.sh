#!/bin/sh
# Purpose: v0.1-5 - install the Codex attachment manager on macOS or Linux in one line, without opening GitHub:
#   curl -fsSL https://github.com/chipfighter/context-attachment-manager/releases/latest/download/install.sh | sh
# Codex's own command line adds this repository as a plugin marketplace and installs the plugin; the installed plugin
# then starts its local engine (cam setup) and points Codex at it. Running it again upgrades. Restart Codex afterwards.
# Input: CAM_REF (a tag or branch; a release sets its own tag), CAM_SOURCE (a local checkout, for tests),
# CODEX_CLI_PATH, CODEX_HOME. Output: Codex's plugin cache, config.toml (backed up first) and, when needed, .env.
set -eu

repo=chipfighter/context-attachment-manager
name=codex-attachment-manager
plugin="$name@$name"

find_codex() {
  if [ -n "${CODEX_CLI_PATH:-}" ] && [ -x "$CODEX_CLI_PATH" ]; then printf '%s\n' "$CODEX_CLI_PATH"; return 0; fi
  # The desktop app ships one; Codex's own installer puts it in ~/.local/bin.
  for candidate in \
    /Applications/ChatGPT.app/Contents/Resources/codex \
    /Applications/Codex.app/Contents/Resources/codex \
    "$HOME/Applications/ChatGPT.app/Contents/Resources/codex" \
    "$HOME/Applications/Codex.app/Contents/Resources/codex" \
    "$HOME/.local/bin/codex"
  do
    if [ -x "$candidate" ]; then printf '%s\n' "$candidate"; return 0; fi
  done
  command -v codex
}

# Pin tags to their peeled commit SHA so Codex does not treat annotated tags as stale on startup (#36).
resolve_tag_commit() {
  repo_url=$1
  target=$2
  case "$target" in
    *[!0-9A-Fa-f]*) ;;
    *)
      if [ "${#target}" -eq 40 ]; then
        printf '%s\n' "$target" | tr 'A-F' 'a-f'
        return 0
      fi
      ;;
  esac
  if ! command -v git >/dev/null 2>&1; then
    printf '%s\n' "$target"
    return 0
  fi
  resolved=$(GIT_TERMINAL_PROMPT=0 GIT_OPTIONAL_LOCKS=0 git ls-remote --tags -- "$repo_url" "refs/tags/$target" "refs/tags/$target^{}" 2>/dev/null | awk -v tag="$target" '
    length($1) == 40 && $1 ~ /^[0-9A-Fa-f]+$/ && $2 == "refs/tags/" tag "^{}" { peeled = tolower($1) }
    length($1) == 40 && $1 ~ /^[0-9A-Fa-f]+$/ && $2 == "refs/tags/" tag { direct = tolower($1) }
    END { if (peeled != "") print peeled; else if (direct != "") print direct }
  ' || true)
  if [ -n "$resolved" ]; then
    printf '%s\n' "$resolved"
  else
    printf '%s\n' "$target"
  fi
}

codex=$(find_codex) || {
  printf '%s\n' 'Codex command line not found. Install Codex (the desktop app, or the command line), or set CODEX_CLI_PATH.' >&2
  exit 1
}
codex_home=${CODEX_HOME:-$HOME/.codex}
# A release replaces the placeholder with its commit; a copy from the repository follows the default branch.
ref=${CAM_REF:-__CAM_REF__}
case "$ref" in __*) ref= ;; esac
source=${CAM_SOURCE:-$repo}
use_ref=no
if [ -n "$ref" ]; then
  if [ -z "${CAM_SOURCE:-}" ]; then
    use_ref=yes
  elif [ -n "${CAM_REF:-}" ]; then
    case "$source" in
      http://*|https://*|ssh://*|git@*) use_ref=yes ;;
    esac
  fi
fi
if [ "$use_ref" = yes ]; then
  case "$source" in
    http://*|https://*|ssh://*|git@*) git_url=$source ;;
    *) git_url="https://github.com/$source.git" ;;
  esac
  ref=$(resolve_tag_commit "$git_url" "$ref")
fi

printf 'Installing the plugin with %s ...\n' "$codex"
# Keep older runtimes usable if Codex's cache cleanup meets files still in use.
cache_root="$codex_home/plugins/cache/$name/$name"
cache_backup=$(mktemp -d "${TMPDIR:-/tmp}/cam-runtime-backup-XXXXXXXX")
if [ -d "$cache_root" ]; then cp -R "$cache_root/." "$cache_backup/"; fi
installed_version=
restore_caches() {
  for saved in "$cache_backup"/*; do
    [ -d "$saved" ] || continue
    saved_version=${saved##*/}
    [ "$saved_version" != "$installed_version" ] || continue
    mkdir -p "$cache_root/$saved_version"
    cp -R "$saved/." "$cache_root/$saved_version/"
  done
}
trap restore_caches 0
# Refresh marketplace metadata without deleting the working plugin first.
"$codex" plugin marketplace remove "$name" >/dev/null 2>&1 || true
if [ "$use_ref" != yes ]; then
  "$codex" plugin marketplace add "$source"
else
  "$codex" plugin marketplace add "$source" --ref "$ref"
fi
"$codex" plugin add --json "$plugin" > "$cache_backup/install-result.json"
version=$(sed -n 's/^[[:space:]]*"version":[[:space:]]*"\([^"]*\)".*/\1/p' "$cache_backup/install-result.json")
case "$version" in ''|*[!0-9A-Za-z.+-]*) printf '%s\n' 'Invalid installed plugin version.' >&2; exit 1 ;; esac
installed="$cache_root/$version"
if [ ! -f "$installed/src/cam.ts" ]; then
  printf 'The plugin did not arrive in %s.\n' "$installed" >&2
  exit 1
fi
installed_version=$version
restore_caches
trap - 0
# The installed plugin checks the settings and starts the engine before switching the connection.
printf '%s\n' 'Starting the local engine and setting up the Codex connection ...'
if ! "$installed/scripts/launch" "$installed/src/cam.ts" setup; then
  printf '%s\n' 'Codex connection setup failed. See the error above.' >&2
  exit 1
fi
printf '\n%s\n' 'Done. Restart Codex, then open the panel from the side panel: New tab > Plugins and MCP.'
