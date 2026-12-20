'use strict';
'require baseclass';
'require fs';

/*
 * N1 旁路由前端共享底座 V4（luci-app-n1-netstack）
 * 提供：
 *   - Dark-First 石墨+酸橙绿 / 浅色双主题切换与持久化（initTheme / toggleTheme / getTheme）
 *   - 单例 CSS 注入（ensureCss，零 FOUC）与 rpcd file exec 封装（call / callJson）
 *   - 并发请求守卫（createRequestGuard）与会话缓存（cacheGet / cacheSet / cacheClear）
 *   - 统一壳层顶栏 + 移动端底部 6 图标固定栏（renderShellHeader）
 *   - 框线胶囊子标签（createSubTabs）与底部悬浮操作栏（createActionDock）
 *   - 统一左关右开药丸开关与防竞态服务控制条（makePillSwitch / createSvcDualSwitches / createServiceStrip）
 *   - 骨架屏 KPI 卡、内联表单校验器、模态框/侧滑抽屉（modalSeq 防焦点竞态 + inert）、限流 Toast、
 *     脱敏表单输入（<form autocomplete="off"> 零 Chromium 告警）与纯 DOM SVG 图标库。
 */

var CTL = '/usr/libexec/n1-netstack-ctl';
var CSS_VER = '20261220v4b';
var CSS_LINK_ID = 'n1-netstack-css';
var THEME_STORAGE_KEY = 'n1_theme';
var CACHE_PREFIX = 'n1_cache_';
var DOCTOR_CACHE_KEY = 'doctor_last';
var MAX_TOASTS = 4;

var SVG_NS = 'http://www.w3.org/2000/svg';
var _uidSeq = 0;

var NAV_TABS = [
	{ id: 'overview', label: '总览与自启', shortLabel: '总览', icon: 'activity' },
	{ id: 'dns',      label: 'DNS 与分流', shortLabel: 'DNS',  icon: 'dns' },
	{ id: 'proxy',    label: '代理与透明转发', shortLabel: '代理', icon: 'shield' },
	{ id: 'magpie',   label: 'Magpie 网关', shortLabel: '网关', icon: 'sparkles' },
	{ id: 'tunnel',   label: '隧道与组网', shortLabel: '隧道', icon: 'cloud' },
	{ id: 'ops',      label: '运维与日志', shortLabel: '运维', icon: 'terminal' }
];

var SVC_META = {
	mosdns: {
		title: 'mosdns',
		subtitle: 'DNS 分流与双缓存',
		icon: 'svc-mosdns',
		stopWarn: '停止 mosdns 会中断局域网内全部设备的 DNS 解析。你可以随时在此重新启动它。'
	},
	mihomo: {
		title: 'mihomo',
		subtitle: '代理内核与策略组',
		icon: 'svc-mihomo',
		stopWarn: '停止 mihomo 会中断 7890 混合代理和 7893 透明代理的境外转发。你可以随时重新启动。'
	},
	'n1-tproxy': {
		title: 'n1-tproxy',
		subtitle: 'nftables 透明转发',
		icon: 'svc-tproxy',
		stopWarn: '停止 n1-tproxy 会卸载 nftables 透明代理规则，局域网设备将不再自动透明转发境外流量。'
	},
	magpie: {
		title: 'magpie',
		subtitle: '本机 AI 模型网关',
		icon: 'svc-magpie',
		stopWarn: '停止 magpie 会中断 3425 模型网关 API 及 3430 Web 控制台（含公网入口）。'
	},
	cloudflared: {
		title: 'cloudflared',
		subtitle: 'Cloudflare 隧道',
		icon: 'svc-cloud',
		stopWarn: '停止 cloudflared 会断开公网域名穿透入口，局域网内直连不受影响。'
	},
	tailscale: {
		title: 'tailscale',
		subtitle: 'Tailscale 远程组网',
		icon: 'svc-mesh',
		stopWarn: '停止 tailscale 会断开 100.x 远程组网连接，局域网访问不受影响。'
	}
};

/*
 * 纯结构化 SVG 图标描述（零 innerHTML，完全通过 createElementNS 构建）
 */
