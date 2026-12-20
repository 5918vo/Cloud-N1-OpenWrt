#!/bin/sh
# proxy.sh — Tab 3 代理与透明转发 (mihomo & n1-tproxy) 读取、切换、测速与 4 步事务保存
# 安全约束：.api-secret 与 .sub-url 仅在本机后端读取，绝不回显给前端；
# 统一使用 common.sh 原语（with_config_lock / atomic_replace_with_bak / safe_init_action /
# read_kv_conf / redact_stream / filter_core_ports / lan_subnet_prefix / safe_json_or / valid_*）

DEVICE_NAMES_CONF="$CONFIG_DIR/device-names.conf"
WOL_HOSTS_FILE="$CONFIG_DIR/wol-hosts.json"
DHCP_LEASES_FILE="/tmp/dhcp.leases"

mihomo_api() {
	_method="$1"
	_path="$2"
	_body="${3:-}"
	_tmo="${4:-2}"
	_sec="$(read_mihomo_secret)"
	_url="http://127.0.0.1:9095${_path}"
	if [ -n "$_body" ]; then
		if [ -n "$_sec" ]; then
			run_tmo $((_tmo + 1)) curl -sS --connect-timeout 1 --max-time "$_tmo" -X "$_method" \
				-H "Authorization: Bearer ${_sec}" \
				-H "Content-Type: application/json" \
				-d "$_body" "$_url" 2>/dev/null
		else
			run_tmo $((_tmo + 1)) curl -sS --connect-timeout 1 --max-time "$_tmo" -X "$_method" \
				-H "Content-Type: application/json" \
				-d "$_body" "$_url" 2>/dev/null
		fi
	else
		if [ -n "$_sec" ]; then
			run_tmo $((_tmo + 1)) curl -sS --connect-timeout 1 --max-time "$_tmo" -X "$_method" \
				-H "Authorization: Bearer ${_sec}" \
				"$_url" 2>/dev/null
		else
			run_tmo $((_tmo + 1)) curl -sS --connect-timeout 1 --max-time "$_tmo" -X "$_method" "$_url" 2>/dev/null
		fi
	fi
}

mihomo_api_code() {
	_method="$1"
	_path="$2"
	_body="${3:-}"
	_tmo="${4:-3}"
	_sec="$(read_mihomo_secret)"
	_url="http://127.0.0.1:9095${_path}"
	if [ -n "$_body" ]; then
		if [ -n "$_sec" ]; then
			run_tmo $((_tmo + 1)) curl -sS --connect-timeout 1 --max-time "$_tmo" -o /dev/null -w '%{http_code}' -X "$_method" \
				-H "Authorization: Bearer ${_sec}" \
				-H "Content-Type: application/json" \
				-d "$_body" "$_url" 2>/dev/null || echo 000
		else
			run_tmo $((_tmo + 1)) curl -sS --connect-timeout 1 --max-time "$_tmo" -o /dev/null -w '%{http_code}' -X "$_method" \
				-H "Content-Type: application/json" \
				-d "$_body" "$_url" 2>/dev/null || echo 000
		fi
	else
		if [ -n "$_sec" ]; then
			run_tmo $((_tmo + 1)) curl -sS --connect-timeout 1 --max-time "$_tmo" -o /dev/null -w '%{http_code}' -X "$_method" \
				-H "Authorization: Bearer ${_sec}" \
				"$_url" 2>/dev/null || echo 000
		else
			run_tmo $((_tmo + 1)) curl -sS --connect-timeout 1 --max-time "$_tmo" -o /dev/null -w '%{http_code}' -X "$_method" "$_url" 2>/dev/null || echo 000
		fi
	fi
}

uri_encode() {
	jq -rn --arg s "$1" '$s | @uri'
}

# 纯只读安全解析 header.yaml 标量值（通过 ENVIRON 传参，零 awk -v 转义风险）
header_val() {
	_key="$1"
	_def="$2"
	_src="${3:-$MIHOMO_HEADER}"
	[ -r "$_src" ] || { printf '%s' "$_def"; return; }
	_v="$(N1_HDR_KEY="$_key" awk '
		BEGIN { target = ENVIRON["N1_HDR_KEY"] ":" }
		$1 == target {
			$1 = ""
			sub(/^[[:space:]]+/, "")
			sub(/[[:space:]]+#.*$/, "")
			gsub(/["\x27\r]/, "")
			sub(/[[:space:]]+$/, "")
			print
			exit
		}
	' "$_src" 2>/dev/null)"
	if [ -n "$_v" ]; then printf '%s' "$_v"; else printf '%s' "$_def"; fi
}

# 使用 common.sh read_kv_conf 安全读取 tproxy.conf（绝不 source）
read_tproxy_conf_json() {
	_pre_nft="${1:-}"
	if [ -n "$_pre_nft" ]; then
		_nft_active="$_pre_nft"
	else
		if nft_table_exists ip n1_tproxy; then _nft_active=true; else _nft_active=false; fi
	fi

	_en_raw="$(read_kv_conf "$TPROXY_CONF" TPROXY_ENABLED "")"
	if [ "$_en_raw" = "0" ]; then
		_enabled=false
	elif [ "$_en_raw" = "1" ]; then
		_enabled=true
	else
		_enabled="$_nft_active"
	fi

	_mode="$(read_kv_conf "$TPROXY_CONF" TPROXY_MODE "blacklist")"
	case "$_mode" in blacklist|whitelist) ;; *) _mode="blacklist" ;; esac

	_b_ips="$(read_kv_conf "$TPROXY_CONF" TPROXY_BYPASS_IPS "")"
	_b_macs="$(read_kv_conf "$TPROXY_CONF" TPROXY_BYPASS_MACS "" | tr 'A-F' 'a-f')"
	_w_ips="$(read_kv_conf "$TPROXY_CONF" TPROXY_WHITELIST_IPS "")"
	_w_macs="$(read_kv_conf "$TPROXY_CONF" TPROXY_WHITELIST_MACS "" | tr 'A-F' 'a-f')"
	_cidrs="$(read_kv_conf "$TPROXY_CONF" TPROXY_CUSTOM_DIRECT_CIDRS "")"
	_tport_cfg="$(read_kv_conf "$TPROXY_CONF" TPROXY_PORT "")"
	if ! valid_port "$_tport_cfg" 1 65535; then
		_tport_cfg="$(header_val tproxy-port 7893)"
		valid_port "$_tport_cfg" 1 65535 || _tport_cfg=7893
	fi

	_cn_cnt="$(cached_file_lines china-ip "$MOSDNS_RULES_DIR/china_ip_list.txt")"
	case "$_cn_cnt" in ''|*[!0-9]*) _cn_cnt=0 ;; esac

	_b_ips_j="$(safe_json_or "$(csv_to_json_array "$_b_ips")" '[]')"
	_b_macs_j="$(safe_json_or "$(csv_to_json_array "$_b_macs")" '[]')"
	_w_ips_j="$(safe_json_or "$(csv_to_json_array "$_w_ips")" '[]')"
	_w_macs_j="$(safe_json_or "$(csv_to_json_array "$_w_macs")" '[]')"
	_cidrs_j="$(safe_json_or "$(csv_to_json_array "$_cidrs")" '[]')"

	jq -cn \
		--argjson enabled "$_enabled" \
		--argjson nft_active "$_nft_active" \
		--arg mode "$_mode" \
		--argjson port "$_tport_cfg" \
		--argjson bypass_ips "$_b_ips_j" \
		--argjson bypass_macs "$_b_macs_j" \
		--argjson whitelist_ips "$_w_ips_j" \
		--argjson whitelist_macs "$_w_macs_j" \
		--argjson custom_direct_cidrs "$_cidrs_j" \
		--argjson china_ip_count "$_cn_cnt" \
		'{
			enabled: $enabled,
			nft_active: $nft_active,
			mode: $mode,
			tproxy_port: $port,
			bypass_ips: $bypass_ips,
			bypass_macs: $bypass_macs,
			whitelist_ips: $whitelist_ips,
			whitelist_macs: $whitelist_macs,
			custom_direct_cidrs: $custom_direct_cidrs,
			china_ip_count: $china_ip_count
		}'
}

proxy_valid_ipv4() {
	_ip="${1:-}"
	valid_ipv4 "$_ip" || return 1
	case "$_ip" in
	0.0.0.0|255.255.255.255) return 1 ;;
	esac
	return 0
}

proxy_valid_remark() {
	_nm="${1:-}"
	[ -z "$_nm" ] && return 0
	_len="$(printf '%s' "$_nm" | wc -c | tr -d ' ')"
	[ "${_len:-0}" -le 96 ] || return 1
	if printf '%s' "$_nm" | grep -qE '[[:cntrl:]`$\\|;<>]'; then
		return 1
	fi
	return 0
}

csv_has_item() {
	_csv="$1"
	_item="$2"
	[ -n "$_csv" ] && [ -n "$_item" ] || return 1
	case ",$_csv," in
	*",$_item,"*) return 0 ;;
	*) return 1 ;;
	esac
}

csv_add_item() {
	_csv="$1"
	_item="$2"
	[ -n "$_item" ] || { printf '%s' "$_csv"; return 0; }
	if csv_has_item "$_csv" "$_item"; then
		printf '%s' "$_csv"
	elif [ -z "$_csv" ]; then
		printf '%s' "$_item"
	else
		printf '%s,%s' "$_csv" "$_item"
	fi
}

