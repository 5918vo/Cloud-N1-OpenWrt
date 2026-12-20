#!/bin/sh
# tunnel.sh — Tab 5 内网穿透与远程组网 (cloudflared & tailscale) 读取与安全事务保存
# 安全约束：
#   * 绝不回显 .tunnel-token、credentials 文件内容或真实 tunnel UUID，错误输出统一经 redact_stream 脱敏
#   * 重建 config.yml 时完整保留 ingress: 之前除 protocol: 外的全部顶层指令（含 metrics: 127.0.0.1:20241）
#   * Ingress 编辑保存前严格执行 cloudflared tunnel --config /tmp/.../cf-test.yml ingress validate

TUNNEL_CONF="$CONFIG_DIR/tunnel.conf"
CF_INIT="/etc/init.d/cloudflared"

tunnel_sh_quote() {
	printf "'%s'" "$(printf '%s' "${1:-}" | sed "s/'/'\\\\''/g")"
}

# 校验 IPv6 CIDR（含 /0..128 掩码）
tunnel_valid_cidr6() {
	_c="${1:-}"
	case "$_c" in
	*/*)
		_addr="${_c%/*}"
		_mask="${_c#*/}"
		case "$_mask" in ''|*[!0-9]*) return 1 ;; esac
		[ "$_mask" -ge 0 ] && [ "$_mask" -le 128 ] || return 1
		printf '%s' "$_addr" | grep -qE '^[0-9A-Fa-f:]+$' || return 1
		case "$_addr" in *:*) ;; *) return 1 ;; esac
		return 0
		;;
	*)
		return 1
		;;
	esac
}

cf_token_present() {
	[ -s "$CF_TOKEN_FILE" ] || return 1
	_t="$(tr -d ' \t\r\n' <"$CF_TOKEN_FILE" 2>/dev/null || true)"
	[ -n "$_t" ]
}

