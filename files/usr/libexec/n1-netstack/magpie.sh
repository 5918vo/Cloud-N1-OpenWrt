#!/bin/sh
# magpie.sh — Tab 4 模型网关 (magpie) 状态、运行参数、Gateway Key、Web Key 与版本运维
# 安全约束：
#   * 严禁 source (`.`) env.conf；全部配置通过 common.sh 的 read_kv_conf 纯只读解析
#   * 写 env.conf 全部使用单引号安全转义 + 强制 URL/字符白名单校验 + with_config_lock 写锁
#   * magpie-info 等常规接口绝不读取或回显 .web-key、.gateway-key 或旧 Gateway Key 明文
#   * magpie-webkey-rotate / magpie-webkey-reveal 仅受 LuCI 管理员 rpcd 会话保护按需触发，绝不落盘日志

MAGPIE_ENV_CONF="$MAGPIE_DIR/config/env.conf"
MAGPIE_PREV_BIN="$MAGPIE_DIR/bin/magpie.prev"
MAGPIE_INIT="/etc/init.d/magpie"
MAGPIE_KEYS_CACHE="/tmp/n1-cache-magpie-keys.json"

magpie_cli() {
	HOME="$MAGPIE_DIR/config" XDG_CONFIG_HOME="$MAGPIE_DIR/config" \
		run_tmo 10 "$MAGPIE_BIN" "$@"
}

# 单引号安全转义（禁止双引号变量展开注入）
magpie_sh_quote() {
	printf "'%s'" "$(printf '%s' "${1:-}" | sed "s/'/'\\\\''/g")"
}

# 动态获取 N1 旁路由 LAN IP（消除硬编码个人 IP）
magpie_lan_ip() {
	_ip=""
	if command -v ip >/dev/null 2>&1; then
		_ip="$(ip -4 addr show dev br-lan 2>/dev/null | awk '/inet / { sub(/\/.*/, "", $2); print $2; exit }')"
	fi
	if [ -z "$_ip" ] && command -v uci >/dev/null 2>&1; then
		_ip="$(uci -q get network.lan.ipaddr 2>/dev/null | cut -d/ -f1 | awk '{print $1}')"
	fi
	if valid_ipv4 "$_ip"; then
		printf '%s' "$_ip"
	else
		printf '%s3' "$(lan_subnet_prefix)"
	fi
}

# 从现网 cloudflared config.yml 动态发现映射指定端口的公网域名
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

# 从已知公网域名中推导根域后缀（如 api.example.com -> .example.com），无则返回空
magpie_cf_root_suffix() {
	_h="${1:-}"
	[ -n "$_h" ] || return 0
	printf '%s\n' "$_h" | awk -F'.' '
		NF >= 3 { printf ".%s.%s", $(NF-1), $NF }
		NF == 2 { printf ".%s.%s", $1, $2 }
	'
}

# 校验 URL 格式与安全字符白名单（绝不允许 $, `, ;, |, &, ", '\'' 等注入字符）
magpie_valid_url() {
	_u="${1:-}"
	_allow_socks="${2:-0}"
	[ -n "$_u" ] || return 1
	if printf '%s' "$_u" | grep -qE '[[:space:]"'"'"'\\$;`&|<>(){}]'; then
		return 1
	fi
	if [ "$_allow_socks" = "1" ]; then
		printf '%s' "$_u" | grep -qE '^(https?|socks5)://[][A-Za-z0-9._:@/%+~#-]+$'
	else
		printf '%s' "$_u" | grep -qE '^https?://[][A-Za-z0-9._:@/%+~#-]+$'
	fi
}

magpie_valid_no_proxy() {
	_np="${1:-}"
	[ -z "$_np" ] && return 0
	printf '%s' "$_np" | grep -qE '^[A-Za-z0-9.,:/_-]+$'
}

