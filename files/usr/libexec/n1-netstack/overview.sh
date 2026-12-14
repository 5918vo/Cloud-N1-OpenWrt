#!/bin/sh
# overview.sh — Tab 1 总览与自启 + Tab 4/Tab 5 一期只读基础状态占位

ts_status_json() {
	if ! command -v tailscale >/dev/null 2>&1; then
		echo '{"state":"unknown","ips":[],"hostname":""}'
		return
	fi
	_tmp="$(mktemp /tmp/n1-ts.XXXXXX 2>/dev/null)" || { echo '{"state":"unknown","ips":[],"hostname":""}'; return; }
	run_tmo 4 tailscale status --json >"$_tmp" 2>/dev/null || true
	if [ -s "$_tmp" ]; then
		jq -c '{
			state: (.BackendState // "unknown"),
			ips: (.TailscaleIPs // []),
			hostname: (.Self.HostName // ""),
			dns_name: (.Self.DNSName // ""),
			online: (.Self.Online // false),
			peer_count: ((.Peer // {}) | length)
		}' "$_tmp" 2>/dev/null || echo '{"state":"unknown","ips":[],"hostname":""}'
	else
		echo '{"state":"unknown","ips":[],"hostname":""}'
	fi
	rm -f "$_tmp"
}

svc_entry_json() {
	_svc="$1"
	_proc="$2"
	_detail="${3:-}"
	_extra_state="${4:-}"
	_en="$(svc_enabled "$_svc")"

	if [ "$_svc" = "n1-tproxy" ]; then
		if nft_table_exists ip n1_tproxy; then
			_run=true
			_ports='["7893(nft)"]'
		else
			_run=false
			_ports='[]'
		fi
		jq -cn --argjson running "$_run" --argjson enabled "$_en" \
			--argjson ports "$_ports" --arg detail "$_detail" \
			'{running:$running, enabled:$enabled, pid:null, rss_kb:0, ports:$ports, detail:$detail}'
		return
	fi

	_pid="$(pid_of "$_proc")"
	_rss="$(rss_of_pid "$_pid")"
	if [ -n "$_pid" ]; then
		_run=true
		_pcsv="$(ports_of_pid "$_pid")"
		_ports="$(ports_to_json_array "$_pcsv")"
		_pid_json="$_pid"
	else
		_run=false
		_ports='[]'
		_pid_json="null"
	fi

	if [ -n "$_extra_state" ]; then
		jq -cn --argjson running "$_run" --argjson enabled "$_en" \
			--argjson pid "$_pid_json" --argjson rss "${_rss:-0}" \
			--argjson ports "$_ports" --arg detail "$_detail" --arg state "$_extra_state" \
			'{running:$running, enabled:$enabled, pid:$pid, rss_kb:$rss, ports:$ports, detail:$detail, state:$state}'
	else
		jq -cn --argjson running "$_run" --argjson enabled "$_en" \
			--argjson pid "$_pid_json" --argjson rss "${_rss:-0}" \
			--argjson ports "$_ports" --arg detail "$_detail" \
			'{running:$running, enabled:$enabled, pid:$pid, rss_kb:$rss, ports:$ports, detail:$detail}'
	fi
}

system_info_json() {
	_mem_total="$(awk '/^MemTotal:/ {print $2}' /proc/meminfo 2>/dev/null || echo 0)"
	_mem_avail="$(awk '/^MemAvailable:/ {print $2}' /proc/meminfo 2>/dev/null || echo 0)"
	[ -n "$_mem_total" ] || _mem_total=0
	[ -n "$_mem_avail" ] || _mem_avail=0
	_mem_used=$((_mem_total - _mem_avail))
	[ "$_mem_used" -lt 0 ] && _mem_used=0
	if [ "$_mem_total" -gt 0 ]; then
		_mem_pct=$((_mem_used * 100 / _mem_total))
	else
		_mem_pct=0
	fi

	_df_line="$(df -k /mnt/mmcblk2p4 2>/dev/null | awk 'NR==2 {print $2, $3, $4, $5}')"
	_st_total="$(printf '%s' "$_df_line" | awk '{print $1}')"
	_st_used="$(printf '%s' "$_df_line" | awk '{print $2}')"
	_st_avail="$(printf '%s' "$_df_line" | awk '{print $3}')"
	_st_pct="$(printf '%s' "$_df_line" | awk '{gsub(/%/,"",$4); print $4}')"
	[ -n "$_st_total" ] || _st_total=0
	[ -n "$_st_used" ] || _st_used=0
	[ -n "$_st_avail" ] || _st_avail=0
	[ -n "$_st_pct" ] || _st_pct=0

	_up_sec="$(awk '{printf "%d", $1}' /proc/uptime 2>/dev/null || echo 0)"
	_load="$(awk '{print $1, $2, $3}' /proc/loadavg 2>/dev/null || echo "")"

	jq -cn \
		--argjson mem_total "$_mem_total" \
		--argjson mem_avail "$_mem_avail" \
		--argjson mem_used "$_mem_used" \
		--argjson mem_pct "$_mem_pct" \
		--argjson st_total "$_st_total" \
		--argjson st_used "$_st_used" \
		--argjson st_avail "$_st_avail" \
		--argjson st_pct "$_st_pct" \
		--argjson uptime_s "$_up_sec" \
		--arg load "$_load" \
		'{
			mem_total_kb: $mem_total,
			mem_avail_kb: $mem_avail,
			mem_used_kb: $mem_used,
			mem_pct: $mem_pct,
			storage_path: "/mnt/mmcblk2p4",
			storage_total_kb: $st_total,
			storage_used_kb: $st_used,
			storage_avail_kb: $st_avail,
			storage_pct: $st_pct,
			uptime_s: $uptime_s,
			load: $load
		}'
}

cmd_overview() {
	_ts_info="$(ts_status_json)"
	_ts_state="$(printf '%s' "$_ts_info" | jq -r '.state // "unknown"' 2>/dev/null || echo "unknown")"

	_tp_mode="blacklist"
	if [ -r "$TPROXY_CONF" ]; then
		_m="$(sed -n 's/^TPROXY_MODE=//p' "$TPROXY_CONF" | head -n 1 | tr -d "\"'\r\n ")"
		[ -n "$_m" ] && _tp_mode="$_m"
	fi

	_cf_mode="unconfigured"
	if [ -s "$CF_CONF" ]; then
		_cf_mode="credentials"
	elif [ -s "$CF_TOKEN_FILE" ]; then
		_cf_mode="token"
	fi

	_mosdns_ver=""
	[ -x "$MOSDNS_BIN" ] && _mosdns_ver="$("$MOSDNS_BIN" version 2>/dev/null | head -n 1 | cut -d- -f1)"
	_magpie_ver=""
	[ -x "$MAGPIE_BIN" ] && _magpie_ver="$("$MAGPIE_BIN" --version 2>/dev/null | awk '{print $2}' | head -n 1)"

	_s_mosdns="$(svc_entry_json mosdns mosdns "$_mosdns_ver")"
	_s_mihomo="$(svc_entry_json mihomo mihomo "")"
	_s_tproxy="$(svc_entry_json n1-tproxy "" "$_tp_mode")"
	_s_magpie="$(svc_entry_json magpie magpie "$_magpie_ver")"
	_s_cf="$(svc_entry_json cloudflared cloudflared "$_cf_mode")"
	_s_ts="$(svc_entry_json tailscale tailscaled "$_ts_state" "$_ts_state")"

	_sys="$(system_info_json)"

	_gfw="$MOSDNS_RULES_DIR/gfw_domains.txt"
	_r_upd="$(file_mtime "$_gfw")"
	_r_ep="$(file_epoch "$_gfw")"
	_now="$(date +%s)"
	if [ "$_r_ep" -gt 0 ]; then
		_r_age=$((_now - _r_ep))
	else
		_r_age=-1
	fi

	if pgrep -f '[u]pdate-rules-and-sub\.sh' >/dev/null 2>&1; then
		_upd_run=true
	else
		_upd_run=false
	fi

	if nft_table_exists ip n1_tproxy; then _nft_tp=true; else _nft_tp=false; fi
	if nft_table_exists inet fw4; then _nft_fw4=true; else _nft_fw4=false; fi

	_wd="null"
	if [ -r "$WATCH_STATE" ] && jq -e '.ts' "$WATCH_STATE" >/dev/null 2>&1; then
		_wd="$(cat "$WATCH_STATE" 2>/dev/null)"
	fi

	_owrt="$(. /etc/openwrt_release 2>/dev/null && printf '%s' "${DISTRIB_RELEASE:-unknown}")"

	jq -cn \
		--arg ts "$(date '+%Y-%m-%dT%H:%M:%S%z')" \
		--arg openwrt "$_owrt" \
		--argjson mosdns "$_s_mosdns" \
		--argjson mihomo "$_s_mihomo" \
		--argjson tproxy "$_s_tproxy" \
		--argjson magpie "$_s_magpie" \
		--argjson cloudflared "$_s_cf" \
		--argjson tailscale "$_s_ts" \
		--argjson system "$_sys" \
		--argjson nft_tp "$_nft_tp" \
		--argjson nft_fw4 "$_nft_fw4" \
		--arg r_upd "$_r_upd" \
		--argjson r_age "$_r_age" \
		--argjson upd_run "$_upd_run" \
		--argjson watchdog "$_wd" \
		'{
			ok: true,
			ts: $ts,
			openwrt: $openwrt,
			services: {
				mosdns: $mosdns,
				mihomo: $mihomo,
				"n1-tproxy": $tproxy,
				magpie: $magpie,
				cloudflared: $cloudflared,
				tailscale: $tailscale
			},
			system: $system,
			nft: { n1_tproxy: $nft_tp, fw4: $nft_fw4 },
			rules: { last_update: $r_upd, age_s: $r_age },
			update_running: $upd_run,
			watchdog: $watchdog
		}'
}

cmd_service_action() {
	_svc="${1:-}"
	_act="${2:-}"

	case "$_svc" in
	mosdns|mihomo|n1-tproxy|magpie|cloudflared|tailscale) ;;
	*) json_err "不允许的服务名"; exit 2 ;;
	esac

	case "$_act" in
	start|stop|restart|enable|disable) ;;
	*) json_err "不允许的服务动作"; exit 2 ;;
	esac

	if [ ! -x "/etc/init.d/$_svc" ]; then
		json_err "服务脚本 /etc/init.d/$_svc 不存在"
		exit 1
	fi

	_out="$("/etc/init.d/$_svc" "$_act" 2>&1)"
	_rc=$?
	if [ "$_rc" -eq 0 ]; then
		_en="$(svc_enabled "$_svc")"
		jq -cn --arg svc "$_svc" --arg act "$_act" --argjson enabled "$_en" \
			'{ok:true, service:$svc, action:$act, enabled:$enabled, message:"操作已执行"}'
	else
		_safe="$(printf '%s' "$_out" | tail -n 5 | redact_stream)"
		jq -cn --arg svc "$_svc" --arg act "$_act" --arg msg "操作失败: ${_safe:-rc=$_rc}" \
			'{ok:false, service:$svc, action:$act, message:$msg}'
		exit 1
	fi
}