csv_remove_item() {
	_csv="$1"
	_item="$2"
	[ -n "$_csv" ] || return 0
	[ -n "$_item" ] || { printf '%s' "$_csv"; return 0; }
	printf '%s\n' "$_csv" | tr ', ' '\n' | N1_RM_ITEM="$_item" awk '
		BEGIN { rm = ENVIRON["N1_RM_ITEM"] }
		$0 != "" && $0 != rm && !seen[$0]++ {
			out = (out == "" ? $0 : out "," $0)
		}
		END { printf "%s", out }
	'
}

cmd_proxy_info() {
	_px_work="$(mktemp -d /tmp/n1-px.XXXXXX 2>/dev/null)" || _px_work="/tmp/n1-px.$$"
	mkdir -p "$_px_work" 2>/dev/null || true
	trap 'rm -rf "$_px_work"' EXIT

	_mh_pid="$(pid_of mihomo)"
	_mh_rss="$(rss_of_pid "$_mh_pid")"
	case "$_mh_rss" in ''|*[!0-9]*) _mh_rss=0 ;; esac
	_mh_en="$(svc_enabled mihomo)"
	if [ -n "$_mh_pid" ]; then
		_mh_run=true
		_mh_pid_json="$_mh_pid"
	else
		_mh_run=false
		_mh_pid_json="null"
	fi
	_tp_en="$(svc_enabled n1-tproxy)"
	if nft_table_exists ip n1_tproxy; then _tp_run=true; else _tp_run=false; fi

	# 并行拉取 netstat、/configs、/proxies（mihomo 停服时立即跳过）
	if [ "$_mh_run" = "true" ]; then
		ports_of_pid "$_mh_pid" >"$_px_work/ports.txt" 2>/dev/null &
		mihomo_api GET /configs "" 2 >"$_px_work/configs.json" 2>/dev/null &
		mihomo_api GET /proxies "" 2 >"$_px_work/proxies.json" 2>/dev/null &
	fi

	[ -s "$MIHOMO_SUB_FILE" ] && _sub_set=true || _sub_set=false
	_sub_upd="$(file_mtime "$MIHOMO_SUB_FILE")"
	_cfg_upd="$(file_mtime "$MIHOMO_CONF")"

	# 脱敏读取 header.yaml（绝不输出真实 secret）
	_hdr=""
	if [ -r "$MIHOMO_HEADER" ]; then
		_hdr="$(sed -E 's/^([[:space:]]*secret:[[:space:]]*).*/\1"__API_SECRET__"/' "$MIHOMO_HEADER" 2>/dev/null)"
	fi

	_tp_json="$(safe_json_or "$(read_tproxy_conf_json "$_tp_run")" '{"enabled":false,"nft_active":false,"mode":"blacklist","tproxy_port":7893,"bypass_ips":[],"bypass_macs":[],"whitelist_ips":[],"whitelist_macs":[],"custom_direct_cidrs":[],"china_ip_count":0}')"

	wait

	if [ "$_mh_run" = "true" ]; then
		_raw_ports="$(cat "$_px_work/ports.txt" 2>/dev/null)"
		_core_ports="$(filter_core_ports mihomo "$_raw_ports")"
		_mh_ports="$(safe_json_or "$(ports_to_json_array "$_core_ports")" '[]')"
	else
		_mh_ports="[]"
	fi

	# 仅在 mihomo 运行时解析 9095 API，停服立即跳过并回退 header.yaml
	_mh_cfg=""
	_groups='[]'
	if [ "$_mh_run" = "true" ]; then
		if [ -s "$_px_work/configs.json" ]; then
			_mh_cfg="$(jq -ce 'if (type == "object") and (.mode | type == "string") then {
				mixed_port: (.["mixed-port"] // 7890),
				tproxy_port: (.["tproxy-port"] // 7893),
				allow_lan: (.["allow-lan"] // true),
				mode: (.mode // "rule"),
				ipv6: (.ipv6 // false),
				log_level: (.["log-level"] // "warning"),
				api_reachable: true
			} else empty end' "$_px_work/configs.json" 2>/dev/null || true)"
		fi

		if [ -s "$_px_work/proxies.json" ]; then
			# 修复 P1 #10：按主组优先级排序（零 Oniguruma test() 依赖，兼容 OpenWrt 精简 jq）
			_groups="$(jq -c '
				def group_rank:
					(.name | ascii_downcase) as $ln |
					if (.name == "节点选择" or .name == "默认代理" or .name == "手动选择" or .name == "手动切换" or $ln == "proxy" or $ln == "select" or $ln == "main") then 0
					elif (.name != "GLOBAL") and ((.name | contains("节点选择")) or (.name | contains("手动选择")) or (.name | contains("手动切换")) or ($ln | contains("proxy"))) then 1
					elif (.name == "自动选择" or .name == "延迟最低" or .name == "故障转移" or $ln == "auto" or $ln == "fallback" or $ln == "urltest") then 2
					elif (.name | contains("自动选择")) or ($ln | contains("auto")) then 3
					elif .name == "GLOBAL" then 9
					else 5 end;
				if (type == "object") and (.proxies | type == "object") then
					.proxies as $all |
					[
						$all | to_entries[]
						| select(.value.type == "Selector" or .value.type == "URLTest" or .value.type == "Fallback" or .value.type == "LoadBalance")
						| {
							name: .key,
							type: .value.type,
							now: (.value.now // ""),
							all: [
								(.value.all // [])[] as $n |
								($all[$n] // {}) as $info |
								{
									name: $n,
									type: ($info.type // "Unknown"),
									delay: (if (($info.history // []) | length) > 0 then ($info.history[-1].delay // 0) else 0 end)
								}
							]
						}
					] | sort_by([group_rank, .name])
				else [] end
			' "$_px_work/proxies.json" 2>/dev/null || true)"
			_groups="$(safe_json_or "$_groups" '[]')"
		fi
	fi

	if [ -z "$_mh_cfg" ]; then
		_mp="$(header_val mixed-port 7890)"
		_tp="$(header_val tproxy-port 7893)"
		_al="$(header_val allow-lan true)"
		_md="$(header_val mode rule)"
		_v6="$(header_val ipv6 false)"
		_ll="$(header_val log-level warning)"
		valid_port "$_mp" 1 65535 || _mp=7890
		valid_port "$_tp" 1 65535 || _tp=7893
		case "$_al" in true|false) ;; *) _al=true ;; esac
		case "$_v6" in true|false) ;; *) _v6=false ;; esac
		_mh_cfg="$(jq -cn \
			--argjson mp "$_mp" \
			--argjson tp "$_tp" \
			--argjson al "$_al" \
			--arg md "$_md" \
			--argjson v6 "$_v6" \
			--arg ll "$_ll" \
			'{mixed_port:$mp, tproxy_port:$tp, allow_lan:$al, mode:$md, ipv6:$v6, log_level:$ll, api_reachable:false}')"
	fi
	_mh_cfg="$(safe_json_or "$_mh_cfg" '{"mixed_port":7890,"tproxy_port":7893,"allow_lan":true,"mode":"rule","ipv6":false,"log_level":"warning","api_reachable":false}')"

	jq -cn \
		--argjson mh_run "$_mh_run" \
		--argjson mh_en "$_mh_en" \
		--argjson mh_pid "$_mh_pid_json" \
		--argjson mh_rss "$_mh_rss" \
		--argjson mh_ports "$_mh_ports" \
		--argjson tp_run "$_tp_run" \
		--argjson tp_en "$_tp_en" \
		--argjson sub_set "$_sub_set" \
		--arg sub_upd "$_sub_upd" \
		--arg cfg_upd "$_cfg_upd" \
		--argjson mihomo "$_mh_cfg" \
		--arg header_yaml "$_hdr" \
		--argjson groups "$_groups" \
		--argjson tproxy "$_tp_json" \
		'{
			ok: true,
			services: {
				mihomo: { running: $mh_run, enabled: $mh_en, pid: $mh_pid, rss_kb: $mh_rss, ports: $mh_ports },
				"n1-tproxy": {
					running: $tp_run,
					enabled: $tp_en,
					pid: null,
					rss_kb: 0,
					ports: (if $tp_run then [(($tproxy.tproxy_port // $mihomo.tproxy_port // 7893) | tostring) + "(nft)"] else [] end)
				}
			},
			subscription: {
				configured: $sub_set,
				updated_at: $sub_upd,
				config_updated_at: $cfg_upd
			},
			mihomo: $mihomo,
			header_yaml: $header_yaml,
			groups: $groups,
			tproxy: $tproxy
		}'
}

_proxy_write_sub_locked() {
	_url="$1"
	_flag="$2"
	: >"$_flag"
	_tmp="$(mktemp /tmp/n1-sub.XXXXXX 2>/dev/null)" || { json_err "无法创建临时文件"; return 1; }
	chmod 600 "$_tmp" 2>/dev/null || true
	printf '%s\n' "$_url" >"$_tmp"
	if ! atomic_replace_with_bak "$_tmp" "$MIHOMO_SUB_FILE" 600; then
		rm -f "$_tmp"
		json_err "保存订阅地址失败"
		return 1
	fi
	rm -f "$_tmp"
	return 0
}

cmd_proxy_save_sub() {
	_in="$(read_payload_to_file "$@")" || { json_err "无法读取请求数据"; exit 2; }
	_flag="$(mktemp /tmp/n1-sublk.XXXXXX 2>/dev/null)" || _flag="/tmp/n1-sublk.$$"
	rm -f "$_flag"
	trap 'rm -f "$_in" "$_flag"' EXIT

	if ! jq -e 'type == "object"' "$_in" >/dev/null 2>&1; then
		json_err "JSON 格式无效"
		exit 2
	fi

	_url="$(jq -r '.sub_url // ""' "$_in" | tr -d '\r\n')"
	_run="$(jq -r '.run_update // false' "$_in")"

	case "$_url" in
	http://*|https://*) ;;
	*) json_err "订阅 URL 必须以 http:// 或 https:// 开头"; exit 2 ;;
	esac
	if printf '%s' "$_url" | grep -q '[[:space:]]'; then
		json_err "订阅 URL 不能包含空白字符"
		exit 2
	fi

	if ! with_config_lock mihomo-sub _proxy_write_sub_locked "$_url" "$_flag"; then
		if [ ! -f "$_flag" ]; then
			json_err "另一项订阅保存正在进行，获取写锁超时，请稍后重试"
		fi
		exit 1
	fi

	if [ "$_run" = "true" ] && [ -x "$UPDATE_RULES_SCRIPT" ]; then
		_out="$(run_tmo 60 "$UPDATE_RULES_SCRIPT" --sub-only </dev/null 2>&1)"
		_rc=$?
		_safe="$(printf '%s' "$_out" | tail -n 25 | redact_stream)"
		jq -cn --argjson ok "$([ "$_rc" -eq 0 ] && echo true || echo false)" \
			--arg msg "$([ "$_rc" -eq 0 ] && echo "订阅已保存并完成拉取热重载" || echo "订阅已保存，但拉取测试失败，原有配置未受影响")" \
			--arg log "$_safe" \
			'{ok:$ok, saved:true, message:$msg, log_tail:$log}'
		return 0
	fi

	jq -cn '{ok:true, saved:true, message:"订阅地址已安全写入（不回显）"}'
}

cmd_proxy_test_sub() {
	if [ ! -s "$MIHOMO_SUB_FILE" ]; then
		json_err "尚未配置订阅地址"
		exit 1
	fi
	if [ ! -x "$UPDATE_RULES_SCRIPT" ]; then
		json_err "更新脚本不可执行"
		exit 1
	fi
	_out="$(run_tmo 60 "$UPDATE_RULES_SCRIPT" --sub-only </dev/null 2>&1)"
	_rc=$?
	_safe="$(printf '%s' "$_out" | tail -n 25 | redact_stream)"
	jq -cn --argjson ok "$([ "$_rc" -eq 0 ] && echo true || echo false)" \
		--arg msg "$([ "$_rc" -eq 0 ] && echo "订阅拉取校验通过并已热重载" || echo "订阅拉取失败，原有配置未受影响")" \
		--arg log "$_safe" \
		'{ok:$ok, message:$msg, log_tail:$log}'
}

# 生成候选 nftables 文件
render_tproxy_nft() {
	_out_nft="$1"
	_mode="$2"
	_b_ips="$3"
	_b_macs="$4"
	_w_ips="$5"
	_w_macs="$6"
	_cidrs="$7"
	_tport="$8"
	_table="${9:-n1_tproxy}"

	{
		echo "table ip ${_table} {"
		echo "    set bypass_v4 {"
		echo "        type ipv4_addr"
		echo "        flags interval"
		echo "        auto-merge"
		echo "        elements = {"
		echo "            0.0.0.0/8,"
		echo "            10.0.0.0/8,"
		echo "            100.64.0.0/10,"
		echo "            127.0.0.0/8,"
		echo "            169.254.0.0/16,"
		echo "            172.16.0.0/12,"
		echo "            192.0.0.0/24,"
		echo "            192.0.2.0/24,"
		echo "            192.168.0.0/16,"
		echo "            224.0.0.0/4,"
		echo "            240.0.0.0/4,"
		echo "            255.255.255.255/32,"
		if [ -f "$MOSDNS_RULES_DIR/china_ip_list.txt" ]; then
			awk '
				/^[[:space:]]*$/ || /^[[:space:]]*#/ || /:/ { next }
				/^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+(\/[0-9]+)?$/ { printf "            %s,\n", $1 }
			' "$MOSDNS_RULES_DIR/china_ip_list.txt"
		fi
		if [ -n "$_cidrs" ]; then
			printf '%s\n' "$_cidrs" | tr ', ' '\n' | sed '/^$/d' | while IFS= read -r _c; do
				printf '            %s,\n' "$_c"
			done
		fi
		echo "        }"
		echo "    }"

		if [ "$_mode" = "blacklist" ]; then
			if [ -n "$_b_ips" ]; then
				echo "    set bypass_src_v4 {"
				echo "        type ipv4_addr"
				echo "        elements = {"
				printf '%s\n' "$_b_ips" | tr ', ' '\n' | sed '/^$/d' | while IFS= read -r _ip; do
					printf '            %s,\n' "$_ip"
				done
				echo "        }"
				echo "    }"
			fi
			if [ -n "$_b_macs" ]; then
				echo "    set bypass_src_mac {"
				echo "        type ether_addr"
				echo "        elements = {"
				printf '%s\n' "$_b_macs" | tr ', ' '\n' | sed '/^$/d' | while IFS= read -r _mc; do
					printf '            %s,\n' "$_mc"
				done
				echo "        }"
				echo "    }"
			fi
		else
			if [ -n "$_w_ips" ]; then
				echo "    set allow_src_v4 {"
				echo "        type ipv4_addr"
				echo "        elements = {"
				printf '%s\n' "$_w_ips" | tr ', ' '\n' | sed '/^$/d' | while IFS= read -r _ip; do
					printf '            %s,\n' "$_ip"
				done
				echo "        }"
				echo "    }"
			fi
			if [ -n "$_w_macs" ]; then
				echo "    set allow_src_mac {"
				echo "        type ether_addr"
				echo "        elements = {"
				printf '%s\n' "$_w_macs" | tr ', ' '\n' | sed '/^$/d' | while IFS= read -r _mc; do
					printf '            %s,\n' "$_mc"
				done
				echo "        }"
				echo "    }"
			fi
			echo "    chain tproxy_out {"
			echo "        meta l4proto { tcp, udp } meta mark set 1 tproxy to 127.0.0.1:${_tport} accept"
			echo "    }"
		fi

		echo "    chain prerouting {"
		echo "        type filter hook prerouting priority mangle; policy accept;"
		echo "        fib daddr type local return"
		echo "        meta mark 666 return"
		echo "        ip daddr @bypass_v4 return"
		echo "        udp dport 53 return"
		echo "        tcp dport 53 return"
		if [ "$_mode" = "blacklist" ]; then
			[ -n "$_b_ips" ] && echo "        ip saddr @bypass_src_v4 return"
			[ -n "$_b_macs" ] && echo "        ether saddr @bypass_src_mac return"
			echo "        meta l4proto { tcp, udp } meta mark set 1 tproxy to 127.0.0.1:${_tport} accept"
		else
			[ -n "$_w_ips" ] && echo "        ip saddr @allow_src_v4 jump tproxy_out"
			[ -n "$_w_macs" ] && echo "        ether saddr @allow_src_mac jump tproxy_out"
			echo "        return"
		fi
		echo "    }"
		echo "}"
	} >"$_out_nft"
}

write_config_aware_tproxy_script() {
	_dst="$1"
	cat <<'EOF' >"$_dst"
#!/bin/sh
set -e

CHINA_IP_FILE="/mnt/mmcblk2p4/net-stack/mosdns/rules/china_ip_list.txt"
CONF_FILE="/mnt/mmcblk2p4/net-stack/config/tproxy.conf"
NFT_TMP="/tmp/n1_tproxy.nft"
TABLE_NAME="n1_tproxy"
TPROXY_PORT="7893"
ROUTING_MARK="666"
FWMARK="1"
ROUTE_TABLE="100"

TPROXY_ENABLED="1"
TPROXY_MODE="blacklist"
TPROXY_BYPASS_IPS=""
TPROXY_BYPASS_MACS=""
TPROXY_WHITELIST_IPS=""
TPROXY_WHITELIST_MACS=""
TPROXY_CUSTOM_DIRECT_CIDRS=""

if [ -r "$CONF_FILE" ]; then
    # shellcheck disable=SC1090
    . "$CONF_FILE"
fi

stop_tproxy() {
    nft delete table ip "$TABLE_NAME" 2>/dev/null || true
    while ip rule del fwmark "$FWMARK" table "$ROUTE_TABLE" 2>/dev/null; do :; done
    ip route flush table "$ROUTE_TABLE" 2>/dev/null || true
    rm -f "$NFT_TMP"
}

start_tproxy() {
    stop_tproxy
    if [ "${TPROXY_ENABLED:-1}" = "0" ]; then
        return 0
    fi

    modprobe nft_tproxy 2>/dev/null || true
    modprobe nft_socket 2>/dev/null || true

    ip rule add fwmark "$FWMARK" table "$ROUTE_TABLE" pref 100
    ip route replace local 0.0.0.0/0 dev lo table "$ROUTE_TABLE"

    {
        echo "table ip $TABLE_NAME {"
        echo "    set bypass_v4 {"
        echo "        type ipv4_addr"
        echo "        flags interval"
        echo "        auto-merge"
        echo "        elements = {"
        echo "            0.0.0.0/8,"
        echo "            10.0.0.0/8,"
        echo "            100.64.0.0/10,"
        echo "            127.0.0.0/8,"
        echo "            169.254.0.0/16,"
        echo "            172.16.0.0/12,"
        echo "            192.0.0.0/24,"
        echo "            192.0.2.0/24,"
        echo "            192.168.0.0/16,"
        echo "            224.0.0.0/4,"
        echo "            240.0.0.0/4,"
        echo "            255.255.255.255/32,"
        if [ -f "$CHINA_IP_FILE" ]; then
            awk '
                /^[[:space:]]*$/ || /^[[:space:]]*#/ || /:/ { next }
                /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+(\/[0-9]+)?$/ { printf "            %s,\n", $1 }
            ' "$CHINA_IP_FILE"
        fi
        if [ -n "$TPROXY_CUSTOM_DIRECT_CIDRS" ]; then
            printf '%s\n' "$TPROXY_CUSTOM_DIRECT_CIDRS" | tr ', ' '\n' | sed '/^$/d' | while IFS= read -r c; do
                printf '            %s,\n' "$c"
            done
        fi
        echo "        }"
        echo "    }"
        if [ "$TPROXY_MODE" = "blacklist" ]; then
            if [ -n "$TPROXY_BYPASS_IPS" ]; then
                echo "    set bypass_src_v4 {"
                echo "        type ipv4_addr"
                echo "        elements = {"
                printf '%s\n' "$TPROXY_BYPASS_IPS" | tr ', ' '\n' | sed '/^$/d' | while IFS= read -r x; do
                    printf '            %s,\n' "$x"
                done
                echo "        }"
                echo "    }"
            fi
            if [ -n "$TPROXY_BYPASS_MACS" ]; then
                echo "    set bypass_src_mac {"
                echo "        type ether_addr"
                echo "        elements = {"
                printf '%s\n' "$TPROXY_BYPASS_MACS" | tr ', ' '\n' | sed '/^$/d' | while IFS= read -r x; do
                    printf '            %s,\n' "$x"
                done
                echo "        }"
                echo "    }"
            fi
        else
            if [ -n "$TPROXY_WHITELIST_IPS" ]; then
                echo "    set allow_src_v4 {"
                echo "        type ipv4_addr"
                echo "        elements = {"
                printf '%s\n' "$TPROXY_WHITELIST_IPS" | tr ', ' '\n' | sed '/^$/d' | while IFS= read -r x; do
                    printf '            %s,\n' "$x"
                done
                echo "        }"
                echo "    }"
            fi
            if [ -n "$TPROXY_WHITELIST_MACS" ]; then
                echo "    set allow_src_mac {"
                echo "        type ether_addr"
                echo "        elements = {"
                printf '%s\n' "$TPROXY_WHITELIST_MACS" | tr ', ' '\n' | sed '/^$/d' | while IFS= read -r x; do
                    printf '            %s,\n' "$x"
                done
                echo "        }"
                echo "    }"
            fi
            echo "    chain tproxy_out {"
            echo "        meta l4proto { tcp, udp } meta mark set $FWMARK tproxy to 127.0.0.1:$TPROXY_PORT accept"
            echo "    }"
        fi
        echo "    chain prerouting {"
        echo "        type filter hook prerouting priority mangle; policy accept;"
        echo "        fib daddr type local return"
        echo "        meta mark $ROUTING_MARK return"
        echo "        ip daddr @bypass_v4 return"
        echo "        udp dport 53 return"
        echo "        tcp dport 53 return"
        if [ "$TPROXY_MODE" = "blacklist" ]; then
            [ -n "$TPROXY_BYPASS_IPS" ] && echo "        ip saddr @bypass_src_v4 return"
            [ -n "$TPROXY_BYPASS_MACS" ] && echo "        ether saddr @bypass_src_mac return"
            echo "        meta l4proto { tcp, udp } meta mark set $FWMARK tproxy to 127.0.0.1:$TPROXY_PORT accept"
        else
            [ -n "$TPROXY_WHITELIST_IPS" ] && echo "        ip saddr @allow_src_v4 jump tproxy_out"
            [ -n "$TPROXY_WHITELIST_MACS" ] && echo "        ether saddr @allow_src_mac jump tproxy_out"
            echo "        return"
        fi
        echo "    }"
        echo "}"
    } > "$NFT_TMP"

    nft -c -f "$NFT_TMP"
    nft -f "$NFT_TMP"
    rm -f "$NFT_TMP"
}

case "$1" in
    start|restart|reload) start_tproxy ;;
    stop) stop_tproxy ;;
    *) echo "Usage: $0 {start|stop|restart|reload}"; exit 1 ;;
esac
EOF
}

# 联动更新 tproxy.conf 的 TPROXY_PORT 并在需要时重载 n1-tproxy（修复 P1 #10）
sync_tproxy_port_locked() {
	_work="$1"
	_new_tport="$2"

	_en_raw="$(read_kv_conf "$TPROXY_CONF" TPROXY_ENABLED "")"
	_nft_was_up=0
	nft_table_exists ip n1_tproxy && _nft_was_up=1
	if [ -z "$_en_raw" ]; then
		[ "$_nft_was_up" -eq 1 ] && _enabled="1" || _enabled="0"
	else
		[ "$_en_raw" = "0" ] && _enabled="0" || _enabled="1"
	fi

	_mode="$(read_kv_conf "$TPROXY_CONF" TPROXY_MODE "blacklist")"
	case "$_mode" in blacklist|whitelist) ;; *) _mode="blacklist" ;; esac
	_b_ips="$(read_kv_conf "$TPROXY_CONF" TPROXY_BYPASS_IPS "" | tr ' ' ',')"
	_b_macs="$(read_kv_conf "$TPROXY_CONF" TPROXY_BYPASS_MACS "" | tr 'A-F ' 'a-f,')"
	_w_ips="$(read_kv_conf "$TPROXY_CONF" TPROXY_WHITELIST_IPS "" | tr ' ' ',')"
	_w_macs="$(read_kv_conf "$TPROXY_CONF" TPROXY_WHITELIST_MACS "" | tr 'A-F ' 'a-f,')"
	_cidrs="$(read_kv_conf "$TPROXY_CONF" TPROXY_CUSTOM_DIRECT_CIDRS "" | tr ' ' ',')"

	render_tproxy_nft "$_work/sync.nft" "$_mode" "$_b_ips" "$_b_macs" "$_w_ips" "$_w_macs" "$_cidrs" "$_new_tport" "n1_tproxy_drycheck"
	nft -c -f "$_work/sync.nft" >/dev/null 2>&1 || return 1

	cat <<EOF >"$_work/tproxy.sync.conf"
TPROXY_ENABLED="$_enabled"
TPROXY_MODE="$_mode"
TPROXY_PORT="$_new_tport"
TPROXY_BYPASS_IPS="$_b_ips"
TPROXY_BYPASS_MACS="$_b_macs"
TPROXY_WHITELIST_IPS="$_w_ips"
TPROXY_WHITELIST_MACS="$_w_macs"
TPROXY_CUSTOM_DIRECT_CIDRS="$_cidrs"
EOF
	write_config_aware_tproxy_script "$_work/setup-tproxy.sync.sh"
	sh -n "$_work/setup-tproxy.sync.sh" 2>/dev/null || return 1

	mkdir -p "$CONFIG_DIR"
	atomic_replace_with_bak "$_work/tproxy.sync.conf" "$TPROXY_CONF" 644 || return 1
	atomic_replace_with_bak "$_work/setup-tproxy.sync.sh" "$TPROXY_SCRIPT" 755 || { rollback_from_bak "$TPROXY_CONF" || true; return 1; }

	if [ "$_enabled" = "1" ] && [ "$_nft_was_up" -eq 1 ]; then
		if safe_init_action n1-tproxy restart 15 >/dev/null 2>&1 && nft_table_exists ip n1_tproxy; then
			return 0
		fi
		rollback_from_bak "$TPROXY_CONF" || true
		rollback_from_bak "$TPROXY_SCRIPT" || true
		safe_init_action n1-tproxy restart 15 >/dev/null 2>&1 || true
		return 1
	fi
	return 0
}

# 用候选 header.yaml 拼装完整 config.yaml，运行 mihomo -t 严格校验并 4 步事务生效
mihomo_apply_header_tx() {
	_cand_hdr_raw="$1"
	_work="$2"
	_sec="$(read_mihomo_secret)"

	_old_mp="$(header_val mixed-port 7890 "$MIHOMO_HEADER")"
	_old_tp="$(header_val tproxy-port 7893 "$MIHOMO_HEADER")"
	_new_mp="$(header_val mixed-port 7890 "$_cand_hdr_raw")"
	_new_tp="$(header_val tproxy-port 7893 "$_cand_hdr_raw")"

	# 修复 P0 #6：通过 ENVIRON 传递真实密钥，绝不使用 awk -v（防止反斜杠/引号破坏密钥与 YAML）
	if [ -n "$_sec" ]; then
		N1_API_SECRET="$_sec" awk '
			BEGIN {
				s = ENVIRON["N1_API_SECRET"]
				gsub(/\\/, "\\\\", s)
				gsub(/"/, "\\\"", s)
				sec_line = "secret: \"" s "\""
			}
			/^[[:space:]]*secret:/ { print sec_line; found=1; next }
			/^external-controller:/ {
				print $0
				if (!found) { print sec_line; found=1 }
				next
			}
			{ print }
			END { if (!found) print sec_line }
		' "$_cand_hdr_raw" >"$_work/header.yaml"
	else
		cp "$_cand_hdr_raw" "$_work/header.yaml"
	fi
	chmod 600 "$_work/header.yaml"

	# 拼装完整 candidate config.yaml（保留现有 proxies / proxy-groups / rules）
	mkdir -p "$_work/check"
	cp "$_work/header.yaml" "$_work/check/config.yaml"
	chmod 600 "$_work/check/config.yaml"
	printf '\n' >>"$_work/check/config.yaml"
	if [ -r "$MIHOMO_CONF" ]; then
		awk '
			/^(proxies|proxy-groups|proxy-providers|rule-providers|rules):/ { keep=1; print; next }
			/^[a-zA-Z0-9_-]+:/ { keep=0; next }
			keep { print }
		' "$MIHOMO_CONF" >>"$_work/check/config.yaml"
	else
		printf 'proxies: []\nproxy-groups: []\nrules:\n  - MATCH,DIRECT\n' >>"$_work/check/config.yaml"
	fi

	for _gf in Country.mmdb ASN.mmdb geoip.dat geosite.dat; do
		[ -f "$MIHOMO_DIR/$_gf" ] && ln -sf "$MIHOMO_DIR/$_gf" "$_work/check/$_gf"
	done

	# 第 2 步：mihomo -t 严格校验
	if ! "$MIHOMO_BIN" -t -d "$_work/check" >"$_work/test.out" 2>&1; then
		_err="$(tail -n 10 "$_work/test.out" | redact_stream)"
		json_err "mihomo -t 校验未通过，拒绝生效: $_err"
		return 1
	fi

	# 第 3 步：保留 .bak 并原子替换 header.yaml 与 config.yaml（600 权限）
	atomic_replace_with_bak "$_work/header.yaml" "$MIHOMO_HEADER" 600 || { json_err "写入 header.yaml 失败"; return 1; }
	if ! atomic_replace_with_bak "$_work/check/config.yaml" "$MIHOMO_CONF" 600; then
		rollback_from_bak "$MIHOMO_HEADER" || true
		json_err "写入 config.yaml 失败"
		return 1
	fi

	# 第 4 步：热重载或平滑重启（端口变更时强制安全重启），并 1s×10 轮询探活 9095（修复 P1 #10）
	_ports_changed=0
	if [ "$_old_mp" != "$_new_mp" ] || [ "$_old_tp" != "$_new_tp" ]; then
		_ports_changed=1
	fi

	if [ "$_ports_changed" -eq 1 ]; then
		safe_init_action mihomo restart 15 >/dev/null 2>&1 || true
	else
		_code="$(mihomo_api_code PUT "/configs?force=true" "{\"path\":\"${MIHOMO_CONF}\"}")"
		if [ "$_code" != "204" ] && [ "$_code" != "200" ]; then
			safe_init_action mihomo restart 15 >/dev/null 2>&1 || true
		fi
	fi

	_alive=0
	_i=0
	while [ "$_i" -lt 10 ]; do
		_i=$((_i + 1))
		sleep 1
		if pidof mihomo >/dev/null 2>&1; then
			_probe="$(mihomo_api_code GET "/version" "" 2)"
			if [ "$_probe" = "200" ] || [ "$_probe" = "401" ]; then
				_alive=1
				break
			fi
		fi
	done

	if [ "$_alive" -eq 1 ]; then
		_msg="mihomo 配置已通过 mihomo -t 校验并生效"
		if [ "$_old_tp" != "$_new_tp" ] && valid_port "$_new_tp" 1 65535; then
			if with_config_lock tproxy sync_tproxy_port_locked "$_work" "$_new_tp"; then
				_msg="mihomo 配置已生效，且已自动联动更新 n1-tproxy 透明端口至 :${_new_tp}"
			else
				_msg="mihomo 配置已生效，但自动联动更新 n1-tproxy 端口失败，请在设备分流页手动重应用规则"
			fi
		fi
		jq -cn --arg msg "$_msg" '{ok:true, message:$msg}'
		return 0
	fi

	# 失败自动回滚
	rollback_from_bak "$MIHOMO_HEADER" || true
	rollback_from_bak "$MIHOMO_CONF" || true
	safe_init_action mihomo restart 15 >/dev/null 2>&1 || true
	sleep 2
	jq -cn '{ok:false, rolled_back:true, message:"mihomo 重载后探活超时，已自动回滚至上一版本"}'
	return 1
}

_proxy_save_mihomo_locked() {
	_work="$1"
	_mp="$2"
	_tp="$3"
	_al="$4"
	_md="$5"
	_v6="$6"
	_ll="$7"
	: >"$_work/.locked"

	if [ ! -r "$MIHOMO_HEADER" ]; then
		json_err "header.yaml 不存在"
		return 1
	fi

	N1_MP="$_mp" N1_TP="$_tp" N1_AL="$_al" N1_MD="$_md" N1_V6="$_v6" N1_LL="$_ll" awk '
		BEGIN {
			mp = ENVIRON["N1_MP"]; tp = ENVIRON["N1_TP"]; al = ENVIRON["N1_AL"]
			md = ENVIRON["N1_MD"]; v6 = ENVIRON["N1_V6"]; ll = ENVIRON["N1_LL"]
		}
		/^mixed-port:/ { print "mixed-port: " mp; f_mp=1; next }
		/^tproxy-port:/ { print "tproxy-port: " tp; f_tp=1; next }
		/^allow-lan:/ { print "allow-lan: " al; f_al=1; next }
		/^mode:/ { print "mode: " md; f_md=1; next }
		/^ipv6:/ { print "ipv6: " v6; f_v6=1; next }
		/^log-level:/ { print "log-level: " ll; f_ll=1; next }
		{ print }
		END {
			if (!f_md) print "mode: " md
			if (!f_mp) print "mixed-port: " mp
			if (!f_tp) print "tproxy-port: " tp
			if (!f_al) print "allow-lan: " al
			if (!f_v6) print "ipv6: " v6
			if (!f_ll) print "log-level: " ll
		}
	' "$MIHOMO_HEADER" >"$_work/hdr.raw"

	mihomo_apply_header_tx "$_work/hdr.raw" "$_work"
}

cmd_proxy_save_mihomo() {
	_in="$(read_payload_to_file "$@")" || { json_err "无法读取配置数据"; exit 2; }
	_work="$(mktemp -d /tmp/n1-mhsave.XXXXXX 2>/dev/null)" || { rm -f "$_in"; json_err "无法创建临时目录"; exit 1; }
	trap 'rm -f "$_in"; rm -rf "$_work"' EXIT

	if ! jq -e 'type == "object"' "$_in" >/dev/null 2>&1; then
		json_err "JSON 格式无效"
		exit 2
	fi

	_mp="$(jq -r '.mixed_port // ""' "$_in" | tr -d ' \r\n')"
	_tp="$(jq -r '.tproxy_port // ""' "$_in" | tr -d ' \r\n')"
	_al="$(jq -r 'if .allow_lan == false then "false" else "true" end' "$_in")"
	_md="$(jq -r '.mode // "rule"' "$_in")"
	_v6="$(jq -r 'if .ipv6 == true then "true" else "false" end' "$_in")"
	_ll="$(jq -r '.log_level // "warning"' "$_in")"

	valid_port "$_mp" 1 65535 || { json_err "混合代理端口须为 1 ~ 65535 之间的整数"; exit 2; }
	valid_port "$_tp" 1 65535 || { json_err "透明代理端口须为 1 ~ 65535 之间的整数"; exit 2; }
	if [ "$_mp" -eq "$_tp" ]; then
		json_err "混合代理端口与透明代理端口不能相同"
		exit 2
	fi
	case "$_md" in rule|global|direct) ;; *) json_err "运行模式仅支持 rule/global/direct"; exit 2 ;; esac
	case "$_ll" in silent|error|warning|info|debug) ;; *) json_err "日志级别无效"; exit 2 ;; esac

	if ! with_config_lock mihomo _proxy_save_mihomo_locked "$_work" "$_mp" "$_tp" "$_al" "$_md" "$_v6" "$_ll"; then
		if [ ! -f "$_work/.locked" ]; then
			json_err "另一项 mihomo 配置变更正在进行，获取写锁超时，请稍后重试"
		fi
		exit 1
	fi
}

