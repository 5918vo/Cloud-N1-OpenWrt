#!/bin/sh
# ops.sh — Tab 6 守护 (Watchdog) / 定时任务 (Cron) / 多源脱敏日志 / 一键配置快照

read_watchdog_conf_json() {
	_enabled=true
	_interval=2
	_fail=2
	_cool_win=600
	_cool_max=2
	_dns_dom="www.baidu.com"
	_svcs="mosdns,mihomo,n1-tproxy"

	if [ -r "$WATCHDOG_CONF" ]; then
		# shellcheck disable=SC1090
		. "$WATCHDOG_CONF" 2>/dev/null || true
		[ "${WD_ENABLED:-1}" = "0" ] && _enabled=false
		[ -n "${WD_INTERVAL_MIN:-}" ] && _interval="$WD_INTERVAL_MIN"
		[ -n "${FAIL_THRESHOLD:-}" ] && _fail="$FAIL_THRESHOLD"
		[ -n "${COOLDOWN_WINDOW:-}" ] && _cool_win="$COOLDOWN_WINDOW"
		[ -n "${COOLDOWN_MAX:-}" ] && _cool_max="$COOLDOWN_MAX"
		[ -n "${WD_DNS_DOMAIN:-}" ] && _dns_dom="$WD_DNS_DOMAIN"
		[ -n "${WD_SERVICES:-}" ] && _svcs="$WD_SERVICES"
	elif [ -r "$CRONTAB_FILE" ]; then
		_wline="$(grep 'watchdog\.sh' "$CRONTAB_FILE" 2>/dev/null | head -n 1)"
		case "$_wline" in
		\#*) _enabled=false ;;
		esac
		_m="$(printf '%s' "$_wline" | sed -n 's|^#\?[[:space:]]*\*/\([0-9][0-9]*\)[[:space:]].*|\1|p')"
		[ -n "$_m" ] && _interval="$_m"
	fi

	_svcs_json="$(printf '%s\n' "$_svcs" | tr ', ' '\n' | sed '/^$/d' | jq -R . | jq -cs .)"

	jq -cn \
		--argjson enabled "$_enabled" \
		--argjson interval_min "${_interval:-2}" \
		--argjson fail_threshold "${_fail:-2}" \
		--argjson cooldown_window "${_cool_win:-600}" \
		--argjson cooldown_max "${_cool_max:-2}" \
		--arg dns_test_domain "$_dns_dom" \
		--argjson services "$_svcs_json" \
		'{
			enabled: $enabled,
			interval_min: $interval_min,
			fail_threshold: $fail_threshold,
			cooldown_window: $cooldown_window,
			cooldown_max: $cooldown_max,
			dns_test_domain: $dns_test_domain,
			services: $services
		}'
}

parse_cron_entry() {
	_pat="$1"
	_def_min="$2"
	_def_hr="$3"
	_def_dow="$4"
	_en=false
	_min="$_def_min"
	_hr="$_def_hr"
	_dow="$_def_dow"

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
			_p1="$(printf '%s' "$_clean" | awk '{print $1}')"
			_p2="$(printf '%s' "$_clean" | awk '{print $2}')"
			_p5="$(printf '%s' "$_clean" | awk '{print $5}')"
			case "$_p1" in ''|*[!0-9]*) ;; *) _min="$_p1" ;; esac
			case "$_p2" in ''|*[!0-9]*) ;; *) _hr="$_p2" ;; esac
			case "$_p5" in '*'|[0-6]) _dow="$_p5" ;; esac
		fi
	fi

	jq -cn --argjson enabled "$_en" --argjson minute "${_min:-0}" \
		--argjson hour "${_hr:-0}" --arg dow "${_dow:-0}" \
		'{enabled:$enabled, minute:$minute, hour:$hour, dow:$dow}'
}

