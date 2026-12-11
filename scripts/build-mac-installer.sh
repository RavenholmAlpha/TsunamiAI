#!/usr/bin/env bash
set -euo pipefail

# One-command macOS installer packager for TSUNAMI Sci (DMG + ZIP)
# Usage: bash scripts/build-mac-installer.sh [arm64|x64]

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
cd "${ROOT_DIR}"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "ERROR: macOS .dmg/.zip installers must be built on macOS (Darwin)." >&2
  echo "Run this script on an Apple Silicon / Intel Mac, or trigger .github/workflows/release-installers.yml on GitHub Actions." >&2
  exit 1
fi

HOST_ARCH="$(uname -m)"
DEFAULT_ARCH="arm64"
if [[ "${HOST_ARCH}" == "x86_64" ]]; then
  DEFAULT_ARCH="x64"
fi
TARGET_ARCH="${1:-${DEFAULT_ARCH}}"

if [[ "${TARGET_ARCH}" == "arm64" ]]; then
  RUST_TRIPLE="aarch64-apple-darwin"
elif [[ "${TARGET_ARCH}" == "x64" ]]; then
  RUST_TRIPLE="x86_64-apple-darwin"
else
  echo "ERROR: Unsupported macOS arch '${TARGET_ARCH}' (expected arm64 or x64)" >&2
  exit 1
fi

RIPGREP_VERSION="${RIPGREP_VERSION:-14.1.1}"
FD_VERSION="${FD_VERSION:-10.2.0}"
PBS_TAG="${PBS_TAG:-20261210}"
PBS_PY="${PBS_PY:-3.12.16}"
CACHE_DIR="${TSUNAMI_PKG_CACHE:-${HOME}/.cache/tsunami-sci-packaging}"

ST_DIR="${CACHE_DIR}/search-tools-darwin-${TARGET_ARCH}"
PY_DIR="${CACHE_DIR}/python-darwin-${TARGET_ARCH}"
KEY_DIR="${CACHE_DIR}/update-keys"
mkdir -p "${ST_DIR}" "${PY_DIR}" "${KEY_DIR}"

echo "==> [1/6] Staging macOS (${TARGET_ARCH}) ripgrep ${RIPGREP_VERSION} & fd ${FD_VERSION}"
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

echo "==> [2/6] Preparing relocatable macOS (${TARGET_ARCH}) Python ${PBS_PY} scientific kernel"
if [[ "${TARGET_ARCH}" == "x64" ]]; then
  # LanceDB dropped prebuilt macosx_x86_64 wheels after 0.25.3; pin latest official x86_64 wheel
  LANCEDB_SPEC="lancedb==0.25.3"
else
  LANCEDB_SPEC="lancedb>=0.41,<0.42"
fi
if [[ ! -x "${PY_DIR}/python/bin/python3" ]]; then
  PBS_ARCHIVE="${CACHE_DIR}/cpython-${PBS_PY}-${RUST_TRIPLE}.tar.gz"
  if [[ ! -f "${PBS_ARCHIVE}" ]]; then
    curl -fSL --retry 3 -o "${PBS_ARCHIVE}" \
      "https://github.com/astral-sh/python-build-standalone/releases/download/${PBS_TAG}/cpython-${PBS_PY}+${PBS_TAG}-${RUST_TRIPLE}-install_only_stripped.tar.gz"
  fi
  rm -rf "${PY_DIR:?}/python"
  tar -xzf "${PBS_ARCHIVE}" -C "${PY_DIR}"
  "${PY_DIR}/python/bin/python3" -m pip install --upgrade pip
  "${PY_DIR}/python/bin/python3" -m pip install --only-binary=lancedb \
    "${LANCEDB_SPEC}" \
    "sympy>=1.14,<1.15" \
    "scipy>=1.17,<1.19" \
    "matplotlib>=3.9,<4" \
    "pypdf>=6,<7" \
    "filelock>=3,<5" \
    "PyYAML>=6,<7"
  "${PY_DIR}/python/bin/python3" -m pip cache purge || true
fi

echo "==> [3/6] Staging Ed25519 update public key"
if [[ -z "${TSUNAMI_UPDATE_PUBLIC_KEY_FILE:-}" ]]; then
  PUB_PEM="${KEY_DIR}/update-public.pem"
  PRIV_PEM="${KEY_DIR}/update-private.pem"
  if [[ ! -f "${PUB_PEM}" ]]; then
    node -e "const c=require('crypto'),fs=require('fs'); const {publicKey,privateKey}=c.generateKeyPairSync('ed25519'); fs.writeFileSync(process.argv[1], publicKey.export({type:'spki',format:'pem'})); fs.writeFileSync(process.argv[2], privateKey.export({type:'pkcs8',format:'pem'}));" "${PUB_PEM}" "${PRIV_PEM}"
  fi
  export TSUNAMI_UPDATE_PUBLIC_KEY_FILE="${PUB_PEM}"
fi

export TSUNAMI_SEARCH_TOOLS_SOURCE="${ST_DIR}"
export TSUNAMI_PYTHON_BUNDLE_SOURCE="${PY_DIR}/python"
export TSUNAMI_TARGET_PLATFORM="darwin"
export TSUNAMI_TARGET_ARCH="${TARGET_ARCH}"

echo "==> [4/6] Ensuring Engine workspace, staging resources & rebuilding native Electron addons"
if [[ ! -f "${ROOT_DIR}/engine/packages/coding-agent/dist/rpc-entry.js" ]]; then
  npm --prefix engine ci --ignore-scripts
  npm --prefix engine run build:offline
fi
npm run build:search-tools
npm run build:python
npm run build:update-key
PYTHONPATH="${ROOT_DIR}/dist-python/mathskill-src" PYTHONNOUSERSITE=1 MPLBACKEND=Agg \
  "${ROOT_DIR}/dist-python/bin/python3" -c "import tempfile, pathlib; from mathskill.sidecar import handle_rpc; d=tempfile.mkdtemp(); p=pathlib.Path(d)/'a.md'; p.write_text('# Graf Bessel\\nGraf addition separates Bessel products.', encoding='utf-8'); r=handle_rpc('batch_ingest', {'global_kb_root': d+'/kb', 'sources': [str(p)]}); assert r['ingested_count']==1; rt=handle_rpc('route', {'global_kb_root': d+'/kb', 'query': 'Graf Bessel'}); assert len(rt['channels']['channel_a_relevance'])>=1; print('MAC_PYTHON_SIDECAR_SMOKE_OK')"
npx --yes @electron/rebuild -f -w better-sqlite3 -v 38.3.0 --arch "${TARGET_ARCH}"

echo "==> [5/6] Building renderer, Electron main, Vault, and Playwright headless shell"
npm run build

echo "==> [6/6] Packaging macOS DMG & ZIP via electron-builder (--${TARGET_ARCH})"
npx electron-builder --mac dmg zip "--${TARGET_ARCH}" --publish never

echo "==> Done! macOS installers created in ${ROOT_DIR}/dist:"
ls -lh "${ROOT_DIR}/dist/"TSUNAMI-Sci-*-macOS-"${TARGET_ARCH}".*
