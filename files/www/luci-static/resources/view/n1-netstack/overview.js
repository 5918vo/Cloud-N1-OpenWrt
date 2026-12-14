'use strict';
'require view';
'require poll';
'require n1-netstack.api as n1api';

/*
 * Tab 1: N1 旁路由 3 层实时监控台（luci-app-n1-netstack V3）
 *   Layer 1: 顶部 5 张核心 KPI 监控卡（健康负载 / 三项资源水位 / DNS 实时指标 / 代理与穿透 / 模型网关与远程）
 *   Layer 2: 中段 2x3 服务监控矩阵（左侧灯带 / 运行中开关 / 开机自启开关 / PID+RSS 占比条 / 端口徽章 / 重启+配置直达）
 *   Layer 3: 底部双栏实时态势区（主链路双拓扑状态条 / Watchdog 心跳 + 3 条 Cron + 最近 8 条关键事件流）
 */

var SERVICES = [
	{ id: 'mosdns',      title: 'mosdns',      desc: 'DNS 分流与双缓存',   tab: 'dns' },
	{ id: 'mihomo',      title: 'mihomo',      desc: '代理内核与策略组',   tab: 'proxy' },
	{ id: 'n1-tproxy',   title: 'n1-tproxy',   desc: 'nftables 透明转发',  tab: 'proxy' },
	{ id: 'magpie',      title: 'magpie',      desc: '本机 AI 模型网关',   tab: 'magpie' },
	{ id: 'cloudflared', title: 'cloudflared', desc: 'Cloudflare 隧道',    tab: 'tunnel' },
	{ id: 'tailscale',   title: 'tailscale',   desc: 'Tailscale 远程组网', tab: 'tunnel' }
];

var STORAGE_KEY = 'n1_netstack_refresh_sec';

function readRefreshPref() {
	try {
		var v = window.localStorage.getItem(STORAGE_KEY);
		if (v === '0' || v === '5' || v === '10' || v === '30')
			return parseInt(v, 10);
	}
	catch (e) {}
	return 10;
}

function saveRefreshPref(sec) {
	try {
		window.localStorage.setItem(STORAGE_KEY, String(sec));
	}
	catch (e) {}
}

function slimBarClass(pct) {
	if (pct >= 85) return 'n1-bar-slim-fill danger';
	if (pct >= 70) return 'n1-bar-slim-fill warn';
	return 'n1-bar-slim-fill ok';
}

