#!/bin/sh
# overview.sh — Tab 1 3 层实时监控台（KPI 监控卡 / 2x3 服务矩阵 / 链路拓扑 + Watchdog & 事件流）

ts_status_json() {
	_ts_pid="${1:-}"
	if [ -z "$_ts_pid" ] || ! command -v tailscale >/dev/null 2>&1; then
		echo '{"state":"Stopped","ips":[],"hostname":"","dns_name":"","online":false,"peer_count":0}'
		return
	fi
	_tmp="$(mktemp /tmp/n1-ts.XXXXXX 2>/dev/null)" || { echo '{"state":"unknown","ips":[],"hostname":"","dns_name":"","online":false,"peer_count":0}'; return; }
	run_tmo 2 tailscale status --json >"$_tmp" 2>/dev/null || true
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
	_pre_pid="${5:-__UNSET__}"
	_nsfile="${6:-}"
	_en="$(svc_enabled "$_svc")"

	if [ "$_svc" = "n1-tproxy" ]; then
		if [ "$_pre_pid" = "true" ] || { [ "$_pre_pid" = "__UNSET__" ] && nft_table_exists ip n1_tproxy; }; then
			_run=true
			_ports='["7893(nft)"]'
		else
			_run=false
			_ports='[]'
		fi
		printf '{"running":%s,"enabled":%s,"pid":null,"rss_kb":0,"ports":%s,"detail":"%s"}\n' \
			"$_run" "$_en" "$_ports" "$(jstr "$_detail")"
		return
	fi

	if [ "$_pre_pid" = "__UNSET__" ]; then
		_pid="$(pid_of "$_proc")"
	else
		_pid="$_pre_pid"
	fi
	_rss="$(rss_of_pid "$_pid")"
	[ -n "$_rss" ] || _rss=0
	if [ -n "$_pid" ]; then
		_run=true
		if [ -n "$_nsfile" ] && [ -r "$_nsfile" ]; then
			_pcsv="$(ports_of_pid_from_file "$_pid" "$_nsfile")"
		else
			_pcsv="$(ports_of_pid "$_pid")"
		fi
		_ports="$(ports_to_json_array "$_pcsv")"
		_pid_json="$_pid"
	else
		_run=false
		_ports='[]'
		_pid_json="null"
	fi

	if [ -n "$_extra_state" ]; then
		printf '{"running":%s,"enabled":%s,"pid":%s,"rss_kb":%d,"ports":%s,"detail":"%s","state":"%s"}\n' \
			"$_run" "$_en" "$_pid_json" "$_rss" "$_ports" "$(jstr "$_detail")" "$(jstr "$_extra_state")"
	else
		printf '{"running":%s,"enabled":%s,"pid":%s,"rss_kb":%d,"ports":%s,"detail":"%s"}\n' \
			"$_run" "$_en" "$_pid_json" "$_rss" "$_ports" "$(jstr "$_detail")"
	fi
}