magpie_conf_has_empty_key() {
	_f="$1"
	_k="$2"
	[ -r "$_f" ] || return 1
	grep -qE "^[[:space:]]*(export[[:space:]]+)?${_k}=[\"']?[\"']?[[:space:]]*(#.*)?$" "$_f" 2>/dev/null
}

magpie_load_env_defaults() {
	_lan_ip="$(magpie_lan_ip)"
	_lan_cidr="$(lan_subnet_prefix)0/24"

	MG_GW_PORT=3425
	MG_WEB_PORT=3430
	MG_PUBLIC_URL="http://${_lan_ip}:3425"
	MG_PROXY_ENABLED=1
	MG_PROXY_URL="http://127.0.0.1:7890"
	MG_USE_BUN=1

	# 从 /etc/init.d/magpie 纯只读提取默认值（严禁 source，自动跳过未展开的 ${VAR} 字面量）
	if [ -r "$MAGPIE_INIT" ]; then
		_p="$(read_kv_conf "$MAGPIE_INIT" MG_GW_PORT "")"
		if [ -z "$_p" ]; then
			_p="$(sed -n 's/.*MAGPIE_ADDR=[^:]*:\([0-9][0-9]*\).*/\1/p' "$MAGPIE_INIT" | head -n 1)"
		fi
		valid_port "$_p" 1 65535 && MG_GW_PORT="$_p"

		_wp="$(read_kv_conf "$MAGPIE_INIT" MG_WEB_PORT "")"
		if [ -z "$_wp" ]; then
			_wp="$(sed -n 's/.*--addr 0\.0\.0\.0:\([0-9][0-9]*\).*/\1/p' "$MAGPIE_INIT" | head -n 1)"
		fi
		valid_port "$_wp" 1 65535 && MG_WEB_PORT="$_wp"

		_pub="$(read_kv_conf "$MAGPIE_INIT" MG_PUBLIC_URL "")"
		magpie_valid_url "$_pub" 0 && MG_PUBLIC_URL="$_pub"

		_pe="$(read_kv_conf "$MAGPIE_INIT" MG_PROXY_ENABLED "")"
		case "$_pe" in 0|1) MG_PROXY_ENABLED="$_pe" ;; esac

		_prx="$(read_kv_conf "$MAGPIE_INIT" MG_PROXY_URL "")"
		magpie_valid_url "$_prx" 1 && MG_PROXY_URL="$_prx"

		_ub="$(read_kv_conf "$MAGPIE_INIT" MG_USE_BUN "")"
		case "$_ub" in 0|1) MG_USE_BUN="$_ub" ;; esac
	fi

	# 动态构造默认 NO_PROXY（从现网 cloudflared config.yml 提取根域，绝不硬编码个人域名）
	_cf_hint_host="$(magpie_cf_public_host "$MG_GW_PORT")"
	[ -n "$_cf_hint_host" ] || _cf_hint_host="$(magpie_cf_public_host "$MG_WEB_PORT")"
	_cf_sfx="$(magpie_cf_root_suffix "$_cf_hint_host")"
	MG_NO_PROXY="127.0.0.1,localhost,${_lan_cidr},172.16.0.0/12${_cf_sfx:+,$_cf_sfx}"

	if [ -r "$MAGPIE_INIT" ]; then
		_np="$(read_kv_conf "$MAGPIE_INIT" MG_NO_PROXY "")"
		if [ -n "$_np" ] && magpie_valid_no_proxy "$_np"; then
			MG_NO_PROXY="$_np"
		fi
	fi

	# env.conf 优先级最高：全程纯只读 read_kv_conf 解析（绝不执行 shell 代码）
	if [ -r "$MAGPIE_ENV_CONF" ]; then
		_v="$(read_kv_conf "$MAGPIE_ENV_CONF" MG_GW_PORT "$MG_GW_PORT")"
		valid_port "$_v" 1 65535 && MG_GW_PORT="$_v"

		_v="$(read_kv_conf "$MAGPIE_ENV_CONF" MG_WEB_PORT "$MG_WEB_PORT")"
		valid_port "$_v" 1 65535 && MG_WEB_PORT="$_v"

		_v="$(read_kv_conf "$MAGPIE_ENV_CONF" MG_PUBLIC_URL "$MG_PUBLIC_URL")"
		magpie_valid_url "$_v" 0 && MG_PUBLIC_URL="$_v"

		_v="$(read_kv_conf "$MAGPIE_ENV_CONF" MG_PROXY_ENABLED "$MG_PROXY_ENABLED")"
		case "$_v" in 0|1) MG_PROXY_ENABLED="$_v" ;; esac

		if magpie_conf_has_empty_key "$MAGPIE_ENV_CONF" MG_PROXY_URL; then
			MG_PROXY_URL=""
		else
			_v="$(read_kv_conf "$MAGPIE_ENV_CONF" MG_PROXY_URL "$MG_PROXY_URL")"
			magpie_valid_url "$_v" 1 && MG_PROXY_URL="$_v"
		fi

		if magpie_conf_has_empty_key "$MAGPIE_ENV_CONF" MG_NO_PROXY; then
			MG_NO_PROXY=""
		else
			_v="$(read_kv_conf "$MAGPIE_ENV_CONF" MG_NO_PROXY "$MG_NO_PROXY")"
			magpie_valid_no_proxy "$_v" && MG_NO_PROXY="$_v"
		fi

		_v="$(read_kv_conf "$MAGPIE_ENV_CONF" MG_USE_BUN "$MG_USE_BUN")"
		case "$_v" in 0|1) MG_USE_BUN="$_v" ;; esac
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
		jq -cn --arg ver "${_bver:-unknown}" --arg path "$_bun_path" \
			'{installed: true, version: $ver, path: $path}' 2>/dev/null || \
			printf '{"installed":true,"version":"%s","path":"%s"}\n' \
				"$(jstr "${_bver:-unknown}")" "$(jstr "$_bun_path")"
	else
		echo '{"installed":false,"version":"","path":""}'
	fi
}

