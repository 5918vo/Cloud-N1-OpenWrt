#!/bin/sh
# overview.sh — Tab 1 3 层实时监控台（KPI 监控卡 / 2x3 服务矩阵 / 链路拓扑 + Watchdog & 事件流）

ts_status_json() {
	if ! command -v tailscale >/dev/null 2>&1; then
		echo '{"state":"unknown","ips":[],"hostname":"","dns_name":"","online":false,"peer_count":0}'
		return
	fi
	_tmp="$(mktemp /tmp/n1-ts.XXXXXX 2>/dev/null)" || { echo '{"state":"unknown","ips":[],"hostname":"","dns_name":"","online":false,"peer_count":0}'; return; }
	run_tmo 4 tailscale status --json >"$_tmp" 2>/dev/null || true
	if [ -s "$_tmp" ]; then
		jq -c '{
			state: (.BackendState // "unknown"),
			ips: (.TailscaleIPs // []),
			hostname: (.Self.HostName // ""),
			dns_name: (.Self.DNSName // ""),
			online: (.Self.Online // false),
			peer_count: ((.Peer // {}) | length)
		}' "$_tmp" 2>/dev/null || echo '{"state":"unknown","ips":[],"hostname":"","dns_name":"","online":false,"peer_count":0}'
	else
		echo '{"state":"unknown","ips":[],"hostname":"","dns_name":"","online":false,"peer_count":0}'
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

	_tmp_line="$(df -k /tmp 2>/dev/null | awk 'NR==2 {print $2, $3, $4, $5}')"
	_tmp_total="$(printf '%s' "$_tmp_line" | awk '{print $1}')"
	_tmp_used="$(printf '%s' "$_tmp_line" | awk '{print $2}')"
	_tmp_avail="$(printf '%s' "$_tmp_line" | awk '{print $3}')"
	_tmp_pct="$(printf '%s' "$_tmp_line" | awk '{gsub(/%/,"",$4); print $4}')"
	[ -n "$_tmp_total" ] || _tmp_total=0
	[ -n "$_tmp_used" ] || _tmp_used=0
	[ -n "$_tmp_avail" ] || _tmp_avail=0
	[ -n "$_tmp_pct" ] || _tmp_pct=0

	_up_sec="$(awk '{printf "%d", $1}' /proc/uptime 2>/dev/null || echo 0)"
	_load="$(awk '{print $1, $2, $3}' /proc/loadavg 2>/dev/null || echo "")"
	_load_1="$(printf '%s' "$_load" | awk '{print $1}')"
	_load_5="$(printf '%s' "$_load" | awk '{print $2}')"
	_load_15="$(printf '%s' "$_load" | awk '{print $3}')"

	jq -cn \
		--argjson mem_total "$_mem_total" \
		--argjson mem_avail "$_mem_avail" \
		--argjson mem_used "$_mem_used" \
		--argjson mem_pct "$_mem_pct" \
		--argjson st_total "$_st_total" \
		--argjson st_used "$_st_used" \
		--argjson st_avail "$_st_avail" \
		--argjson st_pct "$_st_pct" \
		--argjson tmp_total "$_tmp_total" \
		--argjson tmp_used "$_tmp_used" \
		--argjson tmp_avail "$_tmp_avail" \
		--argjson tmp_pct "$_tmp_pct" \
		--argjson uptime_s "$_up_sec" \
		--arg load "$_load" \
		--arg load_1 "${_load_1:-0.00}" \
		--arg load_5 "${_load_5:-0.00}" \
		--arg load_15 "${_load_15:-0.00}" \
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
			tmp_path: "/tmp",
			tmp_total_kb: $tmp_total,
			tmp_used_kb: $tmp_used,
			tmp_avail_kb: $tmp_avail,
			tmp_pct: $tmp_pct,
			uptime_s: $uptime_s,
			load: $load,
			load_1: $load_1,
			load_5: $load_5,
			load_15: $load_15
		}'
}

overview_dns_metrics_json() {
	_lat=-1
	_t0="$(now_ms)"
	if run_tmo 2 nslookup www.baidu.com 127.0.0.1 >/dev/null 2>&1; then
		_t1="$(now_ms)"
		_lat=$((_t1 - _t0))
		[ "$_lat" -lt 0 ] && _lat=0
	fi

	_tmp="$(mktemp /tmp/n1-ovdns.XXXXXX 2>/dev/null)" || {
		jq -cn --argjson lat "$_lat" '{reachable:false, query_total:0, hit_total:0, lazy_hit_total:0, size_current:0, hit_rate:0, local_latency_ms:$lat}'
		return
	}
	if ! run_tmo 2 curl -fsS http://127.0.0.1:9090/metrics >"$_tmp" 2>/dev/null; then
		rm -f "$_tmp"
		jq -cn --argjson lat "$_lat" '{reachable:false, query_total:0, hit_total:0, lazy_hit_total:0, size_current:0, hit_rate:0, local_latency_ms:$lat}'
		return
	fi

	awk -v lat="$_lat" '
		/^mosdns_cache_query_total\{/    { q += ($2 + 0) }
		/^mosdns_cache_hit_total\{/      { h += ($2 + 0) }
		/^mosdns_cache_lazy_hit_total\{/ { lh += ($2 + 0) }
		/^mosdns_cache_size_current\{/   { sz += ($2 + 0) }
		END {
			rate = (q > 0) ? (h * 100.0 / q) : 0
			printf "{\"reachable\":true,\"query_total\":%d,\"hit_total\":%d,\"lazy_hit_total\":%d,\"size_current\":%d,\"hit_rate\":%.1f,\"local_latency_ms\":%d}\n", q, h, lh, sz, rate, lat
		}
	' "$_tmp"
	rm -f "$_tmp"
}

overview_magpie_metrics_json() {
	_gw_port=3425
	_web_port=3430
	if [ -r "$MAGPIE_DIR/config/env.conf" ]; then
		_gp="$(sed -n 's/^MG_GW_PORT=//p' "$MAGPIE_DIR/config/env.conf" | head -n 1 | tr -d "\"'\r\n ")"
		_wp="$(sed -n 's/^MG_WEB_PORT=//p' "$MAGPIE_DIR/config/env.conf" | head -n 1 | tr -d "\"'\r\n ")"
		case "$_gp" in ''|*[!0-9]*) ;; *) _gw_port="$_gp" ;; esac
		case "$_wp" in ''|*[!0-9]*) ;; *) _web_port="$_wp" ;; esac
	fi

	_gw_ok=false
	_model_cnt=0
	_tmp="$(mktemp /tmp/n1-ovmg.XXXXXX 2>/dev/null)" || _tmp=""
	if [ -n "$_tmp" ]; then
		_code="$(run_tmo 5 curl -s --connect-timeout 2 --max-time 4 -o "$_tmp" -w '%{http_code}' "http://127.0.0.1:${_gw_port}/v1/models" 2>/dev/null || echo 000)"
		if [ "$_code" = "200" ]; then
			_gw_ok=true
			_model_cnt="$(jq '(.data // []) | length' "$_tmp" 2>/dev/null || echo 0)"
		fi
		rm -f "$_tmp"
	fi

	_web_ok=false
	_wcode="$(run_tmo 2 curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:${_web_port}/" 2>/dev/null || echo 000)"
	case "$_wcode" in 200|301|302|303|401|403) _web_ok=true ;; esac

	_usage_file="$MAGPIE_DIR/config/magpie/usage.jsonl"
	_u_total=0
	_u_today=0
	if [ -r "$_usage_file" ]; then
		_u_total="$(wc -l < "$_usage_file" 2>/dev/null | tr -d ' ')"
		[ -n "$_u_total" ] || _u_total=0
		# 计算本地当日 00:00:00 对应的 UTC ISO 前缀，用于精准统计今日调用次数
		_day_start_utc=""
		if command -v ucode >/dev/null 2>&1; then
			_day_start_utc="$(ucode -e '
				let now = time();
				let lt = localtime(now);
				let sod = now - (lt.hour * 3600 + lt.min * 60 + lt.sec);
				let gt = gmtime(sod);
				printf("%04d-%02d-%02dT%02d:%02d:%02dZ", gt.year, gt.mon, gt.mday, gt.hour, gt.min, gt.sec);
			' 2>/dev/null || true)"
		fi
		if [ -n "$_day_start_utc" ]; then
			_u_today="$(awk -v start="$_day_start_utc" '
				{
					i = index($0, "\"t\":\"")
					if (i > 0) {
						ts = substr($0, i + 5, 20)
						if (ts >= start) c++
					}
				}
				END { print c + 0 }
			' "$_usage_file" 2>/dev/null || echo 0)"
		else
			_today_utc="$(date -u '+%Y-%m-%d')"
			_u_today="$(grep -c "\"t\":\"${_today_utc}" "$_usage_file" 2>/dev/null || echo 0)"
		fi
	fi

	jq -cn \
		--argjson gateway_ok "$_gw_ok" \
		--argjson web_ok "$_web_ok" \
		--argjson model_count "${_model_cnt:-0}" \
		--argjson usage_today "${_u_today:-0}" \
		--argjson usage_total "${_u_total:-0}" \
		'{
			gateway_ok: $gateway_ok,
			web_ok: $web_ok,
			model_count: $model_count,
			usage_today: $usage_today,
			usage_total: $usage_total
		}'
}

