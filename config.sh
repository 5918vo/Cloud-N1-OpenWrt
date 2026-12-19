#!/bin/bash
# OpenWrt 25.12（官方 openwrt/openwrt, 分支 openwrt-25.12）编译配置
# 目标：armsr/armv8 + Generic EFI（N1 云编译固件）
# 说明：25.12 同时支持 opkg（默认）与 apk（CONFIG_USE_APK=y）；
#       这里保留默认 opkg，以保证 luci-app-amlogic 与 flippy 打包流程稳定。
set -euo pipefail
cd openwrt

cat >> .config <<EOF
CONFIG_TARGET_armsr=y
CONFIG_TARGET_armsr_armv8=y
CONFIG_TARGET_armsr_armv8_DEVICE_generic=y
CONFIG_TARGET_KERNEL_PARTSIZE=64
CONFIG_TARGET_ROOTFS_PARTSIZE=1024
CONFIG_TARGET_ROOTFS_SQUASHFS=y
CONFIG_TARGET_ROOTFS_EXT4FS=y
CONFIG_TARGET_IMAGES_GZIP=y

# LuCI（25.12 为 JS 版 LuCI，默认主题 bootstrap）
CONFIG_PACKAGE_luci=y
CONFIG_PACKAGE_luci-compat=y
# 25.12 的 luci-i18n-* 是 HIDDEN 包，DEFAULT 绑定 LUCI_LANG_<lang>；只写 PACKAGE_* 会被 defconfig 丢弃
CONFIG_LUCI_LANG_zh_Hans=y
CONFIG_PACKAGE_luci-i18n-base-zh-cn=y
CONFIG_PACKAGE_luci-app-firewall=y
CONFIG_PACKAGE_luci-app-amlogic=y

# 旁路由：nftables + TPROXY（mosdns 53 / mihomo 7890+7893）
CONFIG_PACKAGE_kmod-nft-tproxy=y
CONFIG_PACKAGE_kmod-nft-socket=y
CONFIG_PACKAGE_nftables-json=y
CONFIG_PACKAGE_ip-full=y
# CONFIG_PACKAGE_ip-tiny is not set
CONFIG_PACKAGE_curl=y
CONFIG_PACKAGE_ca-bundle=y
CONFIG_PACKAGE_ca-certificates=y
CONFIG_PACKAGE_openssl-util=y

# magpie Bun 运行时依赖（libstdc++.so.6）
CONFIG_PACKAGE_libstdcpp=y

# Tailscale（tailnet 远程维护 / 唤醒）
CONFIG_PACKAGE_tailscale=y
CONFIG_PACKAGE_kmod-tun=y

# Cloudflare Tunnel（cloudflared；Token 从持久化分区读取，不写入固件）
CONFIG_PACKAGE_cloudflared=y

# eMMC / U 盘 / flippy 打包所需文件系统与分区工具
CONFIG_PACKAGE_kmod-fs-ext4=y
CONFIG_PACKAGE_kmod-fs-vfat=y
CONFIG_PACKAGE_kmod-fs-btrfs=y
CONFIG_PACKAGE_kmod-fs-f2fs=y
CONFIG_PACKAGE_kmod-fs-exfat=y
CONFIG_PACKAGE_kmod-nls-cp437=y
CONFIG_PACKAGE_kmod-nls-iso8859-1=y
CONFIG_PACKAGE_kmod-nls-utf8=y
CONFIG_PACKAGE_kmod-usb-storage=y
CONFIG_PACKAGE_kmod-usb3=y
CONFIG_PACKAGE_e2fsprogs=y
CONFIG_PACKAGE_dosfstools=y
CONFIG_PACKAGE_fdisk=y
CONFIG_PACKAGE_lsblk=y
CONFIG_PACKAGE_blkid=y
CONFIG_PACKAGE_block-mount=y
CONFIG_PACKAGE_partx-utils=y
CONFIG_PACKAGE_btrfs-progs=y
CONFIG_PACKAGE_f2fs-tools=y
CONFIG_PACKAGE_uuidgen=y
CONFIG_PACKAGE_jq=y
# zram 压缩内存（512MB lz4 swap；配置见 files/etc/config/system 与 files/etc/init.d/zram）
CONFIG_PACKAGE_kmod-zram=y
CONFIG_PACKAGE_zram-swap=y

# 精简固件 busybox 未启用 timeout applet（watchdog / 管理页需要）
CONFIG_PACKAGE_coreutils-timeout=y
CONFIG_PACKAGE_pv=y
CONFIG_PACKAGE_parted=y

# 网络基础
CONFIG_PACKAGE_kmod-tcp-bbr=y
CONFIG_PACKAGE_kmod-nf-flow=y
CONFIG_PACKAGE_kmod-ipt-offload=y
CONFIG_PACKAGE_wpad-basic-mbedtls=y
CONFIG_PACKAGE_openssh-sftp-server=y
CONFIG_PACKAGE_etherwake=y

# 不启用重型/不需要组件
# CONFIG_PACKAGE_docker is not set
# CONFIG_PACKAGE_dockerd is not set
# CONFIG_PACKAGE_containerd is not set
# CONFIG_PACKAGE_luci-app-dockerman is not set
# CONFIG_PACKAGE_luci-app-adguardhome is not set
# CONFIG_PACKAGE_vsftpd-alt is not set
# CONFIG_PACKAGE_ttyd is not set
# CONFIG_PACKAGE_aliyundrive-webdav is not set
EOF
