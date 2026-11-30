#!/usr/bin/env bash
# Omni installer for Linux and macOS - the counterpart of install/install.ps1.
#
# Fresh machine (no clone needed):
#
#   curl -fsSL https://raw.githubusercontent.com/tattooinmtl/omni/main/install/install.sh | bash
#
# From a checkout, to update it and re-run setup:
#
#   ./install/install.sh                # update (the default)
#   ./install/install.sh --no-update    # only say whether an update exists
#   ./install/install.sh --force        # update even over local changes / resync every file
#
# Options (or the environment variable beside each):
#   --dir DIR        where Omni lives          OMNI_INSTALL_DIR   (default ~/.omni)
#   --branch NAME    the branch to follow      OMNI_BRANCH        (default main)
#   --bin-dir DIR    where the omni launcher goes  OMNI_BIN_DIR   (default ~/.local/bin)
#   --with-router    also set up the Python intent router (scikit-learn is
#                    skipped where it has no prebuilt package, e.g. Termux)
#   --with-runtime   also install the runtime pack (rg, fd, jq: pinned,
#                    checksum-verified, into <dir>/vendor)    OMNI_RUNTIME=1
#   --llama CHOICE   local AI with llama.cpp                  OMNI_LLAMA
#                      none (default) - add it later with /llama update
#                      cpu   the CPU build
#                      cuda  the CPU build plus the CUDA 13.4 build (Linux
#                            x64/arm64, NVIDIA driver 580+, ~610 MB more)
#                      auto  cpu, plus cuda when nvidia-smi finds a GPU
#                    On Termux any choice but none means: pkg install llama-cpp
#   --models-dir DIR where local .gguf models go, created if missing
#                    (default ~/models; '' skips it)         OMNI_MODELS_DIR
#   --no-deps        don't install anything missing    OMNI_NO_DEPS=1
#   --no-tools       only the required dependencies    OMNI_NO_TOOLS=1
#   --deps-only      install the dependencies, then stop
#   --no-update, --force
#   OMNI_REPO_URL    a git URL to install from instead of GitHub (a mirror, a test)
#   OMNI_ARCHIVE_URL a .tar.gz to sync from when there is no git (default: GitHub's branch archive)
#   OMNI_PKG_MANAGER apt, dnf, yum, pacman, zypper, apk or brew (default: the one found)
#   OMNI_NODE_DIR    where a private Node goes (default ~/.local/share/omni/node)
#   OMNI_NODE_MAJOR  which Node line to fetch (default 24, the LTS)
#   OMNI_NODE_DIST_URL  a mirror of https://nodejs.org/dist
#
# Dependencies, before anything else (skip with --no-deps):
#   - git, curl and tar, then ripgrep, fd, jq and ffmpeg (--no-tools skips
#     these four) with the system package manager: apt, dnf, yum, pacman,
#     zypper, apk or Homebrew. It asks sudo only for what is missing.
#   - Node.js 20+: when it is missing or too old, Node 24 LTS from nodejs.org
#     into ~/.local/share/omni/node, checksum-verified, no sudo, the system
#     Node untouched (Homebrew's node on macOS, apk's on Alpine). The omni
#     launcher then runs that Node.
#
# Like the Windows installer it:
#   - clones, or updates by fast-forward only: never over uncommitted changes
#     to a file the update also changes, never leaving local commits behind,
#     never a merge commit. It says so and stops instead.
#   - without git, downloads the branch archive and syncs it in, keeping
#     agent/, .env and vendor/.
#   - checks the files Omni can't run without (install/required-files.json).
#   - runs scripts/setup.mjs, which never overwrites .env or agent/settings.json
#     and needs no secret.
#   - puts an `omni` launcher in ~/.local/bin (no sudo, no npm link).
#   - says plainly when the update did not apply.
# The version comes from package.json, never from this file.
#
# Termux (Android phones and tablets) is detected and handled on its own:
#   - packages come from `pkg` (no sudo), Node too (nodejs-lts): nodejs.org's
#     Linux builds need glibc, which Android doesn't have.
#   - temp files go in $PREFIX/tmp: Android has no writable /tmp.
#   - the launcher goes in $PREFIX/bin, already on PATH, with a #! that
#     points into $PREFIX (there is no /bin/sh).
#   OMNI_TERMUX=1 or 0 overrides the detection.
#
# The runtime pack has Linux (x64, arm64) and macOS builds of rg, fd and jq;
# ffmpeg comes from the package manager there. llama.cpp's pinned builds
# cover Linux and macOS too (CUDA on Linux). Termux uses pkg for both.