cmd_update() {
	if pgrep -f '[u]pdate-rules-and-sub\.sh' >/dev/null 2>&1; then
		jq -cn '{ok:false, running:true, message:"已有更新任务在运行，请稍后"}'
		return 0
	fi
	if [ ! -x "$UPDATE_RULES_SCRIPT" ]; then
		json_err "更新脚本不可执行: $UPDATE_RULES_SCRIPT"
		exit 1
	fi
	(
		flock -n 9 || exit 0
		"$UPDATE_RULES_SCRIPT" --all >"$MANUAL_LOG" 2>&1
	) 9>"$MANUAL_LOCK" >/dev/null 2>&1 &
	jq -cn --arg log "$MANUAL_LOG" '{ok:true, message:"已在后台触发规则与订阅更新", log:$log}'
}

cmd_speedtest() {
	_res="$(run_tmo 12 curl -sS -o /dev/null -w '%{http_code} %{time_total}' \
		--connect-timeout 6 --max-time 10 -x "http://127.0.0.1:7890" \
		"http://www.gstatic.com/generate_204" 2>/dev/null || echo "000 0")"
	_code="$(printf '%s' "$_res" | awk '{print $1}')"
	_sec="$(printf '%s' "$_res" | awk '{print $2}')"
	_ms="$(awk -v s="${_sec:-0}" 'BEGIN { printf "%d", (s + 0) * 1000 }')"
	if [ "$_code" = "204" ] || [ "$_code" = "200" ]; then
		jq -cn --argjson code "$_code" --argjson ms "$_ms" \
			'{ok:true, http_code:$code, latency_ms:$ms, proxy:"127.0.0.1:7890", target:"http://www.gstatic.com/generate_204", message:"测速成功"}'
	else
		jq -cn --arg code "${_code:-000}" --argjson ms "$_ms" \
			'{ok:false, http_code:$code, latency_ms:$ms, proxy:"127.0.0.1:7890", message:"代理测速失败，请检查 mihomo 状态与节点"}'
	fi
}

