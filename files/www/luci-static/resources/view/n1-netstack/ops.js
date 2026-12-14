'use strict';
'require view';
'require n1-netstack.api as n1api';

/*
 * Tab 6: 运维与日志（Watchdog / Cron / 多源脱敏日志 / 一键脱敏配置快照）
 */

var WD_SERVICES = [
	{ id: 'mosdns',      label: 'mosdns' },
	{ id: 'mihomo',      label: 'mihomo' },
	{ id: 'n1-tproxy',   label: 'n1-tproxy' },
	{ id: 'magpie',      label: 'magpie' },
	{ id: 'cloudflared', label: 'cloudflared' }
];

var LOG_SOURCES = [
	{ id: 'mosdns',        label: 'mosdns' },
	{ id: 'mihomo',        label: 'mihomo' },
	{ id: 'watchdog',      label: 'watchdog' },
	{ id: 'update-rules',  label: 'update-rules' },
	{ id: 'update-magpie', label: 'update-magpie' },
	{ id: 'magpie',        label: 'magpie' },
	{ id: 'cloudflared',   label: 'cloudflared' }
];

var DOW_OPTIONS = [
	{ val: '*', label: '每天' },
	{ val: '0', label: '每周日' },
	{ val: '1', label: '每周一' },
	{ val: '2', label: '每周二' },
	{ val: '3', label: '每周三' },
	{ val: '4', label: '每周四' },
	{ val: '5', label: '每周五' },
	{ val: '6', label: '每周六' }
];

function makeDowSelect() {
	return E('select', { 'class': 'cbi-input-select', 'style': 'width:auto' }, DOW_OPTIONS.map(function(o) {
		return E('option', { 'value': o.val }, o.label);
	}));
}

function downloadBase64(filename, b64) {
	var raw = window.atob(b64);
	var arr = new Uint8Array(raw.length);
	for (var i = 0; i < raw.length; i++)
		arr[i] = raw.charCodeAt(i);
	var blob = new Blob([ arr ], { type: 'application/gzip' });
	var url = window.URL.createObjectURL(blob);
	var a = document.createElement('a');
	a.href = url;
	a.download = filename || 'n1-config-snapshot.tar.gz';
	document.body.appendChild(a);
	a.click();
	window.setTimeout(function() {
		document.body.removeChild(a);
		window.URL.revokeObjectURL(url);
	}, 1000);
}