cmd_ops_info() {
	_wd_cfg="$(read_watchdog_conf_json)"
	_wd_last="null"
	[ -r "$WATCH_STATE" ] && jq -e '.ts' "$WATCH_STATE" >/dev/null 2>&1 && _wd_last="$(cat "$WATCH_STATE")"
	_wd_dry="null"
	[ -r "$WATCH_DRY_STATE" ] && jq -e '.ts' "$WATCH_DRY_STATE" >/dev/null 2>&1 && _wd_dry="$(cat "$WATCH_DRY_STATE")"

	_cr_rules="$(parse_cron_entry 'update-rules-and-sub\.sh' 30 4 0)"
	_cr_magpie="$(parse_cron_entry 'update-magpie\.sh' 0 5 0)"

	[ -f "$SNAPSHOT_FILE" ] && _snap_ex=true || _snap_ex=false
	_snap_sz="$(file_bytes "$SNAPSHOT_FILE")"
	_snap_mt="$(file_mtime "$SNAPSHOT_FILE")"

	jq -cn \
		--argjson watchdog "$_wd_cfg" \
		--argjson watchdog_last "$_wd_last" \
		--argjson watchdog_dry "$_wd_dry" \
		--argjson cron_rules "$_cr_rules" \
		--argjson cron_magpie "$_cr_magpie" \
		--argjson snap_exists "$_snap_ex" \
		--arg snap_path "$SNAPSHOT_FILE" \
		--argjson snap_bytes "${_snap_sz:-0}" \
		--arg snap_mtime "$_snap_mt" \
		'{
			ok: true,
			watchdog: $watchdog,
			watchdog_last: $watchdog_last,
			watchdog_dry: $watchdog_dry,
			cron: {
				rules: $cron_rules,
				magpie: $cron_magpie
			},
			snapshot: {
				exists: $snap_exists,
				path: $snap_path,
				size_bytes: $snap_bytes,
				mtime: $snap_mtime
			}
		}'
}

install_crontab_safe() {
	_src="$1"
	atomic_replace_with_bak "$_src" "$CRONTAB_FILE" 600 || return 1
	chown root:root "$CRONTAB_FILE" 2>/dev/null || true
	chmod 600 "$CRONTAB_FILE" 2>/dev/null || true
	/etc/init.d/cron reload >/dev/null 2>&1 || /etc/init.d/cron restart >/dev/null 2>&1 || true
	return 0
}

# 如 watchdog.sh 尚未支持加载 watchdog.conf，按需补齐加载与可选服务探测（带 .bak 与 sh -n）
ensure_watchdog_conf_loader() {
	[ -f "$WATCHDOG_SCRIPT" ] || return 0
	grep -q 'N1_WATCHDOG_CONF_V2' "$WATCHDOG_SCRIPT" 2>/dev/null && return 0

	_wtmp="$(mktemp /tmp/n1-wdpatch.XXXXXX 2>/dev/null)" || return 1
	awk '
		/^DNS_TIMEOUT=/ {
			print
			print "WD_DNS_DOMAIN=\"www.baidu.com\""
			print "WD_SERVICES=\"mosdns,mihomo,n1-tproxy\""
			print "WD_ENABLED=1"
			print "# N1_WATCHDOG_CONF_V2"
			print "[ -r /mnt/mmcblk2p4/net-stack/config/watchdog.conf ] && . /mnt/mmcblk2p4/net-stack/config/watchdog.conf"
			next
		}
		/nslookup www\.baidu\.com 127\.0\.0\.1/ {
			sub(/www\.baidu\.com/, "${WD_DNS_DOMAIN:-www.baidu.com}")
			print
			next
		}
		/^mosdns_ok; m_ok=\$\?/ {
			print "wd_has_svc() { case \",${WD_SERVICES:-mosdns,mihomo,n1-tproxy},\" in *\",$1,\"*) return 0 ;; esac; return 1; }"
			print "magpie_ok() { pidof magpie >/dev/null 2>&1 && curl -fsS --max-time 3 -o /dev/null http://127.0.0.1:3425/v1/models 2>/dev/null; }"
			print "cloudflared_ok() { pidof cloudflared >/dev/null 2>&1; }"
			print "if wd_has_svc mosdns; then mosdns_ok; m_ok=$?; else m_ok=0; fi"
			next
		}
		/^mihomo_ok; h_ok=\$\?/ {
			print "if wd_has_svc mihomo; then mihomo_ok; h_ok=$?; else h_ok=0; fi"
			next
		}
		/^tproxy_ok; t_ok=\$\?/ {
			print "if wd_has_svc n1-tproxy; then tproxy_ok; t_ok=$?; else t_ok=0; fi"
			print "if wd_has_svc magpie; then magpie_ok; mg_ok=$?; handle magpie \"$mg_ok\"; fi"
			print "if wd_has_svc cloudflared; then cloudflared_ok; cf_ok=$?; handle cloudflared \"$cf_ok\"; fi"
			next
		}
		{ print }
	' "$WATCHDOG_SCRIPT" >"$_wtmp"

	if sh -n "$_wtmp" 2>/dev/null; then
		atomic_replace_with_bak "$_wtmp" "$WATCHDOG_SCRIPT" 755
	fi
	rm -f "$_wtmp"
}

