#!/usr/bin/env bash
# 每日 PostgreSQL 自动备份（保留最近 14 天）
# 添加定时任务: crontab -e -> 0 3 * * * /opt/srm/deploy/backup-db.sh
set -euo pipefail

BACKUP_DIR="/opt/srm/backups"
mkdir -p "$BACKUP_DIR"
STAMP=$(date +%Y%m%d_%H%M%S)

docker exec srm-db pg_dump -U srm srm_db | gzip > "$BACKUP_DIR/srm_${STAMP}.sql.gz"
find "$BACKUP_DIR" -name "srm_*.sql.gz" -mtime +14 -delete
echo "[Backup] saved $BACKUP_DIR/srm_${STAMP}.sql.gz"