set -euo pipefail

OWNER="tattooinmtl"
REPO="omni"
BRANCH="${OMNI_BRANCH:-main}"
DIR="${OMNI_INSTALL_DIR:-$HOME/.omni}"

# Termux: Android's terminal. Its root is $PREFIX, it has no /tmp, no sudo
# and no glibc.
is_termux() {
  case "${OMNI_TERMUX:-}" in 1) return 0 ;; 0) return 1 ;; esac
  [ -n "${TERMUX_VERSION:-}" ] && return 0
  case "${PREFIX:-}" in */com.termux/*) return 0 ;; esac
  return 1
}
TERMUX=0
if is_termux; then TERMUX=1; fi
TERMUX_PREFIX="${PREFIX:-/data/data/com.termux/files/usr}"
if [ "$TERMUX" = 1 ]; then BIN_DIR="${OMNI_BIN_DIR:-$TERMUX_PREFIX/bin}"
else BIN_DIR="${OMNI_BIN_DIR:-$HOME/.local/bin}"
fi
REPO_URL="${OMNI_REPO_URL:-https://github.com/$OWNER/$REPO.git}"
NO_UPDATE=0
FORCE=0
WITH_ROUTER=0
NO_DEPS="${OMNI_NO_DEPS:-0}"
NO_TOOLS="${OMNI_NO_TOOLS:-0}"
DEPS_ONLY=0
NODE_HOME="${OMNI_NODE_DIR:-$HOME/.local/share/omni/node}"
NODE_LINE="${OMNI_NODE_MAJOR:-24}"
NODE_DIST="${OMNI_NODE_DIST_URL:-https://nodejs.org/dist}"
WITH_RUNTIME="${OMNI_RUNTIME:-0}"
LLAMA="${OMNI_LLAMA:-none}"
MODELS_DIR="${OMNI_MODELS_DIR-$HOME/models}"

# Downloads' temp folders, removed however the run ends.
OMNI_TMPS=""
trap 'for t in $OMNI_TMPS; do rm -rf "$t"; done' EXIT

info() { printf '[Omni Installer] %s\n' "$*"; }
warn() { printf '[Omni Installer] WARNING: %s\n' "$*" >&2; }
die()  { printf '[Omni Installer] ERROR: %s\n' "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

# A writable temp folder for downloads (and for setup's Node, via TMPDIR).
# Termux has no writable /tmp and may run with TMPDIR unset, so mktemp's
# default fails there: use $PREFIX/tmp, else /tmp, else one under $HOME.
tmp_ok() { [ -n "$1" ] && mkdir -p "$1" 2>/dev/null && [ -d "$1" ] && [ -w "$1" ]; }
if ! tmp_ok "${TMPDIR:-}"; then
  if [ "$TERMUX" = 1 ] && tmp_ok "$TERMUX_PREFIX/tmp"; then TMPDIR="$TERMUX_PREFIX/tmp"
  elif [ "$TERMUX" != 1 ] && tmp_ok /tmp; then TMPDIR=/tmp
  elif tmp_ok "$HOME/.cache/omni/tmp"; then TMPDIR="$HOME/.cache/omni/tmp"
  else die "no writable temp folder: set TMPDIR to one and run this again"
  fi
  export TMPDIR
  info "Temp folder: $TMPDIR"
fi
new_tmp() { # a fresh temp folder, removed when the script exits
  local t
  t="$(mktemp -d "$TMPDIR/omni.XXXXXX")" || die "could not make a temp folder in $TMPDIR"
  OMNI_TMPS="$OMNI_TMPS $t"
  printf '%s' "$t"
}

while [ $# -gt 0 ]; do
  case "$1" in
    --dir) DIR="${2:?--dir needs a folder}"; shift 2 ;;
    --branch) BRANCH="${2:?--branch needs a name}"; shift 2 ;;
    --bin-dir) BIN_DIR="${2:?--bin-dir needs a folder}"; shift 2 ;;
    --no-update) NO_UPDATE=1; shift ;;
    --force) FORCE=1; shift ;;
    --with-router) WITH_ROUTER=1; shift ;;
    --no-deps) NO_DEPS=1; shift ;;
    --no-tools) NO_TOOLS=1; shift ;;
    --deps-only) DEPS_ONLY=1; shift ;;
    --with-runtime) WITH_RUNTIME=1; shift ;;
    --llama) LLAMA="${2:?--llama needs none, cpu, cuda or auto}"; shift 2 ;;
    --models-dir) [ $# -ge 2 ] || die "--models-dir needs a folder (or '' to skip)"; MODELS_DIR="$2"; shift 2 ;;
    -h|--help) awk 'NR == 1 { next } /^#/ { sub(/^# ?/, ""); print; next } { exit }' "$0" 2>/dev/null; exit 0 ;;
    *) die "unknown option $1 (see --help)" ;;
  esac
done

# ── dependencies ──────────────────────────────────────────────────────────────
#
# Every package-manager command reads from /dev/null: under `curl ... | bash`
# the script itself is stdin, and a command that read it would eat the rest
# of the script. sudo asks for its password on the terminal, not stdin.

# A Node this installer put in place earlier comes first, as in the launcher -
# but only one that runs here. A glibc build left in $NODE_HOME can't run on
# Termux (or after a move to a musl system), and in front of PATH it would
# hide the working Node behind it.
if [ -x "$NODE_HOME/bin/node" ]; then
  if "$NODE_HOME/bin/node" -e 0 >/dev/null 2>&1; then PATH="$NODE_HOME/bin:$PATH"; export PATH
  else warn "$NODE_HOME/bin/node can't run on this system - ignoring it (remove that folder to tidy up)"
  fi
fi

node_major() { node -e 'console.log(process.versions.node.split(".")[0])' 2>/dev/null || echo 0; }
node_ok() { have node && [ "$(node_major)" -ge 20 ] 2>/dev/null; }

detect_pm() {
  if [ -n "${OMNI_PKG_MANAGER:-}" ]; then printf '%s' "$OMNI_PKG_MANAGER"; return 0; fi
  if [ "$TERMUX" = 1 ]; then printf pkg; return 0; fi
  if [ "$(uname -s)" = Darwin ]; then have brew && printf brew; return 0; fi
  local pm
  for pm in apt-get dnf yum pacman zypper apk brew; do
    if have "$pm"; then [ "$pm" = apt-get ] && pm=apt; printf '%s' "$pm"; return 0; fi
  done
}

# Run a command as root: directly when we are root, else with sudo or doas.
as_root() {
  if [ "$(id -u)" = 0 ]; then "$@"
  elif have sudo; then sudo "$@"
  elif have doas; then doas "$@"
  else warn "need root to run: $* - and neither sudo nor doas is installed"; return 1
  fi
}

APT_UPDATED=0
pm_install() { # pm_install PM PACKAGE... - true when it installed them all
  local pm="$1"; shift
  case "$pm" in
    apt)
      if [ "$APT_UPDATED" = 0 ]; then as_root apt-get update -qq </dev/null || true; APT_UPDATED=1; fi
      as_root env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "$@" </dev/null ;;
    dnf|yum) as_root "$pm" install -y -q "$@" </dev/null ;;
    pacman) as_root pacman -S --needed --noconfirm "$@" </dev/null ;;
    zypper) as_root zypper --non-interactive --quiet install "$@" </dev/null ;;
    apk) as_root apk add --quiet --no-cache "$@" </dev/null ;;
    brew) brew install --quiet "$@" </dev/null ;; # never as root
    pkg) pkg install -y "$@" </dev/null ;; # Termux: the app's own user, never root
    *) return 1 ;;
  esac
}

# The package(s) to try, in order, for a command, on a package manager.
pkg_for() {
  case "$2:$1" in
    *:rg) echo ripgrep ;;
    apt:fd|dnf:fd|yum:fd) echo fd-find ;;
    dnf:ffmpeg) echo "ffmpeg-free ffmpeg" ;; # Fedora ships ffmpeg-free; RPM Fusion has ffmpeg
    apk:node) echo "nodejs npm" ;;
    pkg:node) echo "nodejs-lts nodejs" ;; # Termux: the LTS line first
    *) echo "$1" ;;
  esac
}

# Install one command's package, trying each candidate name. Quiet on success.
install_cmd() { # install_cmd PM COMMAND
  local pm="$1" cmd="$2" pkg
  if [ "$pm:$cmd" = apk:node ]; then pm_install apk nodejs npm >/dev/null; return; fi
  for pkg in $(pkg_for "$cmd" "$pm"); do
    if pm_install "$pm" "$pkg" >/dev/null; then return 0; fi
  done
  return 1
}

sha256_of() {
  if have sha256sum; then sha256sum "$1" | cut -d' ' -f1
  elif have shasum; then shasum -a 256 "$1" | cut -d' ' -f1
  else return 1
  fi
}

# Node from nodejs.org into $NODE_HOME: the newest release of line $NODE_LINE
# for this OS and CPU, checked against the release's SHASUMS256.txt.
install_node_tarball() {
  if [ "$TERMUX" = 1 ]; then
    warn "nodejs.org's Linux builds don't run on Android - install Node with: pkg install nodejs-lts"; return 1
  fi
  have curl || { warn "curl is needed to download Node"; return 1; }
  have tar || { warn "tar is needed to unpack Node"; return 1; }
  local os arch
  case "$(uname -s)" in Linux) os=linux ;; Darwin) os=darwin ;; *) return 1 ;; esac
  case "$(uname -m)" in
    x86_64|amd64) arch=x64 ;;
    aarch64|arm64) arch=arm64 ;;
    armv7l) arch=armv7l ;;
    ppc64le) arch=ppc64le ;;
    s390x) arch=s390x ;;
    *) warn "nodejs.org has no Node build for this CPU ($(uname -m))"; return 1 ;;
  esac
  if [ "$os" = linux ] && ldd --version 2>&1 | grep -qi musl; then
    warn "nodejs.org's Linux builds need glibc; this system uses musl"; return 1
  fi
  local base="$NODE_DIST/latest-v$NODE_LINE.x" tmp line want file got
  tmp="$(new_tmp)"
  curl -fsSL "$base/SHASUMS256.txt" -o "$tmp/SHASUMS256.txt" || { warn "could not reach $base"; return 1; }
  line="$(grep -E "[[:space:]]node-v[0-9.]+-$os-$arch\.tar\.gz$" "$tmp/SHASUMS256.txt" | head -n 1 || true)"
  [ -n "$line" ] || { warn "no Node $NODE_LINE build for $os-$arch at $base"; return 1; }
  want="${line%% *}"; file="${line##* }"
  info "Downloading ${file%.tar.gz} from $base"
  curl -fsSL "$base/$file" -o "$tmp/$file" || { warn "Node download failed"; return 1; }
  got="$(sha256_of "$tmp/$file" || true)"
  if [ -z "$got" ] || [ "$got" != "$want" ]; then
    warn "Node download does not match its published checksum - not installing it"; return 1
  fi
  mkdir -p "$tmp/x"
  tar -xzf "$tmp/$file" -C "$tmp/x" || { warn "could not unpack $file"; return 1; }
  local src="$tmp/x/${file%.tar.gz}"
  [ -x "$src/bin/node" ] || { warn "$file has no bin/node"; return 1; }
  mkdir -p "$(dirname "$NODE_HOME")"
  rm -rf "$NODE_HOME.new"
  mv "$src" "$NODE_HOME.new"
  rm -rf "$NODE_HOME"
  mv "$NODE_HOME.new" "$NODE_HOME"
  PATH="$NODE_HOME/bin:$PATH"; export PATH; hash -r
  info "Node $(node -v) installed in $NODE_HOME (just for Omni; the system is unchanged)"
}

install_deps() {
  case "$(uname -s)" in
    Linux|Darwin) ;;
    *) info "Dependency auto-install is for Linux and macOS - skipping it here"; return 0 ;;
  esac
  # Plain strings, not arrays: macOS's bash 3.2 calls an empty array unbound under set -u.
  local pm want="" cmd node_by_pm=0
  pm="$(detect_pm)"
  for cmd in git curl tar; do have "$cmd" || want="$want $cmd"; done
  if [ "$NO_TOOLS" != 1 ]; then
    for cmd in rg fd jq ffmpeg; do
      if [ "$cmd" = fd ] && have fdfind; then continue; fi # linked below
      have "$cmd" || want="$want $cmd"
    done
  fi
  # Node: a package only where it is current (Homebrew, Alpine); else nodejs.org.
  if ! node_ok; then case "$pm" in brew|apk|pkg) node_by_pm=1; want="$want node" ;; esac; fi
  want="${want# }"

  if [ -n "$want" ]; then
    if [ -z "$pm" ]; then
      warn "no supported package manager found - install these yourself: $want"
    else
      local hint=""
      if [ "$pm" != brew ] && [ "$pm" != pkg ] && [ "$(id -u)" != 0 ]; then hint=" (sudo may ask for your password)"; fi
      info "Installing with $pm: $want$hint"
      for cmd in $want; do
        install_cmd "$pm" "$cmd" || warn "$pm could not install $cmd"
      done
      hash -r
    fi
  fi

  # Debian and Ubuntu name fd's binary fdfind; Omni looks for fd.
  if [ "$NO_TOOLS" != 1 ] && ! have fd && have fdfind; then
    mkdir -p "$BIN_DIR"
    if ln -sf "$(command -v fdfind)" "$BIN_DIR/fd"; then info "Linked $BIN_DIR/fd -> fdfind"; fi
  fi

  if ! node_ok; then
    if have node; then info "Node $(node -v) is too old for Omni (needs 20+) - fetching Node $NODE_LINE LTS"
    else info "Node.js is not installed - fetching Node $NODE_LINE LTS"
    fi
    install_node_tarball || true
  elif [ "$node_by_pm" = 1 ]; then
    info "Node $(node -v) installed with $pm"
  fi
  return 0
}

# Which of the optional tools are still missing, for the closing note.
missing_tools() {
  local cmd out=""
  for cmd in rg fd jq ffmpeg; do have "$cmd" || out="$out $cmd"; done
  printf '%s' "${out# }"
}

# ── what this machine has ─────────────────────────────────────────────────────

if [ "$NO_DEPS" != 1 ]; then install_deps; fi

if [ "$TERMUX" = 1 ]; then
  have node || die "Node.js 20+ is needed: pkg install nodejs-lts, then run this again."
fi
have node || die "Node.js 20+ is needed: https://nodejs.org (or your package manager), then run this again."
NODE_MAJOR="$(node_major)"
[ "$NODE_MAJOR" -ge 20 ] || die "found Node $(node -v), need 20+: https://nodejs.org"
if [ "$DEPS_ONLY" = 1 ]; then
  info "Dependencies ready: Node $(node -v)$(have git && printf ', git')$(have curl && printf ', curl')"
  left="$(missing_tools)"
  [ -n "$left" ] && warn "still missing (optional): $left"
  exit 0
fi

pkg_version() { # the version in a package.json file, or nothing
  [ -f "$1" ] && node -e 'try { console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).version || "") } catch { }' "$1" || true
}

latest_version() { # the version on the branch, or nothing when it can't be read
  case "$REPO_URL" in
    https://github.com/*) ;;
    *) git -C "$DIR" show "origin/$BRANCH:package.json" 2>/dev/null | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(JSON.parse(s).version||"")}catch{}})' || true; return ;;
  esac
  have curl || return 0
  curl -fsSL "https://raw.githubusercontent.com/$OWNER/$REPO/$BRANCH/package.json" 2>/dev/null \
    | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(JSON.parse(s).version||"")}catch{}})' || true
}

# ── git: clone, or fast-forward ───────────────────────────────────────────────

update_git() {
  cd "$DIR"
  info "Fetching latest remote refs"
  git fetch --all --prune --quiet || die "git fetch failed"
  local remote="origin/$BRANCH"
  git rev-parse --verify --quiet "$remote" >/dev/null || die "$remote does not exist on the remote - check --branch."
  local head remote_head current
  head="$(git rev-parse HEAD)"
  remote_head="$(git rev-parse "$remote")"
  current="$(git rev-parse --abbrev-ref HEAD)"
  if [ "$head" = "$remote_head" ]; then info "Already up to date with $remote"; return 0; fi
  if [ "$NO_UPDATE" = 1 ]; then warn "Update available: local $head vs $remote $remote_head (--no-update, not applying)"; return 0; fi

  # Uncommitted edits block the update only where the update changes the same file.
  if [ -n "$(git status --porcelain --untracked-files=no)" ] && [ "$FORCE" = 0 ]; then
    local clash
    clash="$(comm -12 <(git diff --name-only HEAD | sort) <(git diff --name-only HEAD "$remote" | sort) || true)"
    if [ -n "$clash" ]; then
      warn "$DIR has uncommitted change(s) to file(s) this update also changes - NOT updating:"
      printf '  %s\n' $clash >&2
      warn "Commit or stash them, then run this again. (--force updates anyway.)"
      return 0
    fi
    info "Keeping your uncommitted change(s) - the update doesn't touch them"
  fi

  # Commits here and nowhere on the remote branch: say so rather than strand them.
  local ahead
  ahead="$(git log --oneline "$remote..HEAD")"
  if [ -n "$ahead" ] && [ "$FORCE" = 0 ]; then
    warn "$DIR is on '$current' with commit(s) not on $remote:"
    printf '%s\n' "$ahead" | sed 's/^/  /' >&2
    warn "NOT updating - those commits would be left behind. Merge or push them first. (--force switches to $BRANCH anyway; the commits stay on '$current'.)"
    return 0
  fi

  if [ "$current" != "$BRANCH" ]; then
    info "Switching install from '$current' to '$BRANCH'"
    git checkout --quiet "$BRANCH" 2>/dev/null || git checkout --quiet -B "$BRANCH" --track "$remote" || die "could not switch $DIR to $BRANCH"
  fi
  info "Updating working tree to latest $remote"
  if ! git merge --ff-only --quiet "$remote"; then
    if [ "$FORCE" = 1 ]; then
      warn "Fast-forward failed - resetting '$BRANCH' to $remote (--force)"
      git reset --hard --quiet "$remote" || die "git reset --hard $remote failed"
    else
      die "could not fast-forward $DIR to $remote - resolve it there, or run again with --force."
    fi
  fi
}

# ── no git: the branch archive ────────────────────────────────────────────────

update_archive() {
  have curl || die "neither git nor curl is installed: install git (recommended) and run this again."
  have tar || die "tar is needed to unpack the download."
  local current latest
  current="$(pkg_version "$DIR/package.json")"
  latest="$(latest_version)"
  if [ -n "$current" ] && [ "$current" = "$latest" ] && [ "$FORCE" = 0 ]; then
    info "Already on v$latest - nothing to download. (--force resyncs anyway.)"
    return 0
  fi
  if [ "$NO_UPDATE" = 1 ] && [ -n "$current" ]; then warn "v$latest is available (installed: v$current; --no-update, not applying)"; return 0; fi
  local tmp
  tmp="$(new_tmp)"
  info "Downloading $OWNER/$REPO@$BRANCH"
  curl -fsSL "${OMNI_ARCHIVE_URL:-https://codeload.github.com/$OWNER/$REPO/tar.gz/refs/heads/$BRANCH}" -o "$tmp/omni.tgz" || die "download failed"
  mkdir -p "$tmp/x" "$DIR"
  tar -xzf "$tmp/omni.tgz" -C "$tmp/x"
  local src
  src="$(find "$tmp/x" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
  [ -f "$src/package.json" ] || die "the download does not look like Omni"
  # Your settings, keys and downloaded tools stay where they are.
  (cd "$src" && tar -cf - --exclude=./agent --exclude=./.env --exclude=./vendor .) | (cd "$DIR" && tar -xf -)
  info "Synced v$(pkg_version "$src/package.json") into $DIR"
}

# ── after the files are in place ──────────────────────────────────────────────

check_required_files() {
  local list="$DIR/install/required-files.json"
  [ -f "$list" ] || return 0
  local missing
  missing="$(node -e '
    const fs = require("fs"), path = require("path");
    const [root, list] = process.argv.slice(1);
    const miss = JSON.parse(fs.readFileSync(list, "utf8")).filter((f) => !fs.existsSync(path.join(root, f)));
    console.log(miss.join("\n"));' "$DIR" "$list")"
  if [ -n "$missing" ]; then
    printf '  - %s\n' $missing >&2
    die "the install is missing required files (listed above). Run again with --force to resync."
  fi
}

install_launcher() {
  mkdir -p "$BIN_DIR"
  local launcher="$BIN_DIR/omni"
  if [ -e "$launcher" ] && ! grep -q "Omni launcher" "$launcher" 2>/dev/null; then
    warn "$launcher exists and isn't Omni's launcher - leaving it. Run Omni with: node \"$DIR/bin/omni.mjs\""
    return 0
  fi
  # Termux has no /bin/sh: its shell lives under $PREFIX.
  local shebang="#!/bin/sh"
  if [ "$TERMUX" = 1 ]; then shebang="#!$TERMUX_PREFIX/bin/sh"; fi
  if [ "$(command -v node)" = "$NODE_HOME/bin/node" ]; then
    # The Node this installer fetched, first on PATH for Omni and what it runs.
    cat > "$launcher" <<EOF
$shebang
# Omni launcher (written by install/install.sh)
PATH="$NODE_HOME/bin:\$PATH"; export PATH
exec "$NODE_HOME/bin/node" "$DIR/bin/omni.mjs" "\$@"
EOF
  else
    cat > "$launcher" <<EOF
$shebang
# Omni launcher (written by install/install.sh)
exec node "$DIR/bin/omni.mjs" "\$@"
EOF
  fi
  chmod +x "$launcher"
  info "Launcher: $launcher"
  case ":$PATH:" in
    *":$BIN_DIR:"*) ;;
    *)
      local rc="~/.profile"
      case "${SHELL:-}" in */zsh) rc="~/.zshrc" ;; */bash) rc="~/.bashrc" ;; esac
      warn "$BIN_DIR is not on your PATH. Add it, then open a new terminal:"
      printf "  echo 'export PATH=\"%s:\$PATH\"' >> %s\n" "$BIN_DIR" "$rc" >&2
      ;;
  esac
}