function fmtNum(n) {
	n = parseInt(n, 10) || 0;
	return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function tabHref(sub) {
	if (typeof L !== 'undefined' && typeof L.url === 'function')
		return L.url('admin/services/n1-netstack/' + sub);
	return '/cgi-bin/luci/admin/services/n1-netstack/' + sub;
}

function setHopState(hopRef, ok, subText) {
	if (!hopRef) return;
	hopRef.wrap.className = 'n1-topo-hop ' + (ok ? 'ok' : 'bad');
	hopRef.dot.className = 'n1-dot ' + (ok ? 'ok' : 'bad');
	if (typeof subText === 'string')
		hopRef.sub.textContent = subText;
}

function makeHop(title, initSub) {
	var dot = E('span', { 'class': 'n1-dot' });
	var sub = E('span', { 'class': 'n1-muted' }, initSub || '');
	var wrap = E('span', { 'class': 'n1-topo-hop' }, [
		dot,
		E('strong', {}, title),
		sub
	]);
	return { wrap: wrap, dot: dot, sub: sub };
}

return view.extend({
	data: null,
	refs: {},
	pollFn: null,
	refreshSec: 10,

	load: function() {
		this.refreshSec = readRefreshPref();
		return n1api.call('overview');
	},

	setupPoll: function(sec) {
		var self = this;
		if (this.pollFn) {
			poll.remove(this.pollFn);
			this.pollFn = null;
		}
		this.refreshSec = sec;
		saveRefreshPref(sec);
		if (sec > 0) {
			this.pollFn = function() {
				return self.refresh();
			};
			poll.add(this.pollFn, sec);
		}
	},

	refresh: function() {
		var self = this;
		return n1api.call('overview').then(function(data) {
			self.data = data;
			self.applyData();
			return data;
		});
	},

	buildServiceSummary: function(svcId, st, data) {
		var dns = data.dns_metrics || {};
		var prx = data.proxy_metrics || {};
		var mg = data.magpie_metrics || {};
		var ts = data.tailscale || {};
		var rules = data.rules || {};

		if (svcId === 'mosdns') {
			if (!st.running) return '服务已停止，局域网 DNS 解析不可用';
			var latStr = (dns.local_latency_ms >= 0) ? (dns.local_latency_ms + 'ms') : '超时';
			return '命中率 ' + (typeof dns.hit_rate === 'number' ? dns.hit_rate.toFixed(1) : '0.0')
				+ '% · ' + fmtNum(dns.query_total) + ' 次查询 · 本地 53 ' + latStr;
		}
		if (svcId === 'mihomo') {
			if (!st.running) return '服务已停止，7890/7893 代理不可用';
			return '7890 ' + (prx.port_7890_ok ? '就绪' : '未监听')
				+ ' · 7893 ' + (prx.port_7893_ok ? '就绪' : '未监听')
				+ (rules.last_update ? (' · 规则 ' + n1api.fmtAge(rules.age_s)) : '');
		}
		if (svcId === 'n1-tproxy') {
			if (!st.running) return 'nftables n1_tproxy 表未激活';
			return (prx.tproxy_mode === 'whitelist' ? '白名单模式' : '全屋黑名单模式')
				+ ' · ' + (prx.tproxy_rules_count || 0) + ' 条链规则 · ' + fmtNum(prx.tproxy_bypass_cidrs) + ' 国内段';
		}
		if (svcId === 'magpie') {
			if (!st.running) return '服务已停止，3425/3430 不可用';
			return (st.detail ? ('v' + st.detail.replace(/^v/, '') + ' · ') : '')
				+ (mg.model_count || 0) + ' 模型 · 今日 ' + fmtNum(mg.usage_today) + ' 次';
		}
		if (svcId === 'cloudflared') {
			if (!st.running) return '隧道已停止，公网入口离线';
			var hosts = Array.isArray(prx.cf_ingress_hosts) ? prx.cf_ingress_hosts.length : 0;
			return (prx.cf_ha_connections || 0) + '/' + (prx.cf_ha_target || 4) + ' HA 连接 · ' + hosts + ' 条公网域名';
		}
		if (svcId === 'tailscale') {
			if (!st.running) return 'tailscaled 未运行';
			var ip = (ts.ips && ts.ips.length) ? ts.ips[0] : '未分配 IP';
			return (ts.state || 'unknown') + ' · ' + ip + ' · ' + (ts.peer_count || 0) + ' Peers';
		}
		return st.detail || (st.running ? '运行正常' : '已停止');
	},

	applyData: function() {
		var self = this;
		var data = this.data || {};

		if (!data.ok) {
			this.refs.errBox.style.display = '';
			this.refs.errBox.textContent = data.message || '状态获取失败';
			return;
		}
		this.refs.errBox.style.display = 'none';
		this.refs.updBadge.style.display = data.update_running ? '' : 'none';
		this.refs.lastTs.textContent = data.ts ? ('最近刷新：' + data.ts.replace('T', ' ').slice(0, 19)) : '';

		var sys = data.system || {};
		var dns = data.dns_metrics || {};
		var prx = data.proxy_metrics || {};
		var mg = data.magpie_metrics || {};
		var ts = data.tailscale || {};
		var topo = data.topology || {};

		// ===== Layer 1: 5 KPI Cards =====
		var runCnt = (typeof data.running_count === 'number') ? data.running_count : 0;
		var totCnt = data.total_count || 6;
		this.refs.kpiHealthVal.textContent = runCnt + '/' + totCnt + ' 运行中';
		this.refs.kpiHealthPill.textContent = (runCnt === totCnt) ? '全栈健康' : '存在离线';
		this.refs.kpiHealthPill.className = 'n1-pill ' + ((runCnt === totCnt) ? 'ok' : (runCnt >= 4 ? 'warn' : 'bad'));
		this.refs.kpiUptime.textContent = 'Uptime：' + n1api.fmtUptime(sys.uptime_s) + '（OpenWrt ' + (data.openwrt || '—') + '）';
		this.refs.kpiLoad.textContent = 'CPU 负载 (1/5/15m)：' + (sys.load || '—');

		// KPI 2: Resource levels (RAM, /mnt/mmcblk2p4, /tmp)
		var memPct = parseInt(sys.mem_pct, 10) || 0;
		var stPct = parseInt(sys.storage_pct, 10) || 0;
		var tmpPct = parseInt(sys.tmp_pct, 10) || 0;

		this.refs.memText.textContent = n1api.fmtKb(sys.mem_used_kb) + ' / ' + n1api.fmtKb(sys.mem_total_kb) + ' (' + memPct + '%)';
		this.refs.memBar.style.width = Math.min(100, Math.max(0, memPct)) + '%';
		this.refs.memBar.className = slimBarClass(memPct);

		this.refs.stText.textContent = n1api.fmtKb(sys.storage_used_kb) + ' / ' + n1api.fmtKb(sys.storage_total_kb) + ' (' + stPct + '%)';
		this.refs.stBar.style.width = Math.min(100, Math.max(0, stPct)) + '%';
		this.refs.stBar.className = slimBarClass(stPct);

		this.refs.tmpText.textContent = n1api.fmtKb(sys.tmp_used_kb) + ' / ' + n1api.fmtKb(sys.tmp_total_kb) + ' (' + tmpPct + '%)';
		this.refs.tmpBar.style.width = Math.min(100, Math.max(0, tmpPct)) + '%';
		this.refs.tmpBar.className = slimBarClass(tmpPct);

		// KPI 3: Whole-home DNS real-time metrics
		var hitRate = (typeof dns.hit_rate === 'number') ? dns.hit_rate.toFixed(1) : '0.0';
		this.refs.kpiDnsVal.textContent = dns.reachable ? (hitRate + '%') : '离线';
		this.refs.kpiDnsPill.textContent = dns.reachable ? '缓存命中率' : ':9090 不可达';
		this.refs.kpiDnsPill.className = 'n1-pill ' + (dns.reachable ? 'ok' : 'bad');
		this.refs.kpiDnsQueries.textContent = '总查询：' + fmtNum(dns.query_total) + ' · 缓存条目：' + fmtNum(dns.size_current);
		this.refs.kpiDnsLat.textContent = '本地 53 延迟：' + (dns.local_latency_ms >= 0 ? (dns.local_latency_ms + ' ms') : '探测超时');

		// KPI 4: Proxy & Tunnel
		var cfHa = prx.cf_ha_connections || 0;
		var cfTgt = prx.cf_ha_target || 4;
		this.refs.kpiProxy7890.textContent = prx.port_7890_ok ? '7890 在线' : '7890 离线';
		this.refs.kpiProxy7890.className = 'n1-pill ' + (prx.port_7890_ok ? 'ok' : 'bad');
		this.refs.kpiProxyCf.textContent = cfHa + '/' + cfTgt + ' HA';
		this.refs.kpiProxyCf.className = 'n1-pill ' + (cfHa >= cfTgt ? 'ok' : (cfHa > 0 ? 'warn' : 'bad'));
		this.refs.kpiTproxyInfo.textContent = 'n1_tproxy：' + (prx.tproxy_active ? (prx.tproxy_rules_count + ' 条链规则') : '未激活');

		// KPI 5: Model Gateway & Remote
		this.refs.kpiMgVal.textContent = (mg.model_count || 0) + ' 模型';
		this.refs.kpiMgPill.textContent = mg.gateway_ok ? '3425 就绪' : '3425 离线';
		this.refs.kpiMgPill.className = 'n1-pill ' + (mg.gateway_ok ? 'ok' : 'bad');
		this.refs.kpiMgUsage.textContent = '调用量：今日 ' + fmtNum(mg.usage_today) + ' / 累计 ' + fmtNum(mg.usage_total);
		var tsIp = (ts.ips && ts.ips.length) ? ts.ips[0] : '—';
		this.refs.kpiTsLine.textContent = 'Tailscale：' + (ts.state || 'unknown') + ' · ' + tsIp;

		// ===== Layer 2: 2x3 Service Monitoring Matrix =====
		var memTotalKb = parseInt(sys.mem_total_kb, 10) || 1;
		SERVICES.forEach(function(svc) {
			var st = (data.services && data.services[svc.id]) || {};
			var ref = self.refs.cards[svc.id];
			if (!ref) return;

			var isUp = !!st.running;
			ref.card.className = 'n1-svc-card ' + (isUp ? 'is-up' : 'is-down');
			ref.dot.className = 'n1-dot ' + (isUp ? 'ok' : 'bad');
			ref.runSw.setRunning(isUp);
			ref.enableChk.checked = !!st.enabled;

			var rssKb = parseInt(st.rss_kb, 10) || 0;
			var rssPct = (isUp && rssKb > 0) ? Math.min(100, Math.max(2, Math.round(rssKb * 100 / memTotalKb))) : 0;
			var rssLabel = st.pid
				? ('PID ' + st.pid + ' · RSS ' + n1api.fmtKb(rssKb) + ' (' + ((rssKb * 100 / memTotalKb).toFixed(1)) + '%)')
				: (svc.id === 'n1-tproxy' ? (isUp ? '内核 nftables 规则表' : 'nft 表未加载') : '进程未运行');
			ref.rssText.textContent = rssLabel;
			ref.rssBar.style.width = rssPct + '%';
			ref.rssBar.className = (rssPct >= 35) ? 'n1-bar-slim-fill warn' : 'n1-bar-slim-fill';

			ref.portsWrap.innerHTML = '';
			var ports = Array.isArray(st.ports) ? st.ports : [];
			if (ports.length) {
				ports.forEach(function(p) {
					var label = /^\d+$/.test(String(p)) ? (':' + p) : String(p);
					ref.portsWrap.appendChild(E('span', { 'class': 'n1-port-badge' }, label));
				});
			}
			else {
				ref.portsWrap.appendChild(E('span', { 'class': 'n1-muted', 'style': 'font-size:82%' }, '无监听端口'));
			}

			var sumText = self.buildServiceSummary(svc.id, st, data);
			ref.summary.textContent = sumText;
			ref.summary.title = sumText;
		});

		// ===== Layer 3 Left: Main Path Topology =====
		setHopState(this.refs.topo.lan, true, '192.168.5.x');
		setHopState(this.refs.topo.mosdns, !!topo.lan_dns_ok,
			dns.local_latency_ms >= 0 ? (':53 · ' + dns.local_latency_ms + 'ms') : ':53');
		setHopState(this.refs.topo.tproxy, !!topo.tproxy_ok,
			prx.tproxy_active ? ('nft · ' + (prx.tproxy_rules_count || 0) + ' 规则') : '未加载');
		setHopState(this.refs.topo.mihomo, !!topo.mihomo_ok, ':7893 / :7890');

		setHopState(this.refs.topo.pub, !!topo.cf_ok, 'CF Edge');
		setHopState(this.refs.topo.cf, !!topo.cf_ok, cfHa + '/' + cfTgt + ' HA');
		setHopState(this.refs.topo.magpie, !!(topo.magpie_gw_ok && topo.magpie_web_ok), ':3425 / :3430');

		// ===== Layer 3 Right: Watchdog Heartbeat + 3 Crons + Recent 8 Events =====
		var wd = data.watchdog;
		if (wd && wd.ts) {
			var allWdOk = (wd.mosdns === 'ok' && wd.mihomo === 'ok' && wd['n1-tproxy'] === 'ok');
			this.refs.wdTs.textContent = '最近探活：' + wd.ts;
			this.refs.wdPill.textContent = allWdOk ? '探活正常' : '存在告警';
			this.refs.wdPill.className = 'n1-pill ' + (allWdOk ? 'ok' : 'warn');
			this.refs.wdDetail.textContent = 'mosdns=' + wd.mosdns + ' · mihomo=' + wd.mihomo + ' · n1-tproxy=' + wd['n1-tproxy'];
		}
		else {
			this.refs.wdTs.textContent = '最近探活：暂无记录';
			this.refs.wdPill.textContent = '未巡检';
			this.refs.wdPill.className = 'n1-pill warn';
			this.refs.wdDetail.textContent = '等待 Cron 触发或点击顶部「立即跑 Watchdog 自检」';
		}

		this.refs.cronWrap.innerHTML = '';
		var crons = Array.isArray(data.crons) ? data.crons : [];
		crons.forEach(function(c) {
			self.refs.cronWrap.appendChild(E('span', { 'class': 'n1-cron-chip' }, [
				E('span', { 'class': 'n1-dot ' + (c.enabled ? 'ok' : 'bad') }),
				E('strong', {}, c.label || c.id),
				E('span', { 'class': 'n1-muted n1-mono' }, c.schedule || '—')
			]));
		});

		var events = Array.isArray(data.recent_events) ? data.recent_events : [];
		this.refs.eventLog.textContent = events.length ? events.join('\n') : '暂无近期事件日志';
	},

	handleRestartSvc: function(svc) {
		var self = this;
		n1api.confirm('重启 ' + svc.title,
			'确认重启 ' + svc.title + '（' + svc.desc + '）？期间相关服务可能短暂中断数秒。',
			'确认重启', 'cbi-button-apply',
			function() {
				n1api.call('service-action', [ svc.id, 'restart' ]).then(function(res) {
					n1api.toast(svc.title + ' 重启：' + (res.message || (res.ok ? '成功' : '失败')),
						res.ok ? 'info' : 'danger');
					window.setTimeout(function() { self.refresh(); }, 1800);
				});
			});
	},

	handleAutostartToggle: function(svc, checkbox) {
		var self = this;
		var act = checkbox.checked ? 'enable' : 'disable';
		checkbox.disabled = true;
		n1api.call('service-action', [ svc.id, act ]).then(function(res) {
			checkbox.disabled = false;
			if (!res.ok) {
				checkbox.checked = !checkbox.checked;
				n1api.toast(svc.title + ' 自启切换失败：' + (res.message || '未知错误'), 'danger');
			}
			else {
				n1api.toast(svc.title + ' 已' + (act === 'enable' ? '开启' : '关闭') + '开机自启', 'info');
			}
			self.refresh();
		});
	},

	handleUpdate: function(ev) {
		var self = this;
		ev.target.disabled = true;
		n1api.call('update').then(function(res) {
			n1api.toast(res.message || '已提交更新任务', res.ok ? 'info' : 'warning');
			self.refresh();
		}).then(function() {
			ev.target.disabled = false;
		});
	},

	handleWatchdogRun: function(ev) {
		var self = this;
		ev.target.disabled = true;
		n1api.call('watchdog-run').then(function(res) {
			n1api.toast(res.message || 'Watchdog 自检完成', res.ok ? 'info' : 'warning');
			self.refresh();
		}).then(function() {
			ev.target.disabled = false;
		});
	},

	handleSpeedtest: function(ev) {
		var self = this;
		ev.target.disabled = true;
		this.refs.speedBadge.textContent = '测速中…';
		this.refs.speedBadge.className = 'n1-pill info';
		n1api.call('speedtest').then(function(res) {
			if (res.ok) {
				self.refs.speedBadge.textContent = '204: ' + res.latency_ms + ' ms';
				self.refs.speedBadge.className = 'n1-pill ok';
			}
			else {
				self.refs.speedBadge.textContent = '测速失败';
				self.refs.speedBadge.className = 'n1-pill bad';
			}
		}).then(function() {
			ev.target.disabled = false;
		});
	},

	render: function(initialData) {
		var self = this;
		this.data = initialData || {};
		this.refs = { cards: {}, topo: {} };

		this.refs.errBox = E('div', { 'class': 'alert-message warning', 'style': 'display:none' }, '');
		this.refs.updBadge = E('span', { 'class': 'label warning', 'style': 'display:none' }, '规则更新运行中');
		this.refs.lastTs = E('span', { 'class': 'n1-dash-ts' }, '');

		// KPI 1 refs
		this.refs.kpiHealthVal = E('div', { 'class': 'n1-kpi-val' }, '—/6');
		this.refs.kpiHealthPill = E('span', { 'class': 'n1-pill' }, '…');
		this.refs.kpiUptime = E('div', {}, 'Uptime：—');
		this.refs.kpiLoad = E('div', { 'class': 'n1-num' }, 'CPU 负载：—');

		// KPI 2 refs
		this.refs.memText = E('span', { 'class': 'n1-mono' }, '—');
		this.refs.memBar = E('div', { 'class': 'n1-bar-slim-fill', 'style': 'width:0%' });
		this.refs.stText = E('span', { 'class': 'n1-mono' }, '—');
		this.refs.stBar = E('div', { 'class': 'n1-bar-slim-fill', 'style': 'width:0%' });
		this.refs.tmpText = E('span', { 'class': 'n1-mono' }, '—');
		this.refs.tmpBar = E('div', { 'class': 'n1-bar-slim-fill', 'style': 'width:0%' });

		// KPI 3 refs
		this.refs.kpiDnsVal = E('div', { 'class': 'n1-kpi-val' }, '—%');
		this.refs.kpiDnsPill = E('span', { 'class': 'n1-pill' }, '…');
		this.refs.kpiDnsQueries = E('div', { 'class': 'n1-num' }, '总查询：—');
		this.refs.kpiDnsLat = E('div', { 'class': 'n1-num' }, '本地 53 延迟：—');

		// KPI 4 refs
		this.refs.kpiProxy7890 = E('span', { 'class': 'n1-pill' }, '7890 …');
		this.refs.kpiProxyCf = E('span', { 'class': 'n1-pill' }, '—/4 HA');
		this.refs.kpiTproxyInfo = E('div', { 'class': 'n1-num' }, 'n1_tproxy：—');
		this.refs.speedBadge = E('span', { 'class': 'n1-pill info' }, 'Google 204 未测');

		// KPI 5 refs
		this.refs.kpiMgVal = E('div', { 'class': 'n1-kpi-val' }, '— 模型');
		this.refs.kpiMgPill = E('span', { 'class': 'n1-pill' }, '…');
		this.refs.kpiMgUsage = E('div', { 'class': 'n1-num' }, '调用量：—');
		this.refs.kpiTsLine = E('div', { 'class': 'n1-num' }, 'Tailscale：—');

		var refreshSelect = E('select', {
			'class': 'cbi-input-select',
			'style': 'width:auto',
			'change': function(ev) {
				self.setupPoll(parseInt(ev.target.value, 10) || 0);
			}
		}, [
			E('option', { 'value': '5',  'selected': this.refreshSec === 5  ? 'selected' : null }, '自动刷新：5 秒'),
			E('option', { 'value': '10', 'selected': this.refreshSec === 10 ? 'selected' : null }, '自动刷新：10 秒'),
			E('option', { 'value': '30', 'selected': this.refreshSec === 30 ? 'selected' : null }, '自动刷新：30 秒'),
			E('option', { 'value': '0',  'selected': this.refreshSec === 0  ? 'selected' : null }, '自动刷新：关闭')
		]);

		// ===== Layer 1: Top 5 KPI Cards =====
		var kpiGrid = E('div', { 'class': 'n1-kpi-grid' }, [
			E('div', { 'class': 'n1-kpi-card' }, [
				E('div', { 'class': 'n1-kpi-top' }, [
					E('span', { 'class': 'n1-kpi-label' }, '系统健康与负载'),
					this.refs.kpiHealthPill
				]),
				this.refs.kpiHealthVal,
				E('div', { 'class': 'n1-kpi-sub' }, [
					this.refs.kpiUptime,
					this.refs.kpiLoad
				])
			]),
			E('div', { 'class': 'n1-kpi-card' }, [
				E('div', { 'class': 'n1-kpi-top' }, [
					E('span', { 'class': 'n1-kpi-label' }, '资源水位')
				]),
				E('div', { 'class': 'n1-res-list' }, [
					E('div', { 'class': 'n1-res-item' }, [
						E('div', { 'class': 'n1-res-head' }, [ E('span', {}, '内存'), this.refs.memText ]),
						E('div', { 'class': 'n1-bar-slim' }, [ this.refs.memBar ])
					]),
					E('div', { 'class': 'n1-res-item' }, [
						E('div', { 'class': 'n1-res-head' }, [ E('span', {}, '/mnt/mmcblk2p4'), this.refs.stText ]),
						E('div', { 'class': 'n1-bar-slim' }, [ this.refs.stBar ])
					]),
					E('div', { 'class': 'n1-res-item' }, [
						E('div', { 'class': 'n1-res-head' }, [ E('span', {}, '/tmp'), this.refs.tmpText ]),
						E('div', { 'class': 'n1-bar-slim' }, [ this.refs.tmpBar ])
					])
				])
			]),
			E('div', { 'class': 'n1-kpi-card' }, [
				E('div', { 'class': 'n1-kpi-top' }, [
					E('span', { 'class': 'n1-kpi-label' }, '全屋 DNS 实时指标'),
					this.refs.kpiDnsPill
				]),
				this.refs.kpiDnsVal,
				E('div', { 'class': 'n1-kpi-sub' }, [
					this.refs.kpiDnsQueries,
					this.refs.kpiDnsLat
				])
			]),
			E('div', { 'class': 'n1-kpi-card' }, [
				E('div', { 'class': 'n1-kpi-top' }, [
					E('span', { 'class': 'n1-kpi-label' }, '代理与穿透'),
					this.refs.kpiProxyCf
				]),
				E('div', { 'class': 'n1-kpi-row' }, [
					this.refs.kpiProxy7890,
					this.refs.speedBadge
				]),
				E('div', { 'class': 'n1-kpi-sub' }, [
					this.refs.kpiTproxyInfo,
					E('div', { 'style': 'margin-top:2px' }, [
						E('button', {
							'type': 'button',
							'class': 'btn cbi-button n1-btn-sm',
							'click': function(ev) { self.handleSpeedtest(ev); }
						}, '一键 204 测速')
					])
				])
			]),
			E('div', { 'class': 'n1-kpi-card' }, [
				E('div', { 'class': 'n1-kpi-top' }, [
					E('span', { 'class': 'n1-kpi-label' }, '模型网关与远程'),
					this.refs.kpiMgPill
				]),
				this.refs.kpiMgVal,
				E('div', { 'class': 'n1-kpi-sub' }, [
					this.refs.kpiMgUsage,
					this.refs.kpiTsLine
				])
			])
		]);

		// ===== Layer 2: 2x3 Service Monitoring Matrix =====
		var svcGrid = E('div', { 'class': 'n1-svc-grid' }, SERVICES.map(function(svc) {
			var dot = E('span', { 'class': 'n1-dot' });
			var runSw = n1api.runningSwitch(svc.id, {
				initial: false,
				onChanged: function() { self.refresh(); }
			});
			var enableChk = E('input', {
				'type': 'checkbox',
				'change': function() { self.handleAutostartToggle(svc, enableChk); }
			});
			var rssText = E('span', { 'class': 'n1-mono', 'style': 'font-size:82%' }, '—');
			var rssBar = E('div', { 'class': 'n1-bar-slim-fill', 'style': 'width:0%' });
			var portsWrap = E('div', { 'class': 'n1-svc-ports' });
			var summary = E('div', { 'class': 'n1-svc-summary' }, '载入中…');

			var card = E('div', { 'class': 'n1-svc-card' }, [
				E('div', { 'class': 'n1-svc-head' }, [
					E('div', { 'class': 'n1-svc-name-wrap' }, [
						E('div', { 'class': 'n1-svc-name' }, [ dot, E('span', {}, svc.title) ]),
						E('div', { 'class': 'n1-svc-sub' }, svc.desc)
					])
				]),
				E('div', { 'class': 'n1-svc-toggles' }, [
					runSw.el,
					E('label', { 'class': 'n1-auto-toggle', 'title': '设置 OpenWrt 开机自动启动' }, [
						enableChk,
						E('span', {}, '开机自启')
					])
				]),
				E('div', { 'class': 'n1-svc-rss' }, [
					rssText,
					E('div', { 'class': 'n1-bar-slim' }, [ rssBar ])
				]),
				portsWrap,
				summary,
				E('div', { 'class': 'n1-svc-foot' }, [
					E('button', {
						'type': 'button',
						'class': 'btn cbi-button cbi-button-action n1-btn-sm',
						'click': function() { self.handleRestartSvc(svc); }
					}, '重启'),
					E('a', {
						'class': 'n1-cfg-link',
						'href': tabHref(svc.tab)
					}, '配置 →')
				])
			]);

			self.refs.cards[svc.id] = {
				card: card,
				dot: dot,
				runSw: runSw,
				enableChk: enableChk,
				rssText: rssText,
				rssBar: rssBar,
				portsWrap: portsWrap,
				summary: summary
			};

			return card;
		}));

		// ===== Layer 3: Dual-Column Live Situation Area =====
		this.refs.topo.lan = makeHop('LAN', '192.168.5.x');
		this.refs.topo.mosdns = makeHop('mosdns', ':53');
		this.refs.topo.tproxy = makeHop('n1-tproxy', 'nft');
		this.refs.topo.mihomo = makeHop('mihomo', ':7893/:7890');

		this.refs.topo.pub = makeHop('公网', 'CF Edge');
		this.refs.topo.cf = makeHop('cloudflared', 'HA');
		this.refs.topo.magpie = makeHop('magpie', ':3425/:3430');

		this.refs.wdTs = E('span', { 'class': 'n1-muted n1-num', 'style': 'font-size:84%' }, '最近探活：—');
		this.refs.wdPill = E('span', { 'class': 'n1-pill' }, '…');
		this.refs.wdDetail = E('div', { 'class': 'n1-mono', 'style': 'font-size:84%' }, '—');
		this.refs.cronWrap = E('div', { 'class': 'n1-cron-list' });
		this.refs.eventLog = E('pre', { 'class': 'n1-event-list' }, '载入中…');

		var bottomGrid = E('div', { 'class': 'n1-bottom-grid' }, [
			// Left Column: Topology Status Bar
			E('div', { 'class': 'n1-panel' }, [
				E('div', { 'class': 'n1-panel-head' }, [
					E('h3', {}, '主链路拓扑状态'),
					E('span', { 'class': 'n1-muted', 'style': 'font-size:82%' }, '每跳实时健康探测')
				]),
				E('div', { 'class': 'n1-topo-group' }, [
					E('div', { 'class': 'n1-topo-title' }, '内网 DNS 与透明代理链路'),
					E('div', { 'class': 'n1-topo-chain' }, [
						this.refs.topo.lan.wrap,
						E('span', { 'class': 'n1-topo-arrow' }, '→'),
						this.refs.topo.mosdns.wrap,
						E('span', { 'class': 'n1-topo-arrow' }, '→'),
						this.refs.topo.tproxy.wrap,
						E('span', { 'class': 'n1-topo-arrow' }, '→'),
						this.refs.topo.mihomo.wrap
					])
				]),
				E('div', { 'class': 'n1-topo-group' }, [
					E('div', { 'class': 'n1-topo-title' }, '公网穿透与 AI 模型网关链路'),
					E('div', { 'class': 'n1-topo-chain' }, [
						this.refs.topo.pub.wrap,
						E('span', { 'class': 'n1-topo-arrow' }, '→'),
						this.refs.topo.cf.wrap,
						E('span', { 'class': 'n1-topo-arrow' }, '→'),
						this.refs.topo.magpie.wrap
					])
				])
			]),
			// Right Column: Watchdog Heartbeat & Event Stream
			E('div', { 'class': 'n1-panel' }, [
				E('div', { 'class': 'n1-panel-head' }, [
					E('h3', {}, 'Watchdog 心跳与近期事件流'),
					E('div', { 'class': 'n1-inline-row' }, [
						this.refs.wdPill,
						E('a', { 'class': 'n1-cfg-link', 'href': tabHref('ops') }, '完整日志 →')
					])
				]),
				E('div', { 'class': 'n1-inline-row', 'style': 'justify-content:space-between' }, [
					this.refs.wdTs,
					this.refs.wdDetail
				]),
				this.refs.cronWrap,
				this.refs.eventLog
			])
		]);

		var node = E('div', { 'class': 'cbi-map' }, [
			n1api.baseStyle(),
			n1api.dashboardCss(),
			E('div', { 'class': 'n1-dash-head' }, [
				E('h2', {}, 'N1 旁路由 — 实时监控台'),
				E('div', { 'class': 'n1-dash-tools' }, [
					this.refs.lastTs,
					this.refs.updBadge,
					E('button', {
						'class': 'btn cbi-button cbi-button-apply n1-btn-sm',
						'click': function(ev) { self.handleUpdate(ev); }
					}, '更新规则与订阅'),
					E('button', {
						'class': 'btn cbi-button cbi-button-action n1-btn-sm',
						'click': function(ev) { self.handleWatchdogRun(ev); }
					}, 'Watchdog 自检'),
					E('button', {
						'class': 'btn cbi-button n1-btn-sm',
						'click': function() { self.refresh(); }
					}, '刷新'),
					refreshSelect
				])
			]),
			this.refs.errBox,
			kpiGrid,
			E('div', { 'class': 'n1-section-bar' }, [
				E('h3', {}, '核心服务矩阵（6 模块实时启停与自启）'),
				E('span', { 'class': 'n1-muted', 'style': 'font-size:84%' }, '「运行中」控制当前启停，「开机自启」控制路由器重启后是否拉起')
			]),
			svcGrid,
			bottomGrid
		]);

		this.applyData();
		this.setupPoll(this.refreshSec);
		return node;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
