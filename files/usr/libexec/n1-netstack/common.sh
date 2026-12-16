#!/bin/sh
# common.sh — n1-netstack-ctl 公共路径常量、脱敏过滤、安全配置解析、JSON 与原子事务原语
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

# 安全脱敏：清除日志、快照或错误输出中的密钥、Token、订阅 URL、Tunnel UUID、credentials 路径、mgk_ 密钥与私钥
redact_stream() {
	sed -E \
		-e 's/([?&](k|key|token|secret|password|passwd|auth|sub|access_token)=)[^&[:space:]"'"'"']+/\1[REDACTED]/gi' \
		-e 's/(Bearer[[:space:]]+)[A-Za-z0-9._~+\/-]+/\1[REDACTED]/gi' \
		-e 's/(^[[:space:]]*tunnel:[[:space:]]*)[0-9a-fA-F-]{36}/\1[REDACTED_UUID]/gi' \
		-e 's/(^[[:space:]]*credentials-file:[[:space:]]*)[^[:space:]]+/\1[REDACTED_PATH]/gi' \
		-e 's/mgk_[A-Za-z0-9._-]{12,}/[REDACTED_MGK]/g' \
		-e 's/((api[-_]?secret|api[-_]?key|gateway[-_]?key|web[-_]?key|tunnel[-_]?token|secret|password|passwd|token)[[:space:]]*[:=][[:space:]]*)["'"'"']?[^[:space:],}"'"'"']+["'"'"']?/\1[REDACTED]/gi' \
		-e 's#(https?://[^[:space:]"'"'"']*(sub|token|key|secret|pass|subscribe|link)[^[:space:]"'"'"']*)#[REDACTED_URL]#gi' \
		-e 's/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(\.[A-Za-z0-9_-]*)?/[REDACTED_JWT]/g' \
		-e 's/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/[REDACTED_UUID]/g' \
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

# 校验字符串是否为合法 JSON，否则返回安全兜底值（杜绝 jq --argjson 崩溃）
safe_json_or() {
	_raw="${1:-}"
	_fallback="${2:-null}"
	if [ -n "$_raw" ]; then
		if command -v jq >/dev/null 2>&1; then
			if printf '%s' "$_raw" | jq -e . >/dev/null 2>&1; then
				printf '%s\n' "$_raw"
				return 0
			fi
		else
			case "$_raw" in
			\{*\}|\[*\]|\"*\"|true|false|null)
				printf '%s\n' "$_raw"
				return 0
				;;
			*)
				if printf '%s' "$_raw" | grep -Eq '^-?[0-9]+(\.[0-9]+)?([eE][+-]?[0-9]+)?$'; then
					printf '%s\n' "$_raw"
					return 0
				fi
				;;
			esac
		fi
	fi
	printf '%s\n' "$_fallback"
}

# 读取输入 payload 到临时文件，支持：
#   1) - 或 --stdin               显式从 stdin 读取（空参返回 2，绝不静默阻塞）
#   2) --file /tmp/n1-payload-*   从受限 /tmp 文件读取（拒绝 .. 与符号链接）
#   3) 直接 JSON 参数              LuCI fs.exec 通过 execve argv 直传
read_payload_to_file() {
	if [ "$#" -eq 0 ] || [ -z "${1:-}" ]; then
		return 2
	fi
	_out="$(mktemp /tmp/n1-in.XXXXXX 2>/dev/null)" || return 1
	chmod 600 "$_out" 2>/dev/null || true
	case "$1" in
	-|--stdin)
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

# 基于 flock 的配置写锁（超时 15s），防止并发写同一配置互相覆盖
with_config_lock() {
	_lname="$(printf '%s' "${1:-default}" | tr -cd 'A-Za-z0-9._-')"
	[ -n "$_lname" ] || _lname="default"
	shift
	_lfile="/tmp/n1-lock-${_lname}.lock"
	if command -v flock >/dev/null 2>&1; then
		(
			flock -w 15 9 || exit 1
			"$@"
		) 9>"$_lfile"
		return $?
	fi
	"$@"
}