system_info_json() {
	_df_out="$(df -k /mnt/mmcblk2p4 /tmp 2>/dev/null)"
	_st_vals="$(printf '%s\n' "$_df_out" | awk 'NR==2 {gsub(/%/,"",$5); print $2, $3, $4, $5}')"
	_tmp_vals="$(printf '%s\n' "$_df_out" | awk 'NR==3 {gsub(/%/,"",$5); print $2, $3, $4, $5}')"

	awk -v st="$_st_vals" -v tp="$_tmp_vals" '
		FILENAME == "/proc/meminfo" {
			if ($1 == "MemTotal:") mt = $2 + 0
			else if ($1 == "MemAvailable:") ma = $2 + 0
			next
		}
		FILENAME == "/proc/uptime" {
			up = int($1 + 0)
			next
		}
		FILENAME == "/proc/loadavg" {
			l1 = $1; l5 = $2; l15 = $3
			next
		}
		END {
			mu = mt - ma
			if (mu < 0) mu = 0
			mp = (mt > 0) ? int(mu * 100 / mt) : 0
			split(st, s, " ")
			split(tp, t, " ")
			if (l1 == "") l1 = "0.00"
			if (l5 == "") l5 = "0.00"
			if (l15 == "") l15 = "0.00"
			printf "{\"mem_total_kb\":%d,\"mem_avail_kb\":%d,\"mem_used_kb\":%d,\"mem_pct\":%d,\"storage_path\":\"/mnt/mmcblk2p4\",\"storage_total_kb\":%d,\"storage_used_kb\":%d,\"storage_avail_kb\":%d,\"storage_pct\":%d,\"tmp_path\":\"/tmp\",\"tmp_total_kb\":%d,\"tmp_used_kb\":%d,\"tmp_avail_kb\":%d,\"tmp_pct\":%d,\"uptime_s\":%d,\"load\":\"%s %s %s\",\"load_1\":\"%s\",\"load_5\":\"%s\",\"load_15\":\"%s\"}\n", \
				mt, ma, mu, mp, \
				s[1]+0, s[2]+0, s[3]+0, s[4]+0, \
				t[1]+0, t[2]+0, t[3]+0, t[4]+0, \
				up, l1, l5, l15, l1, l5, l15
		}
	' /proc/meminfo /proc/uptime /proc/loadavg 2>/dev/null || echo '{"mem_total_kb":0,"mem_avail_kb":0,"mem_used_kb":0,"mem_pct":0,"storage_path":"/mnt/mmcblk2p4","storage_total_kb":0,"storage_used_kb":0,"storage_avail_kb":0,"storage_pct":0,"tmp_path":"/tmp","tmp_total_kb":0,"tmp_used_kb":0,"tmp_avail_kb":0,"tmp_pct":0,"uptime_s":0,"load":"0.00 0.00 0.00","load_1":"0.00","load_5":"0.00","load_15":"0.00"}'
}

