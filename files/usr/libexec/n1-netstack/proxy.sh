#!/bin/sh
# proxy.sh — Tab 3 代理与透明转发 (mihomo & n1-tproxy) 读取、切换、测速与 4 步事务保存
# 安全约束：.api-secret 与 .sub-url 仅在本机后端读取，绝不回显给前端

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

read_tproxy_conf_json() {
	_pre_nft="${1:-}"
	if [ -n "$_pre_nft" ]; then
		_nft_active="$_pre_nft"
	else
		if nft_table_exists ip n1_tproxy; then _nft_active=true; else _nft_active=false; fi
	fi
	_enabled="$_nft_active"
	_mode="blacklist"
	_b_ips=""
	_b_macs=""
	_w_ips=""
	_w_macs=""
	_cidrs=""

	if [ -r "$TPROXY_CONF" ]; then
		# shellcheck disable=SC1090
		. "$TPROXY_CONF" 2>/dev/null || true
		[ "${TPROXY_ENABLED:-}" = "0" ] && _enabled=false
		[ "${TPROXY_ENABLED:-}" = "1" ] && _enabled=true
		[ -n "${TPROXY_MODE:-}" ] && _mode="$TPROXY_MODE"
		_b_ips="${TPROXY_BYPASS_IPS:-}"
		_b_macs="${TPROXY_BYPASS_MACS:-}"
		_w_ips="${TPROXY_WHITELIST_IPS:-}"
		_w_macs="${TPROXY_WHITELIST_MACS:-}"
		_cidrs="${TPROXY_CUSTOM_DIRECT_CIDRS:-}"
	fi

	_cn_cnt="$(cached_file_lines china-ip "$MOSDNS_RULES_DIR/china_ip_list.txt")"

	printf '{"enabled":%s,"nft_active":%s,"mode":"%s","bypass_ips":%s,"bypass_macs":%s,"whitelist_ips":%s,"whitelist_macs":%s,"custom_direct_cidrs":%s,"china_ip_count":%d}\n' \
		"$_enabled" "$_nft_active" "$(jstr "$_mode")" \
		"$(csv_to_json_array "$_b_ips")" \
		"$(csv_to_json_array "$_b_macs")" \
		"$(csv_to_json_array "$_w_ips")" \
		"$(csv_to_json_array "$_w_macs")" \
		"$(csv_to_json_array "$_cidrs")" \
		"${_cn_cnt:-0}"
}

header_val() {
	_key="$1"
	_def="$2"
	[ -r "$MIHOMO_HEADER" ] || { printf '%s' "$_def"; return; }
	_v="$(awk -v k="$_key" '$1 == k ":" { $1=""; sub(/^[[:space:]]+/, ""); gsub(/["'\''\r]/, ""); print; exit }' "$MIHOMO_HEADER" 2>/dev/null)"
	if [ -n "$_v" ]; then printf '%s' "$_v"; else printf '%s' "$_def"; fi
}