_proxy_save_header_locked() {
	_work="$1"
	: >"$_work/.locked"
	mihomo_apply_header_tx "$_work/hdr.raw" "$_work"
}

cmd_proxy_save_header() {
	_in="$(read_payload_to_file "$@")" || { json_err "无法读取 header.yaml 数据"; exit 2; }
	_work="$(mktemp -d /tmp/n1-mhhdr.XXXXXX 2>/dev/null)" || { rm -f "$_in"; json_err "无法创建临时目录"; exit 1; }
	trap 'rm -f "$_in"; rm -rf "$_work"' EXIT

	if jq -e 'type == "object" and (.content | type == "string")' "$_in" >/dev/null 2>&1; then
		jq -r '.content' "$_in" | tr -d '\r' >"$_work/hdr.raw"
	else
		tr -d '\r' <"$_in" >"$_work/hdr.raw"
	fi

	if [ ! -s "$_work/hdr.raw" ]; then
		json_err "header.yaml 内容为空"
		exit 2
	fi

	if ! with_config_lock mihomo _proxy_save_header_locked "$_work"; then
		if [ ! -f "$_work/.locked" ]; then
			json_err "另一项 mihomo 配置变更正在进行，获取写锁超时，请稍后重试"
		fi
		exit 1
	fi
}

