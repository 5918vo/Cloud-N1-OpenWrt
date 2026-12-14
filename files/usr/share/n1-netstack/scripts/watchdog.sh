#!/bin/sh
# n1-watchdog.sh — N1 旁路由轻量探活自愈守护
#
# 设计约束:
#   * 所有状态/日志只写 /tmp（零 eMMC 写入）
#   * 每 2 分钟跑一次（cron），单实例（flock）
#   * 规则/订阅热重载期间（update-rules-and-sub.sh 在跑）直接跳过
#   * 连续失败 2 次才重启；任意一次成功即清零
#   * 同一服务 600s 内最多自动重启 2 次，超限只记 [COOLDOWN]
#
# 用法:
#   watchdog.sh             正常探活（cron 用）
#   watchdog.sh --dry-run   只探活、不重启（状态写入独立目录，可反复演练）
#
# 测试钩子（仅排障用，cron 不会设置）:
#   WD_FORCE_FAIL="mosdns"  强制把指定服务判为失败（逗号分隔多个）

STATE_DIR=/tmp/n1-watchdog-state
LOG=/tmp/n1-watchdog.log
LOCK=/tmp/n1-watchdog.lock

LOG_MAX=200
LOG_KEEP=100
FAIL_THRESHOLD=2
COOLDOWN_WINDOW=600
COOLDOWN_MAX=2
DNS_TIMEOUT=3

DRY=0
case "${1:-}" in
	"") ;;
	--dry-run|--check-only) DRY=1 ;;
	*) echo "usage: $0 [--dry-run]" >&2; exit 2 ;;
esac
[ "$DRY" = 1 ] && STATE_DIR="$STATE_DIR/dry"

# ---------- 日志 ----------
trim_log() {
	[ -f "$LOG" ] || return 0
	n=$(wc -l <"$LOG" 2>/dev/null || echo 0)
	[ "${n:-0}" -gt "$LOG_MAX" ] || return 0
	tail -n "$LOG_KEEP" "$LOG" >"$LOG.trim" 2>/dev/null && cat "$LOG.trim" >"$LOG"
	rm -f "$LOG.trim"
}

log() {
	printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*" >>"$LOG" 2>/dev/null
	trim_log
}

# ---------- 单实例 + 避让自动更新 ----------
mkdir -p "$STATE_DIR" 2>/dev/null

exec 9>"$LOCK" 2>/dev/null || exit 0
flock -n 9 2>/dev/null || exit 0

update_running() {
	# [u] 防止匹配到本脚本自身的命令行
	pgrep -f '[u]pdate-rules-and-sub\.sh' >/dev/null 2>&1 && return 0
	for f in /tmp/n1-update.lock /tmp/n1-update.run "$STATE_DIR/update.lock"; do
		[ -e "$f" ] && return 0
	done
	return 1
}

if update_running; then
	log "[SKIP] update-rules-and-sub.sh 正在运行，本轮跳过（不重启任何服务）"
	exit 0
fi

# timeout 在精简固件里可能不存在（busybox 未启用该 applet）
run_tmo() {
	_t=$1; shift
	if command -v timeout >/dev/null 2>&1; then timeout "$_t" "$@"; else "$@"; fi
}

# ---------- 探活 ----------
mosdns_ok() {
	# 1) 直连本机 53 的真实查询（只查国内稳定域名）
	ans=$(run_tmo "$DNS_TIMEOUT" nslookup www.baidu.com 127.0.0.1 2>/dev/null \
		| awk -F'Address: ' '/Address/ {a=$2} END {print a}')
	case "$ans" in
	""|0.0.0.0|127.0.0.1) ;;
	*) return 0 ;;
	esac
	# 2) 兜底：metrics 端口活着说明进程与 HTTP 栈正常
	curl -fsS --max-time 2 -o /dev/null http://127.0.0.1:9090/metrics 2>/dev/null && return 0
	return 1
}

mihomo_ok() {
	# 9095 的 /version 无论是否带 secret 都应回 200 或 401
	code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 \
		http://127.0.0.1:9095/version 2>/dev/null)
	case "$code" in
	200|401) ;;
	*) return 1 ;;
	esac
	netstat -lnt 2>/dev/null | grep -qE ':7890[[:space:]]' || return 1
	netstat -lnt 2>/dev/null | grep -qE ':7893[[:space:]]' || return 1
	return 0
}

tproxy_ok() {
	nft list table ip n1_tproxy >/dev/null 2>&1
}

forced_fail() {
	case ",${WD_FORCE_FAIL:-}," in
	*",$1,"*) return 0 ;;
	esac
	return 1
}

