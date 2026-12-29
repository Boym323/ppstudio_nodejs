#!/usr/bin/env bash
set -euo pipefail

# Izolované regresní scénáře release mechanismu; nespouštějí npm, Prisma ani systemd.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "${SCRIPT_DIR}/release.sh"
TARGET_NODE_VERSION="$(<"${SCRIPT_DIR}/../.nvmrc")"
load_target_node_version
[[ "${NODE_VERSION}" == "${TARGET_NODE_VERSION}" ]]
if node --input-type=module -e 'Object.defineProperty(process.versions, "node", { value: "26.15.0" }); await import("./scripts/check-runtime-consistency.mjs");' >/dev/null 2>&1; then
  echo "runtime:check přijal proces s jinou přesnou verzí než .nvmrc." >&2
  exit 1
fi

(
  REPO_DIR="$(mktemp -d)"
  trap 'rm -rf "${REPO_DIR}"' EXIT
  for invalid_node_version in 26 26.x 27.1.0 ""; do
    printf '%s\n' "${invalid_node_version}" > "${REPO_DIR}/.nvmrc"
    NODE_VERSION=""
    if load_target_node_version >/dev/null 2>&1; then
      echo "Neplatná cílová verze Node.js byla načtena z .nvmrc: ${invalid_node_version}." >&2
      exit 1
    fi
  done
  printf '%s\n' "${TARGET_NODE_VERSION}" > "${REPO_DIR}/.nvmrc"
  load_target_node_version
  [[ "${NODE_VERSION}" == "${TARGET_NODE_VERSION}" ]]
)

[[ "${RETAIN_RELEASES}" -eq 0 ]]

grep -q '^User=ppstudio$' "${SCRIPT_DIR}/systemd/ppstudio-web.service"
grep -q '^Group=ppstudio$' "${SCRIPT_DIR}/systemd/ppstudio-email-worker.service"
grep -q '^Environment=HOSTNAME=0.0.0.0$' "${SCRIPT_DIR}/systemd/ppstudio-web.service"
grep -q '^ProtectSystem=full$' "${SCRIPT_DIR}/systemd/ppstudio-web.service"
grep -q '^ProtectHome=true$' "${SCRIPT_DIR}/systemd/ppstudio-web.service"
grep -q '^StateDirectory=ppstudio$' "${SCRIPT_DIR}/systemd/ppstudio-web.service"
! grep -q '^\(AmbientCapabilities\|CapabilityBoundingSet\|PermissionsStartOnly\)=' "${SCRIPT_DIR}/systemd/ppstudio-web.service"
! grep -q '^\(AmbientCapabilities\|CapabilityBoundingSet\|PermissionsStartOnly\)=' "${SCRIPT_DIR}/systemd/ppstudio-email-worker.service"
grep -q 'install -d -m 0755 /etc/sysusers.d /etc/tmpfiles.d' "${SCRIPT_DIR}/release.sh"
if validate_runtime_path "/" "test" >/dev/null 2>&1; then
  echo "Nebezpečně široká runtime cesta byla neočekávaně přijata." >&2
  exit 1
fi
for unsafe_path in /etc /etc/ppstudio /usr /usr/local /home /var/lib /var/lib/postgresql /srv /mnt /mnt/storage /media /tmp relative/path; do
  if validate_runtime_path "${unsafe_path}" "test" >/dev/null 2>&1; then
    echo "Nebezpečná runtime cesta byla přijata: ${unsafe_path}." >&2
    exit 1
  fi
done
validate_runtime_path "/var/lib/ppstudio" "test"
validate_runtime_path "/var/www/ppstudio-uploads" "test"
validate_runtime_path "/mnt/storage/ppstudio" "test"

if "${SCRIPT_DIR}/release.sh" --allow-dirty >/dev/null 2>&1; then
  echo "Odstraněná volba --allow-dirty byla neočekávaně přijata." >&2
  exit 1
fi
if "${SCRIPT_DIR}/release.sh" --node-version >/dev/null 2>&1; then
  echo "Volba --node-version bez hodnoty byla neočekávaně přijata." >&2
  exit 1
fi
if (parse_args --node-version "${TARGET_NODE_VERSION}") >/dev/null 2>&1; then
  echo "Odstraněná volba --node-version byla neočekávaně přijata." >&2
  exit 1
fi

# Ověř přes pevný historický commit, který prokazatelně neobsahuje --node-version.
# Skript se spustí v minimálním validním checkoutu a musí odmítnout volbu parserem.
legacy_release_ref="7c3e8de7"
legacy_dir="$(mktemp -d)"
legacy_output="$(mktemp)"
trap 'rm -rf "${legacy_dir}"; rm -f "${legacy_output}"' EXIT
mkdir -p "${legacy_dir}/deploy"
git -C "${SCRIPT_DIR}/.." show "${legacy_release_ref}:deploy/release.sh" > "${legacy_dir}/deploy/release.sh"
git -C "${SCRIPT_DIR}/.." show "${legacy_release_ref}:deploy/build-cache.sh" > "${legacy_dir}/deploy/build-cache.sh"
printf '{"name":"legacy-release-regression","private":true}\n' >"${legacy_dir}/package.json"
set +e
bash "${legacy_dir}/deploy/release.sh" --node-version "${TARGET_NODE_VERSION}" >"${legacy_output}" 2>&1
legacy_status=$?
set -e
if [[ "${legacy_status}" -ne 1 ]]; then
  echo "Historický release.sh vrátil ${legacy_status}, očekáván byl přesně návratový kód 1." >&2
  exit 1
fi
if ! grep -Fxq 'Neznámá volba: --node-version' "${legacy_output}" || ! grep -Fxq 'Použití: ./deploy/release.sh [volby]' "${legacy_output}"; then
  echo "Historický release.sh nevrátil očekávanou chybu parseru a usage." >&2
  cat "${legacy_output}" >&2
  exit 1
fi
if grep -Fq 'Volba --node-version podporuje pouze' "${legacy_output}"; then
  echo "Regrese chybně spustila parser aktuálního release skriptu místo historického." >&2
  exit 1
fi
if bash "${legacy_dir}/deploy/release.sh" --help >/dev/null 2>&1; then
  :
else
  echo "Historický release.sh nepodporuje ani bezpečný --help; fixture není platná." >&2
  exit 1
fi
rm -rf "${legacy_dir}"
rm -f "${legacy_output}"
trap - EXIT

TEMP_DIR="$(mktemp -d)"
trap 'rm -rf "${TEMP_DIR}"' EXIT
REPO_DIR="${TEMP_DIR}/repo"
RELEASES_DIR="${REPO_DIR}/releases"
CURRENT_RELEASE_LINK="${REPO_DIR}/current"
PREVIOUS_RELEASE_LINK="${REPO_DIR}/previous"
HEALTH_RETRIES=1
HEALTH_RETRY_SECONDS=0
WEB_READY_RETRIES=1
WEB_READY_RETRY_SECONDS=0
NEXT_DEPLOYMENT_ID="test-release"
export NEXT_DEPLOYMENT_ID
mkdir -p "${RELEASES_DIR}/old" "${RELEASES_DIR}/new/node_modules" "${RELEASES_DIR}/new/.next"
touch "${RELEASES_DIR}/new/package.json"
ln -s "${RELEASES_DIR}/old" "${CURRENT_RELEASE_LINK}"

