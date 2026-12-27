#!/usr/bin/env bash
set -euo pipefail

BACKUP_DIR="/opt/relayops/backups"
COMPOSE_FILE="/opt/relayops/docker-compose.prod.yml"
TIMESTAMP="$(date -u +%Y%m%d_%H%M%S)"
BACKUP_FILE="${BACKUP_DIR}/relayops_${TIMESTAMP}.sql.gz"

mkdir -p "${BACKUP_DIR}"

docker compose -f "${COMPOSE_FILE}" exec -T postgres pg_dump -U postgres relayops | gzip > "${BACKUP_FILE}"

find "${BACKUP_DIR}" -type f -name "relayops_*.sql.gz" -mtime +7 -delete

echo "Backup written to ${BACKUP_FILE}"
