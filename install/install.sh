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
#   --with-router    also set up the Python intent router
#   --no-update, --force
#   OMNI_REPO_URL    a git URL to install from instead of GitHub (a mirror, a test)
#   OMNI_ARCHIVE_URL a .tar.gz to sync from when there is no git (default: GitHub's branch archive)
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
# The runtime pack and llama.cpp builds Omni can download are Windows x64
# only: on Linux and macOS install ripgrep, fd, jq and ffmpeg (and llama.cpp)
# with your package manager instead.

set -euo pipefail

OWNER="tattooinmtl"
REPO="omni"
BRANCH="${OMNI_BRANCH:-main}"
DIR="${OMNI_INSTALL_DIR:-$HOME/.omni}"
BIN_DIR="${OMNI_BIN_DIR:-$HOME/.local/bin}"
REPO_URL="${OMNI_REPO_URL:-https://github.com/$OWNER/$REPO.git}"
NO_UPDATE=0
FORCE=0
WITH_ROUTER=0

# A download's temp folder, removed however the run ends.
OMNI_TMP=""
trap 'if [ -n "$OMNI_TMP" ]; then rm -rf "$OMNI_TMP"; fi' EXIT

info() { printf '[Omni Installer] %s\n' "$*"; }
warn() { printf '[Omni Installer] WARNING: %s\n' "$*" >&2; }
die()  { printf '[Omni Installer] ERROR: %s\n' "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

while [ $# -gt 0 ]; do
  case "$1" in
    --dir) DIR="${2:?--dir needs a folder}"; shift 2 ;;
    --branch) BRANCH="${2:?--branch needs a name}"; shift 2 ;;
    --bin-dir) BIN_DIR="${2:?--bin-dir needs a folder}"; shift 2 ;;
    --no-update) NO_UPDATE=1; shift ;;
    --force) FORCE=1; shift ;;
    --with-router) WITH_ROUTER=1; shift ;;
    -h|--help) sed -n '2,36p' "$0" 2>/dev/null | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "unknown option $1 (see --help)" ;;
  esac
done

# ── what this machine has ─────────────────────────────────────────────────────

have node || die "Node.js 20+ is needed: https://nodejs.org (or your package manager), then run this again."
NODE_MAJOR="$(node -e 'console.log(process.versions.node.split(".")[0])')"
[ "$NODE_MAJOR" -ge 20 ] || die "found Node $(node -v), need 20+: https://nodejs.org"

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
  tmp="$(mktemp -d)"
  OMNI_TMP="$tmp"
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
  cat > "$launcher" <<EOF
#!/bin/sh
# Omni launcher (written by install/install.sh)
exec node "$DIR/bin/omni.mjs" "\$@"
EOF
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
  Optional: install ripgrep, fd, jq and ffmpeg with your package manager (faster search, video tools)

EOF