cmd_proxy_select() {
	_in="$(read_payload_to_file "$@")" || { json_err "无法读取切换参数"; exit 2; }
	trap 'rm -f "$_in"' EXIT

	_group="$(jq -r '.group // ""' "$_in" 2>/dev/null)"
	_node="$(jq -r '.node // ""' "$_in" 2>/dev/null)"
	if [ -z "$_group" ] || [ -z "$_node" ]; then
		json_err "缺少策略组或节点名称"
		exit 2
	fi

	_enc_g="$(uri_encode "$_group")"
	_body="$(jq -cn --arg n "$_node" '{name:$n}')"
	_code="$(mihomo_api_code PUT "/proxies/${_enc_g}" "$_body")"
	if [ "$_code" = "204" ] || [ "$_code" = "200" ]; then
		jq -cn --arg g "$_group" --arg n "$_node" '{ok:true, group:$g, node:$n, message:"节点已切换"}'
	else
		jq -cn --arg g "$_group" --arg n "$_node" --arg code "$_code" \
			'{ok:false, group:$g, node:$n, message:("切换失败（HTTP " + $code + "）")}'
		exit 1
	fi
}

# 节点与策略组测速（修复 P1 #11：显式拒绝 {"message":"..."} 错误响应，不再误判 ok:true）
cmd_proxy_delay() {
	_in="$(read_payload_to_file "$@")" || { json_err "无法读取测速参数"; exit 2; }
	trap 'rm -f "$_in"' EXIT

	_name="$(jq -r '.name // ""' "$_in" 2>/dev/null)"
	_kind="$(jq -r '.type // "group"' "$_in" 2>/dev/null)"
	if [ -z "$_name" ]; then
		json_err "缺少策略组或节点名称"
		exit 2
	fi

	_enc="$(uri_encode "$_name")"
	_qs="timeout=5000&url=http%3A%2F%2Fwww.gstatic.com%2Fgenerate_204"
	if [ "$_kind" = "node" ]; then
		_res="$(mihomo_api GET "/proxies/${_enc}/delay?${_qs}" "" 7)"
		if printf '%s' "$_res" | jq -e 'type == "object" and (.delay | type == "number") and (.delay > 0)' >/dev/null 2>&1; then
			_d="$(printf '%s' "$_res" | jq '.delay')"
			jq -cn --arg n "$_name" --argjson d "$_d" '{ok:true, delays:{($n):$d}, message:"测延迟完成"}'
		else
			_err_msg="$(printf '%s' "$_res" | jq -r 'if (type == "object") and (.message | type == "string") then .message else "" end' 2>/dev/null | redact_stream)"
			if [ -n "$_err_msg" ]; then
				jq -cn --arg n "$_name" --arg em "$_err_msg" '{ok:false, delays:{($n):0}, message:("节点测延迟失败：" + $em)}'
			else
				jq -cn --arg n "$_name" '{ok:false, delays:{($n):0}, message:"节点测延迟超时或不可达"}'
			fi
		fi
	else
		_res="$(mihomo_api GET "/group/${_enc}/delay?${_qs}" "" 8)"
		if printf '%s' "$_res" | jq -e '
			(type == "object")
			and ((has("message") and (.message | type == "string")) | not)
			and (to_entries | all(.value | type == "number"))
		' >/dev/null 2>&1; then
			_delays_safe="$(safe_json_or "$_res" '{}')"
			jq -cn --argjson delays "$_delays_safe" '{ok:true, delays:$delays, message:"策略组延迟测试完成"}'
		else
			_err_msg="$(printf '%s' "$_res" | jq -r 'if (type == "object") and (.message | type == "string") then .message else "" end' 2>/dev/null | redact_stream)"
			if [ -n "$_err_msg" ]; then
				json_err "策略组延迟测试失败: $_err_msg"
			else
				json_err "策略组延迟测试失败或无可用响应"
			fi
			exit 1
		fi
	fi
}

