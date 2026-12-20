'use strict';
'require view';
'require poll';
'require n1-netstack.api as n1api';

/*
 * Tab 1: 总览与自启（N1 旁路由实时控制台）
 * 统一 Dark-First 石墨+酸橙绿 / 浅色双主题设计系统：
 *   - 共享壳层顶栏（周期切换 + 运行时长 + 主题切换）+ 移动端 6 图标底栏
 *   - 5 列等高 KPI（平板 2+3 均衡，中性骨架初载，联动全链路体检 204 状态）
 *   - 3x2 核心服务矩阵（复用 createSvcDualSwitches 防竞态双药丸开关）
 *   - 实时双曲线 SVG 趋势图（Y 轴刻度 + 真实时间轴 + 悬浮/聚焦读数 + 零 NaN/零拉伸）& WOL 卡片（含 LAN 设备快选）
 *   - 底部紧凑折叠：主链路拓扑 + Watchdog 心跳摘要 + 直达 ops#logs
 */

var STORAGE_KEY = 'n1_netstack_refresh_sec';
var TREND_MAX_POINTS = 20;
var SVG_NS = 'http://www.w3.org/2000/svg';
var REFRESH_STEPS = [ 5, 10, 30, 0 ];

var SERVICES = [
	{ id: 'mosdns',      title: 'mosdns',      desc: 'DNS 分流与双缓存',   tab: 'dns',    icon: 'svc-mosdns' },
	{ id: 'mihomo',      title: 'mihomo',      desc: '代理内核与策略组',   tab: 'proxy',  icon: 'svc-mihomo' },
	{ id: 'n1-tproxy',   title: 'n1-tproxy',   desc: 'nftables 透明转发',  tab: 'proxy',  icon: 'svc-tproxy' },
	{ id: 'magpie',      title: 'magpie',      desc: '本机 AI 模型网关',   tab: 'magpie', icon: 'svc-magpie' },
	{ id: 'cloudflared', title: 'cloudflared', desc: 'Cloudflare 隧道',    tab: 'tunnel', icon: 'svc-cloud' },
	{ id: 'tailscale',   title: 'tailscale',   desc: 'Tailscale 远程组网', tab: 'tunnel', icon: 'svc-mesh' }
];

function clearChildren(el) {
	while (el && el.firstChild) el.removeChild(el.firstChild);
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

function fmtRefreshLabel(sec) {
	if (!sec || sec <= 0) return '自动刷新关';
	return '每 ' + sec + ' 秒刷新';
}

function fmtRateKb(kbps) {
	var v = Number(kbps);
	if (!isFinite(v) || v < 0) v = 0;
	if (v >= 1024) return (v / 1024).toFixed(2) + ' MB/s';
	if (v >= 100) return v.toFixed(0) + ' KB/s';
	return v.toFixed(1) + ' KB/s';
}

function fmtRateShort(kbps) {
	var v = Number(kbps);
	if (!isFinite(v) || v <= 0) return '0';
	if (v >= 1024) return (v / 1024).toFixed(1) + 'M';
	if (v >= 10) return Math.round(v) + 'K';
	return v.toFixed(1) + 'K';
}

function fmtQps(qps) {
	var v = Number(qps);
	if (!isFinite(v) || v < 0) v = 0;
	if (v >= 100) return v.toFixed(0) + ' q/s';
	return v.toFixed(1) + ' q/s';
}

function fmtQpsShort(qps) {
	var v = Number(qps);
	if (!isFinite(v) || v <= 0) return '0';
	if (v >= 10) return Math.round(v) + '/s';
	return v.toFixed(1) + '/s';
}

function fmtClockTick(tsMs, withSeconds) {
	var d = tsMs ? new Date(tsMs) : new Date();
	var hh = String(d.getHours());
	var mm = String(d.getMinutes());
	var ss = String(d.getSeconds());
	if (hh.length < 2) hh = '0' + hh;
	if (mm.length < 2) mm = '0' + mm;
	if (ss.length < 2) ss = '0' + ss;
	return withSeconds ? (hh + ':' + mm + ':' + ss) : (hh + ':' + mm);
}

function fmtTsState(state) {
	var s = String(state || '');
	if (s === 'Running') return '运行中';
	if (s === 'Stopped') return '已停止';
	if (s === 'NeedsLogin') return '待登录';
	return s || '未知';
}

function isValidIpv4(ip) {
	if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(ip)) return false;
	var parts = ip.split('.');
	for (var i = 0; i < 4; i++) {
		var n = parseInt(parts[i], 10);
		if (isNaN(n) || n < 0 || n > 255) return false;
	}
	return true;
}

