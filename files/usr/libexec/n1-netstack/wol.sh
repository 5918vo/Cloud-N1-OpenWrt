#!/bin/sh
# wol.sh — 一键 WOL 远程唤醒（etherwake 优先 + Lua/nixio 102 字节 UDP:9 广播兜底）
# 主机列表持久化在 /mnt/mmcblk2p4/net-stack/config/wol-hosts.json（零硬编码个人主机/MAC/网段）

WOL_HOSTS_FILE="$CONFIG_DIR/wol-hosts.json"

wol_norm_mac() {
	printf '%s' "${1:-}" | tr 'a-f' 'A-F'
}

wol_valid_iface() {
	printf '%s' "${1:-}" | grep -qE '^[A-Za-z0-9._-]{1,15}$'
}

wol_valid_name() {
	_nm="${1:-}"
	[ -n "$_nm" ] || return 1
	_len="$(printf '%s' "$_nm" | wc -c | tr -d ' ')"
	[ "${_len:-0}" -le 96 ] || return 1
	if printf '%s' "$_nm" | grep -qE '[[:cntrl:]`$\\|;<>]'; then
		return 1
	fi
	return 0
}

wol_init_file_locked() {
	[ -f "$WOL_HOSTS_FILE" ] && return 0
	mkdir -p "$CONFIG_DIR" 2>/dev/null || return 1
	_tmp="$(mktemp /tmp/n1-wolinit.XXXXXX 2>/dev/null)" || return 1
	printf '[]\n' >"$_tmp"
	atomic_replace_with_bak "$_tmp" "$WOL_HOSTS_FILE" 644 || true
	rm -f "$_tmp"
}

wol_ensure_init() {
	[ -f "$WOL_HOSTS_FILE" ] && return 0
	with_config_lock wol wol_init_file_locked
}

wol_read_hosts_json() {
	wol_ensure_init || true
	if [ -r "$WOL_HOSTS_FILE" ] && jq -e 'type == "array"' "$WOL_HOSTS_FILE" >/dev/null 2>&1; then
		cat "$WOL_HOSTS_FILE"
	else
		echo '[]'
	fi
}

# 读取当前 br-lan ARP 状态映射（动态匹配 LAN 网段前缀，lowercase MAC -> {ip, state}）
wol_arp_map_json() {
	_pfx="$(lan_subnet_prefix)"
	_raw="$(ip neigh show dev br-lan 2>/dev/null | awk -v pfx="$_pfx" '
		index($1, pfx) == 1 && $2 == "lladdr" && $3 ~ /^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$/ {
			mac = tolower($3)
			st = $NF
			if (st == "") st = "UNKNOWN"
			printf "%s\t%s\t%s\n", mac, $1, st
		}
	' | jq -Rn '
		reduce (inputs | split("\t")) as $r ({};
			if ($r | length) >= 3 then .[$r[0]] = { ip: $r[1], state: $r[2] } else . end
		)
	' 2>/dev/null || true)"
	safe_json_or "$_raw" '{}'
}

