#!/usr/bin/env bash
set -euo pipefail

PKG_PATH=""
DMG_PATH=""
EXPECTED_VERSION=""
EXPECT_SIGNED="false"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --pkg)
      PKG_PATH="$2"
      shift 2
      ;;
    --dmg)
      DMG_PATH="$2"
      shift 2
      ;;
    --expected-version)
      EXPECTED_VERSION="$2"
      shift 2
      ;;
    --expect-signed)
      EXPECT_SIGNED="$2"
      shift 2
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

if [[ -z "${PKG_PATH}" || -z "${DMG_PATH}" ]]; then
  echo "Usage: $0 --pkg <file.pkg> --dmg <file.dmg> [--expected-version <ver>] [--expect-signed true|false]" >&2
  exit 1
fi

if [[ "${EXPECT_SIGNED}" == "true" ]]; then
  pkgutil --check-signature "${PKG_PATH}"
  codesign --verify --verbose=2 "${DMG_PATH}"
  xcrun stapler validate "${PKG_PATH}"
  xcrun stapler validate "${DMG_PATH}"
fi

MOUNT_POINT="$(mktemp -d /tmp/m31a-dmg-mount.XXXXXX)"
SENTINEL="${HOME}/.m31a/settings.json"
mkdir -p "${HOME}/.m31a"
echo '{"sentinel":true}' > "${SENTINEL}"

cleanup() {
  local current_mounts
  current_mounts="$(mount)"
  if grep -qF "${MOUNT_POINT}" <<< "${current_mounts}"; then
    hdiutil detach "${MOUNT_POINT}" -force >/dev/null 2>&1 || true
  fi
  rmdir "${MOUNT_POINT}" 2>/dev/null || true
}
trap cleanup EXIT

echo "=== Mounting DMG container and verifying contents ==="
hdiutil attach "${DMG_PATH}" -mountpoint "${MOUNT_POINT}" -nobrowse -readonly
DMG_PKG="$(find "${MOUNT_POINT}" -maxdepth 1 -name '*.pkg' | head -n 1)"
if [[ -z "${DMG_PKG}" || ! -f "${DMG_PKG}" ]]; then
  echo "Expected .pkg inside mounted DMG ${MOUNT_POINT}" >&2
  exit 1
fi

echo "=== Installing PKG from mounted DMG ==="
sudo installer -pkg "${DMG_PKG}" -target / -verboseR
hdiutil detach "${MOUNT_POINT}"

pkgutil --pkg-info org.tonmoyinfrastructure.m31a.cli
test -x /usr/local/lib/m31a/m31a
test -L /usr/local/bin/m31a
test -f /usr/local/lib/m31a/docs/sidebar.json
test -d /usr/local/lib/m31a/builtin
test -d /usr/local/lib/m31a/bundled
test -d /usr/local/lib/m31a/examples
test -f /usr/local/lib/m31a/worker/worker-entry.js

# Verify SEA binary works from an unrelated directory without Node on PATH
VER_OUT="$(cd /tmp && PATH="/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin" /usr/local/bin/m31a --version)"
echo "m31a --version => ${VER_OUT}"
if [[ -n "${EXPECTED_VERSION}" && "${VER_OUT}" != *"${EXPECTED_VERSION}"* ]]; then
  echo "Expected version containing '${EXPECTED_VERSION}', got '${VER_OUT}'" >&2
  exit 1
fi

HELP_OUT="$(cd /tmp && PATH="/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin" /usr/local/bin/m31a --help)"
if [[ "${HELP_OUT}" != *"Usage: m31a"* ]]; then
  echo "Unexpected m31a --help output" >&2
  exit 1
fi

RG_BIN="$(find /tmp/m31a-runtime-* -type f -name 'rg-darwin-*' 2>/dev/null | head -n 1 || true)"
if [[ -n "${RG_BIN}" ]]; then
  RG_VER="$("${RG_BIN}" --version)"
  echo "Verified bundled ripgrep: ${RG_VER%%$'\n'*}"
fi

echo "=== Testing documented macOS uninstall procedure ==="
sudo rm -rf /usr/local/lib/m31a /usr/local/bin/m31a
sudo pkgutil --forget org.tonmoyinfrastructure.m31a.cli

if [[ -e /usr/local/bin/m31a || -e /usr/local/lib/m31a ]]; then
  echo "macOS uninstall left behind installed files." >&2
  exit 1
fi
if [[ ! -f "${SENTINEL}" ]]; then
  echo "macOS uninstall removed user config sentinel!" >&2
  exit 1
fi
echo "Verified macOS DMG/PKG install, isolated CLI execution, and user config preservation."
