#!/usr/bin/env bash
set -euo pipefail
umask 0027

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="${PPSTUDIO_REPO_DIR:-$(cd "${SCRIPT_DIR}/.." && pwd)}"
SYSTEMD_DIR="${PPSTUDIO_SYSTEMD_DIR:-/etc/systemd/system}"
NODE_RUNTIME_ROOT="/opt/ppstudio/nodejs"
RELEASES_DIR="${PPSTUDIO_RELEASES_DIR:-${REPO_DIR}/releases}"
CURRENT_RELEASE_LINK="${REPO_DIR}/current"
PREVIOUS_RELEASE_LINK="${REPO_DIR}/previous"
WEB_UNIT_NAME="ppstudio-web"
WORKER_UNIT_NAME="ppstudio-email-worker"
SYSUSERS_FILE="ppstudio.sysusers.conf"
TMPFILES_FILE="ppstudio.tmpfiles.conf"
RUNTIME_USER="ppstudio"
RUNTIME_GROUP="ppstudio"
RUNTIME_RELEASE_ENV_FILE=".release-env"
RUNTIME_VERSION_FILE=".release-node-version"
NODE_RUNTIME_DROPIN_NAME="50-ppstudio-node-runtime.conf"
NODE_26_RELEASE_KEY_FINGERPRINT="890C08DB8579162FEE0DF9DB8BEAB4DFCF555EF4"
HEALTH_URL="${PPSTUDIO_HEALTH_URL:-http://127.0.0.1:3000/api/health}"
LIVENESS_URL="${PPSTUDIO_LIVENESS_URL:-http://127.0.0.1:3000/api/health/live}"
SMOKE_URL="${PPSTUDIO_SMOKE_URL:-http://127.0.0.1:3000/}"
HEALTH_RETRIES="${PPSTUDIO_HEALTH_RETRIES:-15}"
HEALTH_RETRY_SECONDS="${PPSTUDIO_HEALTH_RETRY_SECONDS:-2}"
WEB_READY_RETRIES="${PPSTUDIO_WEB_READY_RETRIES:-20}"
WEB_READY_RETRY_SECONDS="${PPSTUDIO_WEB_READY_RETRY_SECONDS:-0.25}"
RETAIN_RELEASES="${PPSTUDIO_RETAIN_RELEASES:-0}"

SKIP_PULL=0
SKIP_LINT=0
SKIP_CONFIRM=0
USE_BUILD_CACHE=1
BUILD_CACHE_KEY=""
BUILD_CACHE_FORMAT_VERSION=2
BUILD_CACHE_RESTORED=0
BUILD_CACHE_RECOVERY_ATTEMPTED=0
BUILD_CACHE_FAILURE_LOG=""
BRANCH="main"
RELEASE_BUILD_DIR=""
KEEP_RELEASE_WORKSPACE=0
RELEASE_WRITERS_STOPPED=0
RELEASE_STARTED_AT=""
SYSTEMD_BACKUP_DIR=""
SYSTEMD_UNITS_CHANGED=0
NODE_VERSION=""
RELEASE_STEP_DURATIONS=()
ORIGINAL_ARGS=()

usage() {
  cat <<'USAGE'
Použití: ./deploy/release.sh [volby]

Volby:
  --branch <name>    Očekávaná release větev (výchozí: main)
  --skip-pull        Přeskočit 'git pull --ff-only'
  --skip-lint        Přeskočit 'npm run lint'
  --no-cache         Build bez obnovení a uložení kompilační cache
  --keep-releases N  Ponechat N posledních dalších release (výchozí: 0)
  --yes              Přeskočit interaktivní potvrzení
  -h, --help         Zobrazit nápovědu
USAGE
}

log() {
  printf '[release] %s\n' "$*"
}

log_release_duration() {
  local elapsed_seconds=$((SECONDS - RELEASE_STARTED_AT))
  local hours=$((elapsed_seconds / 3600))
  local minutes=$(((elapsed_seconds % 3600) / 60))
  local seconds=$((elapsed_seconds % 60))

  log "Celkový čas release od potvrzení: ${hours} h ${minutes} min ${seconds} s."
}

log_release_step_durations() {
  local duration

  log "Přehled časů kroků:"
  for duration in "${RELEASE_STEP_DURATIONS[@]}"; do
    log "  ${duration}"
  done
}

run_timed_step() {
  local step_name="$1"
  shift
  local started_at=${SECONDS}

  "$@"

  local elapsed_seconds=$((SECONDS - started_at))
  local hours=$((elapsed_seconds / 3600))
  local minutes=$(((elapsed_seconds % 3600) / 60))
  local seconds=$((elapsed_seconds % 60))

  RELEASE_STEP_DURATIONS+=("${step_name}: ${hours} h ${minutes} min ${seconds} s.")
}

unit_file_name() {
  printf '%s.service' "$1"
}

install_unit_file() {
  local unit_name="$1"
  local source_file="${REPO_DIR}/deploy/systemd/$(unit_file_name "${unit_name}")"
  local target_file="${SYSTEMD_DIR}/$(unit_file_name "${unit_name}")"

  if [[ ! -f "${source_file}" ]]; then
    echo "Chybí unit šablona ${source_file}." >&2
    exit 1
  fi

  sudo install -m 0644 "${source_file}" "${target_file}"
}

