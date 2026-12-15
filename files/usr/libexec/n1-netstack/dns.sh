#!/bin/sh
# dns.sh — Tab 2 DNS 与分流 (mosdns) 读取、诊断与 4 步事务保存

CUSTOM_CN_FILE="$MOSDNS_CFG_DIR/custom_cn.txt"
CUSTOM_GFW_FILE="$MOSDNS_CFG_DIR/custom_gfw.txt"
BLACKLIST_FILE="$MOSDNS_CFG_DIR/blacklist.txt"

mosdns_parse_metrics() {
	_running="${1:-true}"
	if [ "$_running" != "true" ]; then
		echo '{"reachable":false,"caches":{}}'
		return
	fi
	_tmp="$(mktemp /tmp/n1-metrics.XXXXXX 2>/dev/null)" || { echo '{"reachable":false,"caches":{}}'; return; }
	if ! run_tmo 2 curl -fsS --connect-timeout 1 --max-time 1 http://127.0.0.1:9090/metrics >"$_tmp" 2>/dev/null; then
		rm -f "$_tmp"
		echo '{"reachable":false,"caches":{}}'
		return
	fi
	awk '
		/^mosdns_cache_(hit_total|lazy_hit_total|query_total|size_current)\{tag="[^"]+"\}/ {
			metric = $1
			val = $2 + 0
			tag = metric
			sub(/.*tag="/, "", tag)
			sub(/".*/, "", tag)
			kind = metric
			sub(/^mosdns_cache_/, "", kind)
			sub(/\{.*/, "", kind)
			tags[tag] = 1
			data[tag "," kind] = val
		}
		END {
			printf "{\"reachable\":true,\"caches\":{"
			first = 1
			for (t in tags) {
				if (!first) printf ","
				first = 0
				q = data[t ",query_total"] + 0
				h = data[t ",hit_total"] + 0
				lh = data[t ",lazy_hit_total"] + 0
				sz = data[t ",size_current"] + 0
				rate = (q > 0) ? (h * 100.0 / q) : 0
				printf "\"%s\":{\"query_total\":%d,\"hit_total\":%d,\"lazy_hit_total\":%d,\"size_current\":%d,\"hit_rate\":%.1f}", t, q, h, lh, sz, rate
			}
			printf "}}\n"
		}
	' "$_tmp"
	rm -f "$_tmp"
}

mosdns_rule_files_json() {
	_sig="$(file_sig \
		"$MOSDNS_CFG_DIR/ads.txt" \
		"$MOSDNS_CFG_DIR/china_domain_list.txt" \
		"$MOSDNS_RULES_DIR/china_ip_list.txt" \
		"$MOSDNS_RULES_DIR/gfw_domains.txt" \
		"$BLACKLIST_FILE" \
		"$MOSDNS_CFG_DIR/whitelist.txt")"
	_cf="/tmp/n1-cache-dns-rules.json"
	if [ -r "$_cf" ]; then
		_first="$(head -n 1 "$_cf" 2>/dev/null)"
		if [ "$_first" = "$_sig" ]; then
			_cached="$(tail -n +2 "$_cf" 2>/dev/null)"
			if [ -n "$_cached" ]; then
				printf '%s\n' "$_cached"
				return
			fi
		fi
	fi

	_items=""
	for _spec in \
		"ads.txt|$MOSDNS_CFG_DIR/ads.txt|广告拦截域名集" \
		"china_domain_list.txt|$MOSDNS_CFG_DIR/china_domain_list.txt|国内直连域名集" \
		"china_ip_list.txt|$MOSDNS_RULES_DIR/china_ip_list.txt|国内 IP CIDR 表" \
		"gfw_domains.txt|$MOSDNS_RULES_DIR/gfw_domains.txt|境外代理域名集" \
		"blacklist.txt|$BLACKLIST_FILE|自定义黑名单/PCDN" \
		"whitelist.txt|$MOSDNS_CFG_DIR/whitelist.txt|广告放行白名单"; do
		_name="${_spec%%|*}"
		_rest="${_spec#*|}"
		_path="${_rest%%|*}"
		_desc="${_rest#*|}"
		if [ -f "$_path" ]; then
			_ex=true
			_lines="$(file_lines "$_path")"
			_mtime="$(file_mtime "$_path")"
			_bytes="$(file_bytes "$_path")"
		else
			_ex=false
			_lines=0
			_mtime=""
			_bytes=0
		fi
		_obj="$(printf '{"name":"%s","path":"%s","desc":"%s","exists":%s,"lines":%d,"bytes":%d,"updated_at":"%s"}' \
			"$(jstr "$_name")" "$(jstr "$_path")" "$(jstr "$_desc")" "$_ex" "${_lines:-0}" "${_bytes:-0}" "$(jstr "$_mtime")")"
		if [ -z "$_items" ]; then _items="$_obj"; else _items="${_items},${_obj}"; fi
	done
	_out="[${_items}]"
	printf '%s\n%s\n' "$_sig" "$_out" >"${_cf}.tmp.$$" 2>/dev/null && mv -f "${_cf}.tmp.$$" "$_cf" 2>/dev/null || rm -f "${_cf}.tmp.$$"
	printf '%s\n' "$_out"
}

# 将 mosdns/config.yaml 通过 mosdns config conv 转成 JSON 并提取配置字段
mosdns_yaml_to_json() {
	_in_yaml="$1"
	_out_json="$2"
	[ -x "$MOSDNS_BIN" ] || return 1
	rm -f "$_out_json"
	"$MOSDNS_BIN" config conv -i "$_in_yaml" -o "$_out_json" >/dev/null 2>&1
}

mosdns_extract_config() {
	[ -f "$MOSDNS_CONF" ] || { echo '{}'; return; }
	_sig="$(file_sig "$MOSDNS_CONF")"
	_cf="/tmp/n1-cache-dns-cfg.json"
	if [ -r "$_cf" ]; then
		_first="$(head -n 1 "$_cf" 2>/dev/null)"
		if [ "$_first" = "$_sig" ]; then
			_cached="$(tail -n +2 "$_cf" 2>/dev/null)"
			if [ -n "$_cached" ]; then
				printf '%s\n' "$_cached"
				return
			fi
		fi
	fi

	_work="$(mktemp -d /tmp/n1-mdparse.XXXXXX 2>/dev/null)" || { echo '{}'; return; }
	if mosdns_yaml_to_json "$MOSDNS_CONF" "$_work/cfg.json"; then
		_res="$(jq -c '
			def plugin(t): ((.plugins // []) | map(select(.tag == t)) | .[0]);
			def seq_has_match(t; m1; m2):
				((plugin(t).args // []) | any(
					((.matches // []) | (index(m1) != null) and (index(m2) != null))
					and ((.exec // "") == "reject 0")
				));
			def estgoss_entry:
				((plugin("resolve_cn").args // []) | map(select(
					((.matches // []) | any(. == "qname full:upos-sz-estgoss.bilivideo.com"))
					and ((.exec // "") | startswith("ecs "))
				)) | .[0]);
			{
				listen: (plugin("udp_server").args.listen // "0.0.0.0:53"),
				log_level: (.log.level // "warn"),
				cn_upstreams: [(plugin("remote_cn").args.upstreams // [])[]?.addr | select(. != null)],
				global_upstreams: [(plugin("remote_global").args.upstreams // [])[]?.addr | select(. != null)],
				cache_cn_ttl: (plugin("cache_cn").args.lazy_cache_ttl // 1800),
				cache_global_ttl: (plugin("cache_global").args.lazy_cache_ttl // 86400),
				cache_fallback_ttl: (plugin("cache_fallback").args.lazy_cache_ttl // 1800),
				block_gfw_aaaa: seq_has_match("main"; "qtype 28"; "qname $gfw"),
				block_bilivideo_aaaa: seq_has_match("main"; "qtype 28"; "qname bilivideo.com"),
				estgoss_ecs_enabled: (estgoss_entry != null),
				estgoss_ecs_subnet: (if estgoss_entry != null then (estgoss_entry.exec | ltrimstr("ecs ")) else "120.233.0.0/16" end)
			}
		' "$_work/cfg.json" 2>/dev/null || echo '{}')"
		printf '%s\n%s\n' "$_sig" "$_res" >"${_cf}.tmp.$$" 2>/dev/null && mv -f "${_cf}.tmp.$$" "$_cf" 2>/dev/null || rm -f "${_cf}.tmp.$$"
		printf '%s\n' "$_res"
	else
		echo '{}'
	fi
	rm -rf "$_work"
}

cmd_dns_info() {
	_pid="$(pid_of mosdns)"
	_rss="$(rss_of_pid "$_pid")"
	_en="$(svc_enabled mosdns)"
	if [ -n "$_pid" ]; then
		_run=true
		_ports="$(ports_to_json_array "$(ports_of_pid "$_pid")")"
		_pid_json="$_pid"
	else
		_run=false
		_ports="[]"
		_pid_json="null"
	fi

	_metrics="$(mosdns_parse_metrics "$_run")"
	_rfiles="$(mosdns_rule_files_json)"
	_cfg="$(mosdns_extract_config)"

	_bl=""
	[ -r "$BLACKLIST_FILE" ] && _bl="$(cat "$BLACKLIST_FILE" 2>/dev/null)"
	_ccn=""
	[ -r "$CUSTOM_CN_FILE" ] && _ccn="$(cat "$CUSTOM_CN_FILE" 2>/dev/null)"
	_cgfw=""
	[ -r "$CUSTOM_GFW_FILE" ] && _cgfw="$(cat "$CUSTOM_GFW_FILE" 2>/dev/null)"
	_raw=""
	[ -r "$MOSDNS_CONF" ] && _raw="$(cat "$MOSDNS_CONF" 2>/dev/null)"

	jq -cn \
		--argjson running "$_run" \
		--argjson enabled "$_en" \
		--argjson pid "$_pid_json" \
		--argjson rss "${_rss:-0}" \
		--argjson ports "$_ports" \
		--argjson metrics "$_metrics" \
		--argjson rule_files "$_rfiles" \
		--argjson config "$_cfg" \
		--arg blacklist "$_bl" \
		--arg custom_cn "$_ccn" \
		--arg custom_gfw "$_cgfw" \
		--arg raw_yaml "$_raw" \
		'{
			ok: true,
			service: {
				running: $running,
				enabled: $enabled,
				pid: $pid,
				rss_kb: $rss,
				ports: $ports
			},
			metrics: $metrics,
			rule_files: $rule_files,
			config: $config,
			custom_rules: {
				blacklist: $blacklist,
				custom_cn: $custom_cn,
				custom_gfw: $custom_gfw
			},
			raw_yaml: $raw_yaml
		}'
}

# 验证 mosdns 候选 YAML 文件（必须通过 mosdns config conv 且包含必要插件）
mosdns_validate_yaml() {
	_cand="$1"
	_work="$2"
	rm -f "$_work/val.json" "$_work/val.err"
	if ! "$MOSDNS_BIN" config conv -i "$_cand" -o "$_work/val.json" >"$_work/val.err" 2>&1; then
		cat "$_work/val.err" | tail -n 5 | redact_stream
		return 1
	fi
	if ! jq -e '
		(.plugins | type == "array")
		and ((.plugins | map(.tag) | index("main")) != null)
		and ((.plugins | map(.tag) | index("udp_server")) != null)
		and ((.plugins | map(.tag) | index("tcp_server")) != null)
	' "$_work/val.json" >/dev/null 2>&1; then
		echo "缺少必要插件（main / udp_server / tcp_server）"
		return 1
	fi
	return 0
}

# 重启 mosdns 并探测监听端口存活 + 真实 DNS 解析
mosdns_restart_and_verify() {
	_port="${1:-53}"
	/etc/init.d/mosdns restart >/dev/null 2>&1 || return 1
	_i=0
	while [ "$_i" -lt 6 ]; do
		_i=$((_i + 1))
		sleep 1
		if pidof mosdns >/dev/null 2>&1 && netstat -lnu 2>/dev/null | grep -qE ":${_port}[[:space:]]"; then
			if [ "$_port" = "53" ]; then
				_ans="$(run_tmo 3 nslookup www.baidu.com 127.0.0.1 2>/dev/null | awk -F'Address: ' '/Address/ {a=$2} END {print a}')"
				case "$_ans" in
				""|0.0.0.0|127.0.0.1) ;;
				*) return 0 ;;
				esac
			else
				return 0
			fi
		fi
	done
	return 1
}

# 4 步防改坏事务：校验 -> 备份 .bak + 原子替换 -> 重启探活 -> 失败自动回滚
mosdns_apply_yaml_tx() {
	_cand="$1"
	_work="$2"
	_err="$(mosdns_validate_yaml "$_cand" "$_work")" || {
		json_err "YAML 校验失败: $_err"
		return 1
	}
	_port="$(jq -r '(.plugins[] | select(.tag=="udp_server") | .args.listen // "0.0.0.0:53") | split(":") | .[-1]' "$_work/val.json" 2>/dev/null)"
	case "$_port" in ''|*[!0-9]*) _port=53 ;; esac

	if ! atomic_replace_with_bak "$_cand" "$MOSDNS_CONF" 644; then
		json_err "写入 $MOSDNS_CONF 失败"
		return 1
	fi

	if mosdns_restart_and_verify "$_port"; then
		jq -cn --arg port "$_port" '{ok:true, port:$port, message:"mosdns 配置已校验生效并验证端口存活"}'
		return 0
	fi

	# 失败自动回滚
	rollback_from_bak "$MOSDNS_CONF"
	/etc/init.d/mosdns restart >/dev/null 2>&1 || true
	sleep 2
	jq -cn '{ok:false, rolled_back:true, message:"mosdns 重启后端口或 DNS 探测失败，已自动回滚至上一版本"}'
	return 1
}

cmd_dns_save_config() {
	_in="$(read_payload_to_file "$@")" || { json_err "无法读取配置数据"; exit 1; }
	_work="$(mktemp -d /tmp/n1-mdsave.XXXXXX 2>/dev/null)" || { rm -f "$_in"; json_err "无法创建临时目录"; exit 1; }
	trap 'rm -f "$_in"; rm -rf "$_work"' EXIT

	if ! jq -e 'type == "object"' "$_in" >/dev/null 2>&1; then
		json_err "JSON 格式无效"
		exit 1
	fi

	_listen="$(jq -r '.listen // "0.0.0.0:53"' "$_in")"
	_level="$(jq -r '.log_level // "warn"' "$_in")"
	_ttl_cn="$(jq -r '.cache_cn_ttl // 1800' "$_in")"
	_ttl_gl="$(jq -r '.cache_global_ttl // 86400' "$_in")"
	_ttl_fb="$(jq -r '.cache_fallback_ttl // 1800' "$_in")"
	_ecs_sub="$(jq -r '.estgoss_ecs_subnet // "120.233.0.0/16"' "$_in")"

	# 参数校验
	if ! printf '%s' "$_listen" | grep -qE '^([0-9.]+|\[[0-9a-fA-F:]+\])?:[0-9]{1,5}$'; then
		json_err "监听地址格式无效（示例 0.0.0.0:53）"
		exit 1
	fi
	case "$_level" in
	debug|info|warn|error) ;;
	*) json_err "日志级别无效（仅支持 debug/info/warn/error）"; exit 1 ;;
	esac
	for _t in "$_ttl_cn" "$_ttl_gl" "$_ttl_fb"; do
		case "$_t" in
		''|*[!0-9]*) json_err "缓存 TTL 必须为整数"; exit 1 ;;
		esac
		if [ "$_t" -lt 60 ] || [ "$_t" -gt 604800 ]; then
			json_err "缓存 TTL 须在 60 ~ 604800 秒之间"
			exit 1
		fi
	done
	if ! printf '%s' "$_ecs_sub" | grep -qE '^[0-9]{1,3}(\.[0-9]{1,3}){3}/[0-9]{1,2}$'; then
		json_err "ECS 子网格式无效（示例 120.233.0.0/16）"
		exit 1
	fi
	if ! jq -e '(.cn_upstreams | type == "array" and length >= 1)
		and (.global_upstreams | type == "array" and length >= 1)' "$_in" >/dev/null 2>&1; then
		json_err "国内与境外 DoH/上游地址各至少保留 1 条"
		exit 1
	fi
	for _u in $(jq -r '(.cn_upstreams + .global_upstreams)[]' "$_in" 2>/dev/null); do
		if ! printf '%s' "$_u" | grep -qE '^(https|tls|udp|tcp)://[A-Za-z0-9._:/-]+$'; then
			json_err "DoH/上游地址格式无效: $_u"
			exit 1
		fi
	done

	# 1) 把现有 config.yaml 转为 JSON
	if ! mosdns_yaml_to_json "$MOSDNS_CONF" "$_work/cur.json"; then
		json_err "解析现有 mosdns config.yaml 失败"
		exit 1
	fi

	# 2) 用 jq 无损更新字段与开关
	if ! jq --slurpfile p "$_in" '
		($p[0]) as $in |
		.log.level = ($in.log_level // "warn") |
		.plugins = (.plugins | map(
			if .tag == "udp_server" or .tag == "tcp_server" then
				.args.listen = ($in.listen // "0.0.0.0:53")
			elif .tag == "cache_cn" then
				.args.lazy_cache_ttl = ($in.cache_cn_ttl | tonumber)
			elif .tag == "cache_global" then
				.args.lazy_cache_ttl = ($in.cache_global_ttl | tonumber)
			elif .tag == "cache_fallback" then
				.args.lazy_cache_ttl = ($in.cache_fallback_ttl | tonumber)
			elif .tag == "remote_cn" then
				.args.upstreams = ($in.cn_upstreams | map({addr: ., idle_timeout: 20}))
			elif .tag == "remote_global" then
				.args.upstreams = ($in.global_upstreams | map({addr: .}))
			elif .tag == "resolve_cn" then
				.args = (
					(.args | map(select(
						(((.matches // []) | any(. == "qname full:upos-sz-estgoss.bilivideo.com"))
						and ((.exec // "") | startswith("ecs "))) | not
					)))
					| if ($in.estgoss_ecs_enabled == true) then
						reduce .[] as $item ([];
							if ($item.exec == "$remote_cn") then
								. + [{matches: ["qname full:upos-sz-estgoss.bilivideo.com"], exec: ("ecs " + ($in.estgoss_ecs_subnet // "120.233.0.0/16"))}, $item]
							else
								. + [$item]
							end
						)
					else . end
				)
			elif .tag == "main" then
				.args = (
					# 先移除旧的 bilivideo / gfw AAAA 规则及其紧随的 has_resp->accept，再按开关在精确位置重建
					(reduce .args[] as $item ({out: [], skip_accept: false};
						if .skip_accept and ($item.exec == "accept") and (($item.matches // []) == ["has_resp"]) then
							.skip_accept = false
						elif (($item.exec // "") == "reject 0") and ((($item.matches // []) | index("qtype 28") != null) and ((($item.matches // []) | index("qname bilivideo.com") != null) or (($item.matches // []) | index("qname $gfw") != null))) then
							.skip_accept = true
						else
							.skip_accept = false | .out += [$item]
						end
					) | .out)
					| reduce .[] as $item ([];
						if ($in.block_bilivideo_aaaa == true) and ($item.exec == "goto resolve_cn") then
							. + [
								{matches: ["qtype 28", "qname bilivideo.com"], exec: "reject 0"},
								{matches: ["has_resp"], exec: "accept"},
								$item
							]
						elif ($in.block_gfw_aaaa == true) and ($item.exec == "goto resolve_global") then
							. + [
								{matches: ["qtype 28", "qname $gfw"], exec: "reject 0"},
								{matches: ["has_resp"], exec: "accept"},
								$item
							]
						else
							. + [$item]
						end
					)
				)
			else . end
		))
	' "$_work/cur.json" >"$_work/new.json" 2>"$_work/jq.err"; then
		_e="$(cat "$_work/jq.err" | tail -n 3 | redact_stream)"
		json_err "生成配置失败: $_e"
		exit 1
	fi

	# 3) 转回 YAML 并执行 4 步事务
	rm -f "$_work/cand.yaml"
	if ! "$MOSDNS_BIN" config conv -i "$_work/new.json" -o "$_work/cand.yaml" >"$_work/conv.err" 2>&1; then
		_e="$(cat "$_work/conv.err" | tail -n 3 | redact_stream)"
		json_err "YAML 序列化失败: $_e"
		exit 1
	fi

	mosdns_apply_yaml_tx "$_work/cand.yaml" "$_work"
}

validate_domain_list_file() {
	_f="$1"
	if grep -qiE '<html|<script|<!doctype' "$_f" 2>/dev/null; then
		echo "内容疑似包含 HTML/脚本"
		return 1
	fi
	_bad="$(awk '
		/^[[:space:]]*$/ { next }
		/^[[:space:]]*#/ { next }
		!/^[[:space:]]*((full|domain|keyword|regexp):)?[A-Za-z0-9._*^$+?()\[\]|\\\/-]+[[:space:]]*(#.*)?$/ {
			printf "第 %d 行格式异常: %s", NR, $0
			exit 1
		}
	' "$_f")"
	if [ -n "$_bad" ]; then
		printf '%s' "$_bad"
		return 1
	fi
	return 0
}

cmd_dns_save_rules() {
	_in="$(read_payload_to_file "$@")" || { json_err "无法读取规则数据"; exit 1; }
	_work="$(mktemp -d /tmp/n1-mdrules.XXXXXX 2>/dev/null)" || { rm -f "$_in"; json_err "无法创建临时目录"; exit 1; }
	trap 'rm -f "$_in"; rm -rf "$_work"' EXIT

	if ! jq -e 'type == "object"' "$_in" >/dev/null 2>&1; then
		json_err "JSON 格式无效"
		exit 1
	fi

	jq -r '.blacklist // ""' "$_in" | tr -d '\r' >"$_work/blacklist.txt"
	jq -r '.custom_cn // ""' "$_in" | tr -d '\r' >"$_work/custom_cn.txt"
	jq -r '.custom_gfw // ""' "$_in" | tr -d '\r' >"$_work/custom_gfw.txt"

	for _k in blacklist custom_cn custom_gfw; do
		_err="$(validate_domain_list_file "$_work/${_k}.txt")" || {
			json_err "${_k}.txt 校验失败: $_err"
			exit 1
		}
	done

	# 先落盘自定义规则（保留 .bak）
	atomic_replace_with_bak "$_work/blacklist.txt" "$BLACKLIST_FILE" 644 || { json_err "写入 blacklist.txt 失败"; exit 1; }
	atomic_replace_with_bak "$_work/custom_cn.txt" "$CUSTOM_CN_FILE" 644 || { json_err "写入 custom_cn.txt 失败"; exit 1; }
	atomic_replace_with_bak "$_work/custom_gfw.txt" "$CUSTOM_GFW_FILE" 644 || { json_err "写入 custom_gfw.txt 失败"; exit 1; }

	# 确保 config.yaml 已挂载 custom_cn.txt 到 cn、custom_gfw.txt 到 gfw
	_need_cfg_patch=0
	grep -qF "$CUSTOM_CN_FILE" "$MOSDNS_CONF" 2>/dev/null || _need_cfg_patch=1
	grep -qF "$CUSTOM_GFW_FILE" "$MOSDNS_CONF" 2>/dev/null || _need_cfg_patch=1

	if [ "$_need_cfg_patch" -eq 1 ]; then
		if mosdns_yaml_to_json "$MOSDNS_CONF" "$_work/cur.json"; then
			jq --arg ccn "$CUSTOM_CN_FILE" --arg cgfw "$CUSTOM_GFW_FILE" '
				.plugins = (.plugins | map(
					if .tag == "cn" then
						.args.files = ((.args.files // []) | if index($ccn) == null then . + [$ccn] else . end)
					elif .tag == "gfw" then
						.args.files = ((.args.files // []) | if index($cgfw) == null then . + [$cgfw] else . end)
					else . end
				))
			' "$_work/cur.json" >"$_work/new.json"
			if "$MOSDNS_BIN" config conv -i "$_work/new.json" -o "$_work/cand.yaml" >/dev/null 2>&1; then
				if mosdns_apply_yaml_tx "$_work/cand.yaml" "$_work"; then
					return 0
				else
					rollback_from_bak "$BLACKLIST_FILE" || true
					rollback_from_bak "$CUSTOM_CN_FILE" || true
					rollback_from_bak "$CUSTOM_GFW_FILE" || true
					exit 1
				fi
			fi
		fi
	fi

	if mosdns_restart_and_verify 53; then
		json_ok "自定义规则已校验保存并生效"
	else
		rollback_from_bak "$BLACKLIST_FILE" || true
		rollback_from_bak "$CUSTOM_CN_FILE" || true
		rollback_from_bak "$CUSTOM_GFW_FILE" || true
		/etc/init.d/mosdns restart >/dev/null 2>&1 || true
		jq -cn '{ok:false, rolled_back:true, message:"mosdns 重启探活失败，已自动回滚自定义规则"}'
		exit 1
	fi
}

cmd_dns_save_raw() {
	_in="$(read_payload_to_file "$@")" || { json_err "无法读取 YAML 数据"; exit 1; }
	_work="$(mktemp -d /tmp/n1-mdraw.XXXXXX 2>/dev/null)" || { rm -f "$_in"; json_err "无法创建临时目录"; exit 1; }
	trap 'rm -f "$_in"; rm -rf "$_work"' EXIT

	if jq -e 'type == "object" and (.content | type == "string")' "$_in" >/dev/null 2>&1; then
		jq -r '.content' "$_in" | tr -d '\r' >"$_work/cand.yaml"
	else
		tr -d '\r' <"$_in" >"$_work/cand.yaml"
	fi

	if [ ! -s "$_work/cand.yaml" ]; then
		json_err "配置内容为空"
		exit 1
	fi

	mosdns_apply_yaml_tx "$_work/cand.yaml" "$_work"
}

cmd_dns_restore_default() {
	if [ ! -r "$MOSDNS_TPL" ]; then
		json_err "默认模板不存在: $MOSDNS_TPL"
		exit 1
	fi
	_work="$(mktemp -d /tmp/n1-mdrst.XXXXXX 2>/dev/null)" || { json_err "无法创建临时目录"; exit 1; }
	trap 'rm -rf "$_work"' EXIT
	cp "$MOSDNS_TPL" "$_work/cand.yaml"
	mosdns_apply_yaml_tx "$_work/cand.yaml" "$_work"
}

cmd_dns_query() {
	_domain="${1:-}"
	if [ -z "$_domain" ] || ! printf '%s' "$_domain" | grep -qE '^[A-Za-z0-9]([A-Za-z0-9._-]{0,251}[A-Za-z0-9])?$'; then
		json_err "域名格式无效"
		exit 2
	fi

	_t0="$(now_ms)"
	_raw_a="$(run_tmo 4 nslookup -type=A "$_domain" 127.0.0.1 2>&1 || true)"
	_t1="$(now_ms)"
	_raw_aaaa="$(run_tmo 4 nslookup -type=AAAA "$_domain" 127.0.0.1 2>&1 || true)"
	_t2="$(now_ms)"

	_ms_a=$((_t1 - _t0))
	_ms_aaaa=$((_t2 - _t1))
	[ "$_ms_a" -lt 0 ] && _ms_a=0
	[ "$_ms_aaaa" -lt 0 ] && _ms_aaaa=0

	_a_json="$(printf '%s\n' "$_raw_a" | awk '
		/^Name:/ { in_ans=1; next }
		in_ans && /^Address([[:space:]]+[0-9]+)?:/ {
			ip = $NF
			if (ip ~ /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$/) print ip
		}
	' | jq -R . | jq -cs .)"

	_aaaa_json="$(printf '%s\n' "$_raw_aaaa" | awk '
		/^Name:/ { in_ans=1; next }
		in_ans && /^Address([[:space:]]+[0-9]+)?:/ {
			ip = $NF
			if (ip ~ /:/) print ip
		}
	' | jq -R . | jq -cs .)"

	jq -cn \
		--arg domain "$_domain" \
		--argjson a "$_a_json" \
		--argjson aaaa "$_aaaa_json" \
		--argjson ms_a "$_ms_a" \
		--argjson ms_aaaa "$_ms_aaaa" \
		--arg raw_a "$_raw_a" \
		--arg raw_aaaa "$_raw_aaaa" \
		'{
			ok: true,
			domain: $domain,
			server: "127.0.0.1:53",
			a: $a,
			aaaa: $aaaa,
			latency_a_ms: $ms_a,
			latency_aaaa_ms: $ms_aaaa,
			raw_a: $raw_a,
			raw_aaaa: $raw_aaaa
		}'
}