# Runtime instalace používá jen oficiální URL, ověřený podpis checksumů a SHA-256.
# Lokální syntetický archiv pokrývá opakovaný release i fail-closed chyby bez sítě.
(
  NODE_RUNTIME_ROOT="${TEMP_DIR}/ppstudio/nodejs"
  RELEASES_DIR="${TEMP_DIR}/node-runtime-releases"
  mkdir -p "${RELEASES_DIR}" "${TEMP_DIR}/fixture/node-v${TARGET_NODE_VERSION}-linux-x64/bin" "${TEMP_DIR}/fixture/node-v${TARGET_NODE_VERSION}-linux-x64/lib/node_modules/npm/bin"
  printf '#!/bin/sh\ncase "$1" in --version) printf "v%s\\n" ;; -p) printf "26\\n" ;; *) exit 1 ;; esac\n' "${TARGET_NODE_VERSION}" > "${TEMP_DIR}/fixture/node-v${TARGET_NODE_VERSION}-linux-x64/bin/node"
  printf '#!/bin/sh\nprintf "11.21.3\\n"\n' > "${TEMP_DIR}/fixture/node-v${TARGET_NODE_VERSION}-linux-x64/lib/node_modules/npm/bin/npm-cli.js"
  ln -s ../lib/node_modules/npm/bin/npm-cli.js "${TEMP_DIR}/fixture/node-v${TARGET_NODE_VERSION}-linux-x64/bin/npm"
  ln -s npm "${TEMP_DIR}/fixture/node-v${TARGET_NODE_VERSION}-linux-x64/bin/npx"
  chmod 0755 "${TEMP_DIR}/fixture/node-v${TARGET_NODE_VERSION}-linux-x64/bin/node" "${TEMP_DIR}/fixture/node-v${TARGET_NODE_VERSION}-linux-x64/lib/node_modules/npm/bin/npm-cli.js"
  tar --owner=1001 --group=1001 -cJf "${TEMP_DIR}/node-v${TARGET_NODE_VERSION}-linux-x64.tar.xz" -C "${TEMP_DIR}/fixture" node-v${TARGET_NODE_VERSION}-linux-x64
  archive_hash="$(sha256sum "${TEMP_DIR}/node-v${TARGET_NODE_VERSION}-linux-x64.tar.xz" | cut -d' ' -f1)"
  printf "%s  node-v${TARGET_NODE_VERSION}-linux-x64.tar.xz\n" "${archive_hash}" > "${TEMP_DIR}/checksums"
  CURL_CALLS=0
  GPG_FAIL=0
  GPG_FINGERPRINT="890C08DB8579162FEE0DF9DB8BEAB4DFCF555EF4"
  CHECKSUM_FAIL=0
  DOWNLOAD_FAIL=0
  curl() {
    local url="" output="" index next
    for ((index = 1; index <= $#; index++)); do
      case "${!index}" in
        https://*) url="${!index}" ;;
        --output)
          next=$((index + 1))
          output="${!next}"
          ;;
      esac
    done
    CURL_CALLS=$((CURL_CALLS + 1))
    [[ "${DOWNLOAD_FAIL}" -eq 0 ]] || return 1
    [[ "${url}" == *node-v${TARGET_NODE_VERSION}-linux-x64.tar.xz ]] && { cp "${TEMP_DIR}/node-v${TARGET_NODE_VERSION}-linux-x64.tar.xz" "${output}"; return 0; }
    [[ "${url}" == *SHASUMS256.txt.asc ]] && { touch "${output}"; return 0; }
    [[ "${url}" == *pubring.kbx ]] && { touch "${output}"; return 0; }
    return 1
  }
  gpgv() {
    [[ "${GPG_FAIL}" -eq 0 ]] || return 1
    local output="" index
    for ((index = 1; index <= $#; index++)); do
      case "${!index}" in
        --output)
          index=$((index + 1))
          output="${!index}"
          ;;
      esac
    done
    if [[ "${CHECKSUM_FAIL}" -eq 1 ]]; then
      printf "%064d  node-v${TARGET_NODE_VERSION}-linux-x64.tar.xz\n" 0 > "${output}"
    else
      cp "${TEMP_DIR}/checksums" "${output}"
    fi
    printf '[GNUPG:] VALIDSIG %s 2026-12-17 1797527458 0 4 0 1 8 01 %s\n' "${GPG_FINGERPRINT}" "${GPG_FINGERPRINT}"
  }
  uname() { [[ "$1" == -s ]] && printf 'Linux\n' || printf 'x86_64\n'; }
  stat() {
    local path_value="${!#}"
    if [[ "$1" == -c && ( "${path_value}" == "${NODE_RUNTIME_ROOT}"* || "${path_value}" == "$(dirname "${NODE_RUNTIME_ROOT}")" ) && ( "$2" == %u || "$2" == '%u %a' ) ]]; then
      [[ "$2" == '%u %a' ]] && printf '0 755\n' || printf '0\n'
    else
      command stat "$@"
    fi
  }
  test_sudo() {
    if [[ "$1" == install ]]; then
      shift
      local -a install_args=() filtered_args=()
      install_args=("$@")
      for ((index = 0; index < ${#install_args[@]}; index++)); do
        case "${install_args[index]}" in
          -o|-g) index=$((index + 1)) ;;
          *) filtered_args+=("${install_args[index]}") ;;
        esac
      done
      command install "${filtered_args[@]}"
    else
      "$@"
    fi
  }
  sudo() {
    if [[ "$1" == mv && "$2" == -T && "$4" == *'.verify.'* ]]; then
      FIND_TEST_OWNER=0
    fi
    test_sudo "$@" || return 1
  }
  FIND_TEST_OWNER=0
  original_runtime_security="$(declare -f runtime_tree_is_secure)"
  runtime_tree_is_secure() {
    if [[ "$1" == *'.verify.'* ]]; then return 0; fi
    if [[ "${FIND_TEST_OWNER}" != 0 ]]; then
      echo "Node.js runtime obsahuje položku mimo vlastnictví root." >&2
      return 1
    fi
    return 0
  }
  mkdir -p "${NODE_RUNTIME_ROOT}"
  tar -xJf "${TEMP_DIR}/node-v${TARGET_NODE_VERSION}-linux-x64.tar.xz" --strip-components=1 -C "${NODE_RUNTIME_ROOT}" --no-same-owner
  # Vytvoř stav instalátoru 97d1f1b4af25: sudo tar zachoval vlastníka 1001 z oficiálního archivu.
  rm -rf "${NODE_RUNTIME_ROOT}/${TARGET_NODE_VERSION}"
  install -d -m 0755 "${NODE_RUNTIME_ROOT}/${TARGET_NODE_VERSION}"
  tar -xJf "${TEMP_DIR}/node-v${TARGET_NODE_VERSION}-linux-x64.tar.xz" --strip-components=1 -C "${NODE_RUNTIME_ROOT}/${TARGET_NODE_VERSION}" --no-same-owner
  FIND_TEST_OWNER=1001
  install_node_runtime ${TARGET_NODE_VERSION}
  node_runtime_is_available ${TARGET_NODE_VERSION}
  runtime_bin="$(node_runtime_bin "${TARGET_NODE_VERSION}")"
  rm "${runtime_bin}/npx"
  if node_runtime_is_available "${TARGET_NODE_VERSION}" >/dev/null 2>&1; then
    echo "Runtime bez vlastního npx byl přijat." >&2
    exit 1
  fi
  ln -s npm "${runtime_bin}/npx"
  [[ "${FIND_TEST_OWNER}" == 0 ]]
  [[ "${CURL_CALLS}" -eq 3 ]]
  # Změněný legacy runtime se nikdy neopravuje in-place.
  FIND_TEST_OWNER=1001
  original_runtime_hash="$(sha256sum "${NODE_RUNTIME_ROOT}/${TARGET_NODE_VERSION}/bin/node" | cut -d' ' -f1)"
  printf '#!/bin/sh\nexit 9\n' >"${NODE_RUNTIME_ROOT}/${TARGET_NODE_VERSION}/bin/node"
  install_node_runtime ${TARGET_NODE_VERSION}
  [[ "$(sha256sum "${NODE_RUNTIME_ROOT}/${TARGET_NODE_VERSION}/bin/node" | cut -d' ' -f1)" == "${original_runtime_hash}" ]]
  [[ "${FIND_TEST_OWNER}" == 0 ]]
  legacy_backup_changed=0
  while IFS= read -r legacy_backup; do
    if [[ "$(sha256sum "${legacy_backup}/bin/node" | cut -d' ' -f1)" != "${original_runtime_hash}" ]]; then
      legacy_backup_changed=1
    fi
  done < <(find "$(node_runtime_archive_root)" -maxdepth 1 -type d -name ".${TARGET_NODE_VERSION}.legacy.*")
  [[ "${legacy_backup_changed}" -eq 1 ]]
  unset -f runtime_tree_is_secure
  eval "${original_runtime_security}"
  if [[ "$(id -u)" == 0 ]]; then
    ln "${NODE_RUNTIME_ROOT}/${TARGET_NODE_VERSION}/bin/node" "${NODE_RUNTIME_ROOT}/${TARGET_NODE_VERSION}/bin/node-hardlink"
    if runtime_tree_is_secure "${NODE_RUNTIME_ROOT}/${TARGET_NODE_VERSION}" >/dev/null 2>&1; then
      echo "Hardlinkovaný Node.js soubor byl přijat." >&2
      exit 1
    fi
    rm "${NODE_RUNTIME_ROOT}/${TARGET_NODE_VERSION}/bin/node-hardlink"
    ln -s /etc/passwd "${NODE_RUNTIME_ROOT}/${TARGET_NODE_VERSION}/bin/external"
    if runtime_tree_is_secure "${NODE_RUNTIME_ROOT}/${TARGET_NODE_VERSION}" >/dev/null 2>&1; then
      echo "Externí symlink v Node.js runtime byl přijat." >&2
      exit 1
    fi
    rm "${NODE_RUNTIME_ROOT}/${TARGET_NODE_VERSION}/bin/external"
    mountpoint() { return 0; }
    if runtime_tree_is_secure "${NODE_RUNTIME_ROOT}/${TARGET_NODE_VERSION}" >/dev/null 2>&1; then
      echo "Mountpoint Node.js runtime byl přijat." >&2
      exit 1
    fi
    mountpoint() {
      if [[ "${!#}" == */bin ]]; then return 1; fi
      return 32
    }
    if install_node_runtime "${TARGET_NODE_VERSION}" >/dev/null 2>&1; then
      echo "Chyba kontroly vnořeného bodu připojení nezastavila instalaci." >&2
      exit 1
    fi
    unset -f mountpoint
  fi
  chmod 0775 "${NODE_RUNTIME_ROOT}/${TARGET_NODE_VERSION}"
  if node_runtime_is_available ${TARGET_NODE_VERSION} >/dev/null 2>&1; then
    echo "Zapisovatelný Node.js runtime byl přijat." >&2
    exit 1
  fi
  chmod 0755 "${NODE_RUNTIME_ROOT}/${TARGET_NODE_VERSION}"
  chmod 0775 "${NODE_RUNTIME_ROOT}/${TARGET_NODE_VERSION}/bin/node"
  if node_runtime_is_available ${TARGET_NODE_VERSION} >/dev/null 2>&1; then
    echo "Zapisovatelný Node.js binární soubor byl přijat." >&2
    exit 1
  fi
  chmod 0755 "${NODE_RUNTIME_ROOT}/${TARGET_NODE_VERSION}/bin/node"
  ln -s /etc/passwd "${NODE_RUNTIME_ROOT}/${TARGET_NODE_VERSION}/bin/escape"
  if runtime_tree_is_secure "${NODE_RUNTIME_ROOT}" >/dev/null 2>&1; then
    echo "Symlink z runtime stromu mířící mimo strom byl přijat." >&2
    exit 1
  fi
  rm "${NODE_RUNTIME_ROOT}/${TARGET_NODE_VERSION}/bin/escape"
  ln -s missing-target "${NODE_RUNTIME_ROOT}/${TARGET_NODE_VERSION}/bin/broken"
  if runtime_tree_is_secure "${NODE_RUNTIME_ROOT}" >/dev/null 2>&1; then
    echo "Neplatný symlink v runtime stromu byl přijat." >&2
    exit 1
  fi
  rm "${NODE_RUNTIME_ROOT}/${TARGET_NODE_VERSION}/bin/broken"
  find() { printf '0\t755\td\t%s' "${NODE_RUNTIME_ROOT}"; }
  if runtime_tree_is_secure "${NODE_RUNTIME_ROOT}" >/dev/null 2>&1; then
    echo "Neúplný výstup find v runtime kontrole byl přijat." >&2
    exit 1
  fi
  find() { printf '0\t755\td\t%s\0' "${NODE_RUNTIME_ROOT}"; return 1; }
  if runtime_tree_is_secure "${NODE_RUNTIME_ROOT}" >/dev/null 2>&1; then
    echo "Chyba průchodu find v runtime kontrole byla ignorována." >&2
    exit 1
  fi
  unset -f find
  find() {
    command find -P "${2}" -printf "${FIND_TEST_OWNER}\t%m\t%y\t%D\t%n\t%p\0"
  }
  FIND_TEST_OWNER=65534
  if runtime_tree_is_secure "${NODE_RUNTIME_ROOT}" >/dev/null 2>&1; then
    echo "Runtime soubor s neočekávaným vlastníkem byl přijat." >&2
    exit 1
  fi
  FIND_TEST_OWNER=0
  install_node_runtime ${TARGET_NODE_VERSION}
  [[ "${CURL_CALLS}" -eq 6 ]]
  install_node_runtime ${TARGET_NODE_VERSION}
  [[ "${CURL_CALLS}" -eq 6 ]]
  mkdir -p "${TEMP_DIR}/runtime-release"
  printf '%s\n' "${TARGET_NODE_VERSION}" > "${TEMP_DIR}/runtime-release/${RUNTIME_VERSION_FILE}"
  CURRENT_RELEASE_LINK="${TEMP_DIR}/runtime-current"
  ln -s "${TEMP_DIR}/runtime-release" "${CURRENT_RELEASE_LINK}"
  mkdir -p "${TEMP_DIR}/system-node24"
  printf '#!/bin/sh\nprintf "v24.24.0\\n"\n' > "${TEMP_DIR}/system-node24/node"
  chmod 0755 "${TEMP_DIR}/system-node24/node"
  PATH="${TEMP_DIR}/system-node24:${PATH}"
  [[ "$(node --version)" == v24.24.0 ]]
  select_node_runtime
  [[ "${NODE_VERSION}" == ${TARGET_NODE_VERSION} ]]
  [[ "${PATH}" == "${NODE_RUNTIME_ROOT}/${TARGET_NODE_VERSION}/bin:"* ]]
  [[ "$(node --version)" == v${TARGET_NODE_VERSION} ]]
  check_node_runtime

  CURRENT_RELEASE_LINK="${TEMP_DIR}/legacy-current"
  mkdir -p "${TEMP_DIR}/legacy-release"
  ln -s "${TEMP_DIR}/legacy-release" "${CURRENT_RELEASE_LINK}"
  legacy_path="${PATH}"
  select_node_runtime
  [[ "${NODE_VERSION}" == ${TARGET_NODE_VERSION} && "${PATH}" == "${NODE_RUNTIME_ROOT}/${TARGET_NODE_VERSION}/bin:${legacy_path}" ]]

  rm -rf "${NODE_RUNTIME_ROOT}/${TARGET_NODE_VERSION}"
  rm -rf "${RELEASES_DIR}"
  DOWNLOAD_FAIL=1
  CURL_CALLS=0
  if install_node_runtime ${TARGET_NODE_VERSION} >/dev/null 2>&1; then
    echo "Nedostupná Node.js distribuce byla přijata." >&2
    exit 1
  fi
  [[ ! -e "${NODE_RUNTIME_ROOT}/${TARGET_NODE_VERSION}" && "${CURL_CALLS}" -eq 1 ]]
  [[ -d "${RELEASES_DIR}" ]]
  DOWNLOAD_FAIL=0

  GPG_FAIL=1
  CURL_CALLS=0
  if install_node_runtime ${TARGET_NODE_VERSION} >/dev/null 2>&1; then
    echo "Neplatný podpis Node.js distribuce byl přijat." >&2
    exit 1
  fi
  [[ ! -e "${NODE_RUNTIME_ROOT}/${TARGET_NODE_VERSION}" && "${CURL_CALLS}" -eq 3 ]]

  GPG_FAIL=0
  GPG_FINGERPRINT="FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF"
  if install_node_runtime ${TARGET_NODE_VERSION} >/dev/null 2>&1; then
    echo "Podpis neautorizovaným Node.js releaserem byl přijat." >&2
    exit 1
  fi
  [[ ! -e "${NODE_RUNTIME_ROOT}/${TARGET_NODE_VERSION}" ]]
  GPG_FINGERPRINT="890C08DB8579162FEE0DF9DB8BEAB4DFCF555EF4"

  CHECKSUM_FAIL=1
  if install_node_runtime ${TARGET_NODE_VERSION} >/dev/null 2>&1; then
    echo "Neplatný SHA-256 Node.js distribuce byl přijat." >&2
    exit 1
  fi
  [[ ! -e "${NODE_RUNTIME_ROOT}/${TARGET_NODE_VERSION}" ]]

  CHECKSUM_FAIL=0
  sudo() {
    test_sudo "$@" || return 1
    if [[ "$1" == tar ]]; then
      chmod 0775 "${!#}/bin/node"
    fi
  }
  if install_node_runtime ${TARGET_NODE_VERSION} >/dev/null 2>&1; then
    echo "Neplatný staging Node.js byl přijat." >&2
    exit 1
  fi
  [[ ! -e "${NODE_RUNTIME_ROOT}/${TARGET_NODE_VERSION}" && ! -e "${NODE_RUNTIME_ROOT}/.${TARGET_NODE_VERSION}.install.$$" ]]

  sudo() {
    [[ "$1" != tar ]] || return 1
    test_sudo "$@"
  }
  if install_node_runtime ${TARGET_NODE_VERSION} >/dev/null 2>&1; then
    echo "Selhání extrakce Node.js distribuce bylo ignorováno." >&2
    exit 1
  fi
  [[ ! -e "${NODE_RUNTIME_ROOT}/${TARGET_NODE_VERSION}" ]]
)

# Integrační regrese používá skutečné UID/GID 1001 a ostrou runtime_tree_is_secure.
(
  NODE_RUNTIME_ROOT="${TEMP_DIR}/uid-runtime/nodejs"
  RELEASES_DIR="${TEMP_DIR}/uid-runtime-releases"
  archive_root="$(node_runtime_archive_root)"
  mkdir -p "${RELEASES_DIR}" "${TEMP_DIR}/uid-fixture/node-v${TARGET_NODE_VERSION}-linux-x64/bin" "${TEMP_DIR}/uid-fixture/node-v${TARGET_NODE_VERSION}-linux-x64/lib/node_modules/npm/bin"
  printf '#!/bin/sh\ncase "$1" in --version) printf "v%s\\n" ;; *) exit 1 ;; esac\n' "${TARGET_NODE_VERSION}" > "${TEMP_DIR}/uid-fixture/node-v${TARGET_NODE_VERSION}-linux-x64/bin/node"
  printf '#!/bin/sh\nprintf "11.21.3\\n"\n' > "${TEMP_DIR}/uid-fixture/node-v${TARGET_NODE_VERSION}-linux-x64/lib/node_modules/npm/bin/npm-cli.js"
  ln -s ../lib/node_modules/npm/bin/npm-cli.js "${TEMP_DIR}/uid-fixture/node-v${TARGET_NODE_VERSION}-linux-x64/bin/npm"
  ln -s npm "${TEMP_DIR}/uid-fixture/node-v${TARGET_NODE_VERSION}-linux-x64/bin/npx"
  find "${TEMP_DIR}/uid-fixture" -type d -exec chmod 0755 {} +
  chmod 0755 "${TEMP_DIR}/uid-fixture/node-v${TARGET_NODE_VERSION}-linux-x64/bin/node" "${TEMP_DIR}/uid-fixture/node-v${TARGET_NODE_VERSION}-linux-x64/lib/node_modules/npm/bin/npm-cli.js"
  tar --owner=0 --group=0 -cJf "${TEMP_DIR}/uid-node.tar.xz" -C "${TEMP_DIR}/uid-fixture" node-v${TARGET_NODE_VERSION}-linux-x64
  archive_hash="$(sha256sum "${TEMP_DIR}/uid-node.tar.xz" | cut -d' ' -f1)"
  printf "%s  node-v${TARGET_NODE_VERSION}-linux-x64.tar.xz\n" "${archive_hash}" > "${TEMP_DIR}/uid-checksums"
  CURL_CALLS=0
  curl() {
    local url="" output="" index next
    for ((index = 1; index <= $#; index++)); do
      case "${!index}" in
        https://*) url="${!index}" ;;
        --output) next=$((index + 1)); output="${!next}" ;;
      esac
    done
    CURL_CALLS=$((CURL_CALLS + 1))
    [[ "${url}" == *node-v${TARGET_NODE_VERSION}-linux-x64.tar.xz ]] && { cp "${TEMP_DIR}/uid-node.tar.xz" "${output}"; return 0; }
    [[ "${url}" == *SHASUMS256.txt.asc || "${url}" == *pubring.kbx ]] && { : > "${output}"; return 0; }
    return 1
  }
  gpgv() {
    local output="" index
    for ((index = 1; index <= $#; index++)); do
      if [[ "${!index}" == --output ]]; then index=$((index + 1)); output="${!index}"; fi
    done
    cp "${TEMP_DIR}/uid-checksums" "${output}"
    printf '[GNUPG:] VALIDSIG %s 2026-12-17 1797527458 0 4 0 1 8 01 %s\n' "${NODE_26_RELEASE_KEY_FINGERPRINT}" "${NODE_26_RELEASE_KEY_FINGERPRINT}"
  }
  uname() { [[ "$1" == -s ]] && printf 'Linux\n' || printf 'x86_64\n'; }
  sudo() {
    if [[ "$(id -u)" == 0 ]]; then "$@"; else command sudo -n "$@"; fi
  }
  trap 'sudo rm -rf -- "${TEMP_DIR:?}/uid-runtime"' EXIT
  # Při umask 0027 musí i neprivilegovaný runner projít všemi úrovněmi.
  sudo install -d -o root -g root -m 0755 \
    "${TEMP_DIR}/uid-runtime" "${NODE_RUNTIME_ROOT}" \
    "${NODE_RUNTIME_ROOT}/${TARGET_NODE_VERSION}" "${NODE_RUNTIME_ROOT}/${TARGET_NODE_VERSION}/bin"
  printf 'stará instalace UID 1001\n' > "${TEMP_DIR}/uid-original-owner"
  sudo install -o 1001 -g 1001 -m 0644 "${TEMP_DIR}/uid-original-owner" "${NODE_RUNTIME_ROOT}/${TARGET_NODE_VERSION}/original-owner"
  [[ "$(sudo stat -c '%u:%g' "${NODE_RUNTIME_ROOT}/${TARGET_NODE_VERSION}/original-owner")" == 1001:1001 ]]

  if ! install_node_runtime ${TARGET_NODE_VERSION} >"${TEMP_DIR}/uid-install.log" 2>&1; then
    cat "${TEMP_DIR}/uid-install.log" >&2
    echo "Instalace runtime v regresi UID/GID 1001 selhala." >&2
    exit 1
  fi
  [[ "$(node_runtime_is_available ${TARGET_NODE_VERSION}; echo $?)" == 0 ]]
  [[ "${CURL_CALLS}" -eq 3 ]]
  legacy_count="$(find "${archive_root}" -maxdepth 1 -type d -name ".${TARGET_NODE_VERSION}.legacy.*" | wc -l)"
  [[ "${legacy_count}" -eq 1 ]]
  legacy_file="$(sudo find "${archive_root}" -maxdepth 2 -name original-owner -print -quit)"
  [[ "$(sudo stat -c '%u:%g' "${legacy_file}")" == 1001:1001 ]]
  [[ -f "${NODE_RUNTIME_ROOT}/${TARGET_NODE_VERSION}/bin/node" ]]

  active_node_hash="$(sha256sum "${NODE_RUNTIME_ROOT}/${TARGET_NODE_VERSION}/bin/node" | cut -d' ' -f1)"
  install_node_runtime ${TARGET_NODE_VERSION}
  [[ "${CURL_CALLS}" -eq 3 ]]
  [[ "$(sha256sum "${NODE_RUNTIME_ROOT}/${TARGET_NODE_VERSION}/bin/node" | cut -d' ' -f1)" == "${active_node_hash}" ]]

  # Simulace produkčního stavu po přerušeném releasu: nevalidní UID 1001 .legacy.* zůstává zachováno.
  sudo install -d -o root -g root -m 0755 "${NODE_RUNTIME_ROOT}/.${TARGET_NODE_VERSION}.legacy.previous" "${NODE_RUNTIME_ROOT}/.${TARGET_NODE_VERSION}.legacy.previous/bin"
  printf 'zachovat předchozí legacy obsah\n' > "${TEMP_DIR}/uid-legacy-marker"
  sudo install -o 1001 -g 1001 -m 0644 "${TEMP_DIR}/uid-legacy-marker" "${NODE_RUNTIME_ROOT}/.${TARGET_NODE_VERSION}.legacy.previous/bin/marker"
  sudo chown -R 1001:1001 "${NODE_RUNTIME_ROOT}/.${TARGET_NODE_VERSION}.legacy.previous"
  legacy_marker_hash="$(sha256sum "${NODE_RUNTIME_ROOT}/.${TARGET_NODE_VERSION}.legacy.previous/bin/marker" | cut -d' ' -f1)"
  install_node_runtime ${TARGET_NODE_VERSION}
  [[ "${CURL_CALLS}" -eq 3 ]]
  [[ "$(sha256sum "${NODE_RUNTIME_ROOT}/${TARGET_NODE_VERSION}/bin/node" | cut -d' ' -f1)" == "${active_node_hash}" ]]
  [[ "$(sha256sum "${NODE_RUNTIME_ROOT}/.${TARGET_NODE_VERSION}.legacy.previous/bin/marker" | cut -d' ' -f1)" == "${legacy_marker_hash}" ]]
)

# Instalační recovery musí fungovat i pro tar warningy s úspěšným exit kódem.
for install_scenario in clean recover-warning recover-error repeated-warning unrelated-error retry-error; do
  (
    RELEASES_DIR="${TEMP_DIR}/npm-${install_scenario}"
    mkdir -p "${RELEASES_DIR}"
    sudo() {
      [[ "$1" == install ]] || return 1
      shift
      local -a install_args=()
      while [[ $# -gt 0 ]]; do
        case "$1" in
          -o|-g) shift 2 ;;
          *) install_args+=("$1"); shift ;;
        esac
      done
      command install "${install_args[@]}"
    }
    npm() {
      printf '%s\n' "$*" >> "${RELEASES_DIR}/calls"
      local attempt
      attempt="$(wc -l < "${RELEASES_DIR}/calls")"
      [[ "$1" == ci && "$2" == --include=dev ]] || return 99
      if [[ "${attempt}" -eq 2 ]]; then
        [[ "$3" == --cache && "$4" == "${RELEASES_DIR}"/.npm-ci-logs/.npm-ci.*/cache && "$5" == --prefer-online ]] || return 99
        [[ -d "$(dirname "$4")" ]] || return 99
      fi
      case "${install_scenario}:${attempt}" in
        clean:1|recover-warning:2|recover-error:2) echo 'added packages'; return 0 ;;
        unrelated-error:1|retry-error:2) echo 'npm error EACCES'; return 7 ;;
        *)
          echo 'npm warn tar TAR_ENTRY_ERROR ENOENT: no such file or directory'
          [[ "${install_scenario}" != recover-error ]] || return 8
          return 0
          ;;
      esac
    }
    install_status=0
    install_release_dependencies || install_status=$?
    case "${install_scenario}" in
      clean|recover-warning|recover-error)
        [[ "${install_status}" -eq 0 ]]
        [[ -z "$(find "${RELEASES_DIR}" -maxdepth 1 -name '.npm-ci.*' -print)" ]]
        ;;
      *)
        [[ "${install_status}" -ne 0 ]]
        log_file="$(find "${RELEASES_DIR}" -name attempt-1.log -print)"
        [[ -f "${log_file}" ]]
        if [[ "${install_scenario}" != unrelated-error ]]; then
          [[ -f "$(dirname "${log_file}")/attempt-2.log" ]]
        fi
        if [[ "${install_scenario}" == unrelated-error || "${install_scenario}" == retry-error ]]; then
          [[ "${install_status}" -eq 7 ]]
        fi
        ;;
    esac
    expected_calls=2
    if [[ "${install_scenario}" == clean || "${install_scenario}" == unrelated-error ]]; then
      expected_calls=1
    fi
    [[ "$(wc -l < "${RELEASES_DIR}/calls")" -eq "${expected_calls}" ]]
  )
done

# Příprava logovacího adresáře a tee jsou samostatné chyby od npm ci.
(
  RELEASES_DIR="${TEMP_DIR}/npm-log-preparation-failure"
  mkdir -p "${RELEASES_DIR}"
  sudo() { return 1; }
  npm() { echo "npm nemělo být spuštěno"; return 0; }
  if install_release_dependencies >"${TEMP_DIR}/npm-log-preparation-failure.out" 2>&1; then
    echo "Selhání přípravy logů npm ci bylo ignorováno." >&2
    exit 1
  fi
  grep -Fq 'Nelze bezpečně připravit soukromý adresář logů npm ci' "${TEMP_DIR}/npm-log-preparation-failure.out"
  ! grep -Fq 'npm nemělo být spuštěno' "${TEMP_DIR}/npm-log-preparation-failure.out"
)
(
  RELEASES_DIR="${TEMP_DIR}/npm-tee-failure"
  mkdir -p "${RELEASES_DIR}"
  sudo() {
    [[ "$1" == install ]] || return 1
    shift
    local -a install_args=()
    while [[ $# -gt 0 ]]; do
      case "$1" in
        -o|-g) shift 2 ;;
        *) install_args+=("$1"); shift ;;
      esac
    done
    command install "${install_args[@]}"
  }
  npm() { echo 'npm ci success'; return 0; }
  tee() { cat >/dev/null; return 5; }
  if install_release_dependencies >"${TEMP_DIR}/npm-tee-failure.out" 2>&1; then
    echo "Selhání tee npm ci bylo ignorováno." >&2
    exit 1
  fi
  grep -Fq 'tee selhalo s návratovým kódem 5' "${TEMP_DIR}/npm-tee-failure.out"
  ! grep -Fq 'Instalace závislostí selhala' "${TEMP_DIR}/npm-tee-failure.out"
)

# Reálný git worktree a logovací adresář pod vlastními UID/GID (root i nobody,
# pokud test běží jako root). Pouze npm je deterministický příkaz.
workspace_test_script="${TEMP_DIR}/npm-workspace-test.sh"
cat >"${workspace_test_script}" <<'WORKSPACE_TEST'
set -euo pipefail
source "$1/deploy/release.sh"
REPO_DIR="$2"
RELEASES_DIR="$REPO_DIR/releases"
mkdir -p "$RELEASES_DIR"
create_release_workspace
[[ -f "$RELEASE_BUILD_DIR/.env" && -f "$RELEASE_BUILD_DIR/package.json" ]]
cd "$RELEASE_BUILD_DIR"
sudo() {
  if [[ "$1" == install ]]; then
    shift
    local -a args=()
    while (($#)); do
      case "$1" in -o|-g) shift 2 ;; *) args+=("$1"); shift ;; esac
    done
    command install "${args[@]}"
  else
    "$@"
  fi
}
npm() { printf 'npm fixture uid=%s gid=%s\n' "$(id -u)" "$(id -g)"; return 7; }
if install_release_dependencies; then
  echo 'npm chyba byla neočekávaně úspěšná.' >&2
  exit 1
fi
log_dir="$(find "$RELEASES_DIR/.npm-ci-logs" -mindepth 1 -maxdepth 1 -type d -name '.npm-ci.*' -print -quit)"
[[ -n "$log_dir" && -s "$log_dir/attempt-1.log" ]]
grep -Fxq "npm fixture uid=$(id -u) gid=$(id -g)" "$log_dir/attempt-1.log"
[[ "$(stat -c '%u:%g:%a' "$RELEASES_DIR/.npm-ci-logs")" == "$(id -u):$(id -g):700" ]]
staging="$RELEASE_BUILD_DIR"
cleanup_release_workspace
[[ ! -e "$staging" ]]
WORKSPACE_TEST
chmod 0755 "${TEMP_DIR}"
chmod 0644 "${workspace_test_script}"

workspace_users=("$(id -u):$(id -g)")
if [[ "$(id -u)" == 0 ]] && command -v runuser >/dev/null 2>&1 && id nobody >/dev/null 2>&1; then
  workspace_users+=(nobody)
fi
for workspace_user in "${workspace_users[@]}"; do
  fixture="${TEMP_DIR}/npm-workspace-${workspace_user/:/_}"
  mkdir -p "$fixture/deploy"
  git -C "$fixture" init --quiet
  git -C "$fixture" config user.email 'release-test@example.test'
  git -C "$fixture" config user.name 'Release test'
  cp "${SCRIPT_DIR}/release.sh" "${fixture}/deploy/release.sh"
  cp "${SCRIPT_DIR}/build-cache.sh" "${fixture}/deploy/build-cache.sh"
  printf '{"name":"workspace-log-test","private":true}\n' >"${fixture}/package.json"
  printf 'KEY=test\n' >"${fixture}/.env"
  git -C "$fixture" add deploy package.json .env
  git -C "$fixture" commit --quiet -m 'Test workspace'
  if [[ "$workspace_user" == nobody ]]; then
    chown -R nobody:nogroup "$fixture"
    runuser -u nobody -- bash "$workspace_test_script" "${SCRIPT_DIR}/.." "$fixture"
  else
    bash "$workspace_test_script" "${SCRIPT_DIR}/.." "$fixture"
  fi
done

archive_repo="${TEMP_DIR}/archive-repo"
archive_releases_dir="${archive_repo}/releases"
mkdir -p "${archive_repo}"
git -C "${archive_repo}" init --quiet
git -C "${archive_repo}" config user.email 'release-test@example.test'
git -C "${archive_repo}" config user.name 'Release test'
printf 'commitnuty obsah\n' > "${archive_repo}/artifact.txt"
printf 'TEST_ENV=1\n' > "${archive_repo}/.env"
git -C "${archive_repo}" add artifact.txt
git -C "${archive_repo}" commit --quiet -m 'Počáteční artefakt'
printf 'necommitnuty obsah\n' > "${archive_repo}/artifact.txt"
printf 'lokalni soubor\n' > "${archive_repo}/untracked.txt"
[[ -n "$(git -C "${archive_repo}" status --porcelain)" ]]

saved_repo_dir="${REPO_DIR}"
saved_releases_dir="${RELEASES_DIR}"
REPO_DIR="${archive_repo}"
RELEASES_DIR="${archive_releases_dir}"
if ensure_clean_worktree; then
  echo "Dirty working tree nebyl odmítnut." >&2
  exit 1
fi
RELEASE_BUILD_DIR=""
create_release_workspace
[[ "$(<"${RELEASE_BUILD_DIR}/artifact.txt")" == 'commitnuty obsah' ]]
[[ ! -e "${RELEASE_BUILD_DIR}/untracked.txt" ]]
cleanup_release_workspace

RELEASE_BUILD_DIR=""
create_release_workspace
finalized_release_dir="${RELEASES_DIR}/finalized-test"
finalize_release_workspace "${finalized_release_dir}"
[[ -d "${finalized_release_dir}" ]]
[[ ! -e "${finalized_release_dir}/.git" ]]
! git -C "${archive_repo}" worktree list --porcelain | grep -Fq "worktree ${finalized_release_dir}"
find -P "${finalized_release_dir}" -depth -delete
git -C "${archive_repo}" worktree prune
RELEASE_BUILD_DIR=""

# Cache má metadata, integritu, atomické publikování a přenáší jen kompilaci.
(
  cd "${archive_repo}"
  PPSTUDIO_BUILD_CACHE_ENV_ID=dev
  export PPSTUDIO_BUILD_CACHE_ENV_ID
  printf '{}\n' > package-lock.json
  printf 'export default {};\n' > next.config.ts
  mkdir -p src/config
  printf 'export const cacheInput = "one";\n' > src/config/security-headers.ts
  NEXT_DEPLOYMENT_ID=deployment-one
  compute_build_cache_key
  deployment_one_key="${BUILD_CACHE_KEY}"
  NEXT_DEPLOYMENT_ID=deployment-two
  compute_build_cache_key
  [[ "${BUILD_CACHE_KEY}" == "${deployment_one_key}" ]]
  NEXT_DEPLOYMENT_ID=test-release
  restore_build_cache
  [[ ! -e .next/cache ]]
  mkdir -p .next/cache/{turbopack,swc,fetch-cache}
  printf 'compiled\n' > .next/cache/turbopack/artifact
  printf 'swc\n' > .next/cache/swc/artifact
  printf 'runtime data\n' > .next/cache/fetch-cache/private
  save_build_cache
  cache_root="${RELEASES_DIR}/.build-cache"
  [[ -L "${cache_root}/current" ]]
  first_generation="$(readlink -f "${cache_root}/current")"
  [[ -f "${first_generation}/metadata.json" ]]
  [[ ! -e "${first_generation}/fetch-cache" ]]
  grep -Fq '"environment":"dev"' "${first_generation}/metadata.json"
  mkdir "${archive_repo}/second-staging"
  cp package-lock.json next.config.ts .env "${archive_repo}/second-staging/"
  cp -R src "${archive_repo}/second-staging/"
  cd "${archive_repo}/second-staging"
  restore_build_cache
  [[ "$(<.next/cache/turbopack/artifact)" == compiled ]]
  [[ "$(<.next/cache/swc/artifact)" == swc ]]
  [[ ! -e .next/cache/fetch-cache ]]
  rm -rf .next
  printf 'TEST_ENV=2\n' > .env
  restore_build_cache
  [[ ! -e .next/cache ]]
  cp "${archive_repo}/.env" .env
  printf 'export const cacheInput = "two";\n' > src/config/security-headers.ts
  restore_build_cache
  [[ ! -e .next/cache ]]
  printf 'export const cacheInput = "one";\n' > src/config/security-headers.ts
  printf '{"changed":true}\n' > package-lock.json
  restore_build_cache
  [[ ! -e .next/cache ]]
  cp "${archive_repo}/package-lock.json" package-lock.json
  printf 'export default { experimental: {} };\n' > next.config.ts
  restore_build_cache
  [[ ! -e .next/cache ]]
  cp "${archive_repo}/next.config.ts" next.config.ts
  unlink "${first_generation}/metadata.json"
  restore_build_cache
  [[ ! -e .next/cache ]]
  mkdir -p .next/cache/turbopack
  printf 'replacement\n' > .next/cache/turbopack/artifact
  old_current="$(readlink -f "${cache_root}/current")"
  # Simulace přerušeného kopírování včetně typické chyby nedostatku místa.
  cp() { echo 'No space left on device' >&2; return 1; }
  if save_build_cache; then
    echo "Přerušené ukládání cache neočekávaně prošlo." >&2
    exit 1
  fi
  unset -f cp
  [[ "$(readlink -f "${cache_root}/current")" == "${old_current}" ]]
  [[ -e "${old_current}" ]]
  mkdir -p .next/cache/turbopack
  printf 'replacement\n' > .next/cache/turbopack/artifact
  save_build_cache
  [[ "$(readlink -f "${cache_root}/current")" != "${old_current}" ]]
  # Repeated saves within the same second and shell process must never collide.
  for cache_round in 1 2 3; do
    previous_generation="$(readlink -f "${cache_root}/current")"
    save_build_cache
    [[ "$(readlink -f "${cache_root}/current")" != "${previous_generation}" ]]
  done
  new_generation="$(readlink -f "${cache_root}/current")"
  printf 'unexpected\n' > "${new_generation}/turbopack/unexpected"
  rm -rf .next
  restore_build_cache
  [[ ! -e .next/cache ]]
  unlink "${new_generation}/turbopack/unexpected"
  BUILD_CACHE_FORMAT_VERSION=999
  rm -rf .next
  restore_build_cache
  [[ ! -e .next/cache ]]
  BUILD_CACHE_FORMAT_VERSION=2
  printf 'tampered\n' > "${new_generation}/turbopack/artifact"
  rm -rf .next
  restore_build_cache
  [[ ! -e .next/cache ]]
  PPSTUDIO_BUILD_CACHE_ENV_ID=other
  export PPSTUDIO_BUILD_CACHE_ENV_ID
  restore_build_cache
  [[ ! -e .next/cache ]]
  PPSTUDIO_BUILD_CACHE_ENV_ID=dev
  export PPSTUDIO_BUILD_CACHE_ENV_ID
  USE_BUILD_CACHE=1
  mkdir -p .next/cache
  ln -s /tmp .next/cache/turbopack
  if save_build_cache; then
    echo "Symlink v lokální cache byl neočekávaně přijat." >&2
    exit 1
  fi
  unlink .next/cache/turbopack
  rm -rf .next
  USE_BUILD_CACHE=0
  restore_build_cache
  [[ ! -e .next/cache ]]
  [[ "${PPSTUDIO_DISABLE_TURBOPACK_CACHE}" == 1 ]]
  mkdir -p .next/cache/turbopack
  printf 'disabled\n' > .next/cache/turbopack/artifact
  save_build_cache
  [[ "$(readlink -f "${cache_root}/current")" == "${new_generation}" ]]
  unset PPSTUDIO_DISABLE_TURBOPACK_CACHE
  PPSTUDIO_BUILD_CACHE_MAX_GENERATIONS=1
  USE_BUILD_CACHE=1
  rm -rf .next
  mkdir -p .next/cache/turbopack
  printf 'limited\n' > .next/cache/turbopack/artifact
  save_build_cache
  [[ "$(find -P "${cache_root}/generations" -mindepth 1 -maxdepth 1 -type d | wc -l)" -eq 1 ]]
  mv "${cache_root}/generations" "${cache_root}/generations-real"
  ln -s /tmp "${cache_root}/generations"
  if restore_build_cache; then
    echo "Symlink v adresáři generací byl neočekávaně přijat." >&2
    exit 1
  fi
  unlink "${cache_root}/generations"
  mv "${cache_root}/generations-real" "${cache_root}/generations"
)

# Recovery opakuje pouze prokazatelnou chybu cache a maximálně jednou.
(
  cd "${archive_repo}/second-staging"
  USE_BUILD_CACHE=1
  BUILD_CACHE_RESTORED=1
  BUILD_CACHE_RECOVERY_ATTEMPTED=0
  mkdir -p .next/cache/turbopack
  printf 'restored\n' > .next/cache/turbopack/artifact
  printf '0\n' > "${TEMP_DIR}/build-attempts"
  npm() {
    local attempts
    attempts=$(( $(<"${TEMP_DIR}/build-attempts") + 1 ))
    printf '%s\n' "${attempts}" > "${TEMP_DIR}/build-attempts"
    if [[ "${attempts}" -eq 1 ]]; then
      echo 'Failed to restore task data' >&2
      return 1
    fi
    return 0
  }
  run_build_with_cache_recovery
  [[ "$(<"${TEMP_DIR}/build-attempts")" -eq 2 ]]
  [[ ! -e .next/cache/turbopack ]]
  unset -f npm

  BUILD_CACHE_RESTORED=1
  BUILD_CACHE_RECOVERY_ATTEMPTED=0
  mkdir -p .next/cache/turbopack
  printf 'restored\n' > .next/cache/turbopack/artifact
  printf '0\n' > "${TEMP_DIR}/build-attempts"
  npm() {
    local attempts
    attempts=$(( $(<"${TEMP_DIR}/build-attempts") + 1 ))
    printf '%s\n' "${attempts}" > "${TEMP_DIR}/build-attempts"
    echo 'TypeScript compilation failed' >&2
    return 1
  }
  if run_build_with_cache_recovery; then
    echo "Běžná chyba kompilace byla neočekávaně opakována jako recovery." >&2
    exit 1
  fi
  [[ "$(<"${TEMP_DIR}/build-attempts")" -eq 1 ]]
  [[ -f .next/cache/turbopack/artifact ]]
  unset -f npm
)

# A cached Git seed must track the exact revision that produced each
# generation, even after several consecutive releases with source changes.
(
  chain_repo="${TEMP_DIR}/cache-commit-chain"
  mkdir -p "${chain_repo}"
  git -C "${chain_repo}" init --quiet
  git -C "${chain_repo}" config user.email 'cache-test@example.test'
  git -C "${chain_repo}" config user.name 'Cache test'
  printf 'version-1\n' > "${chain_repo}/source.txt"
  printf 'TEST_ENV=dev\n' > "${chain_repo}/.env"
  git -C "${chain_repo}" add source.txt
  git -C "${chain_repo}" commit --quiet -m 'Cache source 1'
  REPO_DIR="${chain_repo}"
  RELEASES_DIR="${chain_repo}/releases"
  PPSTUDIO_BUILD_CACHE_ENV_ID=dev
  export PPSTUDIO_BUILD_CACHE_ENV_ID

  # Cizí chybějící worktree nesmí cílená obnova seedu odregistrovat.
  other_worktree="${chain_repo}/other-worktree"
  git -C "${chain_repo}" worktree add --detach "${other_worktree}" HEAD >/dev/null
  safe_remove_cache_path "${other_worktree}" "${chain_repo}"

  for version in 1 2 3; do
    if (( version > 1 )); then
      printf 'version-%s\n' "${version}" > "${chain_repo}/source.txt"
      git -C "${chain_repo}" add source.txt
      git -C "${chain_repo}" commit --quiet -m "Cache source ${version}"
    fi
    if (( version == 2 )); then
      safe_remove_cache_path "$(build_cache_seed_worktree_root)" "${RELEASES_DIR}"
    fi
    create_release_workspace
    (
      cd "${RELEASE_BUILD_DIR}"
      [[ -f .git ]]
      restore_build_cache
      if (( version == 1 )); then
        [[ "${BUILD_CACHE_RESTORED}" -eq 0 ]]
      else
        [[ "${BUILD_CACHE_RESTORED}" -eq 1 ]]
        expected_seed_commit="$(git -C "${chain_repo}" rev-parse HEAD~1)"
        [[ "$(git -C "${RELEASES_DIR}/.build-cache-worktree" rev-parse HEAD)" == "${expected_seed_commit}" ]]
      fi

      if (( version == 3 )); then
        # A failed seeded worktree build may retry only with seed disabled.
        # Simulate the two builds and verify that the flag is scoped.
        mkdir -p .next/cache/turbopack
        printf 'corrupt\n' > .next/cache/turbopack/artifact
        attempts_file="${TEMP_DIR}/cache-seed-retry-attempts"
        printf '0\n' > "${attempts_file}"
        npm() {
          local attempts
          attempts=$(( $(<"${attempts_file}") + 1 ))
          printf '%s\n' "${attempts}" > "${attempts_file}"
          if (( attempts == 1 )); then
            [[ "${PPSTUDIO_DISABLE_TURBOPACK_CACHE:-0}" != 1 ]] || return 3
            echo 'Failed to restore task data' >&2
            return 1
          fi
          [[ "${PPSTUDIO_DISABLE_TURBOPACK_CACHE:-0}" == 1 ]]
        }
        run_build_with_cache_recovery
        unset -f npm
        [[ "$(<"${attempts_file}")" -eq 2 ]]
        [[ ! -e .next/cache/turbopack ]]
        [[ "${PPSTUDIO_DISABLE_TURBOPACK_CACHE:-0}" != 1 ]]
      fi

      mkdir -p .next/cache/turbopack
      printf 'version-%s\n' "${version}" > .next/cache/turbopack/artifact
      if (( version == 3 )); then
        safe_remove_cache_path "$(build_cache_seed_worktree_root)" "${RELEASES_DIR}"
      fi
      save_build_cache
    )
    current_commit="$(git -C "${chain_repo}" rev-parse HEAD)"
    seed_dir="${RELEASES_DIR}/.build-cache-worktree"
    [[ "$(git -C "${seed_dir}" rev-parse HEAD)" == "${current_commit}" ]]
    [[ "$(<"${seed_dir}/.next/cache/turbopack/artifact")" == "version-${version}" ]]
    cleanup_release_workspace
  done
  git -C "${chain_repo}" worktree list --porcelain | grep -Fxq "worktree ${other_worktree}"

  # Záměrně zamčený worktree se nesmí násilně přepsat ani při chybějící cestě.
  git -C "${chain_repo}" worktree lock "${seed_dir}"
  safe_remove_cache_path "${seed_dir}" "${RELEASES_DIR}"
  if ensure_build_cache_seed_worktree; then
    echo 'Obnova neočekávaně přepsala zamčený seed worktree.' >&2
    exit 1
  fi
  [[ ! -e "${seed_dir}" ]]
  git -C "${chain_repo}" worktree unlock "${seed_dir}"
  ensure_build_cache_seed_worktree
  [[ -f "${seed_dir}/.git" ]]
)
# Zámek sdílí i různé cesty přes symlink; po ukončení držitele se uvolní.
ln -s "${archive_repo}" "${TEMP_DIR}/archive-alias"
(
  acquire_release_lock
  if PPSTUDIO_REPO_DIR="${TEMP_DIR}/archive-alias" bash -c 'source "$1"; acquire_release_lock' _ "${SCRIPT_DIR}/release.sh"; then
    echo "Souběžný release nebyl odmítnut." >&2
    exit 1
  fi
)
(acquire_release_lock)
(
  REPO_DIR="${archive_repo}"
  acquire_release_lock
  exec {other_fd}<"${PPSTUDIO_RELEASE_LOCK_PATH}"
  if PPSTUDIO_RELEASE_LOCK_HELD=1 PPSTUDIO_RELEASE_LOCK_FD="${other_fd}" inherited_release_lock_is_held; then
    echo "Cizí deskriptor stejného souboru byl přijat jako držitel zámku." >&2
    exit 1
  fi
  exec {other_fd}<&-
  if PPSTUDIO_REPO_DIR="${REPO_DIR}" PPSTUDIO_RELEASE_LOCK_HELD=1 bash -c 'source "$1"; inherited_release_lock_is_held' _ "${SCRIPT_DIR}/release.sh"; then
    :
  else
    echo "Zděděný release descriptor nedržel ověřitelný flock." >&2
    exit 1
  fi
  if PPSTUDIO_RELEASE_LOCK_HELD=1 PPSTUDIO_RELEASE_LOCK_FD=99 PPSTUDIO_RELEASE_LOCK_PATH="${PPSTUDIO_RELEASE_LOCK_PATH}" bash -c 'source "$1"; inherited_release_lock_is_held' _ "${SCRIPT_DIR}/release.sh"; then
    echo "Samotný marker nebo cizí descriptor byl přijat jako držený flock." >&2
    exit 1
  fi
)
REPO_DIR="${saved_repo_dir}"
RELEASES_DIR="${saved_releases_dir}"

START_FAIL=""
CURL_FAIL=0
SUDO_RM_SEEN=0
WEB_ACTIVE=0
WORKER_ACTIVE=0
sudo() {
  if [[ "$1" == "rm" && "$2" == "-rf" ]]; then
    SUDO_RM_SEEN=1
  fi
  "$@"
}

RUNTIME_USER="$(id -un)"
RUNTIME_GROUP="$(id -gn)"
MEDIA_STORAGE_ROOT="${TEMP_DIR}/media"
SITE_SETTINGS_SNAPSHOT_PATH="${TEMP_DIR}/state/site-settings-snapshot.json"
touch "${REPO_DIR}/.env"
(
  sudo() { touch "${TEMP_DIR}/unexpected-sudo"; }
  MEDIA_STORAGE_ROOT=/etc
  if prepare_runtime_storage --validate-only >/dev/null 2>&1; then
    echo "Storage přijalo systémový adresář." >&2
    exit 1
  fi
  if prepare_runtime_release /etc >/dev/null 2>&1; then
    echo "Oprávnění release přijala systémový adresář." >&2
    exit 1
  fi
  [[ ! -e "${TEMP_DIR}/unexpected-sudo" ]]
)
MEDIA_STORAGE_ROOT="${REPO_DIR}"
if prepare_runtime_storage >/dev/null 2>&1; then
  echo "MEDIA_STORAGE_ROOT nesmí převzít checkout." >&2
  exit 1
fi
MEDIA_STORAGE_ROOT="${TEMP_DIR}"
if prepare_runtime_storage --validate-only >/dev/null 2>&1; then
  echo "Storage nesmí převzít nadřazený adresář checkoutu." >&2
  exit 1
fi
MEDIA_STORAGE_ROOT="${TEMP_DIR}/media"
prepare_runtime_storage --validate-only
[[ ! -e "${MEDIA_STORAGE_ROOT}" ]]
prepare_runtime_storage
[[ "$(stat -c '%a' "${MEDIA_STORAGE_ROOT}")" == "750" ]]
chmod 0644 "${RELEASES_DIR}/new/package.json"
prepare_runtime_release "${RELEASES_DIR}/new"
[[ "$(stat -c '%a' "${RELEASES_DIR}/new/package.json")" == "640" ]]

systemctl() {
  case "$1" in
    start)
      [[ "${START_FAIL}" != "$2" ]] || return 1
      if [[ "$2" == "${WEB_UNIT_NAME}" ]]; then
        WEB_ACTIVE=1
      elif [[ "$2" == "${WORKER_UNIT_NAME}" ]]; then
        WORKER_ACTIVE=1
      fi
      ;;
    stop)
      WEB_ACTIVE=0
      WORKER_ACTIVE=0
      ;;
    is-active)
      local unit_name="${*: -1}"
      if [[ "${unit_name}" == "${WEB_UNIT_NAME}" ]]; then
        [[ "${WEB_ACTIVE}" -eq 1 ]]
      else
        [[ "${WORKER_ACTIVE}" -eq 1 ]]
      fi
      ;;
    show)
      local unit_name="${*: -1}"
      if [[ "${unit_name}" == "${WEB_UNIT_NAME}" && "${WEB_ACTIVE}" -eq 1 ]] || [[ "${unit_name}" == "${WORKER_UNIT_NAME}" && "${WORKER_ACTIVE}" -eq 1 ]]; then
        printf 'active\n'
      else
        printf 'inactive\n'
      fi
      ;;
    daemon-reload|status) return 0 ;;
    *) return 0 ;;
  esac
}
curl() {
  local output_file=""
  local write_out=0
  local previous_argument=""
  local argument

  [[ "${CURL_FAIL}" -eq 0 ]] || return 1

  for argument in "$@"; do
    if [[ "${previous_argument}" == "--output" ]]; then
      output_file="${argument}"
    fi
    if [[ "${argument}" == "--write-out" ]]; then
      write_out=1
    fi
    previous_argument="${argument}"
  done

  if [[ "${*: -1}" == *"api/health"* ]]; then
    if [[ -n "${output_file}" ]]; then
      printf '{"status":"ok"}\n' > "${output_file}"
    else
      printf '{"status":"ok"}\n'
    fi
  else
    if [[ -n "${output_file}" ]]; then
      printf '<html>ok</html>\n' > "${output_file}"
    else
      printf '<html>ok</html>\n'
    fi
  fi

  if [[ "${write_out}" -eq 1 ]]; then
    printf '200'
  fi
}

