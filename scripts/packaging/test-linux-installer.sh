#!/usr/bin/env bash
set -euo pipefail

FORMAT=""
PACKAGE=""
EXPECTED_VERSION=""
PREVIOUS_PACKAGE=""
PREVIOUS_EXPECTED_VERSION=""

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
    --expected-version)
      EXPECTED_VERSION="$2"
      shift 2
      ;;
    --previous-package)
      PREVIOUS_PACKAGE="$2"
      shift 2
      ;;
    --previous-expected-version)
      PREVIOUS_EXPECTED_VERSION="$2"
      shift 2
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

if [[ -z "${FORMAT}" || -z "${PACKAGE}" ]]; then
  echo "Usage: $0 --format <deb|rpm|arch> --package <file> [--expected-version <ver>] [--previous-package <old_file> --previous-expected-version <old_ver>]" >&2
  exit 1
fi

if [[ ! -f "${PACKAGE}" ]]; then
  echo "Package not found: ${PACKAGE}" >&2
  exit 1
fi

if [[ -n "${PREVIOUS_PACKAGE}" && ! -f "${PREVIOUS_PACKAGE}" ]]; then
  echo "Previous package not found: ${PREVIOUS_PACKAGE}" >&2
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
  local check_worker="${2:-true}"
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

  rm -rf "/tmp/m31a-runtime-${expected_ver}-"* || true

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

  local runtime_dir
  runtime_dir="$(find /tmp -maxdepth 1 -type d -name "m31a-runtime-${expected_ver}-*" 2>/dev/null | head -n 1 || true)"
  if [[ -z "${runtime_dir}" ]]; then
    echo "Expected extracted SEA runtime directory matching /tmp/m31a-runtime-${expected_ver}-*" >&2
    exit 1
  fi

  if [[ "${check_worker}" == "true" ]]; then
    test -f "${runtime_dir}/worker/worker-entry.js"
    test -d "${runtime_dir}/builtin"
    test -f "${runtime_dir}/docs/sidebar.json"
    test -f "${runtime_dir}/bundled/chrome-devtools-mcp.mjs"

    # Simulate corrupted SEA runtime cache and verify automatic self-healing
    echo 'corrupt' > "${runtime_dir}/m31a.mjs"
    local recovered_ver
    recovered_ver="$(cd /tmp && m31a --version)"
    if [[ -n "${expected_ver}" && "${recovered_ver}" != *"${expected_ver}"* ]]; then
      echo "Corrupted SEA runtime failed to recover (${recovered_ver})" >&2
      exit 1
    fi
  fi

  local rg_bin
  rg_bin="$(find "${runtime_dir}" -type f -name 'rg-linux-*' 2>/dev/null | head -n 1 || true)"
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
    if [[ -n "${PREVIOUS_PACKAGE}" ]]; then
      echo "=== Installing previous .deb (${PREVIOUS_EXPECTED_VERSION:-unknown}) for cross-version upgrade test ==="
      DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "${PREVIOUS_PACKAGE}"
      assert_runtime_works "${PREVIOUS_EXPECTED_VERSION}" "false"
      echo "=== Upgrading .deb to target (${EXPECTED_VERSION:-current}) ==="
      DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "${PACKAGE}"
      assert_runtime_works "${EXPECTED_VERSION}" "true"
    else
      DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "${PACKAGE}"
      assert_runtime_works "${EXPECTED_VERSION}" "true"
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

    if [[ -n "${PREVIOUS_PACKAGE}" ]]; then
      echo "=== Installing previous .rpm (${PREVIOUS_EXPECTED_VERSION:-unknown}) for cross-version upgrade test ==="
      dnf install -y -q "${PREVIOUS_PACKAGE}"
      assert_runtime_works "${PREVIOUS_EXPECTED_VERSION}" "false"
      echo "=== Upgrading .rpm to target (${EXPECTED_VERSION:-current}) ==="
      dnf upgrade -y -q "${PACKAGE}"
      assert_runtime_works "${EXPECTED_VERSION}" "true"
    else
      dnf install -y -q "${PACKAGE}"
      assert_runtime_works "${EXPECTED_VERSION}" "true"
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

    if [[ -n "${PREVIOUS_PACKAGE}" ]]; then
      echo "=== Installing previous Arch package (${PREVIOUS_EXPECTED_VERSION:-unknown}) for cross-version upgrade test ==="
      pacman -U --noconfirm "${PREVIOUS_PACKAGE}"
      assert_runtime_works "${PREVIOUS_EXPECTED_VERSION}" "false"
      echo "=== Upgrading Arch package to target (${EXPECTED_VERSION:-current}) ==="
      pacman -U --noconfirm "${PACKAGE}"
      assert_runtime_works "${EXPECTED_VERSION}" "true"
    else
      pacman -U --noconfirm "${PACKAGE}"
      assert_runtime_works "${EXPECTED_VERSION}" "true"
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