cmd_proxy_info() {
	_px_work="$(mktemp -d /tmp/n1-px.XXXXXX 2>/dev/null)" || _px_work="/tmp/n1-px.$$"
	mkdir -p "$_px_work" 2>/dev/null || true
	trap 'rm -rf "$_px_work"' EXIT

	_mh_pid="$(pid_of mihomo)"
	_mh_rss="$(rss_of_pid "$_mh_pid")"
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
		_hdr="$(sed 's/^secret:.*/secret: "__API_SECRET__"/' "$MIHOMO_HEADER" 2>/dev/null)"
	fi

	_tp_json="$(read_tproxy_conf_json "$_tp_run")"

	wait

	if [ "$_mh_run" = "true" ]; then
		_mh_ports="$(ports_to_json_array "$(cat "$_px_work/ports.txt" 2>/dev/null)")"
	else
		_mh_ports="[]"
	fi

	# 仅在 mihomo 运行时解析 9095 API，停服立即跳过并回退 header.yaml
	_mh_cfg=""
	_groups='[]'
	if [ "$_mh_run" = "true" ]; then
		if [ -s "$_px_work/configs.json" ]; then
			_mh_cfg="$(jq -ce 'if .mode then {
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
			_groups="$(jq -c '
				if .proxies then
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
					] | sort_by(if .name == "GLOBAL" then "zzz" else .name end)
				else [] end
			' "$_px_work/proxies.json" 2>/dev/null || echo '[]')"
		fi
	fi

	if [ -z "$_mh_cfg" ]; then
		_mp="$(header_val mixed-port 7890)"
		_tp="$(header_val tproxy-port 7893)"
		_al="$(header_val allow-lan true)"
		_md="$(header_val mode rule)"
		_v6="$(header_val ipv6 false)"
		_ll="$(header_val log-level warning)"
		case "$_mp" in ''|*[!0-9]*) _mp=7890 ;; esac
		case "$_tp" in ''|*[!0-9]*) _tp=7893 ;; esac
		case "$_al" in true|false) ;; *) _al=true ;; esac
		case "$_v6" in true|false) ;; *) _v6=false ;; esac
		_mh_cfg="$(printf '{"mixed_port":%d,"tproxy_port":%d,"allow_lan":%s,"mode":"%s","ipv6":%s,"log_level":"%s","api_reachable":false}\n' \
			"$_mp" "$_tp" "$_al" "$(jstr "$_md")" "$_v6" "$(jstr "$_ll")")"
	fi

	jq -cn \
		--argjson mh_run "$_mh_run" \
		--argjson mh_en "$_mh_en" \
		--argjson mh_pid "$_mh_pid_json" \
		--argjson mh_rss "${_mh_rss:-0}" \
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
				"n1-tproxy": { running: $tp_run, enabled: $tp_en, pid: null, rss_kb: 0, ports: (if $tp_run then ["7893(nft)"] else [] end) }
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

cmd_proxy_save_sub() {
	_in="$(read_payload_to_file "$@")" || { json_err "无法读取请求数据"; exit 1; }
	trap 'rm -f "$_in"' EXIT

	if ! jq -e 'type == "object"' "$_in" >/dev/null 2>&1; then
		json_err "JSON 格式无效"
		exit 1
	fi

	_url="$(jq -r '.sub_url // ""' "$_in" | tr -d '\r\n')"
	_run="$(jq -r '.run_update // false' "$_in")"

	case "$_url" in
	http://*|https://*) ;;
	*) json_err "订阅 URL 必须以 http:// 或 https:// 开头"; exit 1 ;;
	esac
	if printf '%s' "$_url" | grep -q '[[:space:]]'; then
		json_err "订阅 URL 不能包含空白字符"
		exit 1
	fi

	_tmp="$(mktemp /tmp/n1-sub.XXXXXX 2>/dev/null)" || { json_err "无法创建临时文件"; exit 1; }
	chmod 600 "$_tmp"
	printf '%s\n' "$_url" >"$_tmp"
	if ! atomic_replace_with_bak "$_tmp" "$MIHOMO_SUB_FILE" 600; then
		rm -f "$_tmp"
		json_err "保存订阅地址失败"
		exit 1
	fi
	rm -f "$_tmp"

	if [ "$_run" = "true" ] && [ -x "$UPDATE_RULES_SCRIPT" ]; then
		_out="$(run_tmo 60 "$UPDATE_RULES_SCRIPT" --sub-only 2>&1)"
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
	_out="$(run_tmo 60 "$UPDATE_RULES_SCRIPT" --sub-only 2>&1)"
	_rc=$?
	_safe="$(printf '%s' "$_out" | tail -n 25 | redact_stream)"
	jq -cn --argjson ok "$([ "$_rc" -eq 0 ] && echo true || echo false)" \
		--arg msg "$([ "$_rc" -eq 0 ] && echo "订阅拉取校验通过并已热重载" || echo "订阅拉取失败，原有配置未受影响")" \
		--arg log "$_safe" \
		'{ok:$ok, message:$msg, log_tail:$log}'
}