assert_old_current() {
  [[ "$(readlink -f "${CURRENT_RELEASE_LINK}")" == "${RELEASES_DIR}/old" ]]
}

expect_rollback() {
  if activate_release "${RELEASES_DIR}/new"; then
    echo "Očekávaný rollback nenastal." >&2
    exit 1
  fi
  assert_old_current
}

# Selhání webu, workeru a health/smoke obnoví symlink, ale po migraci fail-closed
# nespustí starý runtime nad potenciálně nekompatibilním schématem.
START_FAIL="ppstudio-web"; expect_rollback
START_FAIL="ppstudio-email-worker"; expect_rollback
START_FAIL=""; CURL_FAIL=1; expect_rollback
[[ "${WEB_ACTIVE}" -eq 0 && "${WORKER_ACTIVE}" -eq 0 ]]

# Typecheck, bezpečný test i build musí předcházet zastavení runtime. Migrace
# smí následovat až po stopu + ověření writerů a před aktivací/startem.
bootstrap_command="$(node -p 'require("./package.json").scripts["voucher:templates:bootstrap"]')"
[[ "${bootstrap_command}" == *"node --conditions=react-server "* ]]
[[ "${bootstrap_command}" == *"--import tsx scripts/bootstrap-voucher-templates.ts"* ]]
[[ "${bootstrap_command}" != *"src/test/register-server-only.mjs"* ]]
ci_fixtures_command="$(node -p 'require("./package.json").scripts["ci:prepare-voucher-fixtures"]')"
[[ "${ci_fixtures_command}" == *"node --conditions=react-server "* ]]
[[ "${ci_fixtures_command}" == *"--import tsx scripts/prepare-ci-voucher-fixtures.ts"* ]]
[[ "${ci_fixtures_command}" != *"src/test/register-server-only.mjs"* ]]
grep -Fq 'npm run voucher:templates:bootstrap' "${SCRIPT_DIR}/release.sh"
typecheck_line="$(grep -n 'npm run typecheck' "${SCRIPT_DIR}/release.sh" | tail -1 | cut -d: -f1)"
test_line="$(grep -n 'npm run test:release' "${SCRIPT_DIR}/release.sh" | tail -1 | cut -d: -f1)"
build_line="$(grep -n 'npm run build' "${SCRIPT_DIR}/release.sh" | tail -1 | cut -d: -f1)"
runtime_select_line="$(grep -n 'run_timed_step "výběr a ověření Node.js runtime" select_node_runtime' "${SCRIPT_DIR}/release.sh" | cut -d: -f1)"
key_validation_line="$(grep -n '^  validate_server_actions_encryption_key$' "${SCRIPT_DIR}/release.sh" | cut -d: -f1)"
pull_line="$(grep -n 'run_timed_step "git pull" git pull --ff-only' "${SCRIPT_DIR}/release.sh" | cut -d: -f1)"
load_runtime_line="$(grep -n 'load_target_node_version || exit 1' "${SCRIPT_DIR}/release.sh" | cut -d: -f1)"
confirm_line="$(grep -n '^  confirm_or_exit$' "${SCRIPT_DIR}/release.sh" | cut -d: -f1)"
stop_line="$(grep -n 'run_timed_step "zastavení a ověření writerů" stop_release_writers' "${SCRIPT_DIR}/release.sh" | cut -d: -f1)"
migrate_line="$(grep -n 'npx prisma migrate deploy (writeři jsou ověřeně zastavení)' "${SCRIPT_DIR}/release.sh" | cut -d: -f1)"
bootstrap_line="$(grep -n 'run_timed_step "voucher template bootstrap" run_voucher_template_bootstrap' "${SCRIPT_DIR}/release.sh" | cut -d: -f1)"
activate_line="$(grep -n 'activate_release "\${release_dir}"' "${SCRIPT_DIR}/release.sh" | cut -d: -f1)"
activate_swap_line="$(grep -n 'set_release_link "\${CURRENT_RELEASE_LINK}" "\${release_dir}"' "${SCRIPT_DIR}/release.sh" | cut -d: -f1)"
activate_start_line="$(grep -n 'if start_release_services && wait_for_web_listener' "${SCRIPT_DIR}/release.sh" | cut -d: -f1)"
sync_line="$(grep -n 'run_timed_step "synchronizace systemd unitů"' "${SCRIPT_DIR}/release.sh" | cut -d: -f1)"
runtime_config_line="$(grep -n 'run_timed_step "aktivace systemd Node.js runtime"' "${SCRIPT_DIR}/release.sh" | cut -d: -f1)"
storage_line="$(grep -n 'run_timed_step "příprava runtime storage"' "${SCRIPT_DIR}/release.sh" | cut -d: -f1)"
permissions_line="$(grep -n 'run_timed_step "runtime oprávnění release"' "${SCRIPT_DIR}/release.sh" | cut -d: -f1)"
[[ "${build_line}" -lt "${permissions_line}" && "${permissions_line}" -lt "${stop_line}" ]]
[[ "${runtime_select_line}" -lt "${build_line}" && "${runtime_config_line}" -gt "${stop_line}" ]]
node_require_line="$(grep -n '^  require_cmd node$' "${SCRIPT_DIR}/release.sh" | cut -d: -f1)"
npm_require_line="$(grep -n '^  require_cmd npm$' "${SCRIPT_DIR}/release.sh" | cut -d: -f1)"
npx_require_line="$(grep -n '^  require_cmd npx$' "${SCRIPT_DIR}/release.sh" | cut -d: -f1)"
[[ "${pull_line}" -lt "${load_runtime_line}" && "${load_runtime_line}" -lt "${runtime_select_line}" ]]
[[ "${confirm_line}" -lt "${pull_line}" && "${runtime_select_line}" -lt "${node_require_line}" && "${node_require_line}" -lt "${npm_require_line}" && "${npm_require_line}" -lt "${npx_require_line}" ]]
[[ "${npx_require_line}" -lt "${key_validation_line}" ]]
grep -Fq 'run_timed_step "zápis verze Node.js release" write_runtime_version_file' "${SCRIPT_DIR}/release.sh"
grep -Fq 'Environment=PATH=${runtime_bin}:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin' "${SCRIPT_DIR}/release.sh"
grep -Fq 'ExecStart=/usr/bin/env npm run start' "${SCRIPT_DIR}/systemd/ppstudio-web.service"
grep -Fq 'ExecStart=/usr/bin/env npm run email:worker' "${SCRIPT_DIR}/systemd/ppstudio-email-worker.service"
  grep -Fq 'run_timed_step "build" run_build_with_cache_recovery' "${SCRIPT_DIR}/release.sh"
  grep -Fq 'npm --ignore-scripts run build' "${SCRIPT_DIR}/build-cache.sh"
