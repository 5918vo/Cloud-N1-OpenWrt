#!/bin/sh
# magpie.sh — Tab 4 模型网关 (magpie) 状态、运行参数、Gateway Key、Web Key 与版本运维
# 安全约束：
#   * magpie-info 等常规接口绝不读取或回显 .web-key、.gateway-key 或旧 Gateway Key 明文
#   * magpie-webkey-rotate / magpie-webkey-reveal 仅受 LuCI 管理员 rpcd 会话保护按需触发，绝不落盘日志
#   * 新建 Gateway Key 仅在单次响应返回供前端弹窗复制一次，不落盘日志

MAGPIE_ENV_CONF="$MAGPIE_DIR/config/env.conf"
MAGPIE_PREV_BIN="$MAGPIE_DIR/bin/magpie.prev"
MAGPIE_INIT="/etc/init.d/magpie"

magpie_cli() {
	HOME="$MAGPIE_DIR/config" XDG_CONFIG_HOME="$MAGPIE_DIR/config" \
		run_tmo 10 "$MAGPIE_BIN" "$@"
}

magpie_load_env_defaults() {
	MG_GW_PORT=3425
	MG_WEB_PORT=3430
	MG_PUBLIC_URL="http://192.168.5.3:3425"
	MG_PROXY_ENABLED=1
	MG_PROXY_URL="http://127.0.0.1:7890"
	MG_NO_PROXY="127.0.0.1,localhost,192.168.5.0/24,172.16.0.0/12,.5918vo.cloud"
	MG_USE_BUN=1

	# 先从 /etc/init.d/magpie 读取当前默认值（兼容未建 env.conf 的现网）
	if [ -r "$MAGPIE_INIT" ]; then
		_p="$(sed -n 's/.*MAGPIE_ADDR=[^:]*:\([0-9][0-9]*\).*/\1/p' "$MAGPIE_INIT" | head -n 1)"
		[ -n "$_p" ] && MG_GW_PORT="$_p"
		_wp="$(sed -n 's/.*--addr 0\.0\.0\.0:\([0-9][0-9]*\).*/\1/p' "$MAGPIE_INIT" | head -n 1)"
		[ -n "$_wp" ] && MG_WEB_PORT="$_wp"
		_pub="$(sed -n 's/.*MAGPIE_PUBLIC_URL=\([^[:space:]\\]*\).*/\1/p' "$MAGPIE_INIT" | head -n 1)"
		[ -n "$_pub" ] && MG_PUBLIC_URL="$_pub"
		_prx="$(sed -n 's/.*HTTP_PROXY=\([^[:space:]\\]*\).*/\1/p' "$MAGPIE_INIT" | head -n 1)"
		[ -n "$_prx" ] && MG_PROXY_URL="$_prx"
		_np="$(sed -n 's/.*NO_PROXY=\([^[:space:]\\]*\).*/\1/p' "$MAGPIE_INIT" | head -n 1)"
		[ -n "$_np" ] && MG_NO_PROXY="$_np"
	fi

	# env.conf 优先级最高
	if [ -r "$MAGPIE_ENV_CONF" ]; then
		# shellcheck disable=SC1090
		. "$MAGPIE_ENV_CONF" 2>/dev/null || true
	fi
}

