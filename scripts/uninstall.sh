#!/bin/sh
# Purpose: v0.1-5 - remove the Codex attachment manager on macOS or Linux in one line; also the way back when Codex
# cannot connect because the plugin was removed without turning it off in the panel first:
#   curl -fsSL https://github.com/chipfighter/context-attachment-manager/releases/latest/download/uninstall.sh | sh
# Takes out only the marked blocks this tool wrote to config.toml and .env (config.toml is backed up first), then removes
# the plugin and its marketplace with Codex's own command line. Needs neither Node nor any of the plugin's files.
# Input: CODEX_HOME, CAM_DATA_DIR, XDG_DATA_HOME, CODEX_CLI_PATH. Output: config.toml, .env, Codex's plugin cache.
set -eu

name=codex-attachment-manager
plugin="$name@$name"
codex_home=${CODEX_HOME:-$HOME/.codex}
if [ -n "${CAM_DATA_DIR:-}" ]; then data_dir=$CAM_DATA_DIR
elif [ "$(uname -s)" = Darwin ]; then data_dir="$HOME/Library/Application Support/$name"
else data_dir="${XDG_DATA_HOME:-$HOME/.local/share}/$name"
fi

# Work in bytes so BOM, UTF-8 and each individual line ending round-trip.
# POSIX awk strips the record separator, so count the actual LFs separately.
strip_blocks() {
  lf=$(LC_ALL=C wc -l < "$1") || return 2
  # Git Bash needs BINMODE to keep CRLF. Other awk implementations ignore it.
  LC_ALL=C awk -v BINMODE=3 -v lf="$lf" -v kind="$3" '
    function trim(s) { sub(/^[ \t\r]+/, "", s); sub(/[ \t\r]+$/, "", s); return s }
    function invalid() { exit 2 }

    # Decode only JSON strings, never evaluate a config line as shell code.
    function hex4(s,   i,n,d) {
      if (length(s) != 4) invalid()
      for (i = 1; i <= 4; i++) {
        d = index("0123456789abcdef", tolower(substr(s,i,1)))
        if (!d) invalid()
        n = n * 16 + d - 1
      }
      return n
    }
    function utf8(n,   tail,head,count) {
      if (n < 32 && n != 9) invalid()
      if (n < 128) return sprintf("%c", n)
      if (n < 2048) { head = 192; count = 1 }
      else if (n < 65536) { head = 224; count = 2 }
      else { head = 240; count = 3 }
      while (count--) {
        tail = sprintf("%c", 128 + n % 64) tail
        n = int(n / 64)
      }
      return sprintf("%c", head + n) tail
    }
    function decode(s,   i,c,v,n,lo) {
      if (s !~ /^"([^"\\]|\\.)*"$/ || s ~ /[[:cntrl:]]/) invalid()
      for (i = 2; i < length(s); i++) {
        c = substr(s,i,1)
        if (c == "\\") {
          c = substr(s,++i,1)
          if (c == "t") c = "\t"
          else if (c == "u") {
            n = hex4(substr(s,i+1,4)); i += 4
            if (n >= 55296 && n <= 56319) {
              if (substr(s,i+1,2) != "\\u") invalid()
              lo = hex4(substr(s,i+3,4)); i += 6
              if (lo < 56320 || lo > 57343) invalid()
              n = 65536 + (n - 55296) * 1024 + lo - 56320
            } else if (n >= 56320 && n <= 57343) invalid()
            c = utf8(n)
          } else if (c != "\"" && c != "\\" && c != "/") invalid()
        }
        v = v c
      }
      return v
    }

    # Match the single-line endpoint keys emitted by routeUpstreams, including
    # dotted paths and quoted provider names with embedded dots, # or =.
    function scalar(s) { return substr(s,1,1) == "\"" ? decode(s) : substr(s,2,length(s)-2) }
    function endpoint(s,   name,part,path,first,depth) {
      s = trim(s)
      while (match(s, /^([a-zA-Z0-9_-]+|"([^"\\]|\\.)*"|\047[^\047]*\047)/)) {
        part = substr(s,1,RLENGTH)
        s = trim(substr(s,RLENGTH+1))
        name = part ~ /^["\047]/ ? scalar(part) : part
        if (++depth == 1) first = name
        path = path length(name) ":" name
        if (substr(s,1,1) != ".") break
        s = trim(substr(s,2))
        if (substr(s,1,1) == "=") return ""
      }
      if (name == "openai_base_url") { if (depth != 1) return "" }
      else if (name != "base_url" || depth > 3 || (depth == 3 && first != "model_providers")) return ""
      if (s !~ /^=[ \t]*("([^"\\]|\\.)*"|\047[^\047]*\047)[ \t]*(#.*)?$/) return ""
      sub(/^=[ \t]*/, "", s)
      match(s, /^("([^"\\]|\\.)*"|\047[^\047]*\047)/)
      value = scalar(substr(s,1,RLENGTH))
      return path
    }

    # A marker inside a TOML multiline string is just user text. Ignore
    # comments and escaped quotes while tracking the delimiter across lines.
    function scan(s,   i,c,q) {
      for (i = 1; i <= length(s); i++) {
        c = substr(s,i,1)
        if (multi != "") {
          if (multi == "\"" && c == "\\") i++
          else if (substr(s,i,3) == (multi multi multi)) {
            i += 2
            while (substr(s,i+1,1) == multi) i++
            multi = ""
          }
        } else if (q != "") {
          if (q == "\"" && c == "\\") i++
          else if (q == c) q = ""
        } else if (c == "#") break
        else if (c == "\"" || c == "\047") {
          if (substr(s,i,3) == (c c c)) { multi = c; i += 2 }
          else q = c
        }
      }
    }
    function keep(s,eol) { out[++kept] = s; ending[kept] = eol; if (trim(s) != "") nonempty = 1 }
    function local_route(s) {
      return tolower(trim(s)) ~ /^http:\/\/(localhost|127\.0\.0\.1|\[::1\]):[0-9]+\/__cam\/routes\//
    }
    function managed_route(s) {
      if (!sub(/^http:\/\/(localhost|127\.0\.0\.1|\[::1\]):[0-9]+\/__cam\/routes\//, "", s)) return 0
      return length(s) == 32 && s ~ /^[a-f0-9]+$/
    }
    function restore(start,last,   original,managed,key,route,k,s,actual) {
      if (last < start + 3 || line[start+1] !~ /^# original: / || line[start+2] !~ /^# managed: /) invalid()
      original = decode(trim(substr(line[start+1],13)))
      managed = decode(trim(substr(line[start+2],12)))
      key = endpoint(managed)
      route = value
      if (!key || !managed_route(route) || endpoint(original) != key) invalid()
      if (tolower(trim(value)) !~ /^https?:\/\// || local_route(value)) invalid()
      for (k = start + 3; k < last; k++) {
        s = line[k]
        actual = quoted[k] ? "" : endpoint(s)
        if (actual == key && value == route) s = original
        else if (actual && local_route(value)) invalid()
        keep(s, eol[k == last-1 ? last : k])
      }
    }
    function proxy_setting(s) {
      if (kind == "env") return s ~ /^NO_PROXY=/
      s = trim(s)
      return s ~ /^openai_base_url[ \t]*=[ \t]*["\047]http:\/\/localhost:[0-9]+\/backend-api\/codex["\047][ \t]*(#.*)?$/ ||
             s ~ /^(features\.)?respect_system_proxy[ \t]*=[ \t]*true[ \t]*(#.*)?$/
    }
    {
      if (NR == 1 && sub(/^\357\273\277/, "")) bom = "\357\273\277"
      eol[NR] = NR > lf + 0 ? "" : (sub(/\r$/, "") ? "\r\n" : "\n")
      line[NR] = $0
      quoted[NR] = multi != ""
      if (kind == "config") scan($0)
    }
    END {
      proxy = "# >>> codex-attachment-manager: managed proxy setting, remove it with the tool >>>"
      mcp = "# >>> codex-attachment-manager: managed MCP server, remove it with the tool >>>"
      upstream = "# >>> codex-attachment-manager: managed upstream setting >>>"
      stop = "# <<< codex-attachment-manager <<<"
      for (i = 1; i <= NR; i++) {
        t = quoted[i] ? "" : trim(line[i])
        # A route moved outside its upstream block must not outlive the plugin.
        if (kind == "config" && (!start || marker == proxy) && index(tolower(t), "/__cam/routes/") && endpoint(t) && local_route(value)) invalid()
        if (t == proxy || t == mcp || t == upstream) {
          if (start || (kind == "env" && t != proxy)) invalid()
          start = i; marker = t
        } else if (t == stop) {
          if (!start) invalid()
          if (marker == upstream) restore(start,i)
          else {
            if (marker == proxy) {
              for (j = start + 1; j < i; j++)
                if (quoted[j] || !proxy_setting(line[j])) keep(line[j],eol[j])
              if (kept && eol[i] == "") ending[kept] = ""
            }
            if (!kept && i < NR && line[i+1] == "") i++
          }
          start = 0; changed = 1
        } else if (tolower(t) ~ /^#[ \t]*(>+|<+)[ \t]*codex-attachment-manager([^A-Za-z0-9_]|$)/) invalid()
        else if (!start) keep(line[i],eol[i])
      }
      if (start) invalid()
      if (!changed) exit 10
      if (kind == "env" && !nonempty) exit 0
      printf "%s", bom
      for (k = 1; k <= kept; k++) printf "%s%s", out[k], ending[k]
    }' < "$1" > "$2"
}

# Validate both files before changing either. Keep private temporary files
# alongside the originals so each replacement is an atomic rename.
config="$codex_home/config.toml"
dotenv="$codex_home/.env"
config_tmp=
env_tmp=
cleanup() {
  if [ -n "$config_tmp" ]; then rm -f "$config_tmp"; fi
  if [ -n "$env_tmp" ]; then rm -f "$env_tmp"; fi
}
trap cleanup 0
prepare() {
  status=0
  strip_blocks "$1" "$2" "$3" || status=$?
  case "$status" in
    0) ;;
    10) rm -f "$2" ;;
    *) printf 'Invalid or incomplete CAM block in %s. No files were changed.\n' "$1" >&2; exit 1 ;;
  esac
}
if [ -f "$config" ]; then
  config_tmp=$(mktemp "$config.cam-XXXXXXXX")
  prepare "$config" "$config_tmp" config
fi
if [ -f "$dotenv" ]; then
  env_tmp=$(mktemp "$dotenv.cam-XXXXXXXX")
  prepare "$dotenv" "$env_tmp" env
fi
if [ -f "$config_tmp" ]; then
  mkdir -p "$data_dir/config-backup"
  cp "$config" "$data_dir/config-backup/config.toml.$(date -u +%Y-%m-%dT%H-%M-%S.000Z)"
  mv "$config_tmp" "$config"
  printf '%s\n' 'Removed the managed CAM blocks from config.toml.'
else
  printf '%s\n' 'config.toml holds no proxy settings of this tool.'
fi
if [ -f "$env_tmp" ]; then
  if [ -s "$env_tmp" ]; then mv "$env_tmp" "$dotenv"; else rm -f "$dotenv"; fi
  printf '%s\n' 'The NO_PROXY block was taken out of .env.'
fi

codex=
if [ -n "${CODEX_CLI_PATH:-}" ] && [ -x "$CODEX_CLI_PATH" ]; then codex=$CODEX_CLI_PATH; fi
for candidate in \
  /Applications/ChatGPT.app/Contents/Resources/codex \
  /Applications/Codex.app/Contents/Resources/codex \
  "$HOME/Applications/ChatGPT.app/Contents/Resources/codex" \
  "$HOME/Applications/Codex.app/Contents/Resources/codex" \
  "$HOME/.local/bin/codex"
do
  if [ -z "$codex" ] && [ -x "$candidate" ]; then codex=$candidate; fi
done
if [ -z "$codex" ]; then codex=$(command -v codex || true); fi
if [ -n "$codex" ]; then
  removed=yes
  "$codex" plugin remove "$plugin" >/dev/null 2>&1 || removed=no
  "$codex" plugin marketplace remove "$name" >/dev/null 2>&1 || removed=no
  if [ "$removed" = yes ]; then
    printf '%s\n' 'The plugin and its marketplace were removed from Codex.'
  else
    printf '%s\n' 'Codex could not confirm plugin removal. Check the Plugins page in Codex.' >&2
  fi
else
  printf '%s\n' 'Codex command line not found: remove the plugin on the Plugins page in Codex.'
fi
printf '\nDone. Restart Codex. Selections and logs stay in %s; delete that folder if you do not need them.\n' "$data_dir"
