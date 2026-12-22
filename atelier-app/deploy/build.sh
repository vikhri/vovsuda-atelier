#!/usr/bin/env bash
# Сборка архива релиза из закоммиченного состояния: vendor без dev, Vue-сборка, без тестов, баз и демо-сидера.
# Запуск из любого каталога репозитория: deploy/build.sh [<ref>] [<каталог для архива>]
# Нужны git, PHP 8.2, Composer 2 (переменная COMPOSER_CMD, по умолчанию composer), Node 24 и npm.
set -euo pipefail

ref=${1:-HEAD}
out=${2:-$PWD}
sha=$(git rev-parse --verify "$ref^{commit}")
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# Блобы в LF, без autocrlf рабочей копии: скрипты пойдут на Linux.
git -C "$(git rev-parse --show-toplevel)" -c core.autocrlf=false archive "$sha" atelier-app | tar -x -C "$tmp"
cd "$tmp/atelier-app"
${COMPOSER_CMD:-composer} install --no-dev --no-interaction --no-progress --prefer-dist \
    --optimize-autoloader --classmap-authoritative
npm ci --no-audit --no-fund
npm run build
# Демо-сидер с известными паролями в релиз не попадает.
rm -rf node_modules tests database/*.sqlite* database/seeders .env .env.* setup.php
echo "$sha" > REVISION

name="atelier-${sha:0:12}.tar.gz"
mkdir -p "$out"
tar -czf "$out/$name" --owner=0 --group=0 .
echo "$out/$name"
