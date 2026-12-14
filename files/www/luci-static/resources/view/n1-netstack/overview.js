'use strict';
'require view';
'require fs';
'require poll';
'require ui';

/*
 * N1 旁路由总览（luci-app-n1-netstack）
 * 纯 JS 视图，零常驻内存：所有数据通过 rpcd file exec 调用
 * /usr/libexec/n1-netstack-ctl 获取（status / restart / update / logs）。
 * 兼容 OpenWrt 24.10 与 25.12 的 LuCI（client-side JS）。
 */

var CTL = '/usr/libexec/n1-netstack-ctl';

var SERVICES = [
	{ id: 'mosdns',    title: 'mosdns',    desc: 'DNS 分流与缓存' },
	{ id: 'mihomo',    title: 'mihomo',    desc: '代理内核' },
	{ id: 'n1-tproxy', title: 'n1-tproxy', desc: 'TPROXY 规则集' },
	{ id: 'tailscale', title: 'tailscale', desc: '远程组网' }
];

var LOG_KINDS = [
	{ id: 'mosdns',   title: 'mosdns 日志' },
	{ id: 'watchdog', title: 'Watchdog 日志' },
	{ id: 'update',   title: '更新日志' }
];

function fmtKb(kb) {
	kb = parseInt(kb, 10) || 0;
	return kb >= 1024 ? (kb / 1024).toFixed(1) + ' MB' : kb + ' KB';
}

function fmtAge(sec) {
	sec = parseInt(sec, 10);
	if (isNaN(sec) || sec < 0) return '未知';
	if (sec < 60) return sec + ' 秒前';
	if (sec < 3600) return Math.floor(sec / 60) + ' 分钟前';
	if (sec < 86400) return Math.floor(sec / 3600) + ' 小时前';
	return Math.floor(sec / 86400) + ' 天前';
}