overview_crons_json() {
	_parse_one() {
		_id="$1"
		_label="$2"
		_pat="$3"
		_en=false
		_sched="未配置"
		if [ -r "$CRONTAB_FILE" ]; then
			_line="$(grep "$_pat" "$CRONTAB_FILE" 2>/dev/null | head -n 1)"
			if [ -n "$_line" ]; then
				case "$_line" in
				\#DISABLED*)
					_en=false
					_clean="$(printf '%s' "$_line" | sed 's/^#DISABLED[[:space:]]*//')"
					;;
				\#*)
					_en=false
					_clean="$(printf '%s' "$_line" | sed 's/^#[[:space:]]*//')"
					;;
				*)
					_en=true
					_clean="$_line"
					;;
				esac
				_sched="$(printf '%s' "$_clean" | awk '{print $1" "$2" "$3" "$4" "$5}')"
			fi
		fi
		jq -cn --arg id "$_id" --arg label "$_label" --arg schedule "$_sched" --argjson enabled "$_en" \
			'{id:$id, label:$label, schedule:$schedule, enabled:$enabled}'
	}

	_c1="$(_parse_one "watchdog" "Watchdog 探活" 'watchdog\.sh')"
	_c2="$(_parse_one "rules" "规则与订阅更新" 'update-rules-and-sub\.sh')"
	_c3="$(_parse_one "magpie" "Magpie 自动更新" 'update-magpie\.sh')"
	printf '[%s,%s,%s]\n' "$_c1" "$_c2" "$_c3"
}

