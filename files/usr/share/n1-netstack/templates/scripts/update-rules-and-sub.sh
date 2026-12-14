#!/bin/sh
# Weekly auto-updater for N1 mosdns rules + n1-tproxy + mihomo subscription
# Usage: update-rules-and-sub.sh [--all | --rules-only | --sub-only]
# All staging happens in /tmp (RAM) to protect eMMC; validates and rolls back on failure.

set -u

MODE="all"
case "${1:-}" in
    ""|--all) MODE="all" ;;
    --rules-only) MODE="rules" ;;
    --sub-only) MODE="sub" ;;
    *)
        echo "Usage: $0 [--all|--rules-only|--sub-only]" >&2
        exit 2
        ;;
esac

STACK_DIR="/mnt/mmcblk2p4/net-stack"
MOSDNS_DIR="$STACK_DIR/mosdns"
MIHOMO_DIR="$STACK_DIR/mihomo"
PROXY="http://127.0.0.1:7890"
WORK_DIR="/tmp/n1-update"

log() {
    printf '[%s] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"
}

cleanup() {
    rm -rf "$WORK_DIR"
}
trap cleanup EXIT INT TERM

rm -rf "$WORK_DIR"
mkdir -p "$WORK_DIR/rules" "$WORK_DIR/mihomo-check"

# Helper: download URL to output file
# Args: url out_file mode (direct-first | proxy-first) [user_agent]
download_file() {
    url="$1"
    out="$2"
    order="$3"
    ua="${4:-curl/n1-updater}"

    if [ "$order" = "direct-first" ]; then
        if curl -fsSL --retry 2 --connect-timeout 10 --max-time 45 -A "$ua" "$url" -o "$out" 2>/dev/null; then
            return 0
        fi
        if curl -fsSL --retry 2 --connect-timeout 10 --max-time 45 -x "$PROXY" -A "$ua" "$url" -o "$out" 2>/dev/null; then
            return 0
        fi
    else
        if curl -fsSL --retry 2 --connect-timeout 10 --max-time 45 -x "$PROXY" -A "$ua" "$url" -o "$out" 2>/dev/null; then
            return 0
        fi
        if curl -fsSL --retry 2 --connect-timeout 10 --max-time 45 -A "$ua" "$url" -o "$out" 2>/dev/null; then
            return 0
        fi
    fi
    return 1
}

# Helper: atomic same-filesystem replace with .prev backup
atomic_install() {
    src="$1"
    dst="$2"
    if [ -f "$dst" ]; then
        cp -p "$dst" "${dst}.prev" || return 1
    fi
    cp "$src" "${dst}.tmp" || return 1
    chmod 644 "${dst}.tmp"
    mv -f "${dst}.tmp" "$dst" || return 1
    return 0
}

# Probe local mosdns (127.0.0.1:53)
probe_mosdns() {
    i=0
    while [ "$i" -lt 3 ]; do
        if nslookup www.baidu.com 127.0.0.1 >/dev/null 2>&1 && \
           nslookup www.google.com 127.0.0.1 >/dev/null 2>&1; then
            return 0
        fi
        i=$((i + 1))
        sleep 2
    done
    return 1
}

# Probe local mihomo proxy (127.0.0.1:7890 -> 204)
probe_mihomo() {
    i=0
    while [ "$i" -lt 3 ]; do
        code=$(curl -sS -o /dev/null -w '%{http_code}' --connect-timeout 8 --max-time 15 -x "$PROXY" "http://www.gstatic.com/generate_204" 2>/dev/null || echo "000")
        if [ "$code" = "204" ]; then
            return 0
        fi
        i=$((i + 1))
        sleep 2
    done
    return 1
}