# ---------- 失败计数 / 冷却 / 重启 ----------
do_restart() {
	if [ "$DRY" = 1 ]; then
		log "[DRY] would restart $1 (连续失败 ${FAIL_THRESHOLD} 次)"
		return 0
	fi
	cur=$(cat "$STATE_DIR/$1.fail" 2>/dev/null || echo "$FAIL_THRESHOLD")
	log "[RESTART] $1 restart (连续失败 ${cur} 次)"
	/etc/init.d/"$1" restart >>"$LOG" 2>&1
	rc=$?
	[ "$rc" -eq 0 ] && log "[RESTART-OK] $1" || log "[RESTART-FAIL] $1 rc=$rc"
	return "$rc"
}

handle() {
	svc=$1
	ok=$2
	failf="$STATE_DIR/$svc.fail"
	coolf="$STATE_DIR/$svc.restarts"

	if [ "$ok" = 0 ]; then
		if [ -f "$failf" ]; then
			prev=$(cat "$failf" 2>/dev/null)
			case "$prev" in ''|*[!0-9]*) prev=0 ;; esac
			[ "$prev" -gt 0 ] && log "[RECOVER] $svc 恢复，连续失败计数清零（原 $prev）"
			rm -f "$failf"
		fi
		return 0
	fi

	n=$(cat "$failf" 2>/dev/null)
	case "$n" in ''|*[!0-9]*) n=0 ;; esac
	n=$((n + 1))
	echo "$n" >"$failf" 2>/dev/null
	log "[FAIL] $svc 探活失败 ($n/$FAIL_THRESHOLD)"

	[ "$n" -lt "$FAIL_THRESHOLD" ] && return 1

	now=$(date +%s)
	from=$((now - COOLDOWN_WINDOW))
	cnt=0
	keep=""
	if [ -f "$coolf" ]; then
		for t in $(cat "$coolf" 2>/dev/null); do
			case "$t" in
			''|*[!0-9]*) continue ;;
			esac
			[ "$t" -ge "$from" ] || continue
			cnt=$((cnt + 1))
			keep="$keep $t"
		done
	fi
	if [ "$cnt" -ge "$COOLDOWN_MAX" ]; then
		log "[COOLDOWN] $svc 在 ${COOLDOWN_WINDOW}s 内已重启 $cnt 次，跳过本轮重启（需人工介入）"
		return 1
	fi

	do_restart "$svc"
	if [ "$DRY" = 0 ]; then
		printf '%s\n' $keep >"$coolf" 2>/dev/null
		echo "$now" >>"$coolf" 2>/dev/null
		: >"$failf" 2>/dev/null
	fi
	return 1
}

# ---------- 主流程 ----------
mosdns_ok; m_ok=$?
mihomo_ok; h_ok=$?
tproxy_ok; t_ok=$?

forced_fail mosdns && m_ok=1
forced_fail mihomo && h_ok=1
forced_fail n1-tproxy && t_ok=1

# tproxy 只在 mihomo 正常时才单独重启（mihomo 挂了会顺带重建表）
if [ "$t_ok" -ne 0 ] && [ "$h_ok" -ne 0 ]; then
	log "[INFO] n1-tproxy 缺失但 mihomo 本身不健康，本轮只处理 mihomo"
	t_ok=0
fi

handle mosdns "$m_ok"; rm_ok=$?
handle mihomo "$h_ok"; rh_ok=$?
handle n1-tproxy "$t_ok"; rt_ok=$?

status_of() {
	if [ "$1" -eq 0 ]; then echo ok; else echo fail; fi
}

json_escape() {
	printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g'
}

printf '{"ts":"%s","mode":"%s","mosdns":"%s","mihomo":"%s","n1-tproxy":"%s","openwrt":"%s"}\n' \
	"$(date '+%Y-%m-%dT%H:%M:%S%z')" \
	"$([ "$DRY" = 1 ] && echo dry-run || echo live)" \
	"$(status_of "$rm_ok")" \
	"$(status_of "$rh_ok")" \
	"$(status_of "$rt_ok")" \
	"$(. /etc/openwrt_release 2>/dev/null && json_escape "${DISTRIB_RELEASE:-unknown}")" \
	>"$STATE_DIR/last.json" 2>/dev/null

if [ "$m_ok" -eq 0 ] && [ "$h_ok" -eq 0 ] && [ "$t_ok" -eq 0 ]; then
	log "[OK] mosdns/mihomo/n1-tproxy 全部健康"
	exit 0
fi

exit 1