return view.extend({
	data: null,
	logKind: 'mosdns',
	refs: {},

	load: function() {
		var self = this;

		poll.add(function() {
			return self.refresh();
		}, 10);

		return Promise.all([
			this.fetchStatus(),
			this.fetchLog(this.logKind)
		]);
	},

	fetchStatus: function() {
		var self = this;

		return fs.exec(CTL, [ 'status' ]).then(function(res) {
			try {
				self.data = JSON.parse((res && res.stdout) || '{}');
			}
			catch (e) {
				self.data = { error: '状态数据解析失败' };
			}
			return self.data;
		}).catch(function(err) {
			self.data = { error: (err && err.message) || '无法调用 n1-netstack-ctl' };
			return self.data;
		});
	},

	fetchLog: function(kind) {
		return fs.exec(CTL, [ 'logs', kind ]).then(function(res) {
			return (res && res.stdout) || '（暂无日志）';
		}).catch(function(err) {
			return '读取日志失败：' + ((err && err.message) || '未知错误');
		});
	},

	refresh: function() {
		var self = this;

		return this.fetchStatus().then(function() {
			self.updateCards();
			return self.updateLogs();
		});
	},

	updateCards: function() {
		var self = this;
		var data = this.data || {};

		if (data.error) {
			this.refs.error.style.display = '';
			this.refs.error.textContent = data.error;
			return;
		}
		this.refs.error.style.display = 'none';

		SERVICES.forEach(function(svc) {
			var st = (data.services && data.services[svc.id]) || {};
			var ref = self.refs[svc.id];
			if (!ref) return;

			if (st.running) {
				ref.badge.textContent = '在线';
				ref.badge.className = 'label success';
			} else {
				ref.badge.textContent = '离线';
				ref.badge.className = 'label danger';
			}

			var parts = [];
			if (st.pid) parts.push('PID ' + st.pid);
			if (st.running) parts.push('内存 ' + fmtKb(st.rss_kb));
			if (st.state) parts.push(st.state);
			ref.meta.textContent = parts.join(' · ');
		});

		var rules = data.rules || {};
		this.refs.rules.textContent = rules.last_update
			? ('规则更新于 ' + rules.last_update + '（' + fmtAge(rules.age_s) + '）')
			: '尚未找到规则文件';

		var wd = data.watchdog;
		if (wd && wd.ts) {
			this.refs.watchdog.textContent = 'Watchdog ' + wd.ts + '：mosdns ' + wd.mosdns
				+ ' / mihomo ' + wd.mihomo + ' / tproxy ' + wd['n1-tproxy'];
			this.refs.watchdog.style.display = '';
		}
		else {
			this.refs.watchdog.style.display = 'none';
		}

		this.refs.updateRunning.style.display = data.update_running ? '' : 'none';
	},

	updateLogs: function() {
		var self = this;
		var kind = this.logKind;

		return this.fetchLog(kind).then(function(text) {
			if (self.logKind === kind && self.refs.log)
				self.refs.log.textContent = text;
			return text;
		});
	},

	switchLog: function(kind) {
		var self = this;

		this.logKind = kind;
		Object.keys(this.refs.tabs || {}).forEach(function(id) {
			self.refs.tabs[id].className = (id === kind) ? 'btn cbi-button cbi-button-action' : 'btn cbi-button';
		});
		if (this.refs.log) this.refs.log.textContent = '载入中…';
		return this.updateLogs();
	},

	handleUpdate: function(ev) {
		var self = this;

		ev.target.disabled = true;
		return fs.exec(CTL, [ 'update' ]).then(function(res) {
			var msg = '已触发更新';
			try { msg = JSON.parse(res.stdout || '{}').message || msg; } catch (e) {}
			ui.addNotification(null, E('p', {}, msg), 'info');
			self.logKind = 'update';
			return self.switchLog('update');
		}).catch(function(err) {
			ui.addNotification(null, E('p', {}, '触发更新失败：' + ((err && err.message) || '未知错误')), 'danger');
		}).then(function() {
			ev.target.disabled = false;
		});
	},

	handleRestart: function(svc) {
		var self = this;

		ui.showModal('重启 ' + svc.title, [
			E('p', {}, '确认重启 ' + svc.title + '（' + svc.desc + '）？期间该服务会短暂中断。'),
			E('div', { 'class': 'right' }, [
				E('button', {
					'class': 'btn',
					'click': ui.hideModal
				}, '取消'),
				' ',
				E('button', {
					'class': 'btn cbi-button cbi-button-apply',
					'click': function() {
						ui.hideModal();
						fs.exec(CTL, [ 'restart', svc.id ]).then(function(res) {
							var msg = '重启已提交';
							try { msg = JSON.parse(res.stdout || '{}').message || msg; } catch (e) {}
							ui.addNotification(null, E('p', {}, svc.title + '：' + msg), 'info');
						}).catch(function(err) {
							ui.addNotification(null, E('p', {}, '重启失败：' + ((err && err.message) || '未知错误')), 'danger');
						}).then(function() {
							window.setTimeout(function() { self.refresh(); }, 2500);
						});
					}
				}, '确认重启')
			])
		]);
	},

	render: function() {
		var self = this;

		this.refs.tabs = {};
		this.refs.error = E('div', { 'class': 'alert-message warning', 'style': 'display:none' }, '');
		this.refs.rules = E('span', {}, '载入中…');
		this.refs.watchdog = E('div', { 'class': 'n1-wd', 'style': 'display:none' }, '');
		this.refs.updateRunning = E('span', { 'class': 'label warning', 'style': 'display:none' }, '更新进行中');
		this.refs.log = E('pre', { 'class': 'n1-log' }, '载入中…');

		var cards = E('div', { 'class': 'n1-cards' }, SERVICES.map(function(svc) {
			var badge = E('span', { 'class': 'label' }, '…');
			var meta = E('span', { 'class': 'n1-meta' }, '');

			self.refs[svc.id] = { badge: badge, meta: meta };

			return E('div', { 'class': 'n1-card' }, [
				E('div', { 'class': 'n1-card-head' }, [
					E('strong', {}, svc.title),
					' ',
					badge
				]),
				E('div', { 'class': 'n1-desc' }, svc.desc),
				meta,
				E('div', { 'class': 'n1-actions' }, [
					E('button', {
						'class': 'btn cbi-button cbi-button-action',
						'click': function() { self.handleRestart(svc); }
					}, '重启')
				])
			]);
		}));

		var tabs = E('div', { 'class': 'n1-tabs' }, LOG_KINDS.map(function(k) {
			var btn = E('button', {
				'class': 'btn cbi-button',
				'click': function() { self.switchLog(k.id); }
			}, k.title);

			self.refs.tabs[k.id] = btn;
			return btn;
		}));

		var view = E('div', { 'class': 'cbi-map' }, [
			E('style', {}, [
				'.n1-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px;margin:12px 0}',
				'.n1-card{border:1px solid rgba(127,127,127,.28);border-radius:6px;padding:10px 12px}',
				'.n1-card-head{display:flex;justify-content:space-between;align-items:center}',
				'.n1-desc{opacity:.7;font-size:90%;margin:4px 0}',
				'.n1-meta{font-family:monospace;font-size:90%;display:block;min-height:1.2em}',
				'.n1-actions{margin-top:8px}',
				'.n1-tabs{display:flex;gap:6px;flex-wrap:wrap;margin:10px 0 6px}',
				'.n1-log{max-height:22em;overflow:auto;white-space:pre-wrap;word-break:break-all;font-size:90%;padding:8px;border:1px solid rgba(127,127,127,.28);border-radius:6px}',
				'.n1-wd{font-size:90%;opacity:.85;margin:6px 0}'
			].join('')),
			E('h2', {}, 'N1 旁路由'),
			this.refs.error,
			E('div', { 'class': 'cbi-section' }, [
				E('div', { 'class': 'n1-bar' }, [
					E('button', {
						'class': 'btn cbi-button cbi-button-apply',
						'click': function(ev) { self.handleUpdate(ev); }
					}, '立即更新规则与订阅'),
					' ',
					E('button', {
						'class': 'btn cbi-button',
						'click': function() { self.refresh(); }
					}, '手动刷新'),
					' ',
					this.refs.updateRunning
				]),
				cards,
				E('p', {}, [ this.refs.rules ]),
				this.refs.watchdog
			]),
			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, '运行日志（最近 80 行，已脱敏）'),
				tabs,
				this.refs.log
			])
		]);

		this.refs.tabs[this.logKind].className = 'btn cbi-button cbi-button-action';
		return view;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
