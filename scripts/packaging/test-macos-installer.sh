#!/usr/bin/env bash
set -euo pipefail

PKG_PATH=""
DMG_PATH=""
EXPECTED_VERSION=""
PREVIOUS_PKG_PATH=""
PREVIOUS_EXPECTED_VERSION=""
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
    --previous-pkg)
      PREVIOUS_PKG_PATH="$2"
      shift 2
      ;;
    --previous-expected-version)
      PREVIOUS_EXPECTED_VERSION="$2"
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
  echo "Usage: $0 --pkg <file.pkg> --dmg <file.dmg> [--expected-version <ver>] [--previous-pkg <old.pkg> --previous-expected-version <old_ver>] [--expect-signed true|false]" >&2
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

assert_macos_runtime() {
  local expected_ver="$1"
  local check_worker="${2:-true}"

  pkgutil --pkg-info org.tonmoyinfrastructure.m31a.cli
  local receipt_count
  receipt_count="$(pkgutil --pkgs | grep -cx 'org.tonmoyinfrastructure.m31a.cli')"
  if [[ "${receipt_count}" != "1" ]]; then
    echo "Expected single pkgutil receipt, got ${receipt_count}" >&2
    exit 1
  fi

  test -x /usr/local/lib/m31a/m31a
  test -L /usr/local/bin/m31a
  local resolved_link
  resolved_link="$(readlink /usr/local/bin/m31a)"
  if [[ "${resolved_link}" != "/usr/local/lib/m31a/m31a" ]]; then
    echo "Unexpected symlink target: ${resolved_link}" >&2
    exit 1
  fi

  test -f /usr/local/lib/m31a/docs/sidebar.json
  test -d /usr/local/lib/m31a/builtin
  test -d /usr/local/lib/m31a/bundled
  test -d /usr/local/lib/m31a/examples
  test -f /usr/local/lib/m31a/worker/worker-entry.js

  local runtime_root="${TMPDIR:-/tmp}"
  runtime_root="${runtime_root%/}"
  rm -rf "${runtime_root}/m31a-runtime-${expected_ver}-"* "/tmp/m31a-runtime-${expected_ver}-"* || true

  # Verify SEA binary works from an unrelated directory without Node on PATH
  local ver_out help_out
  ver_out="$(cd /tmp && PATH="/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin" /usr/local/bin/m31a --version)"
  echo "m31a --version => ${ver_out}"
  if [[ -n "${expected_ver}" && "${ver_out}" != *"${expected_ver}"* ]]; then
    echo "Expected version containing '${expected_ver}', got '${ver_out}'" >&2
    exit 1
  fi

  help_out="$(cd /tmp && PATH="/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin" /usr/local/bin/m31a --help)"
  if [[ "${help_out}" != *"Usage: m31a"* ]]; then
    echo "Unexpected m31a --help output" >&2
    exit 1
  fi

  local runtime_dir
  runtime_dir="$(find "${runtime_root}" /tmp -maxdepth 1 -type d -name "m31a-runtime-${expected_ver}-*" 2>/dev/null | head -n 1 || true)"
  if [[ -z "${runtime_dir}" ]]; then
    echo "Expected extracted SEA runtime directory matching ${runtime_root}/m31a-runtime-${expected_ver}-*" >&2
    exit 1
  fi

  if [[ "${check_worker}" == "true" ]]; then
    test -f "${runtime_dir}/worker/worker-entry.js"
    test -f "${runtime_dir}/builtin/skill-creator/SKILL.md" || test -d "${runtime_dir}/builtin"
    test -f "${runtime_dir}/docs/sidebar.json"
    test -f "${runtime_dir}/bundled/chrome-devtools-mcp.mjs"

    # Simulate damaged runtime cache and verify automatic re-extraction recovery
    echo 'corrupt' > "${runtime_dir}/m31a.mjs"
    local recovered_ver
    recovered_ver="$(cd /tmp && PATH="/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin" /usr/local/bin/m31a --version)"
    if [[ -n "${expected_ver}" && "${recovered_ver}" != *"${expected_ver}"* ]]; then
      echo "Corrupted SEA runtime failed to recover (${recovered_ver})" >&2
      exit 1
    fi
  fi

  local rg_bin
  rg_bin="$(find "${runtime_dir}" -type f -name 'rg-darwin-*' 2>/dev/null | head -n 1 || true)"
  if [[ -n "${rg_bin}" ]]; then
    local rg_ver
    rg_ver="$("${rg_bin}" --version)"
    echo "Verified bundled ripgrep: ${rg_ver%%$'\n'*}"
  fi
}

echo "=== Mounting DMG container and verifying contents ==="
hdiutil attach "${DMG_PATH}" -mountpoint "${MOUNT_POINT}" -nobrowse -readonly
DMG_PKG="$(find "${MOUNT_POINT}" -maxdepth 1 -name '*.pkg' | head -n 1)"
if [[ -z "${DMG_PKG}" || ! -f "${DMG_PKG}" ]]; then
  echo "Expected .pkg inside mounted DMG ${MOUNT_POINT}" >&2
  exit 1
fi
if [[ ! -f "${MOUNT_POINT}/LICENSE.txt" ]]; then
  echo "Expected LICENSE.txt inside mounted DMG ${MOUNT_POINT}" >&2
  exit 1
fi
if [[ -e "${MOUNT_POINT}/Install M31A.command" ]]; then
  echo "Unexpected legacy Install M31A.command inside DMG ${MOUNT_POINT}" >&2
  exit 1
fi

if [[ -n "${PREVIOUS_PKG_PATH}" ]]; then
  if [[ ! -f "${PREVIOUS_PKG_PATH}" ]]; then
    echo "Previous macOS PKG not found: ${PREVIOUS_PKG_PATH}" >&2
    exit 1
  fi
  echo "=== Installing previous macOS PKG (${PREVIOUS_EXPECTED_VERSION:-unknown}) for cross-version upgrade test ==="
  sudo installer -pkg "${PREVIOUS_PKG_PATH}" -target / -verboseR
  assert_macos_runtime "${PREVIOUS_EXPECTED_VERSION}" "false"
fi

echo "=== Installing/Upgrading current PKG from mounted DMG ==="
sudo installer -pkg "${DMG_PKG}" -target / -verboseR
hdiutil detach "${MOUNT_POINT}"

assert_macos_runtime "${EXPECTED_VERSION}" "true"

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
echo "Verified macOS DMG/PKG install, cross-version upgrade, isolated CLI execution, and user config preservation."