function readThemeChartColors() {
	var cs = null;
	try {
		cs = window.getComputedStyle(document.documentElement);
	}
	catch (e) {}
	var pick = function(prop, fb) {
		var v = cs ? String(cs.getPropertyValue(prop) || '').trim() : '';
		return v || fb;
	};
	return {
		rx:  pick('--n1-chart-rx',  '#b5d42b'),
		tx:  pick('--n1-chart-tx',  '#34d399'),
		qps: pick('--n1-chart-qps', '#60a5fa')
	};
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

function renderTrendSvg(svgEl, opts) {
	clearChildren(svgEl);
	opts = opts || {};
	var seriesList = opts.seriesList || [];
	var hist = opts.hist || [];
	var isDns = !!opts.isDns;
	var gradPrefix = opts.gradPrefix || 'n1grad';
	var tooltipEl = opts.tooltipEl || null;
	var safeMax = (typeof opts.maxVal === 'number' && isFinite(opts.maxVal) && opts.maxVal > 0) ? opts.maxVal : 1;

	svgEl.setAttribute('aria-label', opts.ariaLabel || '实时趋势面积图');

	var W = 560;
	var H = 150;
	var padL = 44;
	var padR = 10;
	var padT = 12;
	var padB = 10;
	var plotW = W - padL - padR;
	var plotH = H - padT - padB;
	var baseY = padT + plotH;

	var colors = readThemeChartColors();
	var defs = document.createElementNS(SVG_NS, 'defs');
	[
		{ id: gradPrefix + '-rx',  color: colors.rx,  topOp: '0.24', botOp: '0.01' },
		{ id: gradPrefix + '-tx',  color: colors.tx,  topOp: '0.20', botOp: '0.01' },
		{ id: gradPrefix + '-qps', color: colors.qps, topOp: '0.24', botOp: '0.01' }
	].forEach(function(g) {
		var lg = document.createElementNS(SVG_NS, 'linearGradient');
		lg.setAttribute('id', g.id);
		lg.setAttribute('x1', '0');
		lg.setAttribute('y1', '0');
		lg.setAttribute('x2', '0');
		lg.setAttribute('y2', '1');

		var s1 = document.createElementNS(SVG_NS, 'stop');
		s1.setAttribute('offset', '0%');
		s1.setAttribute('stop-color', g.color);
		s1.setAttribute('stop-opacity', g.topOp);

		var s2 = document.createElementNS(SVG_NS, 'stop');
		s2.setAttribute('offset', '100%');
		s2.setAttribute('stop-color', g.color);
		s2.setAttribute('stop-opacity', g.botOp);

		lg.appendChild(s1);
		lg.appendChild(s2);
		defs.appendChild(lg);
	});
	svgEl.appendChild(defs);

	// 3 horizontal dashed gridlines + Y-axis labels (max / half / 0)
	var fmtY = isDns ? fmtQpsShort : fmtRateShort;
	[
		{ ratio: 0,   val: safeMax },
		{ ratio: 0.5, val: safeMax * 0.5 },
		{ ratio: 1,   val: 0 }
	].forEach(function(tick) {
		var y = padT + plotH * tick.ratio;
		var ln = document.createElementNS(SVG_NS, 'line');
		ln.setAttribute('x1', String(padL));
		ln.setAttribute('x2', String(W - padR));
		ln.setAttribute('y1', y.toFixed(1));
		ln.setAttribute('y2', y.toFixed(1));
		ln.setAttribute('class', 'n1-chart-gridline');
		svgEl.appendChild(ln);

		var lbl = document.createElementNS(SVG_NS, 'text');
		lbl.setAttribute('x', String(padL - 6));
		lbl.setAttribute('y', (y + 3.5).toFixed(1));
		lbl.setAttribute('text-anchor', 'end');
		lbl.setAttribute('class', 'n1-chart-ylabel');
		lbl.textContent = fmtY(tick.val);
		svgEl.appendChild(lbl);
	});

	if (!hist.length) return;

	var n = hist.length;
	var xForIndex = function(i) {
		if (n === 1) return padL + plotW * 0.5;
		return padL + (plotW * i) / (n - 1);
	};

	seriesList.forEach(function(s) {
		var vals = s.values || [];
		if (!vals.length) return;

		var pts = [];
		for (var i = 0; i < vals.length; i++) {
			var v = Number(vals[i]);
			if (!isFinite(v) || v < 0) v = 0;
			var ratio = Math.min(1, Math.max(0, v / safeMax));
			pts.push({ x: xForIndex(i), y: baseY - ratio * plotH, val: v });
		}

		if (pts.length >= 2) {
			var lineD = buildSmoothPath(pts);
			var areaD = lineD
				+ ' L ' + pts[pts.length - 1].x.toFixed(1) + ' ' + baseY.toFixed(1)
				+ ' L ' + pts[0].x.toFixed(1) + ' ' + baseY.toFixed(1) + ' Z';

			var area = document.createElementNS(SVG_NS, 'path');
			area.setAttribute('d', areaD);
			area.setAttribute('fill', 'url(#' + gradPrefix + '-' + s.cls + ')');
			svgEl.appendChild(area);

			var path = document.createElementNS(SVG_NS, 'path');
			path.setAttribute('d', lineD);
			path.setAttribute('vector-effect', 'non-scaling-stroke');
			path.setAttribute('class', 'n1-chart-path ' + s.cls);
			svgEl.appendChild(path);
		}
		else {
			// Single real point: draw a crisp point marker + subtle drop stem (never forge a flat line)
			var stem = document.createElementNS(SVG_NS, 'line');
			stem.setAttribute('x1', pts[0].x.toFixed(1));
			stem.setAttribute('x2', pts[0].x.toFixed(1));
			stem.setAttribute('y1', pts[0].y.toFixed(1));
			stem.setAttribute('y2', baseY.toFixed(1));
			stem.setAttribute('stroke', colors[s.cls] || colors.rx);
			stem.setAttribute('stroke-opacity', '0.35');
			stem.setAttribute('stroke-dasharray', '2 2');
			svgEl.appendChild(stem);

			var singleDot = document.createElementNS(SVG_NS, 'circle');
			singleDot.setAttribute('cx', pts[0].x.toFixed(1));
			singleDot.setAttribute('cy', pts[0].y.toFixed(1));
			singleDot.setAttribute('r', '4');
			singleDot.setAttribute('fill', colors[s.cls] || colors.rx);
			svgEl.appendChild(singleDot);
		}
	});

	// Interactive hover / keyboard focus markers for reading exact sample values
	var hoverLine = document.createElementNS(SVG_NS, 'line');
	hoverLine.setAttribute('y1', String(padT));
	hoverLine.setAttribute('y2', String(baseY));
	hoverLine.setAttribute('stroke', colors.rx);
	hoverLine.setAttribute('stroke-opacity', '0.35');
	hoverLine.setAttribute('stroke-dasharray', '2 2');
	hoverLine.setAttribute('style', 'display:none;pointer-events:none');
	svgEl.appendChild(hoverLine);

	var showTip = function(idx, x) {
		var sample = hist[idx];
		if (!sample) return;
		hoverLine.setAttribute('x1', x.toFixed(1));
		hoverLine.setAttribute('x2', x.toFixed(1));
		hoverLine.style.display = '';
		if (tooltipEl) {
			var tStr = fmtClockTick(sample.tsMs, true);
			tooltipEl.textContent = isDns
				? (tStr + ' · QPS ' + fmtQps(sample.qps))
				: (tStr + ' · RX ' + fmtRateKb(sample.rx) + ' · TX ' + fmtRateKb(sample.tx));
			tooltipEl.style.display = '';
		}
	};

	var hideTip = function() {
		hoverLine.style.display = 'none';
		if (tooltipEl) tooltipEl.style.display = 'none';
	};

	var primaryVals = seriesList.length ? (seriesList[0].values || []) : [];
	var primaryColor = seriesList.length ? (colors[seriesList[0].cls] || colors.rx) : colors.rx;
	for (var k = 0; k < n; k++) {
		(function(idx) {
			var x = xForIndex(idx);
			var pv = Number(primaryVals[idx]);
			if (!isFinite(pv) || pv < 0) pv = 0;
			var y = baseY - Math.min(1, Math.max(0, pv / safeMax)) * plotH;
			var tipLabel = isDns
				? (fmtClockTick(hist[idx].tsMs, true) + ' QPS ' + fmtQps(hist[idx].qps))
				: (fmtClockTick(hist[idx].tsMs, true) + ' RX ' + fmtRateKb(hist[idx].rx) + ' TX ' + fmtRateKb(hist[idx].tx));

			var hit = document.createElementNS(SVG_NS, 'circle');
			hit.setAttribute('cx', x.toFixed(1));
			hit.setAttribute('cy', y.toFixed(1));
			hit.setAttribute('r', '5');
			hit.setAttribute('fill', primaryColor);
			hit.setAttribute('fill-opacity', n === 1 ? '0.9' : '0');
			hit.setAttribute('stroke', primaryColor);
			hit.setAttribute('stroke-width', '1.5');
			hit.setAttribute('stroke-opacity', n === 1 ? '1' : '0');
			hit.setAttribute('tabindex', '0');
			hit.setAttribute('role', 'button');
			hit.setAttribute('aria-label', tipLabel);
			hit.style.cursor = 'pointer';

			var onEnter = function() {
				hit.setAttribute('fill-opacity', '1');
				hit.setAttribute('stroke-opacity', '1');
				showTip(idx, x);
			};
			var onLeave = function() {
				hit.setAttribute('fill-opacity', n === 1 ? '0.9' : '0');
				hit.setAttribute('stroke-opacity', n === 1 ? '1' : '0');
				hideTip();
			};
			hit.addEventListener('mouseenter', onEnter);
			hit.addEventListener('focus', onEnter);
			hit.addEventListener('mouseleave', onLeave);
			hit.addEventListener('blur', onLeave);
			svgEl.appendChild(hit);
		})(k);
	}
}

function makeProgressBar(label, baseVariant) {
	var fill = E('div', { 'class': 'n1-bar-fill ' + baseVariant, 'style': 'width:0%' });
	var track = E('div', {
		'class': 'n1-bar-track',
		'role': 'progressbar',
		'aria-label': label,
		'aria-valuemin': '0',
		'aria-valuemax': '100',
		'aria-valuenow': '0'
	}, [ fill ]);
	return { track: track, fill: fill, baseVariant: baseVariant };
}

function setProgressBar(bar, pct) {
	var clamped = Math.min(100, Math.max(0, Math.round(pct || 0)));
	var visualW = (clamped > 0 && clamped < 2) ? 2 : clamped;
	var cls = bar.baseVariant;
	if (clamped >= 88) cls = 'is-danger';
	else if (clamped >= 75) cls = 'is-warn';
	bar.fill.style.width = visualW + '%';
	bar.fill.className = 'n1-bar-fill ' + cls;
	bar.track.setAttribute('aria-valuenow', String(clamped));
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

return view.extend({
	data: null,
	wolData: null,
	refs: {},
	rootEl: null,
	guard: null,
	wolGuard: null,
	shellHeader: null,
	doctorPanel: null,
	pollFn: null,
	refreshSec: 10,
	prevCounters: null,
	trendHistory: [],
	chartMode: 'bw',
	chartGradId: null,
	warmupTimer: null,
	mountedOnce: false,
	proxy204State: null, // null | { status: 'ok'|'warn'|'bad', label: string }

	load: function() {
		this.refreshSec = readRefreshPref();
		return Promise.resolve(null);
	},

	cleanupTimers: function() {
		if (this.pollFn) {
			poll.remove(this.pollFn);
			this.pollFn = null;
		}
		if (this.warmupTimer) {
			window.clearTimeout(this.warmupTimer);
			this.warmupTimer = null;
		}
	},

	reloadWol: function() {
		var self = this;
		var seq = this.wolGuard ? this.wolGuard.next() : 0;
		return n1api.call('wol-list').then(function(w) {
			if (self.mountedOnce && (!self.guard || !self.guard.isMounted(self.rootEl))) return w;
			if (self.wolGuard && !self.wolGuard.isCurrent(seq)) return w;
			self.wolData = w;
			if (w && w.ok) n1api.cacheSet('wol_list', w);
			self.renderWolList();
			return w;
		}).catch(function() {
			return null;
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
		if (this.refs.refreshPillText)
			this.refs.refreshPillText.textContent = fmtRefreshLabel(sec);
		if (this.refs.refreshPillBtn)
			this.refs.refreshPillBtn.setAttribute('aria-label', '自动刷新频率：' + fmtRefreshLabel(sec) + '（点击切换）');
		if (sec > 0) {
			this.pollFn = function() {
				var mounted = !!(self.guard && self.guard.isMounted(self.rootEl));
				if (mounted) {
					self.mountedOnce = true;
					return self.refresh(false);
				}
				if (self.mountedOnce) {
					self.cleanupTimers();
					if (self.shellHeader) self.shellHeader.destroy();
				}
			};
			poll.add(this.pollFn, sec);
		}
	},

	cycleRefreshCadence: function() {
		var idx = REFRESH_STEPS.indexOf(this.refreshSec);
		var next = REFRESH_STEPS[(idx + 1) % REFRESH_STEPS.length];
		this.setupPoll(next);
		n1api.toast('自动刷新频率已切换为：' + fmtRefreshLabel(next), 'info');
	},

	refresh: function(includeWol) {
		var self = this;
		var seq = this.guard ? this.guard.next() : 0;
		if (includeWol) this.reloadWol();
		return n1api.call('overview').then(function(data) {
			if (self.guard && self.guard.isMounted(self.rootEl)) self.mountedOnce = true;
			if (self.mountedOnce && (!self.guard || !self.guard.isMounted(self.rootEl))) return data;
			if (self.guard && !self.guard.isCurrent(seq)) return data;
			self.data = data;
			if (data && data.ok) n1api.cacheSet('overview', data);
			self.applyData();
			return data;
		}).catch(function() {
			return null;
		});
	},

	syncDoctorResult: function(report) {
		if (!report || !report.ok || !Array.isArray(report.items)) return;
		var proxyItem = null;
		for (var i = 0; i < report.items.length; i++) {
			if (report.items[i] && report.items[i].id === 'proxy_7890') {
				proxyItem = report.items[i];
				break;
			}
		}
		if (!proxyItem) return;

		if (proxyItem.status === 'ok') {
			this.proxy204State = { status: 'ok', label: '204 ' + (proxyItem.latency_ms || 0) + 'ms' };
		}
		else if (proxyItem.status === 'warn') {
			this.proxy204State = { status: 'warn', label: '204 ' + (proxyItem.latency_ms || 0) + 'ms' };
		}
		else {
			this.proxy204State = { status: 'bad', label: '204 异常' };
		}
		this.renderProxy204Badge();
		this.updateGlobalHealth();
	},

	renderProxy204Badge: function() {
		if (!this.refs.speedBadge) return;
		if (!this.proxy204State) {
			this.refs.speedBadge.textContent = '204 未测';
			this.refs.speedBadge.className = 'n1-badge info is-sq';
			return;
		}
		this.refs.speedBadge.textContent = this.proxy204State.label;
		this.refs.speedBadge.className = 'n1-badge is-sq ' + this.proxy204State.status;
	},

	updateGlobalHealth: function() {
		var data = this.data;
		if (!data || !data.ok) return;

		var runCnt = (typeof data.running_count === 'number') ? data.running_count : 0;
		var totCnt = data.total_count || 6;
		var allUp = (runCnt === totCnt);
		var proxyBad = !!(this.proxy204State && this.proxy204State.status === 'bad');

		if (allUp && !proxyBad) {
			if (this.shellHeader) this.shellHeader.setStatus('ok', '全栈在线');
			this.refs.svcStateBadge.className = 'n1-badge ok';
			this.refs.svcStateBadge.textContent = '服务状态正常';
			this.refs.kpiHealth.setBadge('全栈健康', 'ok');
		}
		else if (allUp && proxyBad) {
			if (this.shellHeader) this.shellHeader.setStatus('warn', '出口异常');
			this.refs.svcStateBadge.className = 'n1-badge warn';
			this.refs.svcStateBadge.textContent = '代理出口 204 异常';
			this.refs.kpiHealth.setBadge('出口异常', 'warn');
		}
		else if (runCnt >= 4) {
			if (this.shellHeader) this.shellHeader.setStatus('warn', '部分告警');
			this.refs.svcStateBadge.className = 'n1-badge warn';
			this.refs.svcStateBadge.textContent = (totCnt - runCnt) + ' 项服务离线';
			this.refs.kpiHealth.setBadge('存在离线', 'warn');
		}
		else {
			if (this.shellHeader) this.shellHeader.setStatus('bad', '离线告警');
			this.refs.svcStateBadge.className = 'n1-badge bad';
			this.refs.svcStateBadge.textContent = (totCnt - runCnt) + ' 项服务离线';
			this.refs.kpiHealth.setBadge('服务异常', 'bad');
		}
	},

	recordTrendSample: function(data) {
		if (!data || !data.ok) return;
		var rx = Number(data.net_rx_bytes);
		var tx = Number(data.net_tx_bytes);
		var q = Number(data.dns_total_queries);
		var tsMs = Number(data.ts_ms);
		if (!isFinite(rx) || !isFinite(tx) || !isFinite(q) || !isFinite(tsMs) || tsMs <= 0) return;

		if (this.prevCounters && tsMs > this.prevCounters.ts_ms) {
			var dtSec = (tsMs - this.prevCounters.ts_ms) / 1000;
			if (dtSec >= 0.25) {
				var dRx = Math.max(0, rx - this.prevCounters.rx);
				var dTx = Math.max(0, tx - this.prevCounters.tx);
				var dQ = Math.max(0, q - this.prevCounters.q);
				this.trendHistory.push({
					tsMs: Date.now(),
					rx: dRx / 1024 / dtSec,
					tx: dTx / 1024 / dtSec,
					qps: dQ / dtSec
				});
				if (this.trendHistory.length > TREND_MAX_POINTS)
					this.trendHistory.shift();
			}
		}

		this.prevCounters = { rx: rx, tx: tx, q: q, ts_ms: tsMs };
		this.renderTrendChart();
	},

	setChartMode: function(mode) {
		this.chartMode = (mode === 'dns') ? 'dns' : 'bw';
		if (this.refs.modeBwBtn) {
			this.refs.modeBwBtn.className = 'n1-seg-btn' + (this.chartMode === 'bw' ? ' is-active' : '');
			this.refs.modeBwBtn.setAttribute('aria-pressed', this.chartMode === 'bw' ? 'true' : 'false');
		}
		if (this.refs.modeDnsBtn) {
			this.refs.modeDnsBtn.className = 'n1-seg-btn' + (this.chartMode === 'dns' ? ' is-active' : '');
			this.refs.modeDnsBtn.setAttribute('aria-pressed', this.chartMode === 'dns' ? 'true' : 'false');
		}
		this.renderTrendChart();
	},

	renderTrendAxis: function(hist) {
		if (!this.refs.chartXAxis) return;
		clearChildren(this.refs.chartXAxis);
		if (!hist.length) {
			this.refs.chartXAxis.appendChild(E('span', {}, '等待采样…'));
			return;
		}
		if (hist.length === 1) {
			this.refs.chartXAxis.appendChild(E('span', {}, '首个采样 ' + fmtClockTick(hist[0].tsMs, true)));
			return;
		}
		var spanMs = hist[hist.length - 1].tsMs - hist[0].tsMs;
		var withSec = (spanMs < 180000);
		var count = Math.min(5, hist.length);
		for (var i = 0; i < count; i++) {
			var idx = Math.round((i * (hist.length - 1)) / (count - 1));
			this.refs.chartXAxis.appendChild(E('span', {}, fmtClockTick(hist[idx].tsMs, withSec)));
		}
	},

	renderTrendChart: function() {
		if (!this.refs.chartSvg) return;
		var hist = this.trendHistory || [];
		var n = hist.length;
		var isDns = (this.chartMode === 'dns');

		this.refs.chartHeading.textContent = isDns ? 'DNS 实时查询速率 (mosdns)' : 'LAN 实时流量 (br-lan)';
		clearChildren(this.refs.chartLive);
		if (this.refs.chartTooltip) this.refs.chartTooltip.style.display = 'none';

		if (n === 0) {
			if (isDns) {
				this.refs.chartLive.appendChild(E('span', { 'class': 'n1-chart-live-item' }, [
					E('span', { 'class': 'n1-line-swatch qps', 'aria-hidden': 'true' }),
					E('span', {}, 'QPS —')
				]));
			}
			else {
				this.refs.chartLive.appendChild(E('span', { 'class': 'n1-chart-live-item' }, [
					E('span', { 'class': 'n1-line-swatch rx', 'aria-hidden': 'true' }),
					E('span', {}, 'RX —')
				]));
				this.refs.chartLive.appendChild(E('span', { 'class': 'n1-chart-live-item' }, [
					E('span', { 'class': 'n1-line-swatch tx', 'aria-hidden': 'true' }),
					E('span', {}, 'TX —')
				]));
			}
			this.refs.chartHint.style.display = '';
			this.refs.chartHint.textContent = '正在采集首组实时采样点…';
			this.refs.chartPeak.textContent = '0/' + TREND_MAX_POINTS + ' 点';
			renderTrendSvg(this.refs.chartSvg, {
				seriesList: [],
				hist: [],
				maxVal: 1,
				isDns: isDns,
				gradPrefix: this.chartGradId,
				tooltipEl: this.refs.chartTooltip,
				ariaLabel: '实时趋势图正在采集基线样本'
			});
			this.renderTrendAxis(hist);
			return;
		}

		this.refs.chartHint.style.display = 'none';
		var last = hist[n - 1];

		if (isDns) {
			var qpsVals = hist.map(function(p) { return isFinite(p.qps) ? p.qps : 0; });
			var qPeak = 1;
			for (var j = 0; j < n; j++) {
				if (qpsVals[j] > qPeak) qPeak = qpsVals[j];
			}
			this.refs.chartLive.appendChild(E('span', { 'class': 'n1-chart-live-item' }, [
				E('span', { 'class': 'n1-line-swatch qps', 'aria-hidden': 'true' }),
				E('span', {}, 'QPS ' + fmtQps(last.qps))
			]));
			this.refs.chartPeak.textContent = '峰值 ' + fmtQps(qPeak) + ' · ' + n + '/' + TREND_MAX_POINTS + ' 点';
			renderTrendSvg(this.refs.chartSvg, {
				seriesList: [ { values: qpsVals, cls: 'qps' } ],
				hist: hist,
				maxVal: qPeak * 1.18,
				isDns: true,
				gradPrefix: this.chartGradId,
				tooltipEl: this.refs.chartTooltip,
				ariaLabel: 'DNS 实时 QPS：当前 ' + fmtQps(last.qps) + '，峰值 ' + fmtQps(qPeak)
			});
		}
		else {
			var rxVals = hist.map(function(p) { return isFinite(p.rx) ? p.rx : 0; });
			var txVals = hist.map(function(p) { return isFinite(p.tx) ? p.tx : 0; });
			var bwPeak = 1;
			for (var i = 0; i < n; i++) {
				if (rxVals[i] > bwPeak) bwPeak = rxVals[i];
				if (txVals[i] > bwPeak) bwPeak = txVals[i];
			}
			this.refs.chartLive.appendChild(E('span', { 'class': 'n1-chart-live-item' }, [
				E('span', { 'class': 'n1-line-swatch rx', 'aria-hidden': 'true' }),
				E('span', {}, 'RX ' + fmtRateKb(last.rx))
			]));
			this.refs.chartLive.appendChild(E('span', { 'class': 'n1-chart-live-item' }, [
				E('span', { 'class': 'n1-line-swatch tx', 'aria-hidden': 'true' }),
				E('span', {}, 'TX ' + fmtRateKb(last.tx))
			]));
			this.refs.chartPeak.textContent = '峰值 ' + fmtRateKb(bwPeak) + ' · ' + n + '/' + TREND_MAX_POINTS + ' 点';
			renderTrendSvg(this.refs.chartSvg, {
				seriesList: [
					{ values: rxVals, cls: 'rx' },
					{ values: txVals, cls: 'tx' }
				],
				hist: hist,
				maxVal: bwPeak * 1.18,
				isDns: false,
				gradPrefix: this.chartGradId,
				tooltipEl: this.refs.chartTooltip,
				ariaLabel: 'LAN 实时流量：RX ' + fmtRateKb(last.rx) + '，TX ' + fmtRateKb(last.tx)
			});
		}

		this.renderTrendAxis(hist);
	},

	renderWolList: function() {
		var self = this;
		if (!this.refs.wolList) return;
		clearChildren(this.refs.wolList);

		var wd = this.wolData || {};
		if (this.refs.wolMethodBadge) {
			if (wd.etherwake_available) {
				this.refs.wolMethodBadge.textContent = 'etherwake 就绪';
				this.refs.wolMethodBadge.className = 'n1-badge ok';
			}
			else if (wd.method === 'lua-udp-broadcast') {
				this.refs.wolMethodBadge.textContent = 'UDP:9 就绪';
				this.refs.wolMethodBadge.className = 'n1-badge info';
			}
			else if (wd.ok === false) {
				this.refs.wolMethodBadge.textContent = '读取失败';
				this.refs.wolMethodBadge.className = 'n1-badge warn';
			}
			else {
				this.refs.wolMethodBadge.textContent = '检测中';
				this.refs.wolMethodBadge.className = 'n1-badge';
			}
		}

		var hosts = Array.isArray(wd.hosts) ? wd.hosts : [];
		if (!hosts.length) {
			this.refs.wolList.appendChild(n1api.emptyState({
				icon: 'laptop',
				title: '暂无已保存的 WOL 主机',
				desc: '点击右上角「添加主机」从局域网在线设备快选或手工登记 MAC 地址，即可一键远程唤醒。'
			}));
			return;
		}

		hosts.forEach(function(h) {
			var st = String(h.arp_state || 'OFFLINE').toUpperCase();
			var stCls = (st === 'REACHABLE' || st === 'DELAY') ? 'ok' : ((st === 'STALE') ? 'warn' : '');
			var stLabel = (st === 'REACHABLE' || st === 'DELAY') ? 'ARP 在线' : ((st === 'STALE') ? '待机/缓存' : '离线');

			var wakeBtn = E('button', {
				'type': 'button',
				'class': 'n1-btn is-sm',
				'aria-label': '立即唤醒 ' + (h.name || h.mac),
				'click': function() { self.handleWolWake(h, wakeBtn); }
			}, [ n1api.icon('power', 13), E('span', {}, '立即唤醒') ]);

			var delBtn = E('button', {
				'type': 'button',
				'class': 'n1-btn is-ghost is-sm is-icon',
				'title': '删除主机',
				'aria-label': '删除 WOL 主机 ' + (h.name || h.mac),
				'click': function() { self.handleWolDelete(h); }
			}, [ n1api.icon('trash', 13) ]);

			var metaTokens = [ h.mac || '—' ];
			if (h.ip || h.arp_ip) metaTokens.push(h.ip || h.arp_ip);
			if (h.iface) metaTokens.push(h.iface);

			self.refs.wolList.appendChild(E('div', { 'class': 'n1-wol-item' }, [
				E('div', { 'class': 'n1-wol-left' }, [
					E('div', { 'class': 'n1-wol-title-row' }, [
						n1api.icon('monitor', 15),
						E('span', {}, h.name || '未命名主机'),
						E('span', { 'class': 'n1-badge ' + stCls }, stLabel)
					]),
					E('div', { 'class': 'n1-wol-meta' }, metaTokens.join(' · '))
				]),
				E('div', { 'class': 'n1-wol-right' }, [ wakeBtn, delBtn ])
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
					n1api.toast((res && res.message) || ((res && res.ok) ? ('已向 ' + label + ' 发送 WOL 唤醒包') : '发送 WOL 失败'),
						(res && res.ok) ? 'ok' : 'danger');
				}).catch(function() {
					btnEl.disabled = false;
					n1api.toast('发送 WOL 请求异常', 'danger');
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
					n1api.toast((res && res.ok) ? ('已删除 ' + label) : ((res && res.message) || '删除失败'),
						(res && res.ok) ? 'ok' : 'danger');
					if (res && res.ok) self.reloadWol();
				}).catch(function() {
					n1api.toast('删除 WOL 主机请求异常', 'danger');
				});
			}
		);
	},

	handleWolAddModal: function() {
		var self = this;
		var pickId = n1api.uid('wol-pick');
		var nameId = n1api.uid('wol-name');
		var macId = n1api.uid('wol-mac');
		var ipId = n1api.uid('wol-ip');

		var lanDevices = [];
		var pickSelect = E('select', {
			'id': pickId,
			'class': 'n1-select',
			'aria-label': '从局域网在线设备快选'
		}, [
			E('option', { 'value': '' }, '正在扫描局域网在线设备…')
		]);
		pickSelect.disabled = true;

		var nameInput = E('input', {
			'id': nameId,
			'type': 'text',
			'class': 'n1-input',
			'placeholder': '例如：书房台式机',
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
			'placeholder': '可选，例如 192.168.1.20',
			'spellcheck': 'false'
		});

		pickSelect.addEventListener('change', function() {
			var idx = parseInt(pickSelect.value, 10);
			if (isNaN(idx) || !lanDevices[idx]) return;
			var dev = lanDevices[idx];
			var devName = dev.display_name || dev.remark || dev.wol_name || dev.hostname || ('设备 ' + (dev.ip || ''));
			if (devName) nameInput.value = devName;
			if (dev.mac) macInput.value = String(dev.mac).toUpperCase();
			if (dev.ip) ipInput.value = dev.ip;
			validator.clearAll();
		});

		var formEl = E('div', { 'class': 'n1-form' }, [
			n1api.formRow({
				label: '从局域网在线设备快选（可选）',
				forId: pickId,
				control: pickSelect,
				hint: '自动复用当前 ARP / DHCP 在线设备信息，选中后免手敲 MAC 地址。'
			}),
			n1api.formRow({ label: '主机名称', forId: nameId, control: nameInput }),
			n1api.formRow({ label: 'MAC 地址', forId: macId, control: macInput, hint: '6 组十六进制冒号分隔，如 AA:BB:CC:DD:EE:FF' }),
			n1api.formRow({ label: '局域网 IP（可选）', forId: ipId, control: ipInput })
		]);

		var validator = n1api.createFieldValidator([
			{
				el: nameInput,
				validate: function(v) {
					if (!v) return '请输入主机备注名称';
					if (v.length > 48) return '主机名称长度不能超过 48 个字符';
					if (/[\x00-\x1f`$\\|;<>]/.test(v)) return '主机名称不能包含控制或 Shell 特殊字符';
					return null;
				}
			},
			{
				el: macInput,
				validate: function(v) {
					if (!v) return '请输入 MAC 地址';
					if (!/^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$/.test(v))
						return 'MAC 地址格式无效，需为 XX:XX:XX:XX:XX:XX';
					return null;
				}
			},
			{
				el: ipInput,
				validate: function(v) {
					if (!v) return null;
					if (!isValidIpv4(v)) return 'IPv4 地址格式无效（如 192.168.1.20）';
					return null;
				}
			}
		]);

		var saveBtn = E('button', {
			'type': 'button',
			'class': 'n1-btn is-primary',
			'click': function() {
				if (!validator.validateAll()) return;
				var name = (nameInput.value || '').trim();
				var mac = (macInput.value || '').trim().toUpperCase();
				var ip = (ipInput.value || '').trim();
				saveBtn.disabled = true;
				n1api.callJson('wol-save', {
					action: 'add',
					name: name,
					mac: mac,
					ip: ip,
					iface: 'br-lan'
				}).then(function(res) {
					saveBtn.disabled = false;
					if (!res || !res.ok) {
						validator.setError(macInput, (res && res.message) || '保存失败，请检查输入格式');
						return;
					}
					n1api.hideModal();
					n1api.toast('已添加 WOL 主机：' + name, 'ok');
					self.reloadWol();
				}).catch(function() {
					saveBtn.disabled = false;
					n1api.toast('保存 WOL 主机请求异常', 'danger');
				});
			}
		}, '保存主机');

		n1api.showModal({
			title: '添加 WOL 唤醒主机',
			body: [ formEl ],
			actions: [
				E('button', { 'type': 'button', 'class': 'n1-btn', 'click': function() { n1api.hideModal(); } }, '取消'),
				saveBtn
			],
			initialFocus: nameInput
		});

		// Async load LAN devices for quick pick (non-blocking)
		n1api.call('proxy-devices').then(function(res) {
			if (!document.body.contains(pickSelect)) return;
			clearChildren(pickSelect);
			var list = (res && res.ok && Array.isArray(res.devices)) ? res.devices : [];
			lanDevices = list.filter(function(d) {
				return d && d.mac && /^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$/.test(d.mac);
			});
			if (!lanDevices.length) {
				pickSelect.appendChild(E('option', { 'value': '' }, '未发现可用局域网设备（请手动填写）'));
				pickSelect.disabled = true;
				return;
			}
			pickSelect.appendChild(E('option', { 'value': '' }, '— 选择在线设备自动填充（共 ' + lanDevices.length + ' 台）—'));
			lanDevices.forEach(function(dev, idx) {
				var label = (dev.display_name || dev.remark || dev.wol_name || dev.hostname || '未命名设备')
					+ ' · ' + (dev.ip || '无 IP')
					+ ' (' + String(dev.mac).toUpperCase() + ')';
				pickSelect.appendChild(E('option', { 'value': String(idx) }, label));
			});
			pickSelect.disabled = false;
		}).catch(function() {
			if (!document.body.contains(pickSelect)) return;
			clearChildren(pickSelect);
			pickSelect.appendChild(E('option', { 'value': '' }, '扫描设备失败，请手动填写'));
			pickSelect.disabled = true;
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
			var latStr = (dns.local_latency_ms >= 0) ? ('延迟 ' + dns.local_latency_ms + ' ms') : '探测超时';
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
				+ ' · ' + (prx.tproxy_rules_count || 0) + ' 条链路规则 · ' + n1api.fmtNum(prx.tproxy_bypass_cidrs) + ' 国内段';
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

	handleRestartSvc: function(svc, btnEl) {
		var self = this;
		var cardRef = this.refs.cards && this.refs.cards[svc.id];
		if (cardRef && cardRef.dual && cardRef.dual.isBusy()) return;
		n1api.confirm(
			'重启 ' + svc.title + '？',
			'重启 ' + svc.title + '（' + svc.desc + '）期间，相关连接会短暂中断数秒并自动恢复；若当前已停止则会直接拉起服务。',
			'重启 ' + svc.title,
			'primary',
			function() {
				if (btnEl) btnEl.disabled = true;
				if (cardRef && cardRef.dual) cardRef.dual.setExternalBusy(true);
				n1api.toast('正在重启 ' + svc.title + '…', 'info');
				n1api.call('service-action', [ svc.id, 'restart' ]).then(function(res) {
					if (btnEl) btnEl.disabled = false;
					if (cardRef && cardRef.dual) cardRef.dual.setExternalBusy(false);
					if (res && res.ok) {
						if (cardRef && cardRef.dual) cardRef.dual.runSw.setChecked(res.running !== false);
						n1api.toast(svc.title + ' 已重启并运行中', 'ok');
					}
					else {
						n1api.toast(svc.title + ' 重启失败：' + ((res && res.message) || '请查看服务日志'), 'danger');
					}
					window.setTimeout(function() { self.refresh(false); }, 600);
				}).catch(function() {
					if (btnEl) btnEl.disabled = false;
					if (cardRef && cardRef.dual) cardRef.dual.setExternalBusy(false);
					n1api.toast(svc.title + ' 重启请求异常', 'danger');
				});
			}
		);
	},

	handleUpdate: function(ev) {
		var self = this;
		var btn = ev.currentTarget;
		btn.disabled = true;
		n1api.call('update').then(function(res) {
			btn.disabled = false;
			n1api.toast((res && res.message) || '已提交规则与订阅更新任务', (res && res.ok) ? 'ok' : 'warning');
			self.refresh(false);
		}).catch(function() {
			btn.disabled = false;
			n1api.toast('提交更新任务失败', 'danger');
		});
	},

	handleWatchdogRun: function(ev) {
		var self = this;
		var btn = ev.currentTarget;
		btn.disabled = true;
		n1api.call('watchdog-run').then(function(res) {
			btn.disabled = false;
			n1api.toast((res && res.message) || 'Watchdog 自检完成', (res && res.ok) ? 'ok' : 'warning');
			self.refresh(false);
		}).catch(function() {
			btn.disabled = false;
			n1api.toast('Watchdog 自检请求异常', 'danger');
		});
	},

	handleSpeedtest: function(ev) {
		var self = this;
		var btn = ev.currentTarget;
		btn.disabled = true;
		this.refs.speedBadge.textContent = '测速中…';
		this.refs.speedBadge.className = 'n1-badge info is-sq';
		n1api.call('speedtest').then(function(res) {
			btn.disabled = false;
			if (res && res.ok) {
				self.proxy204State = { status: (res.latency_ms > 1500 ? 'warn' : 'ok'), label: '204 ' + res.latency_ms + 'ms' };
			}
			else {
				self.proxy204State = { status: 'bad', label: '204 异常' };
				n1api.toast((res && res.message) || '代理测速失败，请检查 mihomo 节点状态', 'warning');
			}
			self.renderProxy204Badge();
			self.updateGlobalHealth();
		}).catch(function() {
			btn.disabled = false;
			self.proxy204State = { status: 'bad', label: '测速异常' };
			self.renderProxy204Badge();
			self.updateGlobalHealth();
			n1api.toast('代理测速请求异常', 'danger');
		});
	},

	applyData: function() {
		var self = this;
		var data = this.data || {};

		if (!data.ok) {
			this.refs.errBox.style.display = '';
			this.refs.errText.textContent = data.message || '无法读取监控数据，请稍后重试';
			if (this.shellHeader) this.shellHeader.setStatus('bad', '连接异常');
			this.refs.svcStateBadge.className = 'n1-badge bad';
			this.refs.svcStateBadge.textContent = '数据读取失败';
			return;
		}
		this.refs.errBox.style.display = 'none';
		this.refs.updBadge.style.display = data.update_running ? '' : 'none';

		var sys = data.system || {};
		var dns = data.dns_metrics || {};
		var prx = data.proxy_metrics || {};
		var mg = data.magpie_metrics || {};
		var ts = data.tailscale || {};
		var topo = data.topology || {};

		var runCnt = (typeof data.running_count === 'number') ? data.running_count : 0;
		var totCnt = data.total_count || 6;

		this.refs.uptimePill.textContent = n1api.fmtCompactUptime(sys.uptime_s);

		// KPI 1: 系统健康
		this.refs.kpiHealth.setValue(runCnt + ' / ' + totCnt);
		var loadStr = (sys.load_1 && sys.load_5 && sys.load_15)
			? (sys.load_1 + ' / ' + sys.load_5 + ' / ' + sys.load_15)
			: (sys.load ? String(sys.load).trim().replace(/\s+/g, ' / ') : '—');
		this.refs.kpiHealth.setMeta(
			'运行 ' + n1api.fmtUptime(sys.uptime_s) + ' · OpenWrt ' + (data.openwrt || '—'),
			'负载 ' + loadStr
		);
		this.updateGlobalHealth();

		// KPI 2: 资源水位
		var memPct = parseInt(sys.mem_pct, 10) || 0;
		var stPct = parseInt(sys.storage_pct, 10) || 0;
		var tmpPct = parseInt(sys.tmp_pct, 10) || 0;

		this.refs.memPct.textContent = memPct + '%';
		this.refs.memDetail.textContent = '(' + n1api.fmtKb(sys.mem_used_kb) + ' / ' + n1api.fmtKb(sys.mem_total_kb) + ')';
		setProgressBar(this.refs.memBar, memPct);

		this.refs.stPct.textContent = stPct + '%';
		this.refs.stDetail.textContent = '(' + n1api.fmtKb(sys.storage_used_kb) + ' / ' + n1api.fmtKb(sys.storage_total_kb) + ')';
		setProgressBar(this.refs.stBar, stPct);

		this.refs.tmpPct.textContent = tmpPct + '%';
		this.refs.tmpDetail.textContent = '(' + n1api.fmtKb(sys.tmp_used_kb) + ' / ' + n1api.fmtKb(sys.tmp_total_kb) + ')';
		setProgressBar(this.refs.tmpBar, tmpPct);

		// KPI 3: 全屋 DNS
		var hitRate = (typeof dns.hit_rate === 'number') ? dns.hit_rate.toFixed(1) : '0.0';
		this.refs.kpiDns.setValue(dns.reachable ? (hitRate + '%') : '离线');
		this.refs.kpiDns.setBadge(dns.reachable ? '命中率' : ':9090 不可达', dns.reachable ? 'ok' : 'bad');
		var dnsLatText = (dns.local_latency_ms >= 0) ? ('延迟 ' + dns.local_latency_ms + ' ms') : '探测超时';
		this.refs.kpiDns.setMeta(
			'查询 ' + n1api.fmtNum(dns.query_total) + ' · 本地 53 · ' + dnsLatText,
			'缓存条目 ' + n1api.fmtNum(dns.size_current)
		);

		// KPI 4: 代理与穿透
		var cfHa = prx.cf_ha_connections || 0;
		var cfTgt = prx.cf_ha_target || 4;
		this.refs.kpiProxyCf.textContent = cfHa + '/' + cfTgt + ' HA';
		this.refs.kpiProxyCf.className = 'n1-badge ' + (cfHa >= cfTgt ? 'ok' : (cfHa > 0 ? 'warn' : 'bad'));
		this.refs.kpiProxy7890.textContent = prx.port_7890_ok ? '7890 在线' : '7890 离线';
		this.refs.kpiProxy7890.className = 'n1-badge is-sq ' + (prx.port_7890_ok ? 'ok' : 'bad');
		this.renderProxy204Badge();
		this.refs.kpiTproxyInfo.textContent = 'n1_tproxy: ' + (prx.tproxy_active ? ((prx.tproxy_rules_count || 0) + ' 条链路规则') : '未激活');

		// KPI 5: 网关与组网
		this.refs.kpiMg.setValue((mg.model_count || 0) + ' 模型');
		this.refs.kpiMg.setBadge(mg.gateway_ok ? '3425 就绪' : '3425 离线', mg.gateway_ok ? 'ok' : 'bad');
		this.refs.kpiMg.setMeta(
			'今日 ' + n1api.fmtNum(mg.usage_today) + ' / 累计 ' + n1api.fmtNum(mg.usage_total),
			'Tailscale ' + fmtTsState(ts.state)
		);

		// Middle 3x2 Service Cards (Race-Safe via dual.isBusy())
		var memTotalKb = parseInt(sys.mem_total_kb, 10) || 1;
		SERVICES.forEach(function(svc) {
			var st = (data.services && data.services[svc.id]) || {};
			var ref = self.refs.cards[svc.id];
			if (!ref) return;

			var isUp = !!st.running;
			ref.card.className = 'n1-svc-card ' + (isUp ? 'is-up' : 'is-down');
			if (!ref.dual.isBusy()) {
				ref.dual.update(st);
			}

			var rssKb = parseInt(st.rss_kb, 10) || 0;
			var pidText = st.pid
				? ('PID ' + st.pid + ' · RSS ' + n1api.fmtKb(rssKb) + ' (' + ((rssKb * 100 / memTotalKb).toFixed(1)) + '%)')
				: (svc.id === 'n1-tproxy' ? (isUp ? '内核 nftables 规则已激活' : 'nftables 规则表未加载') : '进程未运行');
			ref.pidLine.textContent = pidText;

			clearChildren(ref.portsWrap);
			var ports = Array.isArray(st.ports) ? st.ports : [];
			if (ports.length) {
				ports.forEach(function(p) {
					var raw = String(p);
					var label = /^\d+$/.test(raw) ? (':' + raw) : raw.replace(/\(nft\)$/, ' (nft)');
					ref.portsWrap.appendChild(E('span', { 'class': 'n1-port-chip' }, label));
				});
			}
			else {
				ref.portsWrap.appendChild(E('span', { 'class': 'n1-muted' }, '无监听端口'));
			}

			ref.summary.textContent = self.buildServiceSummary(svc.id, st, data);
		});

		// Collapsible Diagnostics (Topology + Watchdog + Crons + Events)
		var topoHops = [
			true,
			!!topo.lan_dns_ok,
			!!topo.tproxy_ok,
			!!topo.mihomo_ok,
			!!topo.cf_ok,
			!!topo.cf_ok,
			!!(topo.magpie_gw_ok && topo.magpie_web_ok)
		];
		var topoOkCount = topoHops.filter(Boolean).length;
		this.refs.diagTopoBadge.textContent = topoOkCount + '/7 链路正常';
		this.refs.diagTopoBadge.className = 'n1-badge ' + (topoOkCount === 7 ? 'ok' : 'warn');

		setHopState(this.refs.topo.lan, true, data.lan_subnet || 'LAN');
		setHopState(this.refs.topo.mosdns, !!topo.lan_dns_ok,
			dns.local_latency_ms >= 0 ? (':53 · ' + dns.local_latency_ms + ' ms') : ':53');
		setHopState(this.refs.topo.tproxy, !!topo.tproxy_ok,
			prx.tproxy_active ? ('nft · ' + (prx.tproxy_rules_count || 0) + ' 规则') : '未加载');
		setHopState(this.refs.topo.mihomo, !!topo.mihomo_ok, ':7893 / :7890');
		setHopState(this.refs.topo.pub, !!topo.cf_ok, 'CF Edge');
		setHopState(this.refs.topo.cf, !!topo.cf_ok, cfHa + '/' + cfTgt + ' HA');
		setHopState(this.refs.topo.magpie, !!(topo.magpie_gw_ok && topo.magpie_web_ok), ':3425 / :3430');

		var wd = data.watchdog;
		if (wd && wd.ts) {
			var allWdOk = (wd.mosdns === 'ok' && wd.mihomo === 'ok' && wd['n1-tproxy'] === 'ok');
			this.refs.wdTs.textContent = '最近探活：' + wd.ts;
			this.refs.wdPill.textContent = allWdOk ? '探活正常' : '存在告警';
			this.refs.wdPill.className = 'n1-badge ' + (allWdOk ? 'ok' : 'warn');
			this.refs.diagWdBadge.textContent = allWdOk ? 'Watchdog 探活正常' : 'Watchdog 告警';
			this.refs.diagWdBadge.className = 'n1-badge ' + (allWdOk ? 'ok' : 'warn');
			this.refs.wdDetail.textContent = 'mosdns=' + wd.mosdns + ' · mihomo=' + wd.mihomo + ' · n1-tproxy=' + wd['n1-tproxy'];
		}
		else {
			this.refs.wdTs.textContent = '最近探活：暂无记录';
			this.refs.wdPill.textContent = '未巡检';
			this.refs.wdPill.className = 'n1-badge warn';
			this.refs.diagWdBadge.textContent = 'Watchdog 未巡检';
			this.refs.diagWdBadge.className = 'n1-badge warn';
			this.refs.wdDetail.textContent = '等待 Cron 触发，或点击上方「Watchdog 自检」立即探活';
		}

		clearChildren(this.refs.cronWrap);
		var crons = Array.isArray(data.crons) ? data.crons : [];
		var updateOn = 0;
		var updateTotal = 0;
		var wdCronOn = false;
		crons.forEach(function(c) {
			if (c.id === 'watchdog') {
				if (c.enabled) wdCronOn = true;
			}
			else {
				updateTotal++;
				if (c.enabled) updateOn++;
			}
			self.refs.cronWrap.appendChild(E('span', { 'class': 'n1-cron-chip' }, [
				E('span', { 'class': 'n1-dot ' + (c.enabled ? 'ok' : 'bad'), 'aria-hidden': 'true' }),
				E('strong', {}, c.label || c.id),
				E('span', { 'class': 'n1-muted n1-mono' }, c.schedule || '—'),
				E('span', { 'class': 'n1-sr-only' }, c.enabled ? '已启用' : '已停用')
			]));
		});
		this.refs.diagCronBadge.textContent = '更新 ' + updateOn + '/' + (updateTotal || 2) + (wdCronOn ? ' + 守护' : '');

		var events = Array.isArray(data.recent_events) ? data.recent_events : [];
		this.refs.eventLog.textContent = events.length ? events.join('\n') : '暂无近期事件记录';

		this.recordTrendSample(data);
	},

	render: function() {
		var self = this;
		n1api.ensureCss();
		this.cleanupTimers();

		this.guard = n1api.createRequestGuard();
		this.wolGuard = n1api.createRequestGuard();
		this.refs = { cards: {}, topo: {} };
		this.prevCounters = null;
		this.trendHistory = [];
		this.chartMode = 'bw';
		this.chartGradId = n1api.uid('ovgrad');
		this.mountedOnce = false;
		this.proxy204State = null;

		this.doctorPanel = n1api.createDoctorPanel({
			cacheKey: 'doctor_last',
			onResult: function(rep) {
				self.syncDoctorResult(rep);
			}
		});

		this.refs.errText = E('span', {}, '');
		this.refs.errBox = E('div', { 'class': 'n1-alert bad', 'role': 'alert', 'style': 'display:none' }, [
			n1api.icon('error', 16),
			this.refs.errText
		]);

		// ===== 1. Topbar (Refresh Cadence + Uptime + Built-in Dark/Light Toggle + Mobile 6-Icon Dock) =====
		this.refs.refreshPillText = E('span', {}, fmtRefreshLabel(this.refreshSec));
		this.refs.refreshPillBtn = E('button', {
			'type': 'button',
			'class': 'n1-meta-pill',
			'title': '点击切换自动刷新频率（5s / 10s / 30s / 关闭）',
			'aria-label': '自动刷新频率：' + fmtRefreshLabel(this.refreshSec) + '（点击切换）',
			'click': function() { self.cycleRefreshCadence(); }
		}, [ n1api.icon('refresh', 13), this.refs.refreshPillText ]);

		this.refs.uptimePill = E('span', { 'class': 'n1-meta-pill is-hide-sm', 'aria-label': '路由器运行时长' }, '运行 —');

		this.shellHeader = n1api.renderShellHeader('overview', {
			statusLevel: 'ok',
			statusText: '检测中',
			rightPills: [
				this.refs.refreshPillBtn,
				this.refs.uptimePill
			],
			onThemeChange: function() {
				self.renderTrendChart();
			}
		});

		// ===== 2. Action Bar (No duplicate Refresh button; single Primary CTA) =====
		this.refs.svcStateBadge = E('span', { 'class': 'n1-badge' }, '检测中…');
		this.refs.updBadge = E('span', { 'class': 'n1-badge warn', 'style': 'display:none' }, '规则更新中');

		var actionBar = E('div', { 'class': 'n1-actionbar' }, [
			E('div', { 'class': 'n1-subtitle-wrap' }, [
				E('p', { 'class': 'n1-subtitle' }, '监控 6 项核心服务实时状态、资源水位、链路健康与远程唤醒'),
				this.refs.svcStateBadge,
				this.refs.updBadge
			]),
			E('div', { 'class': 'n1-actions-row' }, [
				E('button', {
					'type': 'button',
					'class': 'n1-btn',
					'click': function(ev) { self.doctorPanel.openDrawer(true, ev.currentTarget); }
				}, [ n1api.icon('stethoscope', 14), E('span', {}, '一键全链路体检') ]),
				E('button', {
					'type': 'button',
					'class': 'n1-btn',
					'click': function(ev) { self.handleWatchdogRun(ev); }
				}, [ n1api.icon('shield', 14), E('span', {}, 'Watchdog 自检') ]),
				E('button', {
					'type': 'button',
					'class': 'n1-btn is-primary',
					'click': function(ev) { self.handleUpdate(ev); }
				}, [ n1api.icon('download', 14), E('span', {}, '更新规则与订阅') ])
			])
		]);

		// ===== 3. Top 5 Equal-Height KPI Cards (Neutral Skeleton Default) =====
		this.refs.kpiHealth = n1api.createKpiCard({ title: '系统健康', icon: 'activity', loading: true });
		this.refs.kpiDns = n1api.createKpiCard({ title: '全屋 DNS', icon: 'dns', loading: true });
		this.refs.kpiMg = n1api.createKpiCard({ title: '网关与组网', icon: 'sparkles', loading: true });

		this.refs.memPct = E('span', { 'class': 'n1-res-pct' }, '—%');
		this.refs.memDetail = E('span', { 'class': 'n1-res-detail' }, '检测中');
		this.refs.memBar = makeProgressBar('内存占用率', 'is-mem');

		this.refs.stPct = E('span', { 'class': 'n1-res-pct' }, '—%');
		this.refs.stDetail = E('span', { 'class': 'n1-res-detail' }, '检测中');
		this.refs.stBar = makeProgressBar('数据盘占用率', 'is-disk');

		this.refs.tmpPct = E('span', { 'class': 'n1-res-pct' }, '—%');
		this.refs.tmpDetail = E('span', { 'class': 'n1-res-detail' }, '检测中');
		this.refs.tmpBar = makeProgressBar('/tmp 占用率', 'is-tmp');

		this.refs.kpiProxyCf = E('span', { 'class': 'n1-badge' }, '检测中');
		this.refs.kpiProxy7890 = E('span', { 'class': 'n1-badge is-sq' }, '7890 —');
		this.refs.speedBadge = E('span', { 'class': 'n1-badge info is-sq' }, '204 未测');
		this.refs.kpiTproxyInfo = E('div', {}, 'n1_tproxy: 检测中');

		var kpiGrid = E('section', { 'class': 'n1-kpi-grid cols-5', 'aria-label': '核心指标总览' }, [
			this.refs.kpiHealth.el,
			E('div', { 'class': 'n1-kpi-card' }, [
				E('div', { 'class': 'n1-kpi-head' }, [
					E('span', { 'class': 'n1-kpi-title' }, [ n1api.icon('server', 15), E('span', {}, '资源水位') ])
				]),
				E('div', { 'class': 'n1-res-list' }, [
					E('div', { 'class': 'n1-res-row' }, [
						E('div', { 'class': 'n1-res-top' }, [
							E('span', { 'class': 'n1-res-left' }, [ '内存 ', this.refs.memPct ]),
							this.refs.memDetail
						]),
						this.refs.memBar.track
					]),
					E('div', { 'class': 'n1-res-row' }, [
						E('div', { 'class': 'n1-res-top' }, [
							E('span', { 'class': 'n1-res-left' }, [ '数据盘 ', this.refs.stPct ]),
							this.refs.stDetail
						]),
						this.refs.stBar.track
					]),
					E('div', { 'class': 'n1-res-row' }, [
						E('div', { 'class': 'n1-res-top' }, [
							E('span', { 'class': 'n1-res-left' }, [ '/tmp ', this.refs.tmpPct ]),
							this.refs.tmpDetail
						]),
						this.refs.tmpBar.track
					])
				])
			]),
			this.refs.kpiDns.el,
			E('div', { 'class': 'n1-kpi-card' }, [
				E('div', { 'class': 'n1-kpi-head' }, [
					E('span', { 'class': 'n1-kpi-title' }, [ n1api.icon('svc-mihomo', 15), E('span', {}, '代理与穿透') ]),
					this.refs.kpiProxyCf
				]),
				E('div', { 'class': 'n1-inline-row' }, [
					this.refs.kpiProxy7890,
					this.refs.speedBadge
				]),
				E('div', { 'class': 'n1-inline-row' }, [
					E('button', {
						'type': 'button',
						'class': 'n1-btn is-xs',
						'click': function(ev) { self.handleSpeedtest(ev); }
					}, [ n1api.icon('gauge', 13), E('span', {}, '204 测速') ])
				]),
				E('div', { 'class': 'n1-kpi-meta' }, [
					this.refs.kpiTproxyInfo
				])
			]),
			this.refs.kpiMg.el
		]);

		// ===== 4. Middle 3x2 Core Service Matrix (Unified Race-Safe Dual Pill Switches) =====
		var svcGrid = E('div', { 'class': 'n1-svc-grid' }, SERVICES.map(function(svc) {
			var dual = n1api.createSvcDualSwitches(svc.id, {
				onChanged: function() { self.refresh(false); }
			});
			dual.runSw.setDisabled(true);
			dual.autoSw.setDisabled(true);

			var pidLine = E('div', { 'class': 'n1-svc-pid' }, '探测中…');
			var portsWrap = E('div', { 'class': 'n1-svc-ports' }, [ n1api.skeletonBlock('96px', '18px') ]);
			var summary = E('div', { 'class': 'n1-svc-summary' }, '正在读取实时指标…');

			var card = E('article', { 'class': 'n1-svc-card', 'aria-label': svc.title + ' 服务卡片' }, [
				E('div', { 'class': 'n1-svc-head' }, [
					E('div', { 'class': 'n1-svc-id' }, [
						E('span', { 'class': 'n1-svc-icon', 'aria-hidden': 'true' }, [ n1api.icon(svc.icon, 18) ]),
						E('div', { 'class': 'n1-svc-titles' }, [
							E('div', { 'class': 'n1-svc-name' }, svc.title),
							E('div', { 'class': 'n1-svc-desc' }, svc.desc)
						])
					]),
					dual.el
				]),
				pidLine,
				portsWrap,
				summary,
				E('div', { 'class': 'n1-svc-foot' }, [
					E('button', {
						'type': 'button',
						'class': 'n1-btn is-sm',
						'aria-label': '重启 ' + svc.title,
						'click': function(ev) { self.handleRestartSvc(svc, ev.currentTarget); }
					}, [ n1api.icon('restart', 13), E('span', {}, '重启') ]),
					E('a', {
						'class': 'n1-link',
						'href': n1api.tabHref(svc.tab),
						'aria-label': '前往 ' + svc.title + ' 配置页'
					}, [ E('span', {}, '前往配置'), n1api.icon('chevron-right', 14) ])
				])
			]);

			self.refs.cards[svc.id] = {
				card: card,
				dual: dual,
				pidLine: pidLine,
				portsWrap: portsWrap,
				summary: summary
			};

			return card;
		}));

		var svcSection = E('section', { 'aria-label': '核心服务矩阵' }, [
			E('div', { 'class': 'n1-sec-head' }, [
				E('h2', { 'class': 'n1-sec-title' }, '核心服务矩阵'),
				E('span', { 'class': 'n1-sec-legend' }, '左关右开 · 左侧运行启停 / 右侧开机自启')
			]),
			svcGrid
		]);

		// ===== 5. Bottom Dual-Column Cards (Trend Chart + WOL) =====
		this.refs.chartHeading = E('span', { 'class': 'n1-chart-heading' }, 'LAN 实时流量 (br-lan)');
		this.refs.chartLive = E('div', { 'class': 'n1-chart-live' });
		this.refs.chartSvg = document.createElementNS(SVG_NS, 'svg');
		this.refs.chartSvg.setAttribute('viewBox', '0 0 560 150');
		this.refs.chartSvg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
		this.refs.chartSvg.setAttribute('class', 'n1-chart-svg');
		this.refs.chartSvg.setAttribute('role', 'img');
		this.refs.chartSvg.setAttribute('aria-label', 'LAN 实时流量趋势图');

		this.refs.chartTooltip = E('div', { 'class': 'n1-chart-tooltip', 'style': 'display:none', 'aria-live': 'polite' }, '');
		this.refs.chartHint = E('div', { 'class': 'n1-chart-empty-hint' }, '正在采集首组实时采样点…');
		this.refs.chartXAxis = E('div', { 'class': 'n1-chart-xaxis' });
		this.refs.chartPeak = E('span', { 'class': 'n1-muted n1-num' }, '0/' + TREND_MAX_POINTS + ' 点');

		this.refs.modeBwBtn = E('button', {
			'type': 'button',
			'class': 'n1-seg-btn is-active',
			'aria-pressed': 'true',
			'click': function() { self.setChartMode('bw'); }
		}, 'LAN 流量 (br-lan)');

		this.refs.modeDnsBtn = E('button', {
			'type': 'button',
			'class': 'n1-seg-btn',
			'aria-pressed': 'false',
			'click': function() { self.setChartMode('dns'); }
		}, 'DNS QPS (mosdns)');

		this.refs.wolMethodBadge = E('span', { 'class': 'n1-badge' }, '检测中');
		this.refs.wolList = E('div', { 'class': 'n1-wol-list' }, [
			n1api.skeletonBlock('100%', '54px')
		]);

		var bottomGrid = E('div', { 'class': 'n1-grid-2' }, [
			E('section', { 'class': 'n1-card', 'aria-label': '实时带宽与 DNS 趋势' }, [
				E('div', { 'class': 'n1-card-head' }, [
					E('h3', { 'class': 'n1-card-title' }, [ n1api.icon('chart', 16), E('span', {}, '实时带宽与 DNS 趋势') ]),
					E('span', { 'class': 'n1-muted' }, '内存环形缓冲 · 零写盘')
				]),
				E('div', { 'class': 'n1-card-body' }, [
					E('div', { 'class': 'n1-chart-well' }, [
						E('div', { 'class': 'n1-chart-top' }, [
							this.refs.chartHeading,
							this.refs.chartLive
						]),
						E('div', { 'class': 'n1-chart-svg-box' }, [
							this.refs.chartSvg,
							this.refs.chartTooltip,
							this.refs.chartHint
						]),
						this.refs.chartXAxis,
						E('div', { 'class': 'n1-chart-foot' }, [
							E('div', { 'class': 'n1-pill-list', 'role': 'group', 'aria-label': '切换趋势指标' }, [
								this.refs.modeBwBtn,
								this.refs.modeDnsBtn
							]),
							this.refs.chartPeak
						])
					])
				])
			]),
			E('section', { 'class': 'n1-card', 'aria-label': '远程唤醒 WOL' }, [
				E('div', { 'class': 'n1-card-head' }, [
					E('h3', { 'class': 'n1-card-title' }, [ n1api.icon('power', 16), E('span', {}, '远程唤醒 (WOL)') ]),
					E('div', { 'class': 'n1-inline-row' }, [
						this.refs.wolMethodBadge,
						E('button', {
							'type': 'button',
							'class': 'n1-btn is-sm',
							'click': function() { self.handleWolAddModal(); }
						}, [ n1api.icon('plus', 13), E('span', {}, '添加主机') ])
					])
				]),
				E('div', { 'class': 'n1-card-body' }, [
					this.refs.wolList
				])
			])
		]);

		// ===== 6. Compact Collapsible Diagnostics Summary =====
		this.refs.diagTopoBadge = E('span', { 'class': 'n1-badge' }, '链路检测中');
		this.refs.diagWdBadge = E('span', { 'class': 'n1-badge' }, 'Watchdog 检测中');
		this.refs.diagCronBadge = E('span', { 'class': 'n1-badge' }, '定时任务');

		this.refs.topo.lan = makeHop('LAN', 'LAN');
		this.refs.topo.mosdns = makeHop('mosdns', ':53');
		this.refs.topo.tproxy = makeHop('n1-tproxy', 'nft');
		this.refs.topo.mihomo = makeHop('mihomo', ':7893/:7890');
		this.refs.topo.pub = makeHop('公网', 'CF Edge');
		this.refs.topo.cf = makeHop('cloudflared', 'HA');
		this.refs.topo.magpie = makeHop('magpie', ':3425/:3430');

		this.refs.wdTs = E('span', { 'class': 'n1-muted n1-num' }, '最近探活：—');
		this.refs.wdPill = E('span', { 'class': 'n1-badge' }, '检测中');
		this.refs.wdDetail = E('div', { 'class': 'n1-mono n1-muted' }, '—');
		this.refs.cronWrap = E('div', { 'class': 'n1-cron-list' });
		this.refs.eventLog = E('pre', { 'class': 'n1-log-console' }, '载入中…');

		var diagDetails = E('details', { 'class': 'n1-details' }, [
			E('summary', {}, [
				E('span', { 'class': 'n1-inline-row' }, [
					n1api.icon('network', 15),
					E('span', {}, '主链路拓扑与 Watchdog 心跳摘要'),
					this.refs.diagTopoBadge,
					this.refs.diagWdBadge,
					this.refs.diagCronBadge
				]),
				E('span', { 'class': 'n1-inline-row n1-muted' }, [
					E('span', {}, '展开详情'),
					E('span', { 'class': 'n1-details-chevron', 'aria-hidden': 'true' }, [ n1api.icon('chevron-right', 14) ])
				])
			]),
			E('div', { 'class': 'n1-details-body' }, [
				E('div', { 'class': 'n1-grid-2' }, [
					E('div', { 'class': 'n1-subcard' }, [
						E('div', { 'class': 'n1-subcard-head' }, [
							E('span', { 'class': 'n1-subcard-title' }, '主链路拓扑状态'),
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
					E('div', { 'class': 'n1-subcard' }, [
						E('div', { 'class': 'n1-subcard-head' }, [
							E('span', { 'class': 'n1-subcard-title' }, 'Watchdog 心跳与事件流'),
							E('div', { 'class': 'n1-inline-row' }, [
								this.refs.wdPill,
								E('a', { 'class': 'n1-link', 'href': n1api.tabHref('ops') + '#logs' }, [
									E('span', {}, '完整日志'),
									n1api.icon('chevron-right', 14)
								])
							])
						]),
						E('div', { 'class': 'n1-subcard-head' }, [
							this.refs.wdTs,
							this.refs.wdDetail
						]),
						this.refs.cronWrap,
						this.refs.eventLog
					])
				])
			])
		]);

		var node = E('div', { 'class': 'cbi-map n1-shell' }, [
			this.shellHeader.el,
			E('div', { 'class': 'n1-container' }, [
				actionBar,
				this.refs.errBox,
				kpiGrid,
				svcSection,
				bottomGrid,
				diagDetails
			])
		]);
		this.rootEl = node;

		// Cross-tab sync: hydrate latest Home Net Doctor 204 result if available
		var cachedDoctor = n1api.cacheGet('doctor_last', 300000);
		if (cachedDoctor) this.syncDoctorResult(cachedDoctor);

		// Instant session-cache echo + silent live refresh
		var cachedOv = n1api.cacheGet('overview', 30000);
		if (cachedOv && cachedOv.ok) {
			this.data = cachedOv;
			this.applyData();
		}
		var cachedWol = n1api.cacheGet('wol_list', 30000);
		if (cachedWol && cachedWol.ok) {
			this.wolData = cachedWol;
			this.renderWolList();
		}

		this.refresh(true);
		window.requestAnimationFrame(function() {
			if (self.guard && self.guard.isMounted(self.rootEl))
				self.mountedOnce = true;
			self.setupPoll(self.refreshSec);
		});

		// Warm up first delta sample after ~2.5s so real chart plots quickly
		this.warmupTimer = window.setTimeout(function() {
			self.warmupTimer = null;
			if (!self.trendHistory.length && self.guard && self.guard.isMounted(self.rootEl)) {
				self.mountedOnce = true;
				self.refresh(false);
			}
		}, 2500);

		return node;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