overview_recent_events_json() {
	_tmp="$(mktemp /tmp/n1-ovev.XXXXXX 2>/dev/null)" || { echo "[]"; return; }
	{
		if [ -r "$WATCH_LOG" ]; then
			tail -n 12 "$WATCH_LOG" 2>/dev/null | sed 's/^/[watchdog] /'
		fi
		if [ -r "$UPDATE_LOG" ]; then
			tail -n 4 "$UPDATE_LOG" 2>/dev/null | sed '/^[[:space:]]*$/d; s/^/[update] /'
		fi
		if [ -r "$MAGPIE_UPDATE_LOG" ]; then
			tail -n 4 "$MAGPIE_UPDATE_LOG" 2>/dev/null | sed '/^[[:space:]]*$/d; s/^/[magpie-upd] /'
		fi
	} | redact_stream | sed '/^[[:space:]]*$/d' | tail -n 8 >"$_tmp" 2>/dev/null || : >"$_tmp"
	jq -Rn '[inputs | select(length > 0)]' <"$_tmp" 2>/dev/null || echo "[]"
	rm -f "$_tmp"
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
	_dns_m="$(overview_dns_metrics_json)"
	_mg_m="$(overview_magpie_metrics_json)"
	_crons="$(overview_crons_json)"
	_events="$(overview_recent_events_json)"

	# Proxy & Tunnel 指标
	_p7890_ok=false
	_p7893_ok=false
	if printf '%s' "$_s_mihomo" | jq -e '(.ports // []) | index("7890") != null' >/dev/null 2>&1; then
		_p7890_ok=true
	fi
	if printf '%s' "$_s_mihomo" | jq -e '(.ports // []) | index("7893") != null' >/dev/null 2>&1; then
		_p7893_ok=true
	fi

	if nft_table_exists ip n1_tproxy; then
		_nft_tp=true
		_tp_rules="$(nft -a list chain ip n1_tproxy prerouting 2>/dev/null | grep -c '# handle' || echo 0)"
	else
		_nft_tp=false
		_tp_rules=0
	fi
	if nft_table_exists inet fw4; then _nft_fw4=true; else _nft_fw4=false; fi
	_cn_ip_cnt="$(file_lines "$MOSDNS_RULES_DIR/china_ip_list.txt")"

	_cf_ha=0
	_cf_m="$(run_tmo 2 curl -fsS http://127.0.0.1:20241/metrics 2>/dev/null || true)"
	if [ -n "$_cf_m" ]; then
		_cf_ha="$(printf '%s\n' "$_cf_m" | awk '/^cloudflared_tunnel_ha_connections[[:space:]]/ {printf "%d", $2; found=1} END {if (!found) print 0}')"
	fi
	_cf_hosts="[]"
	if [ -r "$CF_CONF" ]; then
		_cf_hosts="$(awk '/^[[:space:]]*-[[:space:]]*hostname:/ { sub(/.*hostname:[[:space:]]*/, ""); gsub(/["'\''\r ]/, ""); if ($0 != "") print }' "$CF_CONF" 2>/dev/null | jq -R . | jq -cs .)"
	fi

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

	_wd="null"
	if [ -r "$WATCH_STATE" ] && jq -e '.ts' "$WATCH_STATE" >/dev/null 2>&1; then
		_wd="$(cat "$WATCH_STATE" 2>/dev/null)"
	fi

	_owrt="$(. /etc/openwrt_release 2>/dev/null && printf '%s' "${DISTRIB_RELEASE:-unknown}")"

	# 只读瞬时计数器（用于前端内存环形缓冲计算实时带宽与 DNS QPS，零 eMMC 写入）
	_rx_bytes=0
	_tx_bytes=0
	if [ -r /sys/class/net/br-lan/statistics/rx_bytes ]; then
		_rx_bytes="$(tr -cd '0-9' < /sys/class/net/br-lan/statistics/rx_bytes 2>/dev/null)"
		[ -n "$_rx_bytes" ] || _rx_bytes=0
	fi
	if [ -r /sys/class/net/br-lan/statistics/tx_bytes ]; then
		_tx_bytes="$(tr -cd '0-9' < /sys/class/net/br-lan/statistics/tx_bytes 2>/dev/null)"
		[ -n "$_tx_bytes" ] || _tx_bytes=0
	fi
	_dns_total_q="$(printf '%s' "$_dns_m" | jq -r '.query_total // 0' 2>/dev/null || echo 0)"
	case "$_dns_total_q" in ''|*[!0-9]*) _dns_total_q=0 ;; esac
	_ts_ms="$(now_ms)"
	case "$_ts_ms" in ''|*[!0-9]*) _ts_ms=0 ;; esac

	jq -cn \
		--arg ts "$(date '+%Y-%m-%dT%H:%M:%S%z')" \
		--argjson ts_ms "$_ts_ms" \
		--argjson net_rx_bytes "$_rx_bytes" \
		--argjson net_tx_bytes "$_tx_bytes" \
		--argjson dns_total_queries "$_dns_total_q" \
		--arg openwrt "$_owrt" \
		--argjson mosdns "$_s_mosdns" \
		--argjson mihomo "$_s_mihomo" \
		--argjson tproxy "$_s_tproxy" \
		--argjson magpie "$_s_magpie" \
		--argjson cloudflared "$_s_cf" \
		--argjson tailscale "$_s_ts" \
		--argjson ts_info "$_ts_info" \
		--argjson system "$_sys" \
		--argjson dns_metrics "$_dns_m" \
		--argjson magpie_metrics "$_mg_m" \
		--argjson p7890_ok "$_p7890_ok" \
		--argjson p7893_ok "$_p7893_ok" \
		--argjson nft_tp "$_nft_tp" \
		--argjson nft_fw4 "$_nft_fw4" \
		--arg tp_mode "$_tp_mode" \
		--argjson tp_rules "${_tp_rules:-0}" \
		--argjson cn_ip_cnt "${_cn_ip_cnt:-0}" \
		--argjson cf_ha "${_cf_ha:-0}" \
		--argjson cf_hosts "$_cf_hosts" \
		--arg r_upd "$_r_upd" \
		--argjson r_age "$_r_age" \
		--argjson upd_run "$_upd_run" \
		--argjson watchdog "$_wd" \
		--argjson crons "$_crons" \
		--argjson events "$_events" \
		'
		{
			mosdns: $mosdns,
			mihomo: $mihomo,
			"n1-tproxy": $tproxy,
			magpie: $magpie,
			cloudflared: $cloudflared,
			tailscale: $tailscale
		} as $svcs |
		([$svcs[] | select(.running == true)] | length) as $run_cnt |
		{
			ok: true,
			ts: $ts,
			ts_ms: $ts_ms,
			net_rx_bytes: $net_rx_bytes,
			net_tx_bytes: $net_tx_bytes,
			dns_total_queries: $dns_total_queries,
			openwrt: $openwrt,
			running_count: $run_cnt,
			total_count: 6,
			services: $svcs,
			system: $system,
			dns_metrics: $dns_metrics,
			proxy_metrics: {
				port_7890_ok: $p7890_ok,
				port_7893_ok: $p7893_ok,
				tproxy_active: $nft_tp,
				tproxy_mode: $tp_mode,
				tproxy_rules_count: $tp_rules,
				tproxy_bypass_cidrs: $cn_ip_cnt,
				cf_ha_connections: $cf_ha,
				cf_ha_target: 4,
				cf_ingress_hosts: $cf_hosts
			},
			magpie_metrics: $magpie_metrics,
			tailscale: $ts_info,
			topology: {
				lan_dns_ok: ($mosdns.running and ($dns_metrics.local_latency_ms >= 0)),
				tproxy_ok: $nft_tp,
				mihomo_ok: ($mihomo.running and $p7890_ok),
				cf_ok: ($cloudflared.running and ($cf_ha > 0)),
				cf_ha: $cf_ha,
				magpie_gw_ok: ($magpie.running and $magpie_metrics.gateway_ok),
				magpie_web_ok: ($magpie.running and $magpie_metrics.web_ok)
			},
			nft: { n1_tproxy: $nft_tp, fw4: $nft_fw4 },
			rules: { last_update: $r_upd, age_s: $r_age },
			update_running: $upd_run,
			watchdog: $watchdog,
			crons: $crons,
			recent_events: $events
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