# 解析 magpie gateway-key list，严格丢弃 GATEWAY KEY 列（绝不回显任何 Key 字符）
# 仅当 caller-keys.json 存在且非空时启用 30s TTL + mtime:size 缓存；传 --fresh 时强制实时读取
magpie_keys_json() {
	_fresh=0
	[ "${1:-}" = "--fresh" ] && _fresh=1

	if [ ! -x "$MAGPIE_BIN" ]; then
		echo "[]"
		return
	fi

	_ck_file="$MAGPIE_DIR/config/magpie/caller-keys.json"
	_can_cache=0
	_sig=""
	_now="$(date +%s 2>/dev/null || echo 0)"
	if [ -s "$_ck_file" ]; then
		_can_cache=1
		_sig="$(file_sig "$_ck_file")"
	fi

	if [ "$_fresh" -eq 0 ] && [ "$_can_cache" -eq 1 ] && [ -r "$MAGPIE_KEYS_CACHE" ]; then
		_first="$(head -n 1 "$MAGPIE_KEYS_CACHE" 2>/dev/null)"
		_cepoch="$(file_epoch "$MAGPIE_KEYS_CACHE")"
		_age=$((_now - _cepoch))
		if [ "$_first" = "$_sig" ] && [ "$_age" -ge 0 ] && [ "$_age" -le 30 ]; then
			_cached="$(tail -n +2 "$MAGPIE_KEYS_CACHE" 2>/dev/null)"
			_valid="$(safe_json_or "$_cached" "")"
			if [ -n "$_valid" ]; then
				printf '%s\n' "$_valid"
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
	_res="$(safe_json_or "$_res" "[]")"

	if [ "$_can_cache" -eq 1 ]; then
		printf '%s\n%s\n' "$_sig" "$_res" >"${MAGPIE_KEYS_CACHE}.tmp.$$" 2>/dev/null && \
			mv -f "${MAGPIE_KEYS_CACHE}.tmp.$$" "$MAGPIE_KEYS_CACHE" 2>/dev/null || rm -f "${MAGPIE_KEYS_CACHE}.tmp.$$"
	else
		rm -f "$MAGPIE_KEYS_CACHE" 2>/dev/null || true
	fi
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

cmd_magpie_info() {
	_mg_work="$(mktemp -d /tmp/n1-mginfo.XXXXXX 2>/dev/null)" || _mg_work="/tmp/n1-mginfo.$$"
	mkdir -p "$_mg_work" 2>/dev/null || true
	trap 'rm -rf "$_mg_work"' EXIT

	magpie_load_env_defaults

	_pid="$(pid_of magpie)"
	_rss="$(rss_of_pid "$_pid")"
	_en="$(svc_enabled magpie)"
	if [ -n "$_pid" ]; then
		_run=true
		_pid_json="$_pid"
	else
		_run=false
		_pid_json="null"
	fi

	# 并行执行端口采集、本地 3425/3430 探活、版本查询、Bun 检测、Key 列表与 Tailscale IP
	if [ "$_run" = "true" ]; then
		{ ports_of_pid "$_pid" >"$_mg_work/ports.txt" 2>/dev/null || true; } &
		{
			_code="$(run_tmo 3 curl -s --connect-timeout 1 --max-time 2 -o "$_mg_work/models.json" -w '%{http_code}' "http://127.0.0.1:${MG_GW_PORT}/v1/models" 2>/dev/null || echo 000)"
			printf '%s\n' "$_code" >"$_mg_work/gw_code.txt"
		} &
		{
			_wcode="$(run_tmo 2 curl -s --connect-timeout 1 --max-time 1 -o /dev/null -w '%{http_code}' "http://127.0.0.1:${MG_WEB_PORT}/" 2>/dev/null || echo 000)"
			printf '%s\n' "$_wcode" >"$_mg_work/web_code.txt"
		} &
	fi

	{ cached_bin_version magpie "$MAGPIE_BIN" "$MAGPIE_BIN" --version | awk '{print $2}' >"$_mg_work/ver.txt" 2>/dev/null || true; } &
	if [ -x "$MAGPIE_PREV_BIN" ]; then
		_prev_exists=true
		{ cached_bin_version magpie-prev "$MAGPIE_PREV_BIN" "$MAGPIE_PREV_BIN" --version | awk '{print $2}' >"$_mg_work/prev_ver.txt" 2>/dev/null || true; } &
	else
		_prev_exists=false
	fi
	{ magpie_bun_info >"$_mg_work/bun.json" 2>/dev/null || true; } &
	{ magpie_keys_json >"$_mg_work/keys.json" 2>/dev/null || true; } &
	{ magpie_tailscale_ip4 >"$_mg_work/ts_ip.txt" 2>/dev/null || true; } &

	_cf_host="$(magpie_cf_public_host "$MG_GW_PORT")"
	_cf_web_host="$(magpie_cf_public_host "$MG_WEB_PORT")"
	_lan_ip="$(magpie_lan_ip)"

	wait

	if [ "$_run" = "true" ]; then
		_pcsv="$(filter_core_ports magpie "$(cat "$_mg_work/ports.txt" 2>/dev/null)")"
		_ports="$(safe_json_or "$(ports_to_json_array "$_pcsv")" "[]")"
	else
		_ports="[]"
	fi

	_ver="$(tr -d '\r\n' <"$_mg_work/ver.txt" 2>/dev/null || true)"
	_prev_ver=""
	[ "$_prev_exists" = "true" ] && _prev_ver="$(tr -d '\r\n' <"$_mg_work/prev_ver.txt" 2>/dev/null || true)"

	_gw_ok=false
	_model_cnt=0
	_web_ok=false
	if [ "$_run" = "true" ]; then
		_code="$(tr -d '\r\n' <"$_mg_work/gw_code.txt" 2>/dev/null || echo 000)"
		if [ "$_code" = "200" ] && [ -s "$_mg_work/models.json" ]; then
			_gw_ok=true
			_model_cnt="$(jq '(.data // []) | length' "$_mg_work/models.json" 2>/dev/null || echo 0)"
			case "$_model_cnt" in ''|*[!0-9]*) _model_cnt=0 ;; esac
		fi
		_wcode="$(tr -d '\r\n' <"$_mg_work/web_code.txt" 2>/dev/null || echo 000)"
		case "$_wcode" in 200|301|302|303|401|403) _web_ok=true ;; esac
	fi

	_bun="$(safe_json_or "$(cat "$_mg_work/bun.json" 2>/dev/null)" '{"installed":false,"version":"","path":""}')"
	_keys="$(safe_json_or "$(cat "$_mg_work/keys.json" 2>/dev/null)" "[]")"
	_ts_ip="$(tr -d '\r\n' <"$_mg_work/ts_ip.txt" 2>/dev/null || true)"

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

	if [ -s "$MAGPIE_DIR/.web-key" ] && [ -n "$(tr -d ' \t\r\n' <"$MAGPIE_DIR/.web-key" 2>/dev/null)" ]; then
		_wk=true
		_wk_mtime="$(file_mtime "$MAGPIE_DIR/.web-key")"
	else
		_wk=false
		_wk_mtime=""
	fi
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