[[ "${stop_line}" -lt "${sync_line}" && "${sync_line}" -lt "${storage_line}" && "${storage_line}" -lt "${migrate_line}" ]]
[[ "${typecheck_line}" -lt "${test_line}" && "${test_line}" -lt "${build_line}" && "${build_line}" -lt "${stop_line}" && "${stop_line}" -lt "${migrate_line}" && "${migrate_line}" -lt "${bootstrap_line}" && "${bootstrap_line}" -lt "${activate_line}" && "${activate_swap_line}" -lt "${activate_start_line}" ]]

# Runtime installation must remain unreachable if the lock is busy or the
# operator declines, even when the checkout's system PATH contains a Node.
for early_exit in lock-busy declined; do
  early_dir="${TEMP_DIR}/${early_exit}"
  mkdir -p "${early_dir}/repo/releases"
  touch "${early_dir}/repo/package.json"
  cp "${SCRIPT_DIR}/../.nvmrc" "${early_dir}/repo/.nvmrc"
  (
    source "${SCRIPT_DIR}/release.sh"
    REPO_DIR="${early_dir}/repo"
    RELEASES_DIR="${REPO_DIR}/releases"
    SKIP_PULL=1
    SKIP_CONFIRM=0
    require_cmd() { :; }
    inherited_release_lock_is_held() { return 1; }
    acquire_release_lock() { [[ "${early_exit}" != lock-busy ]]; }
    load_runtime_env() { :; }
    prepare_runtime_storage() { :; }
    validate_server_actions_encryption_key() { :; }
    ensure_clean_worktree() { :; }
    ensure_unit_installed() { :; }
    ensure_no_pm2_conflicts() { :; }
    validate_runtime_path() { :; }
    git() { [[ "$1" == rev-parse ]] && printf 'main\n' || printf 'same-script-hash\n'; }
    confirm_or_exit() { [[ "${early_exit}" != declined ]] || exit 1; }
    install_node_runtime() { touch "${early_dir}/runtime-installed"; }
    run_release
  ) >"${early_dir}/output" 2>&1 && {
    echo "Release neočekávaně pokračoval ve scénáři ${early_exit}." >&2
    exit 1
  }
  [[ ! -e "${early_dir}/runtime-installed" ]]
