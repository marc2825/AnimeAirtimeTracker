#!/usr/bin/env bash
set -euo pipefail
if [ "$EVENT" = "workflow_dispatch" ]; then CMD="$INPUT_COMMAND";
elif [ "$SCHEDULE" = "41 19 * * *" ]; then CMD="recent";
else CMD="update"; fi
case "$CMD" in update|recent|season|derive|channels|subtitles|reparse-titles) npm run ingest -- "$CMD" ;;
  backfill)
    for s in "$INPUT_FROM" "$INPUT_TO"; do
      echo "$s" | grep -Eq '^[0-9]{4}-(winter|spring|summer|autumn)$' || { echo "invalid season: $s"; exit 1; }
    done
    npm run ingest -- backfill --from "$INPUT_FROM" --to "$INPUT_TO" ;;
  *) echo "unknown command"; exit 1 ;;
esac