# 安全执行 /etc/init.d/<svc> <act>（超时 + 切断 stdin + 常规临时文件输出 + 关闭 procd FD 1000）
# 将执行输出打印到 stdout 并返回 init 脚本真实退出码，杜绝后台子进程继承 rpcd 管道挂起
safe_init_action() {
	_svc="${1:-}"
	_act="${2:-}"
	_tmo="${3:-15}"
	case "$_svc" in
	mosdns|mihomo|n1-tproxy|magpie|cloudflared|tailscale|cron) ;;
	*) return 2 ;;
	esac
	case "$_act" in
	start|stop|restart|reload|enable|disable) ;;
	*) return 2 ;;
	esac
	[ -x "/etc/init.d/$_svc" ] || return 127

	_tmp_out="$(mktemp /tmp/n1-initact.XXXXXX 2>/dev/null)" || _tmp_out="/tmp/n1-initact.$$"
	run_tmo "$_tmo" "/etc/init.d/$_svc" "$_act" </dev/null >"$_tmp_out" 2>&1 1000>&-
	_rc=$?
	if [ -s "$_tmp_out" ]; then
		cat "$_tmp_out" 2>/dev/null || true
	fi
	rm -f "$_tmp_out"
	return "$_rc"
}

# 纯只读安全解析 KEY=VAL 配置文件（绝不 source / eval，支持剥离首尾引号与文件内 2 轮 ${VAR}/$VAR 展开）
# 若仍存在未展开的自引用 ${VAR} 字面量，则回退为 [default]，彻底根治命令注入与表单变量字面量回填
read_kv_conf() {
	_file="${1:-}"
	_key="${2:-}"
	_def="${3:-}"
	if [ -z "$_file" ] || [ -z "$_key" ] || [ ! -r "$_file" ]; then
		printf '%s' "$_def"
		return 0
	fi
	_val="$(awk -v target="$_key" '
		function trim(s) {
			sub(/^[[:space:]]+/, "", s)
			sub(/[[:space:]]+$/, "", s)
			return s
		}
		function unquote(s, q) {
			s = trim(s)
			if (length(s) >= 2) {
				q = substr(s, 1, 1)
				if ((q == "\"" || q == "\x27") && substr(s, length(s), 1) == q) {
					return substr(s, 2, length(s) - 2)
				}
			}
			# 剥离末尾未配对注释（仅在非引号包裹值中）
			sub(/[[:space:]]+#.*$/, "", s)
			# 防御历史残留单边引号（如 ${MG_PUBLIC_URL}"）
			sub(/^["\x27]+/, "", s)
			sub(/["\x27]+$/, "", s)
			return trim(s)
		}
		{
			line = $0
			sub(/\r$/, "", line)
			line = trim(line)
			if (line == "" || substr(line, 1, 1) == "#") next
			sub(/^export[[:space:]]+/, "", line)
			if (line !~ /^[A-Za-z_][A-Za-z0-9_]*=/) next
			eq = index(line, "=")
			k = substr(line, 1, eq - 1)
			v = substr(line, eq + 1)
			v = unquote(v)
			# 忽略明显自引用占位（如 MG_PUBLIC_URL=${MG_PUBLIC_URL}）
			if (v == "${" k "}" || v == "$" k) next
			vals[k] = v
		}
		END {
			if (!(target in vals)) exit 0
			res = vals[target]
			for (pass = 1; pass <= 2; pass++) {
				for (k in vals) {
					if (k == target) continue
					if (index(vals[k], "$") > 0) continue
					tok1 = "${" k "}"
					while ((pos = index(res, tok1)) > 0) {
						res = substr(res, 1, pos - 1) vals[k] substr(res, pos + length(tok1))
					}
					tok2 = "$" k
					while ((pos = index(res, tok2)) > 0) {
						after = substr(res, pos + length(tok2), 1)
						if (after ~ /[A-Za-z0-9_]/) break
						res = substr(res, 1, pos - 1) vals[k] substr(res, pos + length(tok2))
					}
				}
			}
			# 拒绝残留未解析变量或命令替换字面量
			if (res ~ /\$\{/ || res ~ /\$\(/ || index(res, "`") > 0) exit 0
			printf "%s", res
		}
	' "$_file" 2>/dev/null)"
	if [ -n "$_val" ]; then
		printf '%s' "$_val"
	else
		printf '%s' "$_def"
	fi
}

# 通用输入校验原语（严格八位组 0-255 / 掩码 0-32 / MAC / 端口范围）
valid_ipv4() {
	_ip="${1:-}"
	printf '%s' "$_ip" | grep -qE '^([0-9]{1,3}\.){3}[0-9]{1,3}$' || return 1
	printf '%s\n' "$_ip" | awk -F'.' '
		NF != 4 { exit 1 }
		{
			for (i = 1; i <= 4; i++) {
				if ($i ~ /^0[0-9]/ || $i + 0 < 0 || $i + 0 > 255) exit 1
			}
			exit 0
		}
	'
}

valid_cidr4() {
	_cidr="${1:-}"
	case "$_cidr" in
	*/*)
		_ip="${_cidr%/*}"
		_mask="${_cidr#*/}"
		valid_ipv4 "$_ip" || return 1
		case "$_mask" in ''|*[!0-9]*) return 1 ;; esac
		[ "$_mask" -ge 0 ] && [ "$_mask" -le 32 ] || return 1
		return 0
		;;
	*)
		valid_ipv4 "$_cidr"
		;;
	esac
}

valid_mac() {
	printf '%s' "${1:-}" | grep -qE '^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$'
}

valid_port() {
	_p="${1:-}"
	_min="${2:-1}"
	_max="${3:-65535}"
	case "$_p" in ''|*[!0-9]*) return 1 ;; esac
	[ "$_p" -ge "$_min" ] && [ "$_p" -le "$_max" ]
}

# 从 stdin 的 BusyBox/BIND nslookup 输出中提取纯 IP 列表（修复 $NF 反向主机名 Bug）
parse_nslookup_ips() {
	_family="${1:-ipv4}"
	awk -v fam="$_family" '
		/^Name:/ { in_ans = 1; next }
		in_ans && /^Address([[:space:]]+[0-9]+)?:/ {
			line = $0
			sub(/^Address([[:space:]]+[0-9]+)?:[[:space:]]*/, "", line)
			sub(/[[:space:]].*/, "", line)
			if (fam == "ipv6") {
				if (index(line, ":") > 0) print line
			} else {
				if (line ~ /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$/) print line
			}
		}
	'
}

# 动态获取 br-lan 网段前缀（如 192.168.5.），消除硬编码 192.168.5.x
lan_subnet_prefix() {
	_lan_ip=""
	if command -v ip >/dev/null 2>&1; then
		_lan_ip="$(ip -4 addr show dev br-lan 2>/dev/null | awk '/inet / { sub(/\/.*/, "", $2); print $2; exit }')"
	fi
	if [ -z "$_lan_ip" ] && command -v uci >/dev/null 2>&1; then
		_lan_ip="$(uci -q get network.lan.ipaddr 2>/dev/null | cut -d/ -f1 | awk '{print $1}')"
	fi
	if valid_ipv4 "$_lan_ip"; then
		printf '%s.' "${_lan_ip%.*}"
	else
		printf '192.168.5.'
	fi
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
	for _l in /etc/rc.d/S[0-9][0-9]"$_svc"; do
		if [ -L "$_l" ]; then
			echo true
			return
		fi
	done
	echo false
}

nft_table_exists() {
	nft list tables 2>/dev/null | grep -qx "table $1 $2"
}

# 快速获取一个或多个文件的 mtime:size 签名（用于 /tmp 零写盘缓存键，兼容无 stat 的 BusyBox）
file_sig() {
	if command -v ucode >/dev/null 2>&1; then
		ucode -e '
			import { stat } from "fs";
			let out = [];
			for (let i = 0; i < length(ARGV); i++) {
				let s = stat(ARGV[i]);
				push(out, s ? (s.mtime + ":" + s.size) : "0:0");
			}
			print(join("|", out));
		' -- "$@" 2>/dev/null && return
	fi
	_res=""
	for _p in "$@"; do
		if [ -e "$_p" ]; then
			_s="$(ls -ld "$_p" 2>/dev/null | awk '{print $5"_"$6"_"$7"_"$8}')"
		else
			_s="0:0"
		fi
		[ -z "$_res" ] && _res="$_s" || _res="${_res}|${_s}"
	done
	printf '%s' "$_res"
}

# 按二进制 mtime:size 缓存静态版本号到 /tmp（避免每次切 Tab 重复冷启动 Go/Bun 二进制）
cached_bin_version() {
	_key="$1"
	_bin="$2"
	shift 2
	[ -x "$_bin" ] || { echo ""; return; }
	_sig="$(file_sig "$_bin")"
	_cf="/tmp/n1-cache-ver-${_key}.txt"
	if [ -r "$_cf" ]; then
		_first="$(head -n 1 "$_cf" 2>/dev/null)"
		if [ "$_first" = "$_sig" ]; then
			sed -n '2p' "$_cf" 2>/dev/null
			return
		fi
	fi
	_ver="$("$@" 2>/dev/null | head -n 1 | tr -d '\r\n')"
	printf '%s\n%s\n' "$_sig" "$_ver" >"${_cf}.tmp.$$" 2>/dev/null && mv -f "${_cf}.tmp.$$" "$_cf" 2>/dev/null || rm -f "${_cf}.tmp.$$"
	printf '%s' "$_ver"
}

# 缓存单个文本文件的行数（如 china_ip_list.txt，避免每次全文件扫描）
cached_file_lines() {
	_key="$1"
	_file="$2"
	[ -f "$_file" ] || { echo 0; return; }
	_sig="$(file_sig "$_file")"
	_cf="/tmp/n1-cache-lines-${_key}.txt"
	if [ -r "$_cf" ]; then
		_first="$(head -n 1 "$_cf" 2>/dev/null)"
		if [ "$_first" = "$_sig" ]; then
			_val="$(sed -n '2p' "$_cf" 2>/dev/null)"
			case "$_val" in ''|*[!0-9]*) ;; *) printf '%s' "$_val"; return ;; esac
		fi
	fi
	_val="$(wc -l < "$_file" 2>/dev/null | tr -d ' ')"
	[ -n "$_val" ] || _val=0
	printf '%s\n%s\n' "$_sig" "$_val" >"${_cf}.tmp.$$" 2>/dev/null && mv -f "${_cf}.tmp.$$" "$_cf" 2>/dev/null || rm -f "${_cf}.tmp.$$"
	printf '%s' "$_val"
}

# 从已采集的 netstat -lntup 文本中按 PID 提取端口列表（去重升序，逗号分隔）
ports_of_pid_from_file() {
	_pid="$1"
	_nsfile="$2"
	[ -n "$_pid" ] && [ -r "$_nsfile" ] || return 0
	awk -v p="${_pid}/" '
		index($NF, p) == 1 {
			addr = $4
			sub(/.*:/, "", addr)
			if (addr ~ /^[0-9]+$/ && !seen[addr]++) {
				ports[++n] = addr + 0
			}
		}
		END {
			for (i = 1; i <= n; i++) {
				for (j = i + 1; j <= n; j++) {
					if (ports[j] < ports[i]) {
						t = ports[i]; ports[i] = ports[j]; ports[j] = t
					}
				}
			}
			for (i = 1; i <= n; i++) {
				printf "%s%d", (i > 1 ? "," : ""), ports[i]
			}
		}
	' "$_nsfile"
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
				ports[++n] = addr + 0
			}
		}
		END {
			for (i = 1; i <= n; i++) {
				for (j = i + 1; j <= n; j++) {
					if (ports[j] < ports[i]) {
						t = ports[i]; ports[i] = ports[j]; ports[j] = t
					}
				}
			}
			for (i = 1; i <= n; i++) {
				printf "%s%d", (i > 1 ? "," : ""), ports[i]
			}
		}
	'
}