done

# The real server-action key validator must run under the selected runtime.
# This fixture's system PATH intentionally has no node/npm/npx; only the
# already-installed target runtime is available after select_node_runtime.
key_runtime_dir="${TEMP_DIR}/key-validation-runtime"
mkdir -p "${key_runtime_dir}/repo/releases" "${key_runtime_dir}/system-bin"
ln -s "$(command -v mkdir)" "${key_runtime_dir}/system-bin/mkdir"
ln -s "$(command -v readlink)" "${key_runtime_dir}/system-bin/readlink"
ln -s "$(command -v dirname)" "${key_runtime_dir}/system-bin/dirname"
ln -s "$(command -v touch)" "${key_runtime_dir}/system-bin/touch"
touch "${key_runtime_dir}/repo/package.json"
cp "${SCRIPT_DIR}/../.nvmrc" "${key_runtime_dir}/repo/.nvmrc"
SELECTED_RUNTIME_BIN="$(dirname "$(command -v node)")"
(
  source "${SCRIPT_DIR}/release.sh"
  REPO_DIR="${key_runtime_dir}/repo"
  RELEASES_DIR="${REPO_DIR}/releases"
  NODE_RUNTIME_ROOT="$(dirname "${SELECTED_RUNTIME_BIN}")"
  PATH="${key_runtime_dir}/system-bin"
  export PATH
  BRANCH=main
  SKIP_PULL=1
  NEXT_SERVER_ACTIONS_ENCRYPTION_KEY='MDEyMzQ1Njc4OWFiY2RlZg=='
  export NEXT_SERVER_ACTIONS_ENCRYPTION_KEY
  [[ -z "$(command -v node || true)" && -z "$(command -v npm || true)" && -z "$(command -v npx || true)" ]]
  require_cmd() {
    case "$1" in node|npm|npx) command -v "$1" >/dev/null ;; *) : ;; esac
  }
  inherited_release_lock_is_held() { return 1; }
  acquire_release_lock() { :; }
  load_runtime_env() { :; }
  prepare_runtime_storage() { :; }
  ensure_clean_worktree() { :; }
  ensure_unit_installed() { :; }
  ensure_no_pm2_conflicts() { :; }
  validate_runtime_path() { :; }
  confirm_or_exit() { :; }
  git() { [[ "$1" == rev-parse ]] && printf 'main\n'; }
  node_runtime_bin() { printf '%s' "${SELECTED_RUNTIME_BIN}"; }
  install_node_runtime() { [[ "$1" == "${TARGET_NODE_VERSION}" ]]; }
  sudo() { return 0; }
  run_timed_step() {
    local name="$1"
    shift
    if [[ "${name}" == "kontrola lokálních migrací" ]]; then
      touch "${key_runtime_dir}/key-validated"
      exit 0
    fi
    "$@"
  }
  run_release
) >"${key_runtime_dir}/output" 2>&1 || {
  cat "${key_runtime_dir}/output" >&2
  echo "Validace server-action klíče neproběhla pod zvoleným runtime bez systémového Node.js." >&2
  exit 1
}
[[ -f "${key_runtime_dir}/key-validated" ]]