release_lock_path() {
  local lock_dir
  lock_dir="$(git -C "${REPO_DIR}" rev-parse --git-common-dir)" || return 1
  [[ "${lock_dir}" == /* ]] || lock_dir="${REPO_DIR}/${lock_dir}"
  printf '%s/ppstudio-release.lock\n' "${lock_dir}"
}

acquire_release_lock() {
  local lock_path
  lock_path="$(release_lock_path)" || return 1
  exec {RELEASE_LOCK_FD}> "${lock_path}" || return 1
  if ! flock -n "${RELEASE_LOCK_FD}"; then
    echo "Jiný release právě běží; souběžné nasazení není povolené." >&2
    return 1
  fi
  export PPSTUDIO_RELEASE_LOCK_FD="${RELEASE_LOCK_FD}"
  export PPSTUDIO_RELEASE_LOCK_PATH="${lock_path}"
}

inherited_release_lock_is_held() {
  local fd="${PPSTUDIO_RELEASE_LOCK_FD:-}" lock_path="${PPSTUDIO_RELEASE_LOCK_PATH:-}"
  local inherited_identity path_identity expected_path
  [[ "${PPSTUDIO_RELEASE_LOCK_HELD:-0}" == 1 && "${fd}" =~ ^[0-9]+$ && -n "${lock_path}" ]] || return 1
  [[ -e "/proc/self/fd/${fd}" && ! -L "${lock_path}" && -f "${lock_path}" ]] || return 1
  inherited_identity="$(stat -Lc '%d:%i' -- "/proc/self/fd/${fd}" 2>/dev/null)" || return 1
  path_identity="$(stat -Lc '%d:%i' -- "${lock_path}" 2>/dev/null)" || return 1
  [[ "${inherited_identity}" == "${path_identity}" ]] || return 1

  expected_path="$(release_lock_path)" || return 1
  [[ "${lock_path}" -ef "${expected_path}" ]] || return 1
  # Linux fdinfo associates the lock with this open file description.
  grep -Eq '^lock:[[:space:]]+[0-9]+:[[:space:]]+FLOCK[[:space:]]+ADVISORY[[:space:]]+WRITE[[:space:]]' "/proc/self/fdinfo/${fd}" || return 1
  flock -n "${fd}"
}

run_release_tests() {
  # Dotenv nesmí ani při zděděném RUN_DB_INTEGRATION_TESTS=1 zapnout zápisy do DB.
  RUN_DB_INTEGRATION_TESTS=0 npm run test:release
}

install_release_dependencies() {
  local log_dir mktemp_error log_root log_owner log_mode
  local attempt status
  local -a pipeline_status npm_options=()

  log_root="${RELEASES_DIR}/.npm-ci-logs"
  if [[ -L "${log_root}" ]]; then
    echo "Adresář logů npm ci ${log_root} je symlink; odmítám jej použít." >&2
    return 1
  fi
  if [[ ! -d "${log_root}" ]]; then
    if ! sudo install -d -o "$(id -u)" -g "$(id -g)" -m 0700 -- "${log_root}"; then
      echo "Nelze bezpečně připravit soukromý adresář logů npm ci ${log_root}." >&2
      stat -c 'Adresář release: vlastník=%U:%G uid=%u gid=%g režim=%a cesta=%n' -- "${RELEASES_DIR}" >&2 || true
      df -h -- "${RELEASES_DIR}" >&2 || true
      df -i -- "${RELEASES_DIR}" >&2 || true
      return 1
    fi
  fi
  read -r log_owner log_mode < <(stat -c '%u %a' -- "${log_root}") || return 1
  if [[ "${log_owner}" != "$(id -u)" || "${log_mode}" != 700 ]]; then
    echo "Adresář logů npm ci má neočekávaná oprávnění (uid=${log_owner}, režim=${log_mode}); očekávám uid=$(id -u), režim=700: ${log_root}" >&2
    return 1
  fi
  if ! log_dir="$(mktemp -d -p "${log_root}" '.npm-ci.XXXXXX' 2>&1)"; then
    mktemp_error="${log_dir}"
    echo "Nelze vytvořit adresář logů npm ci pod ${RELEASES_DIR}: ${mktemp_error}" >&2
    if [[ -d "${RELEASES_DIR}" ]]; then
      stat -c 'Adresář: vlastník=%U:%G uid=%u gid=%g režim=%a cesta=%n' -- "${RELEASES_DIR}" >&2 || true
      df -h -- "${RELEASES_DIR}" >&2 || true
      df -i -- "${RELEASES_DIR}" >&2 || true
      if [[ ! -w "${RELEASES_DIR}" ]]; then
        echo "Uživatel $(id -un) (uid $(id -u)) nemá právo zápisu do adresáře release." >&2
      fi
    else
      echo "Adresář release neexistuje nebo není dostupný." >&2
    fi
    return 1
  fi
  for attempt in 1 2; do
    # Zachovej výstup i návratový kód npm; samotné tar warningy mohou přijít s 0.
    set +e
    npm ci --include=dev "${npm_options[@]}" 2>&1 | tee "${log_dir}/attempt-${attempt}.log"
    pipeline_status=("${PIPESTATUS[@]}")
    set -e
    status="${pipeline_status[0]}"
    if [[ "${pipeline_status[1]}" -ne 0 ]]; then
      echo "npm ci dokončilo příkaz s návratovým kódem ${status}, ale tee selhalo s návratovým kódem ${pipeline_status[1]}; log nelze spolehlivě uložit do ${log_dir}/attempt-${attempt}.log." >&2
      stat -c 'Logovací adresář: vlastník=%U:%G uid=%u gid=%g režim=%a cesta=%n' -- "${log_dir}" >&2 || true
      df -h -- "${RELEASES_DIR}" >&2 || true
      df -i -- "${RELEASES_DIR}" >&2 || true
      return 1
    fi
    if ! grep -Eq 'TAR_ENTRY_ERROR.*ENOENT' "${log_dir}/attempt-${attempt}.log"; then
      if [[ "${status}" -eq 0 ]]; then
        safe_remove_cache_path "${log_dir}" "${RELEASES_DIR}" || return 1
        return 0
      fi
      echo "Instalace závislostí selhala (exit ${status}); log: ${log_dir}/attempt-${attempt}.log" >&2
      return "${status}"
    fi
    if [[ "${attempt}" -eq 2 ]]; then
      echo "npm ci opakovaně nedokáže rozbalit závislosti; release zastavuji. Logy: ${log_dir}" >&2
      return 1
    fi
    log "npm ci hlásí TAR_ENTRY_ERROR ENOENT; opakuji jednou čistou instalaci s izolovanou npm cache. Log: ${log_dir}/attempt-1.log"
    # npm ci samo odstraní neúplné node_modules. Sdílenou npm cache neměníme.
    npm_options=(--cache "${log_dir}/cache" --prefer-online)
  done
}

node_runtime_bin() {
  printf '%s/%s/bin' "${NODE_RUNTIME_ROOT}" "$1"
}

node_runtime_archive_root() {
  printf '%s.archive' "${NODE_RUNTIME_ROOT}"
}

load_target_node_version() {
  local nvmrc="${REPO_DIR}/.nvmrc" line_count=0 version
  [[ -f "${nvmrc}" && ! -L "${nvmrc}" ]] || {
    echo "Chybí běžný soubor .nvmrc; cílový runtime nelze určit." >&2
    return 1
  }
  while IFS= read -r version && version="${version%$'\r'}" || [[ -n "${version}" ]]; do
    line_count=$((line_count + 1))
    if [[ "${line_count}" -ne 1 || ! "${version}" =~ ^26\.[0-9]+\.[0-9]+$ ]]; then
      echo "Soubor .nvmrc musí obsahovat právě jednu přesnou verzi Node.js 26 ve tvaru 26.x.y." >&2
      return 1
    fi
    NODE_VERSION="${version}"
  done < "${nvmrc}"
  if [[ "${line_count}" -ne 1 ]]; then
    echo "Soubor .nvmrc je prázdný nebo obsahuje více řádků." >&2
    return 1
  fi
}

node_runtime_is_available() {
  local version="$1" runtime_dir="${NODE_RUNTIME_ROOT}/$1" tree_checked="${2:-0}"
  [[ ! -L "${runtime_dir}" && -d "${runtime_dir}" ]] || return 1
  runtime_root_is_secure || return 1
  runtime_parent_is_secure "${NODE_RUNTIME_ROOT}" || return 1
  [[ "${tree_checked}" == 1 ]] || runtime_tree_is_secure "${runtime_dir}" || return $?
  verify_node_runtime "${runtime_dir}" "${version}" 1
}

verify_node_runtime() {
  local bin_dir="$1/bin" expected_node_version="v$2" tree_checked="${3:-0}" actual_node_version
  if [[ "${tree_checked}" != 1 ]] && ! runtime_tree_is_secure "$1"; then
    echo "Node.js runtime neprošel bezpečnostní kontrolou: $1." >&2
    return 1
  fi
  if [[ ! -x "${bin_dir}/node" || ! -x "${bin_dir}/npm" || ! -x "${bin_dir}/npx" ]]; then
    echo "Node.js runtime nemá spustitelné binárky node, npm a npx: $1." >&2
    return 1
  fi
  actual_node_version="$("${bin_dir}/node" --version 2>/dev/null)" || {
    echo "Node.js runtime nedokáže spustit binárku node: $1." >&2
    return 1
  }
  if [[ "${actual_node_version}" != "${expected_node_version}" ]]; then
    echo "Node.js runtime hlásí ${actual_node_version:-prázdnou verzi}, očekáváno ${expected_node_version}: $1." >&2
    return 1
  fi
  local cli
  for cli in npm npx; do
    if ! PATH="${bin_dir}:${PATH}" "${bin_dir}/${cli}" --version >/dev/null 2>&1; then
      echo "Node.js runtime nedokáže spustit ${cli}: $1." >&2
      return 1
    fi
  done
}

require_non_mountpoint() {
  local status=0
  mountpoint -q -- "$1" || status=$?
  case "${status}" in
    32) return 0 ;;
    0) echo "Cesta Node.js runtime je bod připojení: $1." >&2 ;;
    *) echo "Nelze ověřit bod připojení Node.js runtime (kód ${status}): $1." >&2 ;;
  esac
  return 1
}

runtime_tree_is_secure() {
  local root="$1" canonical_root root_device manifest owner mode kind entry device links resolved entries=0 read_status
  [[ -d "${root}" && ! -L "${root}" ]] || { echo "Node.js runtime není běžný adresář: ${root}." >&2; return 1; }
  require_non_mountpoint "${root}" || return 2
  canonical_root="$(realpath -e -- "${root}")" || { echo "Nelze bezpečně určit cestu Node.js runtime: ${root}." >&2; return 1; }
  root_device="$(stat -Lc '%d' -- "${root}")" || { echo "Nelze ověřit filesystem Node.js runtime: ${root}." >&2; return 1; }
  manifest="$(mktemp)" || { echo "Nelze vytvořit manifest Node.js runtime: ${root}." >&2; return 1; }
  if ! find -P "${root}" -xdev -printf '%U\t%m\t%y\t%D\t%n\t%p\0' >"${manifest}" 2>/dev/null; then
    rm -f -- "${manifest}"
    echo "Průchod soubory Node.js runtime selhal: ${root}." >&2
    return 1
  fi
  while true; do
    owner="" mode="" kind="" device="" links="" entry=""
    if IFS=$'\t' read -r -d '' owner mode kind device links entry <&3; then
      read_status=0
    else
      read_status=$?
    fi
    if [[ "${read_status}" -ne 0 ]]; then
      if [[ -n "${owner}${mode}${kind}${device}${links}${entry}" ]]; then
        rm -f -- "${manifest}"
        exec 3<&-
        echo "Manifest Node.js runtime je neúplný: ${root}." >&2
        return 1
      fi
      break
    fi
    entries=$((entries + 1))
    if [[ "${device}" != "${root_device}" ]]; then
      echo "Node.js runtime obsahuje vnořený filesystem nebo mountpoint." >&2
      rm -f -- "${manifest}"
      exec 3<&-
      return 1
    fi
    if [[ "${kind}" == d ]] && ! require_non_mountpoint "${entry}"; then
      rm -f -- "${manifest}"
      exec 3<&-
      return 2
    fi
    if [[ "${owner}" != 0 ]]; then
      echo "Node.js runtime obsahuje položku mimo vlastnictví root." >&2
      rm -f -- "${manifest}"
      exec 3<&-
      return 1
    fi
    if [[ "${kind}" == d || "${kind}" == f ]]; then
      if [[ ! "${mode}" =~ ^[0-7]{3,4}$ ]] || (( (8#${mode} & 0022) != 0 )); then
        echo "Node.js runtime obsahuje položku zapisovatelnou skupinou/ostatními nebo s neplatným režimem." >&2
        rm -f -- "${manifest}"
        exec 3<&-
        return 1
      fi
      if [[ "${kind}" == f && "${links}" != 1 ]]; then
        echo "Node.js runtime obsahuje hardlinkovaný soubor; odmítám jej použít." >&2
        rm -f -- "${manifest}"
        exec 3<&-
        return 1
      fi
    elif [[ "${kind}" == l ]]; then
      # Symlinky jsou potřebné pro npm; jejich cíle musí zůstat uvnitř runtime.
      resolved="$(realpath -e -- "${entry}")" || { echo "Node.js runtime obsahuje neplatný symlink: ${entry}." >&2; rm -f -- "${manifest}"; exec 3<&-; return 1; }
      [[ "${resolved}" == "${canonical_root}"/* ]] || { echo "Node.js runtime obsahuje symlink mimo strom: ${entry}." >&2; rm -f -- "${manifest}"; exec 3<&-; return 1; }
    else
      rm -f -- "${manifest}"
      exec 3<&-
      echo "Node.js runtime obsahuje nepovolený typ položky (${kind}): ${entry}." >&2
      return 1
    fi
  done 3<"${manifest}"
  rm -f -- "${manifest}"
  (( entries > 0 )) || { echo "Node.js runtime je prázdný: ${root}." >&2; return 1; }
}

runtime_parent_is_secure() {
  local parent metadata owner mode
  parent="$(dirname -- "$1")"
  [[ -d "${parent}" && ! -L "${parent}" ]] || return 1
  metadata="$(stat -c '%u %a' "${parent}" 2>/dev/null)" || return 1
  read -r owner mode <<<"${metadata}"
  [[ "${owner}" == 0 && "${mode}" =~ ^[0-7]{3,4}$ ]] || return 1
  (( (8#${mode} & 0022) == 0 )) || return 1
}

runtime_root_is_secure() {
  runtime_root_is_secure_path "${NODE_RUNTIME_ROOT}"
}

runtime_root_is_secure_path() {
  local root="$1" owner mode
  [[ -d "${root}" && ! -L "${root}" ]] || return 1
  read -r owner mode < <(stat -c '%u %a' -- "${root}") || return 1
  [[ "${owner}" == 0 && "${mode}" =~ ^[0-7]{3,4}$ ]] || return 1
  (( (8#${mode} & 0022) == 0 ))
}

install_node_runtime() {
  local version="$1" platform arch archive base_url download_dir keyring checksum_file archive_path staging_dir target_dir
  local node_version_bin runtime_parent archive_root legacy_backup failed_runtime
  [[ "${version}" == "${NODE_VERSION}" && "${version}" =~ ^26\.[0-9]+\.[0-9]+$ ]] || {
    echo "Release podporuje pouze Node.js ${NODE_VERSION}." >&2
    return 1
  }
  runtime_parent="$(dirname -- "${NODE_RUNTIME_ROOT}")"
  if [[ ! -e "${runtime_parent}" && ! -L "${runtime_parent}" ]]; then
    sudo mkdir -m 0755 -- "${runtime_parent}" || return 1
  fi
  runtime_parent_is_secure "${NODE_RUNTIME_ROOT}" || return 1
  if [[ -e "${NODE_RUNTIME_ROOT}" || -L "${NODE_RUNTIME_ROOT}" ]]; then
    require_non_mountpoint "${NODE_RUNTIME_ROOT}" || return 2
    runtime_root_is_secure || {
      echo "Kořen Node.js runtime není bezpečný adresář vlastněný root; odmítám pokračovat." >&2
      return 1
    }
  else
    sudo install -d -o root -g root -m 0755 "${NODE_RUNTIME_ROOT}" || return 1
    runtime_root_is_secure || return 1
  fi
  if node_runtime_is_available "${version}"; then
    log "Node.js ${version} už je ověřený v $(node_runtime_bin "${version}"); instalaci přeskakuji."
    return 0
  elif [[ $? -eq 2 ]]; then
    # Bez ověření bodů připojení nesmíme původní strom přesouvat.
    return 1
  fi

  target_dir="${NODE_RUNTIME_ROOT}/${version}"
  if [[ -L "${target_dir}" || ( -e "${target_dir}" && ! -d "${target_dir}" ) ]]; then
    echo "Cílový runtime ${target_dir} není běžný adresář; odmítám jej změnit." >&2
    return 1
  fi
  if [[ -d "${target_dir}" ]]; then
    require_non_mountpoint "${target_dir}" || return 2
    [[ "$(stat -Lc '%d' -- "${target_dir}")" == "$(stat -Lc '%d' -- "${NODE_RUNTIME_ROOT}")" ]] || { echo "Cílový runtime leží na jiném filesystemu; odmítám jej nahradit." >&2; return 1; }
  fi
  archive_root="$(node_runtime_archive_root)"
  if [[ -e "${archive_root}" || -L "${archive_root}" ]]; then
    require_non_mountpoint "${archive_root}" || return 2
    runtime_root_is_secure_path "${archive_root}" || {
      echo "Archiv runtime ${archive_root} není bezpečný adresář vlastněný root; odmítám pokračovat." >&2
      return 1
    }
  else
    sudo install -d -o root -g root -m 0755 "${archive_root}" || return 1
  fi
  [[ "$(stat -Lc '%d' -- "${archive_root}")" == "$(stat -Lc '%d' -- "${NODE_RUNTIME_ROOT}")" ]] || {
    echo "Archiv runtime leží na jiném filesystemu; odmítám jej použít." >&2
    return 1
  }
  mkdir -p -- "${RELEASES_DIR}"
  platform="$(uname -s)"
  arch="$(uname -m)"
  [[ "${platform}" == Linux ]] || { echo "Instalace runtime podporuje pouze Linux." >&2; return 1; }
  case "${arch}" in
    x86_64) arch=x64 ;;
    aarch64|arm64) arch=arm64 ;;
    *) echo "Nepodporovaná architektura pro Node.js: ${arch}." >&2; return 1 ;;
  esac

  require_cmd gpgv
  require_cmd sha256sum
  require_cmd tar
  require_cmd xz
  require_cmd curl
  download_dir="$(mktemp -d -p "${RELEASES_DIR}" '.node-runtime.XXXXXX')" || return 1
  base_url="https://nodejs.org/dist/v${version}"
  archive="node-v${version}-linux-${arch}.tar.xz"
  archive_path="${download_dir}/${archive}"
  checksum_file="${download_dir}/SHASUMS256.txt"
  keyring="${download_dir}/nodejs-release-keys.kbx"
  local staging_failure_reason=""

  log "Ověřuji dostupnost Node.js ${version} na nodejs.org."
  if ! curl --fail --silent --show-error --location --max-filesize 100000000 "${base_url}/${archive}" --output "${archive_path}" \
    || ! curl --fail --silent --show-error --location "${base_url}/SHASUMS256.txt.asc" --output "${download_dir}/SHASUMS256.txt.asc" \
    || ! curl --fail --silent --show-error --location "https://github.com/nodejs/release-keys/raw/refs/heads/main/gpg/pubring.kbx" --output "${keyring}"; then
    echo "Node.js ${version} nebo oficiální ověřovací materiál není dostupný; runtime nebyl změněn." >&2
    rm -rf -- "${download_dir}"
    return 1
  fi

  local signature_status
  if ! signature_status="$(gpgv --status-fd=1 --keyring="${keyring}" --output "${checksum_file}" "${download_dir}/SHASUMS256.txt.asc" 2>/dev/null)" \
    || ! awk -v expected="${NODE_26_RELEASE_KEY_FINGERPRINT}" '$1 == "[GNUPG:]" && $2 == "VALIDSIG" && $3 == expected { found = 1 } END { exit !found }' <<<"${signature_status}" \
    || ! grep -Eq "^[[:xdigit:]]{64}[[:space:]]+\*?${archive//./\\.}$" "${checksum_file}" \
    || ! (cd "${download_dir}" && sha256sum --check --status <(grep -E "^[[:xdigit:]]{64}[[:space:]]+\*?${archive//./\\.}$" "${checksum_file}")); then
    echo "Podpis nebo SHA-256 distribuce Node.js ${version} není platný; instalaci odmítám." >&2
    rm -rf -- "${download_dir}"
    return 1
  fi

  staging_dir="$(sudo mktemp -d -- "${NODE_RUNTIME_ROOT}/.${version}.verify.XXXXXXXXXX")" || {
    rm -rf -- "${download_dir}"
    echo "Nelze vytvořit staging adresář pro Node.js." >&2
    return 1
  }
  if ! sudo chmod 0755 -- "${staging_dir}"; then
    staging_failure_reason="nelze nastavit oprávnění staging adresáře"
  elif ! sudo tar --no-same-owner -xJf "${archive_path}" --strip-components=1 -C "${staging_dir}"; then
    staging_failure_reason="rozbalení podepsaného archivu selhalo"
  elif ! verify_node_runtime "${staging_dir}" "${version}"; then
    staging_failure_reason="staging runtime neprošel bezpečnostní kontrolou nebo kontrolou node/npm/npx"
  fi
  if [[ -n "${staging_failure_reason}" ]]; then
    sudo rm -rf -- "${staging_dir}" >/dev/null 2>&1 || true
    rm -rf -- "${download_dir}"
    echo "Instalace Node.js ${version} selhala (${staging_failure_reason}); existující runtimy nebyly odstraněny." >&2
    return 1
  fi
  legacy_backup=""
  if [[ -d "${target_dir}" ]]; then
    legacy_backup="${archive_root}/.${version}.legacy.$(date +%s%N).$$"
    if [[ -e "${legacy_backup}" || -L "${legacy_backup}" ]] || ! sudo mv -T -- "${target_dir}" "${legacy_backup}"; then
      sudo rm -rf -- "${staging_dir}" >/dev/null 2>&1 || true
      rm -rf -- "${download_dir}"
      echo "Existující Node.js runtime nelze bezpečně odsunout; nebyl změněn." >&2
      return 1
    fi
    if ! sudo mv -T -- "${staging_dir}" "${target_dir}"; then
      if sudo mv -T -- "${legacy_backup}" "${target_dir}"; then
        echo "Ověřený runtime nelze aktivovat; původní runtime byl obnoven." >&2
      else
        echo "Aktivace i obnova Node.js selhaly. Původní runtime zůstal v ${legacy_backup}, obnovte jej do ${target_dir}." >&2
      fi
      sudo rm -rf -- "${staging_dir}" >/dev/null 2>&1 || true
      rm -rf -- "${download_dir}"
      return 1
    fi
  elif ! sudo mv -T -- "${staging_dir}" "${target_dir}"; then
    sudo rm -rf -- "${staging_dir}" >/dev/null 2>&1 || true
    rm -rf -- "${download_dir}"
    echo "Instalace Node.js ${version} selhala; existující runtimy nebyly odstraněny." >&2
    return 1
  fi
  rm -rf -- "${download_dir}"
  node_version_bin="$(node_runtime_bin "${version}")"
  if ! node_runtime_is_available "${version}"; then
    failed_runtime="${archive_root}/.${version}.failed.$(date +%s%N).$$"
    if ! sudo mv -T -- "${target_dir}" "${failed_runtime}"; then
      echo "Nainstalovaný runtime ${version} neprošel kontrolou a nelze jej bezpečně odsunout; stav ponechávám beze změny." >&2
      return 1
    fi
    if [[ -n "${legacy_backup}" ]] && ! sudo mv -T -- "${legacy_backup}" "${target_dir}"; then
      echo "Nainstalovaný runtime ${version} neprošel kontrolou; původní runtime zůstal archivovaný v ${legacy_backup}." >&2
      return 1
    fi
    echo "Nainstalovaný runtime ${version} neprošel kontrolou; neplatná instalace je zachována v ${failed_runtime}." >&2
    return 1
  fi
  log "Node.js ${version} je nainstalovaný a ověřený v ${node_version_bin}."
}

select_node_runtime() {
  local runtime_bin
  install_node_runtime "${NODE_VERSION}" || return 1
  runtime_bin="$(node_runtime_bin "${NODE_VERSION}")"
  export PATH="${runtime_bin}:${PATH}"
  check_node_runtime || return 1
  [[ "$(node --version)" == "v${NODE_VERSION}" ]] || return 1
}

check_node_runtime() {
  local node_major
  node_major="$(node -p 'process.versions.node.split(".")[0]')" || return 1
  [[ "${node_major}" == 26 ]] || {
    echo "Release vyžaduje ověřený Node.js 26 (zjištěno major ${node_major})." >&2
    return 1
  }
}

require_cmd() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "Chybí požadovaný příkaz: $1" >&2
    exit 1
  fi
}

confirm_or_exit() {
  if [[ "${SKIP_CONFIRM}" -eq 1 ]]; then
    return
  fi

  echo
  echo "Nasazení poběží v ${REPO_DIR} a restartuje služby $(unit_file_name "${WEB_UNIT_NAME}")/$(unit_file_name "${WORKER_UNIT_NAME}")."
  read -r -p "Pokračovat? [yes/N]: " response
  if [[ "${response}" != "yes" ]]; then
    echo "Nasazení zrušeno."
    exit 1
  fi
}

check_root_permissions_hint() {
  if ! sudo -n true >/dev/null 2>&1; then
    echo "Poznámka: restart služeb bude vyžadovat sudo heslo." >&2
  fi
}

check_local_migration_directories() {
  local migration_dir migration_name tracked_path invalid=0
  while IFS= read -r migration_dir; do
    migration_name="$(basename "${migration_dir}")"
    if [[ ! -f "${migration_dir}/migration.sql" ]]; then
      tracked_path="$(git -C "${REPO_DIR}" ls-tree -d --name-only HEAD -- "prisma/migrations/${migration_name}")"
      if [[ -n "${tracked_path}" ]]; then
        echo "Migrace ${migration_name} je sledovaná, ale chybí ${migration_dir}/migration.sql." >&2
      else
        echo "Lokální migrační adresář ${migration_name} není v HEAD a chybí v něm migration.sql." >&2
      fi
      invalid=1
    fi
  done < <(find "${REPO_DIR}/prisma/migrations" -mindepth 1 -maxdepth 1 -type d -print | sort)
  if [[ "${invalid}" -ne 0 ]]; then
    echo "Release zastaven: Prisma migrate deploy by skončil chybou P3015." >&2
    exit 1
  fi
}

load_runtime_env() {
  if [[ ! -f "${REPO_DIR}/.env" ]]; then
    echo "Nenašel jsem ${REPO_DIR}/.env. Release skript potřebuje produkční env soubor." >&2
    exit 1
  fi

  local line
  local line_number=0
  local key
  local raw_value
  local value

  while IFS= read -r line || [[ -n "${line}" ]]; do
    line_number=$((line_number + 1))
    line="${line%$'\r'}"

    [[ -z "${line//[[:space:]]/}" ]] && continue
    [[ "${line}" =~ ^[[:space:]]*# ]] && continue

    if [[ ! "${line}" =~ ^[[:space:]]*([A-Za-z_][A-Za-z0-9_]*)[[:space:]]*=(.*)$ ]]; then
      echo ".env obsahuje nevalidní řádek ${line_number}: ${line}" >&2
      echo "Release skript podporuje dotenv zápis KEY=VALUE, ne shellové příkazy." >&2
      exit 1
    fi

    key="${BASH_REMATCH[1]}"
    raw_value="${BASH_REMATCH[2]}"
    raw_value="${raw_value#"${raw_value%%[![:space:]]*}"}"
    value="${raw_value}"

    if [[ "${value}" =~ ^\"(.*)\"[[:space:]]*$ ]]; then
      value="${BASH_REMATCH[1]}"
      value="${value//\\n/$'\n'}"
      value="${value//\\r/$'\r'}"
      value="${value//\\t/$'\t'}"
      value="${value//\\\"/\"}"
      value="${value//\\\\/\\}"
    elif [[ "${value}" =~ ^\'(.*)\'[[:space:]]*$ ]]; then
      value="${BASH_REMATCH[1]}"
    else
      value="${value%"${value##*[![:space:]]}"}"
      if [[ "${value}" =~ ^(.*[^[:space:]])[[:space:]]+#.*$ ]]; then
        value="${BASH_REMATCH[1]}"
      fi
    fi

    export "${key}=${value}"
  done < "${REPO_DIR}/.env"
}

validate_server_actions_encryption_key() {
  if [[ -z "${NEXT_SERVER_ACTIONS_ENCRYPTION_KEY:-}" ]]; then
    echo "V .env chybí NEXT_SERVER_ACTIONS_ENCRYPTION_KEY." >&2
    echo "Bez stabilního klíče hrozí po deployi chyby 'Failed to find Server Action'." >&2
    exit 1
  fi

  if ! node <<'NODE'
const key = process.env.NEXT_SERVER_ACTIONS_ENCRYPTION_KEY;

if (!key) {
  process.exit(1);
}

try {
  const decoded = Buffer.from(key, "base64");
  if (![16, 24, 32].includes(decoded.length)) {
    process.exit(1);
  }
} catch {
  process.exit(1);
}
NODE
  then
    echo "NEXT_SERVER_ACTIONS_ENCRYPTION_KEY není validní base64 AES klíč délky 16, 24 nebo 32 bajtů." >&2
    echo "Doporučení: vygeneruj nový přes 'openssl rand -base64 32' a ulož ho do .env." >&2
    exit 1
  fi
}

prepare_deployment_env() {
  local release_git_hash

  release_git_hash="$(git rev-parse --short=12 HEAD)"
  export NEXT_DEPLOYMENT_ID="${release_git_hash}"
  export DEPLOYMENT_VERSION="${release_git_hash}"
  export GIT_HASH="${release_git_hash}"

  log "NEXT_DEPLOYMENT_ID=${NEXT_DEPLOYMENT_ID}"
}

write_runtime_release_env_file() {
  local target_file="$1"

  cat > "${target_file}" <<EOF
NEXT_DEPLOYMENT_ID=${NEXT_DEPLOYMENT_ID}
DEPLOYMENT_VERSION=${DEPLOYMENT_VERSION}
GIT_HASH=${GIT_HASH}
EOF
  printf 'PATH=%s:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin\n' "$(node_runtime_bin "${NODE_VERSION}")" >> "$1"
}

write_runtime_version_file() {
  printf '%s\n' "$(node --version | sed 's/^v//')" > "$1"
}

create_release_workspace() {
  mkdir -p "${RELEASES_DIR}"
  RELEASE_BUILD_DIR="$(mktemp -d -p "${RELEASES_DIR}" ".staging.XXXXXX")"
  rmdir "${RELEASE_BUILD_DIR}"

  log "Připravuji izolovaný build workspace ${RELEASE_BUILD_DIR}"
  git -C "${REPO_DIR}" worktree add --detach "${RELEASE_BUILD_DIR}" HEAD >/dev/null
  cp "${REPO_DIR}/.env" "${RELEASE_BUILD_DIR}/.env"
  chmod 0600 "${RELEASE_BUILD_DIR}/.env"
}

cleanup_release_workspace() {
  if [[ "${KEEP_RELEASE_WORKSPACE}" -eq 1 ]]; then
    return
  fi

  if [[ -n "${RELEASE_BUILD_DIR}" && -d "${RELEASE_BUILD_DIR}" ]]; then
    if [[ -f "${RELEASE_BUILD_DIR}/.git" ]]; then
      if ! git -C "${REPO_DIR}" worktree remove --force "${RELEASE_BUILD_DIR}" >/dev/null 2>&1; then
        safe_remove_cache_path "${RELEASE_BUILD_DIR}" "${RELEASES_DIR}" || return 1
      fi
    else
      safe_remove_cache_path "${RELEASE_BUILD_DIR}" "${RELEASES_DIR}" || return 1
    fi
  fi
}

finalize_release_workspace() {
  local release_dir="$1"

  if [[ -f "${RELEASE_BUILD_DIR}/.git" ]]; then
    git -C "${REPO_DIR}" worktree move "${RELEASE_BUILD_DIR}" "${release_dir}" >/dev/null
    unlink "${release_dir}/.git"
    git -C "${REPO_DIR}" worktree prune
    return 0
  fi
  mv "${RELEASE_BUILD_DIR}" "${release_dir}"
}

source "${SCRIPT_DIR}/build-cache.sh"

finish_release() {
  local exit_status=$?
  if [[ "${exit_status}" -ne 0 && "${RELEASE_WRITERS_STOPPED}" -eq 1 ]]; then
    sudo systemctl stop "${WEB_UNIT_NAME}" "${WORKER_UNIT_NAME}" || echo "Nepodařilo se zastavit služby; ověř jejich stav ručně." >&2
    echo "Release selhal po zahájení odstávky. Služby zůstávají zastavené; před ručním startem ověř migrace a kompatibilitu DB. Záloha ani DB rollback se neprovádí automaticky." >&2
  fi
  if [[ "${exit_status}" -ne 0 && "${SYSTEMD_UNITS_CHANGED}" -eq 1 ]]; then
    if ! restore_systemd_units; then
      echo "Obnova systemd unitů selhala; záloha zůstává v ${SYSTEMD_BACKUP_DIR}." >&2
      return "${exit_status}"
    fi
  fi
  if [[ -n "${SYSTEMD_BACKUP_DIR}" ]]; then
    rm -rf -- "${SYSTEMD_BACKUP_DIR}" || echo "Nepodařilo se uklidit zálohu unitů ${SYSTEMD_BACKUP_DIR}." >&2
  fi
  cleanup_release_workspace || echo "Nepodařilo se uklidit staging workspace." >&2
  return "${exit_status}"
}

cleanup_old_releases() {
  local current_target=""
  local previous_target=""
  local release_dir
  local releases_root
  local additional_kept=0

  if ! [[ "${RETAIN_RELEASES}" =~ ^[0-9]+$ ]]; then
    echo "--keep-releases musí být nezáporné celé číslo." >&2
    return 1
  fi

  releases_root="$(readlink -f -- "${RELEASES_DIR}")" || return 1

  if [[ -L "${CURRENT_RELEASE_LINK}" ]]; then
    current_target="$(readlink -f "${CURRENT_RELEASE_LINK}")" || return 1
  fi
  if [[ -L "${PREVIOUS_RELEASE_LINK}" ]]; then
    previous_target="$(readlink -f "${PREVIOUS_RELEASE_LINK}")" || return 1
  fi

  while IFS= read -r -d '' release_dir; do
    release_dir="${RELEASES_DIR}/${release_dir}"
    case "$(basename "${release_dir}")" in
      [0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]-[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]) ;;
      *) continue ;;
    esac

    release_dir="$(readlink -f -- "${release_dir}")" || return 1
    if [[ "$(dirname "${release_dir}")" != "${releases_root}" ]]; then
      echo "Úklid odmítá cestu mimo release adresář: ${release_dir}." >&2
      return 1
    fi

    if [[ "${release_dir}" == "${current_target}" || "${release_dir}" == "${previous_target}" ]]; then
      continue
    fi

    if (( additional_kept < RETAIN_RELEASES )); then
      additional_kept=$((additional_kept + 1))
      continue
    fi

    log "Mažu starý release ${release_dir}"
    if [[ -f "${release_dir}/.git" ]]; then
      git -C "${REPO_DIR}" worktree remove --force "${release_dir}" || return 1
    fi
    # Runtime uživatel může během provozu vytvořit .next/cache soubory a
    # adresáře, ke kterým deploy účet nemá právo traversalu. Cíl je už výše
    # omezený na release adresář mimo current/previous, proto je odstranění
    # přes sudo bezpečné a nezávislé na runtime vlastnictví cache.
    sudo rm -rf -- "${release_dir}" || return 1
  done < <(find "${RELEASES_DIR}" -mindepth 1 -maxdepth 1 -type d -printf '%f\0' | sort -z -t '-' -k2,2r)
}

set_release_link() {
  local link_path="$1"
  local target_path="$2"
  local temporary_link="${link_path}.new"

  ln -sfn "${target_path}" "${temporary_link}"
  mv -Tf "${temporary_link}" "${link_path}"
}

start_release_services() {
  sudo systemctl start "${WEB_UNIT_NAME}" || return 1
  sudo systemctl start "${WORKER_UNIT_NAME}" || return 1
}

run_voucher_template_bootstrap() {
  log "npm run voucher:templates:bootstrap (po migraci, před aktivací release)"
  npm run voucher:templates:bootstrap
}

assert_release_writers_stopped() {
  local unit_name active_state

  for unit_name in "${WEB_UNIT_NAME}" "${WORKER_UNIT_NAME}"; do
    if ! active_state="$(sudo systemctl show --property=ActiveState --value "${unit_name}")"; then
      echo "Nelze ověřit stav služby ${unit_name}; migrace je zakázaná." >&2
      return 1
    fi
    case "${active_state}" in
      inactive|failed) ;;
      *)
        echo "Služba ${unit_name} nemá potvrzený zastavený stav (${active_state:-unknown}); migrace je zakázaná." >&2
        return 1
        ;;
    esac
  done
}

stop_release_writers() {
  log "stop writerů ${WEB_UNIT_NAME}/${WORKER_UNIT_NAME}"
  sudo systemctl stop "${WEB_UNIT_NAME}" "${WORKER_UNIT_NAME}"
  assert_release_writers_stopped
}

wait_for_web_listener() {
  local attempt

  for ((attempt = 1; attempt <= WEB_READY_RETRIES; attempt++)); do
    # Po systemctl start Next.js ještě krátce neotevře port. Tento tichý probe
    # rozlišuje očekávaný start od skutečného selhání health/smoke kontroly.
    if curl --silent --output /dev/null --max-time 1 "${LIVENESS_URL}"; then
      return 0
    fi

    sleep "${WEB_READY_RETRY_SECONDS}"
  done

  log "Web po startu nezačal naslouchat (${LIVENESS_URL}) ani po ${WEB_READY_RETRIES} pokusech."
  return 1
}

verify_service_runtime() {
  local unit="$1" pid expected
  expected="$(node -p 'process.execPath')" || return 1
  pid="$(sudo systemctl show --property=MainPID --value "${unit}")" || return 1
  # Both units launch npm through /usr/bin/env, so MainPID runs Node.js.
  if [[ ! "${pid}" =~ ^[1-9][0-9]*$ ]] || ! sudo test "/proc/${pid}/exe" -ef "${expected}"; then
    log "Služba ${unit} nepoužívá ověřený Node.js release."
    return 1
  fi
}

release_is_healthy() {
  local response_file smoke_response_file http_status
  verify_service_runtime "${WEB_UNIT_NAME}" || return 1
  verify_service_runtime "${WORKER_UNIT_NAME}" || return 1
  response_file="$(mktemp)"
  smoke_response_file="$(mktemp)"

  if ! sudo systemctl is-active --quiet "${WEB_UNIT_NAME}" || ! sudo systemctl is-active --quiet "${WORKER_UNIT_NAME}"; then
    log "Health/smoke kontrola: web nebo e-mailový worker neběží."
    rm -f "${response_file}" "${smoke_response_file}"
    return 1
  fi

  if ! http_status="$(curl --silent --show-error --max-time 10 --output "${response_file}" --write-out '%{http_code}' "${HEALTH_URL}")"; then
    log "Health endpoint není dostupný (${HEALTH_URL})."
    rm -f "${response_file}" "${smoke_response_file}"
    return 1
  fi

  if [[ ! "${http_status}" =~ ^2[0-9][0-9]$ ]]; then
    log "Health endpoint vrátil HTTP ${http_status} (${HEALTH_URL})."
    rm -f "${response_file}" "${smoke_response_file}"
    return 1
  fi

  rm -f "${response_file}"

  if ! http_status="$(curl --silent --show-error --max-time 10 --output "${smoke_response_file}" --write-out '%{http_code}' "${SMOKE_URL}")"; then
    log "Homepage smoke test není dostupný (${SMOKE_URL})."
    rm -f "${smoke_response_file}"
    return 1
  fi

  rm -f "${smoke_response_file}"

  if [[ ! "${http_status}" =~ ^2[0-9][0-9]$ ]]; then
    log "Homepage smoke test vrátil HTTP ${http_status} (${SMOKE_URL})."
    return 1
  fi
}

wait_for_release_health() {
  local attempt
  for ((attempt = 1; attempt <= HEALTH_RETRIES; attempt++)); do
    if release_is_healthy; then
      return 0
    fi

    log "Health/smoke test zatím neprošel (${attempt}/${HEALTH_RETRIES})."
    sleep "${HEALTH_RETRY_SECONDS}"
  done
  return 1
}

rollback_release() {
  local previous_target="$1"

  echo "Nový release neprošel startem nebo health/smoke testem; runtime ponechávám fail-closed zastavený." >&2
  sudo systemctl stop "${WEB_UNIT_NAME}" "${WORKER_UNIT_NAME}" >/dev/null 2>&1 || true

  if [[ -n "${previous_target}" ]]; then
    set_release_link "${CURRENT_RELEASE_LINK}" "${previous_target}"
  else
    rm -f "${CURRENT_RELEASE_LINK}"
  fi

  echo "Symlink byl vrácen, ale starý runtime nebyl automaticky spuštěn nad změněným schématem. Zkontroluj migraci, kompatibilitu a journalctl." >&2
  return 1
}

node_runtime_dropin_path() {
  printf '%s/%s.service.d/%s' "${SYSTEMD_DIR}" "$1" "${NODE_RUNTIME_DROPIN_NAME}"
}

configure_systemd_node_runtime() {
  local unit_name dropin_dir dropin_path runtime_bin
  runtime_bin="$(node_runtime_bin "${NODE_VERSION}")"
  for unit_name in "${WEB_UNIT_NAME}" "${WORKER_UNIT_NAME}"; do
    dropin_path="$(node_runtime_dropin_path "${unit_name}")"
    dropin_dir="$(dirname "${dropin_path}")"
    sudo install -d -m 0755 "${dropin_dir}" || return 1
    sudo tee "${dropin_path}" >/dev/null <<EOF
[Service]
Environment=PATH=${runtime_bin}:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin
EOF
    sudo chmod 0644 "${dropin_path}" || return 1
  done
  sudo systemctl daemon-reload || return 1
  SYSTEMD_UNITS_CHANGED=1
}

activate_release() {
  local release_dir="$1"
  local previous_target=""

  if [[ ! -d "${release_dir}/node_modules" ]] || [[ ! -d "${release_dir}/.next" ]] || [[ ! -f "${release_dir}/package.json" ]]; then
    echo "Release ${release_dir} není kompletní (chybí zdrojové soubory, node_modules nebo .next)." >&2
    return 1
  fi

  if [[ -L "${CURRENT_RELEASE_LINK}" ]]; then
    previous_target="$(readlink -f "${CURRENT_RELEASE_LINK}")"
  elif [[ -e "${CURRENT_RELEASE_LINK}" ]]; then
    echo "${CURRENT_RELEASE_LINK} musí být symlink na aktivní release." >&2
    return 1
  fi

  assert_release_writers_stopped || return 1
  set_release_link "${CURRENT_RELEASE_LINK}" "${release_dir}"

  if start_release_services && wait_for_web_listener && wait_for_release_health; then
    if [[ -n "${previous_target}" ]]; then
      set_release_link "${PREVIOUS_RELEASE_LINK}" "${previous_target}"
    fi
    return 0
  fi

  rollback_release "${previous_target}"
}

ensure_unit_installed() {
  local unit_name="$1"
  local unit_file
  local load_state

  unit_file="$(unit_file_name "${unit_name}")"
  load_state="$(systemctl show -p LoadState --value "${unit_file}" 2>/dev/null || true)"

  if [[ "${load_state}" == "loaded" ]]; then
    return
  fi

  echo "Systemd unit ${unit_file} není na serveru nainstalovaná (LoadState=${load_state:-unknown})." >&2
  echo "Nejdřív spusť jednorázovou instalaci unitů:" >&2
  echo "  sudo ${REPO_DIR}/deploy/deploy.sh" >&2
  exit 1
}

backup_systemd_units() {
  local unit_name unit_file dropin_path dropin_name
  SYSTEMD_BACKUP_DIR="$(mktemp -d)"
  for unit_name in "${WEB_UNIT_NAME}" "${WORKER_UNIT_NAME}"; do
    unit_file="$(unit_file_name "${unit_name}")"
    if sudo test -e "${SYSTEMD_DIR}/${unit_file}" || sudo test -L "${SYSTEMD_DIR}/${unit_file}"; then
      sudo cp -a -- "${SYSTEMD_DIR}/${unit_file}" "${SYSTEMD_BACKUP_DIR}/${unit_file}"
    fi
    dropin_path="$(node_runtime_dropin_path "${unit_name}")"
    if sudo test -e "${dropin_path}" || sudo test -L "${dropin_path}"; then
      dropin_name="${unit_name}.service.d-${NODE_RUNTIME_DROPIN_NAME}"
      sudo cp -a -- "${dropin_path}" "${SYSTEMD_BACKUP_DIR}/${dropin_name}"
    fi
  done
}

restore_systemd_units() {
  local unit_name unit_file dropin_path dropin_name
  for unit_name in "${WEB_UNIT_NAME}" "${WORKER_UNIT_NAME}"; do
    unit_file="$(unit_file_name "${unit_name}")"
    sudo rm -f -- "${SYSTEMD_DIR}/${unit_file}" || return 1
    if [[ -e "${SYSTEMD_BACKUP_DIR}/${unit_file}" || -L "${SYSTEMD_BACKUP_DIR}/${unit_file}" ]]; then
      sudo cp -a -- "${SYSTEMD_BACKUP_DIR}/${unit_file}" "${SYSTEMD_DIR}/${unit_file}" || return 1
    fi
    dropin_path="$(node_runtime_dropin_path "${unit_name}")"
    dropin_name="${unit_name}.service.d-${NODE_RUNTIME_DROPIN_NAME}"
    sudo rm -f -- "${dropin_path}" || return 1
    if [[ -e "${SYSTEMD_BACKUP_DIR}/${dropin_name}" || -L "${SYSTEMD_BACKUP_DIR}/${dropin_name}" ]]; then
      sudo install -d -m 0755 "$(dirname "${dropin_path}")" || return 1
      sudo cp -a -- "${SYSTEMD_BACKUP_DIR}/${dropin_name}" "${dropin_path}" || return 1
    fi
  done
  sudo systemctl daemon-reload || return 1
  SYSTEMD_UNITS_CHANGED=0
}

sync_systemd_units() {
  log "synchronizuji systemd unity z deploy/systemd"
  sudo install -d -m 0755 /etc/sysusers.d /etc/tmpfiles.d
  sudo install -m 0644 "${REPO_DIR}/deploy/systemd/${SYSUSERS_FILE}" "/etc/sysusers.d/${SYSUSERS_FILE}"
  sudo systemd-sysusers "/etc/sysusers.d/${SYSUSERS_FILE}"
  sudo install -m 0644 "${REPO_DIR}/deploy/systemd/${TMPFILES_FILE}" "/etc/tmpfiles.d/${TMPFILES_FILE}"
  sudo systemd-tmpfiles --create "/etc/tmpfiles.d/${TMPFILES_FILE}"
  install_unit_file "${WEB_UNIT_NAME}"
  install_unit_file "${WORKER_UNIT_NAME}"

  log "systemctl daemon-reload"
  sudo systemctl daemon-reload
}

validate_runtime_path() {
  local path_value="$1"
  local label="$2"
  local resolved_path

  if [[ "${path_value}" != /* ]]; then
    echo "${label} musí být absolutní cesta: ${path_value}." >&2
    return 1
  fi
  resolved_path="$(readlink -m -- "${path_value}")" || return 1

  # Povolené jsou vyhrazené datové adresáře, nikdy systémové kořeny.
  # U mountů požadujeme podadresář, aby se neměnila práva celého mountu.
  case "${resolved_path}" in
    /var/www/*|/var/lib/ppstudio|/var/lib/ppstudio/*|/srv/*|/mnt/*/*|/media/*/*|/tmp/*) ;;
    *)
      echo "${label} není bezpečná datová cesta: ${path_value}. Použij vyhrazený adresář pod /var/www, /var/lib/ppstudio nebo /srv, případně podadresář mountu v /mnt či /media." >&2
      return 1
      ;;
  esac
}

prepare_runtime_storage() {
  local media_root="${MEDIA_STORAGE_ROOT:-/var/www/ppstudio/uploads}"
  local snapshot_path="${SITE_SETTINGS_SNAPSHOT_PATH:-/var/lib/ppstudio/site-settings-snapshot.json}"
  local legacy_snapshot_path="${REPO_DIR}/site-settings-snapshot.json"
  local snapshot_dir
  local repo_path
  validate_runtime_path "${media_root}" "MEDIA_STORAGE_ROOT" || return 1
  validate_runtime_path "${snapshot_path}" "SITE_SETTINGS_SNAPSHOT_PATH" || return 1
  media_root="$(readlink -m -- "${media_root}")"
  snapshot_path="$(readlink -m -- "${snapshot_path}")"
  snapshot_dir="$(dirname "${snapshot_path}")"
  repo_path="$(readlink -m -- "${REPO_DIR}")"

  validate_runtime_path "${media_root}" "MEDIA_STORAGE_ROOT" || return 1
  validate_runtime_path "${snapshot_dir}" "Adresář SITE_SETTINGS_SNAPSHOT_PATH" || return 1
  if [[ "${media_root}" == "${repo_path}" || "${repo_path}" == "${media_root}"/* || ( "${media_root}" == "${repo_path}"/* && "${media_root}" != "${repo_path}/uploads" ) ]]; then
    echo "MEDIA_STORAGE_ROOT nesmí mířit do checkoutu ${repo_path}; použij externí storage nebo ${repo_path}/uploads." >&2
    return 1
  fi
  if [[ "${snapshot_dir}" == "${repo_path}" || "${snapshot_dir}" == "${repo_path}"/* || "${repo_path}" == "${snapshot_dir}"/* ]]; then
    echo "SITE_SETTINGS_SNAPSHOT_PATH nesmí ležet v checkoutu ${repo_path}; použij /var/lib/ppstudio/site-settings-snapshot.json." >&2
    return 1
  fi

  if [[ "${1:-}" == "--validate-only" ]]; then
    return 0
  fi

  sudo install -d -o "${RUNTIME_USER}" -g "${RUNTIME_GROUP}" -m 0750 "${media_root}" "${snapshot_dir}"
  sudo chgrp "${RUNTIME_GROUP}" "${REPO_DIR}"
  sudo chmod g+rx "${REPO_DIR}"
  sudo chgrp "${RUNTIME_GROUP}" "${REPO_DIR}/.env"
  sudo chmod 0640 "${REPO_DIR}/.env"
  sudo chown -R "${RUNTIME_USER}:${RUNTIME_GROUP}" "${media_root}"
  sudo chmod -R u+rwX,g+rX,o-rwx "${media_root}"

  if [[ -z "${SITE_SETTINGS_SNAPSHOT_PATH:-}" && -f "${legacy_snapshot_path}" && ! -f "${snapshot_path}" ]]; then
    sudo install -o "${RUNTIME_USER}" -g "${RUNTIME_GROUP}" -m 0640 "${legacy_snapshot_path}" "${snapshot_path}"
  fi

  if [[ -f "${snapshot_path}" ]]; then
    sudo chown "${RUNTIME_USER}:${RUNTIME_GROUP}" "${snapshot_path}"
    sudo chmod 0640 "${snapshot_path}"
  fi
}

prepare_runtime_release() {
  local release_dir="$1"
  local releases_root repo_path
  release_dir="$(readlink -f -- "${release_dir}")" || return 1
  releases_root="$(readlink -m -- "${RELEASES_DIR}")" || return 1
  repo_path="$(readlink -f -- "${REPO_DIR}")" || return 1
  # První provisioning může mít current přímo na checkout; jinak jen release.
  if [[ "${release_dir}" != "${repo_path}" && "$(dirname "${release_dir}")" != "${releases_root}" ]]; then
    echo "Oprávnění odmítám měnit mimo checkout a release adresář: ${release_dir}." >&2
    return 1
  fi

  # Build zůstává ve vlastnictví deploy uživatele; runtime skupina dostane
  # read/traverse a Next.js cache navíc zápis pro zachování ISR/cache chování.
  sudo chgrp -R "${RUNTIME_GROUP}" "${release_dir}"
  sudo chmod -R g+rX,o-rwx "${release_dir}"
  if [[ -d "${release_dir}/.next/cache" ]]; then
    sudo chmod -R g+rwX "${release_dir}/.next/cache"
  fi
}

ensure_no_pm2_conflicts() {
  local pm2_list

  if ! command -v pm2 >/dev/null 2>&1; then
    return
  fi

  pm2_list="$(pm2 jlist 2>/dev/null || true)"
  if [[ "${pm2_list}" != *"\"name\":\"${WEB_UNIT_NAME}\""* ]] && [[ "${pm2_list}" != *"\"name\":\"${WORKER_UNIT_NAME}\""* ]]; then
    return
  fi

  echo "Na serveru pořád běží legacy PM2 procesy ${WEB_UNIT_NAME}/${WORKER_UNIT_NAME}, které kolidují se systemd rolloutem." >&2
  echo "Nejdřív převeď provoz jen na systemd:" >&2
  echo "  pm2 delete ${WEB_UNIT_NAME} ${WORKER_UNIT_NAME}" >&2
  echo "  pm2 save --force" >&2
  echo "  systemctl disable --now pm2-root.service" >&2
  exit 1
}

parse_args() {
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --branch)
        BRANCH="$2"
        shift 2
        ;;
      --allow-dirty)
        echo "Volba --allow-dirty není podporovaná: release vyžaduje čistý working tree a artefakt vzniká pouze z HEAD." >&2
        exit 1
        ;;
      --skip-pull)
        SKIP_PULL=1
        shift
        ;;
      --skip-lint)
        SKIP_LINT=1
        shift
        ;;
      --no-cache)
        USE_BUILD_CACHE=0
        shift
        ;;
      --keep-releases)
        RETAIN_RELEASES="$2"
        shift 2
        ;;
      --yes)
        SKIP_CONFIRM=1
        shift
        ;;
      -h|--help)
        usage
        exit 0
        ;;
      *)
        echo "Neznámá volba: $1" >&2
        usage
        exit 1
        ;;
    esac
  done
}

ensure_clean_worktree() {
  if [[ -n "$(git -C "${REPO_DIR}" status --porcelain)" ]]; then
    echo "Working tree není čistý. Commitni nebo odlož změny; release artefakt vždy vzniká pouze z HEAD." >&2
    return 1
  fi
}

run_release() {
  REPO_DIR="$(cd "${REPO_DIR}" && pwd -P)"
  cd "${REPO_DIR}"

  require_cmd git
  require_cmd flock
  require_cmd mountpoint
  require_cmd tar
  require_cmd mktemp
  require_cmd tee
  require_cmd systemctl
  require_cmd systemd-sysusers
  require_cmd systemd-tmpfiles
  require_cmd curl
  if [[ ! -f "${REPO_DIR}/package.json" ]]; then
    echo "Nenašel jsem package.json v ${REPO_DIR}." >&2
    exit 1
  fi

  if ! inherited_release_lock_is_held; then
    acquire_release_lock || exit 1
  fi
  if ! [[ "${RETAIN_RELEASES}" =~ ^[0-9]+$ ]]; then
    echo "--keep-releases musí být nezáporné celé číslo." >&2
    exit 1
  fi
  validate_runtime_path "${RELEASES_DIR}" "PPSTUDIO_RELEASES_DIR"
  RELEASES_DIR="$(readlink -m -- "${RELEASES_DIR}")"
  if [[ "${REPO_DIR}" == "${RELEASES_DIR}" || "${REPO_DIR}" == "${RELEASES_DIR}"/* ]]; then
    echo "PPSTUDIO_RELEASES_DIR nesmí obsahovat pracovní checkout." >&2
    exit 1
  fi

  load_runtime_env
  prepare_runtime_storage --validate-only

  local current_branch
  current_branch="$(git rev-parse --abbrev-ref HEAD)"
  if [[ "${current_branch}" != "${BRANCH}" ]]; then
    echo "Aktuální větev je '${current_branch}', očekávám '${BRANCH}'." >&2
    echo "Použij --branch ${current_branch}, pokud je to záměr." >&2
    exit 1
  fi

  ensure_clean_worktree || exit 1

  ensure_unit_installed "${WEB_UNIT_NAME}"
  ensure_unit_installed "${WORKER_UNIT_NAME}"
  ensure_no_pm2_conflicts

  confirm_or_exit
  RELEASE_STARTED_AT=${SECONDS}
  check_root_permissions_hint
  mkdir -p -- "${RELEASES_DIR}"
  sudo chgrp "${RUNTIME_GROUP}" "${RELEASES_DIR}"
  sudo chmod g+x "${RELEASES_DIR}"

  if [[ "${SKIP_PULL}" -ne 1 ]]; then
    local old_release_script_hash new_release_script_hash
    old_release_script_hash="$(git hash-object -- deploy/release.sh)" || exit 1
    log "git pull --ff-only"
    run_timed_step "git pull" git pull --ff-only
    new_release_script_hash="$(git hash-object -- deploy/release.sh)" || exit 1
    if [[ "${new_release_script_hash}" != "${old_release_script_hash}" ]]; then
      log "release.sh se během git pull aktualizoval; pokračuji novou verzí deployment logiky bez dalšího pullu."
      PPSTUDIO_RELEASE_LOCK_HELD=1 exec bash "${REPO_DIR}/deploy/release.sh" --skip-pull --yes "${ORIGINAL_ARGS[@]}"
    fi
  else
    log "Přeskakuji git pull (--skip-pull)."
  fi

  # .nvmrc and release.sh may both have changed in git pull. Re-exec above
  # first, then choose the runtime from the updated checkout while holding
  # the deployment lock and after the operator has confirmed the release.
  load_target_node_version || exit 1
  run_timed_step "výběr a ověření Node.js runtime" select_node_runtime
  require_cmd node
  require_cmd npm
  require_cmd npx
  validate_server_actions_encryption_key

  run_timed_step "kontrola lokálních migrací" check_local_migration_directories

  run_timed_step "příprava deployment environmentu" prepare_deployment_env

  trap finish_release EXIT
  run_timed_step "vytvoření staging workspace" create_release_workspace

  cd "${RELEASE_BUILD_DIR}"

  log "npm ci --include=dev"
  run_timed_step "npm ci" install_release_dependencies

  run_timed_step "kontrola konzistence runtime" npm run runtime:check

  log "npm run db:generate"
  run_timed_step "Prisma generate" npm run db:generate

  log "npm run db:check-migrations"
  run_timed_step "kontrola historie migrací" npm run db:check-migrations

  log "npx prisma validate (bez zápisu do DB)"
  run_timed_step "Prisma validate" npx prisma validate

  if [[ "${SKIP_LINT}" -ne 1 ]]; then
    log "npm run lint"
    run_timed_step "lint" npm run lint
  else
    log "Přeskakuji lint (--skip-lint)."
  fi

  log "npm run typecheck"
  run_timed_step "typecheck" npm run typecheck

  # Produkční .env nesmí spouštět zapisující DB integrační testy. Tento běh
  # ověřuje unit/regresní testy; DB integrační a E2E zůstávají CI bránou.
  log "npm run test:release (bez produkční DB)"
  run_timed_step "test:release" run_release_tests

  log "npm run build"
  run_timed_step "obnovení kompilační cache" restore_build_cache
  # Prisma klient už vznikl před quality gates; prebuild jej nemusí generovat znovu.
  run_timed_step "build" run_build_with_cache_recovery
  run_timed_step "uložení kompilační cache" save_build_cache

  run_timed_step "zápis runtime release environmentu" write_runtime_release_env_file "${RELEASE_BUILD_DIR}/${RUNTIME_RELEASE_ENV_FILE}"
  run_timed_step "zápis verze Node.js release" write_runtime_version_file "${RELEASE_BUILD_DIR}/${RUNTIME_VERSION_FILE}"

  local release_name
  local release_dir
  release_name="${GIT_HASH}-$(date -u +%Y%m%d%H%M%S)"
  release_dir="${RELEASES_DIR}/${release_name}"
  run_timed_step "finalizace release workspace" finalize_release_workspace "${release_dir}"
  RELEASE_BUILD_DIR=""
  cd "${REPO_DIR}"
  run_timed_step "runtime oprávnění release" prepare_runtime_release "${release_dir}"
  RELEASE_WRITERS_STOPPED=1
  run_timed_step "zastavení a ověření writerů" stop_release_writers

  run_timed_step "záloha systemd unitů" backup_systemd_units
  SYSTEMD_UNITS_CHANGED=1
  run_timed_step "synchronizace systemd unitů" sync_systemd_units
  run_timed_step "aktivace systemd Node.js runtime" configure_systemd_node_runtime
  run_timed_step "příprava runtime storage" prepare_runtime_storage

  cd "${release_dir}"
  log "npx prisma migrate deploy (writeři jsou ověřeně zastavení)"
  run_timed_step "Prisma migrate deploy" npx prisma migrate deploy

  log "Povinný voucher template bootstrap (nový release, stejný env a private storage)"
  run_timed_step "voucher template bootstrap" run_voucher_template_bootstrap

  cd "${REPO_DIR}"
  run_timed_step "aktivace release" activate_release "${release_dir}"
  RELEASE_WRITERS_STOPPED=0
  SYSTEMD_UNITS_CHANGED=0
  local cleanup_started_at=${SECONDS}
  if ! cleanup_old_releases; then
    log "VAROVÁNÍ: release je nasazený, ale úklid starších verzí selhal."
  fi
  RELEASE_STEP_DURATIONS+=("úklid starších releasů: $((SECONDS - cleanup_started_at)) s.")

  log "status ${WEB_UNIT_NAME}"
  run_timed_step "kontrola služby ${WEB_UNIT_NAME}" systemctl --no-pager --lines=20 status "${WEB_UNIT_NAME}"

  log "status ${WORKER_UNIT_NAME}"
  run_timed_step "kontrola služby ${WORKER_UNIT_NAME}" systemctl --no-pager --lines=20 status "${WORKER_UNIT_NAME}"

  log "Hotovo. Doporučení: proveď ruční smoke test veřejného webu + adminu."
  log_release_step_durations
  log_release_duration
}

main() {
  ORIGINAL_ARGS=("$@")
  parse_args "$@"
  run_release
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  main "$@"
fi