# 用候选 header.yaml 拼装完整 config.yaml，运行 mihomo -t 严格校验并 4 步事务生效
mihomo_apply_header_tx() {
	_cand_hdr_raw="$1"
	_work="$2"
	_sec="$(read_mihomo_secret)"

	# 把 __API_SECRET__ 或缺失的 secret 同步为本机真实密钥
	if [ -n "$_sec" ]; then
		awk -v sec="$_sec" '
			/^secret:/ { print "secret: \"" sec "\""; found=1; next }
			/^external-controller:/ {
				print $0
				if (!found) { print "secret: \"" sec "\""; found=1 }
				next
			}
			{ print }
			END { if (!found) print "secret: \"" sec "\"" }
		' "$_cand_hdr_raw" >"$_work/header.yaml"
	else
		cp "$_cand_hdr_raw" "$_work/header.yaml"
	fi
	chmod 600 "$_work/header.yaml"

	# 拼装完整 candidate config.yaml（保留现有 proxies / proxy-groups / rules）
	mkdir -p "$_work/check"
	cp "$_work/header.yaml" "$_work/check/config.yaml"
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

	# 第 3 步：保留 .bak 并原子替换 header.yaml 与 config.yaml
	atomic_replace_with_bak "$_work/header.yaml" "$MIHOMO_HEADER" 600 || { json_err "写入 header.yaml 失败"; return 1; }
	if ! atomic_replace_with_bak "$_work/check/config.yaml" "$MIHOMO_CONF" 600; then
		rollback_from_bak "$MIHOMO_HEADER" || true
		json_err "写入 config.yaml 失败"
		return 1
	fi

	# 第 4 步：热重载（若端口变化则平滑重启）并探活 9095
	_code="$(mihomo_api_code PUT "/configs?force=true" "{\"path\":\"${MIHOMO_CONF}\"}")"
	if [ "$_code" != "204" ] && [ "$_code" != "200" ]; then
		/etc/init.d/mihomo restart >/dev/null 2>&1 || true
	fi
	sleep 2
	_probe="$(mihomo_api_code GET "/version")"
	if [ "$_probe" = "200" ] || [ "$_probe" = "401" ]; then
		jq -cn '{ok:true, message:"mihomo 配置已通过 mihomo -t 校验并生效"}'
		return 0
	fi

	# 失败自动回滚
	rollback_from_bak "$MIHOMO_HEADER" || true
	rollback_from_bak "$MIHOMO_CONF" || true
	/etc/init.d/mihomo restart >/dev/null 2>&1 || true
	sleep 2
	jq -cn '{ok:false, rolled_back:true, message:"mihomo 重载后探活失败，已自动回滚至上一版本"}'
	return 1
}

cmd_proxy_save_mihomo() {
	_in="$(read_payload_to_file "$@")" || { json_err "无法读取配置数据"; exit 1; }
	_work="$(mktemp -d /tmp/n1-mhsave.XXXXXX 2>/dev/null)" || { rm -f "$_in"; json_err "无法创建临时目录"; exit 1; }
	trap 'rm -f "$_in"; rm -rf "$_work"' EXIT

	if ! jq -e 'type == "object"' "$_in" >/dev/null 2>&1; then
		json_err "JSON 格式无效"
		exit 1
	fi

	_mp="$(jq -r '.mixed_port // 7890' "$_in")"
	_tp="$(jq -r '.tproxy_port // 7893' "$_in")"
	_al="$(jq -r 'if .allow_lan == false then "false" else "true" end' "$_in")"
	_md="$(jq -r '.mode // "rule"' "$_in")"
	_v6="$(jq -r 'if .ipv6 == true then "true" else "false" end' "$_in")"
	_ll="$(jq -r '.log_level // "warning"' "$_in")"

	for _p in "$_mp" "$_tp"; do
		case "$_p" in ''|*[!0-9]*) json_err "端口必须为整数"; exit 1 ;; esac
		if [ "$_p" -lt 1024 ] || [ "$_p" -gt 65535 ]; then
			json_err "端口须在 1024 ~ 65535 之间"
			exit 1
		fi
	done
	case "$_md" in rule|global|direct) ;; *) json_err "运行模式仅支持 rule/global/direct"; exit 1 ;; esac
	case "$_ll" in silent|error|warning|info|debug) ;; *) json_err "日志级别无效"; exit 1 ;; esac

	if [ ! -r "$MIHOMO_HEADER" ]; then
		json_err "header.yaml 不存在"
		exit 1
	fi

	awk -v mp="$_mp" -v tp="$_tp" -v al="$_al" -v md="$_md" -v v6="$_v6" -v ll="$_ll" '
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

cmd_proxy_save_header() {
	_in="$(read_payload_to_file "$@")" || { json_err "无法读取 header.yaml 数据"; exit 1; }
	_work="$(mktemp -d /tmp/n1-mhhdr.XXXXXX 2>/dev/null)" || { rm -f "$_in"; json_err "无法创建临时目录"; exit 1; }
	trap 'rm -f "$_in"; rm -rf "$_work"' EXIT

	if jq -e 'type == "object" and (.content | type == "string")' "$_in" >/dev/null 2>&1; then
		jq -r '.content' "$_in" | tr -d '\r' >"$_work/hdr.raw"
	else
		tr -d '\r' <"$_in" >"$_work/hdr.raw"
	fi

	if [ ! -s "$_work/hdr.raw" ]; then
		json_err "header.yaml 内容为空"
		exit 1
	fi

	mihomo_apply_header_tx "$_work/hdr.raw" "$_work"
}