cmd_ops_save_watchdog() {
	_in="$(read_payload_to_file "$@")" || { json_err "无法读取 Watchdog 配置"; exit 1; }
	_work="$(mktemp -d /tmp/n1-wdsave.XXXXXX 2>/dev/null)" || { rm -f "$_in"; json_err "无法创建临时目录"; exit 1; }
	trap 'rm -f "$_in"; rm -rf "$_work"' EXIT

	if ! jq -e 'type == "object"' "$_in" >/dev/null 2>&1; then
		json_err "JSON 格式无效"
		exit 1
	fi

	_en="$(jq -r 'if .enabled == false then "0" else "1" end' "$_in")"
	_int="$(jq -r '.interval_min // 2' "$_in")"
	_fail="$(jq -r '.fail_threshold // 2' "$_in")"
	_cwin="$(jq -r '.cooldown_window // 600' "$_in")"
	_cmax="$(jq -r '.cooldown_max // 2' "$_in")"
	_dom="$(jq -r '.dns_test_domain // "www.baidu.com"' "$_in")"
	_svcs="$(jq -r '(.services // ["mosdns","mihomo","n1-tproxy"]) | join(",")' "$_in")"

	for _spec in "探活间隔|$_int|1|60" "失败阈值|$_fail|1|10" "冷却窗口|$_cwin|60|86400" "最大重启数|$_cmax|1|20"; do
		_lbl="${_spec%%|*}"; _r="${_spec#*|}"
		_val="${_r%%|*}"; _r="${_r#*|}"
		_min="${_r%%|*}"; _max="${_r#*|}"
		case "$_val" in ''|*[!0-9]*) json_err "${_lbl}必须为整数"; exit 1 ;; esac
		if [ "$_val" -lt "$_min" ] || [ "$_val" -gt "$_max" ]; then
			json_err "${_lbl}须在 ${_min} ~ ${_max} 之间"
			exit 1
		fi
	done

	if ! printf '%s' "$_dom" | grep -qE '^[A-Za-z0-9]([A-Za-z0-9._-]{0,251}[A-Za-z0-9])?$'; then
		json_err "DNS 测试域名格式无效"
		exit 1
	fi

	# 校验服务白名单
	_clean_svcs=""
	for _s in $(printf '%s' "$_svcs" | tr ',' ' '); do
		case "$_s" in
		mosdns|mihomo|n1-tproxy|magpie|cloudflared)
			[ -z "$_clean_svcs" ] && _clean_svcs="$_s" || _clean_svcs="${_clean_svcs},${_s}"
			;;
		*)
			json_err "不支持监控服务: $_s"
			exit 1
			;;
		esac
	done

	cat <<EOF >"$_work/watchdog.conf"