# ── optional extras: models folder, runtime pack, local AI ────────────────────

# Where /llama list looks for .gguf files. Only ever an empty folder.
ensure_models_dir() {
  [ -n "$MODELS_DIR" ] || { info "Skipping the local models folder (--models-dir '')"; return 0; }
  if [ -d "$MODELS_DIR" ]; then info "Found $MODELS_DIR - using it for local GGUF models."; return 0; fi
  if mkdir -p "$MODELS_DIR" 2>/dev/null; then
    info "Created $MODELS_DIR. Drop .gguf files here to see them in /llama list."
  else
    warn "could not create $MODELS_DIR - local models can go anywhere; set OMNI_MODELS_DIR to the folder"
  fi
  if [ "$MODELS_DIR" != "$HOME/models" ]; then
    info "Omni looks in ~/models by default: set OMNI_MODELS_DIR=\"$MODELS_DIR\" (or llama.modelsDir in agent/settings.json)"
  fi
}

# The runtime pack is optional: a failed download must not fail the install.
install_runtime_pack() {
  if [ "$TERMUX" = 1 ]; then
    info "Runtime pack: on Termux rg, fd, jq and ffmpeg come from pkg (done above unless --no-tools)"; return 0
  fi
  if [ ! -f "$DIR/src/cli/runtime-cmd.mjs" ]; then
    warn "Skipping the runtime pack: this Omni predates it. Update Omni, then run: omni runtime install"; return 0
  fi
  info "Installing the runtime pack into $DIR/vendor"
  node ./bin/omni.mjs runtime install </dev/null || warn "the runtime pack did not fully install - run: omni runtime install"
}

