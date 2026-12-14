# N1 旁路由 net-stack（固件内置模板）

本目录随固件发布，首次开机后由 `/etc/init.d/n1-netstack` 调用 `setup.sh`
安装到持久化分区 `/mnt/mmcblk2p4/net-stack/`。安装是**幂等**的：只补齐缺失文件，
不会覆盖你已经改过的配置。

## 目录布局（安装后）

```
/mnt/mmcblk2p4/net-stack/
├── mihomo/
│   ├── mihomo               # 二进制（不随固件提供，可选下载）
│   ├── header.yaml          # 订阅固定头部（含本地随机 API 密钥）
│   ├── config.yaml          # 实际运行配置（header + 订阅追加段）
│   ├── .api-secret          # 9095 API 密钥（仅本地，勿提交/外传）
│   └── .sub-url             # 订阅地址（仅本地，需自行创建）
├── mosdns/
│   ├── mosdns               # 二进制（不随固件提供，可选下载）
│   ├── config/config.yaml   # 三段式分流（国内 DoH / 境外 DoH / 兜底）
│   ├── config/*.txt         # ads / whitelist / blacklist / china_domain_list
│   ├── rules/*.txt          # china_ip_list / gfw_domains
│   └── cache/*.dump         # 惰性缓存落盘
├── scripts/update-rules-and-sub.sh   # 每周自动更新（cron）
└── tproxy/setup-tproxy.sh            # nftables TPROXY 分流表
```

## 首次使用

1. 放好 `mihomo`、`mosdns` 的 aarch64 静态二进制（可运行
   `/usr/share/n1-netstack/install-binaries.sh` 自动下载最新版）。
2. 写入订阅地址（仅本地，不会进仓库）：
   ```sh
   printf '%s\n' 'https://你的订阅地址' > /mnt/mmcblk2p4/net-stack/mihomo/.sub-url
   chmod 600 /mnt/mmcblk2p4/net-stack/mihomo/.sub-url
   ```
3. 拉取全量规则与订阅并热加载：
   ```sh
   /mnt/mmcblk2p4/net-stack/scripts/update-rules-and-sub.sh --all
   ```
4. 重启或 `reboot`，或手动 `for s in mihomo mosdns n1-tproxy; do /etc/init.d/$s restart; done`。

## 默认分流行为

- LAN 静态地址 `192.168.5.3/24`，网关/DNS 指向主路由 `192.168.5.1`。
- 本机 DHCPv4/DHCPv6/RA 全部关闭，dnsmasq 不监听 53；mosdns 监听 `0.0.0.0:53`。
- mihomo：`mixed-port 7890` / `tproxy-port 7893` / API `9095`，仅入站代理不做 TUN。
- n1-tproxy：`table ip n1_tproxy`，仅 prerouting，国内 CIDR 与私网直连，其余 TCP/UDP
  打 fwmark 1 走 `127.0.0.1:7893`。
- 每周日 04:30 cron 自动更新规则与订阅，失败自动回滚。

## 安全

- 仓库是公开的：**不要**提交订阅 URL、`.api-secret`、Tailscale/SSH/Wi-Fi 凭据。
- `header.yaml` 里的 `__API_SECRET__` 只会在设备上替换为本地随机值。
- `config.yaml`（含节点信息）不会进仓库，只提交 `header.yaml` 模板。