WD_ENABLED="$_en"
WD_INTERVAL_MIN="$_int"
FAIL_THRESHOLD="$_fail"
COOLDOWN_WINDOW="$_cwin"
COOLDOWN_MAX="$_cmax"
WD_DNS_DOMAIN="$_dom"
WD_SERVICES="$_clean_svcs"
EOF

	mkdir -p "$CONFIG_DIR"
	atomic_replace_with_bak "$_work/watchdog.conf" "$WATCHDOG_CONF" 644 || { json_err "写入 watchdog.conf 失败"; exit 1; }
	ensure_watchdog_conf_loader || true

	# 同步更新 /etc/crontabs/root 中的 watchdog 行
	if [ "$_en" = "1" ]; then
		_wline="*/${_int} * * * * /mnt/mmcblk2p4/net-stack/scripts/watchdog.sh >/dev/null 2>&1"
	else
		_wline="#DISABLED */${_int} * * * * /mnt/mmcblk2p4/net-stack/scripts/watchdog.sh >/dev/null 2>&1"
	fi
	if [ -r "$CRONTAB_FILE" ]; then
		awk -v repl="$_wline" '
			/watchdog\.sh/ { if (!done) { print repl; done=1 } next }
			{ print }
			END { if (!done) print repl }
		' "$CRONTAB_FILE" >"$_work/root.cron"
	else
		printf '%s\n' "$_wline" >"$_work/root.cron"
	fi
	install_crontab_safe "$_work/root.cron" || { json_err "更新 crontab 失败"; exit 1; }

	json_ok "Watchdog 参数已保存并重载定时任务"
}

cmd_ops_watchdog_dry() {
	if [ ! -x "$WATCHDOG_SCRIPT" ]; then
		json_err "Watchdog 脚本不可执行"
		exit 1
	fi
	run_tmo 20 "$WATCHDOG_SCRIPT" --dry-run >/dev/null 2>&1
	_rc=$?
	_st="null"
	[ -r "$WATCH_DRY_STATE" ] && jq -e '.ts' "$WATCH_DRY_STATE" >/dev/null 2>&1 && _st="$(cat "$WATCH_DRY_STATE")"
	_tail=""
	[ -r "$WATCH_LOG" ] && _tail="$(tail -n 20 "$WATCH_LOG" 2>/dev/null | redact_stream)"
	jq -cn --argjson rc "$_rc" --argjson state "$_st" --arg log_tail "$_tail" \
		'{ok: ($rc == 0), exit_code:$rc, state:$state, log_tail:$log_tail, message:(if $rc == 0 then "Dry-run 演练完成：全部探活通过" else "Dry-run 演练发现异常项（未触发重启）" end)}'
}

validate_cron_fields() {
	_lbl="$1"; _min="$2"; _hr="$3"; _dow="$4"
	case "$_min" in ''|*[!0-9]*) echo "${_lbl}分钟无效"; return 1 ;; esac
	[ "$_min" -ge 0 ] && [ "$_min" -le 59 ] || { echo "${_lbl}分钟须在 0~59"; return 1; }
	case "$_hr" in ''|*[!0-9]*) echo "${_lbl}小时无效"; return 1 ;; esac
	[ "$_hr" -ge 0 ] && [ "$_hr" -le 23 ] || { echo "${_lbl}小时须在 0~23"; return 1; }
	case "$_dow" in '*'|[0-6]) ;; *) echo "${_lbl}星期仅支持 * 或 0~6"; return 1 ;; esac
	return 0
}

