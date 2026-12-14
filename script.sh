#!/bin/bash
# OpenWrt 25.12 分支：官方源码 feeds 已含 luci/packages/routing/telephony/video，
# 这里只补 luci-app-amlogic（在线更新/固件升级），并设置默认 LAN IP。
set -euo pipefail
cd openwrt

clone_retry() {
  local repo="$1"
  local target="$2"
  for attempt in 1 2 3; do
    git clone --depth 1 "$repo" "$target" && return 0
    rm -rf "$target"
    sleep 5
  done
  echo "Failed to clone $repo after 3 attempts" >&2
  return 1
}

# luci-app-amlogic：main 分支为 JS 版 LuCI 适配（对应 OpenWrt 25.12 新版 LuCI）
clone_retry https://github.com/ophub/luci-app-amlogic.git package-temp/luci-app-amlogic
mv -f package-temp/luci-app-amlogic/luci-app-amlogic package/
rm -rf package-temp

# 默认 LAN IP（N1 旁路由 192.168.5.3）
DEFAULT_IP="${DEFAULT_IP:-192.168.5.3}"
sed -i "s/192.168.1.1/${DEFAULT_IP}/g" package/base-files/files/bin/config_generate