# Bootstrap je fail-closed krok: jeho neúspěch nesmí pokračovat do aktivace.
ACTIVATE_CALLED=0
ACTIVATE_RELEASE_FUNCTION="$(declare -f activate_release)"
npm() {
  if [[ "$1" == "run" && "$2" == "voucher:templates:bootstrap" ]]; then
    return 1
  fi
  return 0
}
activate_release() {
  ACTIVATE_CALLED=1
}
if run_voucher_template_bootstrap; then
  echo "Selhání bootstrapu bylo neočekávaně ignorováno." >&2
  exit 1
fi
[[ "${ACTIVATE_CALLED}" -eq 0 ]]
# Produkční dotenv i zděděný shell flag nesmí zapnout DB integrační testy.
printf 'RUN_DB_INTEGRATION_TESTS=1\n' > "${TEMP_DIR}/test.env"
npm() {
  [[ "$1" == "run" && "$2" == "test:release" ]]
  node --env-file="${TEMP_DIR}/test.env" -e 'if (process.env.RUN_DB_INTEGRATION_TESTS !== "0") process.exit(1)'
}
RUN_DB_INTEGRATION_TESTS=1 run_release_tests
unset -f npm activate_release
eval "${ACTIVATE_RELEASE_FUNCTION}"

WEB_ACTIVE=1
WORKER_ACTIVE=1
stop_release_writers
[[ "${WEB_ACTIVE}" -eq 0 && "${WORKER_ACTIVE}" -eq 0 ]]

