#!/usr/bin/env bash
set -euo pipefail

pbf_dir=${OSM_PBF_DIR:?Set OSM_PBF_DIR to the directory containing the regional PBF files.}
mkdir -p "$pbf_dir"
staging=$(mktemp -d "$pbf_dir/.replication.XXXXXX")
trap 'rm -rf -- "$staging"' EXIT

download() {
  curl --fail --silent --show-error --location --retry 3 --retry-delay 5 --retry-all-errors --connect-timeout 15 \
    --max-time "${3:-900}" --speed-limit 1024 --speed-time 120 \
    --proto "=https" --proto-redir "=https" \
    --user-agent "OCRIM-OSM-replication/1.0" --output "$2" "$1"
}

download_snapshot() {
  local region=$1 destination=$2 url redirect
  url="https://download.geofabrik.de/asia/$region/$region-latest.osm.pbf"
  # Geofabrik's latest alias can point to an HTTP URL for the dated file.
  redirect=$(curl --fail --silent --show-error --head --retry 3 --retry-delay 5 --retry-all-errors --connect-timeout 15 --max-time 30 \
    --proto "=https" --user-agent "OCRIM-OSM-replication/1.0" \
    --output /dev/null --write-out '%{redirect_url}' "$url")
  if [[ -n "$redirect" ]]; then
    if [[ ! "$redirect" =~ ^https?://download\.geofabrik\.de/asia/$region/$region-[0-9]{6}\.osm\.pbf$ ]]; then
      printf '%s returned an unexpected snapshot address.\n' "$region" >&2
      return 1
    fi
    url="https://${redirect#*://}"
  fi
  printf 'Downloading full %s snapshot: %s\n' "$region" "$url"
  # The hosted runner job caps total runtime. An active full transfer may take over 15 minutes.
  download "$url" "$destination" 0
}

read_pbf_sequence() {
  local input=$1 expected_server=$2 server sequence
  [[ -s "$input" ]] || return 1
  server=$(osmium fileinfo -g header.option.osmosis_replication_base_url "$input") || return 1
  sequence=$(osmium fileinfo -g header.option.osmosis_replication_sequence_number "$input") || return 1
  [[ "${server%/}" == "$expected_server" && "$sequence" =~ ^[1-9][0-9]{0,8}$ ]] || return 1
  printf '%s\n' "$sequence"
}

changed=false
allow_stale_cache=${OSM_ALLOW_STALE_CACHE:-false}
if [[ $# -eq 0 ]]; then
  set -- china taiwan laos
fi

warn_stale_cache() {
  local region=$1 sequence=$2 reason=$3
  if [[ "${GITHUB_ACTIONS:-}" == "true" ]]; then
    printf '::warning::Geofabrik %s failed for %s; reusing cached PBF at sequence %s.\n' "$reason" "$region" "$sequence"
  else
    printf 'Warning: Geofabrik %s failed for %s; reusing cached PBF at sequence %s.\n' "$reason" "$region" "$sequence" >&2
  fi
}

for region in "$@"; do
  case "$region" in
    china|taiwan|laos) ;;
    *) printf 'Unknown Geofabrik region: %s\n' "$region" >&2; exit 1 ;;
  esac
  root=https://download.geofabrik.de/asia
  server="$root/$region/updates"
  filename="$region-latest.osm.pbf"
  final="$pbf_dir/$filename"
  work="$staging/$region"
  mkdir -p "$work"

  input="$final"
  previous=$(read_pbf_sequence "$input" "$server" || true)

  if ! download "$server/state.txt" "$work/state.txt"; then
    if [[ "$allow_stale_cache" == "true" && -n "$previous" ]]; then
      warn_stale_cache "$region" "$previous" "state check"
      printf '%s replication sequence: %s → %s (cached)\n' "$region" "$previous" "$previous"
      continue
    fi
    exit 1
  fi
  latest=$(sed -n 's/^sequenceNumber=//p' "$work/state.txt")
  stamp=$(sed -n 's/^timestamp=//p' "$work/state.txt" | tr -d '\\')
  if [[ ! "$latest" =~ ^[1-9][0-9]{0,8}$ || ! "$stamp" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$ ]]; then
    printf '%s returned an invalid replication state.\n' "$region" >&2
    exit 1
  fi

  current=$previous
  # Long catch-ups are cheaper to rebuild from the current regional extract.
  if [[ -z "$current" ]] || (( latest - current > 30 )); then
    input="$work/$filename"
    if ! download_snapshot "$region" "$input"; then
      if [[ "$allow_stale_cache" == "true" && -n "$previous" ]]; then
        warn_stale_cache "$region" "$previous" "snapshot download"
        printf '%s replication sequence: %s → %s (cached)\n' "$region" "$previous" "$previous"
        continue
      fi
      exit 1
    fi
    current=$(read_pbf_sequence "$input" "$server")
    if [[ -n "$previous" ]] && (( current < previous )); then
      printf '%s full snapshot would roll the replication sequence back.\n' "$region" >&2
      exit 1
    fi
  fi

  if (( current < latest )); then
    diffs=()
    diff_failed=false
    for ((sequence = current + 1; sequence <= latest; sequence++)); do
      printf -v diff_id '%09d' "$sequence"
      diff="$work/$diff_id.osc.gz"
      if ! download "$server/${diff_id:0:3}/${diff_id:3:3}/${diff_id:6:3}.osc.gz" "$diff"; then
        diff_failed=true
        break
      fi
      diffs+=("$diff")
    done
    if [[ "$diff_failed" == "true" ]]; then
      if [[ "$allow_stale_cache" == "true" && -n "$previous" ]]; then
        warn_stale_cache "$region" "$previous" "diff download"
        printf '%s replication sequence: %s → %s (cached)\n' "$region" "$previous" "$previous"
        continue
      fi
      exit 1
    fi
    result="$work/updated.osm.pbf"
    osmium apply-changes "$input" "${diffs[@]}" --output "$result" \
      --output-header="osmosis_replication_base_url=$server" \
      --output-header="osmosis_replication_sequence_number=$latest" \
      --output-header="osmosis_replication_timestamp=$stamp" \
      --output-header="timestamp=$stamp"
    [[ $(read_pbf_sequence "$result" "$server") == "$latest" ]]
    input=$result
    current=$latest
  fi

  if [[ "$input" != "$final" ]]; then
    mv -f -- "$input" "$final"
    changed=true
  fi
  printf '%s replication sequence: %s → %s\n' "$region" "${previous:-none}" "$current"
done

if [[ -n "${GITHUB_OUTPUT:-}" ]]; then
  printf 'changed=%s\n' "$changed" >> "$GITHUB_OUTPUT"
fi