var ICON_SHAPES = {
	activity:        [ { t: 'path', d: 'M22 12h-4l-3 9L9 3l-3 9H2' } ],
	server:          [
		{ t: 'rect', x: '3', y: '3', width: '18', height: '8', rx: '2' },
		{ t: 'rect', x: '3', y: '13', width: '18', height: '8', rx: '2' },
		{ t: 'path', d: 'M7 7h.01M7 17h.01' }
	],
	dns:             [
		{ t: 'circle', cx: '12', cy: '12', r: '10' },
		{ t: 'path', d: 'M2 12h20' },
		{ t: 'path', d: 'M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z' }
	],
	shield:          [ { t: 'path', d: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z' } ],
	sparkles:        [ { t: 'path', d: 'M12 3l1.9 5.8L20 11l-6.1 2.2L12 19l-1.9-5.8L4 11l6.1-2.2L12 3z' } ],
	cloud:           [ { t: 'path', d: 'M17.5 19H9a7 7 0 1 1 6.7-9h1.8a4.5 4.5 0 1 1 0 9z' } ],
	network:         [
		{ t: 'circle', cx: '12', cy: '5', r: '2' },
		{ t: 'circle', cx: '5', cy: '19', r: '2' },
		{ t: 'circle', cx: '19', cy: '19', r: '2' },
		{ t: 'path', d: 'M12 7v5M12 12l-5.6 5.4M12 12l5.6 5.4' }
	],
	terminal:        [ { t: 'path', d: 'M4 17l6-5-6-5M12 19h8' } ],
	refresh:         [ { t: 'path', d: 'M21 12a9 9 0 1 1-2.64-6.36M21 3v6h-6' } ],
	restart:         [ { t: 'path', d: 'M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5' } ],
	settings:        [
		{ t: 'circle', cx: '12', cy: '12', r: '3' },
		{ t: 'path', d: 'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z' }
	],
	copy:            [
		{ t: 'rect', x: '9', y: '9', width: '13', height: '13', rx: '2' },
		{ t: 'path', d: 'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1' }
	],
	check:           [ { t: 'path', d: 'M20 6L9 17l-5-5' } ],
	'check-circle':  [
		{ t: 'circle', cx: '12', cy: '12', r: '9' },
		{ t: 'path', d: 'M8.5 12.2l2.3 2.3 4.7-4.8' }
	],
	alert:           [
		{ t: 'path', d: 'M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z' },
		{ t: 'path', d: 'M12 9v4M12 17h.01' }
	],
	error:           [
		{ t: 'circle', cx: '12', cy: '12', r: '10' },
		{ t: 'path', d: 'M15 9l-6 6M9 9l6 6' }
	],
	info:            [
		{ t: 'circle', cx: '12', cy: '12', r: '10' },
		{ t: 'path', d: 'M12 16v-4M12 8h.01' }
	],
	key:             [ { t: 'path', d: 'M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4' } ],
	eye:             [
		{ t: 'path', d: 'M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z' },
		{ t: 'circle', cx: '12', cy: '12', r: '3' }
	],
	'eye-off':       [
		{ t: 'path', d: 'M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94' },
		{ t: 'path', d: 'M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19M1 1l22 22' }
	],
	trash:           [ { t: 'path', d: 'M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2' } ],
	plus:            [ { t: 'path', d: 'M12 5v14M5 12h14' } ],
	download:        [ { t: 'path', d: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3' } ],
	search:          [
		{ t: 'circle', cx: '11', cy: '11', r: '8' },
		{ t: 'path', d: 'M21 21l-4.35-4.35' }
	],
	clock:           [
		{ t: 'circle', cx: '12', cy: '12', r: '10' },
		{ t: 'path', d: 'M12 6v6l4 2' }
	],
	external:        [ { t: 'path', d: 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6M15 3h6v6M10 14L21 3' } ],
	'chevron-right': [ { t: 'path', d: 'M9 18l6-6-6-6' } ],
	'arrow-right':   [ { t: 'path', d: 'M5 12h14M13 5l7 7-7 7' } ],
	close:           [ { t: 'path', d: 'M18 6L6 18M6 6l12 12' } ],
	bolt:            [ { t: 'path', d: 'M13 2L3 14h9l-1 8 10-12h-9l1-8z' } ],
	save:            [ { t: 'path', d: 'M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2zM17 21v-8H7v8M7 3v5h8' } ],
	stethoscope:     [
		{ t: 'path', d: 'M4.8 2.3A.3.3 0 1 0 5 2H4a2 2 0 0 0-2 2v5a6 6 0 0 0 6 6v0a6 6 0 0 0 6-6V4a2 2 0 0 0-2-2h-1a.2.2 0 1 0 .3.3' },
		{ t: 'path', d: 'M8 15v1a6 6 0 0 0 6 6v0a6 6 0 0 0 6-6v-4' },
		{ t: 'circle', cx: '20', cy: '8', r: '2' }
	],
	power:           [ { t: 'path', d: 'M18.36 6.64a9 9 0 1 1-12.73 0M12 2v10' } ],
	edit:            [ { t: 'path', d: 'M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7M18.5 2.5a2.12 2.12 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z' } ],
	chart:           [ { t: 'path', d: 'M3 3v18h18M7 15l4-4 3 3 6-7' } ],
	laptop:          [
		{ t: 'rect', x: '4', y: '5', width: '16', height: '11', rx: '2' },
		{ t: 'path', d: 'M2 18h20' }
	],
	monitor:         [
		{ t: 'rect', x: '3', y: '4.5', width: '18', height: '12', rx: '2' },
		{ t: 'path', d: 'M8.5 20h7M12 16.5V20' }
	],
	gauge:           [
		{ t: 'path', d: 'M4.6 16.5a8.5 8.5 0 1 1 14.8 0M12 13l3.2-3.2' },
		{ t: 'circle', cx: '12', cy: '13.5', r: '1.2', fill: 'currentColor', stroke: 'none' }
	],
	theme:           [
		{ t: 'circle', cx: '12', cy: '12', r: '9' },
		{ t: 'path', d: 'M12 3a9 9 0 0 1 0 18z', fill: 'currentColor', stroke: 'none' }
	],
	moon:            [ { t: 'path', d: 'M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z' } ],
	sun:             [
		{ t: 'circle', cx: '12', cy: '12', r: '4' },
		{ t: 'path', d: 'M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41' }
	],
	router:          [
		{ t: 'rect', x: '3', y: '14', width: '18', height: '6', rx: '2' },
		{ t: 'path', d: 'M6.5 17h.01M10 17h.01M15 17h2M16 14V7M13 6.5a4.5 4.5 0 0 1 6 0M10.8 4.2a7.5 7.5 0 0 1 10.4 0' }
	],
	filter:          [ { t: 'path', d: 'M22 3H2l8 9.46V19l4 2v-8.54L22 3z' } ],
	sliders:         [ { t: 'path', d: 'M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6' } ],
	'svc-mosdns':    [
		{ t: 'path', d: 'M6.5 18h11a4 4 0 0 0 .8-7.9A5.5 5.5 0 0 0 7.6 8.5 3.8 3.8 0 0 0 6.5 18z' },
		{ t: 'path', d: 'M9 14.5h6M12 11.5v6' }
	],
	'svc-mihomo':    [
		{ t: 'path', d: 'M5 10V5.5L8.5 8h7L19 5.5V10a7 7 0 0 1-14 0z' },
		{ t: 'circle', cx: '9.5', cy: '12.5', r: '0.9', fill: 'currentColor', stroke: 'none' },
		{ t: 'circle', cx: '14.5', cy: '12.5', r: '0.9', fill: 'currentColor', stroke: 'none' },
		{ t: 'path', d: 'M10.5 15.2c1 .7 2 .7 3 0' }
	],
	'svc-tproxy':    [ { t: 'path', d: 'M12 3l2.1 6.4L20.5 12l-6.4 2.6L12 21l-2.1-6.4L3.5 12l6.4-2.6L12 3z' } ],
	'svc-magpie':    [
		{ t: 'rect', x: '6', y: '6', width: '12', height: '12', rx: '2.5' },
		{ t: 'path', d: 'M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4M9.5 12h5M12 9.5v5' }
	],
	'svc-cloud':     [ { t: 'path', d: 'M17.5 18H8.5a5.5 5.5 0 1 1 5.2-7.3h1.3A3.7 3.7 0 1 1 17.5 18z' } ],
	'svc-mesh':      [
		{ t: 'circle', cx: '12', cy: '5.5', r: '2.2' },
		{ t: 'circle', cx: '6', cy: '17.5', r: '2.2' },
		{ t: 'circle', cx: '18', cy: '17.5', r: '2.2' },
		{ t: 'path', d: 'M10.8 7.4L7.2 15.6M13.2 7.4l3.6 8.2M8.2 17.5h7.6' }
	]
};

function createSvgIcon(name, sizeOrCls) {
	var shapes = ICON_SHAPES[name] || ICON_SHAPES.info;
	var px = 16;
	var extraCls = '';

	if (typeof sizeOrCls === 'number' && sizeOrCls > 0) {
		px = sizeOrCls;
	}
	else if (typeof sizeOrCls === 'string' && sizeOrCls) {
		extraCls = ' ' + sizeOrCls;
	}
	else if (sizeOrCls && typeof sizeOrCls === 'object') {
		if (sizeOrCls.size) px = sizeOrCls.size;
		if (sizeOrCls.cls) extraCls = ' ' + sizeOrCls.cls;
	}

	var svg = document.createElementNS(SVG_NS, 'svg');
	svg.setAttribute('viewBox', '0 0 24 24');
	svg.setAttribute('width', String(px));
	svg.setAttribute('height', String(px));
	svg.setAttribute('aria-hidden', 'true');
	svg.setAttribute('focusable', 'false');

	for (var i = 0; i < shapes.length; i++) {
		var s = shapes[i];
		var el = document.createElementNS(SVG_NS, s.t);
		var keys = Object.keys(s);
		for (var k = 0; k < keys.length; k++) {
			var attr = keys[k];
			if (attr !== 't')
				el.setAttribute(attr, s[attr]);
		}
		svg.appendChild(el);
	}

	var span = document.createElement('span');
	span.className = 'n1-icon' + extraCls;
	span.style.fontSize = px + 'px';
	span.setAttribute('aria-hidden', 'true');
	span.appendChild(svg);
	return span;
}

function clearNode(el) {
	if (!el) return;
	while (el.firstChild) el.removeChild(el.firstChild);
}

function getTabHref(sub) {
	if (typeof L !== 'undefined' && typeof L.url === 'function')
		return L.url('admin/services/n1-netstack/' + sub);
	return '/cgi-bin/luci/admin/services/n1-netstack/' + sub;
}

function getFocusable(root) {
	if (!root) return [];
	var list = root.querySelectorAll(
		'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
	);
	return Array.prototype.slice.call(list).filter(function(el) {
		return el.offsetParent !== null;
	});
}

/* ===== Theme State (Dark-First + One-Click Light Toggle) ===== */
var _currentTheme = 'dark';

function readStoredTheme() {
	try {
		var saved = window.localStorage.getItem(THEME_STORAGE_KEY);
		if (saved === 'light' || saved === 'dark') return saved;
	}
	catch (e) {}
	return 'dark';
}

function applyTheme(mode) {
	_currentTheme = (mode === 'light') ? 'light' : 'dark';
	if (document.documentElement) {
		document.documentElement.setAttribute('data-n1-theme', _currentTheme);
	}
	try {
		window.localStorage.setItem(THEME_STORAGE_KEY, _currentTheme);
	}
	catch (e) {}
	try {
		window.dispatchEvent(new CustomEvent('n1:themechange', { detail: { theme: _currentTheme } }));
	}
	catch (e) {}
	return _currentTheme;
}

/* ===== Singleton Toast Container ===== */
var _toastContainer = null;
var _politeSr = null;
var _alertSr = null;

function ensureToastRegion() {
	if (_toastContainer && document.body.contains(_toastContainer))
		return _toastContainer;

	_toastContainer = document.createElement('div');
	_toastContainer.className = 'n1-toast-region';
	_toastContainer.setAttribute('aria-label', '系统通知');

	_politeSr = document.createElement('div');
	_politeSr.className = 'n1-sr-only';
	_politeSr.setAttribute('role', 'status');
	_politeSr.setAttribute('aria-live', 'polite');
	_politeSr.setAttribute('aria-atomic', 'true');

	_alertSr = document.createElement('div');
	_alertSr.className = 'n1-sr-only';
	_alertSr.setAttribute('role', 'alert');
	_alertSr.setAttribute('aria-live', 'assertive');
	_alertSr.setAttribute('aria-atomic', 'true');

	document.body.appendChild(_toastContainer);
	document.body.appendChild(_politeSr);
	document.body.appendChild(_alertSr);
	return _toastContainer;
}

/* ===== Modal / Drawer State (Monotonic modalSeq prevents focus-steal race) ===== */
var _activeOverlay = null;
var _modalSeq = 0;
var _prevBodyOverflow = '';

function setBackgroundInert(flag) {
	var targets = [
		document.getElementById('maincontent'),
		document.querySelector('.n1-mobile-dock'),
		document.querySelector('.n1-action-dock')
	];
	for (var i = 0; i < targets.length; i++) {
		var el = targets[i];
		if (!el) continue;
		if (flag) {
			el.setAttribute('inert', '');
			el.setAttribute('aria-hidden', 'true');
		}
		else {
			el.removeAttribute('inert');
			el.removeAttribute('aria-hidden');
		}
	}
}

return baseclass.extend({
	CTL: CTL,
	NAV_TABS: NAV_TABS,
	SVC_META: SVC_META,

	uid: function(prefix) {
		_uidSeq += 1;
		return 'n1-' + (prefix || 'id') + '-' + _uidSeq;
	},

	icon: function(name, sizeOrCls) {
		return createSvgIcon(name, sizeOrCls);
	},

	tabHref: function(sub) {
		return getTabHref(sub);
	},

	/* ===== Theme API ===== */
	initTheme: function() {
		return applyTheme(readStoredTheme());
	},

	getTheme: function() {
		return _currentTheme;
	},

	setTheme: function(mode) {
		return applyTheme(mode);
	},

	toggleTheme: function() {
		return applyTheme(_currentTheme === 'dark' ? 'light' : 'dark');
	},

	/* ===== Singleton Stylesheet Injection (Zero FOUC) ===== */
	ensureCss: function() {
		this.initTheme();
		if (document.head && !document.getElementById(CSS_LINK_ID)) {
			var baseHref = (typeof L !== 'undefined' && typeof L.resource === 'function')
				? L.resource('n1-netstack/dashboard.css')
				: '/luci-static/resources/n1-netstack/dashboard.css';
			var href = baseHref + (baseHref.indexOf('?') === -1 ? ('?v=' + CSS_VER) : ('&v=' + CSS_VER));
			var link = document.createElement('link');
			link.id = CSS_LINK_ID;
			link.rel = 'stylesheet';
			link.href = href;
			document.head.appendChild(link);
		}
		return document.createTextNode('');
	},

	dashboardCss: function() {
		return this.ensureCss();
	},

	/* ===== RPC Layer ===== */
	call: function(cmd, args) {
		var argv = [ cmd ].concat(args || []);
		return fs.exec(CTL, argv).then(function(res) {
			var stdout = (res && res.stdout) ? res.stdout.trim() : '';
			var stderr = (res && res.stderr) ? res.stderr.trim() : '';
			var code = (res && typeof res.code === 'number') ? res.code : -1;
			var data = null;

			if (stdout) {
				try {
					data = JSON.parse(stdout);
				}
				catch (e) {
					data = { ok: false, message: '返回数据解析失败，请稍后重试（' + e.message + '）', raw: stdout };
				}
			}

			if (!data || typeof data !== 'object') {
				data = {
					ok: (code === 0),
					message: stderr || ('命令执行失败（退出码 ' + code + '），请查看系统日志')
				};
			}

			if (code !== 0) {
				data.ok = false;
				if (!data.message)
					data.message = stderr || ('命令执行失败（退出码 ' + code + '），请查看系统日志');
			}

			data._exit_code = code;
			return data;
		}).catch(function(err) {
			return {
				ok: false,
				_exit_code: -1,
				message: (err && err.message) ? err.message : '无法调用后端管理脚本，请检查 rpcd 服务状态或操作是否超时'
			};
		});
	},

	callJson: function(cmd, payload) {
		return this.call(cmd, [ JSON.stringify(payload || {}) ]);
	},

	/* ===== Async Request Sequence Guard ===== */
	createRequestGuard: function() {
		var seq = 0;
		return {
			next: function() {
				seq += 1;
				return seq;
			},
			isCurrent: function(id) {
				return id === seq;
			},
			isMounted: function(el) {
				return !!(el && document.body && document.body.contains(el));
			}
		};
	},

	/* ===== Session Cache (Instant Tab Echo + Cross-Tab Sharing) ===== */
	cacheGet: function(key, maxAgeMs) {
		try {
			var raw = window.sessionStorage.getItem(CACHE_PREFIX + key);
			if (!raw) return null;
			var parsed = JSON.parse(raw);
			if (!parsed || typeof parsed !== 'object') return null;
			if (typeof maxAgeMs === 'number' && maxAgeMs > 0) {
				if ((Date.now() - (parsed.ts || 0)) > maxAgeMs)
					return null;
			}
			return parsed.data;
		}
		catch (e) {
			return null;
		}
	},

	cacheSet: function(key, data) {
		try {
			window.sessionStorage.setItem(CACHE_PREFIX + key, JSON.stringify({
				ts: Date.now(),
				data: data
			}));
			return true;
		}
		catch (e) {
			return false;
		}
	},

	cacheClear: function(key) {
		try {
			window.sessionStorage.removeItem(CACHE_PREFIX + key);
		}
		catch (e) {}
	},

	/* ===== Unified Topbar + Mobile Fixed Bottom 6-Icon Dock ===== */
	renderShellHeader: function(activeTab, opts) {
		var self = this;
		opts = opts || {};
		this.ensureCss();

		// Remove any stale mobile dock left by a previous view
		var staleDocks = document.querySelectorAll('.n1-mobile-dock');
		for (var d = 0; d < staleDocks.length; d++) {
			if (staleDocks[d].parentNode)
				staleDocks[d].parentNode.removeChild(staleDocks[d]);
		}

		var brandStatusText = E('span', {}, opts.statusText || '检测中');
		var brandStatus = E('span', {
			'class': 'n1-brand-status' + (opts.statusLevel === 'warn' ? ' is-warn' : (opts.statusLevel === 'bad' ? ' is-bad' : ''))
		}, [
			E('span', { 'class': 'n1-status-dot', 'aria-hidden': 'true' }),
			brandStatusText
		]);

		var themeBtn = E('button', {
			'type': 'button',
			'class': 'n1-icon-btn',
			'title': '切换深色 / 浅色主题',
			'aria-label': _currentTheme === 'dark' ? '切换为浅色主题' : '切换为深色主题',
			'click': function() {
				var next = self.toggleTheme();
				themeBtn.setAttribute('aria-label', next === 'dark' ? '切换为浅色主题' : '切换为深色主题');
				if (typeof opts.onThemeChange === 'function')
					opts.onThemeChange(next);
			}
		}, [ createSvgIcon('theme', 16) ]);

		var refreshIcon = null;
		var refreshBtn = null;
		var metaPill = null;
		var rightNodes = [];

		if (Array.isArray(opts.rightPills)) {
			rightNodes = opts.rightPills.slice();
		}
		else {
			if (typeof opts.onRefresh === 'function') {
				refreshIcon = createSvgIcon('refresh', 14);
				refreshBtn = E('button', {
					'type': 'button',
					'class': 'n1-meta-pill',
					'aria-label': opts.refreshLabel || '刷新当前页面状态',
					'click': function() { opts.onRefresh(); }
				}, [ refreshIcon, E('span', {}, opts.refreshText || '刷新') ]);
				rightNodes.push(refreshBtn);
			}
			if (opts.metaPillText !== false) {
				metaPill = E('span', {
					'class': 'n1-meta-pill is-hide-sm',
					'aria-label': opts.metaPillAria || '模块状态摘要'
				}, opts.metaPillText || 'OpenWrt N1');
				rightNodes.push(metaPill);
			}
		}
		rightNodes.push(themeBtn);

		var topBar = E('div', { 'class': 'n1-topbar', 'role': 'banner' }, [
			E('div', { 'class': 'n1-topbar-inner' }, [
				E('div', { 'class': 'n1-brand' }, [
					E('span', { 'class': 'n1-brand-icon', 'aria-hidden': 'true' }, [ createSvgIcon('router', 18) ]),
					E('div', { 'class': 'n1-brand-text' }, [
						E('h1', { 'class': 'n1-brand-title' }, opts.brandTitle || 'N1 旁路由控制台'),
						brandStatus
					])
				]),
				E('nav', { 'class': 'n1-nav', 'aria-label': 'N1 旁路由主导航' }, NAV_TABS.map(function(t) {
					var isCur = (t.id === activeTab);
					var attrs = {
						'class': 'n1-nav-item' + (isCur ? ' is-active' : ''),
						'href': getTabHref(t.id)
					};
					if (isCur) attrs['aria-current'] = 'page';
					return E('a', attrs, t.label);
				})),
				E('div', { 'class': 'n1-topbar-right' }, rightNodes)
			])
		]);

		var dockEl = E('nav', { 'class': 'n1-mobile-dock', 'aria-label': '移动端底部主导航' }, NAV_TABS.map(function(t) {
			var isCur = (t.id === activeTab);
			var attrs = {
				'class': 'n1-mobile-dock-item' + (isCur ? ' is-active' : ''),
				'href': getTabHref(t.id)
			};
			if (isCur) attrs['aria-current'] = 'page';
			return E('a', attrs, [
				createSvgIcon(t.icon, 18),
				E('span', {}, t.shortLabel)
			]);
		}));

		if (document.body)
			document.body.appendChild(dockEl);

		return {
			el: topBar,
			dockEl: dockEl,
			brandStatus: brandStatus,
			brandStatusText: brandStatusText,
			refreshBtn: refreshBtn,
			refreshIcon: refreshIcon,
			metaPill: metaPill,
			themeBtn: themeBtn,
			setStatus: function(level, text) {
				brandStatus.className = 'n1-brand-status' + (level === 'warn' ? ' is-warn' : (level === 'bad' ? ' is-bad' : ''));
				if (typeof text === 'string') brandStatusText.textContent = text;
			},
			setMetaPill: function(text) {
				if (metaPill && typeof text === 'string') metaPill.textContent = text;
			},
			setRefreshing: function(busy) {
				if (refreshIcon) {
					if (busy) refreshIcon.classList.add('n1-spin');
					else refreshIcon.classList.remove('n1-spin');
				}
				if (refreshBtn) refreshBtn.disabled = !!busy;
			},
			destroy: function() {
				if (dockEl && dockEl.parentNode)
					dockEl.parentNode.removeChild(dockEl);
			}
		};
	},

	/* ===== Outlined Capsule Sub-tabs (ARIA tablist + #hash sync + keyboard arrows) ===== */
	createSubTabs: function(tabs, opts) {
		opts = opts || {};
		tabs = Array.isArray(tabs) ? tabs : [];
		var hashSync = opts.hashSync !== false;
		var prefix = this.uid('subtab');
		var tabBtns = {};
		var tabBadges = {};
		var panels = {};
		var activeId = null;

		var tablist = E('div', {
			'class': 'n1-subtabs',
			'role': 'tablist',
			'aria-label': opts.ariaLabel || '子功能切换'
		});

		function activate(id, fromUser) {
			var found = tabs.some(function(t) { return t.id === id; });
			if (!found && tabs.length) id = tabs[0].id;
			if (!id) return;
			activeId = id;

			for (var i = 0; i < tabs.length; i++) {
				var t = tabs[i];
				var isAct = (t.id === id);
				var btn = tabBtns[t.id];
				var panel = panels[t.id];
				if (btn) {
					btn.className = 'n1-subtab' + (isAct ? ' is-active' : '');
					btn.setAttribute('aria-selected', isAct ? 'true' : 'false');
					btn.setAttribute('tabindex', isAct ? '0' : '-1');
					if (isAct && fromUser && typeof btn.scrollIntoView === 'function') {
						try { btn.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' }); }
						catch (e) {}
					}
				}
				if (panel) {
					panel.hidden = !isAct;
				}
			}

			if (hashSync && fromUser) {
				try {
					if (window.history && window.history.replaceState) {
						window.history.replaceState(null, '', '#' + id);
					}
				}
				catch (e) {}
			}

			if (typeof opts.onChange === 'function')
				opts.onChange(id);
		}

		tabs.forEach(function(t, idx) {
			var tabId = prefix + '-t-' + t.id;
			var panelId = prefix + '-p-' + t.id;
			var badgeEl = null;
			var children = [ E('span', {}, t.label || t.id) ];

			if (t.badge !== undefined) {
				badgeEl = E('span', { 'class': 'n1-subtab-badge' + (t.badgeLevel ? (' ' + t.badgeLevel) : '') }, String(t.badge));
				children.push(badgeEl);
				tabBadges[t.id] = badgeEl;
			}

			var btn = E('button', {
				'id': tabId,
				'type': 'button',
				'role': 'tab',
				'aria-selected': 'false',
				'aria-controls': panelId,
				'tabindex': '-1',
				'class': 'n1-subtab',
				'click': function() { activate(t.id, true); },
				'keydown': function(ev) {
					var nextIdx = -1;
					if (ev.key === 'ArrowRight') nextIdx = (idx + 1) % tabs.length;
					else if (ev.key === 'ArrowLeft') nextIdx = (idx - 1 + tabs.length) % tabs.length;
					else if (ev.key === 'Home') nextIdx = 0;
					else if (ev.key === 'End') nextIdx = tabs.length - 1;
					if (nextIdx >= 0) {
						ev.preventDefault();
						var target = tabs[nextIdx];
						activate(target.id, true);
						if (tabBtns[target.id]) tabBtns[target.id].focus();
					}
				}
			}, children);

			tabBtns[t.id] = btn;
			tablist.appendChild(btn);

			if (t.panel) {
				t.panel.id = panelId;
				t.panel.classList.add('n1-subtab-panel');
				t.panel.setAttribute('role', 'tabpanel');
				t.panel.setAttribute('aria-labelledby', tabId);
				t.panel.hidden = true;
				panels[t.id] = t.panel;
			}
		});

		var initId = opts.initial || (tabs.length ? tabs[0].id : null);
		if (hashSync && window.location && window.location.hash) {
			var h = window.location.hash.replace(/^#/, '');
			if (tabs.some(function(t) { return t.id === h; }))
				initId = h;
		}
		if (initId) activate(initId, false);

		var wrap = E('div', { 'class': 'n1-subtabs-wrap' }, [ tablist ]);

		return {
			el: wrap,
			tablist: tablist,
			activate: function(id) { activate(id, true); },
			getActive: function() { return activeId; },
			setBadge: function(id, text, level) {
				var btn = tabBtns[id];
				if (!btn) return;
				var b = tabBadges[id];
				if (text === null || text === undefined || text === '') {
					if (b && b.parentNode) b.parentNode.removeChild(b);
					delete tabBadges[id];
					return;
				}
				if (!b) {
					b = E('span', { 'class': 'n1-subtab-badge' }, '');
					tabBadges[id] = b;
					btn.appendChild(b);
				}
				b.className = 'n1-subtab-badge' + (level ? (' ' + level) : '');
				b.textContent = String(text);
			}
		};
	},

	/* ===== Floating Action Dock (Reference Frosted Bottom Save Bar) ===== */
	createActionDock: function(opts) {
		opts = opts || {};
		var btns = {};
		var statusDot = E('span', { 'class': 'n1-dot', 'aria-hidden': 'true' });
		var statusText = E('span', {}, opts.dirtyText || '就绪');
		var statusWrap = E('div', { 'class': 'n1-action-dock-status' }, [ statusDot, statusText ]);
		var btnWrap = E('div', { 'class': 'n1-action-dock-btns' });

		(opts.actions || []).forEach(function(act) {
			var cls = 'n1-btn';
			if (act.variant === 'primary') cls += ' is-primary';
			else if (act.variant === 'danger') cls += ' is-danger';
			else if (act.variant === 'danger-outline') cls += ' is-danger-outline';
			else if (act.variant === 'ghost') cls += ' is-ghost';

			var labelSpan = E('span', {}, act.label || '');
			var kids = [];
			if (act.icon) kids.push(createSvgIcon(act.icon, 14));
			kids.push(labelSpan);

			var b = E('button', {
				'type': 'button',
				'class': cls,
				'click': function(ev) {
					if (typeof act.onClick === 'function')
						act.onClick(ev, b);
				}
			}, kids);

			btns[act.id] = { btn: b, label: labelSpan, origLabel: act.label || '' };
			btnWrap.appendChild(b);
		});

		var dock = E('div', {
			'class': 'n1-action-dock' + (opts.visible === false ? ' is-hidden' : ''),
			'role': 'region',
			'aria-label': opts.ariaLabel || '表单操作栏'
		}, [
			E('div', { 'class': 'n1-action-dock-inner' }, [ statusWrap, btnWrap ])
		]);

		return {
			el: dock,
			setDirty: function(dirty, text) {
				if (dirty) {
					dock.classList.add('is-dirty');
					statusDot.className = 'n1-dot warn';
					statusText.textContent = text || '存在未保存修改';
				}
				else {
					dock.classList.remove('is-dirty');
					statusDot.className = 'n1-dot ok';
					statusText.textContent = text || '配置已同步';
				}
			},
			setBusy: function(id, busy, busyLabel) {
				var ref = btns[id];
				if (!ref) return;
				ref.btn.disabled = !!busy;
				ref.label.textContent = busy ? (busyLabel || '处理中…') : ref.origLabel;
			},
			setDisabled: function(id, dis) {
				var ref = btns[id];
				if (ref) ref.btn.disabled = !!dis;
			},
			setVisible: function(vis) {
				if (vis) dock.classList.remove('is-hidden');
				else dock.classList.add('is-hidden');
			},
			destroy: function() {
				if (dock && dock.parentNode) dock.parentNode.removeChild(dock);
			}
		};
	},

	/* ===== Unified Pill Switch (ALWAYS ON = Knob Right, OFF = Knob Left) ===== */
	makePillSwitch: function(opts) {
		opts = opts || {};
		var checked = !!opts.initial;
		var busy = false;
		var knobEl = E('span', { 'class': 'n1-pill-sw-knob', 'aria-hidden': 'true' });
		var labelEl = E('span', { 'class': 'n1-pill-sw-label' }, '');

		var btn = E('button', {
			'type': 'button',
			'role': 'switch',
			'aria-checked': checked ? 'true' : 'false',
			'class': 'n1-pill-sw ' + (opts.kindClass || 'is-run')
		}, [ knobEl, labelEl ]);

		var setChecked = function(next) {
			checked = !!next;
			var txt = checked ? (opts.onLabel || '已开启') : (opts.offLabel || '已关闭');
			btn.setAttribute('aria-checked', checked ? 'true' : 'false');
			labelEl.textContent = txt;
			if (opts.ariaLabel)
				btn.setAttribute('aria-label', opts.ariaLabel + '：' + txt);
		};

		var setBusy = function(flag) {
			busy = !!flag;
			btn.disabled = busy;
			if (busy) btn.classList.add('is-busy');
			else btn.classList.remove('is-busy');
		};

		btn.addEventListener('click', function() {
			if (btn.disabled || busy) return;
			if (typeof opts.onToggle === 'function')
				opts.onToggle(!checked, setChecked, btn, setBusy);
		});

		setChecked(checked);

		return {
			el: btn,
			setChecked: setChecked,
			isChecked: function() { return checked; },
			setDisabled: function(dis) { btn.disabled = !!dis; },
			setBusy: setBusy,
			isBusy: function() { return busy; }
		};
	},

	makeSwitch: function(opts) {
		opts = opts || {};
		return this.makePillSwitch({
			initial: !!opts.initial,
			kindClass: opts.kindClass || 'is-proxy',
			onLabel: opts.onLabel || '已开启',
			offLabel: opts.offLabel || '已关闭',
			ariaLabel: opts.ariaLabel || '',
			onToggle: opts.onToggle
		});
	},

	/* ===== Race-Safe Dual Service Switches (Inflight Lock prevents Poll Override) ===== */
	createSvcDualSwitches: function(svcId, opts) {
		var self = this;
		opts = opts || {};
		var meta = SVC_META[svcId] || {
			title: svcId,
			subtitle: '',
			stopWarn: '停止 ' + svcId + ' 后相关功能将暂时不可用。'
		};

		var runBusy = false;
		var autoBusy = false;

		var runSw = this.makePillSwitch({
			initial: !!opts.initialRunning,
			kindClass: 'is-run',
			onLabel: '运行中',
			offLabel: '已停止',
			ariaLabel: meta.title + ' 运行状态',
			onToggle: function(wantStart, setState) {
				if (wantStart) {
					runBusy = true;
					runSw.setBusy(true);
					self.toast('正在启动 ' + meta.title + '…', 'info');
					self.call('svc-start', [ svcId ]).then(function(res) {
						runBusy = false;
						runSw.setBusy(false);
						if (!res || !res.ok) {
							setState(false);
							self.toast(meta.title + ' 启动失败：' + ((res && res.message) || '请查看服务日志'), 'danger');
						}
						else {
							setState(res.running !== false);
							self.toast(meta.title + ' 已启动', 'ok');
						}
						if (typeof opts.onChanged === 'function')
							window.setTimeout(opts.onChanged, 600);
					}).catch(function() {
						runBusy = false;
						runSw.setBusy(false);
						setState(false);
						self.toast(meta.title + ' 启动请求异常', 'danger');
					});
				}
				else {
					self.confirm(
						'停止 ' + meta.title + '？',
						meta.stopWarn,
						'停止 ' + meta.title,
						'danger',
						function() {
							runBusy = true;
							runSw.setBusy(true);
							self.toast('正在停止 ' + meta.title + '…', 'info');
							self.call('svc-stop', [ svcId ]).then(function(res) {
								runBusy = false;
								runSw.setBusy(false);
								if (!res || !res.ok) {
									setState(true);
									self.toast(meta.title + ' 停止失败：' + ((res && res.message) || '请查看服务日志'), 'danger');
								}
								else {
									setState(false);
									self.toast(meta.title + ' 已停止', 'warning');
								}
								if (typeof opts.onChanged === 'function')
									window.setTimeout(opts.onChanged, 600);
							}).catch(function() {
								runBusy = false;
								runSw.setBusy(false);
								setState(true);
								self.toast(meta.title + ' 停止请求异常', 'danger');
							});
						}
					);
				}
			}
		});

		var autoSw = this.makePillSwitch({
			initial: !!opts.initialEnabled,
			kindClass: 'is-auto',
			onLabel: '自开启',
			offLabel: '未自启',
			ariaLabel: meta.title + ' 开机自启',
			onToggle: function(wantEnable, setState) {
				var act = wantEnable ? 'enable' : 'disable';
				autoBusy = true;
				autoSw.setBusy(true);
				self.call('service-action', [ svcId, act ]).then(function(res) {
					autoBusy = false;
					autoSw.setBusy(false);
					if (!res || !res.ok) {
						setState(!wantEnable);
						self.toast(meta.title + ' 自启切换失败：' + ((res && res.message) || '请稍后重试'), 'danger');
					}
					else {
						setState(wantEnable);
						self.toast(meta.title + (wantEnable ? ' 已开启开机自启' : ' 已关闭开机自启'), 'ok');
					}
					if (typeof opts.onChanged === 'function')
						opts.onChanged();
				}).catch(function() {
					autoBusy = false;
					autoSw.setBusy(false);
					setState(!wantEnable);
					self.toast(meta.title + ' 自启切换请求异常', 'danger');
				});
			}
		});

		var wrap = E('div', { 'class': 'n1-svc-switches' }, [ runSw.el, autoSw.el ]);

		return {
			el: wrap,
			runSw: runSw,
			autoSw: autoSw,
			isBusy: function() { return runBusy || autoBusy; },
			setExternalBusy: function(flag) {
				runBusy = !!flag;
				runSw.setBusy(runBusy);
			},
			update: function(st) {
				st = st || {};
				if (!runBusy) {
					runSw.setDisabled(false);
					runSw.setChecked(!!st.running);
				}
				if (!autoBusy) {
					autoSw.setDisabled(false);
					autoSw.setChecked(!!st.enabled);
				}
			}
		};
	},

	/* ===== Unified Module Service Control Strip (Tabs 2–5) ===== */
	createServiceStrip: function(svcId, opts) {
		var self = this;
		opts = opts || {};
		var meta = SVC_META[svcId] || { title: svcId, subtitle: '', icon: 'server' };
		var dual = this.createSvcDualSwitches(svcId, { onChanged: opts.onChanged });
		dual.runSw.setDisabled(true);
		dual.autoSw.setDisabled(true);

		var pidEl = E('span', { 'class': 'n1-svc-pid' }, '探测中…');
		var portsWrap = E('div', { 'class': 'n1-svc-ports' });
		var extraEl = E('span', { 'class': 'n1-svc-strip-extra' }, opts.extraText || '');
		var restarting = false;

		var restartBtn = E('button', {
			'type': 'button',
			'class': 'n1-btn is-sm',
			'aria-label': '重启 ' + meta.title,
			'click': function() {
				if (restarting || dual.isBusy()) return;
				self.confirm(
					'重启 ' + meta.title + '？',
					'重启 ' + meta.title + (meta.subtitle ? ('（' + meta.subtitle + '）') : '') + '期间，相关连接会短暂中断数秒并自动恢复；若当前已停止则会直接拉起服务。',
					'重启 ' + meta.title,
					'primary',
					function() {
						restarting = true;
						restartBtn.disabled = true;
						dual.setExternalBusy(true);
						self.toast('正在重启 ' + meta.title + '…', 'info');
						self.call('service-action', [ svcId, 'restart' ]).then(function(res) {
							restarting = false;
							restartBtn.disabled = false;
							dual.setExternalBusy(false);
							if (res && res.ok) {
								dual.runSw.setChecked(res.running !== false);
								self.toast(meta.title + ' 已重启并运行中', 'ok');
							}
							else {
								self.toast(meta.title + ' 重启失败：' + ((res && res.message) || '请查看服务日志'), 'danger');
							}
							if (typeof opts.onChanged === 'function')
								window.setTimeout(opts.onChanged, 600);
						}).catch(function() {
							restarting = false;
							restartBtn.disabled = false;
							dual.setExternalBusy(false);
							self.toast(meta.title + ' 重启请求异常', 'danger');
						});
					}
				);
			}
		}, [ createSvgIcon('restart', 13), E('span', {}, '重启') ]);

		var card = E('div', {
			'class': 'n1-svc-strip' + (opts.single ? ' is-single' : ''),
			'aria-label': meta.title + ' 服务控制'
		}, [
			E('div', { 'class': 'n1-svc-head' }, [
				E('div', { 'class': 'n1-svc-id' }, [
					E('span', { 'class': 'n1-svc-icon', 'aria-hidden': 'true' }, [ createSvgIcon(meta.icon || 'server', 18) ]),
					E('div', { 'class': 'n1-svc-titles' }, [
						E('div', { 'class': 'n1-svc-name' }, meta.title),
						E('div', { 'class': 'n1-svc-desc' }, opts.subtitle || meta.subtitle || '')
					])
				]),
				E('div', { 'class': 'n1-svc-strip-controls' }, [
					dual.el,
					restartBtn
				])
			]),
			E('div', { 'class': 'n1-svc-strip-meta' }, [
				pidEl,
				portsWrap,
				extraEl
			])
		]);

		return {
			el: card,
			dual: dual,
			isBusy: function() { return restarting || dual.isBusy(); },
			update: function(st, extraText) {
				st = st || {};
				var isUp = !!st.running;
				card.className = 'n1-svc-strip' + (opts.single ? ' is-single' : '') + ' ' + (isUp ? 'is-up' : 'is-down');
				dual.update(st);

				var rssKb = parseInt(st.rss_kb, 10) || 0;
				if (st.pid) {
					pidEl.textContent = 'PID ' + st.pid + ' · RSS ' + self.fmtKb(rssKb);
				}
				else if (svcId === 'n1-tproxy') {
					pidEl.textContent = isUp ? '内核 nftables 规则已激活' : 'nftables 规则表未加载';
				}
				else {
					pidEl.textContent = isUp ? '运行中' : '进程未运行';
				}

				clearNode(portsWrap);
				var ports = Array.isArray(st.ports) ? st.ports : [];
				if (ports.length) {
					ports.forEach(function(p) {
						var raw = String(p);
						var label = /^\d+$/.test(raw) ? (':' + raw) : raw.replace(/\(nft\)$/, ' (nft)');
						portsWrap.appendChild(E('span', { 'class': 'n1-port-chip' }, label));
					});
				}
				else {
					portsWrap.appendChild(E('span', { 'class': 'n1-muted' }, '无监听端口'));
				}

				if (typeof extraText === 'string')
					extraEl.textContent = extraText;
			}
		};
	},

	/* ===== Skeleton & KPI Card Builders ===== */
	skeletonBlock: function(w, h) {
		var style = 'width:' + (w || '100%') + ';height:' + (h || '16px');
		return E('span', { 'class': 'n1-skeleton', 'style': style, 'aria-hidden': 'true' });
	},

	skeletonRows: function(cols, rows) {
		cols = cols || 4;
		rows = rows || 3;
		var list = [];
		for (var r = 0; r < rows; r++) {
			var tds = [];
			for (var c = 0; c < cols; c++) {
				tds.push(E('td', {}, [ this.skeletonBlock(c === 0 ? '72%' : '58%', '14px') ]));
			}
			list.push(E('tr', {}, tds));
		}
		return list;
	},

	createKpiCard: function(opts) {
		var self = this;
		opts = opts || {};
		var badge = E('span', { 'class': 'n1-badge' }, opts.badge || '检测中');
		var hero = E('div', { 'class': 'n1-kpi-hero' });
		var meta1 = E('div', {});
		var meta2 = E('div', {});
		var metaWrap = E('div', { 'class': 'n1-kpi-meta' }, [ meta1, meta2 ]);

		var titleChildren = [];
		if (opts.icon) titleChildren.push(createSvgIcon(opts.icon, 15));
		titleChildren.push(E('span', {}, opts.title || ''));

		var card = E('div', {
			'class': 'n1-kpi-card' + (opts.compact ? ' is-compact' : '')
		}, [
			E('div', { 'class': 'n1-kpi-head' }, [
				E('span', { 'class': 'n1-kpi-title' }, titleChildren),
				badge
			]),
			hero,
			metaWrap
		]);

		var setLoading = function(loading) {
			if (loading) {
				card.classList.add('is-loading');
				badge.className = 'n1-badge';
				badge.textContent = '检测中';
				clearNode(hero);
				hero.appendChild(self.skeletonBlock('52%', '24px'));
				clearNode(meta1);
				meta1.appendChild(self.skeletonBlock('82%', '12px'));
				clearNode(meta2);
				meta2.appendChild(self.skeletonBlock('64%', '12px'));
			}
			else {
				card.classList.remove('is-loading');
			}
		};

		if (opts.loading !== false) {
			setLoading(true);
		}
		else {
			hero.textContent = opts.value || '—';
			meta1.textContent = opts.meta1 || '';
			meta2.textContent = opts.meta2 || '';
		}

		return {
			el: card,
			refs: { badge: badge, hero: hero, meta1: meta1, meta2: meta2 },
			setLoading: setLoading,
			setValue: function(val) {
				card.classList.remove('is-loading');
				hero.textContent = String(val !== undefined && val !== null ? val : '—');
			},
			setBadge: function(text, level) {
				badge.className = 'n1-badge' + (level ? (' ' + level) : '');
				badge.textContent = String(text || '');
			},
			setMeta: function(line1, line2) {
				if (typeof line1 === 'string') meta1.textContent = line1;
				if (typeof line2 === 'string') meta2.textContent = line2;
			}
		};
	},

	/* ===== Inline Field Validator ===== */
	createFieldValidator: function(rules) {
		var self = this;
		rules = Array.isArray(rules) ? rules : [];

		function ensureErrEl(rule) {
			if (rule.errEl) return rule.errEl;
			var id = self.uid('ferr');
			var el = E('div', { 'id': id, 'class': 'n1-field-error', 'style': 'display:none' }, '');
			if (rule.el && rule.el.parentNode) {
				rule.el.parentNode.appendChild(el);
			}
			rule.errEl = el;
			return el;
		}

		function setError(rule, msg) {
			var errEl = ensureErrEl(rule);
			if (msg) {
				if (rule.el) {
					rule.el.setAttribute('aria-invalid', 'true');
					if (errEl.id) rule.el.setAttribute('aria-describedby', errEl.id);
				}
				errEl.textContent = msg;
				errEl.style.display = '';
				return false;
			}
			if (rule.el) rule.el.removeAttribute('aria-invalid');
			errEl.textContent = '';
			errEl.style.display = 'none';
			return true;
		}

		rules.forEach(function(r) {
			if (!r || !r.el) return;
			var clearOnChange = function() {
				if (r.el.getAttribute('aria-invalid') === 'true') {
					var msg = (typeof r.validate === 'function') ? r.validate((r.el.value || '').trim(), r.el) : null;
					setError(r, msg);
				}
			};
			r.el.addEventListener('input', clearOnChange);
			r.el.addEventListener('change', clearOnChange);
		});

		return {
			validateAll: function() {
				var firstBad = null;
				for (var i = 0; i < rules.length; i++) {
					var r = rules[i];
					if (!r || !r.el || typeof r.validate !== 'function') continue;
					var msg = r.validate((r.el.value || '').trim(), r.el);
					if (!setError(r, msg) && !firstBad)
						firstBad = r.el;
				}
				if (firstBad && typeof firstBad.focus === 'function')
					firstBad.focus();
				return !firstBad;
			},
			validateField: function(targetEl) {
				for (var i = 0; i < rules.length; i++) {
					if (rules[i] && rules[i].el === targetEl) {
						var msg = rules[i].validate((targetEl.value || '').trim(), targetEl);
						return setError(rules[i], msg);
					}
				}
				return true;
			},
			setError: function(targetEl, msg) {
				for (var i = 0; i < rules.length; i++) {
					if (rules[i] && rules[i].el === targetEl) {
						setError(rules[i], msg);
						if (msg && typeof targetEl.focus === 'function') targetEl.focus();
						return;
					}
				}
			},
			clearAll: function() {
				for (var i = 0; i < rules.length; i++) {
					if (rules[i]) setError(rules[i], null);
				}
			}
		};
	},

	/* ===== Form Row & Empty State ===== */
	formRow: function(opts) {
		opts = opts || {};
		var labelAttrs = { 'class': 'n1-field-label' };
		if (opts.forId) labelAttrs['for'] = opts.forId;

		var bodyNodes = Array.isArray(opts.control) ? opts.control.slice() : [ opts.control ];
		if (opts.hint) {
			var hintAttrs = { 'class': 'n1-field-hint' };
			if (opts.hintId) hintAttrs.id = opts.hintId;
			bodyNodes.push(E('div', hintAttrs, opts.hint));
		}

		var labelEl = opts.forId
			? E('label', labelAttrs, opts.label || '')
			: E('span', labelAttrs, opts.label || '');

		return E('div', { 'class': 'n1-field' }, [
			labelEl,
			E('div', { 'class': 'n1-field-body' }, bodyNodes)
		]);
	},

	emptyState: function(opts) {
		opts = opts || {};
		var children = [];
		if (opts.icon) children.push(createSvgIcon(opts.icon, 24));
		if (opts.title) children.push(E('p', { 'class': 'n1-empty-title' }, opts.title));
		if (opts.desc) children.push(E('p', { 'class': 'n1-empty-desc' }, opts.desc));
		if (opts.action) children.push(E('div', { 'style': 'margin-top:4px' }, [ opts.action ]));
		return E('div', { 'class': 'n1-empty' }, children);
	},

	/* ===== Clipboard Helpers ===== */
	copyText: function(text, okMsg) {
		var self = this;
		if (!text) return Promise.resolve(false);
		var msg = okMsg || '已复制到剪贴板';
		if (navigator.clipboard && navigator.clipboard.writeText) {
			return navigator.clipboard.writeText(text).then(function() {
				self.toast(msg, 'ok');
				return true;
			}).catch(function() {
				return self._fallbackCopy(text, msg);
			});
		}
		return Promise.resolve(this._fallbackCopy(text, msg));
	},

	_fallbackCopy: function(text, msg) {
		try {
			var ta = document.createElement('textarea');
			ta.value = text;
			ta.setAttribute('readonly', '');
			ta.style.position = 'fixed';
			ta.style.opacity = '0';
			document.body.appendChild(ta);
			ta.focus();
			ta.select();
			var ok = document.execCommand('copy');
			document.body.removeChild(ta);
			if (ok) {
				this.toast(msg || '已复制到剪贴板', 'ok');
				return true;
			}
		}
		catch (e) {}
		this.toast('浏览器限制自动复制，请在弹窗内选中文本手动复制', 'warning');
		return false;
	},

	copyButton: function(getText, opts) {
		var self = this;
		opts = opts || {};
		var idleText = opts.label || '复制';
		var doneText = opts.doneLabel || '已复制';
		var iconWrap = E('span', { 'class': 'n1-icon', 'aria-hidden': 'true' }, [ createSvgIcon('copy', 14) ]);
		var labelEl = E('span', {}, idleText);
		var timer = null;

		var variantCls = '';
		if (opts.variant === 'primary' || opts.variant === 'is-primary' || opts.variant === 'n1-btn-primary')
			variantCls = ' is-primary';
		else if (opts.variant)
			variantCls = ' ' + opts.variant;

		return E('button', {
			'type': 'button',
			'class': 'n1-btn is-sm' + variantCls,
			'aria-label': opts.ariaLabel || idleText,
			'click': function() {
				var val = (typeof getText === 'function') ? getText() : String(getText || '');
				if (!val || val === '—') {
					self.toast('当前无可复制内容', 'warning');
					return;
				}
				self.copyText(val, opts.toastMsg).then(function(ok) {
					if (!ok) return;
					clearNode(iconWrap);
					iconWrap.appendChild(createSvgIcon('check', 14));
					labelEl.textContent = doneText;
					if (timer) window.clearTimeout(timer);
					timer = window.setTimeout(function() {
						clearNode(iconWrap);
						iconWrap.appendChild(createSvgIcon('copy', 14));
						labelEl.textContent = idleText;
					}, 1800);
				});
			}
		}, [ iconWrap, labelEl ]);
	},

	/* ===== Write-Only Secret Input (<form autocomplete="off"> fixes Chromium warning) ===== */
	secretInput: function(opts) {
		opts = opts || {};
		var inputId = opts.id || this.uid('secret');
		var input = E('input', {
			'id': inputId,
			'name': opts.name || inputId,
			'type': 'password',
			'class': 'n1-input is-mono',
			'placeholder': opts.placeholder || '输入新值以更新（留空保持原值）',
			'autocomplete': 'new-password',
			'spellcheck': 'false'
		});

		var eyeIcon = E('span', { 'class': 'n1-icon', 'aria-hidden': 'true' }, [ createSvgIcon('eye', 15) ]);
		var eyeTxt = E('span', {}, '显示');
		var toggleBtn = E('button', {
			'type': 'button',
			'class': 'n1-btn',
			'aria-pressed': 'false',
			'aria-label': '显示输入的密钥内容',
			'click': function() {
				var show = (input.type === 'password');
				input.type = show ? 'text' : 'password';
				toggleBtn.setAttribute('aria-pressed', show ? 'true' : 'false');
				toggleBtn.setAttribute('aria-label', show ? '隐藏输入的密钥内容' : '显示输入的密钥内容');
				clearNode(eyeIcon);
				eyeIcon.appendChild(createSvgIcon(show ? 'eye-off' : 'eye', 15));
				eyeTxt.textContent = show ? '隐藏' : '显示';
			}
		}, [ eyeIcon, eyeTxt ]);

		var badge = E('span', {
			'class': opts.configured ? 'n1-badge ok' : 'n1-badge warn'
		}, opts.configured ? '已配置' : '未配置');

		var meta = E('span', { 'class': 'n1-muted n1-num' },
			(opts.configured && opts.updatedAt) ? ('更新于 ' + opts.updatedAt) : '');

		var form = E('form', {
			'class': 'n1-secret-form',
			'autocomplete': 'off',
			'submit': function(ev) { ev.preventDefault(); }
		}, [
			E('input', {
				'type': 'text',
				'name': 'username',
				'autocomplete': 'username',
				'tabindex': '-1',
				'aria-hidden': 'true',
				'hidden': ''
			}),
			E('div', { 'class': 'n1-secret-status' }, [
				E('span', { 'class': 'n1-muted' }, (opts.label || '凭据状态') + '：'),
				badge,
				meta
			]),
			E('div', { 'class': 'n1-inline-row' }, [
				input,
				toggleBtn
			])
		]);

		return {
			id: inputId,
			el: form,
			input: input,
			badge: badge,
			meta: meta,
			getValue: function() { return (input.value || '').trim(); },
			clear: function() {
				input.value = '';
				input.type = 'password';
				toggleBtn.setAttribute('aria-pressed', 'false');
				toggleBtn.setAttribute('aria-label', '显示输入的密钥内容');
				clearNode(eyeIcon);
				eyeIcon.appendChild(createSvgIcon('eye', 15));
				eyeTxt.textContent = '显示';
			},
			setStatus: function(configured, updatedAt) {
				badge.className = configured ? 'n1-badge ok' : 'n1-badge warn';
				badge.textContent = configured ? '已配置' : '未配置';
				meta.textContent = (configured && updatedAt) ? ('更新于 ' + updatedAt) : '';
			}
		};
	},

	/* ===== Rate-Limited Toast Live Region (Max 4 simultaneous) ===== */
	toast: function(msg, type, opts) {
		opts = opts || {};
		var container = ensureToastRegion();
		var text = String(msg || '');
		var level = 'info';
		var iconName = 'info';
		var sticky = !!opts.sticky;

		if (type === 'ok' || type === 'success') {
			level = 'ok';
			iconName = 'check';
		}
		else if (type === 'warning' || type === 'warn') {
			level = 'warn';
			iconName = 'alert';
		}
		else if (type === 'danger' || type === 'error' || type === 'bad') {
			level = 'bad';
			iconName = 'error';
			if (opts.sticky !== false) sticky = true;
		}

		// Evict oldest non-sticky toast when reaching MAX_TOASTS
		while (container.children.length >= MAX_TOASTS) {
			var victim = null;
			for (var i = 0; i < container.children.length; i++) {
				if (container.children[i].getAttribute('data-sticky') !== '1') {
					victim = container.children[i];
					break;
				}
			}
			if (!victim) victim = container.firstChild;
			if (victim && victim.parentNode) victim.parentNode.removeChild(victim);
			else break;
		}

		if (sticky && _alertSr) {
			_alertSr.textContent = '';
			window.setTimeout(function() { _alertSr.textContent = text; }, 20);
		}
		else if (_politeSr) {
			_politeSr.textContent = '';
			window.setTimeout(function() { _politeSr.textContent = text; }, 20);
		}

		var closeBtn = E('button', {
			'type': 'button',
			'class': 'n1-toast-close',
			'aria-label': '关闭通知'
		}, [ createSvgIcon('close', 14) ]);

		var item = E('div', {
			'class': 'n1-toast ' + level,
			'data-sticky': sticky ? '1' : '0'
		}, [
			E('span', { 'class': 'n1-toast-icon', 'aria-hidden': 'true' }, [ createSvgIcon(iconName, 16) ]),
			E('div', { 'class': 'n1-toast-msg' }, text),
			closeBtn
		]);

		var closed = false;
		var timer = null;
		var dismiss = function() {
			if (closed) return;
			closed = true;
			if (timer) window.clearTimeout(timer);
			item.classList.remove('is-open');
			item.classList.add('is-closing');
			window.setTimeout(function() {
				if (item.parentNode) item.parentNode.removeChild(item);
			}, 160);
		};

		closeBtn.addEventListener('click', dismiss);

		if (!sticky) {
			var startTimer = function() {
				if (timer) window.clearTimeout(timer);
				timer = window.setTimeout(dismiss, opts.duration || 4200);
			};
			item.addEventListener('mouseenter', function() { if (timer) window.clearTimeout(timer); });
			item.addEventListener('mouseleave', startTimer);
			item.addEventListener('focusin', function() { if (timer) window.clearTimeout(timer); });
			item.addEventListener('focusout', startTimer);
			startTimer();
		}

		container.appendChild(item);
		window.requestAnimationFrame(function() {
			item.classList.add('is-open');
		});
	},

	/* ===== Modal & Slide-Over Drawer (Monotonic modalSeq + Background inert) ===== */
	hideModal: function() {
		if (!_activeOverlay) return;
		var state = _activeOverlay;
		var closingSeq = state.seq;
		_activeOverlay = null;

		document.removeEventListener('keydown', state.onKeyDown, true);
		state.backdrop.classList.remove('is-open');
		state.backdrop.classList.add('is-closing');

		if (typeof state.onClose === 'function') {
			try { state.onClose(); } catch (e) {}
		}

		window.setTimeout(function() {
			if (state.backdrop.parentNode)
				state.backdrop.parentNode.removeChild(state.backdrop);
			// Only unlock background & restore focus if no newer overlay opened in the meantime
			if (_modalSeq === closingSeq && !_activeOverlay) {
				setBackgroundInert(false);
				document.body.style.overflow = _prevBodyOverflow;
				if (state.prevFocus && typeof state.prevFocus.focus === 'function' && document.contains(state.prevFocus)) {
					state.prevFocus.focus();
				}
			}
		}, 160);
	},

	_openOverlay: function(kind, opts) {
		var self = this;
		opts = opts || {};
		var prevFocus = _activeOverlay ? _activeOverlay.prevFocus : document.activeElement;
		if (_activeOverlay) this.hideModal();

		_modalSeq += 1;
		var mySeq = _modalSeq;

		var isDrawer = (kind === 'drawer');
		var titleId = this.uid(isDrawer ? 'drawer-title' : 'modal-title');
		var closeBtn = E('button', {
			'type': 'button',
			'class': 'n1-btn is-ghost is-icon',
			'aria-label': isDrawer ? '关闭侧边抽屉' : '关闭对话框',
			'click': function() { self.hideModal(); }
		}, [ createSvgIcon('close', 16) ]);

		var bodyNodes = Array.isArray(opts.body)
			? opts.body
			: [ E('p', {}, String(opts.body || '')) ];

		var headCls = isDrawer ? 'n1-drawer-head' : 'n1-modal-head';
		var titleCls = isDrawer ? 'n1-drawer-title' : 'n1-modal-title';
		var bodyCls = isDrawer ? 'n1-drawer-body' : 'n1-modal-body';
		var footCls = isDrawer ? 'n1-drawer-foot' : 'n1-modal-foot';

		var children = [
			E('div', { 'class': headCls }, [
				E('h3', { 'id': titleId, 'class': titleCls }, opts.title || '操作确认'),
				closeBtn
			]),
			E('div', { 'class': bodyCls }, bodyNodes)
		];

		if (opts.actions && opts.actions.length) {
			children.push(E('div', { 'class': footCls }, opts.actions));
		}

		var dialog = E('div', {
			'class': isDrawer ? 'n1-drawer' : 'n1-modal',
			'role': 'dialog',
			'aria-modal': 'true',
			'aria-labelledby': titleId,
			'tabindex': '-1'
		}, children);

		var backdrop = E('div', {
			'class': isDrawer ? 'n1-drawer-backdrop' : 'n1-modal-backdrop'
		}, [ dialog ]);

		backdrop.addEventListener('click', function(ev) {
			if (ev.target === backdrop) self.hideModal();
		});

		var onKeyDown = function(ev) {
			if (ev.key === 'Escape') {
				ev.preventDefault();
				self.hideModal();
				return;
			}
			if (ev.key === 'Tab') {
				var focusables = getFocusable(dialog);
				if (!focusables.length) {
					ev.preventDefault();
					dialog.focus();
					return;
				}
				var first = focusables[0];
				var last = focusables[focusables.length - 1];
				if (ev.shiftKey) {
					if (document.activeElement === first || !dialog.contains(document.activeElement)) {
						ev.preventDefault();
						last.focus();
					}
				}
				else if (document.activeElement === last || !dialog.contains(document.activeElement)) {
					ev.preventDefault();
					first.focus();
				}
			}
		};

		if (!document.querySelector('.n1-modal-backdrop, .n1-drawer-backdrop')) {
			_prevBodyOverflow = document.body.style.overflow || '';
		}
		document.body.style.overflow = 'hidden';
		setBackgroundInert(true);

		document.addEventListener('keydown', onKeyDown, true);
		document.body.appendChild(backdrop);

		_activeOverlay = {
			seq: mySeq,
			backdrop: backdrop,
			dialog: dialog,
			prevFocus: prevFocus,
			onKeyDown: onKeyDown,
			onClose: opts.onClose
		};

		window.requestAnimationFrame(function() {
			if (_modalSeq !== mySeq) return;
			backdrop.classList.add('is-open');
			var initialEl = opts.initialFocus;
			if (!initialEl) {
				var focusables = getFocusable(dialog);
				initialEl = focusables.length ? focusables[0] : dialog;
			}
			if (initialEl && typeof initialEl.focus === 'function')
				initialEl.focus();
		});
	},

	showModal: function(opts) {
		this._openOverlay('modal', opts);
	},

	showDrawer: function(opts) {
		this._openOverlay('drawer', opts);
	},

	confirm: function(titleOrOpts, body, confirmLabel, btnVariant, onConfirm) {
		var self = this;
		var opts;
		if (titleOrOpts && typeof titleOrOpts === 'object') {
			opts = titleOrOpts;
		}
		else {
			opts = {
				title: titleOrOpts,
				body: body,
				confirmLabel: confirmLabel,
				variant: btnVariant,
				onConfirm: onConfirm
			};
		}

		var isDanger = (opts.variant === 'danger' || opts.variant === 'cbi-button-reset');
		var okCls = isDanger ? 'n1-btn is-danger' : 'n1-btn is-primary';

		var cancelBtn = E('button', {
			'type': 'button',
			'class': 'n1-btn',
			'click': function() { self.hideModal(); }
		}, opts.cancelLabel || '取消');

		var okBtn = E('button', {
			'type': 'button',
			'class': okCls,
			'click': function() {
				okBtn.disabled = true;
				self.hideModal();
				if (typeof opts.onConfirm === 'function')
					opts.onConfirm();
			}
		}, opts.confirmLabel || '继续');

		this.showModal({
			title: opts.title || '确认操作',
			body: opts.body,
			actions: [ cancelBtn, okBtn ],
			initialFocus: isDanger ? cancelBtn : okBtn
		});
	},

	/* ===== Formatters ===== */
	fmtKb: function(kb) {
		kb = parseInt(kb, 10) || 0;
		if (kb >= 1048576) return (kb / 1048576).toFixed(2) + ' GB';
		if (kb >= 1024) return (kb / 1024).toFixed(1) + ' MB';
		return kb + ' KB';
	},

	fmtBytes: function(bytes) {
		bytes = parseInt(bytes, 10) || 0;
		if (bytes >= 1048576) return (bytes / 1048576).toFixed(2) + ' MB';
		if (bytes >= 1024) return (bytes / 1024).toFixed(1) + ' KB';
		return bytes + ' B';
	},

	fmtAge: function(sec) {
		sec = parseInt(sec, 10);
		if (isNaN(sec) || sec < 0) return '未知';
		if (sec < 60) return sec + ' 秒前';
		if (sec < 3600) return Math.floor(sec / 60) + ' 分钟前';
		if (sec < 86400) return Math.floor(sec / 3600) + ' 小时前';
		return Math.floor(sec / 86400) + ' 天前';
	},

	fmtUptime: function(sec) {
		sec = parseInt(sec, 10) || 0;
		var d = Math.floor(sec / 86400);
		var h = Math.floor((sec % 86400) / 3600);
		var m = Math.floor((sec % 3600) / 60);
		var parts = [];
		if (d > 0) parts.push(d + ' 天');
		if (h > 0 || d > 0) parts.push(h + ' 小时');
		parts.push(m + ' 分钟');
		return parts.join(' ');
	},

	fmtCompactUptime: function(sec) {
		sec = parseInt(sec, 10) || 0;
		var d = Math.floor(sec / 86400);
		var h = Math.floor((sec % 86400) / 3600);
		var m = Math.floor((sec % 3600) / 60);
		if (d > 0) return '运行 ' + d + 'd ' + h + 'h';
		if (h > 0) return '运行 ' + h + 'h ' + m + 'm';
		return '运行 ' + m + 'm';
	},

	fmtNum: function(n) {
		n = parseInt(n, 10) || 0;
		return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
	},

	splitLines: function(text) {
		return String(text || '')
			.split(/[\r\n,]+/)
			.map(function(s) { return s.trim(); })
			.filter(function(s) { return s.length > 0 && s.charAt(0) !== '#'; });
	},

	/* ===== Shared Home Net Doctor Component (Drawer or Inline + Cross-Tab Cache) ===== */
	formatDoctorReportText: function(report) {
		if (!report || !Array.isArray(report.items)) return '';
		var sum = report.summary || {};
		var lines = [
			'=== N1 旁路由全链路体检报告（已脱敏） ===',
			'时间：' + (report.ts || '—') + ' · 总耗时：' + (report.duration_ms || 0) + ' ms',
			'汇总：正常 ' + (sum.ok || 0) + ' / 警告 ' + (sum.warn || 0) + ' / 异常 ' + (sum.fail || 0) + '（共 ' + (sum.total || report.items.length) + ' 项）',
			''
		];
		report.items.forEach(function(it, idx) {
			var tag = (it.status === 'ok') ? '[OK]' : ((it.status === 'warn') ? '[WARN]' : '[FAIL]');
			lines.push((idx + 1) + '. ' + tag + ' ' + (it.title || it.id) + ' (' + (it.latency_ms || 0) + ' ms)');
			if (it.detail) lines.push('   详情：' + it.detail);
			if (it.hint) lines.push('   建议：' + it.hint);
		});
		return lines.join('\n');
	},

	createDoctorPanel: function(opts) {
		var self = this;
		opts = opts || {};
		var cacheKey = opts.cacheKey || DOCTOR_CACHE_KEY;
		var lastReport = this.cacheGet(cacheKey, 600000);
		var running = false;

		var statusPill = E('span', { 'class': 'n1-badge' }, '未运行');
		var metaEl = E('span', { 'class': 'n1-muted n1-num' }, '8 项并行只读探测（DNS / 代理 7890 / TPROXY / CF 隧道 / Magpie / Tailscale）');
		var gridEl = E('div', { 'class': 'n1-doctor-grid', 'aria-live': 'polite' });
		var runBtnTxt = E('span', {}, lastReport ? '重新体检' : '一键全链路体检');

		var copyBtn = this.copyButton(function() {
			return self.formatDoctorReportText(lastReport);
		}, {
			label: '复制脱敏报告',
			doneLabel: '已复制报告',
			toastMsg: '已复制脱敏体检报告到剪贴板'
		});
		copyBtn.disabled = !lastReport;

		var runBtn = E('button', {
			'type': 'button',
			'class': 'n1-btn is-primary is-sm',
			'click': function() { runDoctor(); }
		}, [ createSvgIcon('stethoscope', 14), runBtnTxt ]);

		var bodyWrap = E('div', { 'class': 'n1-card-body' }, [
			E('div', { 'class': 'n1-doctor-summary' }, [ statusPill, metaEl ]),
			gridEl
		]);

		var card = E('section', { 'class': 'n1-card', 'aria-label': '全链路网络体检' }, [
			E('div', { 'class': 'n1-card-head' }, [
				E('h3', { 'class': 'n1-card-title' }, [ createSvgIcon('stethoscope', 16), '全链路网络体检（Home Net Doctor）' ]),
				E('div', { 'class': 'n1-inline-row' }, [ runBtn, copyBtn ])
			]),
			bodyWrap
		]);

		function renderReport(report) {
			clearNode(gridEl);
			if (!report || !report.ok || !Array.isArray(report.items)) {
				statusPill.className = 'n1-badge bad';
				statusPill.textContent = '体检失败';
				metaEl.textContent = (report && report.message) ? report.message : '无法获取体检结果，请稍后重试';
				copyBtn.disabled = true;
				return;
			}
			lastReport = report;
			copyBtn.disabled = false;

			var sum = report.summary || {};
			var overall = sum.overall || 'ok';
			if (overall === 'ok') {
				statusPill.className = 'n1-badge ok';
				statusPill.textContent = (sum.ok || 0) + '/' + (sum.total || 8) + ' 全链路正常';
			}
			else if (overall === 'warn') {
				statusPill.className = 'n1-badge warn';
				statusPill.textContent = (sum.warn || 0) + ' 项警告 · ' + (sum.ok || 0) + ' 项正常';
			}
			else {
				statusPill.className = 'n1-badge bad';
				statusPill.textContent = (sum.fail || 0) + ' 项异常 · ' + (sum.warn || 0) + ' 项警告';
			}

			var tsStr = report.ts ? report.ts.replace('T', ' ').slice(0, 19) : '刚刚';
			metaEl.textContent = '完成于 ' + tsStr + ' · 总耗时 ' + (report.duration_ms || 0) + ' ms';

			report.items.forEach(function(it) {
				var st = it.status || 'fail';
				var pillCls = (st === 'ok') ? 'ok' : ((st === 'warn') ? 'warn' : 'bad');
				var pillLabel = (st === 'ok') ? '正常' : ((st === 'warn') ? '警告' : '异常');
				var pillIcon = (st === 'ok') ? 'check' : ((st === 'warn') ? 'alert' : 'error');

				var itemKids = [
					E('div', { 'class': 'n1-doctor-item-head' }, [
						E('div', { 'class': 'n1-doctor-item-title' }, [
							E('span', { 'class': 'n1-badge ' + pillCls }, [ createSvgIcon(pillIcon, 12), pillLabel ]),
							E('span', {}, it.title || it.id)
						]),
						E('span', { 'class': 'n1-mono n1-muted' }, (it.latency_ms || 0) + ' ms')
					]),
					E('div', { 'class': 'n1-doctor-item-detail' }, it.detail || '—')
				];

				if (it.hint) {
					itemKids.push(E('div', { 'class': 'n1-doctor-hint ' + pillCls }, [
						createSvgIcon('info', 13),
						E('span', {}, it.hint)
					]));
				}

				gridEl.appendChild(E('article', {
					'class': 'n1-doctor-item is-' + pillCls,
					'aria-label': (it.title || it.id) + '：' + pillLabel
				}, itemKids));
			});
		}

		function runDoctor(triggerBtn) {
			if (running) return Promise.resolve(lastReport);
			running = true;
			runBtn.disabled = true;
			if (triggerBtn && triggerBtn !== runBtn) triggerBtn.disabled = true;
			runBtnTxt.textContent = '体检中…';
			statusPill.className = 'n1-badge info';
			statusPill.textContent = '探测中…';
			metaEl.textContent = '正在并行执行 8 项非破坏性只读探测…';
			clearNode(gridEl);
			for (var i = 0; i < 4; i++) {
				gridEl.appendChild(E('div', { 'class': 'n1-doctor-item' }, [
					self.skeletonBlock('58%', '14px'),
					self.skeletonBlock('88%', '12px')
				]));
			}

			return self.call('doctor-run').then(function(res) {
				running = false;
				runBtn.disabled = false;
				if (triggerBtn && triggerBtn !== runBtn) triggerBtn.disabled = false;
				runBtnTxt.textContent = '重新体检';
				if (res && res.ok)
					self.cacheSet(cacheKey, res);
				renderReport(res);
				if (typeof opts.onResult === 'function')
					opts.onResult(res);
				if (res && res.ok && res.summary) {
					var ov = res.summary.overall;
					self.toast(
						ov === 'ok'
							? ('全链路体检通过（' + res.summary.ok + '/' + res.summary.total + '，耗时 ' + (res.duration_ms || 0) + ' ms）')
							: ('体检完成：' + (res.summary.fail || 0) + ' 项异常，' + (res.summary.warn || 0) + ' 项警告'),
						ov === 'ok' ? 'ok' : (ov === 'warn' ? 'warning' : 'danger')
					);
				}
				else {
					self.toast((res && res.message) || '全链路体检执行失败', 'danger');
				}
				return res;
			}).catch(function() {
				running = false;
				runBtn.disabled = false;
				if (triggerBtn && triggerBtn !== runBtn) triggerBtn.disabled = false;
				runBtnTxt.textContent = '重新体检';
				self.toast('全链路体检请求异常', 'danger');
				return null;
			});
		}

		function openDrawer(autoRun, triggerBtn) {
			self.showDrawer({
				title: '全链路网络体检（Home Net Doctor）',
				body: [
					E('div', { 'class': 'n1-doctor-summary' }, [ statusPill, metaEl ]),
					gridEl
				],
				actions: [
					copyBtn,
					runBtn,
					E('button', {
						'type': 'button',
						'class': 'n1-btn is-sm',
						'click': function() { self.hideModal(); }
					}, '关闭')
				]
			});
			if (autoRun) return runDoctor(triggerBtn);
			return Promise.resolve(lastReport);
		}

		if (lastReport) {
			renderReport(lastReport);
		}
		else {
			gridEl.appendChild(this.emptyState({
				icon: 'stethoscope',
				title: '尚未执行全链路体检',
				desc: '点击「一键全链路体检」对 8 项核心网络与网关链路做只读健康检查，不重启任何服务。'
			}));
		}

		return {
			el: card,
			run: runDoctor,
			openDrawer: openDrawer,
			getReport: function() { return lastReport; }
		};
	}
});