overview_dns_metrics_json() {
	_running="${1:-true}"
	if [ "$_running" != "true" ]; then
		echo '{"reachable":false,"query_total":0,"hit_total":0,"lazy_hit_total":0,"size_current":0,"hit_rate":0,"local_latency_ms":-1}'
		return
	fi

	_lat=-1
	_t0="$(now_ms)"
	if run_tmo 2 nslookup www.baidu.com 127.0.0.1 >/dev/null 2>&1; then
		_t1="$(now_ms)"
		_lat=$((_t1 - _t0))
		[ "$_lat" -lt 0 ] && _lat=0
	fi

	_tmp="$(mktemp /tmp/n1-ovdns.XXXXXX 2>/dev/null)" || {
		printf '{"reachable":false,"query_total":0,"hit_total":0,"lazy_hit_total":0,"size_current":0,"hit_rate":0,"local_latency_ms":%d}\n' "$_lat"
		return
	}
	if ! run_tmo 2 curl -fsS --connect-timeout 1 --max-time 1 http://127.0.0.1:9090/metrics >"$_tmp" 2>/dev/null; then
		rm -f "$_tmp"
		printf '{"reachable":false,"query_total":0,"hit_total":0,"lazy_hit_total":0,"size_current":0,"hit_rate":0,"local_latency_ms":%d}\n' "$_lat"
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
	_running="${1:-true}"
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
	_web_ok=false
	if [ "$_running" = "true" ]; then
		_tmp="$(mktemp /tmp/n1-ovmg.XXXXXX 2>/dev/null)" || _tmp=""
		if [ -n "$_tmp" ]; then
			_code="$(run_tmo 3 curl -s --connect-timeout 1 --max-time 2 -o "$_tmp" -w '%{http_code}' "http://127.0.0.1:${_gw_port}/v1/models" 2>/dev/null || echo 000)"
			if [ "$_code" = "200" ]; then
				_gw_ok=true
				_model_cnt="$(jq '(.data // []) | length' "$_tmp" 2>/dev/null || echo 0)"
			fi
			rm -f "$_tmp"
		fi
		_wcode="$(run_tmo 2 curl -s --connect-timeout 1 --max-time 1 -o /dev/null -w '%{http_code}' "http://127.0.0.1:${_web_port}/" 2>/dev/null || echo 000)"
		case "$_wcode" in 200|301|302|303|401|403) _web_ok=true ;; esac
	fi

	_usage_file="$MAGPIE_DIR/config/magpie/usage.jsonl"
	_u_total=0
	_u_today=0
	if [ -r "$_usage_file" ]; then
		# 计算本地当日 00:00:00 对应的 UTC ISO 前缀，同时按 mtime:size:day 缓存到 /tmp（避免反复全扫 10MB+ usage.jsonl）
		_day_start_utc=""
		_uf_sig=""
		if command -v ucode >/dev/null 2>&1; then
			_meta="$(ucode -e '
				import { stat } from "fs";
				let now = time();
				let lt = localtime(now);
				let sod = now - (lt.hour * 3600 + lt.min * 60 + lt.sec);
				let gt = gmtime(sod);
				let s = stat(ARGV[0]);
				printf("%04d-%02d-%02dT%02d:%02d:%02dZ %s", gt.year, gt.mon, gt.mday, gt.hour, gt.min, gt.sec, s ? (s.mtime + ":" + s.size) : "0:0");
			' -- "$_usage_file" 2>/dev/null || true)"
			_day_start_utc="${_meta%% *}"
			_uf_sig="${_meta#* }"
		else
			_day_start_utc="$(date -u '+%Y-%m-%dT00:00:00Z')"
			_uf_sig="$(file_sig "$_usage_file")"
		fi
		_cache_key="${_uf_sig}|${_day_start_utc}"
		_cache_file="/tmp/n1-cache-magpie-usage.txt"
		_hit=0
		if [ -r "$_cache_file" ]; then
			_c_key="$(head -n 1 "$_cache_file" 2>/dev/null)"
			if [ "$_c_key" = "$_cache_key" ]; then
				_c_vals="$(sed -n '2p' "$_cache_file" 2>/dev/null)"
				_u_total="${_c_vals%% *}"
				_u_today="${_c_vals#* }"
				case "$_u_total" in ''|*[!0-9]*) _hit=0 ;; *)
					case "$_u_today" in ''|*[!0-9]*) _hit=0 ;; *) _hit=1 ;; esac
				;; esac
			fi
		fi
		if [ "$_hit" -eq 0 ]; then
			# 单遍 awk 同时计算 usage_total (NR) 与 usage_today，避免 wc -l + awk 重复读盘
			_counts="$(awk -v start="$_day_start_utc" '
				{
					i = index($0, "\"t\":\"")
					if (i > 0) {
						ts = substr($0, i + 5, 20)
						if (ts >= start) c++
					}
				}
				END { printf "%d %d\n", NR + 0, c + 0 }
			' "$_usage_file" 2>/dev/null || echo "0 0")"
			_u_total="${_counts%% *}"
			_u_today="${_counts#* }"
			[ -n "$_u_total" ] || _u_total=0
			[ -n "$_u_today" ] || _u_today=0
			printf '%s\n%d %d\n' "$_cache_key" "$_u_total" "$_u_today" >"${_cache_file}.tmp.$$" 2>/dev/null && \
				mv -f "${_cache_file}.tmp.$$" "$_cache_file" 2>/dev/null || rm -f "${_cache_file}.tmp.$$"
		fi
	fi

	printf '{"gateway_ok":%s,"web_ok":%s,"model_count":%d,"usage_today":%d,"usage_total":%d}\n' \
		"$_gw_ok" "$_web_ok" "${_model_cnt:-0}" "${_u_today:-0}" "${_u_total:-0}"
}