# 4 步事务：写 /tmp -> nft -c 校验 -> .bak 备份与原子替换 -> 平滑重载 n1-tproxy（失败自动回滚）
apply_tproxy_tx() {
	_work="$1"
	_enabled="$2"
	_mode="$3"
	_b_ips="$4"
	_b_macs="$5"
	_w_ips="$6"
	_w_macs="$7"
	_cidrs="$8"
	_ok_msg="${9:-TPROXY 规则已通过 nft -c 预检并生效}"

	_tport="$(header_val tproxy-port 7893)"
	valid_port "$_tport" 1 65535 || _tport=7893

	# 第 2 步：生成候选 nftables 并执行 nft -c 严格预检（独立表名避免影响现网表）
	render_tproxy_nft "$_work/check.nft" "$_mode" "$_b_ips" "$_b_macs" "$_w_ips" "$_w_macs" "$_cidrs" "$_tport" "n1_tproxy_drycheck"
	if ! nft -c -f "$_work/check.nft" >"$_work/nft.err" 2>&1; then
		_err="$(tail -n 8 "$_work/nft.err" | redact_stream)"
		json_err "nft -c 预检失败，拒绝生效: $_err"
		return 1
	fi

	# 第 3 步：写入 tproxy.conf 与配置感知版 setup-tproxy.sh（均留 .bak）
	cat <<EOF >"$_work/tproxy.conf"
TPROXY_ENABLED="$_enabled"
TPROXY_MODE="$_mode"
TPROXY_PORT="$_tport"
TPROXY_BYPASS_IPS="$_b_ips"
TPROXY_BYPASS_MACS="$_b_macs"
TPROXY_WHITELIST_IPS="$_w_ips"
TPROXY_WHITELIST_MACS="$_w_macs"
TPROXY_CUSTOM_DIRECT_CIDRS="$_cidrs"
EOF
	write_config_aware_tproxy_script "$_work/setup-tproxy.sh"
	if ! sh -n "$_work/setup-tproxy.sh" 2>/dev/null; then
		json_err "生成 setup-tproxy.sh 语法校验失败"
		return 1
	fi

	mkdir -p "$CONFIG_DIR"
	atomic_replace_with_bak "$_work/tproxy.conf" "$TPROXY_CONF" 644 || { json_err "保存 tproxy.conf 失败"; return 1; }
	atomic_replace_with_bak "$_work/setup-tproxy.sh" "$TPROXY_SCRIPT" 755 || { rollback_from_bak "$TPROXY_CONF" || true; json_err "更新 setup-tproxy.sh 失败"; return 1; }

	# 第 4 步：使用 safe_init_action 应用并验证，失败自动回滚
	if [ "$_enabled" = "0" ]; then
		safe_init_action n1-tproxy stop 15 >/dev/null 2>&1 || true
		jq -cn '{ok:true, message:"透明转发已关闭并已保存配置"}'
		return 0
	fi

	if safe_init_action n1-tproxy restart 15 >/dev/null 2>&1 && nft_table_exists ip n1_tproxy; then
		jq -cn --arg msg "$_ok_msg" '{ok:true, message:$msg}'
		return 0
	fi

	rollback_from_bak "$TPROXY_CONF" || true
	rollback_from_bak "$TPROXY_SCRIPT" || true
	safe_init_action n1-tproxy restart 15 >/dev/null 2>&1 || true
	jq -cn '{ok:false, rolled_back:true, message:"n1-tproxy 应用失败，已自动回滚至上一版本"}'
	return 1
}