magpie_bun_info() {
	_bun_path=""
	for _b in "$MAGPIE_DIR"/config/magpie/runtimes/bun/*/magpie-bun; do
		if [ -x "$_b" ]; then
			_bun_path="$_b"
			break
		fi
	done
	if [ -n "$_bun_path" ]; then
		_bver="$(cached_bin_version magpie-bun "$_bun_path" run_tmo 4 "$_bun_path" --version)"
		printf '{"installed":true,"version":"%s","path":"%s"}\n' \
			"$(jstr "${_bver:-unknown}")" "$(jstr "$_bun_path")"
	else
		echo '{"installed":false,"version":"","path":""}'
	fi
}

# 解析 magpie gateway-key list，严格丢弃 GATEWAY KEY 列（绝不回显任何 Key 字符）
# 按 caller-keys.json 的 mtime:size 缓存到 /tmp（增删 Key 时主动失效，绝不缓存明文 Key）
magpie_keys_json() {
	if [ ! -x "$MAGPIE_BIN" ]; then
		echo "[]"
		return
	fi
	_ck_file="$MAGPIE_DIR/config/magpie/caller-keys.json"
	_cache_file="/tmp/n1-cache-magpie-keys.json"
	_sig="$(file_sig "$_ck_file")"
	if [ -r "$_cache_file" ]; then
		_first="$(head -n 1 "$_cache_file" 2>/dev/null)"
		if [ "$_first" = "$_sig" ]; then
			_cached="$(tail -n +2 "$_cache_file" 2>/dev/null)"
			if [ -n "$_cached" ]; then
				printf '%s\n' "$_cached"
				return
			fi
		fi
	fi
	_tmp="$(mktemp /tmp/n1-mgkeys.XXXXXX 2>/dev/null)" || { echo "[]"; return; }
	magpie_cli gateway-key list >"$_tmp" 2>/dev/null || : >"$_tmp"
	_res="$(awk '
		NR == 1 && /^ID[[:space:]]/ { next }
		/^[[:space:]]*$/ { next }
		NF >= 4 {
			id = $1
			name = $2
			state = $3
			# $4 是 GATEWAY KEY，严格丢弃，绝不输出
			limit = (NF >= 5 ? $5 : "-")
			models = (NF >= 6 ? $6 : "all")
			accounts = (NF >= 7 ? $7 : "all")
			access = (NF >= 8 ? $8 : "full")
			printf "%s\t%s\t%s\t%s\t%s\t%s\t%s\n", id, name, state, limit, models, accounts, access
		}
	' "$_tmp" | jq -Rnc '[inputs | split("\t") | select(length >= 7) | {
		id: .[0],
		name: .[1],
		state: .[2],
		limit: .[3],
		models: .[4],
		accounts: .[5],
		access: .[6]
	}]' 2>/dev/null || echo "[]")"
	rm -f "$_tmp"
	printf '%s\n%s\n' "$_sig" "$_res" >"${_cache_file}.tmp.$$" 2>/dev/null && \
		mv -f "${_cache_file}.tmp.$$" "$_cache_file" 2>/dev/null || rm -f "${_cache_file}.tmp.$$"
	printf '%s\n' "$_res"
}

magpie_tailscale_ip4() {
	_ts_pid="$(pid_of tailscaled)"
	[ -n "$_ts_pid" ] || return 0
	command -v tailscale >/dev/null 2>&1 || return 0
	_cf="/tmp/n1-cache-ts-ip4.txt"
	if [ -r "$_cf" ]; then
		_first="$(head -n 1 "$_cf" 2>/dev/null)"
		if [ "$_first" = "$_ts_pid" ]; then
			sed -n '2p' "$_cf" 2>/dev/null
			return
		fi
	fi
	_ip="$(run_tmo 2 tailscale ip -4 2>/dev/null | head -n 1 | tr -d '\r\n')"
	if [ -n "$_ip" ]; then
		printf '%s\n%s\n' "$_ts_pid" "$_ip" >"${_cf}.tmp.$$" 2>/dev/null && mv -f "${_cf}.tmp.$$" "$_cf" 2>/dev/null || rm -f "${_cf}.tmp.$$"
	fi
	printf '%s' "$_ip"
}

magpie_cf_public_host() {
	[ -r "$CF_CONF" ] || { echo ""; return; }
	awk -v port="$1" '
		/^[[:space:]]*-[[:space:]]*hostname:/ {
			h = $0
			sub(/.*hostname:[[:space:]]*/, "", h)
			gsub(/["'\''\r ]/, "", h)
			next
		}
		/^[[:space:]]*service:/ {
			s = $0
			sub(/.*service:[[:space:]]*/, "", s)
			gsub(/["'\''\r ]/, "", s)
			if (h != "" && index(s, ":" port) > 0) {
				print h
				exit
			}
			h = ""
		}
	' "$CF_CONF" 2>/dev/null
}

cmd_magpie_info() {
	magpie_load_env_defaults

	_pid="$(pid_of magpie)"
	_rss="$(rss_of_pid "$_pid")"
	_en="$(svc_enabled magpie)"
	if [ -n "$_pid" ]; then
		_run=true
		_pcsv="$(ports_of_pid "$_pid")"
		_ports="$(ports_to_json_array "$_pcsv")"
		_pid_json="$_pid"
	else
		_run=false
		_ports="[]"
		_pid_json="null"
	fi

	_ver="$(cached_bin_version magpie "$MAGPIE_BIN" "$MAGPIE_BIN" --version | awk '{print $2}')"
	_prev_exists=false
	_prev_ver=""
	if [ -x "$MAGPIE_PREV_BIN" ]; then
		_prev_exists=true
		_prev_ver="$(cached_bin_version magpie-prev "$MAGPIE_PREV_BIN" "$MAGPIE_PREV_BIN" --version | awk '{print $2}')"
	fi

	_gw_ok=false
	_model_cnt=0
	_web_ok=false
	if [ "$_run" = "true" ]; then
		_tmp="$(mktemp /tmp/n1-mgm.XXXXXX 2>/dev/null)" || _tmp=""
		if [ -n "$_tmp" ]; then
			_code="$(run_tmo 3 curl -s --connect-timeout 1 --max-time 2 -o "$_tmp" -w '%{http_code}' "http://127.0.0.1:${MG_GW_PORT}/v1/models" 2>/dev/null || echo 000)"
			if [ "$_code" = "200" ]; then
				_gw_ok=true
				_model_cnt="$(jq '(.data // []) | length' "$_tmp" 2>/dev/null || echo 0)"
			fi
			rm -f "$_tmp"
		fi

		_wcode="$(run_tmo 2 curl -s --connect-timeout 1 --max-time 1 -o /dev/null -w '%{http_code}' "http://127.0.0.1:${MG_WEB_PORT}/" 2>/dev/null || echo 000)"
		case "$_wcode" in 200|301|302|303|401|403) _web_ok=true ;; esac
	fi

	_bun="$(magpie_bun_info)"
	_keys="$(magpie_keys_json)"
	_ts_ip="$(magpie_tailscale_ip4)"
	_cf_host="$(magpie_cf_public_host "$MG_GW_PORT")"
	_cf_web_host="$(magpie_cf_public_host "$MG_WEB_PORT")"

	_lan_ip="$(uci -q get network.lan.ipaddr 2>/dev/null | cut -d/ -f1)"
	[ -n "$_lan_ip" ] || _lan_ip="192.168.5.3"
	_lan_url="http://${_lan_ip}:${MG_GW_PORT}/v1"
	_web_url="http://${_lan_ip}:${MG_WEB_PORT}/"
	_web_lan="http://${_lan_ip}:${MG_WEB_PORT}"
	if [ -n "$_cf_web_host" ]; then
		_web_pub="https://${_cf_web_host}"
	else
		_web_pub=""
	fi
	if [ -n "$_cf_host" ]; then
		_pub_v1="https://${_cf_host}/v1"
	else
		_pub_v1="${MG_PUBLIC_URL%/}/v1"
	fi
	if [ -n "$_ts_ip" ]; then
		_ts_url="http://${_ts_ip}:${MG_GW_PORT}/v1"
		_web_ts="http://${_ts_ip}:${MG_WEB_PORT}"
	else
		_ts_url=""
		_web_ts=""
	fi

	[ -s "$MAGPIE_DIR/.web-key" ] && _wk=true || _wk=false
	_wk_mtime="$(file_mtime "$MAGPIE_DIR/.web-key")"
	[ -s "$MAGPIE_DIR/.gateway-key" ] && _gk=true || _gk=false
	if pgrep -f '[u]pdate-magpie\.sh' >/dev/null 2>&1; then _upd_run=true; else _upd_run=false; fi

	jq -cn \
		--argjson running "$_run" \
		--argjson enabled "$_en" \
		--argjson pid "$_pid_json" \
		--argjson rss "${_rss:-0}" \
		--argjson ports "$_ports" \
		--arg version "${_ver:-unknown}" \
		--argjson prev_exists "$_prev_exists" \
		--arg prev_version "${_prev_ver:-}" \
		--argjson gateway_ok "$_gw_ok" \
		--argjson web_ok "$_web_ok" \
		--argjson model_count "${_model_cnt:-0}" \
		--argjson bun "$_bun" \
		--argjson web_key_set "$_wk" \
		--arg web_key_updated_at "$_wk_mtime" \
		--argjson gw_key_set "$_gk" \
		--argjson update_running "$_upd_run" \
		--argjson gw_port "$MG_GW_PORT" \
		--argjson web_port "$MG_WEB_PORT" \
		--arg public_url "$MG_PUBLIC_URL" \
		--argjson proxy_enabled "$([ "${MG_PROXY_ENABLED:-1}" = "1" ] && echo true || echo false)" \
		--arg proxy_url "$MG_PROXY_URL" \
		--arg no_proxy "$MG_NO_PROXY" \
		--argjson use_bun "$([ "${MG_USE_BUN:-1}" = "1" ] && echo true || echo false)" \
		--arg lan_url "$_lan_url" \
		--arg pub_v1 "$_pub_v1" \
		--arg ts_url "$_ts_url" \
		--arg web_url "$_web_url" \
		--arg web_pub "$_web_pub" \
		--arg web_lan "$_web_lan" \
		--arg web_ts "$_web_ts" \
		--argjson keys "$_keys" \
		'{
			ok: true,
			service: {
				running: $running,
				enabled: $enabled,
				pid: $pid,
				rss_kb: $rss,
				ports: $ports
			},
			version: $version,
			prev_exists: $prev_exists,
			prev_version: $prev_version,
			gateway_ok: $gateway_ok,
			web_ok: $web_ok,
			model_count: $model_count,
			bun: $bun,
			web_key_configured: $web_key_set,
			web_key_updated_at: $web_key_updated_at,
			gateway_key_configured: $gw_key_set,
			update_running: $update_running,
			endpoints: {
				lan: $lan_url,
				public: $pub_v1,
				tailscale: $ts_url,
				web_console: $web_url,
				web_console_public: $web_pub,
				web_console_lan: $web_lan,
				web_console_tailscale: $web_ts
			},
			config: {
				gateway_port: $gw_port,
				web_port: $web_port,
				public_url: $public_url,
				proxy_enabled: $proxy_enabled,
				proxy_url: $proxy_url,
				no_proxy: $no_proxy,
				use_bun: $use_bun
			},
			keys: $keys
		}'
}

