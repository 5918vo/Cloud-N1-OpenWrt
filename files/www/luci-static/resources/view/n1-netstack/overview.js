'use strict';
'require view';
'require poll';
'require n1-netstack.api as n1api';

/*
 * Tab 1: N1 旁路由实时监控台（总览与自启）
 * 顶部状态栏 + 5 KPI 指标带 + 2x3 服务监控矩阵 + 底部链路拓扑与事件流
 */

var SERVICES = [
	{ id: 'mosdns',      title: 'mosdns',      desc: 'DNS 分流与双缓存',   tab: 'dns',    icon: 'dns' },
	{ id: 'mihomo',      title: 'mihomo',      desc: '代理内核与策略组',   tab: 'proxy',  icon: 'shield' },
	{ id: 'n1-tproxy',   title: 'n1-tproxy',   desc: 'nftables 透明转发',  tab: 'proxy',  icon: 'bolt' },
	{ id: 'magpie',      title: 'magpie',      desc: '本机 AI 模型网关',   tab: 'magpie', icon: 'sparkles' },
	{ id: 'cloudflared', title: 'cloudflared', desc: 'Cloudflare 隧道',    tab: 'tunnel', icon: 'cloud' },
	{ id: 'tailscale',   title: 'tailscale',   desc: 'Tailscale 远程组网', tab: 'tunnel', icon: 'network' }
];

var STORAGE_KEY = 'n1_netstack_refresh_sec';
var TREND_MAX_POINTS = 20;
var SVG_NS = 'http://www.w3.org/2000/svg';

function fmtRateKb(kbps) {
	var v = Number(kbps) || 0;
	if (v >= 1024) return (v / 1024).toFixed(2) + ' MB/s';
	if (v >= 100) return v.toFixed(0) + ' KB/s';
	return v.toFixed(1) + ' KB/s';
}

function fmtQps(qps) {
	var v = Number(qps) || 0;
	if (v >= 100) return v.toFixed(0) + ' q/s';
	return v.toFixed(1) + ' q/s';
}

function buildSmoothPath(pts) {
	if (!pts.length) return '';
	if (pts.length === 1) return 'M ' + pts[0].x.toFixed(1) + ' ' + pts[0].y.toFixed(1);
	var d = 'M ' + pts[0].x.toFixed(1) + ' ' + pts[0].y.toFixed(1);
	for (var i = 1; i < pts.length; i++) {
		var p0 = pts[i - 1];
		var p1 = pts[i];
		var cx = ((p0.x + p1.x) / 2).toFixed(1);
		d += ' C ' + cx + ' ' + p0.y.toFixed(1) + ', ' + cx + ' ' + p1.y.toFixed(1) + ', ' + p1.x.toFixed(1) + ' ' + p1.y.toFixed(1);
	}
	return d;
}

function renderTrendSvg(svgEl, seriesList, maxVal, ariaLabel) {
	while (svgEl.firstChild) svgEl.removeChild(svgEl.firstChild);
	svgEl.setAttribute('aria-label', ariaLabel || '实时趋势折线图');

	var W = 320;
	var H = 84;
	var padL = 4;
	var padR = 6;
	var padT = 8;
	var padB = 6;
	var plotW = W - padL - padR;
	var plotH = H - padT - padB;
	var baseY = padT + plotH;

	// 3 horizontal dashed reference gridlines
	[ 0, 0.5, 1 ].forEach(function(r) {
		var y = (padT + plotH * r).toFixed(1);
		var ln = document.createElementNS(SVG_NS, 'line');
		ln.setAttribute('x1', String(padL));
		ln.setAttribute('x2', String(W - padR));
		ln.setAttribute('y1', y);
		ln.setAttribute('y2', y);
		ln.setAttribute('class', 'n1-trend-gridline');
		svgEl.appendChild(ln);
	});

	var topScale = Math.max(maxVal || 0, 1);

	seriesList.forEach(function(s) {
		var vals = s.values || [];
		if (!vals.length) return;
		var pts = [];
		var n = vals.length;
		for (var i = 0; i < n; i++) {
			var x = (n === 1) ? (padL + plotW) : (padL + (plotW * i) / (n - 1));
			var ratio = Math.min(1, Math.max(0, (Number(vals[i]) || 0) / topScale));
			var y = baseY - ratio * plotH;
			pts.push({ x: x, y: y });
		}
		var lineD = buildSmoothPath(pts);

		if (s.area && pts.length >= 2) {
			var areaD = lineD
				+ ' L ' + pts[pts.length - 1].x.toFixed(1) + ' ' + baseY.toFixed(1)
				+ ' L ' + pts[0].x.toFixed(1) + ' ' + baseY.toFixed(1) + ' Z';
			var area = document.createElementNS(SVG_NS, 'path');
			area.setAttribute('d', areaD);
			area.setAttribute('class', 'n1-trend-area ' + s.cls);
			svgEl.appendChild(area);
		}

		if (pts.length >= 2) {
			var path = document.createElementNS(SVG_NS, 'path');
			path.setAttribute('d', lineD);
			path.setAttribute('class', 'n1-trend-line ' + s.cls);
			svgEl.appendChild(path);
		}

		var lastPt = pts[pts.length - 1];
		var dot = document.createElementNS(SVG_NS, 'circle');
		dot.setAttribute('cx', lastPt.x.toFixed(1));
		dot.setAttribute('cy', lastPt.y.toFixed(1));
		dot.setAttribute('r', '3');
		dot.setAttribute('class', 'n1-trend-dot ' + s.cls);
		svgEl.appendChild(dot);
	});
}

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

function tabHref(sub) {
	if (typeof L !== 'undefined' && typeof L.url === 'function')
		return L.url('admin/services/n1-netstack/' + sub);
	return '/cgi-bin/luci/admin/services/n1-netstack/' + sub;
}

function makeHop(title, initSub) {
	var dot = E('span', { 'class': 'n1-dot', 'aria-hidden': 'true' });
	var sub = E('span', { 'class': 'n1-muted n1-mono' }, initSub || '');
	var sr = E('span', { 'class': 'n1-sr-only' }, '状态未知');
	var wrap = E('span', { 'class': 'n1-topo-hop' }, [
		dot,
		E('strong', {}, title),
		sub,
		sr
	]);
	return { wrap: wrap, dot: dot, sub: sub, sr: sr };
}