_proxy_save_tproxy_locked() {
	_work="$1"
	shift
	: >"$_work/.locked"
	apply_tproxy_tx "$_work" "$@"
}

cmd_proxy_save_tproxy() {
	_in="$(read_payload_to_file "$@")" || { json_err "无法读取 TPROXY 配置"; exit 2; }
	_work="$(mktemp -d /tmp/n1-tpsave.XXXXXX 2>/dev/null)" || { rm -f "$_in"; json_err "无法创建临时目录"; exit 1; }
	trap 'rm -f "$_in"; rm -rf "$_work"' EXIT

	if ! jq -e 'type == "object"' "$_in" >/dev/null 2>&1; then
		json_err "JSON 格式无效"
		exit 2
	fi

	_enabled="$(jq -r 'if .enabled == false then "0" else "1" end' "$_in")"
	_mode="$(jq -r '.mode // "blacklist"' "$_in")"
	case "$_mode" in blacklist|whitelist) ;; *) json_err "模式仅支持 blacklist 或 whitelist"; exit 2 ;; esac

	_b_ips="$(jq -r '(.bypass_ips // []) | join(",")' "$_in")"
	_b_macs="$(jq -r '(.bypass_macs // []) | map(ascii_downcase) | join(",")' "$_in")"
	_w_ips="$(jq -r '(.whitelist_ips // []) | join(",")' "$_in")"
	_w_macs="$(jq -r '(.whitelist_macs // []) | map(ascii_downcase) | join(",")' "$_in")"
	_cidrs="$(jq -r '(.custom_direct_cidrs // []) | join(",")' "$_in")"

	# 使用 common.sh 严格校验原语逐项校验 IPv4 / MAC / CIDR
	for _x in $(printf '%s,%s' "$_b_ips" "$_w_ips" | tr ',' ' '); do
		[ -n "$_x" ] || continue
		proxy_valid_ipv4 "$_x" || { json_err "设备 IP 格式无效: $_x"; exit 2; }
	done
	for _x in $(printf '%s,%s' "$_b_macs" "$_w_macs" | tr ',' ' '); do
		[ -n "$_x" ] || continue
		valid_mac "$_x" || { json_err "设备 MAC 格式无效: $_x"; exit 2; }
	done
	for _x in $(printf '%s' "$_cidrs" | tr ',' ' '); do
		[ -n "$_x" ] || continue
		valid_cidr4 "$_x" || { json_err "直连 CIDR 格式无效: $_x"; exit 2; }
	done

	if ! with_config_lock tproxy _proxy_save_tproxy_locked "$_work" "$_enabled" "$_mode" "$_b_ips" "$_b_macs" "$_w_ips" "$_w_macs" "$_cidrs" "TPROXY 规则已通过 nft -c 预检并生效"; then
		if [ ! -f "$_work/.locked" ]; then
			json_err "另一项透明转发规则变更正在进行，获取写锁超时，请稍后重试"
		fi
		exit 1
	fi
}