cf_parse_ingress_json() {
	if [ ! -r "$CF_CONF" ]; then
		echo "[]"
		return
	fi
	_out="$(awk '
		/^[[:space:]]*ingress:/ { in_ing=1; next }
		in_ing && /^[a-zA-Z0-9_-]+:/ { in_ing=0 }
		!in_ing { next }
		/^[[:space:]]*-[[:space:]]*hostname:/ {
			if (cur_h != "" && cur_s != "") {
				printf "%s\t%s\n", cur_h, cur_s
			}
			cur_h = $0
			sub(/.*hostname:[[:space:]]*/, "", cur_h)
			sub(/[[:space:]]+#.*$/, "", cur_h)
			gsub(/["'\''\r ]/, "", cur_h)
			cur_s = ""
			next
		}
		/^[[:space:]]*-[[:space:]]*service:/ {
			if (cur_h != "" && cur_s != "") {
				printf "%s\t%s\n", cur_h, cur_s
			}
			cur_h = ""
			cur_s = ""
			next
		}
		/^[[:space:]]*service:/ && cur_h != "" {
			cur_s = $0
			sub(/.*service:[[:space:]]*/, "", cur_s)
			sub(/[[:space:]]+#.*$/, "", cur_s)
			gsub(/["'\''\r ]/, "", cur_s)
			next
		}
		END {
			if (cur_h != "" && cur_s != "") {
				printf "%s\t%s\n", cur_h, cur_s
			}
		}
	' "$CF_CONF" 2>/dev/null | jq -Rnc '[inputs | split("\t") | select(length >= 2) | {hostname: .[0], service: .[1]}]' 2>/dev/null || echo "[]")"
	safe_json_or "$_out" "[]"
}

cf_ha_connections() {
	_running="${1:-true}"
	if [ "$_running" != "true" ]; then
		echo 0
		return
	fi
	_m="$(run_tmo 2 curl -fsS --connect-timeout 1 --max-time 1 http://127.0.0.1:20241/metrics 2>/dev/null || true)"
	if [ -n "$_m" ]; then
		_c="$(printf '%s\n' "$_m" | awk '/^cloudflared_tunnel_ha_connections[[:space:]]/ {printf "%d", $2; found=1} END {if (!found) print 0}')"
		printf '%s' "${_c:-0}"
	else
		echo 0
	fi
}

cf_protocol_current() {
	_p="$(read_kv_conf "$TUNNEL_CONF" CF_PROTOCOL "")"
	if [ -z "$_p" ] && [ -r "$CF_CONF" ]; then
		_p="$(sed -n 's/^[[:space:]]*protocol:[[:space:]]*//p' "$CF_CONF" | head -n 1 | sed 's/[[:space:]]*#.*$//' | tr -d "\"'\r\n ")"
	fi
	case "$_p" in http2|quic|auto) printf '%s' "$_p" ;; *) echo "http2" ;; esac
}

cf_mode_current() {
	_m="$(read_kv_conf "$TUNNEL_CONF" CF_MODE "")"
	case "$_m" in
	credentials|token) printf '%s' "$_m"; return ;;
	esac
	if [ -s "$CF_CONF" ]; then
		echo "credentials"
	elif cf_token_present; then
		echo "token"
	else
		echo "unconfigured"
	fi
}

cmd_tunnel_info() {
	_tn_work="$(mktemp -d /tmp/n1-tn.XXXXXX 2>/dev/null)" || _tn_work="/tmp/n1-tn.$$"
	mkdir -p "$_tn_work" 2>/dev/null || true
	trap 'rm -rf "$_tn_work"' EXIT

	_cf_pid="$(pid_of cloudflared)"
	_cf_rss="$(rss_of_pid "$_cf_pid")"
	_cf_en="$(svc_enabled cloudflared)"
	if [ -n "$_cf_pid" ]; then
		_cf_run=true
		_cf_pid_json="$_cf_pid"
	else
		_cf_run=false
		_cf_pid_json="null"
	fi

	# 单次采集 netstat，并与 CF metrics、Tailscale status/prefs 全并行执行
	_ts_pid="$(pid_of tailscaled)"
	netstat -lntup >"$_tn_work/netstat.txt" 2>/dev/null &
	cf_ha_connections "$_cf_run" >"$_tn_work/cf_ha.txt" 2>/dev/null &
	if [ -n "$_ts_pid" ] && command -v tailscale >/dev/null 2>&1; then
		{ run_tmo 3 tailscale status --json >"$_tn_work/tsst.json" 2>/dev/null || true; } &
		{ run_tmo 3 tailscale debug prefs >"$_tn_work/tspf.json" 2>/dev/null || true; } &
	fi

	_cf_bin="$(command -v cloudflared 2>/dev/null || true)"
	_cf_ver=""
	[ -n "$_cf_bin" ] && _cf_ver="$(cached_bin_version cloudflared "$_cf_bin" "$_cf_bin" --version | awk '{print $3}')"
	_cf_mode="$(cf_mode_current)"
	_cf_proto="$(cf_protocol_current)"
	_cf_ing="$(safe_json_or "$(cf_parse_ingress_json)" "[]")"
	_cf_hosts="$(safe_json_or "$(printf '%s' "$_cf_ing" | jq -c '[.[].hostname]' 2>/dev/null)" "[]")"

	_creds_path=""
	[ -r "$CF_CONF" ] && _creds_path="$(sed -n 's/^[[:space:]]*credentials-file:[[:space:]]*//p' "$CF_CONF" 2>/dev/null | head -n 1 | sed 's/[[:space:]]*#.*$//' | tr -d "\"'\r\n ")"
	[ -n "$_creds_path" ] && [ -s "$_creds_path" ] && _creds_ok=true || _creds_ok=false

	# 仅在 .tunnel-token 非空且包含有效字符时输出 token_updated_at，消除「未配置却显示更新时间」矛盾
	if cf_token_present; then
		_tok_ok=true
		_tok_mtime="$(file_mtime "$CF_TOKEN_FILE")"
	else
		_tok_ok=false
		_tok_mtime=""
	fi
	_cfg_mtime=""
	[ -s "$CF_CONF" ] && _cfg_mtime="$(file_mtime "$CF_CONF")"

	_ts_rss="$(rss_of_pid "$_ts_pid")"
	_ts_en="$(svc_enabled tailscale)"
	_ts_fw_mode="$(uci -q get tailscale.settings.fw_mode 2>/dev/null || echo nftables)"
	[ -n "$_ts_fw_mode" ] || _ts_fw_mode="nftables"
	_ts_port="$(uci -q get tailscale.settings.port 2>/dev/null || echo 41641)"
	valid_port "$_ts_port" 1 65535 || _ts_port=41641

	wait

	if [ "$_cf_run" = "true" ]; then
		_cf_pcsv="$(filter_core_ports cloudflared "$(ports_of_pid_from_file "$_cf_pid" "$_tn_work/netstat.txt")")"
		_cf_ports="$(safe_json_or "$(ports_to_json_array "$_cf_pcsv")" "[]")"
	else
		_cf_ports="[]"
	fi
	_cf_conns="$(tr -cd '0-9' <"$_tn_work/cf_ha.txt" 2>/dev/null || true)"
	[ -n "$_cf_conns" ] || _cf_conns=0

	if [ -n "$_ts_pid" ]; then
		_ts_run=true
		_ts_pcsv="$(filter_core_ports tailscale "$(ports_of_pid_from_file "$_ts_pid" "$_tn_work/netstat.txt")")"
		_ts_ports="$(safe_json_or "$(ports_to_json_array "$_ts_pcsv")" "[]")"
		_ts_pid_json="$_ts_pid"
	else
		_ts_run=false
		_ts_ports="[]"
		_ts_pid_json="null"
	fi

	_st_default='{"state":"Stopped","ips":[],"hostname":"","dns_name":"","online":false,"peers":[]}'
	_pf_default='{"advertise_exit_node":false,"advertise_routes":[],"accept_routes":false,"accept_dns":false}'
	_st_json="$_st_default"
	_pf_json="$_pf_default"

	if [ -s "$_tn_work/tsst.json" ]; then
		_raw_st="$(jq -c '{
			state: (.BackendState // "unknown"),
			ips: (.TailscaleIPs // []),
			hostname: (.Self.HostName // ""),
			dns_name: (.Self.DNSName // ""),
			online: (.Self.Online // false),
			peers: [
				(.Peer // {}) | to_entries[] | {
					host: (.value.HostName // ""),
					ips: (.value.TailscaleIPs // []),
					online: (.value.Online // false),
					os: (.value.OS // "")
				}
			] | sort_by((if .online then "0" else "1" end) + .host)
		}' "$_tn_work/tsst.json" 2>/dev/null || true)"
		_st_json="$(safe_json_or "$_raw_st" "$_st_default")"
	fi

	if [ -s "$_tn_work/tspf.json" ]; then
		_raw_pf="$(jq -c '
			(.AdvertiseRoutes // []) as $r |
			{
				advertise_exit_node: (($r | index("0.0.0.0/0") != null) or ($r | index("::/0") != null)),
				advertise_routes: ($r | map(select(. != "0.0.0.0/0" and . != "::/0"))),
				accept_routes: (.RouteAll // false),
				accept_dns: (.CorpDNS // false)
			}
		' "$_tn_work/tspf.json" 2>/dev/null || true)"
		_pf_json="$(safe_json_or "$_raw_pf" "$_pf_default")"
	fi

	_ts_info="$(jq -cn \
		--argjson running "$_ts_run" \
		--argjson enabled "$_ts_en" \
		--argjson pid "$_ts_pid_json" \
		--argjson rss "${_ts_rss:-0}" \
		--argjson ports "$_ts_ports" \
		--arg fw_mode "$_ts_fw_mode" \
		--argjson port "$_ts_port" \
		--argjson status "$_st_json" \
		--argjson prefs "$_pf_json" \
		'{
			service: { running: $running, enabled: $enabled, pid: $pid, rss_kb: $rss, ports: $ports },
			uci: { fw_mode: $fw_mode, port: $port },
			status: $status,
			prefs: $prefs
		}' 2>/dev/null || true)"
	_ts_info="$(safe_json_or "$_ts_info" "{\"service\":{\"running\":false,\"enabled\":false,\"pid\":null,\"rss_kb\":0,\"ports\":[]},\"uci\":{\"fw_mode\":\"nftables\",\"port\":41641},\"status\":${_st_default},\"prefs\":${_pf_default}}")"

	jq -cn \
		--argjson cf_running "$_cf_run" \
		--argjson cf_enabled "$_cf_en" \
		--argjson cf_pid "$_cf_pid_json" \
		--argjson cf_rss "${_cf_rss:-0}" \
		--argjson cf_ports "$_cf_ports" \
		--arg cf_ver "${_cf_ver:-unknown}" \
		--arg cf_mode "$_cf_mode" \
		--arg cf_proto "$_cf_proto" \
		--argjson cf_conns "${_cf_conns:-0}" \
		--argjson cf_creds_ok "$_creds_ok" \
		--argjson cf_tok_ok "$_tok_ok" \
		--arg cf_tok_mtime "$_tok_mtime" \
		--arg cf_cfg_mtime "$_cfg_mtime" \
		--argjson cf_ing "$_cf_ing" \
		--argjson cf_hosts "$_cf_hosts" \
		--argjson tailscale "$_ts_info" \
		'{
			ok: true,
			cloudflared: {
				service: { running:$cf_running, enabled:$cf_enabled, pid:$cf_pid, rss_kb:$cf_rss, ports:$cf_ports },
				version: $cf_ver,
				mode: $cf_mode,
				protocol: $cf_proto,
				ha_connections: $cf_conns,
				credentials_configured: $cf_creds_ok,
				token_configured: $cf_tok_ok,
				token_updated_at: $cf_tok_mtime,
				config_updated_at: $cf_cfg_mtime,
				ingress: $cf_ing,
				ingress_hosts: $cf_hosts
			},
			tailscale: $tailscale
		}'
}

# 兼容一期只读子命令别名
cmd_tunnel_status() {
	cmd_tunnel_info "$@"
}

# 如 /etc/init.d/cloudflared 尚未升级到安全只读加载段，按需补齐（带 .bak 与 sh -n）
ensure_cf_init_conf_loader() {
	[ -r "$CF_INIT" ] || return 1
	grep -q 'N1_CF_TUNNEL_CONF_V3' "$CF_INIT" 2>/dev/null && return 0

	_tmp="$(mktemp /tmp/n1-cfinit.XXXXXX 2>/dev/null)" || return 1
	cat <<'EOF' >"$_tmp"
#!/bin/sh /etc/rc.common
# N1_CF_TUNNEL_CONF_V3 — 安全只读加载 /mnt/mmcblk2p4/net-stack/config/tunnel.conf

USE_PROCD=1
START=99
STOP=10

CF_DIR=/mnt/mmcblk2p4/net-stack/cloudflared
CF_CONFIG="$CF_DIR/config.yml"
TOKEN_FILE="$CF_DIR/.tunnel-token"
TUNNEL_CONF="/mnt/mmcblk2p4/net-stack/config/tunnel.conf"
LOG=/tmp/cloudflared.log
PROG=/usr/bin/cloudflared

read_tn_kv() {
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
	_v="$(sed -n "s/^[[:space:]]*${_k}=//p" "$_f" 2>/dev/null | tail -n 1 | tr -d "\"'\r\n ")"
	[ -n "$_v" ] && printf '%s' "$_v" || printf '%s' "$_def"
}

config_credentials() {
	sed -n 's/^[[:space:]]*credentials-file:[[:space:]]*//p' "$CF_CONFIG" 2>/dev/null \
		| head -n 1 \
		| sed "s/[[:space:]]*#.*\$//; s/^[\"']//; s/[\"']\$//"
}

start_service() {
	[ -x "$PROG" ] || {
		logger -t cloudflared "$PROG missing, service skipped"
		return 0
	}
	: > "$LOG"
	chmod 600 "$LOG"

	CF_MODE="$(read_tn_kv "$TUNNEL_CONF" CF_MODE "")"
	CF_PROTOCOL="$(read_tn_kv "$TUNNEL_CONF" CF_PROTOCOL "http2")"
	case "$CF_PROTOCOL" in http2|quic|auto) ;; *) CF_PROTOCOL="http2" ;; esac

	use_token=0
	creds=""
	[ -s "$CF_CONFIG" ] && creds="$(config_credentials)"
	if [ "$CF_MODE" = "token" ]; then
		use_token=1
	elif [ -n "$creds" ] && [ -s "$creds" ]; then
		use_token=0
	elif [ -s "$TOKEN_FILE" ] && [ -n "$(tr -d ' \t\r\n' < "$TOKEN_FILE" 2>/dev/null)" ]; then
		use_token=1
	else
		logger -t cloudflared "no tunnel credentials in $CF_DIR, service skipped"
		return 0
	fi

	if [ "$use_token" -eq 0 ]; then
		procd_open_instance
		procd_set_param command /bin/sh -c "exec $PROG --config $CF_CONFIG --no-autoupdate --protocol $CF_PROTOCOL tunnel run >>$LOG 2>&1"
		procd_set_param respawn 3600 5 5
		procd_close_instance
		return 0
	fi

	token="$(tr -d ' \t\r\n' < "$TOKEN_FILE" 2>/dev/null)"
	[ -n "$token" ] || {
		logger -t cloudflared "token mode selected but .tunnel-token empty, service skipped"
		return 0
	}
	procd_open_instance
	procd_set_param command /bin/sh -c "exec $PROG tunnel --no-autoupdate --protocol $CF_PROTOCOL run >>$LOG 2>&1"
	procd_set_param env TUNNEL_TOKEN="$token"
	procd_set_param respawn 3600 5 5
	procd_close_instance
}

service_triggers() {
	procd_add_interface_trigger "interface.*.up" "wan" /etc/init.d/cloudflared restart
}
EOF
	if ! sh -n "$_tmp" 2>/dev/null; then
		rm -f "$_tmp"
		return 1
	fi
	atomic_replace_with_bak "$_tmp" "$CF_INIT" 755
	_rc=$?
	rm -f "$_tmp"
	return "$_rc"
}

# 从现有 config.yml 安全提取 ingress: 之前除 protocol: 外的全部顶层指令，并确保 metrics: 127.0.0.1:20241 存在
cf_extract_preserved_header() {
	_src="$1"
	_dst="$2"
	awk '
		/^[[:space:]]*ingress:[[:space:]]*(#.*)?$/ { exit }
		/^[[:space:]]*#[[:space:]]*Managed by luci-app-n1-netstack/ { next }
		/^[[:space:]]*protocol:[[:space:]]*/ { next }
		{
			lines[++n] = $0
		}
		END {
			while (n > 0 && lines[n] ~ /^[[:space:]]*$/) n--
			for (i = 1; i <= n; i++) print lines[i]
		}
	' "$_src" >"$_dst"
	if ! grep -qE '^[[:space:]]*metrics:[[:space:]]*' "$_dst" 2>/dev/null; then
		printf 'metrics: 127.0.0.1:20241\n' >>"$_dst"
	fi
}

_tunnel_save_cf_apply() {
	_work="$1"
	_mode="$2"
	_proto="$3"
	_write_cfg="$4"

	mkdir -p "$CONFIG_DIR" "$CF_DIR"
	if ! atomic_replace_with_bak "$_work/tunnel.conf" "$TUNNEL_CONF" 644; then
		json_err "写入 tunnel.conf 失败"
		return 1
	fi
	ensure_cf_init_conf_loader || true

	if [ -f "$_work/token" ]; then
		if ! atomic_replace_with_bak "$_work/token" "$CF_TOKEN_FILE" 600; then
			rollback_from_bak "$TUNNEL_CONF" || true
			json_err "写入 .tunnel-token 失败"
			return 1
		fi
	fi
	if [ "$_write_cfg" -eq 1 ]; then
		if ! atomic_replace_with_bak "$_work/cf-test.yml" "$CF_CONF" 600; then
			rollback_from_bak "$TUNNEL_CONF" || true
			[ -f "$_work/token" ] && rollback_from_bak "$CF_TOKEN_FILE" || true
			json_err "写入 config.yml 失败"
			return 1
		fi
	fi

	# 平滑重启 cloudflared 并验证进程存活，失败回滚
	safe_init_action cloudflared restart 15 >/dev/null || true
	_i=0
	_alive=0
	while [ "$_i" -lt 6 ]; do
		_i=$((_i + 1))
		sleep 1
		if pidof cloudflared >/dev/null 2>&1; then
			_alive=1
			break
		fi
	done

	if [ "$_alive" -eq 1 ]; then
		jq -cn --arg mode "$_mode" --arg proto "$_proto" \
			'{ok:true, mode:$mode, protocol:$proto, message:"cloudflared 配置已通过校验并平滑生效（已保留 metrics 监控端点）"}'
		return 0
	fi

	rollback_from_bak "$TUNNEL_CONF" || true
	[ "$_write_cfg" -eq 1 ] && rollback_from_bak "$CF_CONF" || true
	[ -f "$_work/token" ] && rollback_from_bak "$CF_TOKEN_FILE" || true
	safe_init_action cloudflared restart 15 >/dev/null || true
	jq -cn '{ok:false, rolled_back:true, message:"cloudflared 重启后进程未存活，已自动回滚至上一配置"}'
	return 1
}

cmd_tunnel_save_cf() {
	_in="$(read_payload_to_file "$@")" || { json_err "无法读取 cloudflared 配置数据"; exit 1; }
	_work="$(mktemp -d /tmp/n1-cfsave.XXXXXX 2>/dev/null)" || { rm -f "$_in"; json_err "无法创建临时目录"; exit 1; }
	trap 'rm -f "$_in"; rm -rf "$_work"' EXIT

	if ! jq -e 'type == "object"' "$_in" >/dev/null 2>&1; then
		json_err "JSON 格式无效"
		exit 1
	fi

	_mode="$(jq -r '.mode // "credentials"' "$_in" | tr -d '\r\n')"
	_proto="$(jq -r '.protocol // "http2"' "$_in" | tr -d '\r\n')"
	_new_tok="$(jq -r '.tunnel_token // ""' "$_in" | tr -d '\r\n')"

	case "$_mode" in credentials|token) ;; *) json_err "运行模式仅支持 credentials 或 token"; exit 1 ;; esac
	case "$_proto" in http2|quic|auto) ;; *) json_err "传输协议仅支持 http2 / quic / auto"; exit 1 ;; esac

	# 1) 如提供了新 Token（只写不回显），校验并暂存
	if [ -n "$_new_tok" ]; then
		if printf '%s' "$_new_tok" | grep -q '[[:space:]]'; then
			json_err "Tunnel Token 不能包含空白字符"
			exit 1
		fi
		printf '%s' "$_new_tok" >"$_work/token"
		chmod 600 "$_work/token"
	elif [ "$_mode" = "token" ] && ! cf_token_present; then
		json_err "Tunnel Token 模式下请先输入有效的 Tunnel Token"
		exit 1
	fi

	# 2) 在 credentials 模式且提交了 ingress 数组时，完整保留顶层指令（含 metrics: 127.0.0.1:20241）并重建 config.yml 预检
	_has_ing="$(jq -r 'if (.ingress | type) == "array" then "1" else "0" end' "$_in")"
	_write_cfg=0
	if [ "$_mode" = "credentials" ] && [ "$_has_ing" = "1" ] && [ -r "$CF_CONF" ]; then
		_write_cfg=1
		_tunnel_line="$(grep -E '^[[:space:]]*tunnel:' "$CF_CONF" | head -n 1)"
		_creds_line="$(grep -E '^[[:space:]]*credentials-file:' "$CF_CONF" | head -n 1)"
		if [ -z "$_tunnel_line" ] || [ -z "$_creds_line" ]; then
			json_err "现有 config.yml 缺少 tunnel 或 credentials-file 定义，无法自动重建"
			exit 1
		fi

		_ing_pairs="$(jq -r '.ingress[] | [(.hostname // ""), (.service // "")] | @tsv' "$_in" 2>/dev/null)"
		: >"$_work/ing.seen"
		printf '%s\n' "$_ing_pairs" | while IFS='	' read -r _h _s; do
			[ -z "$_h" ] && [ -z "$_s" ] && continue
			if [ -z "$_h" ] || [ -z "$_s" ]; then
				echo "域名与目标服务均不能为空"
				exit 1
			fi
			if ! printf '%s' "$_h" | grep -qE '^(\*\.)?[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$'; then
				echo "无效域名: $_h"
				exit 1
			fi
			_hl="$(printf '%s' "$_h" | tr 'A-Z' 'a-z')"
			if grep -qxF "$_hl" "$_work/ing.seen" 2>/dev/null; then
				echo "重复的公网域名: $_h"
				exit 1
			fi
			printf '%s\n' "$_hl" >>"$_work/ing.seen"
			if ! printf '%s' "$_s" | grep -qE '^(https?|tcp|ssh|rdp|unix|ws|wss)://[A-Za-z0-9._:/-]+$|^http_status:[0-9]{3}$'; then
				echo "无效服务地址: $_s"
				exit 1
			fi
		done >"$_work/ing.err"
		if [ -s "$_work/ing.err" ]; then
			json_err "Ingress 校验失败: $(cat "$_work/ing.err")"
			exit 1
		fi

		cf_extract_preserved_header "$CF_CONF" "$_work/cf-header.yml"

		_test_yml="$_work/cf-test.yml"
		{
			printf '# Managed by luci-app-n1-netstack (top-level directives & metrics preserved)\n'
			cat "$_work/cf-header.yml"
			printf 'protocol: %s\n\n' "$_proto"
			printf 'ingress:\n'
			printf '%s\n' "$_ing_pairs" | while IFS='	' read -r _h _s; do
				[ -z "$_h" ] && continue
				printf '  - hostname: %s\n' "$_h"
				printf '    service: %s\n' "$_s"
			done
			printf '  - service: http_status:404\n'
		} >"$_test_yml"
		chmod 600 "$_test_yml"

		# 严格执行 cloudflared tunnel --config <test.yml> ingress validate
		if ! run_tmo 10 cloudflared tunnel --config "$_test_yml" ingress validate >"$_work/val.out" 2>&1; then
			_err="$(tail -n 6 "$_work/val.out" | redact_stream)"
			json_err "cloudflared ingress validate 校验失败，拒绝生效: $_err"
			exit 1
		fi
	fi

	# 3) 生成单引号安全转义的 tunnel.conf，并在配置写锁下事务落盘与重启验证
	{
		printf 'CF_MODE=%s\n' "$(tunnel_sh_quote "$_mode")"
		printf 'CF_PROTOCOL=%s\n' "$(tunnel_sh_quote "$_proto")"
	} >"$_work/tunnel.conf"
	chmod 644 "$_work/tunnel.conf"

	with_config_lock tunnel_cf _tunnel_save_cf_apply "$_work" "$_mode" "$_proto" "$_write_cfg"
	exit $?
}

_tunnel_save_tailscale_apply() {
	_fw_mode="$1"
	_port="$2"
	_exit_node="$3"
	_routes_csv="$4"
	_acc_routes="$5"
	_acc_dns="$6"

	_old_fw="$(uci -q get tailscale.settings.fw_mode 2>/dev/null || echo nftables)"
	_old_port="$(uci -q get tailscale.settings.port 2>/dev/null || echo 41641)"
	_need_restart=0

	if [ "$_old_fw" != "$_fw_mode" ] || [ "$_old_port" != "$_port" ]; then
		uci set "tailscale.settings.fw_mode=$_fw_mode" || { json_err "写入 UCI fw_mode 失败"; return 1; }
		uci set "tailscale.settings.port=$_port" || { json_err "写入 UCI port 失败"; return 1; }
		uci commit tailscale || { json_err "提交 tailscale UCI 配置失败"; return 1; }
		_need_restart=1
	fi

	if [ "$_need_restart" -eq 1 ]; then
		safe_init_action tailscale restart 15 >/dev/null || true
		_i=0
		while [ "$_i" -lt 8 ]; do
			_i=$((_i + 1))
			sleep 1
			pidof tailscaled >/dev/null 2>&1 && break
		done
	fi

	if command -v tailscale >/dev/null 2>&1; then
		_out="$(run_tmo 12 tailscale set \
			"--advertise-exit-node=${_exit_node}" \
			"--advertise-routes=${_routes_csv}" \
			"--accept-routes=${_acc_routes}" \
			"--accept-dns=${_acc_dns}" 2>&1)"
		_rc=$?
		if [ "$_rc" -ne 0 ]; then
			_safe="$(printf '%s' "$_out" | tail -n 5 | redact_stream)"
			json_err "tailscale set 执行失败: ${_safe:-rc=$_rc}"
			return 1
		fi
	fi

	jq -cn --arg fw "$_fw_mode" --argjson port "$_port" --argjson restarted "$([ "$_need_restart" -eq 1 ] && echo true || echo false)" \
		'{ok:true, fw_mode:$fw, port:$port, restarted:$restarted, message:"Tailscale 配置已校验保存并生效"}'
	return 0
}

cmd_tunnel_save_tailscale() {
	_in="$(read_payload_to_file "$@")" || { json_err "无法读取 Tailscale 配置数据"; exit 1; }
	trap 'rm -f "$_in"' EXIT

	if ! jq -e 'type == "object"' "$_in" >/dev/null 2>&1; then
		json_err "JSON 格式无效"
		exit 1
	fi

	_fw_mode="$(jq -r '.fw_mode // "nftables"' "$_in" | tr -d '\r\n')"
	_port="$(jq -r '.port // ""' "$_in" | tr -d '\r\n')"
	_exit_node="$(jq -r 'if .advertise_exit_node == true then "true" else "false" end' "$_in")"
	_acc_routes="$(jq -r 'if .accept_routes == true then "true" else "false" end' "$_in")"
	_acc_dns="$(jq -r 'if .accept_dns == true then "true" else "false" end' "$_in")"
	_routes_csv="$(jq -r '(.advertise_routes // []) | join(",")' "$_in" | tr -d '\r\n')"

	case "$_fw_mode" in nftables|iptables) ;; *) json_err "fw_mode 仅支持 nftables 或 iptables"; exit 1 ;; esac
	if ! valid_port "$_port" 1 65535; then
		json_err "UDP 监听端口必须为 1 ~ 65535 之间的整数"
		exit 1
	fi

	for _r in $(printf '%s' "$_routes_csv" | tr ',' ' '); do
		[ -n "$_r" ] || continue
		case "$_r" in
		*/*)
			if ! valid_cidr4 "$_r" && ! tunnel_valid_cidr6 "$_r"; then
				json_err "Advertise Routes CIDR 格式无效: $_r"
				exit 1
			fi
			;;
		*)
			json_err "Advertise Routes 必须为带掩码的 CIDR 网段（如 192.168.5.0/24）: $_r"
			exit 1
			;;
		esac
	done

	with_config_lock tunnel_ts _tunnel_save_tailscale_apply "$_fw_mode" "$_port" "$_exit_node" "$_routes_csv" "$_acc_routes" "$_acc_dns"
	exit $?
}