cmd_wol_list() {
	_hosts="$(safe_json_or "$(wol_read_hosts_json)" '[]')"
	_arp="$(wol_arp_map_json)"
	if command -v etherwake >/dev/null 2>&1; then
		_ew=true
		_method="etherwake"
	elif command -v lua >/dev/null 2>&1; then
		_ew=false
		_method="lua-udp-broadcast"
	else
		_ew=false
		_method="unavailable"
	fi

	jq -cn \
		--argjson hosts "$_hosts" \
		--argjson arp "$_arp" \
		--argjson ew "$_ew" \
		--arg method "$_method" \
		'{
			ok: true,
			etherwake_available: $ew,
			method: $method,
			hosts: [
				$hosts[] |
				(.mac | ascii_downcase) as $lm |
				($arp[$lm] // null) as $a |
				. + {
					arp_state: (if $a != null then $a.state else "OFFLINE" end),
					arp_ip: (if $a != null then $a.ip else (.ip // "") end)
				}
			]
		}'
}

wol_save_locked() {
	_in="$1"
	_work="$2"
	_err_file="$3"

	wol_init_file_locked || true
	_cur="$(safe_json_or "$(wol_read_hosts_json)" '[]')"
	_act="$(jq -r '.action // ""' "$_in")"

	case "$_act" in
	add|upsert)
		_name="$(jq -r '.name // ""' "$_in" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')"
		_mac="$(jq -r '.mac // ""' "$_in" | tr -d ' \r\n')"
		_ip="$(jq -r '.ip // ""' "$_in" | tr -d ' \r\n')"
		_iface="$(jq -r '.iface // "br-lan"' "$_in" | tr -d ' \r\n')"
		[ -n "$_iface" ] || _iface="br-lan"

		if ! wol_valid_name "$_name"; then
			printf '%s' "主机名称不能为空且不能包含特殊控制字符" >"$_err_file"
			return 2
		fi
		if ! valid_mac "$_mac"; then
			printf '%s' "MAC 地址格式无效（示例：AA:BB:CC:DD:EE:FF）" >"$_err_file"
			return 2
		fi
		if [ -n "$_ip" ] && ! valid_ipv4 "$_ip"; then
			printf '%s' "IPv4 地址格式无效" >"$_err_file"
			return 2
		fi
		if ! wol_valid_iface "$_iface"; then
			printf '%s' "网络接口名称无效" >"$_err_file"
			return 2
		fi

		_mac_up="$(wol_norm_mac "$_mac")"
		_id="$(jq -r '.id // ""' "$_in" | tr -cd 'A-Za-z0-9_-')"
		[ -n "$_id" ] || _id="wol-$(printf '%s' "$_mac_up" | tr -d ':' | cut -c7-12 | tr 'A-F' 'a-f')"

		printf '%s' "$_cur" | jq \
			--arg id "$_id" \
			--arg name "$_name" \
			--arg mac "$_mac_up" \
			--arg ip "$_ip" \
			--arg iface "$_iface" \
			'
			([.[] | select((.mac | ascii_upcase) != $mac)]) +
			[{id:$id, name:$name, mac:$mac, ip:$ip, iface:$iface}]
			' >"$_work/wol-hosts.json"
		;;
	delete|remove)
		_mac="$(jq -r '.mac // ""' "$_in" | tr -d ' \r\n')"
		_id="$(jq -r '.id // ""' "$_in" | tr -d ' \r\n')"
		if [ -n "$_mac" ]; then
			if ! valid_mac "$_mac"; then
				printf '%s' "待删除的 MAC 地址格式无效" >"$_err_file"
				return 2
			fi
			_mac_up="$(wol_norm_mac "$_mac")"
			printf '%s' "$_cur" | jq --arg mac "$_mac_up" \
				'[.[] | select((.mac | ascii_upcase) != $mac)]' >"$_work/wol-hosts.json"
		elif [ -n "$_id" ]; then
			printf '%s' "$_cur" | jq --arg id "$_id" \
				'[.[] | select(.id != $id)]' >"$_work/wol-hosts.json"
		else
			printf '%s' "请提供要删除的主机 MAC 或 ID" >"$_err_file"
			return 2
		fi
		;;
	"")
		if ! jq -e '.hosts | type == "array"' "$_in" >/dev/null 2>&1; then
			printf '%s' "缺少 action 或 hosts 列表" >"$_err_file"
			return 2
		fi
		_cnt="$(jq '.hosts | length' "$_in")"
		if [ "${_cnt:-0}" -gt 64 ]; then
			printf '%s' "WOL 主机列表最多支持 64 条" >"$_err_file"
			return 2
		fi
		_idx=0
		: >"$_work/validated.ndjson"
		while [ "$_idx" -lt "$_cnt" ]; do
			_name="$(jq -r ".hosts[$_idx].name // \"\"" "$_in" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')"
			_mac="$(jq -r ".hosts[$_idx].mac // \"\"" "$_in" | tr -d ' \r\n')"
			_ip="$(jq -r ".hosts[$_idx].ip // \"\"" "$_in" | tr -d ' \r\n')"
			_iface="$(jq -r ".hosts[$_idx].iface // \"br-lan\"" "$_in" | tr -d ' \r\n')"
			[ -n "$_iface" ] || _iface="br-lan"
			if ! wol_valid_name "$_name"; then
				printf '%s' "第 $((_idx + 1)) 条主机名称无效" >"$_err_file"
				return 2
			fi
			if ! valid_mac "$_mac"; then
				printf '%s' "第 $((_idx + 1)) 条 MAC 地址格式无效" >"$_err_file"
				return 2
			fi
			if [ -n "$_ip" ] && ! valid_ipv4 "$_ip"; then
				printf '%s' "第 $((_idx + 1)) 条 IPv4 格式无效" >"$_err_file"
				return 2
			fi
			if ! wol_valid_iface "$_iface"; then
				printf '%s' "第 $((_idx + 1)) 条接口名无效" >"$_err_file"
				return 2
			fi
			_mac_up="$(wol_norm_mac "$_mac")"
			_id="$(jq -r ".hosts[$_idx].id // \"\"" "$_in" | tr -cd 'A-Za-z0-9_-')"
			[ -n "$_id" ] || _id="wol-$(printf '%s' "$_mac_up" | tr -d ':' | cut -c7-12 | tr 'A-F' 'a-f')"
			jq -cn --arg id "$_id" --arg name "$_name" --arg mac "$_mac_up" --arg ip "$_ip" --arg iface "$_iface" \
				'{id:$id, name:$name, mac:$mac, ip:$ip, iface:$iface}' >>"$_work/validated.ndjson"
			_idx=$((_idx + 1))
		done
		jq -s '.' "$_work/validated.ndjson" >"$_work/wol-hosts.json"
		;;
	*)
		printf '%s' "不支持的 WOL 保存动作: $_act" >"$_err_file"
		return 2
		;;
	esac

	mkdir -p "$CONFIG_DIR"
	if ! atomic_replace_with_bak "$_work/wol-hosts.json" "$WOL_HOSTS_FILE" 644; then
		printf '%s' "保存 WOL 主机列表失败" >"$_err_file"
		return 1
	fi
	return 0
}