cmd_watchdog_run() {
	if [ ! -x "$WATCHDOG_SCRIPT" ]; then
		json_err "Watchdog 脚本不存在"
		exit 1
	fi
	_mode="${1:-}"
	if [ "$_mode" = "--dry-run" ]; then
		run_tmo 20 "$WATCHDOG_SCRIPT" --dry-run >/dev/null 2>&1
		_rc=$?
		_st="null"
		[ -r "$WATCH_DRY_STATE" ] && jq -e '.ts' "$WATCH_DRY_STATE" >/dev/null 2>&1 && _st="$(cat "$WATCH_DRY_STATE")"
	else
		run_tmo 25 "$WATCHDOG_SCRIPT" >/dev/null 2>&1
		_rc=$?
		_st="null"
		[ -r "$WATCH_STATE" ] && jq -e '.ts' "$WATCH_STATE" >/dev/null 2>&1 && _st="$(cat "$WATCH_STATE")"
	fi
	jq -cn --argjson rc "$_rc" --argjson state "$_st" \
		'{ok: ($rc == 0), exit_code: $rc, state: $state, message: (if $rc == 0 then "Watchdog 自检全部健康" else "Watchdog 自检发现异常，请查看日志" end)}'
}

# Tab 4 一期占位只读状态（零密钥回显）
cmd_magpie_status() {
	_ver=""
	[ -x "$MAGPIE_BIN" ] && _ver="$("$MAGPIE_BIN" --version 2>/dev/null | awk '{print $2}' | head -n 1)"
	_svc="$(svc_entry_json magpie magpie "$_ver")"
	_m_cnt=0
	_gw_ok=false
	_tmp="$(mktemp /tmp/n1-mg.XXXXXX 2>/dev/null)" || _tmp=""
	if [ -n "$_tmp" ]; then
		_code="$(run_tmo 3 curl -s -o "$_tmp" -w '%{http_code}' http://127.0.0.1:3425/v1/models 2>/dev/null || echo 000)"
		if [ "$_code" = "200" ]; then
			_gw_ok=true
			_m_cnt="$(jq '(.data // []) | length' "$_tmp" 2>/dev/null || echo 0)"
		fi
		rm -f "$_tmp"
	fi
	[ -s "$MAGPIE_DIR/.web-key" ] && _wk=true || _wk=false
	[ -s "$MAGPIE_DIR/.gateway-key" ] && _gk=true || _gk=false
	jq -cn \
		--argjson service "$_svc" \
		--arg version "${_ver:-unknown}" \
		--argjson gateway_ok "$_gw_ok" \
		--argjson model_count "${_m_cnt:-0}" \
		--argjson web_key_set "$_wk" \
		--argjson gateway_key_set "$_gk" \
		'{
			ok: true,
			phase: "p1-readonly",
			service: $service,
			version: $version,
			gateway_addr: "0.0.0.0:3425",
			web_addr: "0.0.0.0:3430",
			gateway_ok: $gateway_ok,
			model_count: $model_count,
			web_key_configured: $web_key_set,
			gateway_key_configured: $gateway_key_set
		}'
}

