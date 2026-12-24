#!/usr/bin/env bash
# Закрытый стенд ателье на виртуальном хостинге (Apache за nginx, cron, MySQL 8).
# Запуск: bash <root>/stand.sh <root> <команда> (копия из текущего релиза).
#   stand.sh <root> init                      каталоги, .htaccess веб-корня (пароль Basic Auth из STDIN, если он включён)
#   stand.sh <root> access                    применить BASIC_AUTH_USER из .env: пусто — вход без Basic Auth
#   stand.sh <root> release <архив>           новый релиз: бэкап, миграции, переключение current
#   stand.sh <root> rollback [<релиз>]        вернуть current на предыдущий или указанный релиз
#   stand.sh <root> backup [<метка>]          БД + storage/app + .env в <root>/backups
#   stand.sh <root> restore <бэкап> --yes     залить бэкап в БД этого <root> (перед этим бэкап pre-restore)
#   stand.sh <root> compare <бэкап>           сверить данные БД с бэкапом
#   stand.sh <root> monitor                   cron: /atelier/up, письмо при падении и восстановлении
#   stand.sh <root> check                     маршруты, cookie, статика, учётки сотрудников и страницы магазина
# <root> — каталог экземпляра вне веб-корня, например ~/atelier-stage. Настройки — в <root>/shared/.env.
set -euo pipefail
umask 077

root=$(cd "${1:?root}" && pwd)
cmd=${2:?command}
shift 2
php=${PHP_BIN:-/opt/php/8.2/bin/php}
env_file=$root/shared/.env