# 为 /etc/init.d/magpie 注入安全只读 env.conf 加载器（严禁 source env.conf，零个人域名硬编码）
ensure_magpie_init_env_loader() {
	[ -r "$MAGPIE_INIT" ] || return 1
	grep -q 'N1_MAGPIE_ENV_CONF_V4' "$MAGPIE_INIT" 2>/dev/null && return 0

	_tmp="$(mktemp /tmp/n1-mginit.XXXXXX 2>/dev/null)" || return 1
	cat <<'EOF' >"$_tmp"
#!/bin/sh /etc/rc.common
# N1_MAGPIE_ENV_CONF_V4 — 安全只读解析 /mnt/mmcblk2p4/model-gateway/config/env.conf

START=97
STOP=10
USE_PROCD=1
NAME=magpie
BASE=/mnt/mmcblk2p4/model-gateway

read_env_kv() {
	_f="$1"
	_k="$2"
	_def="$3"
	if [ -r /usr/libexec/n1-netstack/common.sh ]; then
		(
			. /usr/libexec/n1-netstack/common.sh
			read_kv_conf "$_f" "$_k" "$_def"
		)
		return
	fi
	[ -r "$_f" ] || { printf '%s' "$_def"; return; }
	_v="$(awk -v target="$_k" '
		{
			line = $0; sub(/\r$/, "", line)
			sub(/^[[:space:]]+/, "", line); sub(/[[:space:]]+$/, "", line)
			if (line == "" || substr(line, 1, 1) == "#") next
			sub(/^export[[:space:]]+/, "", line)
			if (index(line, target "=") == 1) {
				v = substr(line, length(target) + 2)
				if (length(v) >= 2 && ((substr(v,1,1) == "\"" && substr(v,length(v),1) == "\"") || (substr(v,1,1) == "\x27" && substr(v,length(v),1) == "\x27"))) {
					v = substr(v, 2, length(v) - 2)
				}
				if (v !~ /\$\{/ && v !~ /\$\(/ && index(v, "`") == 0) out = v
			}
		}
		END { printf "%s", out }
	' "$_f" 2>/dev/null)"
	[ -n "$_v" ] && printf '%s' "$_v" || printf '%s' "$_def"
}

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

	_lan_ip="$(uci -q get network.lan.ipaddr 2>/dev/null | cut -d/ -f1 | awk '{print $1}')"
	[ -n "$_lan_ip" ] || _lan_ip="192.168.5.3"
	_env="$BASE/config/env.conf"

	MG_GW_PORT="$(read_env_kv "$_env" MG_GW_PORT 3425)"
	MG_WEB_PORT="$(read_env_kv "$_env" MG_WEB_PORT 3430)"
	MG_PUBLIC_URL="$(read_env_kv "$_env" MG_PUBLIC_URL "http://${_lan_ip}:${MG_GW_PORT}")"
	MG_PROXY_ENABLED="$(read_env_kv "$_env" MG_PROXY_ENABLED 1)"
	MG_PROXY_URL="$(read_env_kv "$_env" MG_PROXY_URL "http://127.0.0.1:7890")"
	MG_NO_PROXY="$(read_env_kv "$_env" MG_NO_PROXY "127.0.0.1,localhost,${_lan_ip%.*}.0/24,172.16.0.0/12")"
	MG_USE_BUN="$(read_env_kv "$_env" MG_USE_BUN 1)"

	case "$MG_GW_PORT" in ''|*[!0-9]*) MG_GW_PORT=3425 ;; esac
	case "$MG_WEB_PORT" in ''|*[!0-9]*) MG_WEB_PORT=3430 ;; esac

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

_magpie_save_config_apply() {
	_env_src="$1"
	_gw_port="$2"
	_web_port="$3"

	mkdir -p "$MAGPIE_DIR/config"
	if ! atomic_replace_with_bak "$_env_src" "$MAGPIE_ENV_CONF" 600; then
		json_err "写入 env.conf 失败"
		return 1
	fi
	if ! ensure_magpie_init_env_loader; then
		rollback_from_bak "$MAGPIE_ENV_CONF" || true
		json_err "更新 /etc/init.d/magpie env.conf 加载段失败"
		return 1
	fi

	safe_init_action magpie restart 15 >/dev/null || true
	if magpie_wait_healthy "$_gw_port"; then
		jq -cn --argjson gw_port "$_gw_port" --argjson web_port "$_web_port" \
			'{ok:true, gateway_port:$gw_port, web_port:$web_port, message:"Magpie 运行参数已保存生效并验证网关健康"}'
		return 0
	fi

	rollback_from_bak "$MAGPIE_ENV_CONF" || true
	safe_init_action magpie restart 15 >/dev/null || true
	jq -cn '{ok:false, rolled_back:true, message:"Magpie 重启后网关健康检查未通过，已自动回滚至上一配置"}'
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

	_def_lan_ip="$(magpie_lan_ip)"
	_gw_port="$(jq -r '.gateway_port // ""' "$_in" | tr -d '\r\n')"
	_web_port="$(jq -r '.web_port // ""' "$_in" | tr -d '\r\n')"
	_pub_url="$(jq -r --arg def "http://${_def_lan_ip}:3425" '.public_url // $def' "$_in" | tr -d '\r\n')"
	_prx_en="$(jq -r 'if .proxy_enabled == false then "0" else "1" end' "$_in")"
	_prx_url="$(jq -r '.proxy_url // ""' "$_in" | tr -d '\r\n')"
	_no_proxy="$(jq -r '.no_proxy // ""' "$_in" | tr -d '\r\n')"
	_use_bun="$(jq -r 'if .use_bun == false then "0" else "1" end' "$_in")"

	for _p in "$_gw_port" "$_web_port"; do
		if ! valid_port "$_p" 1 65535; then
			json_err "监听端口必须为 1 ~ 65535 之间的整数"
			exit 1
		fi
	done
	if [ "$_gw_port" = "$_web_port" ]; then
		json_err "网关端口与控制台端口不能相同"
		exit 1
	fi

	if ! magpie_valid_url "$_pub_url" 0; then
		json_err "MAGPIE_PUBLIC_URL 必须为合法的 http:// 或 https:// 地址且不含非法字符"
		exit 1
	fi

	# 无论 proxy_enabled 为 0 还是 1，只要 proxy_url 非空一律强制校验安全白名单（彻底根治命令注入）
	if [ "$_prx_en" = "1" ] && [ -z "$_prx_url" ]; then
		json_err "已启用出网代理，必须填写 http://、https:// 或 socks5:// 代理地址"
		exit 1
	fi
	if [ -n "$_prx_url" ] && ! magpie_valid_url "$_prx_url" 1; then
		json_err "出网代理地址无效或包含非法字符（仅允许 http://、https:// 或 socks5:// 安全 URL）"
		exit 1
	fi

	if ! magpie_valid_no_proxy "$_no_proxy"; then
		json_err "NO_PROXY 列表包含非法字符（仅允许逗号分隔主机名/IP/CIDR）"
		exit 1
	fi

	# 全部键值使用单引号安全转义写入（绝不使用双引号展开）
	{
		printf 'MG_GW_PORT=%s\n' "$(magpie_sh_quote "$_gw_port")"
		printf 'MG_WEB_PORT=%s\n' "$(magpie_sh_quote "$_web_port")"
		printf 'MG_PUBLIC_URL=%s\n' "$(magpie_sh_quote "$_pub_url")"
		printf 'MG_PROXY_ENABLED=%s\n' "$(magpie_sh_quote "$_prx_en")"
		printf 'MG_PROXY_URL=%s\n' "$(magpie_sh_quote "$_prx_url")"
		printf 'MG_NO_PROXY=%s\n' "$(magpie_sh_quote "$_no_proxy")"
		printf 'MG_USE_BUN=%s\n' "$(magpie_sh_quote "$_use_bun")"
	} >"$_work/env.conf"
	chmod 600 "$_work/env.conf"

	if ! sh -n "$_work/env.conf" 2>/dev/null; then
		json_err "生成 env.conf 校验失败"
		exit 1
	fi

	with_config_lock magpie _magpie_save_config_apply "$_work/env.conf" "$_gw_port" "$_web_port"
	exit $?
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

	rm -f "$MAGPIE_KEYS_CACHE"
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

	# 删除前强制读取实时 Key 列表（严禁依赖旧缓存）
	_cur_keys="$(magpie_keys_json --fresh)"
	_cnt="$(printf '%s' "$_cur_keys" | jq 'length' 2>/dev/null || echo 0)"
	if [ "$_cnt" -le 1 ] && [ "$_force" != "1" ]; then
		jq -cn '{ok:false, require_force:true, message:"这是最后一个 Gateway Key，删除将导致公网/局域网客户端全部失去调用凭据，需二次强确认"}'
		return 0
	fi

	_out="$(magpie_cli gateway-key remove "$_id" 2>&1)"
	_rc=$?
	if [ "$_rc" -eq 0 ]; then
		rm -f "$MAGPIE_KEYS_CACHE"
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
	) 9>"$MAGPIE_MANUAL_LOCK" </dev/null >/dev/null 2>&1 1000>&- &
	jq -cn --arg log "$MAGPIE_UPDATE_LOG" '{ok:true, message:"已在后台触发 Magpie 版本更新（含 ELF 校验、原子切换与失败回滚）", log:$log}'
}