cmd_wol_save() {
	_in="$(read_payload_to_file "$@")" || { json_err "无法读取 WOL 配置数据"; exit 2; }
	_work="$(mktemp -d /tmp/n1-wolsave.XXXXXX 2>/dev/null)" || { rm -f "$_in"; json_err "无法创建临时目录"; exit 1; }
	trap 'rm -f "$_in"; rm -rf "$_work"' EXIT

	if ! jq -e 'type == "object"' "$_in" >/dev/null 2>&1; then
		json_err "JSON 格式无效"
		exit 2
	fi

	_err_file="$_work/err.txt"
	: >"$_err_file"
	with_config_lock wol wol_save_locked "$_in" "$_work" "$_err_file"
	_rc=$?
	if [ "$_rc" -ne 0 ]; then
		_msg="$(cat "$_err_file" 2>/dev/null || true)"
		json_err "${_msg:-保存 WOL 主机列表失败}"
		exit "$_rc"
	fi

	_saved="$(safe_json_or "$(cat "$WOL_HOSTS_FILE" 2>/dev/null || true)" '[]')"
	jq -cn --argjson hosts "$_saved" '{ok:true, hosts:$hosts, message:"WOL 主机列表已保存"}'
}

# 兜底：使用 OpenWrt 内置 lua + nixio 构造 102 字节 UDP:9 广播魔术包（零第三方依赖）
wol_send_lua_magic() {
	_mac_up="$1"
	_iface="$2"
	_bcast="$(ip -4 addr show dev "$_iface" 2>/dev/null | awk '/brd / { for (i=1; i<=NF; i++) if ($i=="brd") { print $(i+1); exit } }')"
	[ -n "$_bcast" ] || _bcast="255.255.255.255"

	lua - "$_mac_up" "$_bcast" <<'LUAEOF'
local mac = arg[1]
local bcast = arg[2] or "255.255.255.255"
local ok, nixio = pcall(require, "nixio")
if not ok or not nixio then
	io.stderr:write("nixio unavailable\n")
	os.exit(1)
end
local bytes = {}
for hex in mac:gmatch("%x%x") do
	bytes[#bytes + 1] = string.char(tonumber(hex, 16))
end
if #bytes ~= 6 then
	io.stderr:write("invalid mac\n")
	os.exit(2)
end
local mac_bin = table.concat(bytes)
local pkt = string.rep("\255", 6) .. string.rep(mac_bin, 16)
local sock = nixio.socket("inet", "dgram")
if not sock then
	io.stderr:write("socket create failed\n")
	os.exit(1)
end
sock:setopt("socket", "broadcast", 1)
local sent1 = sock:sendto(pkt, bcast, 9)
local sent2 = nil
if bcast ~= "255.255.255.255" then
	sent2 = sock:sendto(pkt, "255.255.255.255", 9)
end
sock:close()
if not sent1 and not sent2 then
	io.stderr:write("sendto failed\n")
	os.exit(1)
end
LUAEOF
}

cmd_wol_wake() {
	_arg1="${1:-}"
	_mac=""
	_iface="br-lan"

	case "$_arg1" in
	\{*)
		_in="$(read_payload_to_file "$@")" || { json_err "无法读取唤醒参数"; exit 2; }
		trap 'rm -f "$_in"' EXIT
		if ! jq -e 'type == "object"' "$_in" >/dev/null 2>&1; then
			json_err "JSON 格式无效"
			exit 2
		fi
		_mac="$(jq -r '.mac // ""' "$_in" | tr -d ' \r\n')"
		_iface="$(jq -r '.iface // "br-lan"' "$_in" | tr -d ' \r\n')"
		;;
	*)
		_mac="$(printf '%s' "$_arg1" | tr -d ' \r\n')"
		[ -n "${2:-}" ] && _iface="$(printf '%s' "$2" | tr -d ' \r\n')"
		;;
	esac

	[ -n "$_iface" ] || _iface="br-lan"

	if ! valid_mac "$_mac"; then
		json_err "MAC 地址格式无效（须为 XX:XX:XX:XX:XX:XX）"
		exit 2
	fi
	if ! wol_valid_iface "$_iface"; then
		json_err "网络接口名称无效"
		exit 2
	fi

	_mac_up="$(wol_norm_mac "$_mac")"
	_method=""
	_err=""

	if command -v etherwake >/dev/null 2>&1; then
		_method="etherwake"
		_err="$(etherwake -b -i "$_iface" "$_mac_up" </dev/null 2>&1)"
		_rc=$?
		if [ "$_rc" -ne 0 ]; then
			_err="$(etherwake -i "$_iface" "$_mac_up" </dev/null 2>&1)"
			_rc=$?
		fi
	elif command -v lua >/dev/null 2>&1; then
		_method="lua-udp-broadcast"
		_err="$(wol_send_lua_magic "$_mac_up" "$_iface" 2>&1)"
		_rc=$?
	else
		json_err "未找到 etherwake 或 lua，无法发送 WOL 魔术包"
		exit 1
	fi

	if [ "$_rc" -eq 0 ]; then
		jq -cn \
			--arg mac "$_mac_up" \
			--arg iface "$_iface" \
			--arg method "$_method" \
			--arg msg "已通过 ${_method}（${_iface}）向 ${_mac_up} 发送 WOL 唤醒魔术包" \
			'{ok:true, mac:$mac, iface:$iface, method:$method, message:$msg}'
	else
		_safe="$(printf '%s' "$_err" | tail -n 3 | redact_stream)"
		json_err "发送 WOL 魔术包失败: ${_safe:-rc=$_rc}"
		exit 1
	fi
}