# 过滤随机临时高位端口噪音，仅保留服务核心监听端口（输入支持空格或逗号分隔，输出逗号分隔）
filter_core_ports() {
	_svc="${1:-}"
	_raw="${2:-}"
	[ -n "$_raw" ] || return 0
	_ts_port=""
	if [ "$_svc" = "tailscale" ] && command -v uci >/dev/null 2>&1; then
		_ts_port="$(uci -q get tailscale.settings.port 2>/dev/null | tr -cd '0-9')"
	fi
	[ -n "$_ts_port" ] || _ts_port="41641"
	printf '%s\n' "$_raw" | tr ', ' '\n' | awk -v svc="$_svc" -v ts_port="$_ts_port" '
		NF == 0 { next }
		{
			tok = $1
			gsub(/[^A-Za-z0-9()_-]/, "", tok)
			if (tok == "" || seen[tok]++) next
			if (tok ~ /^[0-9]+$/) {
				p = tok + 0
				if (svc == "tailscale") {
					if (p != (ts_port + 0) && p != 41641 && p >= 32768) next
				} else if (svc == "mihomo" || svc == "mosdns" || svc == "magpie" || svc == "cloudflared") {
					if (p >= 32768) next
				}
			}
			out = (out == "" ? tok : out "," tok)
		}
		END { printf "%s", out }
	'
}

