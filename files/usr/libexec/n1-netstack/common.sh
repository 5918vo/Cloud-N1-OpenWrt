#!/bin/sh
# common.sh — n1-netstack-ctl 公共路径常量、脱敏过滤、JSON 与事务辅助函数
# POSIX /bin/sh 兼容 OpenWrt 25.12（BusyBox ash + jq + ucode）

STACK_DIR="/mnt/mmcblk2p4/net-stack"
CONFIG_DIR="$STACK_DIR/config"
MOSDNS_DIR="$STACK_DIR/mosdns"
MOSDNS_BIN="$MOSDNS_DIR/mosdns"
MOSDNS_CONF="$MOSDNS_DIR/config/config.yaml"
MOSDNS_TPL="/usr/share/n1-netstack/templates/mosdns/config/config.yaml"
MOSDNS_CFG_DIR="$MOSDNS_DIR/config"
MOSDNS_RULES_DIR="$MOSDNS_DIR/rules"
MIHOMO_DIR="$STACK_DIR/mihomo"
MIHOMO_BIN="$MIHOMO_DIR/mihomo"
MIHOMO_HEADER="$MIHOMO_DIR/header.yaml"
MIHOMO_CONF="$MIHOMO_DIR/config.yaml"
MIHOMO_SECRET_FILE="$MIHOMO_DIR/.api-secret"
MIHOMO_SUB_FILE="$MIHOMO_DIR/.sub-url"
TPROXY_DIR="$STACK_DIR/tproxy"
TPROXY_SCRIPT="$TPROXY_DIR/setup-tproxy.sh"
TPROXY_CONF="$CONFIG_DIR/tproxy.conf"
WATCHDOG_SCRIPT="$STACK_DIR/scripts/watchdog.sh"
WATCHDOG_CONF="$CONFIG_DIR/watchdog.conf"
UPDATE_RULES_SCRIPT="$STACK_DIR/scripts/update-rules-and-sub.sh"
MAGPIE_DIR="/mnt/mmcblk2p4/model-gateway"
MAGPIE_BIN="$MAGPIE_DIR/bin/magpie"
UPDATE_MAGPIE_SCRIPT="$MAGPIE_DIR/scripts/update-magpie.sh"
CF_DIR="$STACK_DIR/cloudflared"
CF_CONF="$CF_DIR/config.yml"
CF_TOKEN_FILE="$CF_DIR/.tunnel-token"
CRONTAB_FILE="/etc/crontabs/root"

WATCH_STATE="/tmp/n1-watchdog-state/last.json"
WATCH_DRY_STATE="/tmp/n1-watchdog-state/dry/last.json"
MOSDNS_LOG="/tmp/mosdns.log"
WATCH_LOG="/tmp/n1-watchdog.log"
UPDATE_LOG="/tmp/n1-update.log"
MANUAL_LOG="/tmp/n1-update-manual.log"
MANUAL_LOCK="/tmp/n1-update-manual.lock"
MAGPIE_LOG="/tmp/magpie.log"
MAGPIE_UPDATE_LOG="/tmp/magpie-update.log"
MAGPIE_MANUAL_LOCK="/tmp/n1-magpie-manual.lock"
CF_LOG="/tmp/cloudflared.log"
SNAPSHOT_FILE="/tmp/n1-config-snapshot.tar.gz"

run_tmo() {
	_t="$1"
	shift
	if command -v timeout >/dev/null 2>&1; then
		timeout "$_t" "$@"
	else
		"$@"
	fi
}

jstr() {
	printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g' | tr -d '\000-\037'
}

# 安全脱敏：清除日志或错误输出中的密钥、Token、订阅 URL、私钥、Bearer 等敏感片段
redact_stream() {
	sed -E \
		-e 's/([?&](k|key|token|secret|password|passwd|auth|sub|access_token)=)[^&[:space:]"'"'"']+/\1[REDACTED]/gi' \
		-e 's/(Bearer[[:space:]]+)[A-Za-z0-9._~+\/-]+/\1[REDACTED]/gi' \
		-e 's/((api[-_]?secret|api[-_]?key|gateway[-_]?key|web[-_]?key|tunnel[-_]?token|secret|password|passwd|token)[[:space:]]*[:=][[:space:]]*)["'"'"']?[^[:space:],}"'"'"']+["'"'"']?/\1[REDACTED]/gi' \
		-e 's#(https?://[^[:space:]"'"'"']*(sub|token|key|secret|pass|subscribe|link)[^[:space:]"'"'"']*)#[REDACTED_URL]#gi' \
		-e 's/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(\.[A-Za-z0-9_-]*)?/[REDACTED_JWT]/g' \
		-e '/BEGIN [A-Z0-9 ]*PRIVATE KEY/d' \
		-e '/END [A-Z0-9 ]*PRIVATE KEY/d'
}

json_ok() {
	_msg="$1"
	if command -v jq >/dev/null 2>&1; then
		jq -cn --arg msg "$_msg" '{ok: true, message: $msg}'
	else
		printf '{"ok":true,"message":"%s"}\n' "$(jstr "$_msg")"
	fi
}