cmd_proxy_select() {
	_in="$(read_payload_to_file "$@")" || { json_err "无法读取切换参数"; exit 1; }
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

cmd_proxy_delay() {
	_in="$(read_payload_to_file "$@")" || { json_err "无法读取测速参数"; exit 1; }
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
		if printf '%s' "$_res" | jq -e '.delay' >/dev/null 2>&1; then
			_d="$(printf '%s' "$_res" | jq '.delay')"
			jq -cn --arg n "$_name" --argjson d "$_d" '{ok:true, delays:{($n):$d}, message:"测延迟完成"}'
		else
			jq -cn --arg n "$_name" '{ok:false, delays:{($n):0}, message:"节点测延迟超时或失败"}'
		fi
	else
		_res="$(mihomo_api GET "/group/${_enc}/delay?${_qs}" "" 7)"
		if printf '%s' "$_res" | jq -e 'type == "object"' >/dev/null 2>&1; then
			jq -cn --argjson delays "$_res" '{ok:true, delays:$delays, message:"策略组延迟测试完成"}'
		else
			json_err "策略组延迟测试失败"
			exit 1
		fi
	fi
}

# 生成支持 tproxy.conf 的 setup-tproxy.sh 与候选 nftables 文件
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

DEVICE_NAMES_CONF="$CONFIG_DIR/device-names.conf"

proxy_valid_ipv4() {
	_ip="$1"
	printf '%s' "$_ip" | grep -qE '^([0-9]{1,3}\.){3}[0-9]{1,3}$' || return 1
	awk -v ip="$_ip" 'BEGIN {
		n = split(ip, a, ".")
		if (n != 4) exit 1
		for (i = 1; i <= 4; i++) {
			if (a[i] + 0 < 0 || a[i] + 0 > 255) exit 1
		}
		if (ip == "0.0.0.0" || ip == "255.255.255.255") exit 1
		exit 0
	}'
}

proxy_valid_mac() {
	printf '%s' "$1" | grep -qE '^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$'
}

proxy_valid_remark() {
	_nm="$1"
	# 允许空字符串（表示清空备注）
	[ -z "$_nm" ] && return 0
	_len="$(printf '%s' "$_nm" | wc -c | tr -d ' ')"
	[ "$_len" -le 96 ] || return 1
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
	printf '%s\n' "$_csv" | tr ', ' '\n' | awk -v rm="$_item" '
		$0 != "" && $0 != rm && !seen[$0]++ {
			out = (out == "" ? $0 : out "," $0)
		}
		END { printf "%s", out }
	'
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
	case "$_tport" in ''|*[!0-9]*) _tport=7893 ;; esac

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

	# 第 4 步：应用并验证，失败自动回滚
	if [ "$_enabled" = "0" ]; then
		/etc/init.d/n1-tproxy stop >/dev/null 2>&1 || true
		jq -cn '{ok:true, message:"透明转发已关闭并已保存配置"}'
		return 0
	fi

	if /etc/init.d/n1-tproxy restart >/dev/null 2>&1 && nft_table_exists ip n1_tproxy; then
		jq -cn --arg msg "$_ok_msg" '{ok:true, message:$msg}'
		return 0
	fi

	rollback_from_bak "$TPROXY_CONF" || true
	rollback_from_bak "$TPROXY_SCRIPT" || true
	/etc/init.d/n1-tproxy restart >/dev/null 2>&1 || true
	jq -cn '{ok:false, rolled_back:true, message:"n1-tproxy 应用失败，已自动回滚至上一版本"}'
	return 1
}