# True when nvidia-smi names a GPU within 15 s (a hung driver must not stall
# the install: no answer means CPU only).
has_nvidia_gpu() {
  have nvidia-smi || return 1
  local out
  if have timeout; then out="$(timeout 15 nvidia-smi --query-gpu=name --format=csv,noheader 2>/dev/null)" || return 1
  else out="$(nvidia-smi --query-gpu=name --format=csv,noheader 2>/dev/null)" || return 1
  fi
  [ -n "$out" ]
}

# Which builds a --llama choice means here: "cpu", "cpu cuda", or nothing.
llama_builds() {
  case "$1" in
    cpu) echo cpu ;;
    cuda) echo "cpu cuda" ;;
    auto) if has_nvidia_gpu; then echo "cpu cuda"; else echo cpu; fi ;;
    *) echo "" ;;
  esac
}

# Local AI is optional too: a failed download must not fail the install.
install_llama() {
  local choice builds b
  choice="$(printf '%s' "$LLAMA" | tr '[:upper:]' '[:lower:]')"
  case "$choice" in none|cpu|cuda|auto) ;; *) warn "--llama $LLAMA is not one of none, cpu, cuda, auto - skipping local AI"; return 0 ;; esac
  [ "$choice" = none ] && return 0
  if [ "$TERMUX" = 1 ]; then
    [ "$choice" = cuda ] && info "Local AI: no CUDA on Android - installing the CPU build"
    info "Installing llama.cpp with pkg"
    pm_install pkg llama-cpp >/dev/null || warn "pkg could not install llama-cpp - run: pkg install llama-cpp"
    return 0
  fi
  if ! grep -q 'args\[0\] === "llama"' "$DIR/src/cli/main.mjs" 2>/dev/null; then
    warn "Skipping local AI: this Omni predates it. Update Omni, then run: omni llama update"; return 0
  fi
  builds="$(llama_builds "$choice")"
  if [ "$choice" = auto ] && [ "$builds" = cpu ]; then info "Local AI: no NVIDIA GPU found - installing the CPU build only"; fi
  if [ "$(uname -s)" = Darwin ] && [ "$builds" != cpu ]; then
    info "Local AI: no CUDA build for macOS - installing the CPU build (it uses Metal on Apple Silicon)"; builds=cpu
  fi
  for b in $builds; do
    if [ "$b" = cuda ]; then
      info "Installing llama.cpp for NVIDIA GPUs (CUDA 13.4)"
      node ./bin/omni.mjs llama update cuda </dev/null || warn "the CUDA build did not install - run: omni llama update cuda"
    else
      info "Installing llama.cpp (CPU build)"
      node ./bin/omni.mjs llama update </dev/null || warn "the CPU build did not install - run: omni llama update"
    fi
  done
}