function setHopState(hopRef, ok, subText) {
	if (!hopRef) return;
	hopRef.wrap.className = 'n1-topo-hop ' + (ok ? 'ok' : 'bad');
	hopRef.dot.className = 'n1-dot ' + (ok ? 'ok' : 'bad');
	hopRef.sr.textContent = ok ? '正常' : '异常';
	if (typeof subText === 'string')
		hopRef.sub.textContent = subText;
}

function makeProgressBar(label) {
	var fill = E('div', { 'class': 'n1-bar-slim-fill', 'style': 'width:0%' });
	var track = E('div', {
		'class': 'n1-bar-slim',
		'role': 'progressbar',
		'aria-label': label,
		'aria-valuemin': '0',
		'aria-valuemax': '100',
		'aria-valuenow': '0'
	}, [ fill ]);
	return { track: track, fill: fill };
}

function setProgressBar(bar, pct, cls) {
	var clamped = Math.min(100, Math.max(0, Math.round(pct || 0)));
	bar.fill.style.width = clamped + '%';
	bar.fill.className = cls || slimBarClass(clamped);
	bar.track.setAttribute('aria-valuenow', String(clamped));
}

return view.extend({
	data: null,
	wolData: null,
	refs: {},
	pollFn: null,
	refreshSec: 10,
	prevCounters: null,
	trendHistory: [],

	load: function() {
		this.refreshSec = readRefreshPref();
		return Promise.all([
			n1api.call('overview'),
			n1api.call('wol-list')
		]);
	},

	reloadWol: function() {
		var self = this;
		return n1api.call('wol-list').then(function(w) {
			self.wolData = w;
			self.renderWolList();
			return w;
		});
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
				return self.refresh(false);
			};
			poll.add(this.pollFn, sec);
		}
	},

	refresh: function(showSpin) {
		var self = this;
		var iconEl = this.refs.refreshIcon;
		if (showSpin && iconEl) iconEl.classList.add('n1-spin');
		return n1api.call('overview').then(function(data) {
			if (iconEl) iconEl.classList.remove('n1-spin');
			self.data = data;
			self.applyData();
			if (showSpin) self.reloadWol();
			return data;
		});
	},

	recordTrendSample: function(data) {
		if (!data || !data.ok) return;
		var rx = Number(data.net_rx_bytes);
		var tx = Number(data.net_tx_bytes);
		var q = Number(data.dns_total_queries);
		var tsMs = Number(data.ts_ms);
		if (isNaN(rx) || isNaN(tx) || isNaN(q) || isNaN(tsMs) || tsMs <= 0) return;

		if (this.prevCounters && tsMs > this.prevCounters.ts_ms) {
			var dtSec = (tsMs - this.prevCounters.ts_ms) / 1000;
			if (dtSec >= 0.25) {
				var dRx = Math.max(0, rx - this.prevCounters.rx);
				var dTx = Math.max(0, tx - this.prevCounters.tx);
				var dQ = Math.max(0, q - this.prevCounters.q);
				this.trendHistory.push({
					rx: dRx / 1024 / dtSec,
					tx: dTx / 1024 / dtSec,
					qps: dQ / dtSec
				});
				if (this.trendHistory.length > TREND_MAX_POINTS)
					this.trendHistory.shift();
			}
		}

		this.prevCounters = { rx: rx, tx: tx, q: q, ts_ms: tsMs };
		this.renderTrends();
	},

	renderTrends: function() {
		if (!this.refs.bwSvg || !this.refs.qpsSvg) return;
		var hist = this.trendHistory || [];
		var n = hist.length;

		if (n === 0) {
			this.refs.bwRxVal.textContent = 'RX —';
			this.refs.bwTxVal.textContent = 'TX —';
			this.refs.bwFoot.textContent = '等待下一次刷新采样计算实时带宽（0/' + TREND_MAX_POINTS + ' 点）';
			renderTrendSvg(this.refs.bwSvg, [], 1, 'LAN 实时带宽趋势图：正在采集首组基线样本');

			this.refs.qpsVal.textContent = '— q/s';
			this.refs.qpsFoot.textContent = '等待下一次刷新采样计算实时 QPS（0/' + TREND_MAX_POINTS + ' 点）';
			renderTrendSvg(this.refs.qpsSvg, [], 1, 'DNS 实时 QPS 趋势图：正在采集首组基线样本');
			return;
		}

		var rxVals = hist.map(function(p) { return p.rx; });
		var txVals = hist.map(function(p) { return p.tx; });
		var qpsVals = hist.map(function(p) { return p.qps; });
		var last = hist[n - 1];

		var bwPeak = 1;
		for (var i = 0; i < n; i++) {
			if (rxVals[i] > bwPeak) bwPeak = rxVals[i];
			if (txVals[i] > bwPeak) bwPeak = txVals[i];
		}
		var qpsPeak = 1;
		for (var j = 0; j < n; j++) {
			if (qpsVals[j] > qpsPeak) qpsPeak = qpsVals[j];
		}

		this.refs.bwRxVal.textContent = 'RX ' + fmtRateKb(last.rx);
		this.refs.bwTxVal.textContent = 'TX ' + fmtRateKb(last.tx);
		this.refs.bwFoot.textContent = '峰值 ' + fmtRateKb(bwPeak) + ' · 最近 ' + n + '/' + TREND_MAX_POINTS + ' 采样点（零写盘）';
		renderTrendSvg(
			this.refs.bwSvg,
			[
				{ values: rxVals, cls: 'rx', area: true },
				{ values: txVals, cls: 'tx', area: true }
			],
			bwPeak * 1.15,
			'LAN br-lan 实时带宽：当前下行 ' + fmtRateKb(last.rx) + '，上行 ' + fmtRateKb(last.tx) + '，峰值 ' + fmtRateKb(bwPeak)
		);

		this.refs.qpsVal.textContent = fmtQps(last.qps);
		this.refs.qpsFoot.textContent = '峰值 ' + fmtQps(qpsPeak) + ' · 最近 ' + n + '/' + TREND_MAX_POINTS + ' 采样点（mosdns）';
		renderTrendSvg(
			this.refs.qpsSvg,
			[
				{ values: qpsVals, cls: 'qps', area: true }
			],
			qpsPeak * 1.15,
			'DNS 实时 QPS：当前 ' + fmtQps(last.qps) + '，峰值 ' + fmtQps(qpsPeak)
		);
	},

	renderWolList: function() {
		var self = this;
		if (!this.refs.wolList) return;
		this.refs.wolList.innerHTML = '';

		var wd = this.wolData || {};
		if (this.refs.wolMethodPill) {
			if (wd.etherwake_available) {
				this.refs.wolMethodPill.textContent = 'etherwake 就绪';
				this.refs.wolMethodPill.className = 'n1-pill ok';
			}
			else if (wd.method === 'lua-udp-broadcast') {
				this.refs.wolMethodPill.textContent = 'UDP:9 兜底模式';
				this.refs.wolMethodPill.className = 'n1-pill info';
			}
			else {
				this.refs.wolMethodPill.textContent = '未就绪';
				this.refs.wolMethodPill.className = 'n1-pill warn';
			}
		}

		var hosts = Array.isArray(wd.hosts) ? wd.hosts : [];
		if (!hosts.length) {
			this.refs.wolList.appendChild(n1api.emptyState({
				icon: 'laptop',
				title: '暂无已保存的 WOL 主机',
				desc: '点击右上角「添加主机」登记 MAC 地址，即可一键远程唤醒局域网电脑。'
			}));
			return;
		}

		hosts.forEach(function(h) {
			var st = String(h.arp_state || 'OFFLINE').toUpperCase();
			var stPillCls = (st === 'REACHABLE' || st === 'DELAY') ? 'ok' : ((st === 'STALE') ? 'warn' : '');
			var stLabel = (st === 'REACHABLE' || st === 'DELAY') ? 'ARP 在线' : ((st === 'STALE') ? '待机/缓存' : '离线');

			var wakeBtn = E('button', {
				'type': 'button',
				'class': 'n1-btn n1-btn-primary n1-btn-sm has-icon',
				'aria-label': '立即唤醒 ' + (h.name || h.mac),
				'click': function() { self.handleWolWake(h, wakeBtn); }
			}, [ n1api.icon('power', 13), '立即唤醒' ]);

			var delBtn = E('button', {
				'type': 'button',
				'class': 'n1-btn n1-btn-danger-outline n1-btn-sm n1-btn-icon',
				'aria-label': '删除 WOL 主机 ' + (h.name || h.mac),
				'click': function() { self.handleWolDelete(h); }
			}, [ n1api.icon('trash', 13) ]);

			var metaParts = [ E('span', {}, h.mac || '—') ];
			if (h.ip || h.arp_ip)
				metaParts.push(E('span', {}, '· ' + (h.ip || h.arp_ip)));
			if (h.iface)
				metaParts.push(E('span', {}, '· ' + h.iface));

			self.refs.wolList.appendChild(E('div', { 'class': 'n1-wol-row' }, [
				E('div', { 'class': 'n1-wol-info' }, [
					E('div', { 'class': 'n1-wol-name' }, [
						n1api.icon('laptop', 15),
						E('span', {}, h.name || '未命名主机'),
						E('span', { 'class': 'n1-pill ' + stPillCls }, stLabel)
					]),
					E('div', { 'class': 'n1-wol-meta' }, metaParts)
				]),
				E('div', { 'class': 'n1-wol-actions' }, [ wakeBtn, delBtn ])
			]));
		});
	},

	handleWolWake: function(host, btnEl) {
		var label = host.name || host.mac;
		n1api.confirm(
			'立即唤醒「' + label + '」？',
			'将通过 ' + (host.iface || 'br-lan') + ' 向 MAC ' + host.mac + ' 发送 WOL 魔术包。目标主机需在 BIOS 与网卡设置中开启 Wake-on-LAN。',
			'发送唤醒包',
			'primary',
			function() {
				btnEl.disabled = true;
				n1api.callJson('wol-wake', { mac: host.mac, iface: host.iface || 'br-lan' }).then(function(res) {
					btnEl.disabled = false;
					n1api.toast(res.message || (res.ok ? ('已向 ' + label + ' 发送 WOL 唤醒包') : '发送 WOL 失败'),
						res.ok ? 'ok' : 'danger');
				});
			}
		);
	},

	handleWolDelete: function(host) {
		var self = this;
		var label = host.name || host.mac;
		n1api.confirm(
			'删除 WOL 主机「' + label + '」？',
			'仅从 N1 持久化唤醒列表移除该记录（' + host.mac + '），不会影响主机本身。',
			'删除',
			'danger',
			function() {
				n1api.callJson('wol-save', { action: 'delete', mac: host.mac }).then(function(res) {
					n1api.toast(res.ok ? ('已删除 ' + label) : (res.message || '删除失败'), res.ok ? 'ok' : 'danger');
					if (res.ok) self.reloadWol();
				});
			}
		);
	},

	handleWolAddModal: function() {
		var self = this;
		var nameId = n1api.uid('wol-name');
		var macId = n1api.uid('wol-mac');
		var ipId = n1api.uid('wol-ip');
		var errEl = E('div', { 'class': 'n1-field-error', 'style': 'display:none' }, '');

		var nameInput = E('input', {
			'id': nameId,
			'type': 'text',
			'class': 'n1-input',
			'placeholder': '例如：书房台式机 (.19)',
			'maxlength': '48'
		});
		var macInput = E('input', {
			'id': macId,
			'type': 'text',
			'class': 'n1-input is-mono',
			'placeholder': 'AA:BB:CC:DD:EE:FF',
			'spellcheck': 'false'
		});
		var ipInput = E('input', {
			'id': ipId,
			'type': 'text',
			'class': 'n1-input is-mono',
			'placeholder': '可选，例如 192.168.5.19',
			'spellcheck': 'false'
		});

		var saveBtn = E('button', {
			'type': 'button',
			'class': 'n1-btn n1-btn-primary',
			'click': function() {
				var name = (nameInput.value || '').trim();
				var mac = (macInput.value || '').trim();
				var ip = (ipInput.value || '').trim();
				if (!name) {
					errEl.textContent = '请输入主机备注名称';
					errEl.style.display = '';
					nameInput.focus();
					return;
				}
				if (!/^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$/.test(mac)) {
					errEl.textContent = 'MAC 地址格式无效，需为 XX:XX:XX:XX:XX:XX';
					errEl.style.display = '';
					macInput.focus();
					return;
				}
				errEl.style.display = 'none';
				saveBtn.disabled = true;
				n1api.callJson('wol-save', {
					action: 'add',
					name: name,
					mac: mac,
					ip: ip,
					iface: 'br-lan'
				}).then(function(res) {
					saveBtn.disabled = false;
					if (!res.ok) {
						errEl.textContent = res.message || '保存失败，请检查输入格式';
						errEl.style.display = '';
						return;
					}
					n1api.hideModal();
					n1api.toast('已添加 WOL 主机：' + name, 'ok');
					self.reloadWol();
				});
			}
		}, '保存主机');

		n1api.showModal({
			title: '添加 WOL 唤醒主机',
			body: [
				E('div', { 'class': 'n1-form' }, [
					n1api.formRow({ label: '主机名称', forId: nameId, control: nameInput }),
					n1api.formRow({ label: 'MAC 地址', forId: macId, control: macInput, hint: '6 组十六进制冒号分隔，如 AA:BB:CC:DD:EE:FF' }),
					n1api.formRow({ label: '局域网 IP（可选）', forId: ipId, control: ipInput })
				]),
				errEl
			],
			actions: [
				E('button', { 'type': 'button', 'class': 'n1-btn', 'click': function() { n1api.hideModal(); } }, '取消'),
				saveBtn
			],
			initialFocus: nameInput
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
			var latStr = (dns.local_latency_ms >= 0) ? (dns.local_latency_ms + ' ms') : '超时';
			return '命中率 ' + (typeof dns.hit_rate === 'number' ? dns.hit_rate.toFixed(1) : '0.0')
				+ '% · ' + n1api.fmtNum(dns.query_total) + ' 次查询 · 本地 53 ' + latStr;
		}
		if (svcId === 'mihomo') {
			if (!st.running) return '服务已停止，7890 / 7893 代理不可用';
			return '7890 ' + (prx.port_7890_ok ? '就绪' : '未监听')
				+ ' · 7893 ' + (prx.port_7893_ok ? '就绪' : '未监听')
				+ (rules.last_update ? (' · 规则更新于 ' + n1api.fmtAge(rules.age_s)) : '');
		}
		if (svcId === 'n1-tproxy') {
			if (!st.running) return 'nftables n1_tproxy 表未激活';
			return (prx.tproxy_mode === 'whitelist' ? '白名单模式' : '全屋黑名单模式')
				+ ' · ' + (prx.tproxy_rules_count || 0) + ' 条链规则 · ' + n1api.fmtNum(prx.tproxy_bypass_cidrs) + ' 国内段';
		}
		if (svcId === 'magpie') {
			if (!st.running) return '服务已停止，3425 / 3430 入口不可用';
			return (st.detail ? ('v' + st.detail.replace(/^v/, '') + ' · ') : '')
				+ (mg.model_count || 0) + ' 个模型 · 今日 ' + n1api.fmtNum(mg.usage_today) + ' 次调用';
		}
		if (svcId === 'cloudflared') {
			if (!st.running) return '隧道已停止，公网穿透入口离线';
			var hosts = Array.isArray(prx.cf_ingress_hosts) ? prx.cf_ingress_hosts.length : 0;
			return (prx.cf_ha_connections || 0) + '/' + (prx.cf_ha_target || 4) + ' HA 连接 · ' + hosts + ' 条公网域名';
		}
		if (svcId === 'tailscale') {
			if (!st.running) return 'tailscaled 进程未运行';
			var ip = (ts.ips && ts.ips.length) ? ts.ips[0] : '未分配 IP';
			return (ts.state || 'unknown') + ' · ' + ip + ' · ' + (ts.peer_count || 0) + ' 个节点';
		}
		return st.detail || (st.running ? '运行正常' : '已停止');
	},

	applyData: function() {
		var self = this;
		var data = this.data || {};

		if (!data.ok) {
			this.refs.errBox.style.display = '';
			this.refs.errText.textContent = data.message || '无法读取监控数据，请点击刷新重试';
			return;
		}
		this.refs.errBox.style.display = 'none';
		this.refs.updBadge.style.display = data.update_running ? '' : 'none';
		this.refs.lastTsText.textContent = data.ts ? data.ts.replace('T', ' ').slice(0, 19) : '—';

		var sys = data.system || {};
		var dns = data.dns_metrics || {};
		var prx = data.proxy_metrics || {};
		var mg = data.magpie_metrics || {};
		var ts = data.tailscale || {};
		var topo = data.topology || {};

		// ===== Layer 1: 5 KPI Cards =====
		var runCnt = (typeof data.running_count === 'number') ? data.running_count : 0;
		var totCnt = data.total_count || 6;
		this.refs.kpiHealthVal.textContent = runCnt + ' / ' + totCnt;
		this.refs.kpiHealthPill.textContent = (runCnt === totCnt) ? '全栈健康' : '存在离线';
		this.refs.kpiHealthPill.className = 'n1-pill ' + ((runCnt === totCnt) ? 'ok' : (runCnt >= 4 ? 'warn' : 'bad'));
		this.refs.kpiUptime.textContent = '运行 ' + n1api.fmtUptime(sys.uptime_s) + ' · OpenWrt ' + (data.openwrt || '—');
		this.refs.kpiLoad.textContent = '负载 1/5/15m：' + (sys.load || '—');

		var memPct = parseInt(sys.mem_pct, 10) || 0;
		var stPct = parseInt(sys.storage_pct, 10) || 0;
		var tmpPct = parseInt(sys.tmp_pct, 10) || 0;

		this.refs.memText.textContent = n1api.fmtKb(sys.mem_used_kb) + ' / ' + n1api.fmtKb(sys.mem_total_kb) + ' (' + memPct + '%)';
		setProgressBar(this.refs.memBar, memPct);

		this.refs.stText.textContent = n1api.fmtKb(sys.storage_used_kb) + ' / ' + n1api.fmtKb(sys.storage_total_kb) + ' (' + stPct + '%)';
		setProgressBar(this.refs.stBar, stPct);

		this.refs.tmpText.textContent = n1api.fmtKb(sys.tmp_used_kb) + ' / ' + n1api.fmtKb(sys.tmp_total_kb) + ' (' + tmpPct + '%)';
		setProgressBar(this.refs.tmpBar, tmpPct);

		var hitRate = (typeof dns.hit_rate === 'number') ? dns.hit_rate.toFixed(1) : '0.0';
		this.refs.kpiDnsVal.textContent = dns.reachable ? (hitRate + '%') : '离线';
		this.refs.kpiDnsPill.textContent = dns.reachable ? '命中率' : ':9090 不可达';
		this.refs.kpiDnsPill.className = 'n1-pill ' + (dns.reachable ? 'ok' : 'bad');
		this.refs.kpiDnsQueries.textContent = '查询 ' + n1api.fmtNum(dns.query_total) + ' · 缓存 ' + n1api.fmtNum(dns.size_current) + ' 条';
		this.refs.kpiDnsLat.textContent = '本地 53 延迟：' + (dns.local_latency_ms >= 0 ? (dns.local_latency_ms + ' ms') : '探测超时');

		var cfHa = prx.cf_ha_connections || 0;
		var cfTgt = prx.cf_ha_target || 4;
		this.refs.kpiProxy7890.textContent = prx.port_7890_ok ? '7890 在线' : '7890 离线';
		this.refs.kpiProxy7890.className = 'n1-pill ' + (prx.port_7890_ok ? 'ok' : 'bad');
		this.refs.kpiProxyCf.textContent = cfHa + '/' + cfTgt + ' HA';
		this.refs.kpiProxyCf.className = 'n1-pill ' + (cfHa >= cfTgt ? 'ok' : (cfHa > 0 ? 'warn' : 'bad'));
		this.refs.kpiTproxyInfo.textContent = 'n1_tproxy：' + (prx.tproxy_active ? (prx.tproxy_rules_count + ' 条链规则') : '未激活');

		this.refs.kpiMgVal.textContent = (mg.model_count || 0) + ' 模型';
		this.refs.kpiMgPill.textContent = mg.gateway_ok ? '3425 就绪' : '3425 离线';
		this.refs.kpiMgPill.className = 'n1-pill ' + (mg.gateway_ok ? 'ok' : 'bad');
		this.refs.kpiMgUsage.textContent = '调用：今日 ' + n1api.fmtNum(mg.usage_today) + ' / 累计 ' + n1api.fmtNum(mg.usage_total);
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
			ref.autoSw.setChecked(!!st.enabled);

			var rssKb = parseInt(st.rss_kb, 10) || 0;
			var rssPct = (isUp && rssKb > 0) ? Math.min(100, Math.max(2, Math.round(rssKb * 100 / memTotalKb))) : 0;
			var rssLabel = st.pid
				? ('PID ' + st.pid + ' · RSS ' + n1api.fmtKb(rssKb) + ' (' + ((rssKb * 100 / memTotalKb).toFixed(1)) + '%)')
				: (svc.id === 'n1-tproxy' ? (isUp ? '内核 nftables 规则表已激活' : 'nft 规则表未加载') : '进程未运行');
			ref.rssText.textContent = rssLabel;
			setProgressBar(ref.rssBar, rssPct, (rssPct >= 35) ? 'n1-bar-slim-fill warn' : 'n1-bar-slim-fill');

			ref.portsWrap.innerHTML = '';
			var ports = Array.isArray(st.ports) ? st.ports : [];
			if (ports.length) {
				ports.forEach(function(p) {
					var label = /^\d+$/.test(String(p)) ? (':' + p) : String(p);
					ref.portsWrap.appendChild(E('span', { 'class': 'n1-port-badge' }, label));
				});
			}
			else {
				ref.portsWrap.appendChild(E('span', { 'class': 'n1-muted' }, '无监听端口'));
			}

			var sumText = self.buildServiceSummary(svc.id, st, data);
			ref.summary.textContent = sumText;
			ref.summary.title = sumText;
		});

		// ===== Layer 3 Left: Main Path Topology =====
		setHopState(this.refs.topo.lan, true, '192.168.5.x');
		setHopState(this.refs.topo.mosdns, !!topo.lan_dns_ok,
			dns.local_latency_ms >= 0 ? (':53 · ' + dns.local_latency_ms + ' ms') : ':53');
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
			this.refs.wdDetail.textContent = '等待 Cron 触发，或点击顶部「运行自检」立即探活';
		}

		this.refs.cronWrap.innerHTML = '';
		var crons = Array.isArray(data.crons) ? data.crons : [];
		crons.forEach(function(c) {
			self.refs.cronWrap.appendChild(E('span', { 'class': 'n1-cron-chip' }, [
				E('span', { 'class': 'n1-dot ' + (c.enabled ? 'ok' : 'bad'), 'aria-hidden': 'true' }),
				E('strong', {}, c.label || c.id),
				E('span', { 'class': 'n1-muted n1-mono' }, c.schedule || '—'),
				E('span', { 'class': 'n1-sr-only' }, c.enabled ? '已启用' : '已停用')
			]));
		});

		var events = Array.isArray(data.recent_events) ? data.recent_events : [];
		this.refs.eventLog.textContent = events.length ? events.join('\n') : '暂无近期事件记录';

		this.recordTrendSample(data);
	},

	handleRestartSvc: function(svc) {
		var self = this;
		n1api.confirm(
			'重启 ' + svc.title + '？',
			'重启 ' + svc.title + '（' + svc.desc + '）期间，相关连接会短暂中断数秒并自动恢复。',
			'重启 ' + svc.title,
			'primary',
			function() {
				n1api.call('service-action', [ svc.id, 'restart' ]).then(function(res) {
					n1api.toast(res.ok ? (svc.title + ' 已重启') : (svc.title + ' 重启失败：' + (res.message || '请查看服务日志')),
						res.ok ? 'ok' : 'danger');
					window.setTimeout(function() { self.refresh(false); }, 1800);
				});
			}
		);
	},

	handleAutostartToggle: function(svc, wantEnable, setState, btnEl) {
		var self = this;
		var act = wantEnable ? 'enable' : 'disable';
		btnEl.disabled = true;
		n1api.call('service-action', [ svc.id, act ]).then(function(res) {
			btnEl.disabled = false;
			if (!res.ok) {
				setState(!wantEnable);
				n1api.toast(svc.title + ' 自启切换失败：' + (res.message || '请稍后重试'), 'danger');
			}
			else {
				setState(wantEnable);
				n1api.toast(svc.title + (wantEnable ? ' 已开启开机自启' : ' 已关闭开机自启'), 'ok');
			}
			self.refresh(false);
		});
	},

	handleUpdate: function(ev) {
		var self = this;
		var btn = ev.currentTarget;
		btn.disabled = true;
		n1api.call('update').then(function(res) {
			n1api.toast(res.message || '已提交规则与订阅更新任务', res.ok ? 'ok' : 'warning');
			self.refresh(false);
		}).then(function() {
			btn.disabled = false;
		});
	},

	handleWatchdogRun: function(ev) {
		var self = this;
		var btn = ev.currentTarget;
		btn.disabled = true;
		n1api.call('watchdog-run').then(function(res) {
			n1api.toast(res.message || 'Watchdog 自检完成', res.ok ? 'ok' : 'warning');
			self.refresh(false);
		}).then(function() {
			btn.disabled = false;
		});
	},

	handleSpeedtest: function(ev) {
		var self = this;
		var btn = ev.currentTarget;
		btn.disabled = true;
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
				n1api.toast(res.message || '代理测速失败，请检查 mihomo 节点状态', 'warning');
			}
		}).then(function() {
			btn.disabled = false;
		});
	},

	render: function(initial) {
		var self = this;
		if (Array.isArray(initial)) {
			this.data = initial[0] || {};
			this.wolData = initial[1] || {};
		}
		else {
			this.data = initial || {};
			this.wolData = {};
		}
		this.refs = { cards: {}, topo: {} };
		this.prevCounters = null;
		this.trendHistory = [];

		this.refs.doctorPanel = n1api.createDoctorPanel({ collapsible: true });

		this.refs.errText = E('span', {}, '');
		this.refs.errBox = E('div', { 'class': 'n1-alert bad', 'role': 'alert', 'style': 'display:none' }, [
			n1api.icon('error', 16),
			this.refs.errText
		]);
		this.refs.updBadge = E('span', { 'class': 'n1-pill warn', 'style': 'display:none' }, '规则更新中');
		this.refs.lastTsText = E('span', {}, '—');
		this.refs.lastTs = E('span', { 'class': 'n1-dash-ts', 'aria-live': 'polite' }, [
			n1api.icon('clock', 14),
			this.refs.lastTsText
		]);

		// KPI 1 refs
		this.refs.kpiHealthVal = E('div', { 'class': 'n1-kpi-val' }, '— / 6');
		this.refs.kpiHealthPill = E('span', { 'class': 'n1-pill' }, '载入中');
		this.refs.kpiUptime = E('div', {}, '运行：—');
		this.refs.kpiLoad = E('div', { 'class': 'n1-num' }, '负载：—');

		// KPI 2 refs
		this.refs.memText = E('span', { 'class': 'n1-mono' }, '—');
		this.refs.memBar = makeProgressBar('内存占用率');
		this.refs.stText = E('span', { 'class': 'n1-mono' }, '—');
		this.refs.stBar = makeProgressBar('/mnt/mmcblk2p4 存储占用率');
		this.refs.tmpText = E('span', { 'class': 'n1-mono' }, '—');
		this.refs.tmpBar = makeProgressBar('/tmp 临时存储占用率');

		// KPI 3 refs
		this.refs.kpiDnsVal = E('div', { 'class': 'n1-kpi-val' }, '—%');
		this.refs.kpiDnsPill = E('span', { 'class': 'n1-pill' }, '载入中');
		this.refs.kpiDnsQueries = E('div', { 'class': 'n1-num' }, '查询：—');
		this.refs.kpiDnsLat = E('div', { 'class': 'n1-num' }, '本地 53 延迟：—');

		// KPI 4 refs
		this.refs.kpiProxy7890 = E('span', { 'class': 'n1-pill' }, '7890 —');
		this.refs.kpiProxyCf = E('span', { 'class': 'n1-pill' }, '—/4 HA');
		this.refs.kpiTproxyInfo = E('div', { 'class': 'n1-num' }, 'n1_tproxy：—');
		this.refs.speedBadge = E('span', { 'class': 'n1-pill info' }, '204 未测');

		// KPI 5 refs
		this.refs.kpiMgVal = E('div', { 'class': 'n1-kpi-val' }, '— 模型');
		this.refs.kpiMgPill = E('span', { 'class': 'n1-pill' }, '载入中');
		this.refs.kpiMgUsage = E('div', { 'class': 'n1-num' }, '调用：—');
		this.refs.kpiTsLine = E('div', { 'class': 'n1-num' }, 'Tailscale：—');

		var refreshSelectId = n1api.uid('refresh');
		var refreshSelect = E('select', {
			'id': refreshSelectId,
			'class': 'n1-select n1-select-auto',
			'aria-label': '自动刷新频率',
			'change': function(ev) {
				self.setupPoll(parseInt(ev.target.value, 10) || 0);
			}
		}, [
			E('option', { 'value': '5',  'selected': this.refreshSec === 5  ? 'selected' : null }, '每 5 秒刷新'),
			E('option', { 'value': '10', 'selected': this.refreshSec === 10 ? 'selected' : null }, '每 10 秒刷新'),
			E('option', { 'value': '30', 'selected': this.refreshSec === 30 ? 'selected' : null }, '每 30 秒刷新'),
			E('option', { 'value': '0',  'selected': this.refreshSec === 0  ? 'selected' : null }, '暂停自动刷新')
		]);

		this.refs.refreshIcon = n1api.icon('refresh', 15);

		// ===== Layer 1: Top 5 KPI Cards =====
		var kpiGrid = E('section', { 'class': 'n1-kpi-grid', 'aria-label': '核心指标总览' }, [
			E('div', { 'class': 'n1-kpi-card' }, [
				E('div', { 'class': 'n1-kpi-top' }, [
					E('span', { 'class': 'n1-kpi-label' }, [ n1api.icon('activity', 14), '系统健康' ]),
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
					E('span', { 'class': 'n1-kpi-label' }, [ n1api.icon('server', 14), '资源水位' ])
				]),
				E('div', { 'class': 'n1-res-list' }, [
					E('div', { 'class': 'n1-res-item' }, [
						E('div', { 'class': 'n1-res-head' }, [ E('span', {}, '内存'), this.refs.memText ]),
						this.refs.memBar.track
					]),
					E('div', { 'class': 'n1-res-item' }, [
						E('div', { 'class': 'n1-res-head' }, [ E('span', {}, '数据盘'), this.refs.stText ]),
						this.refs.stBar.track
					]),
					E('div', { 'class': 'n1-res-item' }, [
						E('div', { 'class': 'n1-res-head' }, [ E('span', {}, '/tmp'), this.refs.tmpText ]),
						this.refs.tmpBar.track
					])
				])
			]),
			E('div', { 'class': 'n1-kpi-card' }, [
				E('div', { 'class': 'n1-kpi-top' }, [
					E('span', { 'class': 'n1-kpi-label' }, [ n1api.icon('dns', 14), '全屋 DNS' ]),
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
					E('span', { 'class': 'n1-kpi-label' }, [ n1api.icon('shield', 14), '代理与穿透' ]),
					this.refs.kpiProxyCf
				]),
				E('div', { 'class': 'n1-kpi-row' }, [
					this.refs.kpiProxy7890,
					this.refs.speedBadge
				]),
				E('div', { 'class': 'n1-kpi-sub' }, [
					this.refs.kpiTproxyInfo,
					E('div', { 'style': 'margin-top:4px' }, [
						E('button', {
							'type': 'button',
							'class': 'n1-btn n1-btn-sm has-icon',
							'click': function(ev) { self.handleSpeedtest(ev); }
						}, [ n1api.icon('bolt', 13), '204 测速' ])
					])
				])
			]),
			E('div', { 'class': 'n1-kpi-card' }, [
				E('div', { 'class': 'n1-kpi-top' }, [
					E('span', { 'class': 'n1-kpi-label' }, [ n1api.icon('sparkles', 14), '网关与组网' ]),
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
			var dot = E('span', { 'class': 'n1-dot', 'aria-hidden': 'true' });
			var runSw = n1api.runningSwitch(svc.id, {
				initial: false,
				onChanged: function() { self.refresh(false); }
			});
			var autoSw = n1api.makeSwitch({
				initial: false,
				neutral: true,
				onLabel: '自启开',
				offLabel: '自启关',
				ariaLabel: svc.title + ' 开机自启',
				onToggle: function(wantEnable, setState, btnEl) {
					self.handleAutostartToggle(svc, wantEnable, setState, btnEl);
				}
			});
			var rssText = E('span', { 'class': 'n1-svc-rss-text' }, '—');
			var rssBar = makeProgressBar(svc.title + ' 内存占比');
			var portsWrap = E('div', { 'class': 'n1-svc-ports' });
			var summary = E('div', { 'class': 'n1-svc-summary' }, '载入中…');

			var card = E('article', { 'class': 'n1-svc-card', 'aria-label': svc.title + ' 服务卡片' }, [
				E('div', { 'class': 'n1-svc-head' }, [
					E('div', { 'class': 'n1-svc-name-wrap' }, [
						E('div', { 'class': 'n1-svc-name' }, [ dot, n1api.icon(svc.icon, 15), E('span', {}, svc.title) ]),
						E('div', { 'class': 'n1-svc-sub' }, svc.desc)
					])
				]),
				E('div', { 'class': 'n1-svc-toggles' }, [
					runSw.el,
					autoSw.el
				]),
				E('div', { 'class': 'n1-svc-rss' }, [
					rssText,
					rssBar.track
				]),
				portsWrap,
				summary,
				E('div', { 'class': 'n1-svc-foot' }, [
					E('button', {
						'type': 'button',
						'class': 'n1-btn n1-btn-sm has-icon',
						'aria-label': '重启 ' + svc.title,
						'click': function() { self.handleRestartSvc(svc); }
					}, [ n1api.icon('restart', 13), '重启' ]),
					E('a', {
						'class': 'n1-btn n1-btn-sm n1-btn-link',
						'href': tabHref(svc.tab),
						'aria-label': '前往 ' + svc.title + ' 配置页'
					}, [ '前往配置', n1api.icon('chevron-right', 14) ])
				])
			]);

			self.refs.cards[svc.id] = {
				card: card,
				dot: dot,
				runSw: runSw,
				autoSw: autoSw,
				rssText: rssText,
				rssBar: rssBar,
				portsWrap: portsWrap,
				summary: summary
			};

			return card;
		}));

		// ===== Layer 2.5: Realtime Trends (Pure SVG) + One-Click WOL =====
		this.refs.bwRxVal = E('span', {}, 'RX —');
		this.refs.bwTxVal = E('span', {}, 'TX —');
		this.refs.bwFoot = E('span', {}, '');
		this.refs.bwSvg = document.createElementNS(SVG_NS, 'svg');
		this.refs.bwSvg.setAttribute('viewBox', '0 0 320 84');
		this.refs.bwSvg.setAttribute('preserveAspectRatio', 'none');
		this.refs.bwSvg.setAttribute('class', 'n1-trend-svg');
		this.refs.bwSvg.setAttribute('role', 'img');
		this.refs.bwSvg.setAttribute('aria-label', 'LAN 实时带宽趋势图');

		this.refs.qpsVal = E('span', {}, '— q/s');
		this.refs.qpsFoot = E('span', {}, '');
		this.refs.qpsSvg = document.createElementNS(SVG_NS, 'svg');
		this.refs.qpsSvg.setAttribute('viewBox', '0 0 320 84');
		this.refs.qpsSvg.setAttribute('preserveAspectRatio', 'none');
		this.refs.qpsSvg.setAttribute('class', 'n1-trend-svg');
		this.refs.qpsSvg.setAttribute('role', 'img');
		this.refs.qpsSvg.setAttribute('aria-label', 'DNS 实时 QPS 趋势图');

		this.refs.wolMethodPill = E('span', { 'class': 'n1-pill' }, '载入中');
		this.refs.wolList = E('div', { 'class': 'n1-wol-list' });

		var midGrid = E('div', { 'class': 'n1-mid-grid' }, [
			E('section', { 'class': 'n1-panel', 'aria-label': '实时带宽与 DNS QPS 趋势' }, [
				E('div', { 'class': 'n1-panel-head' }, [
					E('h3', {}, [ n1api.icon('chart', 16), '实时带宽与 DNS 趋势' ]),
					E('span', { 'class': 'n1-muted' }, '内存环形缓冲 · 零写盘')
				]),
				E('div', { 'class': 'n1-trend-stack' }, [
					E('div', { 'class': 'n1-trend-block' }, [
						E('div', { 'class': 'n1-trend-head' }, [
							E('span', { 'class': 'n1-trend-title' }, 'LAN 实时流量（br-lan）'),
							E('div', { 'class': 'n1-trend-metrics' }, [
								E('span', { 'class': 'n1-legend-item' }, [ E('span', { 'class': 'n1-legend-swatch rx', 'aria-hidden': 'true' }), this.refs.bwRxVal ]),
								E('span', { 'class': 'n1-legend-item' }, [ E('span', { 'class': 'n1-legend-swatch tx', 'aria-hidden': 'true' }), this.refs.bwTxVal ])
							])
						]),
						E('div', { 'class': 'n1-trend-svg-wrap' }, [ this.refs.bwSvg ]),
						E('div', { 'class': 'n1-trend-foot' }, [ this.refs.bwFoot ])
					]),
					E('div', { 'class': 'n1-trend-block' }, [
						E('div', { 'class': 'n1-trend-head' }, [
							E('span', { 'class': 'n1-trend-title' }, 'DNS 实时查询速率（mosdns）'),
							E('div', { 'class': 'n1-trend-metrics' }, [
								E('span', { 'class': 'n1-legend-item' }, [ E('span', { 'class': 'n1-legend-swatch qps', 'aria-hidden': 'true' }), this.refs.qpsVal ])
							])
						]),
						E('div', { 'class': 'n1-trend-svg-wrap' }, [ this.refs.qpsSvg ]),
						E('div', { 'class': 'n1-trend-foot' }, [ this.refs.qpsFoot ])
					])
				])
			]),
			E('section', { 'class': 'n1-panel', 'aria-label': '远程唤醒 WOL' }, [
				E('div', { 'class': 'n1-panel-head' }, [
					E('h3', {}, [ n1api.icon('power', 16), '远程唤醒（WOL）' ]),
					E('div', { 'class': 'n1-inline-row' }, [
						this.refs.wolMethodPill,
						E('button', {
							'type': 'button',
							'class': 'n1-btn n1-btn-sm has-icon',
							'click': function() { self.handleWolAddModal(); }
						}, [ n1api.icon('plus', 13), '添加主机' ])
					])
				]),
				this.refs.wolList
			])
		]);

		// ===== Layer 3: Dual-Column Live Situation Area =====
		this.refs.topo.lan = makeHop('LAN', '192.168.5.x');
		this.refs.topo.mosdns = makeHop('mosdns', ':53');
		this.refs.topo.tproxy = makeHop('n1-tproxy', 'nft');
		this.refs.topo.mihomo = makeHop('mihomo', ':7893/:7890');

		this.refs.topo.pub = makeHop('公网', 'CF Edge');
		this.refs.topo.cf = makeHop('cloudflared', 'HA');
		this.refs.topo.magpie = makeHop('magpie', ':3425/:3430');

		this.refs.wdTs = E('span', { 'class': 'n1-muted n1-num' }, '最近探活：—');
		this.refs.wdPill = E('span', { 'class': 'n1-pill' }, '载入中');
		this.refs.wdDetail = E('div', { 'class': 'n1-mono n1-text-secondary' }, '—');
		this.refs.cronWrap = E('div', { 'class': 'n1-cron-list' });
		this.refs.eventLog = E('pre', { 'class': 'n1-event-list' }, '载入中…');

		var bottomGrid = E('div', { 'class': 'n1-bottom-grid' }, [
			E('section', { 'class': 'n1-panel', 'aria-label': '主链路拓扑状态' }, [
				E('div', { 'class': 'n1-panel-head' }, [
					E('h3', {}, [ n1api.icon('network', 16), '主链路拓扑状态' ]),
					E('span', { 'class': 'n1-muted' }, '逐跳健康探测')
				]),
				E('div', { 'class': 'n1-topo-group' }, [
					E('div', { 'class': 'n1-topo-title' }, '内网 DNS 与透明代理链路'),
					E('div', { 'class': 'n1-topo-chain' }, [
						this.refs.topo.lan.wrap,
						E('span', { 'class': 'n1-topo-arrow', 'aria-hidden': 'true' }, [ n1api.icon('arrow-right', 14) ]),
						this.refs.topo.mosdns.wrap,
						E('span', { 'class': 'n1-topo-arrow', 'aria-hidden': 'true' }, [ n1api.icon('arrow-right', 14) ]),
						this.refs.topo.tproxy.wrap,
						E('span', { 'class': 'n1-topo-arrow', 'aria-hidden': 'true' }, [ n1api.icon('arrow-right', 14) ]),
						this.refs.topo.mihomo.wrap
					])
				]),
				E('div', { 'class': 'n1-topo-group' }, [
					E('div', { 'class': 'n1-topo-title' }, '公网穿透与 AI 模型网关链路'),
					E('div', { 'class': 'n1-topo-chain' }, [
						this.refs.topo.pub.wrap,
						E('span', { 'class': 'n1-topo-arrow', 'aria-hidden': 'true' }, [ n1api.icon('arrow-right', 14) ]),
						this.refs.topo.cf.wrap,
						E('span', { 'class': 'n1-topo-arrow', 'aria-hidden': 'true' }, [ n1api.icon('arrow-right', 14) ]),
						this.refs.topo.magpie.wrap
					])
				])
			]),
			E('section', { 'class': 'n1-panel', 'aria-label': 'Watchdog 心跳与事件流' }, [
				E('div', { 'class': 'n1-panel-head' }, [
					E('h3', {}, [ n1api.icon('terminal', 16), 'Watchdog 心跳与事件流' ]),
					E('div', { 'class': 'n1-inline-row' }, [
						this.refs.wdPill,
						E('a', { 'class': 'n1-btn n1-btn-sm n1-btn-link', 'href': tabHref('ops') }, [ '完整日志', n1api.icon('chevron-right', 14) ])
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

		var node = E('div', { 'class': 'cbi-map n1-app' }, [
			n1api.dashboardCss(),
			n1api.pageHeader({
				icon: 'activity',
				title: 'N1 旁路由实时监控台',
				subtitle: '查看 6 项核心服务的实时负载、链路健康、Watchdog 心跳与定时任务状态。',
				actions: [
					this.refs.lastTs,
					this.refs.updBadge,
					E('label', { 'for': refreshSelectId, 'class': 'n1-sr-only' }, '自动刷新频率'),
					refreshSelect,
					E('button', {
						'type': 'button',
						'class': 'n1-btn has-icon',
						'click': function() { self.refresh(true); }
					}, [ this.refs.refreshIcon, '刷新' ]),
					E('button', {
						'type': 'button',
						'class': 'n1-btn has-icon',
						'click': function(ev) { self.refs.doctorPanel.run(ev.currentTarget); }
					}, [ n1api.icon('stethoscope', 15), '一键全链路体检' ]),
					E('button', {
						'type': 'button',
						'class': 'n1-btn has-icon',
						'click': function(ev) { self.handleWatchdogRun(ev); }
					}, [ n1api.icon('shield', 15), '运行自检' ]),
					E('button', {
						'type': 'button',
						'class': 'n1-btn n1-btn-primary has-icon',
						'click': function(ev) { self.handleUpdate(ev); }
					}, [ n1api.icon('download', 15), '更新规则与订阅' ])
				]
			}),
			this.refs.errBox,
			this.refs.doctorPanel.el,
			kpiGrid,
			E('section', { 'aria-label': '核心服务矩阵' }, [
				E('div', { 'class': 'n1-section-head' }, [
					E('h3', { 'class': 'n1-section-title' }, [ n1api.icon('server', 17), '核心服务矩阵' ]),
					E('span', { 'class': 'n1-muted' }, '左侧开关控制当前启停，右侧开关控制开机自启')
				]),
				svcGrid
			]),
			midGrid,
			bottomGrid
		]);

		this.applyData();
		this.renderWolList();
		this.setupPoll(this.refreshSec);
		return node;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
