#!/bin/sh
# n1-netstack setup：把固件内置的旁路由模板安装到持久化分区。
# 幂等：只补齐缺失的文件，绝不覆盖已存在的用户配置。
# 由 /etc/init.d/n1-netstack 在每次开机（rcS 末尾）调用。

set -u

STACK="/mnt/mmcblk2p4/net-stack"
SRC="/usr/share/n1-netstack/templates"
LOG_TAG="n1-netstack"

log() {
    printf '[%s] %s\n' "$LOG_TAG" "$*"
    if command -v logger >/dev/null 2>&1; then
        logger -t "$LOG_TAG" "$*" 2>/dev/null || true
    fi
}

# 等持久化分区就绪（最多 ~15s）
i=0
while [ ! -d "$STACK" ] && [ "$i" -lt 15 ]; do
    i=$((i + 1))
    sleep 1
done

if [ ! -d "$STACK" ]; then
    # 分区未挂载：可能是全新设备尚未创建共享分区，静默跳过。
    log "shared partition /mnt/mmcblk2p4 not mounted; skipping net-stack setup"
    exit 0
fi

mkdir -p \
    "$STACK/mihomo" \
    "$STACK/mosdns/config" \
    "$STACK/mosdns/rules" \
    "$STACK/mosdns/cache" \
    "$STACK/scripts" \
    "$STACK/tproxy" || exit 1

# install_if_missing <src> <dst> <mode>
install_if_missing() {
    src="$1"
    dst="$2"
    mode="$3"
    [ -f "$src" ] || return 0
    if [ ! -e "$dst" ]; then
        cp "$src" "$dst" || return 1
        chmod "$mode" "$dst" 2>/dev/null || true
        log "installed ${dst#$STACK/}"
    fi
    return 0
}

# mosdns 规则/域名表种子（随后由 update-rules-and-sub.sh 全量刷新）
install_if_missing "$SRC/mosdns/config/config.yaml"          "$STACK/mosdns/config/config.yaml"          644
install_if_missing "$SRC/mosdns/config/ads.txt"              "$STACK/mosdns/config/ads.txt"              644
install_if_missing "$SRC/mosdns/config/whitelist.txt"        "$STACK/mosdns/config/whitelist.txt"        644
install_if_missing "$SRC/mosdns/config/blacklist.txt"        "$STACK/mosdns/config/blacklist.txt"        644
install_if_missing "$SRC/mosdns/config/china_domain_list.txt" "$STACK/mosdns/config/china_domain_list.txt" 644
install_if_missing "$SRC/mosdns/rules/china_ip_list.txt"     "$STACK/mosdns/rules/china_ip_list.txt"     644
install_if_missing "$SRC/mosdns/rules/gfw_domains.txt"       "$STACK/mosdns/rules/gfw_domains.txt"       644
install_if_missing "$SRC/tproxy/setup-tproxy.sh"             "$STACK/tproxy/setup-tproxy.sh"             755
install_if_missing "$SRC/scripts/update-rules-and-sub.sh"    "$STACK/scripts/update-rules-and-sub.sh"    755
install_if_missing "$SRC/scripts/watchdog.sh"            "$STACK/scripts/watchdog.sh"                755
install_if_missing "$SRC/scripts/n1-watchdog"             "$STACK/scripts/n1-watchdog"                 755

# cron 任务（更新 + 探活）来自固件 /etc/crontabs/root，重载一次以立即生效
[ -f /etc/crontabs/root ] && /etc/init.d/cron reload 2>/dev/null

# mihomo 本地 API 密钥（仅存在于持久化分区；缺失时随机生成）
SECRET_FILE="$STACK/mihomo/.api-secret"
if [ ! -s "$SECRET_FILE" ]; then
    head -c 32 /dev/urandom | base64 | tr -d '\n\r=+/?&' | cut -c1-32 > "$SECRET_FILE" 2>/dev/null || \
        printf '%s' "$(date +%s)-$$-$RANDOM" > "$SECRET_FILE"
    chmod 600 "$SECRET_FILE"
    log "generated mihomo api secret"
fi
API_SECRET="$(head -n 1 "$SECRET_FILE" 2>/dev/null | tr -d '\r\n')"

# header.yaml / config.yaml：用真实密钥替换占位符，只写一次
if [ ! -f "$STACK/mihomo/header.yaml" ]; then
    tmp="$STACK/mihomo/header.yaml.tmp"
    sed "s|__API_SECRET__|$API_SECRET|g" "$SRC/mihomo/header.yaml" > "$tmp" && \
        chmod 600 "$tmp" && mv -f "$tmp" "$STACK/mihomo/header.yaml" && \
        log "installed mihomo/header.yaml"
fi

# 无订阅时也要能启动：生成一个纯直连的最小 config.yaml
if [ ! -f "$STACK/mihomo/config.yaml" ]; then
    cp "$STACK/mihomo/header.yaml" "$STACK/mihomo/config.yaml" && \
        printf '\nproxies: []\nproxy-groups: []\nrules:\n  - MATCH,DIRECT\n' >> "$STACK/mihomo/config.yaml" && \
        chmod 600 "$STACK/mihomo/config.yaml" && \
        log "installed mihomo/config.yaml (direct-only)"
fi

# 根据二进制是否就位启用服务
MIHOMO_BIN="$STACK/mihomo/mihomo"
MOSDNS_BIN="$STACK/mosdns/mosdns"
[ -x "$MIHOMO_BIN" ] && /etc/init.d/mihomo enable 2>/dev/null
[ -x "$MOSDNS_BIN" ] && /etc/init.d/mosdns enable 2>/dev/null

if [ -x "$MIHOMO_BIN" ] && [ -x "$MOSDNS_BIN" ]; then
    # 正常开机时 90/95/96 已启动，这里只补首次安装的情况
    pidof mihomo >/dev/null 2>&1 || { log "starting mihomo"; /etc/init.d/mihomo start; }
    pidof mosdns >/dev/null 2>&1 || { log "starting mosdns"; /etc/init.d/mosdns start; }
    /etc/init.d/n1-tproxy enable 2>/dev/null
    sleep 2
    if ! nft list table ip n1_tproxy >/dev/null 2>&1; then
        log "starting n1-tproxy"
        /etc/init.d/n1-tproxy start
    fi
else
    log "mihomo/mosdns binaries missing under $STACK; services not enabled"
    log "place static aarch64 binaries there or run /usr/share/n1-netstack/install-binaries.sh"
fi

exit 0
