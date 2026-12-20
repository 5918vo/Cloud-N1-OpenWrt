#!/bin/sh
# overview.sh — Tab 1 实时监控台后端（KPI 监控卡 / 3x2 服务矩阵 / 链路拓扑 + Watchdog & 事件流）

ts_status_json() {
	_ts_pid="${1:-}"
	_fallback='{"state":"Stopped","ips":[],"hostname":"","dns_name":"","online":false,"peer_count":0}'
	if [ -z "$_ts_pid" ] || ! command -v tailscale >/dev/null 2>&1; then
		echo "$_fallback"
		return
	fi
	_tmp="$(mktemp /tmp/n1-ts.XXXXXX 2>/dev/null)" || {
		echo '{"state":"unknown","ips":[],"hostname":"","dns_name":"","online":false,"peer_count":0}'
		return
	}
	run_tmo 2 tailscale status --json </dev/null >"$_tmp" 2>/dev/null || true
	if [ -s "$_tmp" ]; then
		_parsed="$(jq -c '{
			state: (.BackendState // "unknown"),
			ips: (.TailscaleIPs // []),
			hostname: (.Self.HostName // ""),
			dns_name: (.Self.DNSName // ""),
			online: (.Self.Online // false),
			peer_count: ((.Peer // {}) | length)
		}' "$_tmp" 2>/dev/null || true)"
		safe_json_or "$_parsed" '{"state":"unknown","ips":[],"hostname":"","dns_name":"","online":false,"peer_count":0}'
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
	[ "$_en" = "true" ] || _en=false

	if [ "$_svc" = "n1-tproxy" ]; then
		if [ "$_pre_pid" = "true" ] || { [ "$_pre_pid" = "__UNSET__" ] && nft_table_exists ip n1_tproxy; }; then
			_run=true
			_ports='["7893(nft)"]'
		else
			_run=false
			_ports='[]'
		fi
		jq -cn \
			--argjson running "$_run" \
			--argjson enabled "$_en" \
			--argjson ports "$_ports" \
			--arg detail "$_detail" \
			'{running:$running, enabled:$enabled, pid:null, rss_kb:0, ports:$ports, detail:$detail}'
		return
	fi

	if [ "$_pre_pid" = "__UNSET__" ]; then
		_pid="$(pid_of "$_proc")"
	else
		_pid="$_pre_pid"
	fi
	_rss="$(rss_of_pid "$_pid")"
	case "$_rss" in ''|*[!0-9]*) _rss=0 ;; esac

	if [ -n "$_pid" ]; then
		_run=true
		if [ -n "$_nsfile" ] && [ -r "$_nsfile" ]; then
			_pcsv="$(ports_of_pid_from_file "$_pid" "$_nsfile")"
		else
			_pcsv="$(ports_of_pid "$_pid")"
		fi
		_pcsv="$(filter_core_ports "$_svc" "$_pcsv")"
		_ports="$(safe_json_or "$(ports_to_json_array "$_pcsv")" '[]')"
		case "$_pid" in
		''|*[!0-9]*) _pid_json="null" ;;
		*) _pid_json="$_pid" ;;
		esac
	else
		_run=false
		_ports='[]'
		_pid_json="null"
	fi

	if [ -n "$_extra_state" ]; then
		jq -cn \
			--argjson running "$_run" \
			--argjson enabled "$_en" \
			--argjson pid "$_pid_json" \
			--argjson rss_kb "$_rss" \
			--argjson ports "$_ports" \
			--arg detail "$_detail" \
			--arg state "$_extra_state" \
			'{running:$running, enabled:$enabled, pid:$pid, rss_kb:$rss_kb, ports:$ports, detail:$detail, state:$state}'
	else
		jq -cn \
			--argjson running "$_run" \
			--argjson enabled "$_en" \
			--argjson pid "$_pid_json" \
			--argjson rss_kb "$_rss" \
			--argjson ports "$_ports" \
			--arg detail "$_detail" \
			'{running:$running, enabled:$enabled, pid:$pid, rss_kb:$rss_kb, ports:$ports, detail:$detail}'
	fi
}

# POSIX df -Pk 单行解析，按挂载点独立读取，避免 BusyBox 长设备名折行错位
df_mount_stats() {
	_target="$1"
	if [ ! -e "$_target" ]; then
		echo "0 0 0 0"
		return
	fi
	df -Pk "$_target" 2>/dev/null | awk '
		NR == 2 && NF >= 6 {
			gsub(/%/, "", $5)
			printf "%d %d %d %d\n", $2 + 0, $3 + 0, $4 + 0, $5 + 0
			found = 1
			exit
		}
		END { if (!found) print "0 0 0 0" }
	'
}

system_info_json() {
	_st_vals="$(df_mount_stats /mnt/mmcblk2p4)"
	_tmp_vals="$(df_mount_stats /tmp)"

	_raw="$(awk -v st="$_st_vals" -v tp="$_tmp_vals" '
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
			if (l1 !~ /^[0-9.]+$/) l1 = "0.00"
			if (l5 !~ /^[0-9.]+$/) l5 = "0.00"
			if (l15 !~ /^[0-9.]+$/) l15 = "0.00"
			printf "{\"mem_total_kb\":%d,\"mem_avail_kb\":%d,\"mem_used_kb\":%d,\"mem_pct\":%d,\"storage_path\":\"/mnt/mmcblk2p4\",\"storage_total_kb\":%d,\"storage_used_kb\":%d,\"storage_avail_kb\":%d,\"storage_pct\":%d,\"tmp_path\":\"/tmp\",\"tmp_total_kb\":%d,\"tmp_used_kb\":%d,\"tmp_avail_kb\":%d,\"tmp_pct\":%d,\"uptime_s\":%d,\"load\":\"%s %s %s\",\"load_1\":\"%s\",\"load_5\":\"%s\",\"load_15\":\"%s\"}\n", \
				mt, ma, mu, mp, \
				s[1]+0, s[2]+0, s[3]+0, s[4]+0, \
				t[1]+0, t[2]+0, t[3]+0, t[4]+0, \
				up, l1, l5, l15, l1, l5, l15
		}
	' /proc/meminfo /proc/uptime /proc/loadavg 2>/dev/null || true)"
	safe_json_or "$_raw" '{"mem_total_kb":0,"mem_avail_kb":0,"mem_used_kb":0,"mem_pct":0,"storage_path":"/mnt/mmcblk2p4","storage_total_kb":0,"storage_used_kb":0,"storage_avail_kb":0,"storage_pct":0,"tmp_path":"/tmp","tmp_total_kb":0,"tmp_used_kb":0,"tmp_avail_kb":0,"tmp_pct":0,"uptime_s":0,"load":"0.00 0.00 0.00","load_1":"0.00","load_5":"0.00","load_15":"0.00"}'
}

overview_dns_metrics_json() {
	_running="${1:-true}"
	if [ "$_running" != "true" ]; then
		echo '{"reachable":false,"query_total":0,"hit_total":0,"lazy_hit_total":0,"size_current":0,"hit_rate":0,"local_latency_ms":-1}'
		return
	fi

	_lat=-1
	_t0="$(now_ms)"
	if run_tmo 2 nslookup www.baidu.com 127.0.0.1 </dev/null >/dev/null 2>&1; then
		_t1="$(now_ms)"
		_lat=$((_t1 - _t0))
		[ "$_lat" -lt 0 ] && _lat=0
	fi

	_tmp="$(mktemp /tmp/n1-ovdns.XXXXXX 2>/dev/null)" || {
		printf '{"reachable":false,"query_total":0,"hit_total":0,"lazy_hit_total":0,"size_current":0,"hit_rate":0,"local_latency_ms":%d}\n' "$_lat"
		return
	}
	if ! run_tmo 2 curl -fsS --connect-timeout 1 --max-time 1 http://127.0.0.1:9090/metrics </dev/null >"$_tmp" 2>/dev/null; then
		rm -f "$_tmp"
		printf '{"reachable":false,"query_total":0,"hit_total":0,"lazy_hit_total":0,"size_current":0,"hit_rate":0,"local_latency_ms":%d}\n' "$_lat"
		return
	fi

	_raw="$(awk -v lat="$_lat" '
		/^mosdns_cache_query_total\{/    { q += ($2 + 0) }
		/^mosdns_cache_hit_total\{/      { h += ($2 + 0) }
		/^mosdns_cache_lazy_hit_total\{/ { lh += ($2 + 0) }
		/^mosdns_cache_size_current\{/   { sz += ($2 + 0) }
		END {
			rate = (q > 0) ? (h * 100.0 / q) : 0
			printf "{\"reachable\":true,\"query_total\":%d,\"hit_total\":%d,\"lazy_hit_total\":%d,\"size_current\":%d,\"hit_rate\":%.1f,\"local_latency_ms\":%d}\n", q, h, lh, sz, rate, lat
		}
	' "$_tmp" 2>/dev/null || true)"
	rm -f "$_tmp"
	safe_json_or "$_raw" "{\"reachable\":false,\"query_total\":0,\"hit_total\":0,\"lazy_hit_total\":0,\"size_current\":0,\"hit_rate\":0,\"local_latency_ms\":${_lat}}"
}

overview_magpie_metrics_json() {
	_running="${1:-true}"
	_gw_port="$(read_kv_conf "$MAGPIE_DIR/config/env.conf" MG_GW_PORT 3425)"
	_web_port="$(read_kv_conf "$MAGPIE_DIR/config/env.conf" MG_WEB_PORT 3430)"
	valid_port "$_gw_port" || _gw_port=3425
	valid_port "$_web_port" || _web_port=3430

	_gw_ok=false
	_model_cnt=0
	_web_ok=false
	if [ "$_running" = "true" ]; then
		_tmp="$(mktemp /tmp/n1-ovmg.XXXXXX 2>/dev/null)" || _tmp=""
		if [ -n "$_tmp" ]; then
			_code="$(run_tmo 3 curl -s --connect-timeout 1 --max-time 2 -o "$_tmp" -w '%{http_code}' "http://127.0.0.1:${_gw_port}/v1/models" </dev/null 2>/dev/null || echo 000)"
			if [ "$_code" = "200" ]; then
				_gw_ok=true
				_model_cnt="$(jq '(.data // []) | length' "$_tmp" 2>/dev/null || echo 0)"
				case "$_model_cnt" in ''|*[!0-9]*) _model_cnt=0 ;; esac
			fi
			rm -f "$_tmp"
		fi
		_wcode="$(run_tmo 2 curl -s --connect-timeout 1 --max-time 1 -o /dev/null -w '%{http_code}' "http://127.0.0.1:${_web_port}/" </dev/null 2>/dev/null || echo 000)"
		case "$_wcode" in 200|301|302|303|401|403) _web_ok=true ;; esac
	fi

	_usage_file="$MAGPIE_DIR/config/magpie/usage.jsonl"
	_u_total=0
	_u_today=0
	if [ -r "$_usage_file" ]; then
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
			case "$_u_total" in ''|*[!0-9]*) _u_total=0 ;; esac
			case "$_u_today" in ''|*[!0-9]*) _u_today=0 ;; esac
			_ctmp="$(mktemp /tmp/n1-cache-mgusage.XXXXXX 2>/dev/null)" || _ctmp=""
			if [ -n "$_ctmp" ]; then
				printf '%s\n%d %d\n' "$_cache_key" "$_u_total" "$_u_today" >"$_ctmp" 2>/dev/null && \
					mv -f "$_ctmp" "$_cache_file" 2>/dev/null || rm -f "$_ctmp"
			fi
		fi
	fi

	printf '{"gateway_ok":%s,"web_ok":%s,"model_count":%d,"usage_today":%d,"usage_total":%d}\n' \
		"$_gw_ok" "$_web_ok" "${_model_cnt:-0}" "${_u_today:-0}" "${_u_total:-0}"
}

overview_crons_json() {
	_fallback='[{"id":"watchdog","label":"Watchdog 探活","kind":"watchdog","schedule":"未配置","enabled":false},{"id":"rules","label":"规则与订阅更新","kind":"update","schedule":"未配置","enabled":false},{"id":"magpie","label":"Magpie 自动更新","kind":"update","schedule":"未配置","enabled":false}]'
	[ -r "$CRONTAB_FILE" ] || { echo "$_fallback"; return; }
	_raw="$(awk '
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
			ids[1]="watchdog"; lbl[1]="Watchdog 探活"; kind[1]="watchdog"
			ids[2]="rules";    lbl[2]="规则与订阅更新"; kind[2]="update"
			ids[3]="magpie";   lbl[3]="Magpie 自动更新"; kind[3]="update"
			for (i = 1; i <= 3; i++) {
				k = ids[i]
				e = (k in en) ? en[k] : "false"
				s = (k in sched && sched[k] != "") ? sched[k] : "未配置"
				printf "%s\t%s\t%s\t%s\t%s\n", k, lbl[i], kind[i], s, e
			}
		}
	' "$CRONTAB_FILE" 2>/dev/null | jq -Rn '
		[inputs | split("\t") | select(length >= 5) | {
			id: .[0],
			label: .[1],
			kind: .[2],
			schedule: .[3],
			enabled: (.[4] == "true")
		}]
	' 2>/dev/null || true)"
	safe_json_or "$_raw" "$_fallback"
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
	_raw="$(jq -Rn '[inputs | select(length > 0)]' <"$_tmp" 2>/dev/null || true)"
	rm -f "$_tmp"
	safe_json_or "$_raw" '[]'
}

overview_cf_hosts_json() {
	[ -r "$CF_CONF" ] || { echo '[]'; return; }
	_raw="$(awk '
		/^[[:space:]]*-[[:space:]]*hostname:/ {
			line = $0
			sub(/.*hostname:[[:space:]]*/, "", line)
			sub(/[[:space:]]*#.*/, "", line)
			gsub(/["'\''\r\t ]/, "", line)
			if (line != "" && line !~ /^\*/) print line
		}
	' "$CF_CONF" 2>/dev/null | jq -Rn '[inputs | select(length > 0)]' 2>/dev/null || true)"
	safe_json_or "$_raw" '[]'
}

cmd_overview() {
	_ov_work="$(mktemp -d /tmp/n1-ov.XXXXXX 2>/dev/null)" || _ov_work="/tmp/n1-ov.$$"
	mkdir -p "$_ov_work" 2>/dev/null || true
	trap 'rm -rf "$_ov_work"' EXIT

	# 先一次性采集 6 服务运行态与 PID，停服的服务立即跳过本地 curl / CLI 探测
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

	# 并行执行独立探测
	netstat -lntup </dev/null >"$_ov_work/netstat.txt" 2>/dev/null &
	overview_dns_metrics_json "$_mosdns_up" </dev/null >"$_ov_work/dns.json" 2>/dev/null &
	overview_magpie_metrics_json "$_magpie_up" </dev/null >"$_ov_work/mg.json" 2>/dev/null &
	ts_status_json "$_p_ts" </dev/null >"$_ov_work/ts.json" 2>/dev/null &
	overview_recent_events_json </dev/null >"$_ov_work/events.json" 2>/dev/null &
	if [ -n "$_p_cf" ]; then
		(
			_cf_m="$(run_tmo 2 curl -fsS --connect-timeout 1 --max-time 1 http://127.0.0.1:20241/metrics </dev/null 2>/dev/null || true)"
			if [ -n "$_cf_m" ]; then
				printf '%s\n' "$_cf_m" | awk '/^cloudflared_tunnel_ha_connections[[:space:]]/ {printf "%d", $2; found=1} END {if (!found) print 0}'
			else
				echo 0
			fi
		) </dev/null >"$_ov_work/cf_ha.txt" 2>/dev/null &
	else
		echo 0 >"$_ov_work/cf_ha.txt"
	fi

	# 与后台探测并行完成轻量本地文件读取
	_tp_mode="$(read_kv_conf "$TPROXY_CONF" TPROXY_MODE blacklist)"
	[ -n "$_tp_mode" ] || _tp_mode="blacklist"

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
	_cf_hosts="$(overview_cf_hosts_json)"
	_lan_sub="$(lan_subnet_prefix)x"

	if [ "$_nft_tp" = "true" ]; then
		_tp_rules="$(nft -a list chain ip n1_tproxy prerouting 2>/dev/null | grep -c '# handle' || echo 0)"
	else
		_tp_rules=0
	fi
	case "$_tp_rules" in ''|*[!0-9]*) _tp_rules=0 ;; esac

	_cn_ip_cnt="$(cached_file_lines china-ip "$MOSDNS_RULES_DIR/china_ip_list.txt")"
	case "$_cn_ip_cnt" in ''|*[!0-9]*) _cn_ip_cnt=0 ;; esac

	_gfw="$MOSDNS_RULES_DIR/gfw_domains.txt"
	_r_upd="$(file_mtime "$_gfw")"
	_r_ep="$(file_epoch "$_gfw")"
	_now="$(date +%s)"
	if [ "${_r_ep:-0}" -gt 0 ]; then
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
	if [ -r "$WATCH_STATE" ]; then
		_wd_cand="$(cat "$WATCH_STATE" 2>/dev/null || true)"
		if printf '%s' "$_wd_cand" | jq -e 'type == "object" and (.ts != null)' >/dev/null 2>&1; then
			_wd="$_wd_cand"
		fi
	fi

	_owrt="$(read_kv_conf /etc/openwrt_release DISTRIB_RELEASE unknown)"

	wait

	_events="$(safe_json_or "$(cat "$_ov_work/events.json" 2>/dev/null || true)" '[]')"
	_ts_info="$(safe_json_or "$(cat "$_ov_work/ts.json" 2>/dev/null || true)" '{"state":"unknown","ips":[],"hostname":"","dns_name":"","online":false,"peer_count":0}')"
	_ts_state="$(printf '%s' "$_ts_info" | jq -r '.state // "unknown"' 2>/dev/null || echo "unknown")"

	_dns_m="$(safe_json_or "$(cat "$_ov_work/dns.json" 2>/dev/null || true)" '{"reachable":false,"query_total":0,"hit_total":0,"lazy_hit_total":0,"size_current":0,"hit_rate":0,"local_latency_ms":-1}')"
	_mg_m="$(safe_json_or "$(cat "$_ov_work/mg.json" 2>/dev/null || true)" '{"gateway_ok":false,"web_ok":false,"model_count":0,"usage_today":0,"usage_total":0}')"
	_cf_ha="$(cat "$_ov_work/cf_ha.txt" 2>/dev/null | tr -cd '0-9')"
	[ -n "$_cf_ha" ] || _cf_ha=0

	_s_mosdns="$(safe_json_or "$(svc_entry_json mosdns mosdns "$_mosdns_ver" "" "$_p_mosdns" "$_ov_work/netstat.txt")" '{"running":false,"enabled":false,"pid":null,"rss_kb":0,"ports":[],"detail":""}')"
	_s_mihomo="$(safe_json_or "$(svc_entry_json mihomo mihomo "" "" "$_p_mihomo" "$_ov_work/netstat.txt")" '{"running":false,"enabled":false,"pid":null,"rss_kb":0,"ports":[],"detail":""}')"
	_s_tproxy="$(safe_json_or "$(svc_entry_json n1-tproxy "" "$_tp_mode" "" "$_nft_tp" "")" '{"running":false,"enabled":false,"pid":null,"rss_kb":0,"ports":[],"detail":""}')"
	_s_magpie="$(safe_json_or "$(svc_entry_json magpie magpie "$_magpie_ver" "" "$_p_magpie" "$_ov_work/netstat.txt")" '{"running":false,"enabled":false,"pid":null,"rss_kb":0,"ports":[],"detail":""}')"
	_s_cf="$(safe_json_or "$(svc_entry_json cloudflared cloudflared "$_cf_mode" "" "$_p_cf" "$_ov_work/netstat.txt")" '{"running":false,"enabled":false,"pid":null,"rss_kb":0,"ports":[],"detail":""}')"
	_s_ts="$(safe_json_or "$(svc_entry_json tailscale tailscaled "$_ts_state" "$_ts_state" "$_p_ts" "$_ov_work/netstat.txt")" '{"running":false,"enabled":false,"pid":null,"rss_kb":0,"ports":[],"detail":"","state":"unknown"}')"

	_p7890_ok=false
	_p7893_ok=false
	case "$_s_mihomo" in *'"7890"'*) _p7890_ok=true ;; esac
	case "$_s_mihomo" in *'"7893"'*) _p7893_ok=true ;; esac

	_rx_bytes=0
	_tx_bytes=0
	if [ -r /sys/class/net/br-lan/statistics/rx_bytes ]; then
		_rx_bytes="$(tr -cd '0-9' </sys/class/net/br-lan/statistics/rx_bytes 2>/dev/null)"
		[ -n "$_rx_bytes" ] || _rx_bytes=0
	fi
	if [ -r /sys/class/net/br-lan/statistics/tx_bytes ]; then
		_tx_bytes="$(tr -cd '0-9' </sys/class/net/br-lan/statistics/tx_bytes 2>/dev/null)"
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
		--arg lan_subnet "$_lan_sub" \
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
		--argjson tp_rules "$_tp_rules" \
		--argjson cn_ip_cnt "$_cn_ip_cnt" \
		--argjson cf_ha "$_cf_ha" \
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
			lan_subnet: $lan_subnet,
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

enable_tproxy_flag_locked() {
	[ -r "$TPROXY_CONF" ] || return 0
	grep -q '^TPROXY_ENABLED="0"' "$TPROXY_CONF" 2>/dev/null || return 0
	_ttmp="$(mktemp /tmp/n1-tpflag.XXXXXX 2>/dev/null)" || return 1
	sed 's/^TPROXY_ENABLED="0"/TPROXY_ENABLED="1"/' "$TPROXY_CONF" >"$_ttmp" 2>/dev/null && \
		atomic_replace_with_bak "$_ttmp" "$TPROXY_CONF" 644 || true
	rm -f "$_ttmp"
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

	# 若 n1-tproxy 在 tproxy.conf 中被置为关闭，用户主动点启动/重启时带锁恢复启用标志
	if [ "$_svc" = "n1-tproxy" ] && { [ "$_act" = "start" ] || [ "$_act" = "restart" ]; }; then
		with_config_lock tproxy enable_tproxy_flag_locked || true
	fi

	_out="$(safe_init_action "$_svc" "$_act" 15)"
	_rc=$?

	if [ "$_rc" -ne 0 ]; then
		_safe="$(printf '%s' "$_out" | tail -n 5 | redact_stream)"
		jq -cn --arg svc "$_svc" --arg act "$_act" --arg msg "操作失败: ${_safe:-rc=$_rc}" \
			'{ok:false, service:$svc, action:$act, message:$msg}'
		exit 1
	fi

	_en="$(svc_enabled "$_svc")"
	[ "$_en" = "true" ] || _en=false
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
	) 9>"$MANUAL_LOCK" </dev/null >/dev/null 2>&1 1000>&- &
	jq -cn --arg log "$MANUAL_LOG" '{ok:true, message:"已在后台触发规则与订阅更新", log:$log}'
}

