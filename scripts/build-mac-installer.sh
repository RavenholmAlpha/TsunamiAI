#!/usr/bin/env bash
set -euo pipefail

# One-command macOS installer packager for TSUNAMI Sci (DMG + ZIP)
# Usage: bash scripts/build-mac-installer.sh [arm64|x64]
#
# The native modules, the Python kernel and the browser in the app come from this
# computer, so an Intel Mac builds for x64 and an Apple Silicon Mac for arm64.
#
# Optional environment variables:
#   TSUNAMI_UPDATE_PUBLIC_KEY_FILE  public key that updates have to be signed with
#   CSC_LINK, CSC_KEY_PASSWORD      Developer ID certificate outside of the keychain
#   TSUNAMI_PKG_CACHE               downloads (default ~/.cache/tsunami-sci-packaging)

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
cd "${ROOT_DIR}"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "ERROR: macOS .dmg/.zip installers must be built on macOS (Darwin)." >&2
  echo "Run this script on an Apple Silicon / Intel Mac, or trigger .github/workflows/release-installers.yml on GitHub Actions." >&2
  exit 1
fi

# npm replaces every UUID in its output by ***, also in the paths that
# electron-builder reads from it.
if [[ "${ROOT_DIR}" =~ [0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12} ]]; then
  echo "ERROR: The path of this folder contains a UUID, which npm hides from the packaging tool: ${ROOT_DIR}" >&2
  echo "Move or copy the project to another folder and run this script there." >&2
  exit 1
fi

# Under Rosetta, uname and Node.js claim to run on an Intel Mac.
if [[ "$(sysctl -in hw.optional.arm64)" == "1" ]]; then
  HOST_ARCH="arm64"
  RUST_TRIPLE="aarch64-apple-darwin"
else
  HOST_ARCH="x64"
  RUST_TRIPLE="x86_64-apple-darwin"
fi
TARGET_ARCH="${1:-${HOST_ARCH}}"
if [[ "${TARGET_ARCH}" != "${HOST_ARCH}" ]]; then
  echo "ERROR: This Mac can only build for ${HOST_ARCH}, not for ${TARGET_ARCH}." >&2
  echo "Use another Mac, or trigger .github/workflows/release-installers.yml on GitHub Actions." >&2
  exit 1
fi
NODE_ARCH="$(node -p process.arch)"
if [[ "${NODE_ARCH}" != "${HOST_ARCH}" ]]; then
  echo "ERROR: Node.js is the ${NODE_ARCH} version, but this is an ${HOST_ARCH} Mac. Install Node.js $(cat .nvmrc) for ${HOST_ARCH}." >&2
  exit 1
fi

RIPGREP_VERSION="${RIPGREP_VERSION:-14.1.1}"
FD_VERSION="${FD_VERSION:-10.2.0}"
PBS_TAG="${PBS_TAG:-20261210}"
PBS_PY="${PBS_PY:-3.12.16}"
CACHE_DIR="${TSUNAMI_PKG_CACHE:-${HOME}/.cache/tsunami-sci-packaging}"

# The versions are part of the names, so that a new version is downloaded.
ST_DIR="${CACHE_DIR}/search-tools-${RIPGREP_VERSION}-${FD_VERSION}-darwin-${TARGET_ARCH}"
PY_DIR="${CACHE_DIR}/python-${PBS_PY}-${PBS_TAG}-darwin-${TARGET_ARCH}"
mkdir -p "${ST_DIR}" "${PY_DIR}"

