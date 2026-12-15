'use strict';
'require view';
'require poll';
'require n1-netstack.api as n1api';

/*
 * Tab 1: N1 旁路由实时监控台（总览与自启）
 * 1:1 监控台视觉布局：顶栏分段导航 + 操作栏 + 5 列 KPI + 3x2 服务矩阵 + 双曲线趋势图 & WOL 卡片
 */

var CSS_VER = '20261214c';
var STORAGE_KEY = 'n1_netstack_refresh_sec';
var TREND_MAX_POINTS = 20;
var SVG_NS = 'http://www.w3.org/2000/svg';
var REFRESH_STEPS = [ 5, 10, 30, 0 ];

var NAV_TABS = [
	{ id: 'overview', label: '总览与自启' },
	{ id: 'dns',      label: 'DNS 与分流' },
	{ id: 'proxy',    label: '代理与透明转发' },
	{ id: 'magpie',   label: 'Magpie 网关' },
	{ id: 'tunnel',   label: '隧道与组网' },
	{ id: 'ops',      label: '运维与日志' }
];

var SERVICES = [
	{ id: 'mosdns',      title: 'mosdns',      desc: 'DNS 分流与双缓存',   tab: 'dns',    icon: 'svc-mosdns' },
	{ id: 'mihomo',      title: 'mihomo',      desc: '代理内核与策略组',   tab: 'proxy',  icon: 'svc-mihomo' },
	{ id: 'n1-tproxy',   title: 'n1-tproxy',   desc: 'nftables 透明转发',  tab: 'proxy',  icon: 'svc-tproxy' },
	{ id: 'magpie',      title: 'magpie',      desc: '本机 AI 模型网关',   tab: 'magpie', icon: 'svc-magpie' },
	{ id: 'cloudflared', title: 'cloudflared', desc: 'Cloudflare 隧道',    tab: 'tunnel', icon: 'svc-cloud' },
	{ id: 'tailscale',   title: 'tailscale',   desc: 'Tailscale 远程组网', tab: 'tunnel', icon: 'svc-mesh' }
];

var OV_ICON_SVGS = {
	router:
		'<rect x="3" y="14" width="18" height="6" rx="2"/>' +
		'<path d="M6.5 17h.01M10 17h.01M15 17h2"/>' +
		'<path d="M16 14V7"/>' +
		'<path d="M13 6.5a4.5 4.5 0 0 1 6 0"/>' +
		'<path d="M10.8 4.2a7.5 7.5 0 0 1 10.4 0"/>',
	'check-circle':
		'<circle cx="12" cy="12" r="9"/>' +
		'<path d="M8.5 12.2l2.3 2.3 4.7-4.8"/>',
	'svc-mosdns':
		'<path d="M6.5 18h11a4 4 0 0 0 .8-7.9A5.5 5.5 0 0 0 7.6 8.5 3.8 3.8 0 0 0 6.5 18z"/>' +
		'<text x="12" y="15.1" text-anchor="middle" font-size="5.6" font-weight="700" fill="currentColor" stroke="none" font-family="system-ui, sans-serif">DNS</text>',
	'svc-mihomo':
		'<path d="M5 10V5.5L8.5 8h7L19 5.5V10a7 7 0 0 1-14 0z"/>' +
		'<circle cx="9.5" cy="12.5" r="0.9" fill="currentColor" stroke="none"/>' +
		'<circle cx="14.5" cy="12.5" r="0.9" fill="currentColor" stroke="none"/>' +
		'<path d="M10.5 15.2c1 .7 2 .7 3 0"/>',
	'svc-tproxy':
		'<path d="M12 3l2.1 6.4L20.5 12l-6.4 2.6L12 21l-2.1-6.4L3.5 12l6.4-2.6L12 3z"/>',
	'svc-magpie':
		'<rect x="6" y="6" width="12" height="12" rx="2.5"/>' +
		'<path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/>' +
		'<text x="12" y="14.1" text-anchor="middle" font-size="6.4" font-weight="700" fill="currentColor" stroke="none" font-family="system-ui, sans-serif">AI</text>',
	'svc-cloud':
		'<path d="M17.5 18H8.5a5.5 5.5 0 1 1 5.2-7.3h1.3A3.7 3.7 0 1 1 17.5 18z"/>',
	'svc-mesh':
		'<circle cx="12" cy="5.5" r="2.2"/>' +
		'<circle cx="6" cy="17.5" r="2.2"/>' +
		'<circle cx="18" cy="17.5" r="2.2"/>' +
		'<path d="M10.8 7.4L7.2 15.6M13.2 7.4l3.6 8.2M8.2 17.5h7.6"/>',
	gauge:
		'<path d="M4.6 16.5a8.5 8.5 0 1 1 14.8 0"/>' +
		'<path d="M12 13l3.2-3.2"/>' +
		'<circle cx="12" cy="13.5" r="1.2" fill="currentColor" stroke="none"/>',
	monitor:
		'<rect x="3" y="4.5" width="18" height="12" rx="2"/>' +
		'<path d="M8.5 20h7M12 16.5V20"/>'
};

function ovIcon(name, size) {
	var px = size || 16;
	var inner = OV_ICON_SVGS[name];
	if (!inner) return n1api.icon(name, px);
	var svg = document.createElementNS(SVG_NS, 'svg');
	svg.setAttribute('viewBox', '0 0 24 24');
	svg.setAttribute('width', String(px));
	svg.setAttribute('height', String(px));
	svg.setAttribute('aria-hidden', 'true');
	svg.setAttribute('focusable', 'false');
	svg.innerHTML = inner;

	var span = document.createElement('span');
	span.className = 'n1-icon';
	span.style.fontSize = px + 'px';
	span.setAttribute('aria-hidden', 'true');
	span.appendChild(svg);
	return span;
}

function overviewCssLink() {
	var baseHref = (typeof L !== 'undefined' && typeof L.resource === 'function')
		? L.resource('n1-netstack/dashboard.css')
		: '/luci-static/resources/n1-netstack/dashboard.css';
	var href = baseHref + (baseHref.indexOf('?') === -1 ? ('?v=' + CSS_VER) : ('&v=' + CSS_VER));
	return E('link', { 'rel': 'stylesheet', 'href': href });
}

