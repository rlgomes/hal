#!/usr/bin/env sh
set -eu

REPO="${HAL_REPO:-rlgomes/hal}"
REQUESTED_VERSION="${HAL_VERSION:-}"
GLOBAL_INSTALL="${HAL_GLOBAL:-0}"

for arg in "$@"; do
  case "$arg" in
    --global)
      GLOBAL_INSTALL=1
      ;;
  esac
done

default_install_dir() {
  if [ "$GLOBAL_INSTALL" = "1" ]; then
    echo "/usr/local/lib/hal"
    return
  fi
  case "$(uname -s)" in
    Darwin)
      echo "$HOME/Library/Application Support/hal"
      ;;
    *)
      echo "${XDG_DATA_HOME:-$HOME/.local/share}/hal"
      ;;
  esac
}

default_bin_dir() {
  if [ "$GLOBAL_INSTALL" = "1" ]; then
    echo "/usr/local/bin"
    return
  fi
  echo "$HOME/.local/bin"
}

INSTALL_DIR="${HAL_INSTALL_DIR:-$(default_install_dir)}"
BIN_DIR="${HAL_BIN_DIR:-$(default_bin_dir)}"

need_cmd() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "Error: required command '$1' not found." >&2
    exit 1
  fi
}

need_cmd curl
need_cmd tar
need_cmd node
need_cmd npm

NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
if [ "$NODE_MAJOR" -lt 22 ]; then
  echo "Error: Node.js 22+ is required (found $(node -v))." >&2
  exit 1
fi

if [ -n "$REQUESTED_VERSION" ]; then
  case "$REQUESTED_VERSION" in
    v*) TAG="$REQUESTED_VERSION" ;;
    *) TAG="v$REQUESTED_VERSION" ;;
  esac
else
  TAG="$(curl -fsSL "https://api.github.com/repos/$REPO/releases/latest" \
    | node -e "const d = JSON.parse(require('fs').readFileSync(0, 'utf8')); if (!d.tag_name) process.exit(1); console.log(d.tag_name)")"
fi

if [ -z "$TAG" ]; then
  echo "Error: could not determine release version for $REPO." >&2
  exit 1
fi

TARBALL_URL="https://github.com/$REPO/releases/download/$TAG/hal-$TAG.tar.gz"
TMP_DIR="$(mktemp -d)"
cleanup() {
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT INT TERM

echo "Installing Hal $TAG from $REPO..."
curl -fsSL "$TARBALL_URL" -o "$TMP_DIR/hal.tar.gz"

STAGE_DIR="$TMP_DIR/stage"
mkdir -p "$STAGE_DIR"
tar -xzf "$TMP_DIR/hal.tar.gz" -C "$STAGE_DIR"

echo "Installing runtime dependencies..."
(cd "$STAGE_DIR" && npm install --omit=dev --no-audit --no-fund >/dev/null)

chmod +x "$STAGE_DIR/dist/index.js"
chmod +x "$STAGE_DIR"/node_modules/node-pty/prebuilds/darwin-*/spawn-helper 2>/dev/null || true

mkdir -p "$(dirname "$INSTALL_DIR")" "$BIN_DIR"
BACKUP_DIR="${INSTALL_DIR}.bak.$$"
if [ -d "$INSTALL_DIR" ]; then
  mv "$INSTALL_DIR" "$BACKUP_DIR"
fi

if mv "$STAGE_DIR" "$INSTALL_DIR"; then
  rm -rf "$BACKUP_DIR"
else
  if [ -d "$BACKUP_DIR" ]; then
    mv "$BACKUP_DIR" "$INSTALL_DIR"
  fi
  echo "Error: failed to swap installation directory." >&2
  exit 1
fi

ln -sf "$INSTALL_DIR/dist/index.js" "$BIN_DIR/hal"

LEGACY_INSTALL_DIR="$HOME/.hal/install"
if [ -z "${HAL_INSTALL_DIR:-}" ] && [ "$INSTALL_DIR" != "$LEGACY_INSTALL_DIR" ] && [ -d "$LEGACY_INSTALL_DIR" ]; then
  if [ -f "$LEGACY_INSTALL_DIR/dist/index.js" ] || [ -f "$LEGACY_INSTALL_DIR/package.json" ]; then
    rm -rf "$LEGACY_INSTALL_DIR"
    echo "Removed legacy installation at $LEGACY_INSTALL_DIR"
  fi
fi

echo "Hal $TAG installed to $INSTALL_DIR"
echo "Binary linked at $BIN_DIR/hal"

case ":$PATH:" in
  *":$BIN_DIR:"*) ;;
  *)
    echo ""
    echo "Add $BIN_DIR to your PATH to run 'hal' from anywhere:"
    echo "  export PATH=\"$BIN_DIR:\$PATH\""
    ;;
esac
