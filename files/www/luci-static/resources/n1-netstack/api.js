'use strict';
'require baseclass';
'require fs';

/*
 * N1 旁路由前端共享库（luci-app-n1-netstack）
 * 提供 rpcd file exec 封装、统一 SVG 图标、WCAG 2.2 语义开关、焦点管理模态框、
 * aria-live Toast 通知、只写脱敏输入框与格式化工具。
 */

var CTL = '/usr/libexec/n1-netstack-ctl';
var CSS_VER = '20261214e';
var _uidSeq = 0;

var SVG_NS = 'http://www.w3.org/2000/svg';

var NAV_TABS = [
	{ id: 'overview', label: '总览与自启' },
	{ id: 'dns',      label: 'DNS 与分流' },
	{ id: 'proxy',    label: '代理与透明转发' },
	{ id: 'magpie',   label: 'Magpie 网关' },
	{ id: 'tunnel',   label: '隧道与组网' },
	{ id: 'ops',      label: '运维与日志' }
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

var ICON_PATHS = {
	activity:      ['M22 12h-4l-3 9L9 3l-3 9H2'],
	server:        ['M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5z', 'M3 15a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4z', 'M7 7h.01', 'M7 17h.01'],
	dns:           ['M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z', 'M2 12h20', 'M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z'],
	shield:        ['M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z'],
	sparkles:      ['M12 3l1.9 5.8L20 11l-6.1 2.2L12 19l-1.9-5.8L4 11l6.1-2.2L12 3z'],
	cloud:         ['M17.5 19H9a7 7 0 1 1 6.7-9h1.8a4.5 4.5 0 1 1 0 9z'],
	network:       ['M12 5a2 2 0 1 0 0-4 2 2 0 0 0 0 4z', 'M5 21a2 2 0 1 0 0-4 2 2 0 0 0 0 4z', 'M19 21a2 2 0 1 0 0-4 2 2 0 0 0 0 4z', 'M12 5v6', 'M12 11l-7 6', 'M12 11l7 6'],
	terminal:      ['M4 17l6-5-6-5', 'M12 19h8'],
	refresh:       ['M21 12a9 9 0 1 1-2.64-6.36', 'M21 3v6h-6'],
	restart:       ['M3 12a9 9 0 1 0 3-6.7L3 8', 'M3 3v5h5'],
	settings:      ['M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z', 'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z'],
	copy:          ['M9 9h10a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2z', 'M5 15H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v1'],
	check:         ['M20 6L9 17l-5-5'],
	alert:         ['M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z', 'M12 9v4', 'M12 17h.01'],
	error:         ['M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z', 'M15 9l-6 6', 'M9 9l6 6'],
	info:          ['M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z', 'M12 16v-4', 'M12 8h.01'],
	key:           ['M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4'],
	eye:           ['M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z', 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z'],
	'eye-off':     ['M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94', 'M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19', 'M1 1l22 22'],
	trash:         ['M3 6h18', 'M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6', 'M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2'],
	plus:          ['M12 5v14', 'M5 12h14'],
	download:      ['M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4', 'M7 10l5 5 5-5', 'M12 15V3'],
	search:        ['M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16z', 'M21 21l-4.35-4.35'],
	clock:         ['M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z', 'M12 6v6l4 2'],
	external:      ['M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6', 'M15 3h6v6', 'M10 14L21 3'],
	'chevron-right': ['M9 18l6-6-6-6'],
	'arrow-right': ['M5 12h14', 'M13 5l7 7-7 7'],
	close:         ['M18 6L6 18', 'M6 6l12 12'],
	bolt:          ['M13 2L3 14h9l-1 8 10-12h-9l1-8z'],
	save:          ['M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z', 'M17 21v-8H7v8', 'M7 3v5h8'],
	stethoscope:   ['M4.8 2.3A.3.3 0 1 0 5 2H4a2 2 0 0 0-2 2v5a6 6 0 0 0 6 6v0a6 6 0 0 0 6-6V4a2 2 0 0 0-2-2h-1a.2.2 0 1 0 .3.3', 'M8 15v1a6 6 0 0 0 6 6v0a6 6 0 0 0 6-6v-4', 'M20 10a2 2 0 1 0 0-4 2 2 0 0 0 0 4z'],
	power:         ['M18.36 6.64a9 9 0 1 1-12.73 0', 'M12 2v10'],
	edit:          ['M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7', 'M18.5 2.5a2.12 2.12 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z'],
	chart:         ['M3 3v18h18', 'M7 15l4-4 3 3 6-7'],
	laptop:        ['M20 16V7a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v9', 'M2 18h20']
};

function makeSvgIcon(name, size) {
	var paths = ICON_PATHS[name] || ICON_PATHS.info;
	var px = size || 16;
	var svg = document.createElementNS(SVG_NS, 'svg');
	svg.setAttribute('viewBox', '0 0 24 24');
	svg.setAttribute('width', String(px));
	svg.setAttribute('height', String(px));
	svg.setAttribute('aria-hidden', 'true');
	svg.setAttribute('focusable', 'false');

	for (var i = 0; i < paths.length; i++) {
		var p = document.createElementNS(SVG_NS, 'path');
		p.setAttribute('d', paths[i]);
		svg.appendChild(p);
	}

	var span = document.createElement('span');
	span.className = 'n1-icon';
	span.style.fontSize = px + 'px';
	span.setAttribute('aria-hidden', 'true');
	span.appendChild(svg);
	return span;
}

function makeOvIcon(name, size) {
	var px = size || 16;
	var inner = OV_ICON_SVGS[name];
	if (!inner) return makeSvgIcon(name, px);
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

var _activeModal = null;

return baseclass.extend({
	CTL: CTL,
	NAV_TABS: NAV_TABS,

	uid: function(prefix) {
		_uidSeq += 1;
		return 'n1-' + (prefix || 'id') + '-' + _uidSeq;
	},

	icon: function(name, size) {
		return makeSvgIcon(name, size);
	},

	ovIcon: function(name, size) {
		return makeOvIcon(name, size);
	},

	tabHref: function(sub) {
		return getTabHref(sub);
	},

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

	SVC_META: {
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
	},

	/*
	 * 统一共享顶栏与分段胶囊 6 Tab 导航（全部 6 个视图共用，切换 Tab 像素级一致）
	 */
	renderShellHeader: function(activeTab, opts) {
		opts = opts || {};
		var brandStatusText = E('span', {}, opts.statusText || '在线');
		var brandStatus = E('span', {
			'class': 'n1-ov-brand-status' + (opts.statusLevel === 'warn' ? ' is-warn' : (opts.statusLevel === 'bad' ? ' is-bad' : ''))
		}, [
			E('span', { 'class': 'n1-ov-status-dot', 'aria-hidden': 'true' }),
			brandStatusText
		]);

		var refreshIcon = null;
		var refreshBtn = null;
		var metaPill = null;
		var rightNodes = [];

		if (Array.isArray(opts.rightPills)) {
			rightNodes = opts.rightPills;
		}
		else {
			if (typeof opts.onRefresh === 'function') {
				refreshIcon = makeSvgIcon('refresh', 13);
				refreshBtn = E('button', {
					'type': 'button',
					'class': 'n1-ov-meta-pill',
					'aria-label': opts.refreshLabel || '刷新当前页面状态',
					'click': function() { opts.onRefresh(); }
				}, [ refreshIcon, E('span', {}, opts.refreshText || '刷新数据') ]);
				rightNodes.push(refreshBtn);
			}
			if (opts.metaPillText !== false) {
				metaPill = E('span', {
					'class': 'n1-ov-meta-pill',
					'aria-label': opts.metaPillAria || '模块状态摘要'
				}, opts.metaPillText || 'OpenWrt N1');
				rightNodes.push(metaPill);
			}
		}

		var rightWrap = E('div', { 'class': 'n1-ov-topbar-right' }, rightNodes);

		var topBar = E('header', { 'class': 'n1-ov-topbar' }, [
			E('div', { 'class': 'n1-ov-topbar-inner' }, [
				E('div', { 'class': 'n1-ov-brand' }, [
					E('span', { 'class': 'n1-ov-brand-icon', 'aria-hidden': 'true' }, [ makeOvIcon('router', 24) ]),
					E('div', { 'class': 'n1-ov-brand-text' }, [
						E('h1', { 'class': 'n1-ov-brand-title' }, 'N1 旁路由实时监控台'),
						brandStatus
					])
				]),
				E('nav', { 'class': 'n1-ov-nav', 'aria-label': 'N1 旁路由功能导航' }, NAV_TABS.map(function(t) {
					var isCur = (t.id === activeTab);
					var attrs = {
						'class': 'n1-ov-nav-item' + (isCur ? ' is-active' : ''),
						'href': getTabHref(t.id)
					};
					if (isCur) attrs['aria-current'] = 'page';
					return E('a', attrs, t.label);
				})),
				rightWrap
			])
		]);

		return {
			el: topBar,
			brandStatus: brandStatus,
			brandStatusText: brandStatusText,
			rightWrap: rightWrap,
			refreshBtn: refreshBtn,
			refreshIcon: refreshIcon,
			metaPill: metaPill,
			setStatus: function(level, text) {
				brandStatus.className = 'n1-ov-brand-status' + (level === 'warn' ? ' is-warn' : (level === 'bad' ? ' is-bad' : ''));
				if (typeof text === 'string') brandStatusText.textContent = text;
			},
			setMetaPill: function(text) {
				if (metaPill && typeof text === 'string') metaPill.textContent = text;
			}
		};
	},

	/*
	 * 统一设计稿实心药丸开关（绿色 运行中 ○ / 蓝色 ○ 自开启），role="switch" + aria-checked
	 */
	makePillSwitch: function(opts) {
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
			isChecked: function() { return checked; },
			setDisabled: function(dis) { btn.disabled = !!dis; }
		};
	},

	/*
	 * 统一服务双药丸开关组（左侧运行中/已停止 + 右侧自开启/未自启，停止带防误触确认）
	 */
	svcDualSwitches: function(svcId, opts) {
		var self = this;
		opts = opts || {};
		var meta = this.SVC_META[svcId] || {
			title: svcId,
			subtitle: '',
			stopWarn: '停止 ' + svcId + ' 后相关功能将暂时不可用。'
		};

		var runSw = this.makePillSwitch({
			initial: !!opts.initialRunning,
			kindClass: 'is-run',
			onLabel: '运行中',
			offLabel: '已停止',
			ariaLabel: meta.title + ' 运行状态',
			onToggle: function(wantStart, setState, btnEl) {
				if (wantStart) {
					btnEl.disabled = true;
					self.toast('正在启动 ' + meta.title + '…', 'info');
					self.call('svc-start', [ svcId ]).then(function(res) {
						btnEl.disabled = false;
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
					});
				}
				else {
					self.confirm(
						'停止 ' + meta.title + '？',
						meta.stopWarn,
						'停止 ' + meta.title,
						'danger',
						function() {
							btnEl.disabled = true;
							self.toast('正在停止 ' + meta.title + '…', 'info');
							self.call('svc-stop', [ svcId ]).then(function(res) {
								btnEl.disabled = false;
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
			onToggle: function(wantEnable, setState, btnEl) {
				var act = wantEnable ? 'enable' : 'disable';
				btnEl.disabled = true;
				self.call('service-action', [ svcId, act ]).then(function(res) {
					btnEl.disabled = false;
					if (!res.ok) {
						setState(!wantEnable);
						self.toast(meta.title + ' 自启切换失败：' + (res.message || '请稍后重试'), 'danger');
					}
					else {
						setState(wantEnable);
						self.toast(meta.title + (wantEnable ? ' 已开启开机自启' : ' 已关闭开机自启'), 'ok');
					}
					if (typeof opts.onChanged === 'function')
						opts.onChanged();
				});
			}
		});

		var wrap = E('div', { 'class': 'n1-ov-svc-switches' }, [ runSw.el, autoSw.el ]);

		return {
			el: wrap,
			runSw: runSw,
			autoSw: autoSw,
			update: function(st) {
				st = st || {};
				runSw.setChecked(!!st.running);
				autoSw.setChecked(!!st.enabled);
			}
		};
	},

	/*
	 * 统一模块服务控制卡片（Tabs 2–5 复用，与总览页 3x2 服务卡片保持一致的视觉语法）
	 */
	makeServiceStrip: function(svcId, opts) {
		var self = this;
		opts = opts || {};
		var meta = this.SVC_META[svcId] || { title: svcId, subtitle: '', icon: 'server' };
		var dual = this.svcDualSwitches(svcId, {
			onChanged: opts.onChanged
		});
		dual.runSw.setDisabled(true);
		dual.autoSw.setDisabled(true);

		var pidEl = E('span', { 'class': 'n1-ov-svc-pid' }, '载入中…');
		var portsWrap = E('div', { 'class': 'n1-ov-svc-ports' });
		var extraEl = E('span', { 'class': 'n1-ov-svc-strip-extra' }, opts.extraText || '');

		var restartBtn = E('button', {
			'type': 'button',
			'class': 'n1-ov-btn n1-ov-btn-sm',
			'aria-label': '重启 ' + meta.title,
			'click': function() {
				self.confirm(
					'重启 ' + meta.title + '？',
					'重启 ' + meta.title + (meta.subtitle ? ('（' + meta.subtitle + '）') : '') + '期间，相关连接会短暂中断数秒并自动恢复；若当前已停止则会直接拉起服务。',
					'重启 ' + meta.title,
					'primary',
					function() {
						restartBtn.disabled = true;
						dual.runSw.setDisabled(true);
						self.toast('正在重启 ' + meta.title + '…', 'info');
						self.call('service-action', [ svcId, 'restart' ]).then(function(res) {
							restartBtn.disabled = false;
							dual.runSw.setDisabled(false);
							if (res && res.ok) {
								dual.runSw.setChecked(res.running !== false);
								self.toast(meta.title + ' 已重启并运行中', 'ok');
							}
							else {
								self.toast(meta.title + ' 重启失败：' + ((res && res.message) || '请查看服务日志'), 'danger');
							}
							if (typeof opts.onChanged === 'function')
								window.setTimeout(opts.onChanged, 600);
						});
					}
				);
			}
		}, [ makeSvgIcon('restart', 13), '重启' ]);

		var card = E('div', { 'class': 'n1-ov-svc-strip', 'aria-label': meta.title + ' 服务控制' }, [
			E('div', { 'class': 'n1-ov-svc-head' }, [
				E('div', { 'class': 'n1-ov-svc-id' }, [
					E('span', { 'class': 'n1-ov-svc-icon', 'aria-hidden': 'true' }, [ makeOvIcon(meta.icon || 'server', 21) ]),
					E('div', { 'class': 'n1-ov-svc-titles' }, [
						E('div', { 'class': 'n1-ov-svc-name' }, meta.title),
						E('div', { 'class': 'n1-ov-svc-desc' }, opts.subtitle || meta.subtitle || '')
					])
				]),
				E('div', { 'class': 'n1-ov-svc-strip-controls' }, [
					dual.el,
					restartBtn
				])
			]),
			E('div', { 'class': 'n1-ov-svc-strip-meta' }, [
				pidEl,
				portsWrap,
				extraEl
			])
		]);

		return {
			el: card,
			dual: dual,
			update: function(st, extraText) {
				st = st || {};
				var isUp = !!st.running;
				card.className = 'n1-ov-svc-strip ' + (isUp ? 'is-up' : 'is-down');
				dual.runSw.setDisabled(false);
				dual.autoSw.setDisabled(false);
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

				portsWrap.innerHTML = '';
				var ports = Array.isArray(st.ports) ? st.ports : [];
				if (ports.length) {
					ports.forEach(function(p) {
						var raw = String(p);
						var label = /^\d+$/.test(raw) ? (':' + raw) : raw.replace(/\(nft\)$/, ' (nft)');
						portsWrap.appendChild(E('span', { 'class': 'n1-ov-port-chip' }, label));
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

	dashboardCss: function() {
		var baseHref = (typeof L !== 'undefined' && typeof L.resource === 'function')
			? L.resource('n1-netstack/dashboard.css')
			: '/luci-static/resources/n1-netstack/dashboard.css';
		var href = baseHref + (baseHref.indexOf('?') === -1 ? ('?v=' + CSS_VER) : ('&v=' + CSS_VER));
		return E('link', { 'rel': 'stylesheet', 'href': href });
	},

	baseStyle: function() {
		return document.createTextNode('');
	},

	pageHeader: function(opts) {
		opts = opts || {};
		var titleChildren = [];
		if (opts.icon) {
			titleChildren.push(E('span', { 'class': 'n1-page-title-icon', 'aria-hidden': 'true' }, [
				makeSvgIcon(opts.icon, 18)
			]));
		}
		titleChildren.push(E('span', {}, opts.title || ''));

		var leftChildren = [ E('h2', { 'class': 'n1-page-title' }, titleChildren) ];
		if (opts.subtitle)
			leftChildren.push(E('p', { 'class': 'n1-page-subtitle' }, opts.subtitle));

		var nodes = [ E('div', { 'class': 'n1-page-title-group' }, leftChildren) ];
		if (opts.actions && opts.actions.length)
			nodes.push(E('div', { 'class': 'n1-page-actions' }, opts.actions));

		return E('header', { 'class': 'n1-page-head' }, nodes);
	},

	formRow: function(opts) {
		opts = opts || {};
		var labelAttrs = { 'class': 'n1-field-label' };
		if (opts.forId)
			labelAttrs['for'] = opts.forId;

		var bodyNodes = Array.isArray(opts.control) ? opts.control.slice() : [ opts.control ];
		if (opts.hint) {
			var hintAttrs = { 'class': 'n1-field-hint' };
			if (opts.hintId) hintAttrs.id = opts.hintId;
			bodyNodes.push(E('div', hintAttrs, opts.hint));
		}

		var labelEl = opts.forId
			? E('label', labelAttrs, opts.label || '')
			: E('span', labelAttrs, opts.label || '');

		return E('div', { 'class': 'n1-form-row' }, [
			labelEl,
			E('div', { 'class': 'n1-field-body' }, bodyNodes)
		]);
	},

	emptyState: function(opts) {
		opts = opts || {};
		var children = [];
		if (opts.icon)
			children.push(makeSvgIcon(opts.icon, 24));
		if (opts.title)
			children.push(E('p', { 'class': 'n1-empty-title' }, opts.title));
		if (opts.desc)
			children.push(E('p', { 'class': 'n1-empty-desc' }, opts.desc));
		if (opts.action)
			children.push(E('div', { 'style': 'margin-top:4px' }, [ opts.action ]));
		return E('div', { 'class': 'n1-empty' }, children);
	},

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
		var iconWrap = E('span', { 'class': 'n1-icon', 'aria-hidden': 'true' }, [ makeSvgIcon('copy', 14) ]);
		var labelEl = E('span', {}, idleText);
		var timer = null;

		var btn = E('button', {
			'type': 'button',
			'class': 'n1-btn n1-btn-sm has-icon' + (opts.variant ? (' ' + opts.variant) : ''),
			'aria-label': opts.ariaLabel || idleText,
			'click': function() {
				var val = (typeof getText === 'function') ? getText() : String(getText || '');
				if (!val || val === '—') {
					self.toast('当前无可复制内容', 'warning');
					return;
				}
				self.copyText(val, opts.toastMsg).then(function(ok) {
					if (!ok) return;
					iconWrap.innerHTML = '';
					iconWrap.appendChild(makeSvgIcon('check', 14));
					labelEl.textContent = doneText;
					if (timer) window.clearTimeout(timer);
					timer = window.setTimeout(function() {
						iconWrap.innerHTML = '';
						iconWrap.appendChild(makeSvgIcon('copy', 14));
						labelEl.textContent = idleText;
					}, 1800);
				});
			}
		}, [ iconWrap, labelEl ]);

		return btn;
	},

	/*
	 * 通用语义化开关（role="switch" + aria-checked），原生支持 Space / Enter 键盘切换。
	 */
	makeSwitch: function(opts) {
		opts = opts || {};
		var state = !!opts.initial;
		var txt = E('span', {}, '');
		var track = E('span', { 'class': 'n1-switch-track', 'aria-hidden': 'true' }, [
			E('span', { 'class': 'n1-switch-thumb' })
		]);

		var btn = E('button', {
			'type': 'button',
			'role': 'switch',
			'aria-checked': state ? 'true' : 'false',
			'class': 'n1-switch-btn ' + (opts.neutral ? 'is-neutral ' : '') + (state ? 'is-on' : 'is-off')
		}, [ track, txt ]);

		var renderState = function(checked) {
			state = !!checked;
			btn.setAttribute('aria-checked', state ? 'true' : 'false');
			btn.className = 'n1-switch-btn ' + (opts.neutral ? 'is-neutral ' : '') + (state ? 'is-on' : 'is-off');
			var text = state ? (opts.onLabel || '已开启') : (opts.offLabel || '已关闭');
			txt.textContent = (opts.prefix ? (opts.prefix + ' · ') : '') + text;
			if (opts.ariaLabel) {
				btn.setAttribute('aria-label', opts.ariaLabel + '：' + text);
			}
		};

		btn.addEventListener('click', function() {
			if (btn.disabled) return;
			if (typeof opts.onToggle === 'function')
				opts.onToggle(!state, renderState, btn);
		});

		renderState(state);

		return {
			el: btn,
			setChecked: renderState,
			isChecked: function() { return state; },
			setDisabled: function(dis) { btn.disabled = !!dis; }
		};
	},

	/*
	 * 统一「运行中」开关（role="switch"）：
	 *   - 关闭时弹出影响说明确认框，确认后调用 svc-stop
	 *   - 开启时直接调用 svc-start
	 */
	runningSwitch: function(svcId, opts) {
		var self = this;
		opts = opts || {};
		var meta = this.SVC_META[svcId] || { title: svcId, stopWarn: '停止 ' + svcId + ' 后相关功能将暂时不可用。' };

		var sw = this.makeSwitch({
			initial: !!opts.initial,
			prefix: opts.prefix || '',
			onLabel: '运行中',
			offLabel: '已停止',
			ariaLabel: meta.title + ' 运行状态',
			onToggle: function(wantStart, setState, btnEl) {
				if (wantStart) {
					btnEl.disabled = true;
					self.toast('正在启动 ' + meta.title + '…', 'info');
					self.call('svc-start', [ svcId ]).then(function(res) {
						btnEl.disabled = false;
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
					});
				}
				else {
					self.confirm(
						'停止 ' + meta.title + '？',
						meta.stopWarn,
						'停止 ' + meta.title,
						'danger',
						function() {
							btnEl.disabled = true;
							self.toast('正在停止 ' + meta.title + '…', 'info');
							self.call('svc-stop', [ svcId ]).then(function(res) {
								btnEl.disabled = false;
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
							});
						}
					);
				}
			}
		});

		return {
			el: sw.el,
			setRunning: sw.setChecked,
			setDisabled: sw.setDisabled
		};
	},

	/*
	 * 语义化 Toast 通知（WCAG 4.1.3 & 2.2.2）：
	 *   - 普通提示（info/ok/warning）进入 polite live region，4.5s 自动收起（悬停/聚焦暂停）
	 *   - 错误提示（danger/error）进入 alert region，保持展示直至用户手动关闭
	 */
	toast: function(msg, type) {
		var container = ensureToastRegion();
		var text = String(msg || '');
		var level = 'info';
		var iconName = 'info';
		var sticky = false;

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
			sticky = true;
		}

		// Announce via persistent live region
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
		}, [ makeSvgIcon('close', 14) ]);

		var item = E('div', { 'class': 'n1-toast ' + level }, [
			E('span', { 'class': 'n1-toast-icon', 'aria-hidden': 'true' }, [ makeSvgIcon(iconName, 16) ]),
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
				timer = window.setTimeout(dismiss, 4500);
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

	hideModal: function() {
		if (!_activeModal) return;
		var state = _activeModal;
		_activeModal = null;

		document.removeEventListener('keydown', state.onKeyDown, true);
		state.backdrop.classList.remove('is-open');
		state.backdrop.classList.add('is-closing');

		window.setTimeout(function() {
			if (state.backdrop.parentNode)
				state.backdrop.parentNode.removeChild(state.backdrop);
			if (state.prevFocus && typeof state.prevFocus.focus === 'function' && document.contains(state.prevFocus)) {
				state.prevFocus.focus();
			}
		}, 160);
	},

	/*
	 * WCAG 2.2 模态框：
	 *   - role="dialog" + aria-modal="true" + aria-labelledby
	 *   - 打开时移入焦点，Tab 焦点循环限制在对话框内
	 *   - Esc 或点击遮罩关闭，关闭后还原焦点至触发控件
	 */
	showModal: function(opts) {
		var self = this;
		opts = opts || {};
		if (_activeModal) this.hideModal();

		var prevFocus = document.activeElement;
		var titleId = this.uid('modal-title');
		var closeBtn = E('button', {
			'type': 'button',
			'class': 'n1-btn n1-btn-ghost n1-btn-icon',
			'aria-label': '关闭对话框',
			'click': function() { self.hideModal(); }
		}, [ makeSvgIcon('close', 16) ]);

		var bodyNodes = Array.isArray(opts.body)
			? opts.body
			: [ E('p', {}, String(opts.body || '')) ];

		var modalChildren = [
			E('div', { 'class': 'n1-modal-head' }, [
				E('h3', { 'id': titleId, 'class': 'n1-modal-title' }, opts.title || '操作确认'),
				closeBtn
			]),
			E('div', { 'class': 'n1-modal-body' }, bodyNodes)
		];

		if (opts.actions && opts.actions.length) {
			modalChildren.push(E('div', { 'class': 'n1-modal-foot' }, opts.actions));
		}

		var dialog = E('div', {
			'class': 'n1-modal',
			'role': 'dialog',
			'aria-modal': 'true',
			'aria-labelledby': titleId,
			'tabindex': '-1'
		}, modalChildren);

		var backdrop = E('div', { 'class': 'n1-modal-backdrop' }, [ dialog ]);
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

		document.addEventListener('keydown', onKeyDown, true);
		document.body.appendChild(backdrop);

		_activeModal = {
			backdrop: backdrop,
			dialog: dialog,
			prevFocus: prevFocus,
			onKeyDown: onKeyDown
		};

		window.requestAnimationFrame(function() {
			backdrop.classList.add('is-open');
			var initialEl = opts.initialFocus;
			if (!initialEl) {
				var focusables = getFocusable(dialog);
				initialEl = focusables.length ? focusables[focusables.length - 1] : dialog;
			}
			if (initialEl && typeof initialEl.focus === 'function')
				initialEl.focus();
		});
	},

	confirm: function(title, body, confirmLabel, btnVariant, onConfirm) {
		var self = this;
		var cls = 'n1-btn n1-btn-primary';
		if (btnVariant === 'danger' || btnVariant === 'cbi-button-reset')
			cls = 'n1-btn n1-btn-danger';

		var cancelBtn = E('button', {
			'type': 'button',
			'class': 'n1-btn',
			'click': function() { self.hideModal(); }
		}, '取消');

		var okBtn = E('button', {
			'type': 'button',
			'class': cls,
			'click': function() {
				okBtn.disabled = true;
				self.hideModal();
				if (typeof onConfirm === 'function')
					onConfirm();
			}
		}, confirmLabel || '继续');

		// For destructive actions, focus Cancel first to prevent accidental Enter confirmation
		var isDanger = (btnVariant === 'danger' || btnVariant === 'cbi-button-reset');

		this.showModal({
			title: title || '确认操作',
			body: body,
			actions: [ cancelBtn, okBtn ],
			initialFocus: isDanger ? cancelBtn : okBtn
		});
	},

	/*
	 * 只写不回显的密钥/订阅输入框组件：
	 * 永不预填真实值，仅显示已配置/未配置状态与更新时间戳；自带唯一 id 供 label[for] 关联。
	 */
	secretInput: function(opts) {
		opts = opts || {};
		var inputId = opts.id || this.uid('secret');
		var input = E('input', {
			'id': inputId,
			'type': 'password',
			'class': 'n1-input is-mono',
			'placeholder': opts.placeholder || '输入新值以更新（留空保持原值）',
			'autocomplete': 'new-password',
			'spellcheck': 'false'
		});

		var eyeIcon = E('span', { 'class': 'n1-icon', 'aria-hidden': 'true' }, [ makeSvgIcon('eye', 15) ]);
		var eyeTxt = E('span', {}, '显示');
		var toggleBtn = E('button', {
			'type': 'button',
			'class': 'n1-btn has-icon',
			'aria-pressed': 'false',
			'aria-label': '显示输入的密钥内容',
			'click': function() {
				var show = (input.type === 'password');
				input.type = show ? 'text' : 'password';
				toggleBtn.setAttribute('aria-pressed', show ? 'true' : 'false');
				toggleBtn.setAttribute('aria-label', show ? '隐藏输入的密钥内容' : '显示输入的密钥内容');
				eyeIcon.innerHTML = '';
				eyeIcon.appendChild(makeSvgIcon(show ? 'eye-off' : 'eye', 15));
				eyeTxt.textContent = show ? '隐藏' : '显示';
			}
		}, [ eyeIcon, eyeTxt ]);

		var badge = E('span', {
			'class': opts.configured ? 'n1-pill ok' : 'n1-pill warn'
		}, opts.configured ? '已配置' : '未配置');

		var meta = E('span', { 'class': 'n1-muted n1-num' },
			opts.updatedAt ? ('更新于 ' + opts.updatedAt) : '');

		var wrap = E('div', { 'class': 'n1-secret-box' }, [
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
			el: wrap,
			input: input,
			badge: badge,
			meta: meta,
			getValue: function() { return (input.value || '').trim(); },
			clear: function() {
				input.value = '';
				input.type = 'password';
				toggleBtn.setAttribute('aria-pressed', 'false');
				toggleBtn.setAttribute('aria-label', '显示输入的密钥内容');
				eyeIcon.innerHTML = '';
				eyeIcon.appendChild(makeSvgIcon('eye', 15));
				eyeTxt.textContent = '显示';
			},
			setStatus: function(configured, updatedAt) {
				badge.className = configured ? 'n1-pill ok' : 'n1-pill warn';
				badge.textContent = configured ? '已配置' : '未配置';
				meta.textContent = updatedAt ? ('更新于 ' + updatedAt) : '';
			}
		};
	},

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

	/*
	 * 全链路体检（Home Net Doctor）共享面板组件：
	 *   - Tab 1（overview.js，collapsible=true）与 Tab 6（ops.js，collapsible=false）复用
	 *   - 展示 8 项只读体检结果（绿/黄/红状态徽章、耗时、修复提示）与一键复制脱敏报告
	 */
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
		var collapsible = !!opts.collapsible;
		var lastReport = null;
		var running = false;

		var statusPill = E('span', { 'class': 'n1-pill' }, '未运行');
		var metaEl = E('span', { 'class': 'n1-muted n1-num' }, '依次探测 DNS、代理 7890、TPROXY、CF 隧道、Magpie 网关与 Tailscale（约 3–6 秒）');
		var gridEl = E('div', { 'class': 'n1-doctor-grid', 'aria-live': 'polite' });
		var runBtnIcon = makeSvgIcon('stethoscope', 15);
		var runBtnTxt = E('span', {}, '一键全链路体检');

		var copyBtn = this.copyButton(function() {
			return self.formatDoctorReportText(lastReport);
		}, {
			label: '复制脱敏报告',
			doneLabel: '已复制报告',
			toastMsg: '已复制脱敏体检报告到剪贴板'
		});
		copyBtn.disabled = true;

		var runBtn = E('button', {
			'type': 'button',
			'class': 'n1-btn n1-btn-primary n1-btn-sm has-icon',
			'click': function() { runDoctor(); }
		}, [ runBtnIcon, runBtnTxt ]);

		var headerActions = [ runBtn, copyBtn ];
		if (collapsible) {
			headerActions.push(E('button', {
				'type': 'button',
				'class': 'n1-btn n1-btn-ghost n1-btn-icon',
				'aria-label': '收起体检报告',
				'click': function() { section.style.display = 'none'; }
			}, [ makeSvgIcon('close', 15) ]));
		}

		var section = E('section', {
			'class': 'n1-section n1-doctor-panel',
			'aria-label': '全链路网络体检报告',
			'style': collapsible ? 'display:none' : ''
		}, [
			E('div', { 'class': 'n1-section-header' }, [
				E('div', {}, [
					E('h3', {}, [ makeSvgIcon('stethoscope', 17), '全链路网络体检（Home Net Doctor）' ]),
					E('div', { 'class': 'n1-doctor-summary' }, [ statusPill, metaEl ])
				]),
				E('div', { 'class': 'n1-inline-row' }, headerActions)
			]),
			gridEl
		]);

		function renderReport(report) {
			gridEl.innerHTML = '';
			if (!report || !report.ok || !Array.isArray(report.items)) {
				statusPill.className = 'n1-pill bad';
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
				statusPill.className = 'n1-pill ok';
				statusPill.textContent = (sum.ok || 0) + '/' + (sum.total || 8) + ' 全链路正常';
			}
			else if (overall === 'warn') {
				statusPill.className = 'n1-pill warn';
				statusPill.textContent = (sum.warn || 0) + ' 项警告 · ' + (sum.ok || 0) + ' 项正常';
			}
			else {
				statusPill.className = 'n1-pill bad';
				statusPill.textContent = (sum.fail || 0) + ' 项异常 · ' + (sum.warn || 0) + ' 项警告';
			}

			var tsStr = report.ts ? report.ts.replace('T', ' ').slice(0, 19) : '刚刚';
			metaEl.textContent = '完成于 ' + tsStr + ' · 总耗时 ' + (report.duration_ms || 0) + ' ms';

			report.items.forEach(function(it) {
				var st = it.status || 'fail';
				var pillCls = (st === 'ok') ? 'ok' : ((st === 'warn') ? 'warn' : 'bad');
				var pillLabel = (st === 'ok') ? '正常' : ((st === 'warn') ? '警告' : '异常');
				var pillIcon = (st === 'ok') ? 'check' : ((st === 'warn') ? 'alert' : 'error');

				var cardBody = [
					E('div', { 'class': 'n1-doctor-item-head' }, [
						E('div', { 'class': 'n1-doctor-item-title' }, [
							E('span', { 'class': 'n1-pill ' + pillCls }, [ makeSvgIcon(pillIcon, 12), pillLabel ]),
							E('strong', {}, it.title || it.id)
						]),
						E('span', { 'class': 'n1-mono n1-muted' }, (it.latency_ms || 0) + ' ms')
					]),
					E('div', { 'class': 'n1-doctor-item-detail' }, it.detail || '—')
				];

				if (it.hint) {
					cardBody.push(E('div', { 'class': 'n1-doctor-hint ' + pillCls }, [
						makeSvgIcon('info', 13),
						E('span', {}, it.hint)
					]));
				}

				gridEl.appendChild(E('article', {
					'class': 'n1-doctor-item is-' + pillCls,
					'aria-label': (it.title || it.id) + '：' + pillLabel
				}, cardBody));
			});
		}

		function runDoctor(triggerBtn) {
			if (running) return Promise.resolve(lastReport);
			running = true;
			if (collapsible) section.style.display = '';
			runBtn.disabled = true;
			if (triggerBtn && triggerBtn !== runBtn) triggerBtn.disabled = true;
			runBtnTxt.textContent = '体检中…';
			statusPill.className = 'n1-pill info';
			statusPill.textContent = '探测中…';
			metaEl.textContent = '正在执行 8 项非破坏性只读探测（DNS / 代理 / TPROXY / 隧道 / 网关 / 组网）…';
			gridEl.innerHTML = '';
			gridEl.appendChild(E('div', { 'class': 'n1-muted', 'style': 'padding:8px 2px' }, '正在逐项检测，请稍候约 3–6 秒…'));

			return self.call('doctor-run').then(function(res) {
				running = false;
				runBtn.disabled = false;
				if (triggerBtn && triggerBtn !== runBtn) triggerBtn.disabled = false;
				runBtnTxt.textContent = '重新体检';
				renderReport(res);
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
			});
		}

		if (!collapsible) {
			gridEl.appendChild(this.emptyState({
				icon: 'stethoscope',
				title: '尚未执行全链路体检',
				desc: '点击右上角「一键全链路体检」对 8 项关键网络与网关链路做只读健康检查，不重启任何服务。'
			}));
		}

		return {
			el: section,
			run: runDoctor,
			getReport: function() { return lastReport; }
		};
	}
});