function tabHref(sub) {
	if (typeof L !== 'undefined' && typeof L.url === 'function')
		return L.url('admin/services/n1-netstack/' + sub);
	return '/cgi-bin/luci/admin/services/n1-netstack/' + sub;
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

function fmtCompactUptime(sec) {
	sec = parseInt(sec, 10) || 0;
	var d = Math.floor(sec / 86400);
	var h = Math.floor((sec % 86400) / 3600);
	var m = Math.floor((sec % 3600) / 60);
	if (d > 0) return '运行 ' + d + 'd ' + h + 'h';
	if (h > 0) return '运行 ' + h + 'h ' + m + 'm';
	return '运行 ' + m + 'm';
}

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

function renderOverviewChartSvg(svgEl, seriesList, maxVal, ariaLabel, gradPrefix) {
	while (svgEl.firstChild) svgEl.removeChild(svgEl.firstChild);
	svgEl.setAttribute('aria-label', ariaLabel || '实时趋势面积图');

	var W = 560;
	var H = 132;
	var padL = 4;
	var padR = 4;
	var padT = 10;
	var padB = 6;
	var plotW = W - padL - padR;
	var plotH = H - padT - padB;
	var baseY = padT + plotH;

	var defs = document.createElementNS(SVG_NS, 'defs');
	var gradConfigs = [
		{ id: gradPrefix + '-rx',  color: '#2563eb', topOp: '0.22', botOp: '0.01' },
		{ id: gradPrefix + '-tx',  color: '#10b981', topOp: '0.18', botOp: '0.01' },
		{ id: gradPrefix + '-qps', color: '#2563eb', topOp: '0.22', botOp: '0.01' }
	];
	gradConfigs.forEach(function(g) {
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

	// 4 clean horizontal dashed gridlines
	[ 0, 0.333, 0.666, 1 ].forEach(function(r) {
		var y = (padT + plotH * r).toFixed(1);
		var ln = document.createElementNS(SVG_NS, 'line');
		ln.setAttribute('x1', String(padL));
		ln.setAttribute('x2', String(W - padR));
		ln.setAttribute('y1', y);
		ln.setAttribute('y2', y);
		ln.setAttribute('class', 'n1-ov-chart-gridline');
		svgEl.appendChild(ln);
	});

	var topScale = Math.max(maxVal || 0, 1);

	seriesList.forEach(function(s) {
		var vals = s.values || [];
		if (!vals.length) return;

		var plotVals = (vals.length === 1) ? [ vals[0], vals[0] ] : vals;
		var pts = [];
		var n = plotVals.length;
		for (var i = 0; i < n; i++) {
			var x = padL + (plotW * i) / (n - 1);
			var ratio = Math.min(1, Math.max(0, (Number(plotVals[i]) || 0) / topScale));
			var y = baseY - ratio * plotH;
			pts.push({ x: x, y: y });
		}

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
		path.setAttribute('class', 'n1-ov-chart-path ' + s.cls);
		svgEl.appendChild(path);
	});
}

function makeOvProgressBar(label, baseVariant) {
	var fill = E('div', { 'class': 'n1-ov-bar-fill ' + baseVariant, 'style': 'width:0%' });
	var track = E('div', {
		'class': 'n1-ov-bar-track',
		'role': 'progressbar',
		'aria-label': label,
		'aria-valuemin': '0',
		'aria-valuemax': '100',
		'aria-valuenow': '0'
	}, [ fill ]);
	return { track: track, fill: fill, baseVariant: baseVariant };
}

function setOvProgressBar(bar, pct) {
	var clamped = Math.min(100, Math.max(0, Math.round(pct || 0)));
	var visualW = (clamped > 0 && clamped < 2) ? 2 : clamped;
	var cls = bar.baseVariant;
	if (clamped >= 88) cls = 'is-danger';
	else if (clamped >= 75) cls = 'is-warn';
	bar.fill.style.width = visualW + '%';
	bar.fill.className = 'n1-ov-bar-fill ' + cls;
	bar.track.setAttribute('aria-valuenow', String(clamped));
}

function makePillSwitch(opts) {
	opts = opts || {};
	var checked = !!opts.initial;
	var labelEl = E('span', { 'class': 'n1-ov-pill-sw-label' }, '');
	var knobEl = E('span', { 'class': 'n1-ov-pill-sw-knob', 'aria-hidden': 'true' });

	var btn = E('button', {
		'type': 'button',
		'role': 'switch',
		'aria-checked': checked ? 'true' : 'false',
		'class': 'n1-ov-pill-sw ' + (opts.kindClass || 'is-run')
	}, [ labelEl, knobEl ]);

	var setChecked = function(next) {
		checked = !!next;
		var txt = checked ? (opts.onLabel || '已开启') : (opts.offLabel || '已关闭');
		btn.setAttribute('aria-checked', checked ? 'true' : 'false');
		labelEl.textContent = txt;
		if (opts.ariaLabel)
			btn.setAttribute('aria-label', opts.ariaLabel + '：' + txt);
	};

	btn.addEventListener('click', function() {
		if (btn.disabled) return;
		if (typeof opts.onToggle === 'function')
			opts.onToggle(!checked, setChecked, btn);
	});

	setChecked(checked);

	return {
		el: btn,
		setChecked: setChecked,
		isChecked: function() { return checked; }
	};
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
	pollFn: null,
	refreshSec: 10,
	prevCounters: null,
	trendHistory: [],
	chartMode: 'bw',
	chartGradId: null,
	warmupTimer: null,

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
		if (this.refs.refreshPillText)
			this.refs.refreshPillText.textContent = fmtRefreshLabel(sec);
		if (this.refs.refreshPillBtn)
			this.refs.refreshPillBtn.setAttribute('aria-label', '自动刷新频率：' + fmtRefreshLabel(sec) + '（点击切换）');
		if (sec > 0) {
			this.pollFn = function() {
				return self.refresh(false);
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
			this.refs.modeBwBtn.className = 'n1-ov-chart-mode-btn' + (this.chartMode === 'bw' ? ' is-active' : '');
			this.refs.modeBwBtn.setAttribute('aria-pressed', this.chartMode === 'bw' ? 'true' : 'false');
		}
		if (this.refs.modeDnsBtn) {
			this.refs.modeDnsBtn.className = 'n1-ov-chart-mode-btn' + (this.chartMode === 'dns' ? ' is-active' : '');
			this.refs.modeDnsBtn.setAttribute('aria-pressed', this.chartMode === 'dns' ? 'true' : 'false');
		}
		this.renderTrendChart();
	},

	renderTrendAxis: function(hist) {
		if (!this.refs.chartXAxis) return;
		this.refs.chartXAxis.innerHTML = '';
		var ticks = [];
		var now = Date.now();
		var stepMs = (this.refreshSec > 0 ? this.refreshSec : 10) * 1000;

		if (hist.length >= 2) {
			var spanMs = hist[hist.length - 1].tsMs - hist[0].tsMs;
			var withSec = (spanMs < 180000);
			var count = Math.min(6, hist.length);
			for (var i = 0; i < count; i++) {
				var idx = Math.round((i * (hist.length - 1)) / (count - 1));
				ticks.push(fmtClockTick(hist[idx].tsMs, withSec));
			}
		}
		else {
			var withSecInit = (stepMs * 5 < 180000);
			for (var k = 5; k >= 0; k--) {
				ticks.push(fmtClockTick(now - k * stepMs, withSecInit));
			}
		}

		ticks.forEach(function(t) {
			this.refs.chartXAxis.appendChild(E('span', {}, t));
		}, this);
	},

	renderTrendChart: function() {
		if (!this.refs.chartSvg) return;
		var hist = this.trendHistory || [];
		var n = hist.length;
		var isDns = (this.chartMode === 'dns');

		this.refs.chartHeading.textContent = isDns ? 'DNS 实时查询速率 (mosdns)' : 'LAN 实时流量 (br-lan)';
		this.refs.chartLive.innerHTML = '';

		if (n === 0) {
			if (isDns) {
				this.refs.chartLive.appendChild(E('span', { 'class': 'n1-ov-chart-live-item' }, [
					E('span', { 'class': 'n1-ov-line-swatch qps', 'aria-hidden': 'true' }),
					E('span', {}, 'QPS — (蓝色)')
				]));
			}
			else {
				this.refs.chartLive.appendChild(E('span', { 'class': 'n1-ov-chart-live-item' }, [
					E('span', { 'class': 'n1-ov-line-swatch rx', 'aria-hidden': 'true' }),
					E('span', {}, 'RX — (蓝色)')
				]));
				this.refs.chartLive.appendChild(E('span', { 'class': 'n1-ov-chart-live-item' }, [
					E('span', { 'class': 'n1-ov-line-swatch tx', 'aria-hidden': 'true' }),
					E('span', {}, 'TX — (绿色)')
				]));
			}
			this.refs.chartHint.style.display = '';
			this.refs.chartHint.textContent = '正在采集首组实时采样点…';
			this.refs.chartPeak.textContent = '0/' + TREND_MAX_POINTS + ' 点';
			renderOverviewChartSvg(this.refs.chartSvg, [], 1, '实时趋势图正在采集基线样本', this.chartGradId);
			this.renderTrendAxis(hist);
			return;
		}

		this.refs.chartHint.style.display = 'none';
		var last = hist[n - 1];

		if (isDns) {
			var qpsVals = hist.map(function(p) { return p.qps; });
			var qPeak = 1;
			for (var j = 0; j < n; j++) {
				if (qpsVals[j] > qPeak) qPeak = qpsVals[j];
			}
			this.refs.chartLive.appendChild(E('span', { 'class': 'n1-ov-chart-live-item' }, [
				E('span', { 'class': 'n1-ov-line-swatch qps', 'aria-hidden': 'true' }),
				E('span', {}, 'QPS ' + fmtQps(last.qps) + ' (蓝色)')
			]));
			this.refs.chartPeak.textContent = '峰值 ' + fmtQps(qPeak) + ' · ' + n + '/' + TREND_MAX_POINTS + ' 点';
			renderOverviewChartSvg(
				this.refs.chartSvg,
				[ { values: qpsVals, cls: 'qps' } ],
				qPeak * 1.18,
				'DNS 实时 QPS：当前 ' + fmtQps(last.qps) + '，峰值 ' + fmtQps(qPeak),
				this.chartGradId
			);
		}
		else {
			var rxVals = hist.map(function(p) { return p.rx; });
			var txVals = hist.map(function(p) { return p.tx; });
			var bwPeak = 1;
			for (var i = 0; i < n; i++) {
				if (rxVals[i] > bwPeak) bwPeak = rxVals[i];
				if (txVals[i] > bwPeak) bwPeak = txVals[i];
			}
			this.refs.chartLive.appendChild(E('span', { 'class': 'n1-ov-chart-live-item' }, [
				E('span', { 'class': 'n1-ov-line-swatch rx', 'aria-hidden': 'true' }),
				E('span', {}, 'RX ' + fmtRateKb(last.rx) + ' (蓝色)')
			]));
			this.refs.chartLive.appendChild(E('span', { 'class': 'n1-ov-chart-live-item' }, [
				E('span', { 'class': 'n1-ov-line-swatch tx', 'aria-hidden': 'true' }),
				E('span', {}, 'TX ' + fmtRateKb(last.tx) + ' (绿色)')
			]));
			this.refs.chartPeak.textContent = '峰值 ' + fmtRateKb(bwPeak) + ' · ' + n + '/' + TREND_MAX_POINTS + ' 点';
			renderOverviewChartSvg(
				this.refs.chartSvg,
				[
					{ values: rxVals, cls: 'rx' },
					{ values: txVals, cls: 'tx' }
				],
				bwPeak * 1.18,
				'LAN 实时流量：RX ' + fmtRateKb(last.rx) + '，TX ' + fmtRateKb(last.tx),
				this.chartGradId
			);
		}

		this.renderTrendAxis(hist);
	},

	renderWolList: function() {
		var self = this;
		if (!this.refs.wolList) return;
		this.refs.wolList.innerHTML = '';

		var wd = this.wolData || {};
		if (this.refs.wolMethodBadge) {
			if (wd.etherwake_available) {
				this.refs.wolMethodBadge.textContent = 'etherwake 就绪';
				this.refs.wolMethodBadge.className = 'n1-ov-badge ok';
			}
			else if (wd.method === 'lua-udp-broadcast') {
				this.refs.wolMethodBadge.textContent = 'UDP:9 就绪';
				this.refs.wolMethodBadge.className = 'n1-ov-badge info';
			}
			else {
				this.refs.wolMethodBadge.textContent = '未就绪';
				this.refs.wolMethodBadge.className = 'n1-ov-badge warn';
			}
		}

		var hosts = Array.isArray(wd.hosts) ? wd.hosts : [];
		if (!hosts.length) {
			this.refs.wolList.appendChild(n1api.emptyState({
				icon: 'laptop',
				title: '暂无已保存的 WOL 主机',
				desc: '点击右上角「+ 添加主机」登记 MAC 地址，即可一键远程唤醒局域网设备。'
			}));
			return;
		}

		hosts.forEach(function(h) {
			var st = String(h.arp_state || 'OFFLINE').toUpperCase();
			var stCls = (st === 'REACHABLE' || st === 'DELAY') ? 'ok' : ((st === 'STALE') ? 'warn' : '');
			var stLabel = (st === 'REACHABLE' || st === 'DELAY') ? 'ARP 在线' : ((st === 'STALE') ? '待机/缓存' : '离线');

			var wakeBtn = E('button', {
				'type': 'button',
				'class': 'n1-ov-btn n1-ov-btn-primary n1-ov-btn-sm',
				'aria-label': '立即唤醒 ' + (h.name || h.mac),
				'click': function() { self.handleWolWake(h, wakeBtn); }
			}, [ n1api.icon('power', 13), '立即唤醒' ]);

			var delBtn = E('button', {
				'type': 'button',
				'class': 'n1-ov-btn-icon-subtle',
				'title': '删除主机',
				'aria-label': '删除 WOL 主机 ' + (h.name || h.mac),
				'click': function() { self.handleWolDelete(h); }
			}, [ n1api.icon('trash', 13) ]);

			var metaTokens = [ h.mac || '—' ];
			if (h.ip || h.arp_ip) metaTokens.push(h.ip || h.arp_ip);
			if (h.iface) metaTokens.push(h.iface);

			self.refs.wolList.appendChild(E('div', { 'class': 'n1-ov-wol-item' }, [
				E('div', { 'class': 'n1-ov-wol-left' }, [
					E('div', { 'class': 'n1-ov-wol-title-row' }, [
						ovIcon('monitor', 15),
						E('span', {}, h.name || '未命名主机'),
						E('span', { 'class': 'n1-ov-badge ' + stCls }, stLabel)
					]),
					E('div', { 'class': 'n1-ov-wol-meta' }, metaTokens.join(' · '))
				]),
				E('div', { 'class': 'n1-ov-wol-right' }, [ wakeBtn, delBtn ])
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

	handleRunningToggle: function(svc, wantStart, setState, btnEl) {
		var self = this;
		var meta = (n1api.SVC_META && n1api.SVC_META[svc.id]) || {
			title: svc.title,
			stopWarn: '停止 ' + svc.title + ' 后相关功能将暂时不可用。'
		};

		if (wantStart) {
			btnEl.disabled = true;
			n1api.call('svc-start', [ svc.id ]).then(function(res) {
				btnEl.disabled = false;
				if (!res.ok) {
					setState(false);
					n1api.toast(meta.title + ' 启动失败：' + (res.message || '请查看服务日志'), 'danger');
				}
				else {
					setState(true);
					n1api.toast(meta.title + ' 已启动', 'ok');
				}
				window.setTimeout(function() { self.refresh(false); }, 1200);
			});
		}
		else {
			n1api.confirm(
				'停止 ' + meta.title + '？',
				meta.stopWarn,
				'停止 ' + meta.title,
				'danger',
				function() {
					btnEl.disabled = true;
					n1api.call('svc-stop', [ svc.id ]).then(function(res) {
						btnEl.disabled = false;
						if (!res.ok) {
							setState(true);
							n1api.toast(meta.title + ' 停止失败：' + (res.message || '请查看服务日志'), 'danger');
						}
						else {
							setState(false);
							n1api.toast(meta.title + ' 已停止', 'warning');
						}
						window.setTimeout(function() { self.refresh(false); }, 1200);
					});
				}
			);
		}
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
		this.refs.speedBadge.className = 'n1-ov-badge info is-sq';
		n1api.call('speedtest').then(function(res) {
			if (res.ok) {
				self.refs.speedBadge.textContent = '204 ' + res.latency_ms + 'ms';
				self.refs.speedBadge.className = 'n1-ov-badge ok is-sq';
			}
			else {
				self.refs.speedBadge.textContent = '测速失败';
				self.refs.speedBadge.className = 'n1-ov-badge bad is-sq';
				n1api.toast(res.message || '代理测速失败，请检查 mihomo 节点状态', 'warning');
			}
		}).then(function() {
			btn.disabled = false;
		});
	},

	applyData: function() {
		var self = this;
		var data = this.data || {};

		if (!data.ok) {
			this.refs.errBox.style.display = '';
			this.refs.errText.textContent = data.message || '无法读取监控数据，请点击刷新重试';
			this.refs.brandStatus.className = 'n1-ov-brand-status is-bad';
			this.refs.brandStatusText.textContent = '连接异常';
			this.refs.svcStateBadge.className = 'n1-ov-badge bad';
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
		var allUp = (runCnt === totCnt);

		// Topbar Online Indicator & Uptime Pill
		if (allUp) {
			this.refs.brandStatus.className = 'n1-ov-brand-status';
			this.refs.brandStatusText.textContent = '在线';
			this.refs.svcStateBadge.className = 'n1-ov-badge ok';
			this.refs.svcStateBadge.textContent = '服务状态正常';
		}
		else if (runCnt >= 4) {
			this.refs.brandStatus.className = 'n1-ov-brand-status is-warn';
			this.refs.brandStatusText.textContent = '部分告警';
			this.refs.svcStateBadge.className = 'n1-ov-badge warn';
			this.refs.svcStateBadge.textContent = (totCnt - runCnt) + ' 项服务离线';
		}
		else {
			this.refs.brandStatus.className = 'n1-ov-brand-status is-bad';
			this.refs.brandStatusText.textContent = '离线告警';
			this.refs.svcStateBadge.className = 'n1-ov-badge bad';
			this.refs.svcStateBadge.textContent = (totCnt - runCnt) + ' 项服务离线';
		}

		this.refs.uptimePill.textContent = fmtCompactUptime(sys.uptime_s);

		// ===== KPI 1: 系统健康 =====
		this.refs.kpiHealthVal.textContent = runCnt + ' / ' + totCnt;
		this.refs.kpiHealthBadge.textContent = allUp ? '全栈健康' : '存在离线';
		this.refs.kpiHealthBadge.className = 'n1-ov-badge ' + (allUp ? 'ok' : (runCnt >= 4 ? 'warn' : 'bad'));
		this.refs.kpiUptime.textContent = '运行 ' + n1api.fmtUptime(sys.uptime_s) + ' · OpenWrt ' + (data.openwrt || '—');
		var loadStr = (sys.load_1 && sys.load_5 && sys.load_15)
			? (sys.load_1 + ' / ' + sys.load_5 + ' / ' + sys.load_15)
			: (sys.load ? String(sys.load).trim().replace(/\s+/g, ' / ') : '—');
		this.refs.kpiLoad.textContent = '负载 ' + loadStr;

		// ===== KPI 2: 资源水位 =====
		var memPct = parseInt(sys.mem_pct, 10) || 0;
		var stPct = parseInt(sys.storage_pct, 10) || 0;
		var tmpPct = parseInt(sys.tmp_pct, 10) || 0;

		this.refs.memPct.textContent = memPct + '%';
		this.refs.memDetail.textContent = '(' + n1api.fmtKb(sys.mem_used_kb) + ' / ' + n1api.fmtKb(sys.mem_total_kb) + ')';
		setOvProgressBar(this.refs.memBar, memPct);

		this.refs.stPct.textContent = stPct + '%';
		this.refs.stDetail.textContent = '(' + n1api.fmtKb(sys.storage_used_kb) + ' / ' + n1api.fmtKb(sys.storage_total_kb) + ')';
		setOvProgressBar(this.refs.stBar, stPct);

		this.refs.tmpPct.textContent = tmpPct + '%';
		this.refs.tmpDetail.textContent = '(' + n1api.fmtKb(sys.tmp_used_kb) + ' / ' + n1api.fmtKb(sys.tmp_total_kb) + ')';
		setOvProgressBar(this.refs.tmpBar, tmpPct);

		// ===== KPI 3: 全屋 DNS =====
		var hitRate = (typeof dns.hit_rate === 'number') ? dns.hit_rate.toFixed(1) : '0.0';
		this.refs.kpiDnsVal.textContent = dns.reachable ? (hitRate + '%') : '离线';
		this.refs.kpiDnsBadge.textContent = dns.reachable ? '命中率' : ':9090 不可达';
		this.refs.kpiDnsBadge.className = 'n1-ov-badge ' + (dns.reachable ? 'ok' : 'bad');
		var dnsLatText = (dns.local_latency_ms >= 0) ? ('延迟 ' + dns.local_latency_ms + ' ms') : '探测超时';
		this.refs.kpiDnsMeta.textContent = '查询 ' + n1api.fmtNum(dns.query_total) + ' · 本地 53 · ' + dnsLatText;

		// ===== KPI 4: 代理与穿透 =====
		var cfHa = prx.cf_ha_connections || 0;
		var cfTgt = prx.cf_ha_target || 4;
		this.refs.kpiProxyCf.textContent = cfHa + '/' + cfTgt + ' HA';
		this.refs.kpiProxyCf.className = 'n1-ov-badge ' + (cfHa >= cfTgt ? 'ok' : (cfHa > 0 ? 'warn' : 'bad'));
		this.refs.kpiProxy7890.textContent = prx.port_7890_ok ? '7890 在线' : '7890 离线';
		this.refs.kpiProxy7890.className = 'n1-ov-badge is-sq ' + (prx.port_7890_ok ? 'ok' : 'bad');
		this.refs.kpiTproxyInfo.textContent = 'n1_tproxy: ' + (prx.tproxy_active ? ((prx.tproxy_rules_count || 0) + ' 条链路规则') : '未激活');

		// ===== KPI 5: 网关与组网 =====
		this.refs.kpiMgVal.textContent = (mg.model_count || 0) + ' 模型';
		this.refs.kpiMgBadge.textContent = mg.gateway_ok ? '3425 就绪' : '3425 离线';
		this.refs.kpiMgBadge.className = 'n1-ov-badge ' + (mg.gateway_ok ? 'ok' : 'bad');
		this.refs.kpiMgMeta.textContent = '今日 ' + n1api.fmtNum(mg.usage_today)
			+ ' / 累计 ' + n1api.fmtNum(mg.usage_total)
			+ ' · Tailscale ' + fmtTsState(ts.state);

		// ===== Middle 3x2 Service Cards =====
		var memTotalKb = parseInt(sys.mem_total_kb, 10) || 1;
		SERVICES.forEach(function(svc) {
			var st = (data.services && data.services[svc.id]) || {};
			var ref = self.refs.cards[svc.id];
			if (!ref) return;

			var isUp = !!st.running;
			ref.card.className = 'n1-ov-svc-card ' + (isUp ? 'is-up' : 'is-down');
			ref.runSw.setChecked(isUp);
			ref.autoSw.setChecked(!!st.enabled);

			var rssKb = parseInt(st.rss_kb, 10) || 0;
			var pidText = st.pid
				? ('PID ' + st.pid + ' · RSS ' + n1api.fmtKb(rssKb) + ' (' + ((rssKb * 100 / memTotalKb).toFixed(1)) + '%)')
				: (svc.id === 'n1-tproxy' ? (isUp ? '内核 nftables 规则已激活' : 'nftables 规则表未加载') : '进程未运行');
			ref.pidLine.textContent = pidText;

			ref.portsWrap.innerHTML = '';
			var ports = Array.isArray(st.ports) ? st.ports : [];
			if (ports.length) {
				ports.forEach(function(p) {
					var raw = String(p);
					var label = /^\d+$/.test(raw) ? (':' + raw) : raw.replace(/\(nft\)$/, ' (nft)');
					ref.portsWrap.appendChild(E('span', { 'class': 'n1-ov-port-chip' }, label));
				});
			}
			else {
				ref.portsWrap.appendChild(E('span', { 'class': 'n1-muted' }, '无监听端口'));
			}

			var sumText = self.buildServiceSummary(svc.id, st, data);
			ref.summary.textContent = sumText;
			ref.summary.title = sumText;
		});

		// ===== Collapsible Diagnostics (Topology + Watchdog + Crons + Events) =====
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
		this.refs.diagTopoBadge.className = 'n1-ov-badge ' + (topoOkCount === 7 ? 'ok' : 'warn');

		setHopState(this.refs.topo.lan, true, '192.168.5.x');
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
			this.refs.wdPill.className = 'n1-ov-badge ' + (allWdOk ? 'ok' : 'warn');
			this.refs.diagWdBadge.textContent = allWdOk ? 'Watchdog 探活正常' : 'Watchdog 告警';
			this.refs.diagWdBadge.className = 'n1-ov-badge ' + (allWdOk ? 'ok' : 'warn');
			this.refs.wdDetail.textContent = 'mosdns=' + wd.mosdns + ' · mihomo=' + wd.mihomo + ' · n1-tproxy=' + wd['n1-tproxy'];
		}
		else {
			this.refs.wdTs.textContent = '最近探活：暂无记录';
			this.refs.wdPill.textContent = '未巡检';
			this.refs.wdPill.className = 'n1-ov-badge warn';
			this.refs.diagWdBadge.textContent = 'Watchdog 未巡检';
			this.refs.diagWdBadge.className = 'n1-ov-badge warn';
			this.refs.wdDetail.textContent = '等待 Cron 触发，或点击上方「运行自检」立即探活';
		}

		this.refs.cronWrap.innerHTML = '';
		var crons = Array.isArray(data.crons) ? data.crons : [];
		var cronEnabled = 0;
		crons.forEach(function(c) {
			if (c.enabled) cronEnabled++;
			self.refs.cronWrap.appendChild(E('span', { 'class': 'n1-cron-chip' }, [
				E('span', { 'class': 'n1-dot ' + (c.enabled ? 'ok' : 'bad'), 'aria-hidden': 'true' }),
				E('strong', {}, c.label || c.id),
				E('span', { 'class': 'n1-muted n1-mono' }, c.schedule || '—'),
				E('span', { 'class': 'n1-sr-only' }, c.enabled ? '已启用' : '已停用')
			]));
		});
		this.refs.diagCronBadge.textContent = cronEnabled + '/' + crons.length + ' 定时任务';

		var events = Array.isArray(data.recent_events) ? data.recent_events : [];
		this.refs.eventLog.textContent = events.length ? events.join('\n') : '暂无近期事件记录';

		this.recordTrendSample(data);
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
		this.chartMode = 'bw';
		this.chartGradId = n1api.uid('ovgrad');
		if (this.warmupTimer) {
			window.clearTimeout(this.warmupTimer);
			this.warmupTimer = null;
		}

		this.refs.doctorPanel = n1api.createDoctorPanel({ collapsible: true });

		this.refs.errText = E('span', {}, '');
		this.refs.errBox = E('div', { 'class': 'n1-alert bad', 'role': 'alert', 'style': 'display:none' }, [
			n1api.icon('error', 16),
			this.refs.errText
		]);

		// ===== 1. Top Integrated Console Bar =====
		this.refs.brandStatusText = E('span', {}, '在线');
		this.refs.brandStatus = E('span', { 'class': 'n1-ov-brand-status' }, [
			E('span', { 'class': 'n1-ov-status-dot', 'aria-hidden': 'true' }),
			this.refs.brandStatusText
		]);

		this.refs.refreshPillText = E('span', {}, fmtRefreshLabel(this.refreshSec));
		this.refs.refreshPillBtn = E('button', {
			'type': 'button',
			'class': 'n1-ov-meta-pill',
			'title': '点击切换自动刷新频率（5s / 10s / 30s / 关闭）',
			'aria-label': '自动刷新频率：' + fmtRefreshLabel(this.refreshSec) + '（点击切换）',
			'click': function() { self.cycleRefreshCadence(); }
		}, [ n1api.icon('refresh', 13), this.refs.refreshPillText ]);

		this.refs.uptimePill = E('span', { 'class': 'n1-ov-meta-pill', 'aria-label': '路由器运行时长' }, '运行 —');

		var topBar = E('header', { 'class': 'n1-ov-topbar' }, [
			E('div', { 'class': 'n1-ov-topbar-inner' }, [
				E('div', { 'class': 'n1-ov-brand' }, [
					E('span', { 'class': 'n1-ov-brand-icon', 'aria-hidden': 'true' }, [ ovIcon('router', 24) ]),
					E('div', { 'class': 'n1-ov-brand-text' }, [
						E('h1', { 'class': 'n1-ov-brand-title' }, 'N1 旁路由实时监控台'),
						this.refs.brandStatus
					])
				]),
				E('nav', { 'class': 'n1-ov-nav', 'aria-label': 'N1 旁路由功能导航' }, NAV_TABS.map(function(t) {
					var isCur = (t.id === 'overview');
					var attrs = {
						'class': 'n1-ov-nav-item' + (isCur ? ' is-active' : ''),
						'href': tabHref(t.id)
					};
					if (isCur) attrs['aria-current'] = 'page';
					return E('a', attrs, t.label);
				})),
				E('div', { 'class': 'n1-ov-topbar-right' }, [
					this.refs.refreshPillBtn,
					this.refs.uptimePill
				])
			])
		]);

		// ===== 2. Subtitle & Action Bar =====
		this.refs.svcStateBadge = E('span', { 'class': 'n1-ov-badge ok' }, '服务状态正常');
		this.refs.updBadge = E('span', { 'class': 'n1-ov-badge warn', 'style': 'display:none' }, '规则更新中');
		this.refs.refreshIcon = n1api.icon('refresh', 14);

		var actionBar = E('div', { 'class': 'n1-ov-actionbar' }, [
			E('div', { 'class': 'n1-ov-subtitle-wrap' }, [
				E('p', { 'class': 'n1-ov-subtitle' }, '查看 6 项核心服务的实时负载、链路健康、Watchdog 心跳与定时任务状态'),
				this.refs.svcStateBadge,
				this.refs.updBadge
			]),
			E('div', { 'class': 'n1-ov-actions' }, [
				E('button', {
					'type': 'button',
					'class': 'n1-ov-btn',
					'click': function() { self.refresh(true); }
				}, [ this.refs.refreshIcon, '刷新' ]),
				E('button', {
					'type': 'button',
					'class': 'n1-ov-btn',
					'click': function(ev) { self.refs.doctorPanel.run(ev.currentTarget); }
				}, [ ovIcon('check-circle', 14), '一键全链路体检' ]),
				E('button', {
					'type': 'button',
					'class': 'n1-ov-btn',
					'click': function(ev) { self.handleWatchdogRun(ev); }
				}, [ n1api.icon('shield', 14), '运行自检' ]),
				E('button', {
					'type': 'button',
					'class': 'n1-ov-btn n1-ov-btn-primary',
					'click': function(ev) { self.handleUpdate(ev); }
				}, [ n1api.icon('download', 14), '更新规则与订阅' ])
			])
		]);

		// ===== 3. Top 5 Equal-Height KPI Cards =====
		this.refs.kpiHealthBadge = E('span', { 'class': 'n1-ov-badge ok' }, '全栈健康');
		this.refs.kpiHealthVal = E('div', { 'class': 'n1-ov-kpi-hero' }, '— / 6');
		this.refs.kpiUptime = E('div', {}, '运行 —');
		this.refs.kpiLoad = E('div', {}, '负载 —');

		this.refs.memPct = E('span', { 'class': 'n1-ov-res-pct' }, '0%');
		this.refs.memDetail = E('span', { 'class': 'n1-ov-res-detail' }, '—');
		this.refs.memBar = makeOvProgressBar('内存占用率', 'is-mem');

		this.refs.stPct = E('span', { 'class': 'n1-ov-res-pct' }, '0%');
		this.refs.stDetail = E('span', { 'class': 'n1-ov-res-detail' }, '—');
		this.refs.stBar = makeOvProgressBar('数据盘占用率', 'is-disk');

		this.refs.tmpPct = E('span', { 'class': 'n1-ov-res-pct' }, '0%');
		this.refs.tmpDetail = E('span', { 'class': 'n1-ov-res-detail' }, '—');
		this.refs.tmpBar = makeOvProgressBar('/tmp 占用率', 'is-tmp');

		this.refs.kpiDnsBadge = E('span', { 'class': 'n1-ov-badge ok' }, '命中率');
		this.refs.kpiDnsVal = E('div', { 'class': 'n1-ov-kpi-hero' }, '—%');
		this.refs.kpiDnsMeta = E('div', {}, '查询 —');

		this.refs.kpiProxyCf = E('span', { 'class': 'n1-ov-badge ok' }, '—/4 HA');
		this.refs.kpiProxy7890 = E('span', { 'class': 'n1-ov-badge ok is-sq' }, '7890 —');
		this.refs.speedBadge = E('span', { 'class': 'n1-ov-badge info is-sq' }, '204 未测');
		this.refs.kpiTproxyInfo = E('div', {}, 'n1_tproxy: —');

		this.refs.kpiMgBadge = E('span', { 'class': 'n1-ov-badge ok' }, '3425 就绪');
		this.refs.kpiMgVal = E('div', { 'class': 'n1-ov-kpi-hero' }, '— 模型');
		this.refs.kpiMgMeta = E('div', {}, '今日 —');

		var kpiGrid = E('section', { 'class': 'n1-ov-kpi-grid', 'aria-label': '核心指标总览' }, [
			// KPI 1: 系统健康
			E('div', { 'class': 'n1-ov-kpi-card' }, [
				E('div', { 'class': 'n1-ov-kpi-head' }, [
					E('span', { 'class': 'n1-ov-kpi-title' }, [ n1api.icon('activity', 15), '系统健康' ]),
					this.refs.kpiHealthBadge
				]),
				this.refs.kpiHealthVal,
				E('div', { 'class': 'n1-ov-kpi-meta' }, [
					this.refs.kpiUptime,
					this.refs.kpiLoad
				])
			]),
			// KPI 2: 资源水位
			E('div', { 'class': 'n1-ov-kpi-card' }, [
				E('div', { 'class': 'n1-ov-kpi-head' }, [
					E('span', { 'class': 'n1-ov-kpi-title' }, [ n1api.icon('server', 15), '资源水位' ])
				]),
				E('div', { 'class': 'n1-ov-res-list' }, [
					E('div', { 'class': 'n1-ov-res-row' }, [
						E('div', { 'class': 'n1-ov-res-top' }, [
							E('span', { 'class': 'n1-ov-res-left' }, [ '内存 ', this.refs.memPct ]),
							this.refs.memDetail
						]),
						this.refs.memBar.track
					]),
					E('div', { 'class': 'n1-ov-res-row' }, [
						E('div', { 'class': 'n1-ov-res-top' }, [
							E('span', { 'class': 'n1-ov-res-left' }, [ '数据盘 ', this.refs.stPct ]),
							this.refs.stDetail
						]),
						this.refs.stBar.track
					]),
					E('div', { 'class': 'n1-ov-res-row' }, [
						E('div', { 'class': 'n1-ov-res-top' }, [
							E('span', { 'class': 'n1-ov-res-left' }, [ '/tmp ', this.refs.tmpPct ]),
							this.refs.tmpDetail
						]),
						this.refs.tmpBar.track
					])
				])
			]),
			// KPI 3: 全屋 DNS
			E('div', { 'class': 'n1-ov-kpi-card' }, [
				E('div', { 'class': 'n1-ov-kpi-head' }, [
					E('span', { 'class': 'n1-ov-kpi-title' }, [ n1api.icon('dns', 15), '全屋 DNS' ]),
					this.refs.kpiDnsBadge
				]),
				this.refs.kpiDnsVal,
				E('div', { 'class': 'n1-ov-kpi-meta' }, [
					this.refs.kpiDnsMeta
				])
			]),
			// KPI 4: 代理与穿透
			E('div', { 'class': 'n1-ov-kpi-card' }, [
				E('div', { 'class': 'n1-ov-kpi-head' }, [
					E('span', { 'class': 'n1-ov-kpi-title' }, [ ovIcon('svc-mihomo', 15), '代理与穿透' ]),
					this.refs.kpiProxyCf
				]),
				E('div', { 'class': 'n1-ov-proxy-mid' }, [
					E('div', { 'class': 'n1-ov-proxy-pills' }, [
						this.refs.kpiProxy7890,
						this.refs.speedBadge
					]),
					E('div', { 'class': 'n1-ov-proxy-btn-row' }, [
						E('button', {
							'type': 'button',
							'class': 'n1-ov-btn n1-ov-btn-xs',
							'click': function(ev) { self.handleSpeedtest(ev); }
						}, [ ovIcon('gauge', 13), '204 测速' ])
					])
				]),
				E('div', { 'class': 'n1-ov-kpi-meta' }, [
					this.refs.kpiTproxyInfo
				])
			]),
			// KPI 5: 网关与组网
			E('div', { 'class': 'n1-ov-kpi-card' }, [
				E('div', { 'class': 'n1-ov-kpi-head' }, [
					E('span', { 'class': 'n1-ov-kpi-title' }, [ ovIcon('svc-tproxy', 15), '网关与组网' ]),
					this.refs.kpiMgBadge
				]),
				this.refs.kpiMgVal,
				E('div', { 'class': 'n1-ov-kpi-meta' }, [
					this.refs.kpiMgMeta
				])
			])
		]);

		// ===== 4. Middle 3x2 Core Service Matrix =====
		var svcGrid = E('div', { 'class': 'n1-ov-svc-grid' }, SERVICES.map(function(svc) {
			var runSw = makePillSwitch({
				initial: false,
				kindClass: 'is-run',
				onLabel: '运行中',
				offLabel: '已停止',
				ariaLabel: svc.title + ' 运行状态',
				onToggle: function(wantStart, setState, btnEl) {
					self.handleRunningToggle(svc, wantStart, setState, btnEl);
				}
			});
			var autoSw = makePillSwitch({
				initial: false,
				kindClass: 'is-auto',
				onLabel: '自开启',
				offLabel: '未自启',
				ariaLabel: svc.title + ' 开机自启',
				onToggle: function(wantEnable, setState, btnEl) {
					self.handleAutostartToggle(svc, wantEnable, setState, btnEl);
				}
			});

			var pidLine = E('div', { 'class': 'n1-ov-svc-pid' }, '—');
			var portsWrap = E('div', { 'class': 'n1-ov-svc-ports' });
			var summary = E('div', { 'class': 'n1-ov-svc-summary' }, '载入中…');

			var card = E('article', { 'class': 'n1-ov-svc-card', 'aria-label': svc.title + ' 服务卡片' }, [
				E('div', { 'class': 'n1-ov-svc-head' }, [
					E('div', { 'class': 'n1-ov-svc-id' }, [
						E('span', { 'class': 'n1-ov-svc-icon', 'aria-hidden': 'true' }, [ ovIcon(svc.icon, 21) ]),
						E('div', { 'class': 'n1-ov-svc-titles' }, [
							E('div', { 'class': 'n1-ov-svc-name' }, svc.title),
							E('div', { 'class': 'n1-ov-svc-desc' }, svc.desc)
						])
					]),
					E('div', { 'class': 'n1-ov-svc-switches' }, [
						runSw.el,
						autoSw.el
					])
				]),
				pidLine,
				portsWrap,
				summary,
				E('div', { 'class': 'n1-ov-svc-foot' }, [
					E('button', {
						'type': 'button',
						'class': 'n1-ov-btn n1-ov-btn-sm',
						'aria-label': '重启 ' + svc.title,
						'click': function() { self.handleRestartSvc(svc); }
					}, [ n1api.icon('restart', 13), '重启' ]),
					E('a', {
						'class': 'n1-ov-link',
						'href': tabHref(svc.tab),
						'aria-label': '前往 ' + svc.title + ' 配置页'
					}, [ '前往配置', n1api.icon('chevron-right', 14) ])
				])
			]);

			self.refs.cards[svc.id] = {
				card: card,
				runSw: runSw,
				autoSw: autoSw,
				pidLine: pidLine,
				portsWrap: portsWrap,
				summary: summary
			};

			return card;
		}));

		var svcSection = E('section', { 'aria-label': '核心服务矩阵' }, [
			E('div', { 'class': 'n1-ov-sec-head' }, [
				E('h2', { 'class': 'n1-ov-sec-title' }, '核心服务矩阵'),
				E('span', { 'class': 'n1-ov-sec-legend' }, [
					E('span', { 'class': 'n1-ov-legend-mini-sw', 'aria-hidden': 'true' }),
					'左侧控制启停 · 右侧控制自启'
				])
			]),
			svcGrid
		]);

		// ===== 5. Bottom 1:1 Dual-Column Cards (Trend Chart + WOL) =====
		this.refs.chartHeading = E('span', { 'class': 'n1-ov-chart-heading' }, 'LAN 实时流量 (br-lan)');
		this.refs.chartLive = E('div', { 'class': 'n1-ov-chart-live' });
		this.refs.chartSvg = document.createElementNS(SVG_NS, 'svg');
		this.refs.chartSvg.setAttribute('viewBox', '0 0 560 132');
		this.refs.chartSvg.setAttribute('preserveAspectRatio', 'none');
		this.refs.chartSvg.setAttribute('class', 'n1-ov-chart-svg');
		this.refs.chartSvg.setAttribute('role', 'img');
		this.refs.chartSvg.setAttribute('aria-label', 'LAN 实时流量趋势图');

		this.refs.chartHint = E('div', { 'class': 'n1-ov-chart-empty-hint' }, '正在采集首组实时采样点…');
		this.refs.chartXAxis = E('div', { 'class': 'n1-ov-chart-xaxis' });
		this.refs.chartPeak = E('span', { 'class': 'n1-ov-card-note n1-num' }, '0/' + TREND_MAX_POINTS + ' 点');

		this.refs.modeBwBtn = E('button', {
			'type': 'button',
			'class': 'n1-ov-chart-mode-btn is-active',
			'aria-pressed': 'true',
			'click': function() { self.setChartMode('bw'); }
		}, [ E('span', { 'class': 'n1-ov-mode-dot bw', 'aria-hidden': 'true' }), 'LAN 实时流量 (br-lan)' ]);

		this.refs.modeDnsBtn = E('button', {
			'type': 'button',
			'class': 'n1-ov-chart-mode-btn',
			'aria-pressed': 'false',
			'click': function() { self.setChartMode('dns'); }
		}, [ E('span', { 'class': 'n1-ov-mode-dot dns', 'aria-hidden': 'true' }), 'DNS QPS (mosdns)' ]);

		this.refs.wolMethodBadge = E('span', { 'class': 'n1-ov-badge ok' }, '载入中');
		this.refs.wolList = E('div', { 'class': 'n1-ov-wol-list' });

		var bottomGrid = E('div', { 'class': 'n1-ov-bottom-grid' }, [
			// Left Card: Trend Chart
			E('section', { 'class': 'n1-ov-card', 'aria-label': '实时带宽与 DNS 趋势' }, [
				E('div', { 'class': 'n1-ov-card-head' }, [
					E('h3', { 'class': 'n1-ov-card-title' }, [ n1api.icon('chart', 16), '实时带宽与 DNS 趋势' ]),
					E('span', { 'class': 'n1-ov-card-note' }, '内存环形缓冲 · 零写盘')
				]),
				E('div', { 'class': 'n1-ov-chart-well' }, [
					E('div', { 'class': 'n1-ov-chart-top' }, [
						this.refs.chartHeading,
						this.refs.chartLive
					]),
					E('div', { 'class': 'n1-ov-chart-svg-box' }, [
						this.refs.chartSvg,
						this.refs.chartHint
					]),
					this.refs.chartXAxis,
					E('div', { 'class': 'n1-ov-chart-foot' }, [
						E('div', { 'class': 'n1-ov-chart-modes' }, [
							this.refs.modeBwBtn,
							this.refs.modeDnsBtn
						]),
						this.refs.chartPeak
					])
				])
			]),
			// Right Card: WOL
			E('section', { 'class': 'n1-ov-card', 'aria-label': '远程唤醒 WOL' }, [
				E('div', { 'class': 'n1-ov-card-head' }, [
					E('h3', { 'class': 'n1-ov-card-title' }, [ n1api.icon('power', 16), '远程唤醒 (WOL)' ]),
					E('div', { 'class': 'n1-ov-wol-head-actions' }, [
						this.refs.wolMethodBadge,
						E('button', {
							'type': 'button',
							'class': 'n1-ov-btn n1-ov-btn-sm',
							'click': function() { self.handleWolAddModal(); }
						}, [ n1api.icon('plus', 13), '添加主机' ])
					])
				]),
				this.refs.wolList
			])
		]);

		// ===== 6. Compact Collapsible Diagnostics Summary (Topology + Watchdog) =====
		this.refs.diagTopoBadge = E('span', { 'class': 'n1-ov-badge ok' }, '7/7 链路正常');
		this.refs.diagWdBadge = E('span', { 'class': 'n1-ov-badge ok' }, 'Watchdog 载入中');
		this.refs.diagCronBadge = E('span', { 'class': 'n1-ov-badge' }, '定时任务');

		this.refs.topo.lan = makeHop('LAN', '192.168.5.x');
		this.refs.topo.mosdns = makeHop('mosdns', ':53');
		this.refs.topo.tproxy = makeHop('n1-tproxy', 'nft');
		this.refs.topo.mihomo = makeHop('mihomo', ':7893/:7890');
		this.refs.topo.pub = makeHop('公网', 'CF Edge');
		this.refs.topo.cf = makeHop('cloudflared', 'HA');
		this.refs.topo.magpie = makeHop('magpie', ':3425/:3430');

		this.refs.wdTs = E('span', { 'class': 'n1-muted n1-num' }, '最近探活：—');
		this.refs.wdPill = E('span', { 'class': 'n1-ov-badge' }, '载入中');
		this.refs.wdDetail = E('div', { 'class': 'n1-mono n1-text-secondary' }, '—');
		this.refs.cronWrap = E('div', { 'class': 'n1-cron-list' });
		this.refs.eventLog = E('pre', { 'class': 'n1-event-list' }, '载入中…');

		var diagDetails = E('details', { 'class': 'n1-ov-diag-details' }, [
			E('summary', {}, [
				E('span', { 'class': 'n1-ov-diag-summary-left' }, [
					n1api.icon('network', 15),
					E('span', {}, '主链路拓扑与 Watchdog 心跳摘要'),
					this.refs.diagTopoBadge,
					this.refs.diagWdBadge,
					this.refs.diagCronBadge
				]),
				E('span', { 'class': 'n1-ov-diag-summary-right' }, [
					'展开详情',
					E('span', { 'class': 'n1-ov-diag-chevron', 'aria-hidden': 'true' }, [ n1api.icon('chevron-right', 14) ])
				])
			]),
			E('div', { 'class': 'n1-ov-diag-body' }, [
				E('div', { 'class': 'n1-bottom-grid' }, [
					E('div', { 'class': 'n1-panel' }, [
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
					E('div', { 'class': 'n1-panel' }, [
						E('div', { 'class': 'n1-panel-head' }, [
							E('h3', {}, [ n1api.icon('terminal', 16), 'Watchdog 心跳与事件流' ]),
							E('div', { 'class': 'n1-inline-row' }, [
								this.refs.wdPill,
								E('a', { 'class': 'n1-ov-link', 'href': tabHref('ops') }, [ '完整日志', n1api.icon('chevron-right', 14) ])
							])
						]),
						E('div', { 'class': 'n1-inline-row', 'style': 'justify-content:space-between' }, [
							this.refs.wdTs,
							this.refs.wdDetail
						]),
						this.refs.cronWrap,
						this.refs.eventLog
					])
				])
			])
		]);

		var node = E('div', { 'class': 'cbi-map n1-app n1-ov-app' }, [
			overviewCssLink(),
			topBar,
			E('div', { 'class': 'n1-ov-body' }, [
				actionBar,
				this.refs.errBox,
				this.refs.doctorPanel.el,
				kpiGrid,
				svcSection,
				bottomGrid,
				diagDetails
			])
		]);

		this.applyData();
		this.renderWolList();
		this.setupPoll(this.refreshSec);

		// Warm up the first delta sample quickly (~2s) so the live area chart draws immediately
		this.warmupTimer = window.setTimeout(function() {
			self.warmupTimer = null;
			if (!self.trendHistory.length && document.body.contains(node))
				self.refresh(false);
		}, 2200);

		return node;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