# Chyba dotazu ani přechodný/prázdný stav nesmí povolit migraci.
for state in active activating deactivating reloading unknown ''; do
  (
    systemctl() { printf '%s\n' "${state}"; }
    if assert_release_writers_stopped; then
      echo "Nepovolený stav prošel kontrolou: ${state}" >&2
      exit 1
    fi
  )
done
(
  systemctl() { return 1; }
  if assert_release_writers_stopped; then
    echo "Chyba systemctl prošla kontrolou." >&2
    exit 1
  fi
)

# Obnova unitů zachová původní soubor i symlink a odstraní nově instalovanou unitu.
(
  SYSTEMD_DIR="${TEMP_DIR}/systemd"
  mkdir -p "${SYSTEMD_DIR}"
  printf 'původní web\n' > "${SYSTEMD_DIR}/${WEB_UNIT_NAME}.service"
  ln -s /missing/vendor-worker.service "${SYSTEMD_DIR}/${WORKER_UNIT_NAME}.service"
  NODE_RUNTIME_ROOT="${TEMP_DIR}/rollback-nodejs"
  mkdir -p "${NODE_RUNTIME_ROOT}/24.24.0/bin" "${NODE_RUNTIME_ROOT}/${TARGET_NODE_VERSION}/bin"
  printf 'previous runtime\n' > "${NODE_RUNTIME_ROOT}/24.24.0/bin/runtime-sentinel"
  printf 'candidate runtime\n' > "${NODE_RUNTIME_ROOT}/${TARGET_NODE_VERSION}/bin/runtime-sentinel"
  mkdir -p "${SYSTEMD_DIR}/${WEB_UNIT_NAME}.service.d"
  printf '[Service]\nEnvironment=PATH=%s/24.24.0/bin:/usr/bin\n' "${NODE_RUNTIME_ROOT}" > "$(node_runtime_dropin_path "${WEB_UNIT_NAME}")"
  backup_systemd_units
  NODE_VERSION=${TARGET_NODE_VERSION}
  START_FAIL="${WEB_UNIT_NAME}"
  WEB_ACTIVE=0
  WORKER_ACTIVE=0
  systemctl() {
    case "$1" in
      daemon-reload) return 0 ;;
      show) printf 'inactive\n' ;;
      start) [[ "$2" != "${START_FAIL}" ]] ;;
      stop) WEB_ACTIVE=0; WORKER_ACTIVE=0 ;;
      *) return 0 ;;
    esac
  }
  sudo() { "$@"; }
  configure_systemd_node_runtime
  grep -Fq "PATH=${NODE_RUNTIME_ROOT}/${TARGET_NODE_VERSION}/bin:" "$(node_runtime_dropin_path "${WEB_UNIT_NAME}")"
  grep -Fq "PATH=${NODE_RUNTIME_ROOT}/${TARGET_NODE_VERSION}/bin:" "$(node_runtime_dropin_path "${WORKER_UNIT_NAME}")"
  [[ "$({ grep -E '^(NoNewPrivileges|PrivateTmp|ProtectHome|ProtectSystem|ProtectControlGroups|ProtectKernelModules|ProtectKernelTunables|RestrictSUIDSGID)=' "${SCRIPT_DIR}/systemd/ppstudio-web.service"; } | wc -l)" -eq 8 ]]
  if activate_release "${RELEASES_DIR}/new"; then
    echo "Selhání aktivace runtime nevyvolalo rollback." >&2
    exit 1
  fi
  [[ "$(readlink -f "${CURRENT_RELEASE_LINK}")" == "${RELEASES_DIR}/old" ]]
  [[ "${WEB_ACTIVE}" -eq 0 && "${WORKER_ACTIVE}" -eq 0 ]]
  rm "${SYSTEMD_DIR}/${WORKER_UNIT_NAME}.service"
  printf 'nový web\n' > "${SYSTEMD_DIR}/${WEB_UNIT_NAME}.service"
  touch "${SYSTEMD_DIR}/${WORKER_UNIT_NAME}.service"
  SYSTEMD_UNITS_CHANGED=1
  restore_systemd_units
  [[ "$(<"${SYSTEMD_DIR}/${WEB_UNIT_NAME}.service")" == 'původní web' ]]
  [[ "$(readlink "${SYSTEMD_DIR}/${WORKER_UNIT_NAME}.service")" == /missing/vendor-worker.service ]]
  [[ "$(<"$(node_runtime_dropin_path "${WEB_UNIT_NAME}")")" == $'[Service]\nEnvironment=PATH='"${NODE_RUNTIME_ROOT}"$'/24.24.0/bin:/usr/bin' ]]
  [[ -f "${NODE_RUNTIME_ROOT}/24.24.0/bin/runtime-sentinel" && "$(<"${NODE_RUNTIME_ROOT}/24.24.0/bin/runtime-sentinel")" == 'previous runtime' ]]
  [[ -f "${NODE_RUNTIME_ROOT}/${TARGET_NODE_VERSION}/bin/runtime-sentinel" && "$(<"${NODE_RUNTIME_ROOT}/${TARGET_NODE_VERSION}/bin/runtime-sentinel")" == 'candidate runtime' ]]
  [[ ! -e "$(node_runtime_dropin_path "${WORKER_UNIT_NAME}")" ]]
  rm -rf "${SYSTEMD_BACKUP_DIR}"
  rm "${SYSTEMD_DIR}/${WORKER_UNIT_NAME}.service"
  backup_systemd_units
  touch "${SYSTEMD_DIR}/${WORKER_UNIT_NAME}.service"
  restore_systemd_units
  [[ ! -e "${SYSTEMD_DIR}/${WORKER_UNIT_NAME}.service" ]]
  rm -rf "${SYSTEMD_BACKUP_DIR}"
)

# Hash nesmí ovlivnit ponechání nejnovější další verze.
(
  RELEASES_DIR="${TEMP_DIR}/retention"
  mkdir -p "${RELEASES_DIR}/ffffffffffff-20260101000000" "${RELEASES_DIR}/111111111111-20261013000000"
  RETAIN_RELEASES=1
  cleanup_old_releases
  [[ -d "${RELEASES_DIR}/111111111111-20261013000000" ]]
  [[ ! -e "${RELEASES_DIR}/ffffffffffff-20260101000000" ]]
  RETAIN_RELEASES=0
  sudo() { return 1; }
  if cleanup_old_releases; then
    echo "Selhání mazání nebylo propagováno." >&2
    exit 1
  fi
)

# Výchozí úklid nikdy nesmí smazat current/previous ani ponechat další release.
for release in \
  111111111111-20260101000000 \
  222222222222-20260102000000 \
  333333333333-20260103000000 \
  444444444444-20260104000000; do
  mkdir -p "${RELEASES_DIR}/${release}"