update_rules() {
    log "=== [A] Updating mosdns rules & n1-tproxy ==="
    updated_list=""
    tproxy_need_reload=0
    any_failed=0

    # 1. ads.txt
    f="$WORK_DIR/rules/ads.txt"
    if download_file "https://anti-ad.net/domains.txt" "$f" "direct-first"; then
        tr -d '\r' < "$f" > "${f}.clean" && mv -f "${f}.clean" "$f"
        lines=$(wc -l < "$f" | tr -d ' ')
        if [ "$lines" -ge 50000 ] && ! grep -qi '<html' "$f"; then
            log "OK ads.txt validated: ${lines} lines"
            updated_list="$updated_list $f:$MOSDNS_DIR/config/ads.txt"
        else
            log "WARN ads.txt failed validation (lines=${lines} or contains HTML), skipping"
            any_failed=1
        fi
    else
        log "WARN ads.txt download failed, skipping"
        any_failed=1
    fi

    # 2. china_domain_list.txt
    f="$WORK_DIR/rules/china_domain_list.txt"
    if download_file "https://raw.githubusercontent.com/pmkol/easymosdns/rules/china_domain_list.txt" "$f" "proxy-first"; then
        tr -d '\r' < "$f" > "${f}.clean" && mv -f "${f}.clean" "$f"
        lines=$(wc -l < "$f" | tr -d ' ')
        if [ "$lines" -ge 20000 ] && ! grep -qi '<html' "$f"; then
            log "OK china_domain_list.txt validated: ${lines} lines"
            updated_list="$updated_list $f:$MOSDNS_DIR/config/china_domain_list.txt"
        else
            log "WARN china_domain_list.txt failed validation (lines=${lines} or contains HTML), skipping"
            any_failed=1
        fi
    else
        log "WARN china_domain_list.txt download failed, skipping"
        any_failed=1
    fi

    # 3. china_ip_list.txt
    f="$WORK_DIR/rules/china_ip_list.txt"
    if download_file "https://raw.githubusercontent.com/Loyalsoldier/geoip/release/text/cn.txt" "$f" "proxy-first"; then
        tr -d '\r' < "$f" > "${f}.clean" && mv -f "${f}.clean" "$f"
        lines=$(wc -l < "$f" | tr -d ' ')
        v4_cnt=$(grep -c '\.' "$f" 2>/dev/null || echo 0)
        v6_cnt=$(grep -c ':' "$f" 2>/dev/null || echo 0)
        if [ "$lines" -ge 3000 ] && [ "$v4_cnt" -ge 1000 ] && [ "$v6_cnt" -ge 100 ] && ! grep -qi '<html' "$f"; then
            log "OK china_ip_list.txt validated: ${lines} lines (v4=${v4_cnt}, v6=${v6_cnt})"
            updated_list="$updated_list $f:$MOSDNS_DIR/rules/china_ip_list.txt"
            tproxy_need_reload=1
        else
            log "WARN china_ip_list.txt failed validation (lines=${lines}, v4=${v4_cnt}, v6=${v6_cnt}), skipping"
            any_failed=1
        fi
    else
        log "WARN china_ip_list.txt download failed, skipping"
        any_failed=1
    fi

    # 4. gfw_domains.txt
    f="$WORK_DIR/rules/gfw_domains.txt"
    if download_file "https://raw.githubusercontent.com/Loyalsoldier/v2ray-rules-dat/release/gfw.txt" "$f" "proxy-first"; then
        tr -d '\r' < "$f" > "${f}.clean" && mv -f "${f}.clean" "$f"
        lines=$(wc -l < "$f" | tr -d ' ')
        if [ "$lines" -ge 3000 ] && ! grep -qi '<html' "$f"; then
            log "OK gfw_domains.txt validated: ${lines} lines"
            updated_list="$updated_list $f:$MOSDNS_DIR/rules/gfw_domains.txt"
        else
            log "WARN gfw_domains.txt failed validation (lines=${lines} or contains HTML), skipping"
            any_failed=1
        fi
    else
        log "WARN gfw_domains.txt download failed, skipping"
        any_failed=1
    fi

    if [ -z "$updated_list" ]; then
        log "WARN No rule files validated; keeping existing live rules untouched"
        return 1
    fi

    applied_dsts=""
    for pair in $updated_list; do
        src="${pair%%:*}"
        dst="${pair#*:}"
        if atomic_install "$src" "$dst"; then
            applied_dsts="$applied_dsts $dst"
        else
            log "ERROR Failed installing $dst"
            any_failed=1
        fi
    done

    log "Restarting mosdns..."
    /etc/init.d/mosdns restart
    sleep 2

    if [ "$tproxy_need_reload" -eq 1 ]; then
        log "Reloading n1-tproxy bypass_v4..."
        /etc/init.d/n1-tproxy reload
    fi

    if probe_mosdns; then
        log "OK mosdns live DNS probe passed (127.0.0.1:53)"
        return "$any_failed"
    else
        log "ERROR mosdns live DNS probe FAILED! Rolling back all updated rule files..."
        for dst in $applied_dsts; do
            if [ -f "${dst}.prev" ]; then
                mv -f "${dst}.prev" "$dst"
                log "Rolled back $dst"
            fi
        done
        /etc/init.d/mosdns restart
        if [ "$tproxy_need_reload" -eq 1 ]; then
            /etc/init.d/n1-tproxy reload
        fi
        sleep 2
        if probe_mosdns; then
            log "Rollback succeeded; mosdns restored"
        else
            log "CRITICAL mosdns still unhealthy after rollback"
        fi
        return 1
    fi
}

