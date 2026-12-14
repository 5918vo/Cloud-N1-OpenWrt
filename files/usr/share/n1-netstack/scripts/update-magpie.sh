#!/bin/sh
# magpie 自动更新（POC: 校验 + 原子切换 + 失败回滚）
# 用法: update-magpie.sh [--check] [--now] [--force]
#   --check  仅比对版本，不下载、不重启
#   --now    默认行为：有新版就更新
#   --force  同版也演练一次下载+校验+切换（验证回滚链路）
# 日志 /tmp/magpie-update.log（600，>200 行截断保留 100 行）；锁 /tmp/n1-magpie-update.lock。
# 严禁输出 .gateway-key / .web-key。

set -u

REPO=yetone/magpie-releases
ASSET=magpie-cli-linux-arm64
BASE=/mnt/mmcblk2p4/model-gateway
BIN=$BASE/bin/magpie
PREV=$BASE/bin/magpie.prev
NEW=/tmp/magpie-new
LOG=/tmp/magpie-update.log
LOCK=/tmp/n1-magpie-update.lock
PROXY=http://127.0.0.1:7890
API=https://api.github.com/repos/$REPO/releases/latest

MODE=now
for a in "$@"; do
	case "$a" in
		--check) MODE=check ;;
		--now) MODE=now ;;
		--force) MODE=force ;;
		-h|--help) echo "usage: $0 [--check] [--now] [--force]"; exit 0 ;;
		*) echo "unknown argument: $a" >&2; exit 2 ;;
	esac
done

log() {
	printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*" >>"$LOG"
}

trim_log() {
	[ -f "$LOG" ] || return 0
	if [ "$(wc -l <"$LOG")" -gt 200 ]; then
		tail -n 100 "$LOG" >"$LOG.tmp" && mv "$LOG.tmp" "$LOG"
	fi
	chmod 600 "$LOG" 2>/dev/null
}

# 原子锁：flock 失败说明上一轮还在跑，直接安静退出
exec 9>"$LOCK" || exit 0
flock -n 9 || { log "[SKIP] another run holds $LOCK"; exit 0; }

trim_log
log "[START] mode=$MODE"

pick_proxy() {
	# 优先本机 mihomo；7890 不通则空（直连）
	if [ "$(curl -m 4 -s -o /dev/null -w '%{http_code}' -x "$PROXY" "$API" 2>/dev/null)" = "200" ]; then
		echo "$PROXY"
	else
		echo ""
	fi
}

fetch() {
	# fetch <url> <out>：带重试，自动在 mihomo 与直连之间降级
	p=$(pick_proxy)
	if [ -n "$p" ]; then
		curl -m 30 -fsSL -x "$p" -o "$2" "$1" && return 0
		log "[WARN] proxy fetch failed, retry direct"
	fi
	curl -m 60 -fsSL -o "$2" "$1"
}

TMPJ=/tmp/magpie-release.json
if ! fetch "$API" "$TMPJ"; then
	log "[FAIL] cannot reach GitHub API via proxy or direct"
	trim_log; exit 1
fi

tag=$(sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$TMPJ" | head -1)
[ -n "$tag" ] || { log "[FAIL] cannot parse tag_name"; trim_log; exit 1; }
new_ver=${tag#v}
log "[INFO] upstream tag=$tag"

cur_ver=""
if [ -x "$BIN" ]; then
	cur_ver=$("$BIN" --version 2>/dev/null | awk '{print $2}' | head -1)
fi
log "[INFO] local version=${cur_ver:-unknown}"

if [ "$cur_ver" = "$new_ver" ] && [ "$MODE" != "force" ]; then
	log "[SKIP] already latest ($cur_ver)"
	if [ "$MODE" = "check" ]; then echo "already latest: $cur_ver"; fi
	trim_log; exit 0
fi
if [ "$MODE" = "check" ]; then
	echo "update available: ${cur_ver:-unknown} -> $new_ver"
	log "[CHECK] update available: ${cur_ver:-unknown} -> $new_ver"
	trim_log; exit 0
fi

# /tmp 空间检查（需要 200MB 余量）
free_kb=$(df -k /tmp | awk 'NR==2 {print $4}')
[ -n "$free_kb" ] || free_kb=0
if [ "$free_kb" -lt 204800 ]; then
	log "[FAIL] /tmp free ${free_kb}KB < 200MB, abort"
	trim_log; exit 1
fi

url="https://github.com/$REPO/releases/download/$tag/$ASSET"
log "[INFO] downloading $url"
if ! fetch "$url" "$NEW"; then
	log "[FAIL] download failed"
	rm -f "$NEW"; trim_log; exit 1
fi

size=$(wc -c <"$NEW" 2>/dev/null || echo 0)
magic=$(head -c 4 "$NEW" 2>/dev/null | od -An -tx1 | tr -d ' \n')
log "[INFO] downloaded size=$size magic=$magic"
if [ "$size" -lt 50000000 ]; then
	log "[FAIL] size $size < 50MB"
	rm -f "$NEW"; trim_log; exit 1
fi
if [ "$magic" != "7f454c46" ]; then
	log "[FAIL] not an ELF file"
	rm -f "$NEW"; trim_log; exit 1
fi

chmod +x "$NEW"
vout=$("$NEW" --version 2>&1) || { log "[FAIL] downloaded binary --version failed"; rm -f "$NEW"; trim_log; exit 1; }
case "$vout" in
	*"$new_ver"*) : ;;
	*) log "[FAIL] version mismatch: $vout (want $new_ver)"; rm -f "$NEW"; trim_log; exit 1 ;;
esac
log "[INFO] verified binary reports: $vout"

# 备份当前版本（仅保留 1 份）
if [ -x "$BIN" ]; then
	cp -f "$BIN" "$PREV" && chmod 755 "$PREV"
	log "[INFO] backed up current binary to magpie.prev"
fi

# 原子切换（同一文件系统 rename）
mv -f "$NEW" "$BIN" || { log "[FAIL] cannot replace binary"; trim_log; exit 1; }
chmod 755 "$BIN"
log "[INFO] binary switched, restarting service"

restart_and_check() {
	/etc/init.d/magpie restart >/dev/null 2>&1
	i=0
	while [ "$i" -lt 15 ]; do
		i=$((i + 1))
		sleep 1
		code=$(curl -m 2 -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3425/v1/models 2>/dev/null)
		web=$(curl -m 2 -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3430/ 2>/dev/null)
		case "$web" in 200|401) : ;; *) web="" ;; esac
		if [ "$code" = "200" ] && [ -n "$web" ]; then
			log "[OK] alive after ${i}s: gateway=200 web=$web"
			return 0
		fi
	done
	log "[FAIL] health check timeout: gateway=${code:-none} web=${web:-none}"
	return 1
}

if restart_and_check; then
	trim_log
	exit 0
fi

# 回滚
log "[ROLLBACK] restoring magpie.prev"
if [ -x "$PREV" ]; then
	mv -f "$PREV" "$BIN" && chmod 755 "$BIN"
	/etc/init.d/magpie restart >/dev/null 2>&1
	sleep 5
	code=$(curl -m 2 -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3425/v1/models 2>/dev/null)
	log "[ROLLBACK] done, gateway=$code"
else
	log "[ROLLBACK] no prev binary, manual fix needed"
fi
trim_log
exit 1
