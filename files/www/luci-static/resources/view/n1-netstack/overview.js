'use strict';
'require view';
'require poll';
'require n1-netstack.api as n1api';

/*
 * Tab 1: 总览与自启（luci-app-n1-netstack）
 * 6 大服务实时卡片（在线/PID/内存/端口/自启开关/启停重启）、系统资源条、刷新频率与快捷工具。
 */

var SERVICES = [
	{ id: 'mosdns',      title: 'mosdns',      desc: 'DNS 分流与双缓存' },
	{ id: 'mihomo',      title: 'mihomo',      desc: '代理内核与策略组' },
	{ id: 'n1-tproxy',   title: 'n1-tproxy',   desc: 'nftables 透明转发' },
	{ id: 'magpie',      title: 'magpie',      desc: '本机 AI 模型网关' },
	{ id: 'cloudflared', title: 'cloudflared', desc: 'Cloudflare 隧道' },
	{ id: 'tailscale',   title: 'tailscale',   desc: 'Tailscale 远程组网' }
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

function barClass(pct) {
	if (pct >= 85) return 'n1-bar-fill danger';
	if (pct >= 70) return 'n1-bar-fill warn';
	return 'n1-bar-fill';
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

	applyData: function() {
		var self = this;
		var data = this.data || {};

		if (!data.ok) {
			this.refs.errBox.style.display = '';
			this.refs.errBox.textContent = data.message || '状态获取失败';
			return;
		}
		this.refs.errBox.style.display = 'none';

		SERVICES.forEach(function(svc) {
			var st = (data.services && data.services[svc.id]) || {};
			var ref = self.refs.cards[svc.id];
			if (!ref) return;

			ref.badge.textContent = st.running ? '在线' : '离线';
			ref.badge.className = st.running ? 'label success' : 'label danger';

			var metaParts = [];
			if (st.pid) metaParts.push('PID ' + st.pid);
			if (st.running && st.rss_kb > 0) metaParts.push('内存 ' + n1api.fmtKb(st.rss_kb));
			if (st.detail) metaParts.push(st.detail);
			ref.meta.textContent = metaParts.length ? metaParts.join(' · ') : (st.running ? '运行中' : '未运行');

			var ports = Array.isArray(st.ports) ? st.ports : [];
			ref.ports.textContent = ports.length ? ('监听端口：' + ports.join(', ')) : '监听端口：—';

			ref.enableChk.checked = !!st.enabled;
			ref.enableLbl.textContent = st.enabled ? '开机自启：开' : '开机自启：关';
		});

		var sys = data.system || {};
		var memPct = parseInt(sys.mem_pct, 10) || 0;
		var stPct = parseInt(sys.storage_pct, 10) || 0;

		this.refs.memText.textContent = n1api.fmtKb(sys.mem_used_kb) + ' / ' + n1api.fmtKb(sys.mem_total_kb) + ' (' + memPct + '%)';
		this.refs.memBar.style.width = Math.min(100, Math.max(0, memPct)) + '%';
		this.refs.memBar.className = barClass(memPct);

		this.refs.stText.textContent = n1api.fmtKb(sys.storage_used_kb) + ' / ' + n1api.fmtKb(sys.storage_total_kb) + ' (' + stPct + '%)';
		this.refs.stBar.style.width = Math.min(100, Math.max(0, stPct)) + '%';
		this.refs.stBar.className = barClass(stPct);

		this.refs.sysMeta.textContent = 'OpenWrt ' + (data.openwrt || '—')
			+ ' · 运行时长 ' + n1api.fmtUptime(sys.uptime_s)
			+ (sys.load ? (' · 负载 ' + sys.load) : '');

		var rules = data.rules || {};
		this.refs.rulesInfo.textContent = rules.last_update
			? ('规则最近更新：' + rules.last_update + '（' + n1api.fmtAge(rules.age_s) + '）')
			: '尚未检测到规则文件';

		this.refs.updBadge.style.display = data.update_running ? '' : 'none';

		var wd = data.watchdog;
		if (wd && wd.ts) {
			this.refs.wdInfo.textContent = 'Watchdog 最近巡检（' + wd.ts + '）：mosdns=' + wd.mosdns
				+ ' / mihomo=' + wd.mihomo + ' / n1-tproxy=' + wd['n1-tproxy'];
		}
		else {
			this.refs.wdInfo.textContent = 'Watchdog：暂无巡检记录';
		}
	},

	handleSvcAction: function(svc, action, label) {
		var self = this;
		var warnText = '确认对 ' + svc.title + '（' + svc.desc + '）执行「' + label + '」？';
		if (action === 'stop' || action === 'restart')
			warnText += '期间相关网络或网关服务可能短暂中断。';

		n1api.confirm(label + ' ' + svc.title, warnText, '确认' + label,
			action === 'stop' ? 'cbi-button-reset' : 'cbi-button-apply',
			function() {
				n1api.call('service-action', [ svc.id, action ]).then(function(res) {
					n1api.toast(svc.title + ' ' + label + '：' + (res.message || (res.ok ? '成功' : '失败')),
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
		this.refs.speedResult.textContent = '正在经 127.0.0.1:7890 探测 Google 204…';
		n1api.call('speedtest').then(function(res) {
			if (res.ok) {
				self.refs.speedResult.innerHTML = '';
				self.refs.speedResult.appendChild(E('span', { 'class': 'label success' }, 'HTTP ' + res.http_code));
				self.refs.speedResult.appendChild(document.createTextNode(' 延迟 ' + res.latency_ms + ' ms（经 7890）'));
			}
			else {
				self.refs.speedResult.innerHTML = '';
				self.refs.speedResult.appendChild(E('span', { 'class': 'label danger' }, '失败'));
				self.refs.speedResult.appendChild(document.createTextNode(' ' + (res.message || '探测异常')));
			}
		}).then(function() {
			ev.target.disabled = false;
		});
	},

	render: function(initialData) {
		var self = this;
		this.data = initialData || {};
		this.refs = { cards: {} };

		this.refs.errBox = E('div', { 'class': 'alert-message warning', 'style': 'display:none' }, '');
		this.refs.updBadge = E('span', { 'class': 'label warning', 'style': 'display:none' }, '规则更新运行中');
		this.refs.speedResult = E('span', { 'class': 'n1-muted' }, '');
		this.refs.memText = E('span', { 'class': 'n1-mono' }, '—');
		this.refs.memBar = E('div', { 'class': 'n1-bar-fill', 'style': 'width:0%' });
		this.refs.stText = E('span', { 'class': 'n1-mono' }, '—');
		this.refs.stBar = E('div', { 'class': 'n1-bar-fill', 'style': 'width:0%' });
		this.refs.sysMeta = E('div', { 'class': 'n1-muted' }, '载入中…');
		this.refs.rulesInfo = E('div', { 'class': 'n1-muted' }, '');
		this.refs.wdInfo = E('div', { 'class': 'n1-muted' }, '');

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

		var cardsEl = E('div', { 'class': 'n1-grid' }, SERVICES.map(function(svc) {
			var badge = E('span', { 'class': 'label' }, '…');
			var meta = E('div', { 'class': 'n1-mono', 'style': 'margin:4px 0' }, '—');
			var ports = E('div', { 'class': 'n1-muted n1-mono' }, '监听端口：—');
			var enableChk = E('input', {
				'type': 'checkbox',
				'change': function() { self.handleAutostartToggle(svc, enableChk); }
			});
			var enableLbl = E('span', { 'class': 'n1-muted' }, '开机自启');

			self.refs.cards[svc.id] = {
				badge: badge,
				meta: meta,
				ports: ports,
				enableChk: enableChk,
				enableLbl: enableLbl
			};

			return E('div', { 'class': 'n1-card' }, [
				E('div', { 'class': 'n1-card-head' }, [
					E('span', { 'class': 'n1-title' }, svc.title),
					badge
				]),
				E('div', { 'class': 'n1-muted' }, svc.desc),
				meta,
				ports,
				E('div', { 'style': 'margin-top:8px' }, [
					E('label', { 'class': 'n1-switch' }, [ enableChk, enableLbl ])
				]),
				E('div', { 'class': 'n1-actions' }, [
					E('button', {
						'class': 'btn cbi-button cbi-button-positive',
						'click': function() { self.handleSvcAction(svc, 'start', '启动'); }
					}, '启动'),
					E('button', {
						'class': 'btn cbi-button cbi-button-action',
						'click': function() { self.handleSvcAction(svc, 'restart', '重启'); }
					}, '重启'),
					E('button', {
						'class': 'btn cbi-button cbi-button-reset',
						'click': function() { self.handleSvcAction(svc, 'stop', '停止'); }
					}, '停止')
				])
			]);
		}));

		var resEl = E('div', { 'class': 'n1-grid-2' }, [
			E('div', { 'class': 'n1-card' }, [
				E('div', { 'class': 'n1-card-head' }, [
					E('strong', {}, '系统内存'),
					this.refs.memText
				]),
				E('div', { 'class': 'n1-bar-track' }, [ this.refs.memBar ])
			]),
			E('div', { 'class': 'n1-card' }, [
				E('div', { 'class': 'n1-card-head' }, [
					E('strong', {}, '持久化分区 (/mnt/mmcblk2p4)'),
					this.refs.stText
				]),
				E('div', { 'class': 'n1-bar-track' }, [ this.refs.stBar ])
			])
		]);

		var node = E('div', { 'class': 'cbi-map' }, [
			n1api.baseStyle(),
			E('h2', {}, 'N1 旁路由 — 总览与自启'),
			this.refs.errBox,
			E('div', { 'class': 'cbi-section' }, [
				E('div', { 'class': 'n1-toolbar' }, [
					E('button', {
						'class': 'btn cbi-button cbi-button-apply',
						'click': function(ev) { self.handleUpdate(ev); }
					}, '立即更新规则与订阅'),
					E('button', {
						'class': 'btn cbi-button cbi-button-action',
						'click': function(ev) { self.handleWatchdogRun(ev); }
					}, '立即跑 Watchdog 自检'),
					E('button', {
						'class': 'btn cbi-button',
						'click': function(ev) { self.handleSpeedtest(ev); }
					}, '一键 7890 Google 204 测速'),
					E('button', {
						'class': 'btn cbi-button',
						'click': function() { self.refresh(); }
					}, '手动刷新'),
					refreshSelect,
					this.refs.updBadge
				]),
				E('div', { 'style': 'margin:4px 0 8px' }, [ this.refs.speedResult ]),
				resEl,
				E('div', { 'style': 'display:flex;flex-direction:column;gap:4px;margin:6px 0 10px' }, [
					this.refs.sysMeta,
					this.refs.rulesInfo,
					this.refs.wdInfo
				]),
				cardsEl
			])
		]);

		this.applyData();
		this.setupPoll(this.refreshSec);
		return node;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