return view.extend({
	data: null,
	logKind: 'watchdog',
	refs: {},

	load: function() {
		return Promise.all([
			n1api.call('ops-info'),
			n1api.call('logs', [ this.logKind, '100', '' ])
		]);
	},

	reloadInfo: function() {
		var self = this;
		return n1api.call('ops-info').then(function(d) {
			self.data = d;
			self.populate();
			return d;
		});
	},

	populate: function() {
		var self = this;
		var d = this.data || {};
		if (!d.ok) {
			n1api.toast('读取运维信息失败：' + (d.message || '未知错误'), 'danger');
			return;
		}

		var wd = d.watchdog || {};
		this.refs.wdEnabled.checked = wd.enabled !== false;
		this.refs.wdInterval.value = wd.interval_min || 2;
		this.refs.wdFail.value = wd.fail_threshold || 2;
		this.refs.wdCoolWin.value = wd.cooldown_window || 600;
		this.refs.wdCoolMax.value = wd.cooldown_max || 2;
		this.refs.wdDnsDom.value = wd.dns_test_domain || 'www.baidu.com';

		var activeSvcs = Array.isArray(wd.services) ? wd.services : [ 'mosdns', 'mihomo', 'n1-tproxy' ];
		WD_SERVICES.forEach(function(s) {
			if (self.refs.wdSvcs[s.id])
				self.refs.wdSvcs[s.id].checked = (activeSvcs.indexOf(s.id) !== -1);
		});

		var last = d.watchdog_last;
		this.refs.wdLast.textContent = (last && last.ts)
			? ('最近巡检（' + last.ts + '）：mosdns=' + last.mosdns + ' / mihomo=' + last.mihomo + ' / n1-tproxy=' + last['n1-tproxy'])
			: '最近巡检：暂无记录';

		var cr = d.cron || {};
		var r = cr.rules || {};
		this.refs.crRulesEn.checked = r.enabled !== false;
		this.refs.crRulesDow.value = String(r.dow !== undefined ? r.dow : '0');
		this.refs.crRulesHr.value = (r.hour !== undefined ? r.hour : 4);
		this.refs.crRulesMin.value = (r.minute !== undefined ? r.minute : 30);

		var m = cr.magpie || {};
		this.refs.crMagpieEn.checked = m.enabled !== false;
		this.refs.crMagpieDow.value = String(m.dow !== undefined ? m.dow : '0');
		this.refs.crMagpieHr.value = (m.hour !== undefined ? m.hour : 5);
		this.refs.crMagpieMin.value = (m.minute !== undefined ? m.minute : 0);

		var snap = d.snapshot || {};
		if (snap.exists) {
			this.refs.snapMeta.textContent = '已有快照：' + snap.path
				+ ' · 大小 ' + n1api.fmtBytes(snap.size_bytes)
				+ ' · 生成时间 ' + (snap.mtime || '—');
			this.refs.snapDlBtn.disabled = false;
		}
		else {
			this.refs.snapMeta.textContent = '尚未生成快照（将打包 /mnt/mmcblk2p4 关键配置并排除所有二进制与密钥文件）。';
			this.refs.snapDlBtn.disabled = true;
		}
	},

	loadLogs: function() {
		var self = this;
		var kind = this.logKind;
		var lines = this.refs.logLines ? this.refs.logLines.value : '100';
		var filter = this.refs.logFilter ? (this.refs.logFilter.value || '').trim() : '';

		Object.keys(this.refs.logTabs || {}).forEach(function(id) {
			self.refs.logTabs[id].className = (id === kind) ? 'btn cbi-button cbi-button-action' : 'btn cbi-button';
		});

		this.refs.logPre.textContent = '载入中…';
		return n1api.call('logs', [ kind, String(lines), filter ]).then(function(res) {
			if (!res.ok) {
				self.refs.logPre.textContent = '读取日志失败：' + (res.message || '未知错误');
				return;
			}
			self.refs.logPre.textContent = (res.content && res.content.length) ? res.content : '（暂无匹配日志）';
		});
	},

	handleSaveWatchdog: function(ev) {
		var self = this;
		var svcs = [];
		WD_SERVICES.forEach(function(s) {
			if (self.refs.wdSvcs[s.id] && self.refs.wdSvcs[s.id].checked)
				svcs.push(s.id);
		});
		var payload = {
			enabled: !!this.refs.wdEnabled.checked,
			interval_min: parseInt(this.refs.wdInterval.value, 10) || 2,
			fail_threshold: parseInt(this.refs.wdFail.value, 10) || 2,
			cooldown_window: parseInt(this.refs.wdCoolWin.value, 10) || 600,
			cooldown_max: parseInt(this.refs.wdCoolMax.value, 10) || 2,
			dns_test_domain: (this.refs.wdDnsDom.value || 'www.baidu.com').trim(),
			services: svcs
		};
		ev.target.disabled = true;
		n1api.callJson('ops-save-watchdog', payload).then(function(res) {
			ev.target.disabled = false;
			n1api.toast(res.message || (res.ok ? '已保存' : '失败'), res.ok ? 'info' : 'danger');
			if (res.ok) return self.reloadInfo();
		});
	},

	handleWatchdogDry: function(ev) {
		var self = this;
		ev.target.disabled = true;
		this.refs.dryOut.style.display = '';
		this.refs.dryOut.textContent = '正在执行 watchdog.sh --dry-run（只探活不重启）…';
		n1api.call('ops-watchdog-dry').then(function(res) {
			ev.target.disabled = false;
			var st = res.state || {};
			var header = '演练结果：' + (res.message || '') + ' (exit ' + res.exit_code + ')'
				+ (st.ts ? ('\n状态：mosdns=' + st.mosdns + ', mihomo=' + st.mihomo + ', n1-tproxy=' + st['n1-tproxy'] + ' @ ' + st.ts) : '');
			self.refs.dryOut.textContent = header + (res.log_tail ? ('\n\n--- 最近日志 ---\n' + res.log_tail) : '');
			n1api.toast(res.message || '演练完成', res.ok ? 'info' : 'warning');
		});
	},

	handleSaveCron: function(ev) {
		var self = this;
		var payload = {
			rules: {
				enabled: !!this.refs.crRulesEn.checked,
				dow: this.refs.crRulesDow.value,
				hour: parseInt(this.refs.crRulesHr.value, 10) || 0,
				minute: parseInt(this.refs.crRulesMin.value, 10) || 0
			},
			magpie: {
				enabled: !!this.refs.crMagpieEn.checked,
				dow: this.refs.crMagpieDow.value,
				hour: parseInt(this.refs.crMagpieHr.value, 10) || 0,
				minute: parseInt(this.refs.crMagpieMin.value, 10) || 0
			}
		};
		ev.target.disabled = true;
		n1api.callJson('ops-save-cron', payload).then(function(res) {
			ev.target.disabled = false;
			n1api.toast(res.message || (res.ok ? '已保存' : '失败'), res.ok ? 'info' : 'danger');
			if (res.ok) return self.reloadInfo();
		});
	},

	handleRunCron: function(target, ev) {
		var self = this;
		ev.target.disabled = true;
		n1api.call('ops-run-cron', [ target ]).then(function(res) {
			ev.target.disabled = false;
			n1api.toast(res.message || '已触发任务', res.ok ? 'info' : 'warning');
			if (res.ok) {
				self.logKind = (target === 'rules') ? 'update-rules' : 'update-magpie';
				window.setTimeout(function() { self.loadLogs(); }, 1200);
			}
		});
	},

	handleSnapshot: function(ev) {
		var self = this;
		ev.target.disabled = true;
		n1api.call('ops-snapshot').then(function(res) {
			ev.target.disabled = false;
			n1api.toast(res.message || (res.ok ? '快照已生成' : '生成失败'), res.ok ? 'info' : 'danger');
			if (res.ok && Array.isArray(res.files)) {
				self.refs.snapFiles.style.display = '';
				self.refs.snapFiles.textContent = '已打包文件（共 ' + res.files.length + ' 项，零密钥/零二进制）：\n' + res.files.join('\n');
			}
			return self.reloadInfo();
		});
	},

	handleSnapshotDownload: function(ev) {
		ev.target.disabled = true;
		n1api.call('ops-snapshot-download').then(function(res) {
			ev.target.disabled = false;
			if (!res.ok || !res.base64) {
				n1api.toast(res.message || '下载快照失败', 'danger');
				return;
			}
			downloadBase64(res.filename, res.base64);
			n1api.toast('已触发浏览器下载：' + res.filename, 'info');
		});
	},

	render: function(initial) {
		var self = this;
		this.data = (initial && initial[0]) || {};
		var initLog = (initial && initial[1]) || {};
		this.refs = { wdSvcs: {}, logTabs: {} };

		this.refs.wdEnabled = E('input', { 'type': 'checkbox' });
		this.refs.wdInterval = E('input', { 'type': 'number', 'class': 'cbi-input-text', 'min': '1', 'max': '60' });
		this.refs.wdFail = E('input', { 'type': 'number', 'class': 'cbi-input-text', 'min': '1', 'max': '10' });
		this.refs.wdCoolWin = E('input', { 'type': 'number', 'class': 'cbi-input-text', 'min': '60', 'max': '86400' });
		this.refs.wdCoolMax = E('input', { 'type': 'number', 'class': 'cbi-input-text', 'min': '1', 'max': '20' });
		this.refs.wdDnsDom = E('input', { 'type': 'text', 'class': 'cbi-input-text' });
		this.refs.wdLast = E('div', { 'class': 'n1-muted n1-mono', 'style': 'margin-bottom:8px' }, '');
		this.refs.dryOut = E('pre', { 'class': 'n1-log', 'style': 'display:none;max-height:14em;margin-top:8px' }, '');

		var svcChecks = E('div', { 'class': 'n1-inline-row' }, WD_SERVICES.map(function(s) {
			var chk = E('input', { 'type': 'checkbox' });
			self.refs.wdSvcs[s.id] = chk;
			return E('label', { 'class': 'n1-switch', 'style': 'margin-right:12px' }, [ chk, E('span', {}, s.label) ]);
		}));

		this.refs.crRulesEn = E('input', { 'type': 'checkbox' });
		this.refs.crRulesDow = makeDowSelect();
		this.refs.crRulesHr = E('input', { 'type': 'number', 'class': 'cbi-input-text', 'min': '0', 'max': '23', 'style': 'width:70px' });
		this.refs.crRulesMin = E('input', { 'type': 'number', 'class': 'cbi-input-text', 'min': '0', 'max': '59', 'style': 'width:70px' });

		this.refs.crMagpieEn = E('input', { 'type': 'checkbox' });
		this.refs.crMagpieDow = makeDowSelect();
		this.refs.crMagpieHr = E('input', { 'type': 'number', 'class': 'cbi-input-text', 'min': '0', 'max': '23', 'style': 'width:70px' });
		this.refs.crMagpieMin = E('input', { 'type': 'number', 'class': 'cbi-input-text', 'min': '0', 'max': '59', 'style': 'width:70px' });

		var logTabBar = E('div', { 'class': 'n1-pill-list' }, LOG_SOURCES.map(function(src) {
			var btn = E('button', {
				'type': 'button',
				'class': (src.id === self.logKind) ? 'btn cbi-button cbi-button-action' : 'btn cbi-button',
				'click': function() {
					self.logKind = src.id;
					self.loadLogs();
				}
			}, src.label);
			self.refs.logTabs[src.id] = btn;
			return btn;
		}));

		this.refs.logLines = E('select', {
			'class': 'cbi-input-select',
			'style': 'width:auto',
			'change': function() { self.loadLogs(); }
		}, [
			E('option', { 'value': '100', 'selected': 'selected' }, '最近 100 行'),
			E('option', { 'value': '200' }, '最近 200 行'),
			E('option', { 'value': '500' }, '最近 500 行')
		]);
		this.refs.logFilter = E('input', {
			'type': 'text',
			'class': 'cbi-input-text',
			'placeholder': '关键字过滤（不区分大小写）',
			'style': 'min-width:200px'
		});
		this.refs.logPre = E('pre', { 'class': 'n1-log' },
			(initLog.ok && initLog.content) ? initLog.content : '（暂无日志）');

		this.refs.snapMeta = E('div', { 'class': 'n1-muted n1-mono', 'style': 'margin-bottom:8px' }, '');
		this.refs.snapFiles = E('pre', { 'class': 'n1-log', 'style': 'display:none;max-height:12em;margin-top:8px' }, '');
		this.refs.snapDlBtn = E('button', {
			'class': 'btn cbi-button cbi-button-action',
			'click': function(ev) { self.handleSnapshotDownload(ev); }
		}, '下载快照 (.tar.gz)');

		var node = E('div', { 'class': 'cbi-map' }, [
			n1api.baseStyle(),
			E('h2', {}, '运维与日志（Watchdog / Cron / 日志 / 快照）'),

			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, 'Watchdog 守护自愈参数'),
				this.refs.wdLast,
				E('div', { 'class': 'n1-form-row' }, [
					E('label', {}, 'Watchdog 总开关'),
					E('label', { 'class': 'n1-switch' }, [ this.refs.wdEnabled, E('span', {}, '启用定时探活与故障自愈') ])
				]),
				E('div', { 'class': 'n1-form-row' }, [ E('label', {}, '探活间隔（分钟，1~60）'), this.refs.wdInterval ]),
				E('div', { 'class': 'n1-form-row' }, [ E('label', {}, '连续失败阈值（次）'), this.refs.wdFail ]),
				E('div', { 'class': 'n1-form-row' }, [ E('label', {}, '冷却窗口（秒）'), this.refs.wdCoolWin ]),
				E('div', { 'class': 'n1-form-row' }, [ E('label', {}, '冷却窗口内最大重启数'), this.refs.wdCoolMax ]),
				E('div', { 'class': 'n1-form-row' }, [ E('label', {}, 'DNS 探活测试域名'), this.refs.wdDnsDom ]),
				E('div', { 'class': 'n1-form-row' }, [ E('label', {}, '监控服务列表'), svcChecks ]),
				E('div', { 'class': 'n1-actions' }, [
					E('button', {
						'class': 'btn cbi-button cbi-button-apply',
						'click': function(ev) { self.handleSaveWatchdog(ev); }
					}, '保存 Watchdog 参数'),
					E('button', {
						'class': 'btn cbi-button cbi-button-action',
						'click': function(ev) { self.handleWatchdogDry(ev); }
					}, '一键 --dry-run 演练')
				]),
				this.refs.dryOut
			]),

			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, '定时任务可视化编辑（/etc/crontabs/root）'),
				E('div', { 'class': 'n1-card', 'style': 'margin-bottom:10px' }, [
					E('div', { 'class': 'n1-inline-row' }, [
						E('label', { 'class': 'n1-switch', 'style': 'min-width:160px' }, [
							this.refs.crRulesEn, E('strong', {}, '规则与订阅自动更新')
						]),
						this.refs.crRulesDow,
						E('span', {}, '时'), this.refs.crRulesHr,
						E('span', {}, '分'), this.refs.crRulesMin,
						E('button', {
							'class': 'btn cbi-button',
							'click': function(ev) { self.handleRunCron('rules', ev); }
						}, '立即手工运行')
					])
				]),
				E('div', { 'class': 'n1-card', 'style': 'margin-bottom:10px' }, [
					E('div', { 'class': 'n1-inline-row' }, [
						E('label', { 'class': 'n1-switch', 'style': 'min-width:160px' }, [
							this.refs.crMagpieEn, E('strong', {}, 'Magpie 自动更新')
						]),
						this.refs.crMagpieDow,
						E('span', {}, '时'), this.refs.crMagpieHr,
						E('span', {}, '分'), this.refs.crMagpieMin,
						E('button', {
							'class': 'btn cbi-button',
							'click': function(ev) { self.handleRunCron('magpie', ev); }
						}, '立即手工运行')
					])
				]),
				E('div', { 'class': 'n1-actions' }, [
					E('button', {
						'class': 'btn cbi-button cbi-button-apply',
						'click': function(ev) { self.handleSaveCron(ev); }
					}, '保存定时任务并重载 cron')
				])
			]),

			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, '多源脱敏日志查看器'),
				logTabBar,
				E('div', { 'class': 'n1-toolbar' }, [
					this.refs.logLines,
					this.refs.logFilter,
					E('button', {
						'class': 'btn cbi-button cbi-button-action',
						'click': function() { self.loadLogs(); }
					}, '筛选 / 刷新')
				]),
				this.refs.logPre
			]),

			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, '一键脱敏配置快照'),
				this.refs.snapMeta,
				E('div', { 'class': 'n1-actions' }, [
					E('button', {
						'class': 'btn cbi-button cbi-button-apply',
						'click': function(ev) { self.handleSnapshot(ev); }
					}, '生成配置快照 (/tmp/n1-config-snapshot.tar.gz)'),
					this.refs.snapDlBtn
				]),
				this.refs.snapFiles
			])
		]);

		this.populate();
		return node;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
