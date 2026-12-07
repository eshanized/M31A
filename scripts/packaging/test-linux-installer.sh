#!/usr/bin/env bash
set -euo pipefail

FORMAT=""
PACKAGE=""
UPGRADE_PACKAGE=""
EXPECTED_VERSION=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --format)
      FORMAT="$2"
      shift 2
      ;;
    --package)
      PACKAGE="$2"
      shift 2
      ;;
    --upgrade-package)
      UPGRADE_PACKAGE="$2"
      shift 2
      ;;
    --expected-version)
      EXPECTED_VERSION="$2"
      shift 2
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

if [[ -z "${FORMAT}" || -z "${PACKAGE}" ]]; then
  echo "Usage: $0 --format <deb|rpm|arch> --package <file> [--upgrade-package <file>] [--expected-version <ver>]" >&2
  exit 1
fi

if [[ ! -f "${PACKAGE}" ]]; then
  echo "Package not found: ${PACKAGE}" >&2
  exit 1
fi

TEST_HOME="$(mktemp -d)"
trap 'rm -rf "${TEST_HOME}"' EXIT
export HOME="${TEST_HOME}"
mkdir -p "${HOME}/.m31a"
SENTINEL="${HOME}/.m31a/settings.json"
echo '{"sentinel":true}' > "${SENTINEL}"

assert_runtime_works() {
  local expected_ver="$1"
  local bin_path resolved_bin
  bin_path="$(command -v m31a)"
  test -L /usr/bin/m31a
  resolved_bin="$(readlink -f "${bin_path}")"
  if [[ "${resolved_bin}" != "/usr/lib/m31a/m31a" ]]; then
    echo "Expected m31a to resolve to /usr/lib/m31a/m31a, got: ${bin_path} -> ${resolved_bin}" >&2
    exit 1
  fi
  if command -v node >/dev/null 2>&1; then
    echo "Warning: node is present on PATH; expected isolated test container without Node.js." >&2
  fi

  local ver_out help_out
  ver_out="$(cd /tmp && m31a --version)"
  echo "m31a --version => ${ver_out}"
  if [[ -n "${expected_ver}" && "${ver_out}" != *"${expected_ver}"* ]]; then
    echo "Expected version containing '${expected_ver}', got '${ver_out}'" >&2
    exit 1
  fi

  help_out="$(cd /tmp && m31a --help)"
  if [[ "${help_out}" != *"Usage: m31a"* ]]; then
    echo "Unexpected m31a --help output" >&2
    exit 1
  fi

  local rg_bin
  rg_bin="$(find /tmp/m31a-runtime-* -type f -name 'rg-linux-*' 2>/dev/null | head -n 1 || true)"
  if [[ -n "${rg_bin}" ]]; then
    local rg_ver
    rg_ver="$("${rg_bin}" --version)"
    echo "Verified bundled ripgrep: ${rg_ver%%$'\n'*}"
  fi

  test -f /usr/lib/m31a/docs/sidebar.json
  test -d /usr/lib/m31a/builtin
  test -d /usr/lib/m31a/bundled
  test -d /usr/lib/m31a/examples
  test -f /usr/lib/m31a/worker/worker-entry.js
  test -f /usr/share/licenses/m31a/LICENSE
}

assert_cleanup_and_user_data() {
  if [[ -e /usr/bin/m31a || -e /usr/lib/m31a ]]; then
    echo "Cleanup failure: /usr/bin/m31a or /usr/lib/m31a still exists after removal." >&2
    exit 1
  fi
  if [[ ! -f "${SENTINEL}" ]]; then
    echo "User configuration sentinel was deleted during uninstall!" >&2
    exit 1
  fi
  echo "Verified clean uninstall and preservation of user data."
}

case "${FORMAT}" in
  deb)
    echo "=== Inspecting .deb metadata & contents ==="
    dpkg-deb --info "${PACKAGE}"
    dpkg-deb --contents "${PACKAGE}" | awk 'NR <= 25 { print }'
    deb_depends="$(dpkg-deb --field "${PACKAGE}" Depends)"
    if grep -qi "nodejs" <<< "${deb_depends}"; then
      echo "Error: SEA .deb must not depend on nodejs." >&2
      exit 1
    fi

    apt-get update -qq
    DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "${PACKAGE}"
    assert_runtime_works "${EXPECTED_VERSION}"

    if [[ -n "${UPGRADE_PACKAGE}" ]]; then
      echo "=== Testing .deb upgrade ==="
      DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "${UPGRADE_PACKAGE}"
      assert_runtime_works "${EXPECTED_VERSION}"
    fi

    echo "=== Testing .deb removal & purge ==="
    DEBIAN_FRONTEND=noninteractive apt-get remove --purge -y -qq m31a
    assert_cleanup_and_user_data
    ;;

  rpm)
    echo "=== Inspecting .rpm metadata & contents ==="
    rpm -qip "${PACKAGE}"
    rpm -qlp "${PACKAGE}" | awk 'NR <= 25 { print }'
    rpm_requires="$(rpm -qpR "${PACKAGE}")"
    if grep -qi "nodejs" <<< "${rpm_requires}"; then
      echo "Error: SEA .rpm must not depend on nodejs." >&2
      exit 1
    fi

    dnf install -y -q "${PACKAGE}"
    assert_runtime_works "${EXPECTED_VERSION}"

    if [[ -n "${UPGRADE_PACKAGE}" ]]; then
      echo "=== Testing .rpm upgrade ==="
      dnf install -y -q "${UPGRADE_PACKAGE}"
      assert_runtime_works "${EXPECTED_VERSION}"
    fi

    echo "=== Testing .rpm removal ==="
    dnf remove -y -q m31a
    assert_cleanup_and_user_data
    ;;

  arch)
    echo "=== Inspecting Arch package metadata & contents ==="
    pacman -Qip "${PACKAGE}"
    pacman -Qlp "${PACKAGE}" | awk 'NR <= 25 { print }'
    arch_info="$(pacman -Qip "${PACKAGE}")"
    arch_depends="$(grep -E '^Depends On' <<< "${arch_info}" || true)"
    if grep -qi "nodejs" <<< "${arch_depends}"; then
      echo "Error: SEA Arch package must not depend on nodejs." >&2
      exit 1
    fi

    pacman -U --noconfirm "${PACKAGE}"
    assert_runtime_works "${EXPECTED_VERSION}"

    if [[ -n "${UPGRADE_PACKAGE}" ]]; then
      echo "=== Testing Arch package upgrade ==="
      pacman -U --noconfirm "${UPGRADE_PACKAGE}"
      assert_runtime_works "${EXPECTED_VERSION}"
    fi

    echo "=== Testing Arch package removal ==="
    pacman -Rns --noconfirm m31a
    assert_cleanup_and_user_data
    ;;

  *)
    echo "Unsupported format: ${FORMAT}" >&2
    exit 1
    ;;
esac