echo "==> [1/5] Staging macOS (${TARGET_ARCH}) ripgrep ${RIPGREP_VERSION} & fd ${FD_VERSION}"
if [[ ! -f "${ST_DIR}/manifest.json" ]]; then
  TMP_ST="$(mktemp -d)"
  trap 'rm -rf "${TMP_ST}"' EXIT
  curl -fSL --retry 3 -o "${TMP_ST}/rg.tar.gz" \
    "https://github.com/BurntSushi/ripgrep/releases/download/${RIPGREP_VERSION}/ripgrep-${RIPGREP_VERSION}-${RUST_TRIPLE}.tar.gz"
  curl -fSL --retry 3 -o "${TMP_ST}/fd.tar.gz" \
    "https://github.com/sharkdp/fd/releases/download/v${FD_VERSION}/fd-v${FD_VERSION}-${RUST_TRIPLE}.tar.gz"
  mkdir -p "${TMP_ST}/rg" "${TMP_ST}/fd"
  tar -xzf "${TMP_ST}/rg.tar.gz" -C "${TMP_ST}/rg"
  tar -xzf "${TMP_ST}/fd.tar.gz" -C "${TMP_ST}/fd"

  RG_BIN="$(find "${TMP_ST}/rg" -type f -name rg | head -n 1)"
  FD_BIN="$(find "${TMP_ST}/fd" -type f -name fd | head -n 1)"
  RG_LIC="$(find "${TMP_ST}/rg" -type f \( -name 'LICENSE*' -o -name 'COPYING*' -o -name 'UNLICENSE*' \) | head -n 1)"
  FD_LIC="$(find "${TMP_ST}/fd" -type f -name 'LICENSE*' | head -n 1)"

  cp "${RG_BIN}" "${ST_DIR}/rg"
  cp "${FD_BIN}" "${ST_DIR}/fd"
  chmod +x "${ST_DIR}/rg" "${ST_DIR}/fd"
  {
    echo "=== ripgrep ${RIPGREP_VERSION} ==="
    cat "${RG_LIC}"
    echo ""
    echo "=== fd ${FD_VERSION} ==="
    cat "${FD_LIC}"
  } > "${ST_DIR}/LICENSES.txt"

  RG_SHA="$(shasum -a 256 "${ST_DIR}/rg" | awk '{print $1}')"
  FD_SHA="$(shasum -a 256 "${ST_DIR}/fd" | awk '{print $1}')"
  LIC_SHA="$(shasum -a 256 "${ST_DIR}/LICENSES.txt" | awk '{print $1}')"
  cat > "${ST_DIR}/manifest.json" <<EOF
{
  "platform": "darwin",
  "arch": "${TARGET_ARCH}",
  "versions": { "ripgrep": "${RIPGREP_VERSION}", "fd": "${FD_VERSION}" },
  "files": {
    "rg": "${RG_SHA}",
    "fd": "${FD_SHA}",
    "LICENSES.txt": "${LIC_SHA}"
  }
}
EOF
  rm -rf "${TMP_ST}"
fi

echo "==> [2/5] Preparing relocatable macOS (${TARGET_ARCH}) Python ${PBS_PY} scientific kernel"
# The copy of the dependency list is written last: without it, or with another
# list, the installation is incomplete or out of date.
KERNEL_PROJECT="${ROOT_DIR}/python/mathskill/pyproject.toml"
if ! cmp -s "${KERNEL_PROJECT}" "${PY_DIR}/pyproject.toml"; then
  rm -rf "${PY_DIR:?}"
  mkdir -p "${PY_DIR}"
  curl -fSL --retry 3 -o "${PY_DIR}/python.tar.gz" \
    "https://github.com/astral-sh/python-build-standalone/releases/download/${PBS_TAG}/cpython-${PBS_PY}+${PBS_TAG}-${RUST_TRIPLE}-install_only_stripped.tar.gz"
  tar -xzf "${PY_DIR}/python.tar.gz" -C "${PY_DIR}"
  rm "${PY_DIR}/python.tar.gz"
  "${PY_DIR}/python/bin/python3" -I -c 'import sys, tomllib; print(*tomllib.load(open(sys.argv[1], "rb"))["project"]["dependencies"], sep="\n")' \
    "${KERNEL_PROJECT}" > "${PY_DIR}/requirements.txt"
  # -I: packages in the home folder of this user are not part of the app.
  "${PY_DIR}/python/bin/python3" -I -m pip install --no-cache-dir --only-binary=:all: -r "${PY_DIR}/requirements.txt"
  cp "${KERNEL_PROJECT}" "${PY_DIR}/pyproject.toml"
fi

echo "==> [3/5] Installing Node dependencies, Vault and the Playwright headless shell"
# npm writes node_modules/.package-lock.json at the end of an installation.
install_if_outdated() {
  if [[ ! "$1/node_modules/.package-lock.json" -nt "$1/package-lock.json" ]]; then
    npm --prefix "$1" ci "${@:2}"
  fi
}
install_if_outdated .
install_if_outdated engine --ignore-scripts
node scripts/fetch-upstream.mjs --build
npx playwright install --only-shell chromium

echo "==> [4/5] Building the Engine"
npm --prefix engine run build:offline

echo "==> [5/5] Building, signing, checking and packaging the app"
if [[ -z "${TSUNAMI_UPDATE_PUBLIC_KEY_FILE:-}" ]]; then
  export TSUNAMI_ALLOW_MISSING_UPDATE_KEY=1
fi
export TSUNAMI_SEARCH_TOOLS_SOURCE="${ST_DIR}"
export TSUNAMI_PYTHON_BUNDLE_SOURCE="${PY_DIR}/python"
export TSUNAMI_TARGET_PLATFORM="darwin"
export TSUNAMI_TARGET_ARCH="${TARGET_ARCH}"
# electron-builder draws the DMG with Python, which a new Mac does not have.
export PYTHON_PATH="${PY_DIR}/python/bin/python3"
npm run package:mac

echo "==> Done! macOS installers created in ${ROOT_DIR}/dist:"
ls -lh "${ROOT_DIR}/dist/"TSUNAMI-Sci-*-macOS-"${TARGET_ARCH}".{dmg,zip}
echo "node_modules now contains native modules for Electron. Run \"npm run rebuild:node\" before running the tests."
