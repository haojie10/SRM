#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

if [ ! -f .env ]; then
  echo "[ERROR] 未检测到 .env 文件，请先执行: cp .env.example .env 并填写配置"
  exit 1
fi

echo "==> 1/3 拉取 GitHub 最新代码..."
git pull origin main

echo "==> 2/3 构建并启动 Docker 容器（PostgreSQL + FastAPI + Nginx 前端）..."
docker compose up -d --build

echo "==> 3/3 检查服务健康状态..."
sleep 4
curl -fsS http://127.0.0.1:8088/api/health
echo ""
echo "✅ SRM 系统部署/更新完成！"