_magpie_rollback_apply() {
	_gw_port="$1"
	_tmp_cur="/tmp/magpie-before-rollback.$$"
	cp -f "$MAGPIE_BIN" "$_tmp_cur" 2>/dev/null || true
	if ! mv -f "$MAGPIE_PREV_BIN" "$MAGPIE_BIN"; then
		rm -f "$_tmp_cur"
		json_err "替换二进制失败"
		return 1
	fi
	chmod 755 "$MAGPIE_BIN"
	rm -f /tmp/n1-cache-ver-magpie.txt /tmp/n1-cache-ver-magpie-prev.txt
	safe_init_action magpie restart 15 >/dev/null || true
	if magpie_wait_healthy "$_gw_port"; then
		[ -f "$_tmp_cur" ] && mv -f "$_tmp_cur" "$MAGPIE_PREV_BIN" && chmod 755 "$MAGPIE_PREV_BIN"
		_new_ver="$("$MAGPIE_BIN" --version 2>/dev/null | awk '{print $2}' | head -n 1)"
		jq -cn --arg ver "${_new_ver:-unknown}" '{ok:true, version:$ver, message:("已成功回滚到版本 " + $ver + " 且网关健康")}'
		return 0
	fi
	if [ -f "$_tmp_cur" ]; then
		mv -f "$_tmp_cur" "$MAGPIE_BIN" && chmod 755 "$MAGPIE_BIN"
		safe_init_action magpie restart 15 >/dev/null || true
	fi
	json_err "回滚后网关健康检查未通过，已恢复原二进制"
	return 1
}