update_sub() {
    log "=== [B] Updating mihomo subscription ==="
    SUB_URL_FILE="$MIHOMO_DIR/.sub-url"
    HEADER_FILE="$MIHOMO_DIR/header.yaml"
    SECRET_FILE="$MIHOMO_DIR/.api-secret"
    LIVE_CONF="$MIHOMO_DIR/config.yaml"

    if [ ! -f "$SUB_URL_FILE" ]; then
        log "SKIP .sub-url not found"
        return 0
    fi

    SUB_URL=$(awk 'NF {print $1; exit}' "$SUB_URL_FILE" | tr -d '\r\n')
    case "$SUB_URL" in
        http://*|https://*) ;;
        *)
            log "SKIP .sub-url does not contain a valid http(s) URL"
            return 0
            ;;
    esac

    if [ ! -f "$HEADER_FILE" ]; then
        log "ERROR header.yaml not found at $HEADER_FILE"
        return 1
    fi

    RAW_SUB="$WORK_DIR/sub-raw.yaml"
    if ! download_file "$SUB_URL" "$RAW_SUB" "direct-first" "clash.meta"; then
        log "ERROR subscription download failed; keeping existing mihomo config"
        return 1
    fi
    tr -d '\r' < "$RAW_SUB" > "${RAW_SUB}.clean" && mv -f "${RAW_SUB}.clean" "$RAW_SUB"

    if grep -qi '<html' "$RAW_SUB"; then
        log "ERROR subscription response looks like HTML; aborting"
        return 1
    fi

    if ! grep -q '^proxies:' "$RAW_SUB"; then
        log "ERROR subscription missing top-level proxies: key; aborting"
        return 1
    fi

    PROXY_CNT=$(awk '
        /^proxies:/ { in_p=1; next }
        /^[a-zA-Z0-9_-]+:/ { if (in_p) exit }
        in_p && /^[[:space:]]*-[[:space:]]/ { c++ }
        END { print c + 0 }
    ' "$RAW_SUB")

    if [ "$PROXY_CNT" -lt 5 ]; then
        log "ERROR subscription proxy count too low (${PROXY_CNT} < 5); aborting"
        return 1
    fi
    log "OK subscription downloaded & validated: ${PROXY_CNT} proxies"

    # Build candidate config = header.yaml (with synced secret) + selected top-level sections from sub-raw.yaml
    API_SECRET=""
    if [ -f "$SECRET_FILE" ]; then
        API_SECRET=$(head -n 1 "$SECRET_FILE" | tr -d '\r\n')
    fi

    CAND_DIR="$WORK_DIR/mihomo-check"
    CAND_CONF="$CAND_DIR/config.yaml"

    if [ -n "$API_SECRET" ]; then
        awk -v sec="$API_SECRET" '
            /^secret:/ { next }
            /^external-controller:/ {
                print $0
                print "secret: \"" sec "\""
                next
            }
            { print }
        ' "$HEADER_FILE" > "$CAND_CONF"
    else
        cat "$HEADER_FILE" > "$CAND_CONF"
    fi

    printf '\n' >> "$CAND_CONF"

    # Extract proxies, proxy-groups, proxy-providers, rule-providers, rules sections from subscription
    awk '
        /^(proxies|proxy-groups|proxy-providers|rule-providers|rules):/ { keep=1; print; next }
        /^[a-zA-Z0-9_-]+:/ { keep=0; next }
        keep { print }
    ' "$RAW_SUB" >> "$CAND_CONF"

    # Symlink geo databases for mihomo -t validation
    for gf in Country.mmdb ASN.mmdb geoip.dat geosite.dat; do
        [ -f "$MIHOMO_DIR/$gf" ] && ln -sf "$MIHOMO_DIR/$gf" "$CAND_DIR/$gf"
    done

    if ! "$MIHOMO_DIR/mihomo" -t -d "$CAND_DIR" >/tmp/n1-mihomo-test.out 2>&1; then
        log "ERROR mihomo -t syntax check FAILED; keeping existing config"
        tail -n 10 /tmp/n1-mihomo-test.out | while IFS= read -r l; do log "  mihomo-t: $l"; done
        rm -f /tmp/n1-mihomo-test.out
        return 1
    fi
    rm -f /tmp/n1-mihomo-test.out
    log "OK mihomo -t candidate config test passed"

    # Backup live config and atomically replace
    cp -p "$LIVE_CONF" "${LIVE_CONF}.prev" || return 1
    cp "$CAND_CONF" "${LIVE_CONF}.tmp" || return 1
    chmod 600 "${LIVE_CONF}.tmp"
    mv -f "${LIVE_CONF}.tmp" "$LIVE_CONF" || return 1

    # Hot reload via 9095 API
    RELOAD_OK=0
    if [ -n "$API_SECRET" ]; then
        http_code=$(curl -sS -o /dev/null -w '%{http_code}' -X PUT \
            -H "Authorization: Bearer ${API_SECRET}" \
            -H "Content-Type: application/json" \
            -d "{\"path\":\"${LIVE_CONF}\"}" \
            "http://127.0.0.1:9095/configs?force=true" 2>/dev/null || echo "000")
    else
        http_code=$(curl -sS -o /dev/null -w '%{http_code}' -X PUT \
            -H "Content-Type: application/json" \
            -d "{\"path\":\"${LIVE_CONF}\"}" \
            "http://127.0.0.1:9095/configs?force=true" 2>/dev/null || echo "000")
    fi

    if [ "$http_code" = "204" ] || [ "$http_code" = "200" ]; then
        RELOAD_OK=1
        log "OK mihomo hot reload succeeded (HTTP ${http_code})"
    else
        log "WARN mihomo API hot reload returned HTTP ${http_code}"
    fi

    sleep 2
    if [ "$RELOAD_OK" -eq 1 ] && probe_mihomo; then
        log "OK mihomo live proxy probe passed (127.0.0.1:7890 -> 204)"
        return 0
    fi

    log "ERROR mihomo reload or proxy probe FAILED! Rolling back config.yaml..."
    mv -f "${LIVE_CONF}.prev" "$LIVE_CONF"
    if [ -n "$API_SECRET" ]; then
        curl -sS -o /dev/null -X PUT \
            -H "Authorization: Bearer ${API_SECRET}" \
            -H "Content-Type: application/json" \
            -d "{\"path\":\"${LIVE_CONF}\"}" \
            "http://127.0.0.1:9095/configs?force=true" 2>/dev/null || /etc/init.d/mihomo restart
    else
        /etc/init.d/mihomo restart
    fi
    sleep 2
    if probe_mihomo; then
        log "Rollback succeeded; mihomo proxy restored"
    else
        log "CRITICAL mihomo proxy still unhealthy after rollback"
    fi
    return 1
}

RC=0
log "Starting N1 auto-update (mode=${MODE})"
if [ "$MODE" = "all" ] || [ "$MODE" = "rules" ]; then
    update_rules || RC=1
fi
if [ "$MODE" = "all" ] || [ "$MODE" = "sub" ]; then
    update_sub || RC=1
fi
log "Finished N1 auto-update (exit=${RC})"
exit "$RC"