# 兼容一期只读子命令别名
cmd_magpie_status() {
	cmd_magpie_info "$@"
}

# 为 /etc/init.d/magpie 注入 env.conf 支持（仅在保存自定义参数时执行，带 .bak 与 sh -n）
ensure_magpie_init_env_loader() {
	[ -r "$MAGPIE_INIT" ] || return 1
	grep -q 'N1_MAGPIE_ENV_CONF_V3' "$MAGPIE_INIT" 2>/dev/null && return 0

	_tmp="$(mktemp /tmp/n1-mginit.XXXXXX 2>/dev/null)" || return 1
	cat <<'EOF' >"$_tmp"
#!/bin/sh /etc/rc.common
# N1_MAGPIE_ENV_CONF_V3 — 兼容读取 /mnt/mmcblk2p4/model-gateway/config/env.conf

START=97
STOP=10
USE_PROCD=1
NAME=magpie
BASE=/mnt/mmcblk2p4/model-gateway

web_key() {
	[ -s "$BASE/.web-key" ] || {
		mkdir -p "$BASE"
		( head -c 16 /dev/urandom | hexdump -v -e "/1 \"%02x\"" ) > "$BASE/.web-key"
		chmod 600 "$BASE/.web-key"
	}
	cat "$BASE/.web-key"
}

scrub_log() {
	sed -i 's/?k=[A-Za-z0-9_-]\{8,128\}//g' /tmp/magpie.log 2>/dev/null
	chmod 600 /tmp/magpie.log 2>/dev/null
}

start_service() {
	[ -x "$BASE/bin/magpie" ] || {
		logger -t magpie "binary missing at $BASE/bin/magpie, service skipped"
		return 0
	}
	mkdir -p "$BASE/config"
	chmod 700 "$BASE/config"

	MG_GW_PORT=3425
	MG_WEB_PORT=3430
	MG_PUBLIC_URL="http://192.168.5.3:3425"
	MG_PROXY_ENABLED=1
	MG_PROXY_URL="http://127.0.0.1:7890"
	MG_NO_PROXY="127.0.0.1,localhost,192.168.5.0/24,172.16.0.0/12,.5918vo.cloud"
	MG_USE_BUN=1
	[ -r "$BASE/config/env.conf" ] && . "$BASE/config/env.conf"

	BUN=""
	if [ "${MG_USE_BUN:-1}" = "1" ]; then
		for _b in "$BASE"/config/magpie/runtimes/bun/*/magpie-bun; do
			[ -x "$_b" ] && { BUN="$_b"; break; }
		done
	fi

	key="$(web_key)"
	: > /tmp/magpie.log

	set -- HOME="$BASE/config" XDG_CONFIG_HOME="$BASE/config" TMPDIR=/tmp \
		"MAGPIE_ADDR=0.0.0.0:${MG_GW_PORT}" \
		"MAGPIE_PUBLIC_URL=${MG_PUBLIC_URL}" \
		"MAGPIE_WEB_KEY=${key}" \
		"NO_PROXY=${MG_NO_PROXY}"

	if [ "${MG_PROXY_ENABLED:-1}" = "1" ] && [ -n "${MG_PROXY_URL:-}" ]; then
		set -- "$@" \
			"HTTP_PROXY=${MG_PROXY_URL}" \
			"HTTPS_PROXY=${MG_PROXY_URL}" \
			"ALL_PROXY=${MG_PROXY_URL}"
	fi
	[ -n "$BUN" ] && set -- "$@" "MAGPIE_BUN=${BUN}"

	procd_open_instance
	procd_set_param command /bin/sh -c "exec $BASE/bin/magpie web --addr 0.0.0.0:${MG_WEB_PORT} --lan --no-open --gateway >>/tmp/magpie.log 2>&1"
	procd_set_param env "$@"
	procd_set_param respawn 3600 5 5
	procd_close_instance
	( exec sh -c 'sleep 25; sed -i "s/?k=[A-Za-z0-9_-]\{8,128\}//g" /tmp/magpie.log 2>/dev/null; chmod 600 /tmp/magpie.log 2>/dev/null' ) </dev/null >/dev/null 2>&1 1000>&- &
}

stop_service() {
	scrub_log
}

service_triggers() {
	procd_add_reload_trigger magpie
}
EOF
	if ! sh -n "$_tmp" 2>/dev/null; then
		rm -f "$_tmp"
		return 1
	fi
	atomic_replace_with_bak "$_tmp" "$MAGPIE_INIT" 755
	_rc=$?
	rm -f "$_tmp"
	return "$_rc"
}

magpie_wait_healthy() {
	_port="${1:-3425}"
	_i=0
	while [ "$_i" -lt 12 ]; do
		_i=$((_i + 1))
		sleep 1
		_c="$(run_tmo 2 curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:${_port}/v1/models" 2>/dev/null || echo 000)"
		[ "$_c" = "200" ] && return 0
	done
	return 1
}

cmd_magpie_save_config() {
	_in="$(read_payload_to_file "$@")" || { json_err "无法读取 Magpie 配置数据"; exit 1; }
	_work="$(mktemp -d /tmp/n1-mgsave.XXXXXX 2>/dev/null)" || { rm -f "$_in"; json_err "无法创建临时目录"; exit 1; }
	trap 'rm -f "$_in"; rm -rf "$_work"' EXIT

	if ! jq -e 'type == "object"' "$_in" >/dev/null 2>&1; then
		json_err "JSON 格式无效"
		exit 1
	fi

	_gw_port="$(jq -r '.gateway_port // 3425' "$_in")"
	_web_port="$(jq -r '.web_port // 3430' "$_in")"
	_pub_url="$(jq -r '.public_url // "http://192.168.5.3:3425"' "$_in" | tr -d '\r\n')"
	_prx_en="$(jq -r 'if .proxy_enabled == false then "0" else "1" end' "$_in")"
	_prx_url="$(jq -r '.proxy_url // "http://127.0.0.1:7890"' "$_in" | tr -d '\r\n')"
	_no_proxy="$(jq -r '.no_proxy // ""' "$_in" | tr -d '\r\n')"
	_use_bun="$(jq -r 'if .use_bun == false then "0" else "1" end' "$_in")"

	for _p in "$_gw_port" "$_web_port"; do
		case "$_p" in ''|*[!0-9]*) json_err "监听端口必须为整数"; exit 1 ;; esac
		if [ "$_p" -lt 1024 ] || [ "$_p" -gt 65535 ]; then
			json_err "端口须在 1024 ~ 65535 之间"
			exit 1
		fi
	done
	if [ "$_gw_port" = "$_web_port" ]; then
		json_err "网关端口与控制台端口不能相同"
		exit 1
	fi

	case "$_pub_url" in
	http://*|https://*) ;;
	*) json_err "MAGPIE_PUBLIC_URL 必须以 http:// 或 https:// 开头"; exit 1 ;;
	esac
	if printf '%s' "$_pub_url" | grep -qE '[[:space:]"'"'"'\\$;`&|<>]'; then
		json_err "MAGPIE_PUBLIC_URL 包含非法字符"
		exit 1
	fi

	if [ "$_prx_en" = "1" ]; then
		case "$_prx_url" in
		http://*|https://*|socks5://*) ;;
		*) json_err "出网代理地址必须以 http://、https:// 或 socks5:// 开头"; exit 1 ;;
		esac
		if printf '%s' "$_prx_url" | grep -qE '[[:space:]"'"'"'\\$;`&|<>]'; then
			json_err "出网代理地址包含非法字符"
			exit 1
		fi
	fi

	if [ -n "$_no_proxy" ] && ! printf '%s' "$_no_proxy" | grep -qE '^[A-Za-z0-9.,:/_-]+$'; then
		json_err "NO_PROXY 列表包含非法字符（仅允许逗号分隔主机名/IP/CIDR）"
		exit 1
	fi

	cat <<EOF >"$_work/env.conf"
MG_GW_PORT="$_gw_port"
MG_WEB_PORT="$_web_port"
MG_PUBLIC_URL="$_pub_url"
MG_PROXY_ENABLED="$_prx_en"
MG_PROXY_URL="$_prx_url"
MG_NO_PROXY="$_no_proxy"
MG_USE_BUN="$_use_bun"
EOF

	if ! sh -n "$_work/env.conf" 2>/dev/null; then
		json_err "生成 env.conf 校验失败"
		exit 1
	fi

	mkdir -p "$MAGPIE_DIR/config"
	atomic_replace_with_bak "$_work/env.conf" "$MAGPIE_ENV_CONF" 600 || { json_err "写入 env.conf 失败"; exit 1; }
	if ! ensure_magpie_init_env_loader; then
		rollback_from_bak "$MAGPIE_ENV_CONF" || true
		json_err "更新 /etc/init.d/magpie env.conf 加载段失败"
		exit 1
	fi

	/etc/init.d/magpie restart </dev/null >/dev/null 2>&1 || true
	if magpie_wait_healthy "$_gw_port"; then
		jq -cn --argjson gw_port "$_gw_port" --argjson web_port "$_web_port" \
			'{ok:true, gateway_port:$gw_port, web_port:$web_port, message:"Magpie 运行参数已保存生效并验证网关健康"}'
		return 0
	fi

	rollback_from_bak "$MAGPIE_ENV_CONF" || true
	/etc/init.d/magpie restart </dev/null >/dev/null 2>&1 || true
	jq -cn '{ok:false, rolled_back:true, message:"Magpie 重启后网关健康检查未通过，已自动回滚至上一配置"}'
	exit 1
}

cmd_magpie_key_add() {
	_in="$(read_payload_to_file "$@")" || { json_err "无法读取请求参数"; exit 1; }
	trap 'rm -f "$_in"' EXIT

	if [ ! -x "$MAGPIE_BIN" ]; then
		json_err "magpie 二进制不存在"
		exit 1
	fi

	_name="$(jq -r '.name // ""' "$_in" 2>/dev/null | tr -d '\r\n')"
	_ro="$(jq -r 'if .read_only == true then "1" else "0" end' "$_in" 2>/dev/null)"
	if [ -z "$_name" ] || ! printf '%s' "$_name" | grep -qE '^[A-Za-z0-9._-]{1,40}$'; then
		json_err "Key 名称无效（仅允许 1~40 位字母、数字、点、横线或下划线）"
		exit 1
	fi

	if [ "$_ro" = "1" ]; then
		_out="$(magpie_cli gateway-key add "$_name" --read-only 2>&1)"
	else
		_out="$(magpie_cli gateway-key add "$_name" 2>&1)"
	fi
	_rc=$?
	if [ "$_rc" -ne 0 ]; then
		_safe="$(printf '%s' "$_out" | tail -n 5 | redact_stream)"
		json_err "创建 Gateway Key 失败: ${_safe:-rc=$_rc}"
		exit 1
	fi

	# 仅在本次创建响应提取一次性明文 Key 供前端弹窗复制，绝不写任何日志
	_new_key="$(printf '%s\n' "$_out" | grep -oE 'mgk_[A-Za-z0-9._-]{16,}' | head -n 1)"
	if [ -z "$_new_key" ]; then
		_new_key="$(printf '%s\n' "$_out" | awk '/^[A-Za-z0-9._-]{24,}$/ {print; exit}')"
	fi

	rm -f /tmp/n1-cache-magpie-keys.json
	jq -cn --arg name "$_name" --arg key "$_new_key" \
		'{ok:true, name:$name, once_key:$key, message:"Gateway Key 已创建（明文仅展示本次，请立即复制保存）"}'
}

cmd_magpie_key_remove() {
	_in="$(read_payload_to_file "$@")" || { json_err "无法读取请求参数"; exit 1; }
	trap 'rm -f "$_in"' EXIT

	if [ ! -x "$MAGPIE_BIN" ]; then
		json_err "magpie 二进制不存在"
		exit 1
	fi

	_id="$(jq -r '.id // ""' "$_in" 2>/dev/null | tr -d '\r\n')"
	_force="$(jq -r 'if .force == true then "1" else "0" end' "$_in" 2>/dev/null)"
	if [ -z "$_id" ] || ! printf '%s' "$_id" | grep -qE '^[A-Za-z0-9_-]{4,64}$'; then
		json_err "Key ID 格式无效"
		exit 1
	fi

	_cur_keys="$(magpie_keys_json)"
	_cnt="$(printf '%s' "$_cur_keys" | jq 'length' 2>/dev/null || echo 0)"
	if [ "$_cnt" -le 1 ] && [ "$_force" != "1" ]; then
		jq -cn '{ok:false, require_force:true, message:"这是最后一个 Gateway Key，删除将导致公网/局域网客户端全部失去调用凭据，需二次强确认"}'
		return 0
	fi

	_out="$(magpie_cli gateway-key remove "$_id" 2>&1)"
	_rc=$?
	if [ "$_rc" -eq 0 ]; then
		rm -f /tmp/n1-cache-magpie-keys.json
		jq -cn --arg id "$_id" '{ok:true, id:$id, message:"Gateway Key 已吊销"}'
	else
		_safe="$(printf '%s' "$_out" | tail -n 5 | redact_stream)"
		json_err "吊销失败: ${_safe:-rc=$_rc}"
		exit 1
	fi
}

cmd_magpie_check() {
	if [ ! -x "$UPDATE_MAGPIE_SCRIPT" ]; then
		json_err "更新脚本不存在: $UPDATE_MAGPIE_SCRIPT"
		exit 1
	fi
	_cur=""
	[ -x "$MAGPIE_BIN" ] && _cur="$("$MAGPIE_BIN" --version 2>/dev/null | awk '{print $2}' | head -n 1)"

	_out="$(run_tmo 25 "$UPDATE_MAGPIE_SCRIPT" --check 2>&1)"
	_rc=$?
	_line="$(printf '%s\n' "$_out" | tail -n 1 | tr -d '\r' | redact_stream)"
	if [ "$_rc" -ne 0 ]; then
		jq -cn --arg cur "${_cur:-unknown}" --arg msg "检查更新失败: ${_line:-无法连接 GitHub Releases}" \
			'{ok:false, current_version:$cur, latest_version:"", update_available:false, message:$msg}'
		return 0
	fi

	case "$_line" in
	*"update available:"*)
		_latest="$(printf '%s' "$_line" | awk -F'->' '{print $2}' | tr -d ' \r\n')"
		jq -cn --arg cur "${_cur:-unknown}" --arg lat "$_latest" --arg msg "$_line" \
			'{ok:true, current_version:$cur, latest_version:$lat, update_available:true, message:$msg}'
		;;
	*)
		jq -cn --arg cur "${_cur:-unknown}" --arg msg "${_line:-已是最新版本}" \
			'{ok:true, current_version:$cur, latest_version:$cur, update_available:false, message:$msg}'
		;;
	esac
}

cmd_magpie_update() {
	if pgrep -f '[u]pdate-magpie\.sh' >/dev/null 2>&1; then
		jq -cn '{ok:false, running:true, message:"Magpie 更新任务已在运行中，请稍后查看 update-magpie 日志"}'
		return 0
	fi
	if [ ! -x "$UPDATE_MAGPIE_SCRIPT" ]; then
		json_err "更新脚本不可执行"
		exit 1
	fi
	(
		flock -n 9 || exit 0
		"$UPDATE_MAGPIE_SCRIPT" --now >>"$MAGPIE_UPDATE_LOG" 2>&1
	) 9>"$MAGPIE_MANUAL_LOCK" </dev/null >/dev/null 2>&1 &
	jq -cn --arg log "$MAGPIE_UPDATE_LOG" '{ok:true, message:"已在后台触发 Magpie 版本更新（含 ELF 校验、原子切换与失败回滚）", log:$log}'
}

cmd_magpie_rollback() {
	if [ ! -x "$MAGPIE_PREV_BIN" ]; then
		json_err "未找到可回滚的上一版本二进制 ($MAGPIE_PREV_BIN)"
		exit 1
	fi
	magpie_load_env_defaults
	_tmp_cur="/tmp/magpie-before-rollback.$$"
	cp -f "$MAGPIE_BIN" "$_tmp_cur" 2>/dev/null || true
	if ! mv -f "$MAGPIE_PREV_BIN" "$MAGPIE_BIN"; then
		rm -f "$_tmp_cur"
		json_err "替换二进制失败"
		exit 1
	fi
	chmod 755 "$MAGPIE_BIN"
	/etc/init.d/magpie restart </dev/null >/dev/null 2>&1 || true
	if magpie_wait_healthy "$MG_GW_PORT"; then
		[ -f "$_tmp_cur" ] && mv -f "$_tmp_cur" "$MAGPIE_PREV_BIN" && chmod 755 "$MAGPIE_PREV_BIN"
		_new_ver="$("$MAGPIE_BIN" --version 2>/dev/null | awk '{print $2}' | head -n 1)"
		jq -cn --arg ver "${_new_ver:-unknown}" '{ok:true, version:$ver, message:("已成功回滚到版本 " + $ver + " 且网关健康")}'
		return 0
	fi
	# 回滚版本不健康则恢复
	if [ -f "$_tmp_cur" ]; then
		mv -f "$_tmp_cur" "$MAGPIE_BIN" && chmod 755 "$MAGPIE_BIN"
		/etc/init.d/magpie restart </dev/null >/dev/null 2>&1 || true
	fi
	json_err "回滚后网关健康检查未通过，已恢复原二进制"
	exit 1
}

magpie_build_web_urls() {
	magpie_load_env_defaults
	_lan_ip="$(uci -q get network.lan.ipaddr 2>/dev/null | cut -d/ -f1)"
	[ -n "$_lan_ip" ] || _lan_ip="192.168.5.3"
	_ts_ip="$(magpie_tailscale_ip4)"
	_cf_web_host="$(magpie_cf_public_host "$MG_WEB_PORT")"

	MG_WEB_LAN_BASE="http://${_lan_ip}:${MG_WEB_PORT}"
	if [ -n "$_cf_web_host" ]; then
		MG_WEB_PUB_BASE="https://${_cf_web_host}"
	else
		MG_WEB_PUB_BASE=""
	fi
	if [ -n "$_ts_ip" ]; then
		MG_WEB_TS_BASE="http://${_ts_ip}:${MG_WEB_PORT}"
	else
		MG_WEB_TS_BASE=""
	fi
}

# 更换 Magpie 控制台 Web Key（支持随机生成 32 位十六进制或自定义 Key，严格校验、原子落盘 chmod 600 并重启生效）
# 绝不将新 Key 写入任何日志；仅本次 JSON 响应返回供前端弹窗一键复制。
cmd_magpie_webkey_rotate() {
	_custom_key=""
	_dry_run=0
	_in=""
	if [ "$#" -gt 0 ]; then
		_in="$(read_payload_to_file "$@")" || { json_err "无法读取请求参数"; exit 1; }
		trap 'rm -f "$_in"' EXIT
		if [ -s "$_in" ]; then
			if jq -e 'type == "object"' "$_in" >/dev/null 2>&1; then
				_custom_key="$(jq -r '.key // ""' "$_in" 2>/dev/null | tr -d '\r\n')"
				_dr="$(jq -r 'if .dry_run == true then "1" else "0" end' "$_in" 2>/dev/null)"
				[ "$_dr" = "1" ] && _dry_run=1
			else
				_custom_key="$(cat "$_in" 2>/dev/null | tr -d '\r\n')"
			fi
		fi
	fi

	_mode="random"
	if [ -n "$_custom_key" ]; then
		_mode="custom"
		_len="${#_custom_key}"
		if [ "$_len" -lt 16 ] || [ "$_len" -gt 128 ]; then
			json_err "自定义 Web Key 长度须在 16 ~ 128 个字符之间"
			exit 1
		fi
		if ! printf '%s' "$_custom_key" | grep -qE '^[A-Za-z0-9_-]{16,128}$'; then
			json_err "自定义 Web Key 仅允许字母、数字、下划线(_)与短横线(-)"
			exit 1
		fi
		_new_key="$_custom_key"
	else
		_new_key="$(head -c 16 /dev/urandom | hexdump -v -e '/1 "%02x"' 2>/dev/null | tr -d '\r\n')"
		if [ "${#_new_key}" -ne 32 ]; then
			json_err "随机生成 Web Key 失败"
			exit 1
		fi
	fi

	magpie_build_web_urls

	if [ "$_dry_run" -eq 1 ]; then
		jq -cn \
			--arg mode "$_mode" \
			--argjson key_length "${#_new_key}" \
			--arg pub_base "$MG_WEB_PUB_BASE" \
			--arg lan_base "$MG_WEB_LAN_BASE" \
			--arg ts_base "$MG_WEB_TS_BASE" \
			'{
				ok: true,
				dry_run: true,
				mode: $mode,
				key_length: $key_length,
				public_url: $pub_base,
				lan_url: $lan_base,
				tailscale_url: $ts_base,
				message: "Web Key 参数校验通过（干跑模式，未写入 .web-key 且未重启服务）"
			}'
		return 0
	fi

	_wk_file="$MAGPIE_DIR/.web-key"
	_wk_tmp="$(mktemp "$MAGPIE_DIR/.web-key.tmp.XXXXXX" 2>/dev/null)" || { json_err "无法创建临时密钥文件"; exit 1; }
	chmod 600 "$_wk_tmp" 2>/dev/null || true
	printf '%s' "$_new_key" >"$_wk_tmp"
	if [ -f "$_wk_file" ]; then
		cp -p "$_wk_file" "${_wk_file}.bak" 2>/dev/null || true
		chmod 600 "${_wk_file}.bak" 2>/dev/null || true
	fi
	if ! mv -f "$_wk_tmp" "$_wk_file"; then
		rm -f "$_wk_tmp"
		json_err "原子写入 .web-key 失败"
		exit 1
	fi
	chmod 600 "$_wk_file" 2>/dev/null || true

	/etc/init.d/magpie restart </dev/null >/dev/null 2>&1 || true
	if magpie_wait_healthy "$MG_GW_PORT"; then
		sed -i 's/?k=[A-Za-z0-9_-]\{8,128\}//g' "$MAGPIE_LOG" 2>/dev/null || true
		chmod 600 "$MAGPIE_LOG" 2>/dev/null || true
		_pub_login=""
		[ -n "$MG_WEB_PUB_BASE" ] && _pub_login="${MG_WEB_PUB_BASE}/?k=${_new_key}"
		_lan_login="${MG_WEB_LAN_BASE}/?k=${_new_key}"
		_ts_login=""
		[ -n "$MG_WEB_TS_BASE" ] && _ts_login="${MG_WEB_TS_BASE}/?k=${_new_key}"

		jq -cn \
			--arg mode "$_mode" \
			--arg web_key "$_new_key" \
			--arg pub_url "$MG_WEB_PUB_BASE" \
			--arg lan_url "$MG_WEB_LAN_BASE" \
			--arg ts_url "$MG_WEB_TS_BASE" \
			--arg pub_login "$_pub_login" \
			--arg lan_login "$_lan_login" \
			--arg ts_login "$_ts_login" \
			'{
				ok: true,
				mode: $mode,
				web_key: $web_key,
				public_url: $pub_url,
				lan_url: $lan_url,
				tailscale_url: $ts_url,
				public_login_url: $pub_login,
				lan_login_url: $lan_login,
				tailscale_login_url: $ts_login,
				message: "Web Key 已原子更换并重启 Magpie 生效（请立即复制保存）"
			}'
		return 0
	fi

	# 重启健康检查未通过则回滚旧 .web-key
	if [ -f "${_wk_file}.bak" ]; then
		mv -f "${_wk_file}.bak" "$_wk_file" 2>/dev/null || true
		chmod 600 "$_wk_file" 2>/dev/null || true
		/etc/init.d/magpie restart </dev/null >/dev/null 2>&1 || true
	fi
	json_err "更换 Web Key 后 Magpie 网关健康检查未通过，已回滚旧密钥"
	exit 1
}

# 仅在管理员主动点击「复制当前登录链接」时按需读取 .web-key 返回，平时 magpie-info 绝不泄露
cmd_magpie_webkey_reveal() {
	_wk_file="$MAGPIE_DIR/.web-key"
	if [ ! -r "$_wk_file" ] || [ ! -s "$_wk_file" ]; then
		json_err "尚未生成 .web-key，请先启动 Magpie 或点击更换 Web Key"
		exit 1
	fi
	_wk="$(head -n 1 "$_wk_file" 2>/dev/null | tr -d '\r\n')"
	if [ -z "$_wk" ]; then
		json_err ".web-key 内容为空"
		exit 1
	fi
	magpie_build_web_urls
	_pub_login=""
	[ -n "$MG_WEB_PUB_BASE" ] && _pub_login="${MG_WEB_PUB_BASE}/?k=${_wk}"
	_lan_login="${MG_WEB_LAN_BASE}/?k=${_wk}"
	_ts_login=""
	[ -n "$MG_WEB_TS_BASE" ] && _ts_login="${MG_WEB_TS_BASE}/?k=${_wk}"

	jq -cn \
		--arg web_key "$_wk" \
		--arg pub_url "$MG_WEB_PUB_BASE" \
		--arg lan_url "$MG_WEB_LAN_BASE" \
		--arg ts_url "$MG_WEB_TS_BASE" \
		--arg pub_login "$_pub_login" \
		--arg lan_login "$_lan_login" \
		--arg ts_login "$_ts_login" \
		'{
			ok: true,
			web_key: $web_key,
			public_url: $pub_url,
			lan_url: $lan_url,
			tailscale_url: $ts_url,
			public_login_url: $pub_login,
			lan_login_url: $lan_login,
			tailscale_login_url: $ts_login
		}'
}
