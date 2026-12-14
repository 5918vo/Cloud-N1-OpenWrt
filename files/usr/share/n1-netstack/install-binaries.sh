#!/bin/sh
# 可选：为 aarch64 / OpenWrt 下载 mihomo 与 mosdns 的静态二进制到持久化分区。
# 用法：
#   /usr/share/n1-netstack/install-binaries.sh            # 下载最新版
#   MIHOMO_TAG=v1.19.35 MOSDNS_TAG=v5.3.4 .../install-binaries.sh
# 需要：curl、jq、ca-bundle、tar、gzip、unzip（固件已内置）。
# 注意：脚本只下载到 /mnt/mmcblk2p4/net-stack，不写入仓库、不包含任何凭据。

set -eu

STACK="${N1_STACK:-/mnt/mmcblk2p4/net-stack}"
TMP="/tmp/n1-bin-$$"
PROXY="${N1_DOWNLOAD_PROXY:-}"

log() { printf '[install-binaries] %s\n' "$*"; }

cleanup() { rm -rf "$TMP"; }
trap cleanup EXIT INT TERM
mkdir -p "$TMP" "$STACK/mihomo" "$STACK/mosdns"

fetch() { # url out
    if [ -n "$PROXY" ]; then
        curl -fsSL --retry 3 --connect-timeout 10 --max-time 300 -x "$PROXY" "$1" -o "$2" && return 0
    fi
    curl -fsSL --retry 3 --connect-timeout 10 --max-time 300 "$1" -o "$2"
}

api_latest() { # repo -> tag
    curl -fsSL --retry 3 --connect-timeout 10 \
        "https://api.github.com/repos/$1/releases/latest" | jq -r '.tag_name'
}

MIHOMO_TAG="${MIHOMO_TAG:-$(api_latest MetaCubeX/mihomo)}"
MOSDNS_TAG="${MOSDNS_TAG:-$(api_latest IrineSistiana/mosdns)}"
[ -n "$MIHOMO_TAG" ] && [ "$MIHOMO_TAG" != "null" ] || { log "failed to resolve mihomo tag"; exit 1; }
[ -n "$MOSDNS_TAG" ] && [ "$MOSDNS_TAG" != "null" ] || { log "failed to resolve mosdns tag"; exit 1; }

log "mihomo $MIHOMO_TAG, mosdns $MOSDNS_TAG"

# mihomo: mihomo-linux-arm64-<tag>.gz
if [ -x "$STACK/mihomo/mihomo" ] && [ -z "${FORCE:-}" ]; then
    log "mihomo already present, skipping (FORCE=1 to replace)"
else
    fetch "https://github.com/MetaCubeX/mihomo/releases/download/${MIHOMO_TAG}/mihomo-linux-arm64-${MIHOMO_TAG}.gz" "$TMP/mihomo.gz"
    gzip -dc "$TMP/mihomo.gz" > "$TMP/mihomo"
    chmod 755 "$TMP/mihomo"
    "$TMP/mihomo" -v >/dev/null 2>&1 || { log "downloaded mihomo failed to run"; exit 1; }
    mv -f "$TMP/mihomo" "$STACK/mihomo/mihomo"
    log "installed $STACK/mihomo/mihomo"
fi

# mosdns: mosdns-linux-arm64.zip
if [ -x "$STACK/mosdns/mosdns" ] && [ -z "${FORCE:-}" ]; then
    log "mosdns already present, skipping (FORCE=1 to replace)"
else
    fetch "https://github.com/IrineSistiana/mosdns/releases/download/${MOSDNS_TAG}/mosdns-linux-arm64.zip" "$TMP/mosdns.zip"
    unzip -o -q "$TMP/mosdns.zip" -d "$TMP/mosdns"
    bin="$(find "$TMP/mosdns" -type f -name mosdns | head -n 1)"
    [ -n "$bin" ] || { log "mosdns binary not found in archive"; exit 1; }
    chmod 755 "$bin"
    mv -f "$bin" "$STACK/mosdns/mosdns"
    log "installed $STACK/mosdns/mosdns"
fi

log "done. Reboot or run: /etc/init.d/n1-netstack restart"