say() { printf '%s\n' "$*" >&2; }
die() { say "stand: $*"; exit 1; }
envval() { # значение из .env без кавычек
    local v
    v=$(grep -E "^$1=" "$env_file" | tail -n1 | cut -d= -f2-) || true
    v=${v%\"}; v=${v#\"}
    printf '%s' "$v"
}
need_env() { [[ -f $env_file ]] || die "нет $env_file"; [[ $(envval APP_ENV) == staging ]] || die "APP_ENV в $env_file не staging"; }
mycnf() { # учётка MySQL для mysql/mysqldump без пароля в командной строке
    printf '[client]\nhost="%s"\nport="%s"\nuser="%s"\npassword="%s"\ndefault-character-set=utf8mb4\n' \
        "$(envval DB_HOST)" "$(envval DB_PORT)" "$(envval DB_USERNAME)" "$(envval DB_PASSWORD)" > "$root/shared/my.cnf"
    printf '%s' "$root/shared/my.cnf"
}
db() { envval DB_DATABASE; }
datahash() { # содержимое таблиц в устойчивом порядке, без дат и схемы
    mysqldump --defaults-extra-file="$(mycnf)" --no-tablespaces --no-create-info --skip-extended-insert \
        --order-by-primary --skip-dump-date --skip-comments --compact "$(db)" | sha256sum | cut -c1-64
}
counts() {
    local t
    for t in $(mysql --defaults-extra-file="$(mycnf)" -N -e 'show tables' "$(db)"); do
        printf '%s=%s ' "$t" "$(mysql --defaults-extra-file="$(mycnf)" -N -e "select count(*) from \`$t\`" "$(db)")"
    done
    echo
}
webroot() { local w; w=$(envval ATELIER_WEBROOT); [[ -d $w ]] || die "нет веб-корня ATELIER_WEBROOT=$w"; printf '%s' "$w"; }
site() { envval APP_URL; }

# Защита сайта стенда по BASIC_AUTH_USER: задан — весь сайт за Basic Auth, пусто — открыт, но не индексируется.
# Переписывает только начало своего .htaccess, копия правил магазина ниже не меняется.
# Уведомления ЮKassa приходят без пароля стенда: открыт только POST на один адрес. Приложение их содержимому
# не верит и спрашивает саму ЮKassa. THE_REQUEST не меняется при внутренней переадресации на index.php.
access() {
    local w; w=$(webroot)
    head -n1 "$w/.htaccess" | grep -q '^# Закрытый стенд' || die "в $w чужой .htaccess"
    if [[ -n $(envval BASIC_AUTH_USER) ]]; then
        [[ -s $root/shared/htpasswd && -s $root/shared/netrc ]] || die "нет пароля Basic Auth, сначала init"
        printf '%s\n' '# Закрытый стенд: весь сайт только по Basic Auth.' 'AuthType Basic' 'AuthName "VOVSUDA atelier stand"' \
            "AuthUserFile $root/shared/htpasswd" '<RequireAny>' 'Require valid-user' \
            'Require expr "%{THE_REQUEST} =~ m#^POST /atelier/yookassa HTTP/#"' '</RequireAny>' '' > "$w/.htaccess.new"
    else
        printf '%s\n' '# Закрытый стенд: вход без Basic Auth, в поиск не попадает.' \
            'Header always set X-Robots-Tag "noindex, nofollow"' '' > "$w/.htaccess.new"
    fi
    sed -n '/^# Ниже копия /,$p' "$w/.htaccess" >> "$w/.htaccess.new"
    chmod 644 "$w/.htaccess.new" && mv -f "$w/.htaccess.new" "$w/.htaccess"
}
# Пароль для запросов к стенду, только если Basic Auth включён.
auth=()
if [[ -f $env_file && -n $(envval BASIC_AUTH_USER) ]]; then auth=(--netrc-file "$root/shared/netrc"); fi

link_webroot() { # заглушка, .htaccess и ссылка на сборку в <webroot>/atelier
    local w; w=$(webroot)
    mkdir -p "$w/atelier"; chmod 755 "$w/atelier"
    printf "<?php\n// Код ателье вне веб-корня, см. atelier-app/deploy/stand.sh.\nrequire '%s/current/public/stage.php';\n" "$root" > "$w/atelier/index.php"
    cat > "$w/atelier/.htaccess" <<'EOF'
# Ателье: собранные ресурсы отдаются как есть, всё остальное в /atelier/ идёт в front controller вне веб-корня.
Options -Indexes +FollowSymLinks
DirectoryIndex index.php
RewriteEngine On
RewriteRule ^build/assets/[\w.-]+\.(?:js|css|woff2|jpg|png)$ - [END]
RewriteRule ^ index.php [END]
EOF
    chmod 644 "$w/atelier/index.php" "$w/atelier/.htaccess"
    ln -sfn "$root/current/public/atelier/build" "$w/atelier/build"
}

case $cmd in
init)
    need_env
    w=$(webroot)
    # Только свой веб-корень: чужой .htaccess (например, магазина) init не перезаписывает.
    if [[ -f $w/.htaccess ]] && ! head -n1 "$w/.htaccess" | grep -q '^# Закрытый стенд'; then
        die "в $w уже есть чужой .htaccess; init только для отдельного сайта стенда"
    fi
    mkdir -p "$root"/{releases,backups,state} "$root"/shared/storage/{app,logs} \
        "$root"/shared/storage/framework/{cache/data,views,sessions/staging}
    chmod 711 "$root" "$root/releases" "$root/shared"  # Apache читает код по полному пути, без листинга
    user=$(envval BASIC_AUTH_USER)
    if [[ -n $user ]]; then
        IFS= read -r pass || [[ -n ${pass:-} ]] || die "пароль Basic Auth ожидается в STDIN"
        [[ ${#pass} -ge 10 ]] || die "пароль Basic Auth короче 10 символов"
        printf '%s\n' "$pass" | htpasswd -i -B -c "$root/shared/htpasswd" "$user" 2>/dev/null
        chmod 644 "$root/shared/htpasswd"
        host=$(site); host=${host#https://}
        printf 'machine %s login %s password %s\n' "$host" "$user" "$pass" > "$root/shared/netrc"
    fi
    shop=$(envval ATELIER_SHOP_HTACCESS)
    {
        echo "# Закрытый стенд"
        if [[ -n $shop ]]; then
            echo "# Ниже копия $shop от $(date +%F): проверяем, что правила Битрикса не перехватывают /atelier/."
            cat "$shop"
        fi
    } > "$w/.htaccess"
    access
    if [[ -n $shop ]]; then # вместо ядра Битрикса — заглушки, по которым видно, куда ушёл запрос
        mkdir -p "$w/bitrix"
        printf '<?php\nhttp_response_code(404);\nheader("Content-Type: text/plain");\necho "bitrix-urlrewrite-stub\\n";\n' > "$w/bitrix/urlrewrite.php"
        printf '<?php\nhttp_response_code(404);\necho "bitrix-404-stub\\n";\n' > "$w/404.php"
        chmod 755 "$w/bitrix"; chmod 644 "$w/bitrix/urlrewrite.php" "$w/404.php"
    fi
    say "init: $root, веб-корень $w"
    ;;

release)
    need_env
    archive=$(cd "$(dirname "${1:?архив}")" && pwd)/$(basename "$1")
    id=$(date +%Y%m%d-%H%M%S)
    dir=$root/releases/$id
    mkdir -p "$dir"
    tar -xzf "$archive" -C "$dir"
    rev=$(cat "$dir/REVISION")
    mv "$dir" "$dir-${rev:0:12}"; id=$id-${rev:0:12}; dir=$root/releases/$id
    ln -s ../../shared/.env "$dir/.env"
    rm -rf "$dir/storage"; ln -s ../../shared/storage "$dir/storage"
    mkdir -p "$dir/bootstrap/cache"
    chmod -R go-w "$dir"; find "$dir" -type d -exec chmod 711 {} +; find "$dir" -type f -exec chmod 644 {} +
    chmod 755 "$dir/public" "$dir/public/atelier" "$dir/public/atelier/build" "$dir/public/atelier/build/assets"
    chmod 700 "$dir/bootstrap/cache"
    "$php" "$dir/artisan" env | grep -q staging || die "релиз не видит APP_ENV=staging"
    [[ -L $root/current ]] && bash "$0" "$root" backup "pre-$id"
    "$php" "$dir/artisan" migrate --force
    ln -sfn "releases/$id" "$root/current.new" && mv -Tf "$root/current.new" "$root/current"
    link_webroot
    access
    # PHP помнит прежний путь current до realpath_cache_ttl (120 с). Ждём, пока вход отдаёт сборку нового релиза.
    asset=$(grep -o '"file": *"assets/app-[^"]*\.js"' "$dir/public/atelier/build/manifest.json" | grep -o 'app-[^"]*\.js' | head -n1)
    for _ in $(seq 1 36); do
        curl -s --max-time 10 ${auth[@]+"${auth[@]}"} "$(site)/atelier/login" | grep -qF "$asset" && break
        sleep 5
    done
    # Новый файл через mv: bash дочитывает работающий скрипт по ходу выполнения.
    cp "$dir/deploy/stand.sh" "$root/stand.sh.new" && mv -f "$root/stand.sh.new" "$root/stand.sh"
    # Хранить 5 последних релизов, текущий не трогать.
    ls -1 "$root/releases" | sort | head -n -5 | while read -r old; do
        if [[ $root/releases/$old != "$(readlink -f "$root/current")" ]]; then rm -rf "${root:?}/releases/$old"; fi
    done
    say "release: current -> $id"
    ;;

access)
    need_env
    access
    say "access: Basic Auth $([[ ${#auth[@]} -gt 0 ]] && echo включён || echo выключен)"
    ;;

rollback)
    cur=$(basename "$(readlink -f "$root/current")")
    target=${1:-$(ls -1 "$root/releases" | sort | grep -B1 -x "$cur" | head -n1)}
    [[ -n $target && $target != "$cur" && -d $root/releases/$target ]] || die "нет релиза для отката (текущий $cur)"
    ln -sfn "releases/$target" "$root/current.new" && mv -Tf "$root/current.new" "$root/current"
    link_webroot
    say "rollback: current $cur -> $target. БД не менялась; чтобы вернуть и её:"
    say "  bash $0 $root restore \$(ls -d $root/backups/*-pre-$cur) --yes"
    ;;

backup)
    need_env
    label=${1:-daily}
    dir=$root/backups/$(date +%Y%m%d-%H%M%S)-$label
    mkdir -p "$dir"
    mysqldump --defaults-extra-file="$(mycnf)" --single-transaction --no-tablespaces --routines --triggers \
        --hex-blob "$(db)" | zstd -q -o "$dir/db.sql.zst"
    tar -C "$root/shared" -cf - .env storage/app | zstd -q -o "$dir/files.tar.zst"
    readlink "$root/current" > "$dir/RELEASE" || echo none > "$dir/RELEASE"
    datahash > "$dir/DATAHASH"
    counts > "$dir/COUNTS"
    (cd "$dir" && sha256sum db.sql.zst files.tar.zst RELEASE DATAHASH COUNTS > SHA256SUMS)
    # Хранить 14 дней; бэкапы перед релизом и восстановлением — не меньше 10 последних.
    find "$root/backups" -mindepth 1 -maxdepth 1 -type d -name '*-daily' -mtime +14 -exec rm -rf {} +
    ls -1d "$root"/backups/*-pre-* 2>/dev/null | sort | head -n -10 | xargs -r rm -rf
    say "backup: $dir ($(du -sh "$dir" | cut -f1)) $(cat "$dir/COUNTS")"
    ;;

restore)
    need_env
    src=$(cd "${1:?бэкап}" && pwd)
    [[ ${2:-} == --yes ]] || die "restore перезапишет БД $(db); повторите с --yes"
    (cd "$src" && sha256sum -c --quiet SHA256SUMS) || die "контрольные суммы бэкапа не сходятся"
    if mysql --defaults-extra-file="$(mycnf)" -N -e 'show tables' "$(db)" | grep -q .; then
        bash "$0" "$root" backup pre-restore
    fi
    zstd -qdc "$src/db.sql.zst" | mysql --defaults-extra-file="$(mycnf)" "$(db)" > /dev/null  # Percona печатает служебный SELECT 0
    zstd -qdc "$src/files.tar.zst" | tar -x -C "$root/shared" storage/app
    say "restore: $src -> БД $(db). .env из бэкапа не применяется, он лежит в files.tar.zst."
    bash "$0" "$root" compare "$src"
    ;;

compare)
    need_env
    src=${1:?бэкап}
    now=$(datahash)
    say "compare: бэкап $(cat "$src/COUNTS")"
    say "compare: сейчас $(counts)"
    [[ $now == "$(cat "$src/DATAHASH")" ]] || die "данные БД $(db) отличаются от бэкапа $src"
    say "compare: данные совпадают ($now)"
    ;;

monitor)
    need_env
    # ATELIER_MONITOR_URL — только для проверки письма о недоступности.
    to=$(envval ATELIER_ALERT_TO); from=$(envval MAIL_FROM_ADDRESS); url=${ATELIER_MONITOR_URL:-$(site)/atelier/up}
    state=$root/state/down
    mail() { printf 'From: %s\nTo: %s\nSubject: %s\nContent-Type: text/plain; charset=UTF-8\n\n%s\n' \
        "$from" "$to" "$1" "$2" | /usr/sbin/sendmail -t -i; }
    if body=$(curl -sS --max-time 20 ${auth[@]+"${auth[@]}"} "$url" 2>&1) && [[ $body == ok ]]; then
        if [[ -f $state ]]; then
            mail "Ателье, стенд: снова доступен" "$url отвечает ok с $(date '+%F %T'). Был недоступен с $(cat "$state")."
            rm -f "$state"
        fi
    else
        [[ -f $state ]] || date '+%F %T' > "$state"
        # Письмо при первом сбое и затем не чаще раза в час.
        if [[ ! -f $state.mailed || -n $(find "$state.mailed" -mmin +60) ]]; then
            mail "Ателье, стенд: недоступен" "$url не ответил ok с $(cat "$state"). Ответ: ${body:0:300}"
            touch "$state.mailed"
        fi
        exit 1
    fi
    rm -f "$state.mailed"
    ;;

check)
    need_env
    base=$(site); fails=0
    get() { curl -s --path-as-is --max-time 20 "$@"; }
    code() { get -o /dev/null -w '%{http_code}' "$@"; }
    expect() { # <что> <ожидается> <получено>
        local mark=OK; [[ $3 == "$2" ]] || { mark=FAIL; fails=$((fails + 1)); }
        printf '%-4s %-40s ждём %-24s есть %s\n' "$mark" "$1" "$2" "$3"
    }
    echo "== стенд $base"
    expect "POST /atelier/yookassa без Basic Auth" 200 "$(code -X POST -H 'Content-Type: application/json' -d '{}' "$base/atelier/yookassa")"
    if [[ ${#auth[@]} -gt 0 ]]; then # с Basic Auth без пароля открыт только POST уведомлений ЮKassa
        expect "/atelier/login без Basic Auth" 401 "$(code "$base/atelier/login")"
        expect "GET /atelier/yookassa без Basic Auth" 401 "$(code "$base/atelier/yookassa")"
        expect "POST /atelier/login без Basic Auth" 401 "$(code -X POST -d 'x=1' "$base/atelier/login")"
    else
        expect "запрет индексации" "noindex, nofollow" \
            "$(get -o /dev/null -D - "$base/atelier/login" | tr -d '\r' | sed -n 's/^x-robots-tag: //Ip')"
        expect "POST /atelier/login без CSRF" 419 "$(code -X POST -d 'x=1' "$base/atelier/login")"
    fi
    expect "http://…/atelier/login" 301 "$(code "${base/https:/http:}/atelier/login")"
    for spec in /atelier:301 /atelier/:200 /atelier/orders:302 /atelier/login:200 /atelier/zayavka:200 /atelier/kabinet:302 /atelier/kabinet/vhod:200 /atelier/oplata:200 /atelier/up:200 /atelier/nope:404 \
        /atelier/build/manifest.json:404 /atelier/index.php:404 /atelier/../composer.json:403 /catalog/:404 /:403; do
        expect "${spec%:*}" "${spec##*:}" "$(code ${auth[@]+"${auth[@]}"} "$base${spec%:*}")"
    done
    expect "/atelier/orders → куда" "$base/atelier/login" "$(get -o /dev/null -w '%{redirect_url}' ${auth[@]+"${auth[@]}"} "$base/atelier/orders")"
    expect "/atelier/up тело" ok "$(get ${auth[@]+"${auth[@]}"} "$base/atelier/up")"
    expect "/catalog/ тело (заглушка Битрикса)" bitrix-urlrewrite-stub "$(get ${auth[@]+"${auth[@]}"} "$base/catalog/")"
    asset=$(get ${auth[@]+"${auth[@]}"} "$base/atelier/login" | grep -o '/atelier/build/assets/[^"]*\.js' | head -n1)
    expect "${asset:-ссылка на js}" 200 "$(code ${auth[@]+"${auth[@]}"} "$base$asset")"
    # Фото главной: Apache отдаёт их по списку расширений в <webroot>/atelier/.htaccess.
    asset=/atelier/build/assets/$(cd "$root/current/public/atelier/build/assets" && ls -- *.jpg | head -n1)
    expect "$asset" 200 "$(code ${auth[@]+"${auth[@]}"} "$base$asset")"
    cookies=$(get -o /dev/null -D - ${auth[@]+"${auth[@]}"} "$base/atelier/login" | grep -i '^set-cookie' | tr -d '\r')
    for name in vovsuda_atelier_staging vovsuda_atelier_xsrf_staging; do
        line=$(grep -i "^set-cookie: $name=" <<< "$cookies" || true)
        attrs=$(grep -oiE 'path=/atelier;|secure|samesite=strict' <<< "$line" | tr '[:upper:]' '[:lower:]' | sort -u | tr '\n' ' ')
        expect "cookie $name" "path=/atelier; samesite=strict secure " "$attrs"
    done
    expect "cookie XSRF-TOKEN или Path=/" 0 "$(grep -ciE 'XSRF-TOKEN|path=/;' <<< "$cookies" || true)"
    # Учётки пилота: нет демо-почты и демо-паролей, есть действующий администратор.
    expect "сотрудники (atelier:staff-check)" 0 "$("$php" "$root/current/artisan" atelier:staff-check >&2 && echo 0 || echo 1)"
    # Ключ и справочники RetailCRM; без CRM_URL проверка проходит сразу.
    expect "RetailCRM (atelier:crm-check)" 0 "$("$php" "$root/current/artisan" atelier:crm-check >&2 && echo 0 || echo 1)"
    echo "== магазин (сверить до и после)"
    for p in / /catalog/ /basket/ /auth/ /personal/; do
        printf '%-30s %s %s %s\n' "https://vovsuda.com$p" "$(code "https://vovsuda.com$p")" \
            "$(get -o /dev/null -w '%{redirect_url}' "https://vovsuda.com$p")" \
            "$(get "https://vovsuda.com$p" | tr -d '\r\n' | grep -o '<title>[^<]*' | head -n1 | sed 's/<title>//')"
    done
    [[ $fails -eq 0 ]] || die "check: расхождений $fails"
    ;;

*) die "неизвестная команда $cmd" ;;
esac