cmd_proxy_save_tproxy() {
	_in="$(read_payload_to_file "$@")" || { json_err "无法读取 TPROXY 配置"; exit 1; }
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

	# 逐项校验 IPv4 / MAC / CIDR
	for _x in $(printf '%s,%s' "$_b_ips" "$_w_ips" | tr ',' ' '); do
		[ -n "$_x" ] || continue
		proxy_valid_ipv4 "$_x" || { json_err "设备 IP 格式无效: $_x"; exit 2; }
	done
	for _x in $(printf '%s,%s' "$_b_macs" "$_w_macs" | tr ',' ' '); do
		[ -n "$_x" ] || continue
		proxy_valid_mac "$_x" || { json_err "设备 MAC 格式无效: $_x"; exit 2; }
	done
	for _x in $(printf '%s' "$_cidrs" | tr ',' ' '); do
		[ -n "$_x" ] || continue
		printf '%s' "$_x" | grep -qE '^([0-9]{1,3}\.){3}[0-9]{1,3}(/[0-9]{1,2})?$' || { json_err "直连 CIDR 格式无效: $_x"; exit 2; }
	done

	apply_tproxy_tx "$_work" "$_enabled" "$_mode" "$_b_ips" "$_b_macs" "$_w_ips" "$_w_macs" "$_cidrs" "TPROXY 规则已通过 nft -c 预检并生效" || exit 1
}

# 读取局域网设备列表（ip neigh br-lan + /etc/hosts + device-names.conf + tproxy 分流状态）
cmd_proxy_devices() {
	if nft_table_exists ip n1_tproxy; then _nft_active=true; else _nft_active=false; fi
	_enabled="$_nft_active"
	_mode="blacklist"
	_b_ips=""
	_b_macs=""
	_w_ips=""
	_w_macs=""

	if [ -r "$TPROXY_CONF" ]; then
		# shellcheck disable=SC1090
		. "$TPROXY_CONF" 2>/dev/null || true
		[ "${TPROXY_ENABLED:-}" = "0" ] && _enabled=false
		[ "${TPROXY_ENABLED:-}" = "1" ] && _enabled=true
		[ -n "${TPROXY_MODE:-}" ] && _mode="$TPROXY_MODE"
		_b_ips="$(printf '%s' "${TPROXY_BYPASS_IPS:-}" | tr ' ' ',')"
		_b_macs="$(printf '%s' "${TPROXY_BYPASS_MACS:-}" | tr 'A-F ' 'a-f,')"
		_w_ips="$(printf '%s' "${TPROXY_WHITELIST_IPS:-}" | tr ' ' ',')"
		_w_macs="$(printf '%s' "${TPROXY_WHITELIST_MACS:-}" | tr 'A-F ' 'a-f,')"
	fi

	_hosts_json='{}'
	if [ -r /etc/hosts ]; then
		_hosts_json="$(awk '
			/^[[:space:]]*#/ || NF < 2 { next }
			$1 ~ /^192\.168\.5\.[0-9]+$/ {
				if (!seen[$1]++) {
					k = $1; v = $2
					gsub(/\\/, "\\\\", v); gsub(/"/, "\\\"", v)
					out = (out == "" ? "" : out ",") "\"" k "\":\"" v "\""
				}
			}
			END { printf "{%s}\n", out }
		' /etc/hosts 2>/dev/null || echo '{}')"
	fi

	_names_json='{}'
	if [ -r "$DEVICE_NAMES_CONF" ]; then
		_names_json="$(awk -F '\t' '
			NF >= 2 && $1 != "" {
				k = tolower($1); v = $2
				gsub(/\r/, "", v)
				if (v != "") {
					gsub(/\\/, "\\\\", k); gsub(/"/, "\\\"", k)
					gsub(/\\/, "\\\\", v); gsub(/"/, "\\\"", v)
					map[k] = v
				}
			}
			END {
				printf "{"
				first = 1
				for (k in map) {
					printf "%s\"%s\":\"%s\"", (first ? "" : ","), k, map[k]
					first = 0
				}
				printf "}\n"
			}
		' "$DEVICE_NAMES_CONF" 2>/dev/null || echo '{}')"
	fi

	_devs_json="$(ip neigh show dev br-lan 2>/dev/null | awk '
		$1 ~ /^192\.168\.5\.([1-9]|[1-9][0-9]|1[0-9]{2}|2[0-4][0-9]|25[0-4])$/ &&
		$2 == "lladdr" &&
		$3 ~ /^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$/ {
			st = $NF
			if (st == "FAILED" || st == "INCOMPLETE") next
			if (!seen[$1]++) {
				split($1, o, ".")
				printf "%03d\t%s\t%s\t%s\n", o[4] + 0, $1, tolower($3), st
			}
		}
	' | sort -n -k1,1 | jq -Rn \
		--arg mode "$_mode" \
		--argjson hosts "$_hosts_json" \
		--argjson names "$_names_json" \
		--argjson b_ips "$(csv_to_json_array "$_b_ips")" \
		--argjson b_macs "$(csv_to_json_array "$_b_macs")" \
		--argjson w_ips "$(csv_to_json_array "$_w_ips")" \
		--argjson w_macs "$(csv_to_json_array "$_w_macs")" \
		'
		[
			inputs | split("\t") | select(length >= 4) |
			.[1] as $ip | .[2] as $mac | .[3] as $state |
			($hosts[$ip] // "") as $hostname |
			($names[$mac] // $names[$ip] // "") as $remark |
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
				remark: $remark,
				display_name: (if $remark != "" then $remark elif $hostname != "" then $hostname else "" end),
				proxied: $st.proxied,
				bypassed: ($st.proxied | not),
				rule_source: $st.src
			}
		]
		' 2>/dev/null || echo '[]')"

	jq -cn \
		--arg mode "$_mode" \
		--argjson enabled "$_enabled" \
		--argjson nft_active "$_nft_active" \
		--argjson devices "$_devs_json" \
		'{
			ok: true,
			mode: $mode,
			tproxy_enabled: $enabled,
			nft_active: $nft_active,
			count: ($devices | length),
			devices: $devices
		}'
}