cmd_ops_save_cron() {
	_in="$(read_payload_to_file "$@")" || { json_err "无法读取 Cron 配置"; exit 1; }
	_work="$(mktemp -d /tmp/n1-cronsave.XXXXXX 2>/dev/null)" || { rm -f "$_in"; json_err "无法创建临时目录"; exit 1; }
	trap 'rm -f "$_in"; rm -rf "$_work"' EXIT

	if ! jq -e 'type == "object"' "$_in" >/dev/null 2>&1; then
		json_err "JSON 格式无效"
		exit 1
	fi

	_r_en="$(jq -r 'if .rules.enabled == false then "0" else "1" end' "$_in")"
	_r_min="$(jq -r '.rules.minute // 30' "$_in")"
	_r_hr="$(jq -r '.rules.hour // 4' "$_in")"
	_r_dow="$(jq -r '.rules.dow // "0"' "$_in")"

	_m_en="$(jq -r 'if .magpie.enabled == false then "0" else "1" end' "$_in")"
	_m_min="$(jq -r '.magpie.minute // 0' "$_in")"
	_m_hr="$(jq -r '.magpie.hour // 5' "$_in")"
	_m_dow="$(jq -r '.magpie.dow // "0"' "$_in")"

	_err="$(validate_cron_fields "规则/订阅更新" "$_r_min" "$_r_hr" "$_r_dow")" || { json_err "$_err"; exit 1; }
	_err="$(validate_cron_fields "Magpie 更新" "$_m_min" "$_m_hr" "$_m_dow")" || { json_err "$_err"; exit 1; }

	_r_cmd="${_r_min} ${_r_hr} * * ${_r_dow} /mnt/mmcblk2p4/net-stack/scripts/update-rules-and-sub.sh --all >/tmp/n1-update.log 2>&1"
	[ "$_r_en" = "0" ] && _r_cmd="#DISABLED ${_r_cmd}"

	_m_cmd="${_m_min} ${_m_hr} * * ${_m_dow} /mnt/mmcblk2p4/model-gateway/scripts/update-magpie.sh >/dev/null 2>&1"
	[ "$_m_en" = "0" ] && _m_cmd="#DISABLED ${_m_cmd}"

	if [ -r "$CRONTAB_FILE" ]; then
		awk -v rline="$_r_cmd" -v mline="$_m_cmd" '
			/update-rules-and-sub\.sh/ { if (!rdone) { print rline; rdone=1 } next }
			/update-magpie\.sh/ { if (!mdone) { print mline; mdone=1 } next }
			{ print }
			END {
				if (!rdone) print rline
				if (!mdone) print mline
			}
		' "$CRONTAB_FILE" >"$_work/root.cron"
	else
		printf '%s\n%s\n' "$_r_cmd" "$_m_cmd" >"$_work/root.cron"
	fi

	install_crontab_safe "$_work/root.cron" || { json_err "保存 /etc/crontabs/root 失败"; exit 1; }
	json_ok "定时任务已保存（root:root 600）并重载 cron"
}

cmd_ops_run_cron() {
	_target="${1:-}"
	case "$_target" in
	rules)
		if pgrep -f '[u]pdate-rules-and-sub\.sh' >/dev/null 2>&1; then
			jq -cn '{ok:false, message:"规则与订阅更新任务已在运行中"}'
			return 0
		fi
		[ -x "$UPDATE_RULES_SCRIPT" ] || { json_err "更新脚本不可执行"; exit 1; }
		(
			flock -n 9 || exit 0
			"$UPDATE_RULES_SCRIPT" --all >"$MANUAL_LOG" 2>&1
		) 9>"$MANUAL_LOCK" >/dev/null 2>&1 &
		json_ok "已在后台启动规则与订阅更新，请稍后查看 update-rules 日志"
		;;
	magpie)
		if pgrep -f '[u]pdate-magpie\.sh' >/dev/null 2>&1; then
			jq -cn '{ok:false, message:"Magpie 更新任务已在运行中"}'
			return 0
		fi
		[ -x "$UPDATE_MAGPIE_SCRIPT" ] || { json_err "Magpie 更新脚本不可执行"; exit 1; }
		(
			flock -n 9 || exit 0
			"$UPDATE_MAGPIE_SCRIPT" --now >/dev/null 2>&1
		) 9>"$MAGPIE_MANUAL_LOCK" >/dev/null 2>&1 &
		json_ok "已在后台启动 Magpie 更新，请稍后查看 update-magpie 日志"
		;;
	*)
		json_err "不支持的定时任务目标（仅支持 rules / magpie）"
		exit 2
		;;
	esac
}