overview_crons_json() {
	awk '
		function parse_line(line, key) {
			if (seen[key]) return
			seen[key] = 1
			if (line ~ /^#DISABLED/) {
				en[key] = "false"
				sub(/^#DISABLED[[:space:]]*/, "", line)
			} else if (line ~ /^#/) {
				en[key] = "false"
				sub(/^#[[:space:]]*/, "", line)
			} else {
				en[key] = "true"
			}
			n = split(line, a, /[[:space:]]+/)
			if (n >= 5) sched[key] = a[1] " " a[2] " " a[3] " " a[4] " " a[5]
		}
		/watchdog\.sh/ { parse_line($0, "watchdog") }
		/update-rules-and-sub\.sh/ { parse_line($0, "rules") }
		/update-magpie\.sh/ { parse_line($0, "magpie") }
		END {
			ids[1]="watchdog"; lbl[1]="Watchdog 探活"
			ids[2]="rules";    lbl[2]="规则与订阅更新"
			ids[3]="magpie";   lbl[3]="Magpie 自动更新"
			printf "["
			for (i = 1; i <= 3; i++) {
				k = ids[i]
				e = (k in en) ? en[k] : "false"
				s = (k in sched && sched[k] != "") ? sched[k] : "未配置"
				gsub(/\\/, "\\\\", s); gsub(/"/, "\\\"", s)
				printf "%s{\"id\":\"%s\",\"label\":\"%s\",\"schedule\":\"%s\",\"enabled\":%s}", (i>1?",":""), k, lbl[i], s, e
			}
			printf "]\n"
		}
	' "$CRONTAB_FILE" 2>/dev/null || echo '[{"id":"watchdog","label":"Watchdog 探活","schedule":"未配置","enabled":false},{"id":"rules","label":"规则与订阅更新","schedule":"未配置","enabled":false},{"id":"magpie","label":"Magpie 自动更新","schedule":"未配置","enabled":false}]'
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
	_ov_work="$(mktemp -d /tmp/n1-ov.XXXXXX 2>/dev/null)" || _ov_work="/tmp/n1-ov.$$"
	mkdir -p "$_ov_work" 2>/dev/null || true
	trap 'rm -rf "$_ov_work"' EXIT

	# 先一次性采集 6 服务运行态与 PID，停服的服务立即跳过所有本地 curl / CLI 探测
	_p_mosdns="$(pid_of mosdns)"
	_p_mihomo="$(pid_of mihomo)"
	_p_magpie="$(pid_of magpie)"
	_p_cf="$(pid_of cloudflared)"
	_p_ts="$(pid_of tailscaled)"
	_nft_tables="$(nft list tables 2>/dev/null || true)"
	case "$_nft_tables" in *"table ip n1_tproxy"*) _nft_tp=true ;; *) _nft_tp=false ;; esac
	case "$_nft_tables" in *"table inet fw4"*) _nft_fw4=true ;; *) _nft_fw4=false ;; esac

	_mosdns_up=false; [ -n "$_p_mosdns" ] && _mosdns_up=true
	_magpie_up=false; [ -n "$_p_magpie" ] && _magpie_up=true

	# 并行执行独立探测（netstat 仅采集 1 次、DNS 探活、Magpie 探活、Tailscale 状态、CF HA、近期事件）
	netstat -lntup >"$_ov_work/netstat.txt" 2>/dev/null &
	overview_dns_metrics_json "$_mosdns_up" >"$_ov_work/dns.json" 2>/dev/null &
	overview_magpie_metrics_json "$_magpie_up" >"$_ov_work/mg.json" 2>/dev/null &
	ts_status_json "$_p_ts" >"$_ov_work/ts.json" 2>/dev/null &
	overview_recent_events_json >"$_ov_work/events.json" 2>/dev/null &
	if [ -n "$_p_cf" ]; then
		(
			_cf_m="$(run_tmo 2 curl -fsS --connect-timeout 1 --max-time 1 http://127.0.0.1:20241/metrics 2>/dev/null || true)"
			if [ -n "$_cf_m" ]; then
				printf '%s\n' "$_cf_m" | awk '/^cloudflared_tunnel_ha_connections[[:space:]]/ {printf "%d", $2; found=1} END {if (!found) print 0}'
			else
				echo 0
			fi
		) >"$_ov_work/cf_ha.txt" 2>/dev/null &
	else
		echo 0 >"$_ov_work/cf_ha.txt"
	fi

	# 与后台探测并行完成轻量本地文件读取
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

	_mosdns_ver="$(cached_bin_version mosdns "$MOSDNS_BIN" "$MOSDNS_BIN" version | cut -d- -f1)"
	_magpie_ver="$(cached_bin_version magpie "$MAGPIE_BIN" "$MAGPIE_BIN" --version | awk '{print $2}')"

	_sys="$(system_info_json)"
	_crons="$(overview_crons_json)"

	if [ "$_nft_tp" = "true" ]; then
		_tp_rules="$(nft -a list chain ip n1_tproxy prerouting 2>/dev/null | grep -c '# handle' || echo 0)"
	else
		_tp_rules=0
	fi
	_cn_ip_cnt="$(cached_file_lines china-ip "$MOSDNS_RULES_DIR/china_ip_list.txt")"

	_cf_hosts="[]"
	if [ -r "$CF_CONF" ]; then
		_cf_hosts="$(awk '
			/^[[:space:]]*-[[:space:]]*hostname:/ {
				sub(/.*hostname:[[:space:]]*/, ""); gsub(/["'\''\r ]/, "")
				if ($0 != "") h[++n] = $0
			}
			END {
				printf "["
				for (i = 1; i <= n; i++) printf "%s\"%s\"", (i>1?",":""), h[i]
				printf "]\n"
			}
		' "$CF_CONF" 2>/dev/null)"
		[ -n "$_cf_hosts" ] || _cf_hosts="[]"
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
	if [ -r "$WATCH_STATE" ] && grep -q '"ts"' "$WATCH_STATE" 2>/dev/null; then
		_wd="$(cat "$WATCH_STATE" 2>/dev/null)"
		printf '%s' "$_wd" | jq -e '.ts' >/dev/null 2>&1 || _wd="null"
	fi

	_owrt="$(. /etc/openwrt_release 2>/dev/null && printf '%s' "${DISTRIB_RELEASE:-unknown}")"

	# 等待并行探测完成
	wait

	_events="$(cat "$_ov_work/events.json" 2>/dev/null)"
	[ -n "$_events" ] || _events="[]"

	_ts_info="$(cat "$_ov_work/ts.json" 2>/dev/null)"
	[ -n "$_ts_info" ] || _ts_info='{"state":"unknown","ips":[],"hostname":"","dns_name":"","online":false,"peer_count":0}'
	_ts_state="$(printf '%s' "$_ts_info" | sed -n 's/.*"state":"\([^"]*\)".*/\1/p' | head -n 1)"
	[ -n "$_ts_state" ] || _ts_state="unknown"

	_dns_m="$(cat "$_ov_work/dns.json" 2>/dev/null)"
	[ -n "$_dns_m" ] || _dns_m='{"reachable":false,"query_total":0,"hit_total":0,"lazy_hit_total":0,"size_current":0,"hit_rate":0,"local_latency_ms":-1}'
	_mg_m="$(cat "$_ov_work/mg.json" 2>/dev/null)"
	[ -n "$_mg_m" ] || _mg_m='{"gateway_ok":false,"web_ok":false,"model_count":0,"usage_today":0,"usage_total":0}'
	_cf_ha="$(cat "$_ov_work/cf_ha.txt" 2>/dev/null | tr -cd '0-9')"
	[ -n "$_cf_ha" ] || _cf_ha=0

	_s_mosdns="$(svc_entry_json mosdns mosdns "$_mosdns_ver" "" "$_p_mosdns" "$_ov_work/netstat.txt")"
	_s_mihomo="$(svc_entry_json mihomo mihomo "" "" "$_p_mihomo" "$_ov_work/netstat.txt")"
	_s_tproxy="$(svc_entry_json n1-tproxy "" "$_tp_mode" "" "$_nft_tp" "")"
	_s_magpie="$(svc_entry_json magpie magpie "$_magpie_ver" "" "$_p_magpie" "$_ov_work/netstat.txt")"
	_s_cf="$(svc_entry_json cloudflared cloudflared "$_cf_mode" "" "$_p_cf" "$_ov_work/netstat.txt")"
	_s_ts="$(svc_entry_json tailscale tailscaled "$_ts_state" "$_ts_state" "$_p_ts" "$_ov_work/netstat.txt")"

	# Proxy 端口检查（纯字符串匹配，零 jq fork）
	_p7890_ok=false
	_p7893_ok=false
	case "$_s_mihomo" in *'"7890"'*) _p7890_ok=true ;; esac
	case "$_s_mihomo" in *'"7893"'*) _p7893_ok=true ;; esac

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
	_dns_total_q="$(printf '%s' "$_dns_m" | sed -n 's/.*"query_total":\([0-9][0-9]*\).*/\1/p' | head -n 1)"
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

svc_is_running() {
	case "$1" in
	n1-tproxy) nft_table_exists ip n1_tproxy ;;
	tailscale) [ -n "$(pid_of tailscaled)" ] ;;
	*) [ -n "$(pid_of "$1")" ] ;;
	esac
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

	# 若 n1-tproxy 在 tproxy.conf 中被置为关闭，用户主动点启动/重启时自动恢复启用标志
	if [ "$_svc" = "n1-tproxy" ] && { [ "$_act" = "start" ] || [ "$_act" = "restart" ]; }; then
		if [ -r "$TPROXY_CONF" ] && grep -q '^TPROXY_ENABLED="0"' "$TPROXY_CONF" 2>/dev/null; then
			sed -i 's/^TPROXY_ENABLED="0"/TPROXY_ENABLED="1"/' "$TPROXY_CONF" 2>/dev/null || true
		fi
	fi

	# 使用常规临时文件 + </dev/null 执行 init 脚本，彻底杜绝后台子进程继承 rpcd stdout/stderr 管道导致挂起超时
	_out_file="$(mktemp /tmp/n1-svcact.XXXXXX 2>/dev/null)" || _out_file="/tmp/n1-svcact.$$"
	trap 'rm -f "$_out_file"' EXIT
	run_tmo 15 "/etc/init.d/$_svc" "$_act" </dev/null >"$_out_file" 2>&1
	_rc=$?
	_out="$(cat "$_out_file" 2>/dev/null || true)"
	rm -f "$_out_file"

	if [ "$_rc" -ne 0 ]; then
		_safe="$(printf '%s' "$_out" | tail -n 5 | redact_stream)"
		jq -cn --arg svc "$_svc" --arg act "$_act" --arg msg "操作失败: ${_safe:-rc=$_rc}" \
			'{ok:false, service:$svc, action:$act, message:$msg}'
		exit 1
	fi

	_en="$(svc_enabled "$_svc")"
	_run=false
	case "$_act" in
	start|restart)
		_try=0
		while [ "$_try" -lt 3 ]; do
			if svc_is_running "$_svc"; then
				_run=true
				break
			fi
			_try=$((_try + 1))
			[ "$_try" -lt 3 ] && sleep 1
		done
		if [ "$_run" != "true" ]; then
			_safe="$(printf '%s' "$_out" | tail -n 5 | redact_stream)"
			jq -cn --arg svc "$_svc" --arg act "$_act" --argjson enabled "$_en" \
				--arg msg "${_svc} 执行 ${_act} 后进程未就绪${_safe:+（$_safe）}，请查看服务日志" \
				'{ok:false, service:$svc, action:$act, enabled:$enabled, running:false, message:$msg}'
			exit 1
		fi
		;;
	stop)
		_try=0
		while [ "$_try" -lt 2 ]; do
			if ! svc_is_running "$_svc"; then
				_run=false
				break
			fi
			_run=true
			_try=$((_try + 1))
			[ "$_try" -lt 2 ] && sleep 1
		done
		;;
	enable|disable)
		if svc_is_running "$_svc"; then _run=true; else _run=false; fi
		;;
	esac

	jq -cn --arg svc "$_svc" --arg act "$_act" --argjson enabled "$_en" --argjson running "$_run" \
		'{ok:true, service:$svc, action:$act, enabled:$enabled, running:$running, message:"操作已执行"}'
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
	) 9>"$MANUAL_LOCK" </dev/null >/dev/null 2>&1 &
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