cmd_magpie_rollback() {
	if [ ! -x "$MAGPIE_PREV_BIN" ]; then
		json_err "未找到可回滚的上一版本二进制 ($MAGPIE_PREV_BIN)"
		exit 1
	fi
	magpie_load_env_defaults
	with_config_lock magpie _magpie_rollback_apply "$MG_GW_PORT"
	exit $?
}

magpie_build_web_urls() {
	magpie_load_env_defaults
	_lan_ip="$(magpie_lan_ip)"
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

_magpie_webkey_rotate_apply() {
	_wk_tmp="$1"
	_new_key="$2"
	_mode="$3"
	_wk_file="$MAGPIE_DIR/.web-key"

	if ! atomic_replace_with_bak "$_wk_tmp" "$_wk_file" 600; then
		json_err "原子写入 .web-key 失败"
		return 1
	fi

	safe_init_action magpie restart 15 >/dev/null || true
	if magpie_wait_healthy "$MG_GW_PORT"; then
		# 轮换成功立即删除旧密钥备份文件，避免旧密钥残留磁盘
		rm -f "${_wk_file}.bak" 2>/dev/null || true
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
	if rollback_from_bak "$_wk_file"; then
		chmod 600 "$_wk_file" 2>/dev/null || true
		safe_init_action magpie restart 15 >/dev/null || true
	fi
	rm -f "${_wk_file}.bak" 2>/dev/null || true
	json_err "更换 Web Key 后 Magpie 网关健康检查未通过，已回滚旧密钥"
	return 1
}

# 更换 Magpie 控制台 Web Key（支持随机生成 32 位十六进制或自定义 Key，严格校验、原子落盘 chmod 600 并重启生效）
# 绝不将新 Key 写入任何日志；仅本次 JSON 响应返回供前端弹窗一键复制。
cmd_magpie_webkey_rotate() {
	_custom_key=""
	_dry_run=0
	_in=""
	_wk_tmp=""
	trap 'rm -f "${_in:-}" "${_wk_tmp:-}"' EXIT

	if [ "$#" -gt 0 ]; then
		_in="$(read_payload_to_file "$@")" || { json_err "无法读取请求参数"; exit 1; }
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

	mkdir -p "$MAGPIE_DIR"
	_wk_tmp="$(mktemp "$MAGPIE_DIR/.web-key.src.XXXXXX" 2>/dev/null)" || { json_err "无法创建临时密钥文件"; exit 1; }
	chmod 600 "$_wk_tmp" 2>/dev/null || true
	printf '%s' "$_new_key" >"$_wk_tmp"

	with_config_lock magpie _magpie_webkey_rotate_apply "$_wk_tmp" "$_new_key" "$_mode"
	exit $?
}

# 仅在管理员主动点击「复制当前登录链接」或「查看 / 打开控制台」时按需读取 .web-key 返回，平时 magpie-info 绝不泄露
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