cmd_logs() {
	_kind="${1:-mosdns}"
	_lines="${2:-100}"
	_filter="${3:-}"

	case "$_lines" in ''|*[!0-9]*) _lines=100 ;; esac
	[ "$_lines" -lt 10 ] && _lines=10
	[ "$_lines" -gt 500 ] && _lines=500

	_tmp="$(mktemp /tmp/n1-logread.XXXXXX 2>/dev/null)" || { json_err "无法读取日志"; exit 1; }
	trap 'rm -f "$_tmp"' EXIT

	case "$_kind" in
	mosdns)
		[ -r "$MOSDNS_LOG" ] && tail -n "$_lines" "$MOSDNS_LOG" >"$_tmp" 2>/dev/null || : >"$_tmp"
		;;
	mihomo)
		if [ -r /tmp/mihomo.log ]; then
			tail -n "$_lines" /tmp/mihomo.log >"$_tmp" 2>/dev/null || : >"$_tmp"
		else
			(logread 2>/dev/null | grep -iE 'mihomo|clash' | tail -n "$_lines") >"$_tmp" 2>/dev/null || : >"$_tmp"
		fi
		;;
	watchdog)
		[ -r "$WATCH_LOG" ] && tail -n "$_lines" "$WATCH_LOG" >"$_tmp" 2>/dev/null || : >"$_tmp"
		;;
	update-rules|update)
		_f="$UPDATE_LOG"
		if [ -r "$MANUAL_LOG" ]; then
			if [ ! -r "$UPDATE_LOG" ] || [ "$(file_epoch "$MANUAL_LOG")" -ge "$(file_epoch "$UPDATE_LOG")" ]; then
				_f="$MANUAL_LOG"
			fi
		fi
		[ -r "$_f" ] && tail -n "$_lines" "$_f" >"$_tmp" 2>/dev/null || : >"$_tmp"
		;;
	update-magpie)
		[ -r "$MAGPIE_UPDATE_LOG" ] && tail -n "$_lines" "$MAGPIE_UPDATE_LOG" >"$_tmp" 2>/dev/null || : >"$_tmp"
		;;
	magpie)
		[ -r "$MAGPIE_LOG" ] && tail -n "$_lines" "$MAGPIE_LOG" >"$_tmp" 2>/dev/null || : >"$_tmp"
		;;
	cloudflared)
		[ -r "$CF_LOG" ] && tail -n "$_lines" "$CF_LOG" >"$_tmp" 2>/dev/null || : >"$_tmp"
		;;
	*)
		json_err "不支持的日志源: $_kind"
		exit 2
		;;
	esac

	if [ -n "$_filter" ]; then
		_content="$(redact_stream <"$_tmp" | grep -iF -- "$_filter" 2>/dev/null || true)"
	else
		_content="$(redact_stream <"$_tmp" 2>/dev/null || true)"
	fi

	jq -cn --arg kind "$_kind" --argjson lines "$_lines" --arg filter "$_filter" --arg content "$_content" \
		'{ok:true, kind:$kind, lines:$lines, filter:$filter, content:$content}'
}

