#!/bin/sh
# doctor.sh — 一键全链路体检（Home Net Doctor 面板化，8 项并行只读探测）
# POSIX /bin/sh 兼容 OpenWrt 25.12；零明文密钥、零个人域名或 MAC 硬编码

doctor_item_json() {
	_id="$1"
	_title="$2"
	_status="$3"
	_lat="$4"
	_detail="$5"
	_hint="$6"
	case "$_lat" in ''|*[!0-9]*) _lat=0 ;; esac
	_detail="$(printf '%s' "$_detail" | redact_stream)"
	_hint="$(printf '%s' "$_hint" | redact_stream)"
	jq -cn \
		--arg id "$_id" \
		--arg title "$_title" \
		--arg status "$_status" \
		--argjson latency_ms "$_lat" \
		--arg detail "$_detail" \
		--arg hint "$_hint" \
		'{id:$id, title:$title, status:$status, latency_ms:$latency_ms, detail:$detail, hint:$hint}'
}

doctor_elapsed_ms() {
	_start="$1"
	_end="$(now_ms)"
	_diff=$((_end - _start))
	[ "$_diff" -lt 0 ] && _diff=0
	printf '%d' "$_diff"
}

# 从本地 cloudflared/config.yml 动态发现 API 公网域名（优先匹配指向 Magpie 网关端口或含 api 的条目）
doctor_discover_cf_api_host() {
	_gw_port="${1:-3425}"
	[ -r "$CF_CONF" ] || return 0
	awk -v gp="$_gw_port" '
		/^[[:space:]]*-[[:space:]]*hostname:/ {
			h = $0
			sub(/.*hostname:[[:space:]]*/, "", h)
			sub(/[[:space:]]*#.*/, "", h)
			gsub(/["'\''\r\t ]/, "", h)
			if (h ~ /^\*/) h = ""
			cur_h = h
			next
		}
		/^[[:space:]]*service:/ && cur_h != "" {
			s = $0
			sub(/.*service:[[:space:]]*/, "", s)
			sub(/[[:space:]]*#.*/, "", s)
			gsub(/["'\''\r\t ]/, "", s)
			if (index(s, ":" gp) > 0 && best_port == "") best_port = cur_h
			if (cur_h ~ /api/ && best_api == "") best_api = cur_h
			if (first_h == "") first_h = cur_h
			cur_h = ""
		}
		END {
			if (best_port != "") print best_port
			else if (best_api != "") print best_api
			else if (first_h != "") print first_h
		}
	' "$CF_CONF" 2>/dev/null
}

# 1. dns_cn: 127.0.0.1:53 解析 www.baidu.com
doctor_check_dns_cn() {
	_t0="$(now_ms)"
	_out="$(run_tmo 3 nslookup -type=A www.baidu.com 127.0.0.1 </dev/null 2>&1)"
	_rc=$?
	_ms="$(doctor_elapsed_ms "$_t0")"
	_ips="$(printf '%s\n' "$_out" | parse_nslookup_ips ipv4 | head -n 3 | tr '\n' ',' | sed 's/,$//')"

	if [ "$_rc" -eq 0 ] && [ -n "$_ips" ]; then
		if [ "$_ms" -gt 300 ]; then
			doctor_item_json "dns_cn" "国内 DNS 解析 (baidu)" "warn" "$_ms" \
				"A 记录: ${_ips}（耗时 ${_ms} ms，偏慢）" \
				"本地 53 解析较慢，建议检查 mosdns 国内上游或缓存命中率"
		else
			doctor_item_json "dns_cn" "国内 DNS 解析 (baidu)" "ok" "$_ms" \
				"A 记录: ${_ips}（127.0.0.1:53）" ""
		fi
	else
		doctor_item_json "dns_cn" "国内 DNS 解析 (baidu)" "fail" "$_ms" \
			"127.0.0.1:53 解析 www.baidu.com 失败（rc=${_rc}）" \
			"请检查 mosdns 进程是否运行及 53 端口监听状态"
	fi
}

# 2. dns_gfw: 127.0.0.1:53 解析 www.google.com（A 正常 + AAAA 空 NOERROR）
doctor_check_dns_gfw() {
	_t0="$(now_ms)"
	_out_a="$(run_tmo 3 nslookup -type=A www.google.com 127.0.0.1 </dev/null 2>&1)"
	_rc_a=$?
	_out_aaaa="$(run_tmo 3 nslookup -type=AAAA www.google.com 127.0.0.1 </dev/null 2>&1)"
	_rc_aaaa=$?
	_ms="$(doctor_elapsed_ms "$_t0")"

	_a_ips="$(printf '%s\n' "$_out_a" | parse_nslookup_ips ipv4 | head -n 2 | tr '\n' ',' | sed 's/,$//')"
	_v6_ips="$(printf '%s\n' "$_out_aaaa" | parse_nslookup_ips ipv6 | head -n 2 | tr '\n' ',' | sed 's/,$//')"

	if [ "$_rc_a" -ne 0 ] || [ -z "$_a_ips" ]; then
		doctor_item_json "dns_gfw" "境外 DNS 与 AAAA 屏蔽" "fail" "$_ms" \
			"www.google.com A 记录解析失败（rc=${_rc_a}）" \
			"请检查 mosdns 境外上游、代理连通性（7890）与 gfw_domains 规则"
		return
	fi

	if [ "$_rc_aaaa" -eq 0 ] && [ -z "$_v6_ips" ]; then
		doctor_item_json "dns_gfw" "境外 DNS 与 AAAA 屏蔽" "ok" "$_ms" \
			"A: ${_a_ips} · AAAA 返回空 NOERROR（屏蔽生效）" ""
	elif [ -n "$_v6_ips" ]; then
		doctor_item_json "dns_gfw" "境外 DNS 与 AAAA 屏蔽" "warn" "$_ms" \
			"A: ${_a_ips} · AAAA 未屏蔽（返回 ${_v6_ips}）" \
			"境外域名返回了 IPv6，透明代理仅接管 IPv4，建议在 Tab 2 确认 AAAA 屏蔽已开启"
	else
		doctor_item_json "dns_gfw" "境外 DNS 与 AAAA 屏蔽" "warn" "$_ms" \
			"A: ${_a_ips} · AAAA 查询异常（rc=${_rc_aaaa}）" \
			"建议在 Tab 2 使用 DNS 拨测确认 www.google.com AAAA 行为"
	fi
}

# 3. dns_bili: B 站 PCDN 黑名单拦截 + bilivideo.com AAAA 屏蔽
doctor_check_dns_bili() {
	_t0="$(now_ms)"
	_pcdn_dom="mcdn.bilivideo.com"
	if [ -r "$MOSDNS_CFG_DIR/blacklist.txt" ]; then
		if ! grep -qx 'mcdn\.bilivideo\.com' "$MOSDNS_CFG_DIR/blacklist.txt" 2>/dev/null; then
			_first_dom="$(awk '!/^[[:space:]]*#/ && /^[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/ { print $1; exit }' "$MOSDNS_CFG_DIR/blacklist.txt" 2>/dev/null)"
			[ -n "$_first_dom" ] && _pcdn_dom="$_first_dom"
		fi
	fi

	_out_blk="$(run_tmo 3 nslookup -type=A "$_pcdn_dom" 127.0.0.1 </dev/null 2>&1)"
	_rc_blk=$?
	_blk_ips="$(printf '%s\n' "$_out_blk" | parse_nslookup_ips ipv4 | grep -v '^0\.0\.0\.0$' | head -n 2 | tr '\n' ',' | sed 's/,$//')"

	_out_v6="$(run_tmo 3 nslookup -type=AAAA bilivideo.com 127.0.0.1 </dev/null 2>&1)"
	_rc_v6=$?
	_v6_ips="$(printf '%s\n' "$_out_v6" | parse_nslookup_ips ipv6 | head -n 2 | tr '\n' ',' | sed 's/,$//')"
	_ms="$(doctor_elapsed_ms "$_t0")"

	_pcdn_blocked=0
	if [ -z "$_blk_ips" ]; then
		if printf '%s' "$_out_blk" | grep -qiE 'NXDOMAIN|REFUSED|0\.0\.0\.0|can'\''t find|Non-authoritative'; then
			_pcdn_blocked=1
		elif [ "$_rc_blk" -ne 0 ] && ! printf '%s' "$_out_blk" | grep -qiE 'timed out|connection refused'; then
			_pcdn_blocked=1
		fi
	fi

	_aaaa_blocked=0
	if [ "$_rc_v6" -eq 0 ] && [ -z "$_v6_ips" ]; then
		_aaaa_blocked=1
	fi

	if printf '%s' "$_out_blk" | grep -qiE 'timed out|connection refused'; then
		doctor_item_json "dns_bili" "B 站 PCDN 与 AAAA 屏蔽" "fail" "$_ms" \
			"本地 53 端口不可达，无法校验 B 站分流规则" \
			"请先检查 mosdns 服务运行状态"
		return
	fi

	if [ "$_pcdn_blocked" -eq 1 ] && [ "$_aaaa_blocked" -eq 1 ]; then
		doctor_item_json "dns_bili" "B 站 PCDN 与 AAAA 屏蔽" "ok" "$_ms" \
			"${_pcdn_dom} 已拦截 · bilivideo.com AAAA 空响应" ""
	elif [ "$_pcdn_blocked" -eq 1 ] && [ "$_aaaa_blocked" -eq 0 ]; then
		doctor_item_json "dns_bili" "B 站 PCDN 与 AAAA 屏蔽" "warn" "$_ms" \
			"${_pcdn_dom} 已拦截 · 但 bilivideo.com AAAA 未屏蔽（${_v6_ips:-rc=${_rc_v6}}）" \
			"建议在 Tab 2 检查 mosdns 配置中的 bilivideo AAAA 屏蔽规则"
	elif [ "$_pcdn_blocked" -eq 0 ] && [ "$_aaaa_blocked" -eq 1 ]; then
		doctor_item_json "dns_bili" "B 站 PCDN 与 AAAA 屏蔽" "warn" "$_ms" \
			"${_pcdn_dom} 未被拦截（返回 ${_blk_ips}）· AAAA 已屏蔽" \
			"建议在 Tab 2 黑名单（blacklist.txt）确认 PCDN 域名列表并重载 mosdns"
	else
		doctor_item_json "dns_bili" "B 站 PCDN 与 AAAA 屏蔽" "fail" "$_ms" \
			"${_pcdn_dom} 未拦截（${_blk_ips:-无}）且 bilivideo.com AAAA 未屏蔽" \
			"请检查 Tab 2 中 blacklist.txt 与 mosdns 配置是否已生效"
	fi
}

# 4. proxy_7890: 经 127.0.0.1:7890 请求 https://www.google.com/generate_204 返回 204
doctor_check_proxy_7890() {
	_t0="$(now_ms)"
	_res="$(run_tmo 5 curl -sS -o /dev/null -w '%{http_code} %{time_total}' \
		--connect-timeout 3 --max-time 4 -x "http://127.0.0.1:7890" \
		"https://www.google.com/generate_204" </dev/null 2>/dev/null || echo "000 0")"
	_ms="$(doctor_elapsed_ms "$_t0")"
	_code="$(printf '%s' "$_res" | awk '{print $1}')"
	_sec="$(printf '%s' "$_res" | awk '{print $2}')"
	_curl_ms="$(awk -v s="${_sec:-0}" 'BEGIN { printf "%d", (s + 0) * 1000 }')"
	[ "${_curl_ms:-0}" -gt 0 ] && _ms="$_curl_ms"

	if [ "$_code" = "204" ]; then
		if [ "$_ms" -gt 1500 ]; then
			doctor_item_json "proxy_7890" "代理出口 7890 (204 探测)" "warn" "$_ms" \
				"HTTP 204（耗时 ${_ms} ms，延迟较高）" \
				"建议前往 Tab 3 测速并切换更低延迟节点"
		else
			doctor_item_json "proxy_7890" "代理出口 7890 (204 探测)" "ok" "$_ms" \
				"经 127.0.0.1:7890 访问 generate_204 返回 HTTP 204" ""
		fi
	else
		doctor_item_json "proxy_7890" "代理出口 7890 (204 探测)" "fail" "$_ms" \
			"经 127.0.0.1:7890 探测失败（HTTP ${_code:-000}）" \
			"请检查 mihomo 服务是否运行、订阅是否过期或切换可用节点"
	fi
}

# 5. tproxy_nft: nft list table ip n1_tproxy 存在且规则行数 > 100
doctor_check_tproxy_nft() {
	_t0="$(now_ms)"
	_tmp="$(mktemp /tmp/n1-doc-nft.XXXXXX 2>/dev/null)" || _tmp=""
	if [ -n "$_tmp" ] && nft list table ip n1_tproxy </dev/null >"$_tmp" 2>/dev/null; then
		_lines="$(wc -l <"$_tmp" | tr -d ' ')"
		_has_tp=0
		grep -q 'tproxy to' "$_tmp" 2>/dev/null && _has_tp=1
		rm -f "$_tmp"
		_ms="$(doctor_elapsed_ms "$_t0")"
		if [ "${_lines:-0}" -gt 100 ] && [ "$_has_tp" -eq 1 ]; then
			doctor_item_json "tproxy_nft" "透明代理 nftables 规则表" "ok" "$_ms" \
				"ip n1_tproxy 表已加载（${_lines} 行规则/集合条目，含 tproxy 转发规则）" ""
		elif [ "${_lines:-0}" -le 100 ]; then
			doctor_item_json "tproxy_nft" "透明代理 nftables 规则表" "warn" "$_ms" \
				"ip n1_tproxy 表已存在，但规则条目仅 ${_lines} 行（低于 100）" \
				"国内直连 IP 集合（china_ip_list.txt）可能缺失，建议触发一次规则更新并重载 n1-tproxy"
		else
			doctor_item_json "tproxy_nft" "透明代理 nftables 规则表" "warn" "$_ms" \
				"ip n1_tproxy 表存在（${_lines} 行），但未检测到 tproxy 转发动作" \
				"请前往 Tab 3 检查 n1-tproxy 配置并重新应用"
		fi
	else
		[ -n "$_tmp" ] && rm -f "$_tmp"
		_ms="$(doctor_elapsed_ms "$_t0")"
		doctor_item_json "tproxy_nft" "透明代理 nftables 规则表" "fail" "$_ms" \
			"未检测到 nftables 表 ip n1_tproxy" \
			"请前往 Tab 1 或 Tab 3 启动 n1-tproxy 服务"
	fi
}

# 6. cf_tunnel: cloudflared 在线 + 4 条连接 Registered + 动态发现公网域名校验鉴权
doctor_check_cf_tunnel() {
	_t0="$(now_ms)"
	_cf_pid="$(pid_of cloudflared)"
	_cf_ha=0
	if [ -n "$_cf_pid" ]; then
		_cf_m="$(run_tmo 2 curl -fsS --connect-timeout 1 --max-time 2 http://127.0.0.1:20241/metrics </dev/null 2>/dev/null || true)"
		if [ -n "$_cf_m" ]; then
			_cf_ha="$(printf '%s\n' "$_cf_m" | awk '/^cloudflared_tunnel_ha_connections[[:space:]]/ {printf "%d", $2; found=1} END {if (!found) print 0}')"
		fi
	fi

	_gw_port="$(read_kv_conf "$MAGPIE_DIR/config/env.conf" MG_GW_PORT 3425)"
	valid_port "$_gw_port" || _gw_port=3425
	_cf_host="$(doctor_discover_cf_api_host "$_gw_port")"

	if [ -z "$_cf_pid" ]; then
		_ms="$(doctor_elapsed_ms "$_t0")"
		doctor_item_json "cf_tunnel" "Cloudflare Tunnel 与公网鉴权" "fail" "$_ms" \
			"cloudflared 进程未运行" \
			"请前往 Tab 1 或 Tab 5 启动 cloudflared 服务"
		return
	fi

	if [ -z "$_cf_host" ]; then
		_ms="$(doctor_elapsed_ms "$_t0")"
		if [ "${_cf_ha:-0}" -ge 4 ]; then
			doctor_item_json "cf_tunnel" "Cloudflare Tunnel 与公网鉴权" "ok" "$_ms" \
				"在线（${_cf_ha}/4 连接 Registered）· 未在本地 config.yml 发现公网域名，已跳过外网探测" ""
		elif [ "${_cf_ha:-0}" -gt 0 ]; then
			doctor_item_json "cf_tunnel" "Cloudflare Tunnel 与公网鉴权" "warn" "$_ms" \
				"隧道降级（${_cf_ha}/4 连接 Registered）· 本地未配置 Ingress 域名" \
				"连接数未满 4 条，可观察 cloudflared 日志确认链路抖动情况"
		else
			doctor_item_json "cf_tunnel" "Cloudflare Tunnel 与公网鉴权" "warn" "$_ms" \
				"进程在线但 HA 连接 0/4（可能未开启 127.0.0.1:20241 metrics）" \
				"请在 Tab 5 核查隧道状态与 cloudflared 日志"
		fi
		return
	fi

	_http_code="$(run_tmo 5 curl -sS -o /dev/null -w '%{http_code}' \
		--connect-timeout 3 --max-time 4 "https://${_cf_host}/v1/models" </dev/null 2>/dev/null || echo "000")"
	_ms="$(doctor_elapsed_ms "$_t0")"

	if [ "${_cf_ha:-0}" -ge 4 ] && [ "$_http_code" = "401" ]; then
		doctor_item_json "cf_tunnel" "Cloudflare Tunnel 与公网鉴权" "ok" "$_ms" \
			"在线（${_cf_ha}/4 连接 Registered）· https://${_cf_host}/v1/models 无 Key 返回 401" ""
	elif [ "$_http_code" = "200" ]; then
		doctor_item_json "cf_tunnel" "Cloudflare Tunnel 与公网鉴权" "warn" "$_ms" \
			"隧道在线（${_cf_ha}/4 HA），但 https://${_cf_host}/v1/models 无 Key 返回 200（请核查鉴权配置！）" \
			"请前往 Tab 4 检查 Magpie 网关 Key 鉴权是否开启"
	elif [ "${_cf_ha:-0}" -gt 0 ] && [ "$_http_code" = "401" ]; then
		doctor_item_json "cf_tunnel" "Cloudflare Tunnel 与公网鉴权" "warn" "$_ms" \
			"隧道降级（${_cf_ha}/4 连接 Registered）· 公网鉴权 401 正常" \
			"连接数未满 4 条，可观察 cloudflared 日志确认链路抖动情况"
	else
		doctor_item_json "cf_tunnel" "Cloudflare Tunnel 与公网鉴权" "fail" "$_ms" \
			"HA 连接 ${_cf_ha}/4 · https://${_cf_host}/v1/models 返回 HTTP ${_http_code}" \
			"请检查 Tab 5 cloudflared 配置、隧道连接状态与公网 DNS 解析"
	fi
}

# 7. magpie_gw: 本机 127.0.0.1:<gw_port>/v1/models 返回 200 与暴露模型数（绝不打印任何 Key）
doctor_check_magpie_gw() {
	_t0="$(now_ms)"
	_gw_port="$(read_kv_conf "$MAGPIE_DIR/config/env.conf" MG_GW_PORT 3425)"
	valid_port "$_gw_port" || _gw_port=3425

	_tmp="$(mktemp /tmp/n1-doc-mg.XXXXXX 2>/dev/null)" || _tmp=""
	_code="000"
	_cnt=0
	if [ -n "$_tmp" ]; then
		_code="$(run_tmo 4 curl -sS --connect-timeout 2 --max-time 3 -o "$_tmp" -w '%{http_code}' \
			"http://127.0.0.1:${_gw_port}/v1/models" </dev/null 2>/dev/null || echo "000")"
		if [ "$_code" = "200" ]; then
			_cnt="$(jq '(.data // []) | length' "$_tmp" 2>/dev/null || echo 0)"
			case "$_cnt" in ''|*[!0-9]*) _cnt=0 ;; esac
		fi
		rm -f "$_tmp"
	fi
	_ms="$(doctor_elapsed_ms "$_t0")"

	if [ "$_code" = "200" ] && [ "${_cnt:-0}" -gt 0 ]; then
		doctor_item_json "magpie_gw" "本机 Magpie 模型网关" "ok" "$_ms" \
			"http://127.0.0.1:${_gw_port}/v1/models 返回 200 · 已暴露 ${_cnt} 个模型" ""
	elif [ "$_code" = "200" ]; then
		doctor_item_json "magpie_gw" "本机 Magpie 模型网关" "warn" "$_ms" \
			"网关返回 200，但当前暴露模型数为 0" \
			"请前往 Tab 4 或 Magpie Web 控制台检查上游 Provider 状态"
	else
		doctor_item_json "magpie_gw" "本机 Magpie 模型网关" "fail" "$_ms" \
			"127.0.0.1:${_gw_port}/v1/models 不可达（HTTP ${_code}）" \
			"请前往 Tab 1 / Tab 4 检查 magpie 服务运行状态与日志"
	fi
}

# 8. tailscale: 在线状态与 Tailscale IP
doctor_check_tailscale() {
	_t0="$(now_ms)"
	if ! command -v tailscale >/dev/null 2>&1; then
		_ms="$(doctor_elapsed_ms "$_t0")"
		doctor_item_json "tailscale" "Tailscale 远程组网" "fail" "$_ms" \
			"未安装 tailscale 命令" \
			"请确认固件已内置 tailscale 软件包"
		return
	fi

	_tmp="$(mktemp /tmp/n1-doc-ts.XXXXXX 2>/dev/null)" || _tmp=""
	_state="unknown"
	_online="false"
	_ip=""
	_peers=0
	if [ -n "$_tmp" ]; then
		run_tmo 4 tailscale status --json </dev/null >"$_tmp" 2>/dev/null || true
		if [ -s "$_tmp" ]; then
			_state="$(jq -r '.BackendState // "unknown"' "$_tmp" 2>/dev/null || echo "unknown")"
			_online="$(jq -r 'if .Self.Online == true then "true" else "false" end' "$_tmp" 2>/dev/null || echo "false")"
			_ip="$(jq -r '(.TailscaleIPs // [])[0] // ""' "$_tmp" 2>/dev/null || echo "")"
			_peers="$(jq -r '(.Peer // {}) | length' "$_tmp" 2>/dev/null || echo 0)"
		fi
		rm -f "$_tmp"
	fi
	_ms="$(doctor_elapsed_ms "$_t0")"

	if [ "$_state" = "Running" ] && [ "$_online" = "true" ] && [ -n "$_ip" ]; then
		doctor_item_json "tailscale" "Tailscale 远程组网" "ok" "$_ms" \
			"在线（Running）· IP: ${_ip} · ${_peers} 个 Peer 节点" ""
	elif [ "$_state" = "Running" ]; then
		doctor_item_json "tailscale" "Tailscale 远程组网" "warn" "$_ms" \
			"状态 Running，但节点离线或未分配 IP（IP: ${_ip:-无}）" \
			"请前往 Tab 5 检查 Tailscale 网络连接与登录状态"
	else
		doctor_item_json "tailscale" "Tailscale 远程组网" "fail" "$_ms" \
			"Tailscale 未在线（状态: ${_state}）" \
			"请前往 Tab 1 / Tab 5 启动 tailscale 服务并完成节点认证"
	fi
}

cmd_doctor_run() {
	_all_t0="$(now_ms)"
	_dwork="$(mktemp -d /tmp/n1-docrun.XXXXXX 2>/dev/null)" || _dwork="/tmp/n1-docrun.$$"
	mkdir -p "$_dwork" 2>/dev/null || true
	trap 'rm -rf "$_dwork"' EXIT

	# 8 项诊断探测并行执行，总耗时由 ~15-30s 压至 ~2-5s
	doctor_check_dns_cn     </dev/null >"$_dwork/1.json" 2>/dev/null &
	doctor_check_dns_gfw    </dev/null >"$_dwork/2.json" 2>/dev/null &
	doctor_check_dns_bili   </dev/null >"$_dwork/3.json" 2>/dev/null &
	doctor_check_proxy_7890 </dev/null >"$_dwork/4.json" 2>/dev/null &
	doctor_check_tproxy_nft </dev/null >"$_dwork/5.json" 2>/dev/null &
	doctor_check_cf_tunnel  </dev/null >"$_dwork/6.json" 2>/dev/null &
	doctor_check_magpie_gw  </dev/null >"$_dwork/7.json" 2>/dev/null &
	doctor_check_tailscale  </dev/null >"$_dwork/8.json" 2>/dev/null &
	wait

	_dur="$(doctor_elapsed_ms "$_all_t0")"

	_i1="$(safe_json_or "$(cat "$_dwork/1.json" 2>/dev/null || true)" "$(doctor_item_json dns_cn '国内 DNS 解析 (baidu)' fail 0 '探测子进程异常' '请检查系统负载与 mosdns 状态')")"
	_i2="$(safe_json_or "$(cat "$_dwork/2.json" 2>/dev/null || true)" "$(doctor_item_json dns_gfw '境外 DNS 与 AAAA 屏蔽' fail 0 '探测子进程异常' '请检查 mosdns 状态')")"
	_i3="$(safe_json_or "$(cat "$_dwork/3.json" 2>/dev/null || true)" "$(doctor_item_json dns_bili 'B 站 PCDN 与 AAAA 屏蔽' fail 0 '探测子进程异常' '请检查 mosdns 状态')")"
	_i4="$(safe_json_or "$(cat "$_dwork/4.json" 2>/dev/null || true)" "$(doctor_item_json proxy_7890 '代理出口 7890 (204 探测)' fail 0 '探测子进程异常' '请检查 mihomo 状态')")"
	_i5="$(safe_json_or "$(cat "$_dwork/5.json" 2>/dev/null || true)" "$(doctor_item_json tproxy_nft '透明代理 nftables 规则表' fail 0 '探测子进程异常' '请检查 n1-tproxy 状态')")"
	_i6="$(safe_json_or "$(cat "$_dwork/6.json" 2>/dev/null || true)" "$(doctor_item_json cf_tunnel 'Cloudflare Tunnel 与公网鉴权' fail 0 '探测子进程异常' '请检查 cloudflared 状态')")"
	_i7="$(safe_json_or "$(cat "$_dwork/7.json" 2>/dev/null || true)" "$(doctor_item_json magpie_gw '本机 Magpie 模型网关' fail 0 '探测子进程异常' '请检查 magpie 状态')")"
	_i8="$(safe_json_or "$(cat "$_dwork/8.json" 2>/dev/null || true)" "$(doctor_item_json tailscale 'Tailscale 远程组网' fail 0 '探测子进程异常' '请检查 tailscale 状态')")"

	printf '%s\n%s\n%s\n%s\n%s\n%s\n%s\n%s\n' \
		"$_i1" "$_i2" "$_i3" "$_i4" "$_i5" "$_i6" "$_i7" "$_i8" | \
	jq -cs \
		--arg ts "$(date '+%Y-%m-%dT%H:%M:%S%z')" \
		--argjson duration_ms "${_dur:-0}" \
		'
		. as $items |
		([$items[] | select(.status == "ok")] | length) as $ok_cnt |
		([$items[] | select(.status == "warn")] | length) as $warn_cnt |
		([$items[] | select(.status == "fail")] | length) as $fail_cnt |
		(if $fail_cnt > 0 then "fail" elif $warn_cnt > 0 then "warn" else "ok" end) as $overall |
		{
			ok: true,
			ts: $ts,
			duration_ms: $duration_ms,
			summary: {
				total: ($items | length),
				ok: $ok_cnt,
				warn: $warn_cnt,
				fail: $fail_cnt,
				overall: $overall
			},
			items: $items
		}'
}