json_err() {
	_msg="$(printf '%s' "$1" | redact_stream)"
	if command -v jq >/dev/null 2>&1; then
		jq -cn --arg msg "$_msg" '{ok: false, message: $msg}'
	else
		printf '{"ok":false,"message":"%s"}\n' "$(jstr "$_msg")"
	fi
}

# 读取输入 payload 到临时文件，支持：
#   1) --stdin 或 -        从 stdin 读取
#   2) --file /tmp/n1-payload-*  从受限 /tmp 文件读取
#   3) 直接 JSON 参数（LuCI fs.exec 通过 execve argv 直传）
read_payload_to_file() {
	_out="$(mktemp /tmp/n1-in.XXXXXX 2>/dev/null)" || return 1
	chmod 600 "$_out" 2>/dev/null || true
	case "${1:-}" in
	""|-|--stdin)
		cat > "$_out"
		;;
	--file)
		_src="${2:-}"
		case "$_src" in
		/tmp/n1-payload-*)
			case "$_src" in
			*..*) rm -f "$_out"; return 2 ;;
			esac
			if [ -r "$_src" ] && [ ! -L "$_src" ]; then
				cat "$_src" > "$_out"
			else
				rm -f "$_out"
				return 2
			fi
			;;
		*)
			rm -f "$_out"
			return 2
			;;
		esac
		;;
	*)
		printf '%s' "$1" > "$_out"
		;;
	esac
	printf '%s\n' "$_out"
}

pid_of() {
	pidof "$1" 2>/dev/null | awk '{print $1}'
}

rss_of_pid() {
	[ -n "${1:-}" ] && [ -r "/proc/$1/status" ] || { echo 0; return; }
	awk '/^VmRSS:/ {print $2; found=1} END {if (!found) print 0}' "/proc/$1/status" 2>/dev/null
}

svc_enabled() {
	_svc="$1"
	if [ -x "/etc/init.d/$_svc" ] && "/etc/init.d/$_svc" enabled >/dev/null 2>&1; then
		echo true
	else
		echo false
	fi
}

nft_table_exists() {
	nft list table "$1" "$2" >/dev/null 2>&1
}

# 获取指定 PID 监听的端口列表（逗号分隔，去重排序）
ports_of_pid() {
	_pid="$1"
	[ -n "$_pid" ] || return 0
	netstat -lntup 2>/dev/null | awk -v p="${_pid}/" '
		index($NF, p) == 1 {
			addr = $4
			sub(/.*:/, "", addr)
			if (addr ~ /^[0-9]+$/ && !seen[addr]++) {
				ports[++n] = addr
			}
		}
		END {
			for (i = 1; i <= n; i++) {
				printf "%s%s", (i > 1 ? "," : ""), ports[i]
			}
		}
	'
}

ports_to_json_array() {
	_csv="$1"
	if [ -z "$_csv" ]; then
		echo "[]"
		return
	fi
	printf '%s\n' "$_csv" | tr ',' '\n' | sort -n -u | jq -R . | jq -cs .
}

file_mtime() {
	[ -f "$1" ] || { echo ""; return; }
	date -r "$1" '+%Y-%m-%d %H:%M:%S' 2>/dev/null || echo ""
}

file_epoch() {
	[ -f "$1" ] || { echo 0; return; }
	date -r "$1" +%s 2>/dev/null || echo 0
}

file_lines() {
	[ -f "$1" ] || { echo 0; return; }
	wc -l < "$1" 2>/dev/null | tr -d ' '
}

file_bytes() {
	[ -f "$1" ] || { echo 0; return; }
	wc -c < "$1" 2>/dev/null | tr -d ' '
}

# 原子替换目标文件并保留 .bak 备份
atomic_replace_with_bak() {
	_src="$1"
	_dst="$2"
	_mode="${3:-644}"
	_dir="$(dirname "$_dst")"
	mkdir -p "$_dir" 2>/dev/null || return 1
	if [ -f "$_dst" ]; then
		cp -p "$_dst" "${_dst}.bak" || return 1
	fi
	cp "$_src" "${_dst}.tmp" || return 1
	chmod "$_mode" "${_dst}.tmp" 2>/dev/null || true
	mv -f "${_dst}.tmp" "$_dst" || return 1
	return 0
}

rollback_from_bak() {
	_dst="$1"
	if [ -f "${_dst}.bak" ]; then
		mv -f "${_dst}.bak" "$_dst"
		return 0
	fi
	return 1
}

read_mihomo_secret() {
	[ -r "$MIHOMO_SECRET_FILE" ] || return 0
	head -n 1 "$MIHOMO_SECRET_FILE" 2>/dev/null | tr -d '\r\n'
}

now_ms() {
	if command -v ucode >/dev/null 2>&1; then
		ucode -e 'let t = clock(true); printf("%d", t[0]*1000 + int(t[1]/1000000));' 2>/dev/null && return
	fi
	awk '{printf "%d", $1 * 1000}' /proc/uptime 2>/dev/null || echo 0
}