cmd_ops_snapshot() {
	_stage="$(mktemp -d /tmp/n1-snap.XXXXXX 2>/dev/null)" || { json_err "无法创建暂存目录"; exit 1; }
	trap 'rm -rf "$_stage"' EXIT

	_root="$_stage/n1-config-snapshot"
	mkdir -p "$_root/mosdns/config" "$_root/mihomo" "$_root/tproxy" "$_root/config" "$_root/cloudflared" "$_root/etc/crontabs"

	_included=""
	_add_copy() {
		_src="$1"; _rel="$2"
		[ -r "$_src" ] || return 0
		cp "$_src" "$_root/$_rel" 2>/dev/null || return 0
		_included="${_included}${_rel}\n"
	}

	_add_copy "$MOSDNS_CONF" "mosdns/config/config.yaml"
	_add_copy "$MOSDNS_CFG_DIR/blacklist.txt" "mosdns/config/blacklist.txt"
	_add_copy "$MOSDNS_CFG_DIR/whitelist.txt" "mosdns/config/whitelist.txt"
	_add_copy "$MOSDNS_CFG_DIR/custom_cn.txt" "mosdns/config/custom_cn.txt"
	_add_copy "$MOSDNS_CFG_DIR/custom_gfw.txt" "mosdns/config/custom_gfw.txt"
	_add_copy "$TPROXY_SCRIPT" "tproxy/setup-tproxy.sh"
	_add_copy "$TPROXY_CONF" "config/tproxy.conf"
	_add_copy "$WATCHDOG_CONF" "config/watchdog.conf"
	_add_copy "$CRONTAB_FILE" "etc/crontabs/root"

	# 脱敏拷贝 mihomo/header.yaml（绝不打包 .api-secret / .sub-url / config.yaml）
	if [ -r "$MIHOMO_HEADER" ]; then
		sed 's/^secret:.*/secret: "__API_SECRET__"/' "$MIHOMO_HEADER" >"$_root/mihomo/header.yaml" 2>/dev/null && \
			_included="${_included}mihomo/header.yaml\n"
	fi
	# 脱敏拷贝 cloudflared/config.yml（绝不打包 credentials / .tunnel-token）
	if [ -r "$CF_CONF" ]; then
		redact_stream <"$CF_CONF" >"$_root/cloudflared/config.yml" 2>/dev/null && \
			_included="${_included}cloudflared/config.yml\n"
	fi

	printf 'created_at=%s\nnote=Sanitized N1 config snapshot (binaries and secrets excluded)\n' \
		"$(date '+%Y-%m-%dT%H:%M:%S%z')" >"$_root/MANIFEST.txt"
	_included="${_included}MANIFEST.txt\n"

	_tmp_tar="${SNAPSHOT_FILE}.tmp.$$"
	if ! tar -czf "$_tmp_tar" -C "$_stage" n1-config-snapshot 2>/dev/null; then
		rm -f "$_tmp_tar"
		json_err "打包配置快照失败"
		exit 1
	fi
	chmod 600 "$_tmp_tar"
	mv -f "$_tmp_tar" "$SNAPSHOT_FILE"

	_sz="$(file_bytes "$SNAPSHOT_FILE")"
	_mt="$(file_mtime "$SNAPSHOT_FILE")"
	_files_json="$(printf '%b' "$_included" | sed '/^$/d' | jq -R . | jq -cs .)"

	jq -cn \
		--arg path "$SNAPSHOT_FILE" \
		--argjson size_bytes "${_sz:-0}" \
		--arg mtime "$_mt" \
		--argjson files "$_files_json" \
		'{ok:true, path:$path, size_bytes:$size_bytes, mtime:$mtime, files:$files, message:"已生成脱敏配置快照（已排除大二进制与所有密钥文件）"}'
}

cmd_ops_snapshot_download() {
	if [ ! -r "$SNAPSHOT_FILE" ]; then
		json_err "快照文件尚未生成，请先点击生成快照"
		exit 1
	fi
	_sz="$(file_bytes "$SNAPSHOT_FILE")"
	if [ "${_sz:-0}" -gt 524288 ]; then
		json_err "快照超过 512KB，请通过 SSH/SCP 下载: $SNAPSHOT_FILE"
		exit 1
	fi
	if ! command -v ucode >/dev/null 2>&1; then
		json_err "当前环境不支持内联下载，请通过 SCP 获取 $SNAPSHOT_FILE"
		exit 1
	fi
	_b64="$(ucode -e 'import { readfile } from "fs"; print(b64enc(readfile("/tmp/n1-config-snapshot.tar.gz")));' 2>/dev/null)"
	if [ -z "$_b64" ]; then
		json_err "编码快照文件失败"
		exit 1
	fi
	_fname="n1-config-snapshot-$(date '+%Y%m%d-%H%M%S').tar.gz"
	jq -cn --arg filename "$_fname" --argjson size_bytes "${_sz:-0}" --arg base64 "$_b64" \
		'{ok:true, filename:$filename, size_bytes:$size_bytes, base64:$base64}'
}