cmd_speedtest() {
	_res="$(run_tmo 12 curl -sS -o /dev/null -w '%{http_code} %{time_total}' \
		--connect-timeout 6 --max-time 10 -x "http://127.0.0.1:7890" \
		"http://www.gstatic.com/generate_204" </dev/null 2>/dev/null || echo "000 0")"
	_code="$(printf '%s' "$_res" | awk '{print $1}')"
	_sec="$(printf '%s' "$_res" | awk '{print $2}')"
	_ms="$(awk -v s="${_sec:-0}" 'BEGIN { printf "%d", (s + 0) * 1000 }')"
	case "$_ms" in ''|*[!0-9]*) _ms=0 ;; esac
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
		run_tmo 20 "$WATCHDOG_SCRIPT" --dry-run </dev/null >/dev/null 2>&1 1000>&-
		_rc=$?
		_st="null"
		if [ -r "$WATCH_DRY_STATE" ]; then
			_cand="$(cat "$WATCH_DRY_STATE" 2>/dev/null || true)"
			printf '%s' "$_cand" | jq -e 'type == "object" and (.ts != null)' >/dev/null 2>&1 && _st="$_cand"
		fi
	else
		run_tmo 25 "$WATCHDOG_SCRIPT" </dev/null >/dev/null 2>&1 1000>&-
		_rc=$?
		_st="null"
		if [ -r "$WATCH_STATE" ]; then
			_cand="$(cat "$WATCH_STATE" 2>/dev/null || true)"
			printf '%s' "$_cand" | jq -e 'type == "object" and (.ts != null)' >/dev/null 2>&1 && _st="$_cand"
		fi
	fi
	jq -cn --argjson rc "$_rc" --argjson state "$_st" \
		'{ok: ($rc == 0), exit_code: $rc, state: $state, message: (if $rc == 0 then "Watchdog 自检全部健康" else "Watchdog 自检发现异常，请查看日志" end)}'
}