# Tab 5 一期占位只读状态（零密钥回显）
cmd_tunnel_status() {
	_cf_ver=""
	command -v cloudflared >/dev/null 2>&1 && _cf_ver="$(cloudflared --version 2>/dev/null | awk '{print $3}' | head -n 1)"
	_cf_mode="unconfigured"
	if [ -s "$CF_CONF" ]; then
		_cf_mode="credentials"
	elif [ -s "$CF_TOKEN_FILE" ]; then
		_cf_mode="token"
	fi
	_cf_svc="$(svc_entry_json cloudflared cloudflared "$_cf_mode")"
	_cf_hosts="[]"
	if [ -r "$CF_CONF" ]; then
		_cf_hosts="$(awk '/^[[:space:]]*-[[:space:]]*hostname:/ { sub(/.*hostname:[[:space:]]*/, ""); gsub(/["'\''\r ]/, ""); if ($0 != "") print }' "$CF_CONF" 2>/dev/null | jq -R . | jq -cs .)"
	fi
	[ -s "$CF_TOKEN_FILE" ] && _cf_tok=true || _cf_tok=false

	_ts_info="$(ts_status_json)"
	_ts_state="$(printf '%s' "$_ts_info" | jq -r '.state // "unknown"' 2>/dev/null || echo "unknown")"
	_ts_svc="$(svc_entry_json tailscale tailscaled "$_ts_state" "$_ts_state")"

	jq -cn \
		--argjson cf_service "$_cf_svc" \
		--arg cf_ver "${_cf_ver:-unknown}" \
		--arg cf_mode "$_cf_mode" \
		--argjson cf_hosts "$_cf_hosts" \
		--argjson cf_token_set "$_cf_tok" \
		--argjson ts_service "$_ts_svc" \
		--argjson ts_info "$_ts_info" \
		'{
			ok: true,
			phase: "p1-readonly",
			cloudflared: {
				service: $cf_service,
				version: $cf_ver,
				mode: $cf_mode,
				ingress_hosts: $cf_hosts,
				token_configured: $cf_token_set
			},
			tailscale: {
				service: $ts_service,
				status: $ts_info
			}
		}'
}