# ── the run ───────────────────────────────────────────────────────────────────

if [ -d "$DIR/.git" ]; then MODE=git
elif [ -f "$DIR/package.json" ]; then MODE=archive
elif have git; then MODE=clone
else MODE=archive
fi
info "Target: $DIR (mode: $MODE)"

case "$MODE" in
  git) have git || die "this install is a git checkout, but git is not installed"; update_git ;;
  clone)
    if [ -d "$DIR" ] && [ -n "$(ls -A "$DIR" 2>/dev/null)" ]; then
      die "$DIR already exists and isn't an Omni install - move it, or pick another folder with --dir"
    fi
    info "Cloning $REPO_URL ($BRANCH)"
    git clone --quiet --branch "$BRANCH" "$REPO_URL" "$DIR" || die "git clone failed"
    ;;
  archive) update_archive ;;
esac

check_required_files
cd "$DIR"
info "Running setup"
if [ "$WITH_ROUTER" = 1 ]; then node ./scripts/setup.mjs --with-router; else node ./scripts/setup.mjs; fi
install_launcher
ensure_models_dir
if [ "$WITH_RUNTIME" = 1 ]; then install_runtime_pack; fi
install_llama

INSTALLED="$(pkg_version "$DIR/package.json")"
LATEST="$(latest_version)"
if [ -n "$LATEST" ] && [ -n "$INSTALLED" ] && [ "$INSTALLED" != "$LATEST" ]; then
  warn "Omni v$INSTALLED is installed, but v$LATEST is what $BRANCH has."
  warn "The update did not apply - see the messages above for why. Install dir: $DIR"
else
  info "Install complete - Omni v$INSTALLED is ready."
  printf '%s' "$INSTALLED" > "$DIR/.setup-version" 2>/dev/null || warn "could not record the finished setup"
fi

cat <<EOF

Next steps:
  1. cd into any project folder
  2. Set a provider key: omni --set-key nvidia nvapi-xxxx
     (free key: https://build.nvidia.com - or edit $DIR/.env)
  3. Run: omni

EOF
LEFT="$(missing_tools)"
if [ -n "$LEFT" ]; then
  printf '  Optional, still missing: %s - install with your package manager (faster search, video tools)\n\n' "$LEFT"
fi