# 一键切换指定设备的透明代理分流状态（严格走 4 步事务）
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
		proxy_valid_mac "$_mac" || { json_err "设备 MAC 格式无效: $_mac"; exit 2; }
	fi
	case "$_proxied" in
	true|false) ;;
	*) json_err "分流状态参数 proxied 必须为 true 或 false"; exit 2 ;;
	esac

	# 读取当前 tproxy.conf（若不存在则继承现网状态默认 blacklist）
	_enabled="1"
	nft_table_exists ip n1_tproxy || _enabled="0"
	_mode="blacklist"
	_b_ips=""
	_b_macs=""
	_w_ips=""
	_w_macs=""
	_cidrs=""
	if [ -r "$TPROXY_CONF" ]; then
		# shellcheck disable=SC1090
		. "$TPROXY_CONF" 2>/dev/null || true
		[ "${TPROXY_ENABLED:-}" = "0" ] && _enabled="0"
		[ "${TPROXY_ENABLED:-}" = "1" ] && _enabled="1"
		[ -n "${TPROXY_MODE:-}" ] && _mode="$TPROXY_MODE"
		_b_ips="$(printf '%s' "${TPROXY_BYPASS_IPS:-}" | tr ' ' ',')"
		_b_macs="$(printf '%s' "${TPROXY_BYPASS_MACS:-}" | tr 'A-F ' 'a-f,')"
		_w_ips="$(printf '%s' "${TPROXY_WHITELIST_IPS:-}" | tr ' ' ',')"
		_w_macs="$(printf '%s' "${TPROXY_WHITELIST_MACS:-}" | tr 'A-F ' 'a-f,')"
		_cidrs="$(printf '%s' "${TPROXY_CUSTOM_DIRECT_CIDRS:-}" | tr ' ' ',')"
	fi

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

	apply_tproxy_tx "$_work" "$_enabled" "$_mode" "$_b_ips" "$_b_macs" "$_w_ips" "$_w_macs" "$_cidrs" "$_ok_msg" || exit 1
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
		proxy_valid_mac "$_mac" || { json_err "设备 MAC 格式无效: $_mac"; exit 2; }
	fi
	if [ -n "$_ip" ]; then
		proxy_valid_ipv4 "$_ip" || { json_err "设备 IP 格式无效: $_ip"; exit 2; }
	fi
	if ! proxy_valid_remark "$_name"; then
		json_err "备注名包含非法字符或长度超过限制"
		exit 2
	fi

	_key="${_mac:-$_ip}"
	: >"$_work/device-names.conf"
	if [ -r "$DEVICE_NAMES_CONF" ]; then
		awk -F '\t' -v k="$_key" -v ip="$_ip" '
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
		exit 1
	fi

	jq -cn --arg key "$_key" --arg name "$_name" \
		--arg msg "$([ -n "$_name" ] && echo "设备备注已保存" || echo "已清除设备备注")" \
		'{ok:true, key:$key, name:$name, message:$msg}'
}
