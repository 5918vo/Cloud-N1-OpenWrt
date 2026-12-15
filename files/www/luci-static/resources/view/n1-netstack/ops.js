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

function makeDowSelect(ariaLabel) {
	return E('select', {
		'class': 'n1-select n1-select-auto',
		'aria-label': ariaLabel
	}, DOW_OPTIONS.map(function(o) {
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

	reloadInfo: function(showSpin) {
		var self = this;
		var iconEl = this.refs.refreshIcon;
		if (showSpin && iconEl) iconEl.classList.add('n1-spin');
		return n1api.call('ops-info').then(function(d) {
			if (iconEl) iconEl.classList.remove('n1-spin');
			self.data = d;
			self.populate();
			return d;
		});
	},

	populate: function() {
		var self = this;
		var d = this.data || {};
		if (!d.ok) {
			n1api.toast('无法加载运维配置：' + (d.message || '请稍后重试'), 'danger');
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
			? ('最近巡检（' + last.ts + '）：mosdns=' + last.mosdns + ' · mihomo=' + last.mihomo + ' · n1-tproxy=' + last['n1-tproxy'])
			: '最近巡检：暂无记录（点击下方「运行 --dry-run 演练」可立即验证探活链路）';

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
				+ ' · 生成于 ' + (snap.mtime || '—');
			this.refs.snapDlBtn.disabled = false;
		}
		else {
			this.refs.snapMeta.textContent = '尚未生成快照。将打包 /mnt/mmcblk2p4 关键配置，自动排除二进制与全部密钥文件。';
			this.refs.snapDlBtn.disabled = true;
		}
	},

	loadLogs: function() {
		var self = this;
		var kind = this.logKind;
		var lines = this.refs.logLines ? this.refs.logLines.value : '100';
		var filter = this.refs.logFilter ? (this.refs.logFilter.value || '').trim() : '';

		Object.keys(this.refs.logTabs || {}).forEach(function(id) {
			var active = (id === kind);
			self.refs.logTabs[id].className = 'n1-seg-btn' + (active ? ' is-active' : '');
			self.refs.logTabs[id].setAttribute('aria-pressed', active ? 'true' : 'false');
		});

		if (this.refs.logClearBtn)
			this.refs.logClearBtn.style.display = filter ? '' : 'none';

		this.refs.logPre.textContent = '正在读取 ' + kind + ' 日志…';
		return n1api.call('logs', [ kind, String(lines), filter ]).then(function(res) {
			if (!res.ok) {
				self.refs.logPre.textContent = '读取日志失败：' + (res.message || '请稍后重试');
				return;
			}
			if (res.content && res.content.length) {
				self.refs.logPre.textContent = res.content;
			}
			else if (filter) {
				self.refs.logPre.textContent = '在 ' + kind + ' 日志中未找到包含「' + filter + '」的记录。请清空关键字或增加显示行数后重试。';
			}
			else {
				self.refs.logPre.textContent = '当前 ' + kind + ' 暂无日志记录。';
			}
		});
	},

	handleSaveWatchdog: function(ev) {
		var self = this;
		var btn = ev.currentTarget;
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
		btn.disabled = true;
		n1api.callJson('ops-save-watchdog', payload).then(function(res) {
			btn.disabled = false;
			n1api.toast(res.message || (res.ok ? 'Watchdog 参数已保存' : '保存失败，请检查数值范围'), res.ok ? 'ok' : 'danger');
			if (res.ok) return self.reloadInfo(false);
		});
	},

	handleWatchdogDry: function(ev) {
		var self = this;
		var btn = ev.currentTarget;
		btn.disabled = true;
		this.refs.dryOut.style.display = '';
		this.refs.dryOut.textContent = '正在执行 watchdog.sh --dry-run（仅探活不重启）…';
		n1api.call('ops-watchdog-dry').then(function(res) {
			btn.disabled = false;
			var st = res.state || {};
			var header = '演练结果：' + (res.message || '') + ' (exit ' + res.exit_code + ')'
				+ (st.ts ? ('\n探活快照：mosdns=' + st.mosdns + ', mihomo=' + st.mihomo + ', n1-tproxy=' + st['n1-tproxy'] + ' @ ' + st.ts) : '');
			self.refs.dryOut.textContent = header + (res.log_tail ? ('\n\n--- 最近日志 ---\n' + res.log_tail) : '');
			n1api.toast(res.message || 'Watchdog 演练完成', res.ok ? 'ok' : 'warning');
		});
	},

	handleSaveCron: function(ev) {
		var self = this;
		var btn = ev.currentTarget;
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
		btn.disabled = true;
		n1api.callJson('ops-save-cron', payload).then(function(res) {
			btn.disabled = false;
			n1api.toast(res.message || (res.ok ? '定时任务已保存并重载 cron' : '保存失败，请检查时间范围'), res.ok ? 'ok' : 'danger');
			if (res.ok) return self.reloadInfo(false);
		});
	},

	handleRunCron: function(target, ev) {
		var self = this;
		var btn = ev.currentTarget;
		btn.disabled = true;
		n1api.call('ops-run-cron', [ target ]).then(function(res) {
			btn.disabled = false;
			n1api.toast(res.message || '已触发后台任务', res.ok ? 'ok' : 'warning');
			if (res.ok) {
				self.logKind = (target === 'rules') ? 'update-rules' : 'update-magpie';
				window.setTimeout(function() { self.loadLogs(); }, 1200);
			}
		});
	},

	handleSnapshot: function(ev) {
		var self = this;
		var btn = ev.currentTarget;
		btn.disabled = true;
		n1api.call('ops-snapshot').then(function(res) {
			btn.disabled = false;
			n1api.toast(res.message || (res.ok ? '脱敏快照已生成' : '生成快照失败，请检查 /tmp 空间'), res.ok ? 'ok' : 'danger');
			if (res.ok && Array.isArray(res.files)) {
				self.refs.snapFiles.style.display = '';
				self.refs.snapFiles.textContent = '已打包文件（共 ' + res.files.length + ' 项，零密钥 / 零二进制）：\n' + res.files.join('\n');
			}
			return self.reloadInfo(false);
		});
	},

	handleSnapshotDownload: function(ev) {
		var btn = ev.currentTarget;
		btn.disabled = true;
		n1api.call('ops-snapshot-download').then(function(res) {
			btn.disabled = false;
			if (!res.ok || !res.base64) {
				n1api.toast(res.message || '下载快照失败，请先重新生成快照', 'danger');
				return;
			}
			downloadBase64(res.filename, res.base64);
			n1api.toast('已开始下载：' + res.filename, 'ok');
		});
	},

	render: function(initial) {
		var self = this;
		this.data = (initial && initial[0]) || {};
		var initLog = (initial && initial[1]) || {};
		this.refs = { wdSvcs: {}, logTabs: {} };

		var ids = {
			wdInt: n1api.uid('ops-wdint'),
			wdFail: n1api.uid('ops-wdfail'),
			wdCwin: n1api.uid('ops-wdcwin'),
			wdCmax: n1api.uid('ops-wdcmax'),
			wdDom: n1api.uid('ops-wddom'),
			logLines: n1api.uid('ops-loglines'),
			logFilter: n1api.uid('ops-logfilter')
		};

		this.refs.refreshIcon = n1api.icon('refresh', 15);
		this.refs.doctorPanel = n1api.createDoctorPanel({ collapsible: false });
		this.refs.wdEnabled = E('input', { 'type': 'checkbox' });
		this.refs.wdInterval = E('input', { 'id': ids.wdInt, 'type': 'number', 'class': 'n1-input is-mono n1-input-sm', 'min': '1', 'max': '60' });
		this.refs.wdFail = E('input', { 'id': ids.wdFail, 'type': 'number', 'class': 'n1-input is-mono n1-input-sm', 'min': '1', 'max': '10' });
		this.refs.wdCoolWin = E('input', { 'id': ids.wdCwin, 'type': 'number', 'class': 'n1-input is-mono n1-input-sm', 'min': '60', 'max': '86400' });
		this.refs.wdCoolMax = E('input', { 'id': ids.wdCmax, 'type': 'number', 'class': 'n1-input is-mono n1-input-sm', 'min': '1', 'max': '20' });
		this.refs.wdDnsDom = E('input', { 'id': ids.wdDom, 'type': 'text', 'class': 'n1-input is-mono n1-input-md', 'placeholder': 'www.baidu.com' });
		this.refs.wdLast = E('div', { 'class': 'n1-subcard n1-mono n1-text-secondary' }, '');
		this.refs.dryOut = E('pre', { 'class': 'n1-log', 'aria-live': 'polite', 'style': 'display:none;max-height:14rem' }, '');

		var svcChecks = E('div', { 'class': 'n1-inline-row' }, WD_SERVICES.map(function(s) {
			var chk = E('input', { 'type': 'checkbox' });
			self.refs.wdSvcs[s.id] = chk;
			return E('label', { 'class': 'n1-check-label', 'style': 'margin-inline-end:8px' }, [ chk, E('span', {}, s.label) ]);
		}));

		this.refs.crRulesEn = E('input', { 'type': 'checkbox' });
		this.refs.crRulesDow = makeDowSelect('规则与订阅更新周期');
		this.refs.crRulesHr = E('input', { 'type': 'number', 'class': 'n1-input is-mono', 'style': 'width:76px', 'min': '0', 'max': '23', 'aria-label': '规则更新小时' });
		this.refs.crRulesMin = E('input', { 'type': 'number', 'class': 'n1-input is-mono', 'style': 'width:76px', 'min': '0', 'max': '59', 'aria-label': '规则更新分钟' });

		this.refs.crMagpieEn = E('input', { 'type': 'checkbox' });
		this.refs.crMagpieDow = makeDowSelect('Magpie 自动更新周期');
		this.refs.crMagpieHr = E('input', { 'type': 'number', 'class': 'n1-input is-mono', 'style': 'width:76px', 'min': '0', 'max': '23', 'aria-label': 'Magpie 更新小时' });
		this.refs.crMagpieMin = E('input', { 'type': 'number', 'class': 'n1-input is-mono', 'style': 'width:76px', 'min': '0', 'max': '59', 'aria-label': 'Magpie 更新分钟' });

		var logTabBar = E('div', { 'class': 'n1-pill-list', 'role': 'group', 'aria-label': '选择日志来源' }, LOG_SOURCES.map(function(src) {
			var isAct = (src.id === self.logKind);
			var btn = E('button', {
				'type': 'button',
				'class': 'n1-seg-btn' + (isAct ? ' is-active' : ''),
				'aria-pressed': isAct ? 'true' : 'false',
				'click': function() {
					self.logKind = src.id;
					self.loadLogs();
				}
			}, src.label);
			self.refs.logTabs[src.id] = btn;
			return btn;
		}));

		this.refs.logLines = E('select', {
			'id': ids.logLines,
			'class': 'n1-select n1-select-auto',
			'aria-label': '显示日志行数',
			'change': function() { self.loadLogs(); }
		}, [
			E('option', { 'value': '100', 'selected': 'selected' }, '最近 100 行'),
			E('option', { 'value': '200' }, '最近 200 行'),
			E('option', { 'value': '500' }, '最近 500 行')
		]);
		this.refs.logFilter = E('input', {
			'id': ids.logFilter,
			'type': 'text',
			'class': 'n1-input',
			'aria-label': '日志关键字过滤',
			'placeholder': '按关键字过滤（不区分大小写）',
			'keydown': function(ev) {
				if (ev.key === 'Enter') {
					ev.preventDefault();
					self.loadLogs();
				}
			}
		});
		this.refs.logClearBtn = E('button', {
			'type': 'button',
			'class': 'n1-btn n1-btn-ghost',
			'style': 'display:none',
			'click': function() {
				self.refs.logFilter.value = '';
				self.loadLogs();
			}
		}, '清空筛选');
		this.refs.logPre = E('pre', { 'class': 'n1-log', 'aria-live': 'polite' },
			(initLog.ok && initLog.content) ? initLog.content : '当前暂无日志记录。');

		this.refs.snapMeta = E('div', { 'class': 'n1-subcard n1-mono n1-text-secondary' }, '');
		this.refs.snapFiles = E('pre', { 'class': 'n1-log', 'style': 'display:none;max-height:12rem' }, '');
		this.refs.snapDlBtn = E('button', {
			'type': 'button',
			'class': 'n1-btn has-icon',
			'click': function(ev) { self.handleSnapshotDownload(ev); }
		}, [ n1api.icon('download', 15), '下载快照（.tar.gz）' ]);

		var node = E('div', { 'class': 'cbi-map n1-app' }, [
			n1api.dashboardCss(),
			n1api.pageHeader({
				icon: 'terminal',
				title: '运维与日志',
				subtitle: '一键执行全链路体检、调整 Watchdog 守护策略、可视化编辑 Cron 定时任务、检索 7 源脱敏日志并导出配置快照。',
				actions: [
					E('button', {
						'type': 'button',
						'class': 'n1-btn has-icon',
						'click': function() {
							self.reloadInfo(true);
							self.loadLogs();
						}
					}, [ this.refs.refreshIcon, '刷新全部' ])
				]
			}),

			this.refs.doctorPanel.el,

			E('section', { 'class': 'n1-section', 'aria-label': 'Watchdog 守护自愈参数' }, [
				E('div', { 'class': 'n1-section-header' }, [
					E('div', {}, [
						E('h3', {}, 'Watchdog 守护自愈'),
						E('p', { 'class': 'n1-section-desc' }, '周期探测核心服务与本地 53 解析，达到失败阈值时在冷却窗口内自动拉起。')
					])
				]),
				this.refs.wdLast,
				E('div', { 'class': 'n1-form' }, [
					n1api.formRow({
						label: '守护状态',
						control: E('label', { 'class': 'n1-check-label' }, [ this.refs.wdEnabled, E('span', {}, '启用定时探活与故障自愈') ])
					}),
					n1api.formRow({ label: '探活间隔（分钟）', forId: ids.wdInt, control: this.refs.wdInterval, hint: '支持 1–60 分钟。' }),
					n1api.formRow({ label: '连续失败阈值（次）', forId: ids.wdFail, control: this.refs.wdFail }),
					n1api.formRow({ label: '冷却窗口（秒）', forId: ids.wdCwin, control: this.refs.wdCoolWin }),
					n1api.formRow({ label: '窗口内最大重启数', forId: ids.wdCmax, control: this.refs.wdCoolMax }),
					n1api.formRow({ label: 'DNS 探活测试域名', forId: ids.wdDom, control: this.refs.wdDnsDom }),
					n1api.formRow({ label: '监控服务列表', control: svcChecks })
				]),
				E('div', { 'class': 'n1-actions' }, [
					E('button', {
						'type': 'button',
						'class': 'n1-btn n1-btn-primary has-icon',
						'click': function(ev) { self.handleSaveWatchdog(ev); }
					}, [ n1api.icon('save', 15), '保存守护参数' ]),
					E('button', {
						'type': 'button',
						'class': 'n1-btn has-icon',
						'click': function(ev) { self.handleWatchdogDry(ev); }
					}, [ n1api.icon('bolt', 15), '运行 --dry-run 演练' ])
				]),
				this.refs.dryOut
			]),

			E('section', { 'class': 'n1-section', 'aria-label': '定时任务可视化编辑' }, [
				E('div', { 'class': 'n1-section-header' }, [
					E('div', {}, [
						E('h3', {}, '定时任务调度（/etc/crontabs/root）'),
						E('p', { 'class': 'n1-section-desc' }, '可视化配置每周或每日更新计划，支持随时手动触发一次后台运行。')
					])
				]),
				E('div', { 'class': 'n1-subcard' }, [
					E('div', { 'class': 'n1-inline-row' }, [
						E('label', { 'class': 'n1-check-label', 'style': 'min-width:170px;font-weight:600' }, [
							this.refs.crRulesEn, E('span', {}, '规则与订阅自动更新')
						]),
						this.refs.crRulesDow,
						E('span', { 'class': 'n1-muted' }, '时'), this.refs.crRulesHr,
						E('span', { 'class': 'n1-muted' }, '分'), this.refs.crRulesMin,
						E('button', {
							'type': 'button',
							'class': 'n1-btn n1-btn-sm has-icon',
							'click': function(ev) { self.handleRunCron('rules', ev); }
						}, [ n1api.icon('bolt', 13), '立即运行' ])
					])
				]),
				E('div', { 'class': 'n1-subcard' }, [
					E('div', { 'class': 'n1-inline-row' }, [
						E('label', { 'class': 'n1-check-label', 'style': 'min-width:170px;font-weight:600' }, [
							this.refs.crMagpieEn, E('span', {}, 'Magpie 自动更新')
						]),
						this.refs.crMagpieDow,
						E('span', { 'class': 'n1-muted' }, '时'), this.refs.crMagpieHr,
						E('span', { 'class': 'n1-muted' }, '分'), this.refs.crMagpieMin,
						E('button', {
							'type': 'button',
							'class': 'n1-btn n1-btn-sm has-icon',
							'click': function(ev) { self.handleRunCron('magpie', ev); }
						}, [ n1api.icon('bolt', 13), '立即运行' ])
					])
				]),
				E('div', { 'class': 'n1-actions' }, [
					E('button', {
						'type': 'button',
						'class': 'n1-btn n1-btn-primary has-icon',
						'click': function(ev) { self.handleSaveCron(ev); }
					}, [ n1api.icon('save', 15), '保存并重载 Cron' ])
				])
			]),

			E('section', { 'class': 'n1-section', 'aria-label': '多源脱敏日志查看器' }, [
				E('div', { 'class': 'n1-section-header' }, [
					E('div', {}, [
						E('h3', {}, '多源脱敏日志'),
						E('p', { 'class': 'n1-section-desc' }, '支持 7 类核心日志在线过滤，所有敏感凭据与 Token 在后端输出前均自动脱敏。')
					])
				]),
				logTabBar,
				E('div', { 'class': 'n1-inline-row' }, [
					this.refs.logLines,
					this.refs.logFilter,
					E('button', {
						'type': 'button',
						'class': 'n1-btn n1-btn-primary has-icon',
						'click': function() { self.loadLogs(); }
					}, [ n1api.icon('search', 15), '筛选并刷新' ]),
					this.refs.logClearBtn
				]),
				this.refs.logPre
			]),

			E('section', { 'class': 'n1-section', 'aria-label': '一键脱敏配置快照' }, [
				E('div', { 'class': 'n1-section-header' }, [
					E('div', {}, [
						E('h3', {}, '脱敏配置快照'),
						E('p', { 'class': 'n1-section-desc' }, '一键打包持久化配置供迁移或归档，严格排除所有二进制程序与密钥文件。')
					])
				]),
				this.refs.snapMeta,
				E('div', { 'class': 'n1-actions' }, [
					E('button', {
						'type': 'button',
						'class': 'n1-btn n1-btn-primary has-icon',
						'click': function(ev) { self.handleSnapshot(ev); }
					}, [ n1api.icon('save', 15), '生成配置快照' ]),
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