# 纯 stdin awk 生成 JSON 字符串数组（零 awk -v 反斜杠转义风险，兼容逗号或空格分隔）
ports_to_json_array() {
	_csv="${1:-}"
	if [ -z "$_csv" ]; then
		echo "[]"
		return
	fi
	printf '%s\n' "$_csv" | tr -d '\000-\011\013-\037' | awk '
		BEGIN { printf "["; first = 1 }
		{
			gsub(/ /, ",")
			n = split($0, a, ",")
			for (i = 1; i <= n; i++) {
				if (a[i] != "") {
					gsub(/\\/, "\\\\", a[i])
					gsub(/"/, "\\\"", a[i])
					printf "%s\"%s\"", (first ? "" : ","), a[i]
					first = 0
				}
			}
		}
		END { printf "]\n" }
	'
}

csv_to_json_array() {
	ports_to_json_array "${1:-}"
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

# 原子替换目标文件并保留 .bak 备份（mktemp 唯一临时文件 + 先 chmod 再写入消除 0644 窗口）
atomic_replace_with_bak() {
	_src="$1"
	_dst="$2"
	_mode="${3:-644}"
	_dir="$(dirname "$_dst")"
	mkdir -p "$_dir" 2>/dev/null || return 1

	_tmp="$(mktemp "${_dst}.tmp.XXXXXX" 2>/dev/null)" || _tmp="${_dst}.tmp.$$"
	chmod "$_mode" "$_tmp" 2>/dev/null || { rm -f "$_tmp"; return 1; }
	if ! cat "$_src" > "$_tmp"; then
		rm -f "$_tmp"
		return 1
	fi
	chmod "$_mode" "$_tmp" 2>/dev/null || true

	if [ -f "$_dst" ]; then
		_bak_tmp="${_dst}.bak.tmp.$$"
		if cp -p "$_dst" "$_bak_tmp" 2>/dev/null; then
			mv -f "$_bak_tmp" "${_dst}.bak" 2>/dev/null || rm -f "$_bak_tmp"
		else
			rm -f "$_bak_tmp"
			rm -f "$_tmp"
			return 1
		fi
	fi

	if ! mv -f "$_tmp" "$_dst"; then
		rm -f "$_tmp"
		return 1
	fi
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
