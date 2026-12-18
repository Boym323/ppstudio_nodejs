#!/usr/bin/env bash
set -euo pipefail

repo_root="$(git rev-parse --show-toplevel)"
cd "$repo_root"
source_sha="$(git rev-parse HEAD)"
source_status="$(git status --porcelain=v1 --untracked-files=normal)"
tree_clean=true
if [[ -n "$source_status" ]]; then tree_clean=false; fi
requested_source_sha="${AUDIT_SOURCE_SHA:-$source_sha}"
if [[ "$requested_source_sha" != "$source_sha" ]]; then tree_clean=false; fi
report_dir="${1:-reports/optimization/$(date -u +%Y-%m-%dT%H-%M-%SZ)}"
case "$report_dir" in reports/optimization/*) ;; *) echo 'Výstupní cesta musí být uvnitř reports/optimization/.' >&2; exit 2 ;; esac
case "$report_dir" in *../*|*/..) echo 'Výstupní cesta nesmí obsahovat průchod do nadřazeného adresáře.' >&2; exit 2 ;; esac
mkdir -p "$(dirname "$report_dir")"
if ! mkdir "$report_dir"; then
  echo "Výstupní adresář již existuje; výsledky nebyly přepsány: $report_dir" >&2
  exit 2
fi
export AUDIT_HEAD_SHA="$source_sha"
export AUDIT_SOURCE_SHA="$requested_source_sha"
export AUDIT_TREE_CLEAN="$tree_clean"
tmp_dir="$(mktemp -d)"
trap 'rm -rf "$tmp_dir"' EXIT

if [[ ! -x tools/audit/node_modules/.bin/knip ]]; then
  npm ci --prefix tools/audit --include=dev --ignore-scripts --no-audit --no-fund --registry="${PPSTUDIO_NPM_REGISTRY:-https://registry.npmjs.org/}"
fi

cloc_file="$tmp_dir/cloc-2.12.pl"
curl --fail --silent --show-error --location \
  https://github.com/AlDanial/cloc/releases/download/v2.12/cloc-2.12.pl \
  --output "$cloc_file"
echo '621592d34f835ef178115a1643f15ebc8e73ec1d47b5484c46376fc15b78f03e  '"$cloc_file" | sha256sum --check --status

CLOC="$cloc_file" node scripts/audit/cloc-baseline.mjs "$report_dir/cloc.json"
node scripts/audit/ast-baseline.mjs "$report_dir/ast.json"
node scripts/audit/jscpd-baseline.mjs "$report_dir/jscpd.json"
node scripts/audit/knip-baseline.mjs "$report_dir"
tools/audit/node_modules/.bin/depcruise \
  --config tools/audit/dependency-cruiser.cjs \
  --output-type json \
  --output-to "$tmp_dir/dependency-graph.json" \
  src scripts prisma.config.ts instrumentation.ts public/admin-sw.js
AUDIT_SOURCE_SHA="$requested_source_sha" node scripts/audit/summarize-dependencies.mjs \
  "$tmp_dir/dependency-graph.json" "$report_dir/dependency-cruiser.json"
node scripts/audit/quality-checks.mjs "$report_dir/quality-checks.json"

printf 'Baseline report: %s\nHEAD SHA: %s\nMeasured source SHA: %s\nWorking tree clean: %s\n' "$report_dir" "$source_sha" "$requested_source_sha" "$tree_clean"
