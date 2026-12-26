#!/usr/bin/env bash
set -euo pipefail

# PosEngine PostgreSQL Backup & Restore Verification Script
# Usage:
#   DATABASE_URL="postgresql://..." BACKUP_DIR="/var/backups/posengine" ./backend/scripts/backup-postgres.sh
# Optional restore verification against an isolated scratch database:
#   ./backend/scripts/backup-postgres.sh --verify-restore-url "postgresql://.../scratch_db"

BACKUP_DIR="${BACKUP_DIR:-./backups}"
BACKUP_RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-14}"
BACKUP_MIN_KEEP="${BACKUP_MIN_KEEP:-5}"
VERIFY_RESTORE_URL=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --verify-restore-url)
      VERIFY_RESTORE_URL="${2:-}"
      shift 2
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 2
      ;;
  esac
done

if [[ -z "${DATABASE_URL:-}" ]]; then
  echo "ERROR: DATABASE_URL is required." >&2
  exit 1
fi

command -v pg_dump >/dev/null 2>&1 || { echo "ERROR: pg_dump not found in PATH." >&2; exit 1; }
command -v pg_restore >/dev/null 2>&1 || { echo "ERROR: pg_restore not found in PATH." >&2; exit 1; }

mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"

TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
TARGET_FILE="${BACKUP_DIR}/posengine_${TIMESTAMP}.dump"
TMP_FILE="${TARGET_FILE}.tmp"

cleanup() {
  rm -f "$TMP_FILE"
}
trap cleanup EXIT

echo "[backup] Dumping database to ${TARGET_FILE}..."
pg_dump --format=custom --compress=6 --no-owner --no-privileges --file="$TMP_FILE" "$DATABASE_URL"

echo "[backup] Verifying archive catalog with pg_restore --list..."
ENTRY_COUNT="$(pg_restore --list "$TMP_FILE" | grep -vc '^;' || true)"
if [[ "${ENTRY_COUNT:-0}" -lt 1 ]]; then
  echo "ERROR: Backup verification failed (empty archive catalog)." >&2
  exit 1
fi

mv "$TMP_FILE" "$TARGET_FILE"
chmod 600 "$TARGET_FILE"

SHA256_SUM="$(sha256sum "$TARGET_FILE" | awk '{print $1}')"
echo "${SHA256_SUM}  $(basename "$TARGET_FILE")" > "${TARGET_FILE}.sha256"
chmod 600 "${TARGET_FILE}.sha256"

echo "[backup] Archive verified (${ENTRY_COUNT} catalog entries, sha256=${SHA256_SUM})."

if [[ -n "$VERIFY_RESTORE_URL" ]]; then
  echo "[backup] Running full restore verification into scratch target..."
  pg_restore --clean --if-exists --no-owner --no-privileges --dbname="$VERIFY_RESTORE_URL" "$TARGET_FILE"
  echo "[backup] Full restore verification succeeded."
fi

# Retention: remove dumps older than BACKUP_RETENTION_DAYS while preserving at least BACKUP_MIN_KEEP newest dumps.
mapfile -t ALL_DUMPS < <(ls -1t "${BACKUP_DIR}"/posengine_*.dump 2>/dev/null || true)
TOTAL_DUMPS="${#ALL_DUMPS[@]}"
if [[ "$TOTAL_DUMPS" -gt "$BACKUP_MIN_KEEP" ]]; then
  for (( i=BACKUP_MIN_KEEP; i<TOTAL_DUMPS; i++ )); do
    FILE="${ALL_DUMPS[$i]}"
    if find "$FILE" -maxdepth 0 -mtime +"$BACKUP_RETENTION_DAYS" -print -quit | grep -q .; then
      echo "[backup] Pruning expired backup: ${FILE}"
      rm -f "$FILE" "${FILE}.sha256"
    fi
  done
fi

echo "[backup] Completed successfully: ${TARGET_FILE}"