done
mkdir -p "${RELEASES_DIR}/333333333333-20260103000000/.next/cache/runtime-owned"
chmod 0700 "${RELEASES_DIR}/333333333333-20260103000000/.next/cache/runtime-owned"
set_release_link "${CURRENT_RELEASE_LINK}" "${RELEASES_DIR}/111111111111-20260101000000"
set_release_link "${PREVIOUS_RELEASE_LINK}" "${RELEASES_DIR}/222222222222-20260102000000"
RETAIN_RELEASES=0
cleanup_old_releases
[[ "${SUDO_RM_SEEN}" -eq 1 ]]
[[ -d "${RELEASES_DIR}/111111111111-20260101000000" ]]
[[ -d "${RELEASES_DIR}/222222222222-20260102000000" ]]
[[ ! -d "${RELEASES_DIR}/444444444444-20260104000000" ]]
[[ ! -d "${RELEASES_DIR}/333333333333-20260103000000" ]]

# Normalizace chrání aktivní a předchozí release i při symlink/relativní cestě.
ln -s "${RELEASES_DIR}" "${TEMP_DIR}/release-alias"
RELEASES_DIR="${TEMP_DIR}/release-alias"
cleanup_old_releases
[[ -d "${RELEASES_DIR}/111111111111-20260101000000" ]]
[[ -d "${RELEASES_DIR}/222222222222-20260102000000" ]]
RELEASES_DIR="$(realpath --relative-to="$PWD" "${RELEASES_DIR}")"
cleanup_old_releases
[[ -d "${RELEASES_DIR}/111111111111-20260101000000" ]]
[[ -d "${RELEASES_DIR}/222222222222-20260102000000" ]]

# Chyba po zahájení odstávky zastaví i částečně spuštěný nový runtime.
WEB_ACTIVE=1
WORKER_ACTIVE=1
RELEASE_WRITERS_STOPPED=1
RELEASE_BUILD_DIR=""
if (exit 7); then :; else
  if finish_release; then
    echo "Chyba release byla ztracena." >&2
    exit 1
  else
    [[ "$?" -eq 7 ]]
  fi
fi
[[ "${WEB_ACTIVE}" -eq 0 && "${WORKER_ACTIVE}" -eq 0 ]]

# Celý orchestrátor s nahrazenými kroky: žádné npm, DB ani systémové služby.
# Samostatný subshell + wait zachová errexit (volání v if by jej vypnulo).
for scenario in install-failure build-failure permissions-failure migration-failure activation-failure cleanup-failure; do
  scenario_dir="${TEMP_DIR}/${scenario}"
  mkdir -p "${scenario_dir}/repo/releases"
  touch "${scenario_dir}/repo/package.json"
  cp "${SCRIPT_DIR}/../.nvmrc" "${scenario_dir}/repo/.nvmrc"
  (
    source "${SCRIPT_DIR}/release.sh"
    RUNTIME_GROUP="$(id -gn)"
    REPO_DIR="${scenario_dir}/repo"
    RELEASES_DIR="${REPO_DIR}/releases"
    SKIP_PULL=1
    SKIP_CONFIRM=1
    RETAIN_RELEASES=0
    BRANCH=main
    for helper in require_cmd acquire_release_lock load_runtime_env prepare_runtime_storage validate_server_actions_encryption_key ensure_clean_worktree ensure_unit_installed ensure_no_pm2_conflicts check_root_permissions_hint; do
      eval "${helper}() { :; }"
    done
    git() { printf 'main\n'; }
    systemctl() { printf 'systemctl %s\n' "$*" >> "${scenario_dir}/steps"; }
    sudo() { "$@"; }
    npm() { echo 'npm warn tar TAR_ENTRY_ERROR ENOENT'; return 8; }
    restore_systemd_units() { printf 'restore\n' >> "${scenario_dir}/steps"; }
    cleanup_old_releases() { return 1; }
    run_timed_step() {
      local name="$1"
      printf '%s\n' "${name}" >> "${scenario_dir}/steps"
      case "${name}" in
        "příprava deployment environmentu") GIT_HASH=111111111111 ;;
        "vytvoření staging workspace")
          RELEASE_BUILD_DIR="${RELEASES_DIR}/.staging.test"
          mkdir -p "${RELEASE_BUILD_DIR}"
          ;;
        "finalizace release workspace") shift; "$@" ;;
        "npm ci")
          if [[ "${scenario}" == install-failure ]]; then
            shift; "$@"
          fi
          ;;
        build) [[ "${scenario}" != build-failure ]] ;;
        "runtime oprávnění release") [[ "${scenario}" != permissions-failure ]] ;;
        "Prisma migrate deploy") [[ "${scenario}" != migration-failure ]] ;;
        "aktivace release") [[ "${scenario}" != activation-failure ]] ;;
        *) return 0 ;;
      esac
    }
    run_release
  ) > "${scenario_dir}/output" 2>&1 &
  scenario_status=0
  wait "$!" || scenario_status=$?
  case "${scenario}" in
    install-failure|build-failure|permissions-failure)
      [[ "${scenario_status}" -ne 0 ]]
      ! grep -q 'synchronizace systemd\|zastavení a ověření\|Prisma migrate deploy' "${scenario_dir}/steps"
      if [[ "${scenario}" == install-failure ]]; then
        ! grep -q '^Prisma generate$\|^aktivace release$' "${scenario_dir}/steps"
        [[ ! -d "${scenario_dir}/repo/releases/.staging.test" ]]
        [[ "$(find "${scenario_dir}/repo/releases" -name 'attempt-*.log' | wc -l)" -eq 2 ]]
      fi
      ;;
      migration-failure|activation-failure)
      [[ "${scenario_status}" -ne 0 ]]
      grep -q '^restore$' "${scenario_dir}/steps"
      grep -q '^systemctl stop ' "${scenario_dir}/steps"
        if [[ "${scenario}" == migration-failure ]]; then
          grep -q '^Prisma migrate deploy$' "${scenario_dir}/steps"
          ! grep -q '^aktivace release$' "${scenario_dir}/steps"
        fi
      ;;
    cleanup-failure)
      [[ "${scenario_status}" -eq 0 ]]
      grep -q 'release je nasazený, ale úklid' "${scenario_dir}/output"
      ! grep -q '^restore$\|^systemctl stop ' "${scenario_dir}/steps"
      ;;
  esac
done

# Pull may update only .nvmrc. Runtime selection, build input, service runtime
# configuration and release metadata must all follow that post-pull version,
# regardless of a Node 24 binary earlier in the caller's PATH.
updated_runtime_dir="${TEMP_DIR}/updated-runtime"
mkdir -p "${updated_runtime_dir}/repo/releases" "${updated_runtime_dir}/system-node24" "${updated_runtime_dir}/selected-runtime"
touch "${updated_runtime_dir}/repo/package.json"
printf '26.15.1\n' > "${updated_runtime_dir}/repo/.nvmrc"
printf '#!/bin/sh\nprintf "v24.99.0\\n"\n' > "${updated_runtime_dir}/system-node24/node"
chmod 0755 "${updated_runtime_dir}/system-node24/node"
(
  source "${SCRIPT_DIR}/release.sh"
  REPO_DIR="${updated_runtime_dir}/repo"
  RELEASES_DIR="${REPO_DIR}/releases"
  NODE_RUNTIME_ROOT="${updated_runtime_dir}/nodejs"
  SYSTEMD_DIR="${updated_runtime_dir}/systemd"
  PATH="${updated_runtime_dir}/system-node24:${PATH}"
  export PATH
  BRANCH=main
  SKIP_PULL=0
  SKIP_CONFIRM=0
  RUNTIME_GROUP="$(id -gn)"
  require_cmd() {
    if [[ "$1" == node || "$1" == npm || "$1" == npx ]]; then
      [[ "$(node --version)" == v26.16.0 ]]
    fi
  }
  inherited_release_lock_is_held() { return 1; }
  acquire_release_lock() { :; }
  load_runtime_env() { :; }
  prepare_runtime_storage() { :; }
  validate_server_actions_encryption_key() { :; }
  ensure_clean_worktree() { :; }
  ensure_unit_installed() { :; }
  ensure_no_pm2_conflicts() { :; }
  validate_runtime_path() { :; }
  confirm_or_exit() { :; }
  git() {
    case "$1" in
      rev-parse) printf 'main\n' ;;
      hash-object) printf 'same-script-hash\n' ;;
      pull) printf '26.16.0\n' > "${REPO_DIR}/.nvmrc" ;;
      *) return 1 ;;
    esac
  }
  node_runtime_bin() { printf '%s/selected-runtime/bin' "${updated_runtime_dir}"; }
  install_node_runtime() {
    [[ "$1" == 26.16.0 ]]
    mkdir -p "${updated_runtime_dir}/selected-runtime/bin"
    printf '#!/bin/sh\ncase "$1" in --version) printf "v26.16.0\\n" ;; -p) printf "26\\n" ;; *) exit 1 ;; esac\n' > "${updated_runtime_dir}/selected-runtime/bin/node"
    printf '#!/bin/sh\nprintf "11.21.3\\n"\n' > "${updated_runtime_dir}/selected-runtime/bin/npm"
    printf '#!/bin/sh\nexit 0\n' > "${updated_runtime_dir}/selected-runtime/bin/npx"
    chmod 0755 "${updated_runtime_dir}/selected-runtime/bin/"{node,npm,npx}
  }
  prepare_deployment_env() { GIT_HASH=updated-runtime-test; }
  run_build_with_cache_recovery() { [[ "$(node --version)" == v26.16.0 ]]; }
  configure_systemd_node_runtime() {
    printf '%s %s\n' "${WEB_UNIT_NAME}" "$(node_runtime_bin "${NODE_VERSION}")" >> "${updated_runtime_dir}/service-runtimes"
    printf '%s %s\n' "${WORKER_UNIT_NAME}" "$(node_runtime_bin "${NODE_VERSION}")" >> "${updated_runtime_dir}/service-runtimes"
  }
  finalize_release_workspace() {
    local target="$1"
    mkdir -p "${target}/node_modules" "${target}/.next"
    cp "${RELEASE_BUILD_DIR}/${RUNTIME_VERSION_FILE}" "${target}/${RUNTIME_VERSION_FILE}"
  }
  activate_release() {
    local target="$1"
    [[ "$(<"${target}/${RUNTIME_VERSION_FILE}")" == 26.16.0 ]]
    [[ "$(wc -l < "${updated_runtime_dir}/service-runtimes")" -eq 2 ]]
    grep -Fxq "${WEB_UNIT_NAME} ${updated_runtime_dir}/selected-runtime/bin" "${updated_runtime_dir}/service-runtimes"
    grep -Fxq "${WORKER_UNIT_NAME} ${updated_runtime_dir}/selected-runtime/bin" "${updated_runtime_dir}/service-runtimes"
    printf '%s\n' "${target}" > "${updated_runtime_dir}/activated-release"
  }
  systemctl() { :; }
  finish_release() { :; }
  run_timed_step() {
    local name="$1"
    shift
    case "${name}" in
      "git pull") "$@" ;;
      "příprava deployment environmentu") "$@" ;;
      "výběr a ověření Node.js runtime") "$@" ;;
      "vytvoření staging workspace") RELEASE_BUILD_DIR="${RELEASES_DIR}/.staging.test"; mkdir -p "${RELEASE_BUILD_DIR}" ;;
      build) "$@" ;;
      "zápis verze Node.js release") "$@" ;;
      "finalizace release workspace") "$@" ;;
      "aktivace systemd Node.js runtime") "$@" ;;
      "aktivace release") "$@" ;;
      *) : ;;
    esac
  }
  run_release
) >"${updated_runtime_dir}/output" 2>&1
[[ "$(<"${updated_runtime_dir}/repo/.nvmrc")" == 26.16.0 ]]
updated_release="$(<"${updated_runtime_dir}/activated-release")"
[[ "$(<"${updated_release}/${RUNTIME_VERSION_FILE}")" == 26.16.0 ]]

echo "Release regresní scénáře: OK"
