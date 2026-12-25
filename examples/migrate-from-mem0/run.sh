#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

fail() { echo "$*" >&2; exit 1; }
for cmd in node npx curl jq; do
  command -v "$cmd" >/dev/null || fail "Install $cmd to run this example."
done
node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)' || fail "Use Node.js 22 or later."
: "${MIRABASE_API_URL:?load the starter environment (see README.md)}"
: "${MIRABASE_API_KEY:?load the starter environment (see README.md)}"
[[ $MIRABASE_API_URL =~ ^http://(127\.0\.0\.1|localhost)(:[0-9]+)?/?$ ]] || fail "Use the local starter URL."

prefix=example-mem0-
migrate() {
  npx --yes @mirabase/migrate@0.11.8 mem0 memories.json --space-per-user --space-prefix "$prefix" \
    --state memories.json.mirabase-import.state "$@"
}

apply_import() {
  if ! report=$(migrate --apply --json); then
    jq -r '.error.message // .report.stopped // .report.failed[].message' <<<"$report" >&2
    fail "Import failed. Check the starter environment and progress file."
  fi
  jq -r '.report | "Written: \(.written), already imported: \(.alreadyDone)"' <<<"$report"
}

echo "1. Preview the import"
migrate

echo "2. Import into one Space per user"
apply_import
jq -e '.summary.skipped == [{"reason":"expired","count":1}] and
  (.report.written + .report.alreadyDone == 4)' <<<"$report" >/dev/null || fail "Expected four memories and one expired row."

echo "3. Recall coffee preferences"
for user in lina dev; do
  space="ext:$prefix$user"
  echo "$space"
  pack=$(curl -fsS "${MIRABASE_API_URL%/}/v2/retrieval/context" \
    -H "Authorization: Bearer $MIRABASE_API_KEY" -H 'Content-Type: application/json' \
    -d "{\"task\":\"Which coffee roast and brewing method does the user prefer?\",\"space_ids\":[\"$space\"]}")
  jq -e --arg user "$user" --slurpfile export memories.json '
    [$export[0].results[] | select(.user_id == $user and .expiration_date == null) | .memory] as $expected |
    (.memory_view.sections | map(.text) | sort) == ($expected | sort) and
    all(.items[]?, .memory_for_task.sections[]?; .text as $text | $expected | index($text) != null) and
    all(.memory_view.sections[]; (.source_ref.entry_id | length) > 0 and (.source_ref.version_id | length) > 0)
  ' <<<"$pack" >/dev/null || fail "Expected only $user's two cited memories. Check the Space and import state."
  jq -r '.memory_view.sections[] | "  [\(.source_ref.entry_id)@\(.source_ref.version_id)] \(.text)"' <<<"$pack"
done

echo "4. Repeat with the same progress file"
apply_import
jq -e '.report | .written == 0 and .updated == 0 and .alreadyDone == 4' <<<"$report" >/dev/null ||
  fail "Expected all four memories to be skipped."