# 读取局域网设备列表（动态 LAN 网段 + ip neigh br-lan + /etc/hosts + DHCP + wol-hosts.json + device-names.conf）
# 修复 P0 #5（全部经 jq 转义剥离控制字符）与 P1 #12（彻底去除硬编码网段，复用 WOL/DHCP 友好主机名）
cmd_proxy_devices() {
	if nft_table_exists ip n1_tproxy; then _nft_active=true; else _nft_active=false; fi

	_en_raw="$(read_kv_conf "$TPROXY_CONF" TPROXY_ENABLED "")"
	if [ "$_en_raw" = "0" ]; then
		_enabled=false
	elif [ "$_en_raw" = "1" ]; then
		_enabled=true
	else
		_enabled="$_nft_active"
	fi

	_mode="$(read_kv_conf "$TPROXY_CONF" TPROXY_MODE "blacklist")"
	case "$_mode" in blacklist|whitelist) ;; *) _mode="blacklist" ;; esac

	_b_ips="$(read_kv_conf "$TPROXY_CONF" TPROXY_BYPASS_IPS "" | tr ' ' ',')"
	_b_macs="$(read_kv_conf "$TPROXY_CONF" TPROXY_BYPASS_MACS "" | tr 'A-F ' 'a-f,')"
	_w_ips="$(read_kv_conf "$TPROXY_CONF" TPROXY_WHITELIST_IPS "" | tr ' ' ',')"
	_w_macs="$(read_kv_conf "$TPROXY_CONF" TPROXY_WHITELIST_MACS "" | tr 'A-F ' 'a-f,')"

	_lan_pfx="$(lan_subnet_prefix)"

	_hosts_json='{}'
	if [ -r /etc/hosts ]; then
		_hosts_json="$(N1_LAN_PFX="$_lan_pfx" awk '
			BEGIN { pfx = ENVIRON["N1_LAN_PFX"]; plen = length(pfx) }
			/^[[:space:]]*#/ || NF < 2 { next }
			index($1, pfx) == 1 {
				rest = substr($1, plen + 1)
				if (rest ~ /^[0-9]+$/ && rest + 0 >= 1 && rest + 0 <= 254 && !seen[$1]++) {
					printf "%s\t%s\n", $1, $2
				}
			}
		' /etc/hosts 2>/dev/null | tr -d '\000-\010\013-\037' | jq -Rn '
			reduce (inputs | split("\t")) as $r ({};
				if ($r | length) >= 2 and ($r[0] | length) > 0 and ($r[1] | length) > 0 then
					.[$r[0]] = $r[1]
				else . end
			)
		' 2>/dev/null || true)"
		_hosts_json="$(safe_json_or "$_hosts_json" '{}')"
	fi

	_dhcp_json='{}'
	if [ -r "$DHCP_LEASES_FILE" ]; then
		_dhcp_json="$(awk '
			NF >= 4 {
				mac = tolower($2)
				ip = $3
				hn = $4
				if (hn != "" && hn != "*") {
					if (mac ~ /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/) printf "%s\t%s\n", mac, hn
					if (ip ~ /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$/) printf "%s\t%s\n", ip, hn
				}
			}
		' "$DHCP_LEASES_FILE" 2>/dev/null | tr -d '\000-\010\013-\037' | jq -Rn '
			reduce (inputs | split("\t")) as $r ({};
				if ($r | length) >= 2 and ($r[0] | length) > 0 and ($r[1] | length) > 0 then
					.[$r[0]] = $r[1]
				else . end
			)
		' 2>/dev/null || true)"
		_dhcp_json="$(safe_json_or "$_dhcp_json" '{}')"
	fi

	_wol_json='{}'
	if [ -r "$WOL_HOSTS_FILE" ]; then
		_wol_json="$(jq -c '
			if type == "array" then
				reduce .[] as $h ({};
					(($h.name // "") | tostring) as $nm |
					if ($nm | length) > 0 then
						(if (($h.mac // "") | length) > 0 then .[$h.mac | ascii_downcase] = $nm else . end)
						| (if (($h.ip // "") | length) > 0 then .[$h.ip] = $nm else . end)
					else . end
				)
			else {} end
		' "$WOL_HOSTS_FILE" 2>/dev/null || true)"
		_wol_json="$(safe_json_or "$_wol_json" '{}')"
	fi

	_names_json='{}'
	if [ -r "$DEVICE_NAMES_CONF" ]; then
		_names_json="$(tr -d '\000-\010\013-\037' <"$DEVICE_NAMES_CONF" 2>/dev/null | jq -Rn '
			reduce (inputs | split("\t")) as $r ({};
				if ($r | length) >= 2 then
					($r[0] | ascii_downcase) as $k |
					($r[1]) as $v |
					if ($k | length) > 0 and ($v | length) > 0 then .[$k] = $v else . end
				else . end
			)
		' 2>/dev/null || true)"
		_names_json="$(safe_json_or "$_names_json" '{}')"
	fi

	_b_ips_j="$(safe_json_or "$(csv_to_json_array "$_b_ips")" '[]')"
	_b_macs_j="$(safe_json_or "$(csv_to_json_array "$_b_macs")" '[]')"
	_w_ips_j="$(safe_json_or "$(csv_to_json_array "$_w_ips")" '[]')"
	_w_macs_j="$(safe_json_or "$(csv_to_json_array "$_w_macs")" '[]')"

	_devs_json="$(ip neigh show dev br-lan 2>/dev/null | N1_LAN_PFX="$_lan_pfx" awk '
		BEGIN { pfx = ENVIRON["N1_LAN_PFX"]; plen = length(pfx) }
		index($1, pfx) == 1 &&
		$2 == "lladdr" &&
		$3 ~ /^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$/ {
			rest = substr($1, plen + 1)
			if (rest !~ /^[0-9]+$/ || rest + 0 < 1 || rest + 0 > 254) next
			st = $NF
			if (st == "FAILED" || st == "INCOMPLETE") next
			if (!seen[$1]++) {
				printf "%03d\t%s\t%s\t%s\n", rest + 0, $1, tolower($3), st
			}
		}
	' | sort -n -k1,1 | tr -d '\000-\010\013-\037' | jq -Rn \
		--arg mode "$_mode" \
		--argjson hosts "$_hosts_json" \
		--argjson dhcp "$_dhcp_json" \
		--argjson wol "$_wol_json" \
		--argjson names "$_names_json" \
		--argjson b_ips "$_b_ips_j" \
		--argjson b_macs "$_b_macs_j" \
		--argjson w_ips "$_w_ips_j" \
		--argjson w_macs "$_w_macs_j" \
		'
		[
			inputs | split("\t") | select(length >= 4) |
			.[1] as $ip | .[2] as $mac | .[3] as $state |
			($hosts[$ip] // $dhcp[$mac] // $dhcp[$ip] // "") as $hostname |
			($wol[$mac] // $wol[$ip] // "") as $wol_name |
			($names[$mac] // $names[$ip] // "") as $remark |
			(if $remark != "" then $remark elif $wol_name != "" then $wol_name elif $hostname != "" then $hostname else "" end) as $display |
			(
				if $mode == "whitelist" then
					if ($w_ips | index($ip)) != null then {proxied:true, src:"whitelist_ip"}
					elif ($w_macs | index($mac)) != null then {proxied:true, src:"whitelist_mac"}
					else {proxied:false, src:"default"} end
				else
					if ($b_ips | index($ip)) != null then {proxied:false, src:"bypass_ip"}
					elif ($b_macs | index($mac)) != null then {proxied:false, src:"bypass_mac"}
					else {proxied:true, src:"default"} end
				end
			) as $st |
			{
				ip: $ip,
				mac: $mac,
				state: $state,
				hostname: $hostname,
				wol_name: $wol_name,
				remark: $remark,
				display_name: $display,
				proxied: $st.proxied,
				bypassed: ($st.proxied | not),
				rule_source: $st.src
			}
		]
		' 2>/dev/null || true)"
	_devs_json="$(safe_json_or "$_devs_json" '[]')"

	jq -cn \
		--arg mode "$_mode" \
		--arg subnet_prefix "$_lan_pfx" \
		--argjson enabled "$_enabled" \
		--argjson nft_active "$_nft_active" \
		--argjson devices "$_devs_json" \
		'{
			ok: true,
			mode: $mode,
			subnet_prefix: $subnet_prefix,
			tproxy_enabled: $enabled,
			nft_active: $nft_active,
			count: ($devices | length),
			devices: $devices
		}'
}

_proxy_device_toggle_locked() {
	_work="$1"
	_ip="$2"
	_mac="$3"
	_proxied="$4"
	: >"$_work/.locked"

	_en_raw="$(read_kv_conf "$TPROXY_CONF" TPROXY_ENABLED "")"
	if [ "$_en_raw" = "0" ]; then
		_enabled="0"
	elif [ "$_en_raw" = "1" ]; then
		_enabled="1"
	else
		nft_table_exists ip n1_tproxy && _enabled="1" || _enabled="0"
	fi

	_mode="$(read_kv_conf "$TPROXY_CONF" TPROXY_MODE "blacklist")"
	case "$_mode" in blacklist|whitelist) ;; *) _mode="blacklist" ;; esac

	_b_ips="$(read_kv_conf "$TPROXY_CONF" TPROXY_BYPASS_IPS "" | tr ' ' ',')"
	_b_macs="$(read_kv_conf "$TPROXY_CONF" TPROXY_BYPASS_MACS "" | tr 'A-F ' 'a-f,')"
	_w_ips="$(read_kv_conf "$TPROXY_CONF" TPROXY_WHITELIST_IPS "" | tr ' ' ',')"
	_w_macs="$(read_kv_conf "$TPROXY_CONF" TPROXY_WHITELIST_MACS "" | tr 'A-F ' 'a-f,')"
	_cidrs="$(read_kv_conf "$TPROXY_CONF" TPROXY_CUSTOM_DIRECT_CIDRS "" | tr ' ' ',')"

	_target_label="${_ip:-$_mac}"
	if [ "$_mode" = "whitelist" ]; then
		if [ "$_proxied" = "true" ]; then
			if [ -n "$_ip" ]; then
				_w_ips="$(csv_add_item "$_w_ips" "$_ip")"
			else
				_w_macs="$(csv_add_item "$_w_macs" "$_mac")"
			fi
			_ok_msg="设备 ${_target_label} 已切换为「走透明代理」（已通过 nft -c 校验并生效）"
		else
			[ -n "$_ip" ] && _w_ips="$(csv_remove_item "$_w_ips" "$_ip")"
			[ -n "$_mac" ] && _w_macs="$(csv_remove_item "$_w_macs" "$_mac")"
			_ok_msg="设备 ${_target_label} 已切换为「绕过直连」（已通过 nft -c 校验并生效）"
		fi
	else
		if [ "$_proxied" = "false" ]; then
			if [ -n "$_ip" ]; then
				_b_ips="$(csv_add_item "$_b_ips" "$_ip")"
			else
				_b_macs="$(csv_add_item "$_b_macs" "$_mac")"
			fi
			_ok_msg="设备 ${_target_label} 已切换为「绕过直连」（已通过 nft -c 校验并生效）"
		else
			[ -n "$_ip" ] && _b_ips="$(csv_remove_item "$_b_ips" "$_ip")"
			[ -n "$_mac" ] && _b_macs="$(csv_remove_item "$_b_macs" "$_mac")"
			_ok_msg="设备 ${_target_label} 已切换为「走透明代理」（已通过 nft -c 校验并生效）"
		fi
	fi

	apply_tproxy_tx "$_work" "$_enabled" "$_mode" "$_b_ips" "$_b_macs" "$_w_ips" "$_w_macs" "$_cidrs" "$_ok_msg"
}

# 一键切换指定设备的透明代理分流状态（带写锁 + 4 步事务）
cmd_proxy_device_toggle() {
	_in="$(read_payload_to_file "$@")" || { json_err "无法读取设备切换参数"; exit 2; }
	_work="$(mktemp -d /tmp/n1-tpdev.XXXXXX 2>/dev/null)" || { rm -f "$_in"; json_err "无法创建临时目录"; exit 1; }
	trap 'rm -f "$_in"; rm -rf "$_work"' EXIT

	if ! jq -e 'type == "object"' "$_in" >/dev/null 2>&1; then
		json_err "JSON 格式无效"
		exit 2
	fi

	_ip="$(jq -r '.ip // ""' "$_in" | tr -d ' \r\n')"
	_mac="$(jq -r '.mac // ""' "$_in" | tr -d ' \r\n' | tr 'A-F' 'a-f')"
	_proxied="$(jq -r 'if has("proxied") then (.proxied | tostring) elif has("bypass") then ((.bypass | not) | tostring) else "" end' "$_in")"

	if [ -z "$_ip" ] && [ -z "$_mac" ]; then
		json_err "请至少提供设备 IP 或 MAC"
		exit 2
	fi
	if [ -n "$_ip" ]; then
		proxy_valid_ipv4 "$_ip" || { json_err "设备 IP 格式无效: $_ip"; exit 2; }
	fi
	if [ -n "$_mac" ]; then
		valid_mac "$_mac" || { json_err "设备 MAC 格式无效: $_mac"; exit 2; }
	fi
	case "$_proxied" in
	true|false) ;;
	*) json_err "分流状态参数 proxied 必须为 true 或 false"; exit 2 ;;
	esac

	if ! with_config_lock tproxy _proxy_device_toggle_locked "$_work" "$_ip" "$_mac" "$_proxied"; then
		if [ ! -f "$_work/.locked" ]; then
			json_err "另一项设备分流变更正在进行，获取写锁超时，请稍后重试"
		fi
		exit 1
	fi
}

_proxy_device_rename_locked() {
	_work="$1"
	_key="$2"
	_ip="$3"
	_name="$4"
	: >"$_work/.locked"

	: >"$_work/device-names.conf"
	if [ -r "$DEVICE_NAMES_CONF" ]; then
		N1_KEY="$_key" N1_IP="$_ip" awk -F '\t' '
			BEGIN { k = ENVIRON["N1_KEY"]; ip = ENVIRON["N1_IP"] }
			NF >= 2 && tolower($1) != k && (ip == "" || tolower($1) != ip) {
				print tolower($1) "\t" $2
			}
		' "$DEVICE_NAMES_CONF" >"$_work/device-names.conf"
	fi
	if [ -n "$_name" ]; then
		printf '%s\t%s\n' "$_key" "$_name" >>"$_work/device-names.conf"
	fi

	mkdir -p "$CONFIG_DIR"
	if ! atomic_replace_with_bak "$_work/device-names.conf" "$DEVICE_NAMES_CONF" 644; then
		json_err "保存设备备注失败"
		return 1
	fi

	jq -cn --arg key "$_key" --arg name "$_name" \
		--arg msg "$([ -n "$_name" ] && echo "设备备注已保存" || echo "已清除设备备注")" \
		'{ok:true, key:$key, name:$name, message:$msg}'
}

# 保存局域网设备备注名（持久化到 device-names.conf，不入 Git）
cmd_proxy_device_rename() {
	_in="$(read_payload_to_file "$@")" || { json_err "无法读取设备备注参数"; exit 2; }
	_work="$(mktemp -d /tmp/n1-devname.XXXXXX 2>/dev/null)" || { rm -f "$_in"; json_err "无法创建临时目录"; exit 1; }
	trap 'rm -f "$_in"; rm -rf "$_work"' EXIT

	if ! jq -e 'type == "object"' "$_in" >/dev/null 2>&1; then
		json_err "JSON 格式无效"
		exit 2
	fi

	_mac="$(jq -r '.mac // ""' "$_in" | tr -d ' \r\n' | tr 'A-F' 'a-f')"
	_ip="$(jq -r '.ip // ""' "$_in" | tr -d ' \r\n')"
	_name="$(jq -r '.name // ""' "$_in" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')"

	if [ -z "$_mac" ] && [ -z "$_ip" ]; then
		json_err "请至少提供设备 MAC 或 IP"
		exit 2
	fi
	if [ -n "$_mac" ]; then
		valid_mac "$_mac" || { json_err "设备 MAC 格式无效: $_mac"; exit 2; }
	fi
	if [ -n "$_ip" ]; then
		proxy_valid_ipv4 "$_ip" || { json_err "设备 IP 格式无效: $_ip"; exit 2; }
	fi
	if ! proxy_valid_remark "$_name"; then
		json_err "备注名包含非法字符或长度超过限制"
		exit 2
	fi

	_key="${_mac:-$_ip}"
	if ! with_config_lock device-names _proxy_device_rename_locked "$_work" "$_key" "$_ip" "$_name"; then
		if [ ! -f "$_work/.locked" ]; then
			json_err "另一项设备备注保存正在进行，获取写锁超时，请稍后重试"
		fi
		exit 1
	fi
}
