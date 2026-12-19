# 斐讯 N1 OpenWrt 固件

本项目使用 GitHub Actions 编译 OpenWrt 源码，并打包成适用于斐讯 N1（S905D）的刷机镜像。

- `main` 分支：Lean LEDE 源码（`coolsnowwolf/lede`）。
- `openwrt-25.12` 分支：官方 [openwrt/openwrt](https://github.com/openwrt/openwrt) `openwrt-25.12` 源码，用于 25.12 测试构建。

**[下载最新固件](https://github.com/huangqian8/Cloud-N1-OpenWrt/releases/latest)** · [查看构建记录](https://github.com/huangqian8/Cloud-N1-OpenWrt/actions/workflows/cloud-n1-openwrt.yaml)

## 编译方式

- **定时编译**　每周日北京时间 16:00 触发。
- **推送编译**　向 `main` 推送对 `script.sh`、`config.sh`、`.github/workflows/cloud-n1-openwrt.yaml` 或 `files/` 下文件的修改时触发。
- **手动编译**　在 Actions 页面选择 **Cloud N1 OpenWrt**，点击 **Run workflow**（`openwrt-25.12` 分支需选择该分支后手动触发）。

## 构建记录保留规则

保留最近 5 个 Release 和最近 5 次成功构建记录。连续失败时，保留每次失败的日志供排查。下一次构建成功后，自动清理此前已结束的失败或取消记录。

## 固件配置

编译目标为 ARM SystemReady（`armsr`），子目标为 64 位 `armv8`。完整编译选项见 [config.sh](config.sh)。

<details>
<summary>额外启用的插件</summary>

- `luci` + `luci-i18n-base-zh-cn`（25.12 为 JS 版 LuCI，默认 bootstrap 主题）
- `luci-app-amlogic`（在线更新/固件升级，ophub main 分支 JS 版）
- `tailscale`

</details>

<details>
<summary>已禁用的重型组件</summary>

- `docker` / `dockerd` / `containerd` / `runc` / `tini`
- `luci-app-docker`
- `luci-app-dockerman`
- `luci-app-adguardhome`
- `luci-app-vsftpd` / `vsftpd-alt`
- `ttyd`
- `aliyundrive-webdav`

</details>

<details>
<summary>保留的默认组件</summary>

- `luci-app-autoreboot`
- `luci-app-filetransfer`
- `luci-app-nlbwmon`
- `luci-app-ssr-plus`
  - `Include ChinaDNS-NG`
  - `Include MosDNS`
  - `Include Shadowsocks Simple Obfs Plugin`
  - `Include ShadowsocksR Libev Client`
- `luci-app-vlmcsd`
- `luci-app-wol`

</details>

<details>
<summary>必选组件</summary>

- `luci-app-firewall`

</details>

<details>
<summary>已禁用的组件和选项</summary>

- `luci-app-accesscontrol`
- `luci-app-arpbind`
- `luci-app-ddns`
- `Include rclone-webui`
- `Include rclone-ng (another webui)`
- `luci-app-turboacc`
  - `Include Flow Offload`
  - `Include Shortcut-FE CM`
  - `Include BBR CCA`
  - `Include Pdnsd`
- `UnblockNeteaseMusic Golang Version`
- `luci-app-upnp`
- `luci-app-vsftpd`

</details>

## 旁路由与在线更新（net-stack）

固件内置一套「黄金混合模式」旁路由默认值，编译即以 `files/` 覆盖到镜像：

- **网络**：LAN 静态 `192.168.5.3/24`，网关/DNS `192.168.5.1`；关闭 DHCPv4/DHCPv6/RA、
  dnsmasq 不占 53 端口，`lan` 区 `masq=1`，关闭 flow offloading。
- **在线更新**：`luci-app-amlogic` 预置固件源为本仓库（`5918vo/Cloud-N1-OpenWrt`，
  `*.img.gz`，内核取 `ophub/kernel`），可在 LuCI 里直接检查/更新。
- **DNS/代理栈**：`/usr/share/n1-netstack/` 提供 mosdns（三段式分流 + 国内/境外 DoH）、
  mihomo（mixed-port 7890 / tproxy 7893）、n1-tproxy（`table ip n1_tproxy`）与每周自动
  更新脚本模板。首次开机由 `/etc/init.d/n1-netstack` 幂等安装到持久化分区
  `/mnt/mmcblk2p4/net-stack/`，详见 [files/usr/share/n1-netstack/README.md](files/usr/share/n1-netstack/README.md)。
- **所需内核/软件包**：`kmod-nft-tproxy`、`kmod-nft-socket`、`ip-full`、`nftables-json`、
  `curl`、`ca-bundle`、`ca-certificates`、`tailscale`、`kmod-tun`。
- **探活自愈**：`scripts/n1-watchdog`（Rust 静态二进制，源码在 `scripts/n1-watchdog-src/`）每 2 分钟探活 mosdns/mihomo/n1-tproxy，连续两次
  失败才重启、10 分钟内最多重启 2 次，状态只写 `/tmp`；`update-rules-and-sub.sh` 运行期间
  自动避让。
- **管理页**：固件内置「服务 → N1 旁路由」（`luci-app-n1-netstack`，纯 JS、零常驻内存）：
  服务状态/PID/内存、单服务重启、一键更新规则与订阅、脱敏日志查看。后端
  `/usr/libexec/n1-netstack-ctl` 仅接受白名单子命令，rpcd ACL 只授权执行该脚本。
- **凭据不入库**：订阅 URL、`9095` API 密钥、Tailscale/SSH/Wi-Fi 凭据都不进仓库；
  `header.yaml` 仅保留 `__API_SECRET__` 占位，设备首次开机时生成随机密钥。
- **立即可用**：放好 aarch64 的 `mihomo`/`mosdns` 二进制（或用
  `/usr/share/n1-netstack/install-binaries.sh` 下载），写入 `mihomo/.sub-url` 后执行
  `update-rules-and-sub.sh --all`。

## 模型网关 magpie（可选）

固件内置 `/etc/init.d/magpie` 启动脚本，用于在 N1 上跑官方 [yetone/magpie-releases](https://github.com/yetone/magpie-releases) 的静态 `magpie-cli-linux-arm64`（musl 可直接运行，无需 Docker）。二进制较大（约 92 MB），**不随固件打包**，首次手动安装：

```sh
mkdir -p /mnt/mmcblk2p4/model-gateway/bin
# 在能访问 GitHub 的机器上下载后拷入，或：
wget -O /mnt/mmcblk2p4/model-gateway/bin/magpie \
  https://github.com/yetone/magpie-releases/releases/latest/download/magpie-cli-linux-arm64
chmod +x /mnt/mmcblk2p4/model-gateway/bin/magpie
/etc/init.d/magpie enable && /etc/init.d/magpie start
```

- 网关监听 `0.0.0.0:3425`（`MAGPIE_ADDR`），控制台 `http://<设备 IP>:3430`；不带 key 调 `/v1/models` 返回 `401`。
- 密钥都在持久化分区、权限 `600`：`.web-key`（控制台登录，首次启动自动生成 32 位十六进制）、`.gateway-key`（客户端调用；用 `magpie gateway-key add <名字>` 生成后自行保存）。
- 日志在 `/tmp/magpie.log`（启动横幅里的 `?k=` 链接会在 25 秒后擦除，避免密钥进日志）。
- 二进制缺失时服务优雅跳过，不报错。防火墙沿用 `lan` 与 `tailscale0` 放行、`wan` 拒绝。
- 出网代理：启动脚本已注入 `HTTP_PROXY/HTTPS_PROXY/ALL_PROXY=http://127.0.0.1:7890`，`NO_PROXY` 含回环、`192.168.5.0/24`、`172.16.0.0/12` 与 `.5918vo.cloud`。不设代理时订阅与插件下载会静默卡住（N1 直连境外 000、经 7890 才通）。
- 插件 provider（workbuddy / workbuddy-ai 等）还要两步：① **Bun 运行时**——OpenWrt 是 musl，必须用 `bun-linux-aarch64-musl`（glibc 版报 `libdl.so.2` 缺失），解开后放到 `.../config/magpie/runtimes/bun/<版本>/magpie-bun` 并 `chmod 755`（版本号看日志 `downloading Bun <版本>`；启动脚本检测到该文件会自动设 `MAGPIE_BUN`）；② 执行一次 `magpie plugin add workbuddy`，否则 `magpie plugin list` 显示 No plugins，`/v1/models` 里不会出现 `workbuddy/*`。
- ⚠️ 不映射到公网时必须加 Cloudflare Access 或等效强鉴权，否则等于把管理台暴露出去。

### magpie 自动更新（可选，推荐）

`files/usr/share/n1-netstack/scripts/update-magpie.sh`（现网部署到 `/mnt/mmcblk2p4/model-gateway/scripts/update-magpie.sh`，cron 每周日 05:00）从 `yetone/magpie-releases` 拉最新 `magpie-cli-linux-arm64`：

- 优先走本机 mihomo `http://127.0.0.1:7890`，不通自动降级直连；`--check` 只比对版本（零下载零重启），`--force` 可同版演练整条链路。
- 校验体积（>50 MB）、ELF 头、`--version` 含目标版本；备份当前二进制为 `bin/magpie.prev`（只留 1 份）后 `mv` 原子切换。
- 重启后最多轮询 15 秒探活（3425 返回 200 且 3430 返回 200/401）；失败自动恢复 `magpie.prev` 并再重启，记录 `[ROLLBACK]`、退出码非 0。
- 锁与日志都在 `/tmp`（`n1-magpie-update.lock`、`magpie-update.log` 600，超 200 行截断留 100 行），不写 eMMC、不打印任何 key。

## Cloudflare Tunnel（cloudflared）

25.12 固件内置 `cloudflared`（packages feed 的 `net/cloudflared`）；24.10 现网设备可直接 `opkg install cloudflared`。启动脚本 `/etc/init.d/cloudflared` 从持久化分区读 Token，**Token 不进固件、不进仓库**：

```sh
mkdir -p /mnt/mmcblk2p4/net-stack/cloudflared
printf '%s' '<Tunnel Token>' > /mnt/mmcblk2p4/net-stack/cloudflared/.tunnel-token
chmod 600 /mnt/mmcblk2p4/net-stack/cloudflared/.tunnel-token
/etc/init.d/cloudflared enable && /etc/init.d/cloudflared restart
```

- 两种凭据模式任选：① 本地凭据（`cloudflared tunnel create` 生成）：`/mnt/mmcblk2p4/net-stack/cloudflared/config.yml` + 其 `credentials-file` 指向的证书（均 `600`，目录 `700`）；② 远程托管 Token：上述 `.tunnel-token`。`config.yml` 存在时优先本地凭据模式，否则回退 Token 模式。
- Token 以 `TUNNEL_TOKEN` 环境变量传入，不出现在 `ps` 命令行；凭据缺失时服务安静退出，不报错也不反复重启。
- 日志在 `/tmp/cloudflared.log`；连上 Tunnel 后可用 `logread -e cloudflared` 或该日志确认。
- ⚠️ 把内网服务映射到公网时务必加 Cloudflare Access 或等效强鉴权，否则等于直接暴露。
- ⚠️ 升级 `cloudflared` 包会覆盖 `/etc/init.d/cloudflared`，升级后需要把本仓库模板放回（或改回用 `/etc/config/cloudflared` 的 token 选项）。

## 25.12 测试分支（`openwrt-25.12`）

从 `main` 拉出，仅用于验证 OpenWrt 25.12 线，不影响 `main` 与正式 Release：

- 源码切到官方 `openwrt/openwrt` 的 `openwrt-25.12` 分支，feeds 使用官方 `openwrt-25.12` 分支
- 25.12 同时支持 opkg（默认）与 apk（`CONFIG_USE_APK=y`）；当前保留 opkg 以兼容 `luci-app-amlogic` 与 flippy 打包流程
- 内置的旁路由/在线更新默认值与 `main` 分支一致（同一套 `files/`）
- Release tag 前缀 `25.12-`，`prerelease: true`，且本分支不执行 `Remove old Releases`（避免误删 `main` 的正式 Release）
- 首次登录请立即设置 root 密码

## 界面预览

<details>
<summary>查看 OpenWrt 管理界面截图</summary>

![斐讯 N1 的 OpenWrt 管理界面](snapshot.png)

</details>

## 更新日志

<details>
<summary>查看完整更新记录（2020–2026）</summary>

- 20260515 修改打包脚本，获取实际内核版本，输出到 release 说明
- 20250424 修正底层编译环境 `Ubuntu 20.04` 弃用造成的编译错误
- 20250303 修正 `actions/upload-artifact` 版本升级造成的编译错误
- 20240224 更新配置
- 20231129 更新内核版本 6.1.63，删除失效的插件
- 20231015 更新内核版本 6.1.57，集成 `PassWall`
- 20231013 更新截图
- 20231009 更新内核版本 6.1.56
- 20230915 修正 Github Action 空间不足导致的打包失败，更新内核版本 6.1.52
- 20230619 修正 Github Action 空间不足导致的打包失败，更新内核版本 6.1.34
- 20230525 更新配置
- 20230523 更新配置
- 20230211 修正 `set-output` 有效性造成的编译错误，更新内核版本 6.1.10
- 20230118 更新内核版本 6.1.6
- 20221031 更新内核版本 6.0.6
- 20220917 更新配置
- 20220814 更新内核版本 5.19.1
- 20220731 更新内核版本 5.18.15
- 20220620 更新内核版本 5.18.5
- 20220509 更新配置，更新内核版本 5.17.5
- 20220428 添加自动打包命令，生成刷机固件
- 20220427 更新配置，Release 默认保留3个
- 20220426 更新依赖安装命令，更新配置
- 20210827 更新配置，具体功能见截图
- 20210210 修正源码更新造成的编译错误，集成 `docker`。脚本文件调整
- 20201124 修正 `set-env` 有效性造成的编译错误
- 20200926 修正 `openclash` 编译错误
- 20200727 `docker` 兼容性造成编译错误，暂不集成

</details>

## 致谢

- OpenWrt 源码来自 [Lean 的 LEDE 项目](https://github.com/coolsnowwolf/lede)。
- 云编译脚本参考 [P3TERX 的 Actions-OpenWrt](https://github.com/P3TERX/Actions-OpenWrt)。
- 固件打包使用 [ophub/flippy-openwrt-actions](https://github.com/ophub/flippy-openwrt-actions)。
