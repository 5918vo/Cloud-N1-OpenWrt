'use strict';
'require view';
'require n1-netstack.api as n1api';

/*
 * Tab 6: 运维与日志（Watchdog / Cron / 多源脱敏日志 / 一键脱敏配置快照 / 全链路体检）
 * 统一浅色监控台风格：共享顶栏 + 副标题操作栏 + 4 列紧凑指标卡 +
 * Home Net Doctor 8 项全链路体检 + Watchdog 守护参数 + Cron 定时任务 + 7 源脱敏日志 + 配置快照。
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

function dowLabel(val) {
	var s = String(val);
	for (var i = 0; i < DOW_OPTIONS.length; i++) {
		if (DOW_OPTIONS[i].val === s) return DOW_OPTIONS[i].label;
	}
	return '每周日';
}

function pad2(n) {
	var v = parseInt(n, 10) || 0;
	return (v < 10 ? '0' : '') + v;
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
		return Promise.resolve(null);
	},

	reloadInfo: function(showSpin) {
		var self = this;
		var iconEl = this.refs.refreshIcon;
		var topIconEl = this.refs.shellHeader && this.refs.shellHeader.refreshIcon;
		if (showSpin && iconEl) iconEl.classList.add('n1-spin');
		if (showSpin && topIconEl) topIconEl.classList.add('n1-spin');
		return n1api.call('ops-info').then(function(d) {
			if (iconEl) iconEl.classList.remove('n1-spin');
			if (topIconEl) topIconEl.classList.remove('n1-spin');
			self.data = d;
			self.populate();
			return d;
		});
	},

	populate: function() {
		var self = this;
		var d = this.data || {};
		if (!d.ok) {
			if (this.refs.shellHeader)
				this.refs.shellHeader.setStatus('bad', '连接异常');
			if (this.refs.svcStateBadge) {
				this.refs.svcStateBadge.className = 'n1-ov-badge bad';
				this.refs.svcStateBadge.textContent = '数据读取失败';
			}
			n1api.toast('无法加载运维配置：' + (d.message || '请稍后重试'), 'danger');
			return;
		}

		var wd = d.watchdog || {};
		var last = d.watchdog_last;
		var wdEnabled = wd.enabled !== false;
		var lastOk = !!(last && last.ts && last.mosdns === 'ok' && last.mihomo === 'ok' && last['n1-tproxy'] === 'ok');

		if (this.refs.shellHeader) {
			this.refs.shellHeader.setStatus(wdEnabled ? (last && !lastOk ? 'warn' : 'ok') : 'warn',
				wdEnabled ? (last && !lastOk ? '探活告警' : '在线') : '守护关闭');
			this.refs.shellHeader.setMetaPill('Watchdog ' + (wdEnabled ? ('每 ' + (wd.interval_min || 2) + 'm') : '已停用'));
		}
		if (this.refs.svcStateBadge) {
			this.refs.svcStateBadge.className = 'n1-ov-badge ' + (wdEnabled ? (last && !lastOk ? 'warn' : 'ok') : 'warn');
			this.refs.svcStateBadge.textContent = wdEnabled
				? (last ? (lastOk ? '守护心跳正常' : '守护存在告警') : '守护已启用')
				: 'Watchdog 未启用';
		}

		this.refs.wdEnabled.checked = wdEnabled;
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

		this.refs.wdLast.textContent = (last && last.ts)
			? ('最近巡检（' + last.ts + '）：mosdns=' + last.mosdns + ' · mihomo=' + last.mihomo + ' · n1-tproxy=' + last['n1-tproxy'])
			: '最近巡检：暂无记录（点击下方「运行 --dry-run 演练」可立即验证探活链路）';

		// KPI 1: Watchdog Heartbeat
		this.refs.kpiWdBadge.textContent = wdEnabled ? (lastOk ? '探活正常' : (last ? '存在告警' : '已启用')) : '已停用';
		this.refs.kpiWdBadge.className = 'n1-ov-badge ' + (wdEnabled ? (last && !lastOk ? 'warn' : 'ok') : 'warn');
		this.refs.kpiWdHero.textContent = wdEnabled ? ('每 ' + (wd.interval_min || 2) + ' 分钟') : '已停用';
		this.refs.kpiWdMeta1.textContent = (last && last.ts) ? ('最近 ' + last.ts.replace('T', ' ').slice(0, 19)) : '等待首次巡检记录';
		this.refs.kpiWdMeta2.textContent = '守护 ' + activeSvcs.length + ' 项服务 · 阈值 ' + (wd.fail_threshold || 2) + ' 次';

		var cr = d.cron || {};
		var r = cr.rules || {};
		var rEn = r.enabled !== false;
		this.refs.crRulesEn.checked = rEn;
		this.refs.crRulesDow.value = String(r.dow !== undefined ? r.dow : '0');
		this.refs.crRulesHr.value = (r.hour !== undefined ? r.hour : 4);
		this.refs.crRulesMin.value = (r.minute !== undefined ? r.minute : 30);

		var m = cr.magpie || {};
		var mEn = m.enabled !== false;
		this.refs.crMagpieEn.checked = mEn;
		this.refs.crMagpieDow.value = String(m.dow !== undefined ? m.dow : '0');
		this.refs.crMagpieHr.value = (m.hour !== undefined ? m.hour : 5);
		this.refs.crMagpieMin.value = (m.minute !== undefined ? m.minute : 0);

		// KPI 2: Cron Tasks
		var cronOn = (rEn ? 1 : 0) + (mEn ? 1 : 0);
		this.refs.kpiCronBadge.textContent = 'crontabs/root';
		this.refs.kpiCronBadge.className = 'n1-ov-badge ' + (cronOn === 2 ? 'ok' : (cronOn > 0 ? 'info' : 'warn'));
		this.refs.kpiCronHero.textContent = cronOn + ' / 2 启用';
		this.refs.kpiCronMeta1.textContent = '规则：' + (rEn ? (dowLabel(r.dow !== undefined ? r.dow : '0') + ' ' + pad2(r.hour !== undefined ? r.hour : 4) + ':' + pad2(r.minute !== undefined ? r.minute : 30)) : '已停用');
		this.refs.kpiCronMeta2.textContent = 'Magpie：' + (mEn ? (dowLabel(m.dow !== undefined ? m.dow : '0') + ' ' + pad2(m.hour !== undefined ? m.hour : 5) + ':' + pad2(m.minute !== undefined ? m.minute : 0)) : '已停用');

		// KPI 3: Logs
		this.refs.kpiLogHero.textContent = this.logKind;

		// KPI 4: Snapshot
		var snap = d.snapshot || {};
		if (snap.exists) {
			this.refs.snapMeta.textContent = '已有快照：' + snap.path
				+ ' · 大小 ' + n1api.fmtBytes(snap.size_bytes)
				+ ' · 生成于 ' + (snap.mtime || '—');
			this.refs.snapDlBtn.disabled = false;
			this.refs.kpiSnapBadge.textContent = '可下载';
			this.refs.kpiSnapBadge.className = 'n1-ov-badge ok';
			this.refs.kpiSnapHero.textContent = n1api.fmtBytes(snap.size_bytes);
			this.refs.kpiSnapMeta1.textContent = '生成于 ' + (snap.mtime || '—');
			this.refs.kpiSnapMeta2.textContent = '零密钥 · 零二进制安全归档';
		}
		else {
			this.refs.snapMeta.textContent = '尚未生成快照。将打包 /mnt/mmcblk2p4 关键配置，自动排除二进制与全部密钥文件。';
			this.refs.snapDlBtn.disabled = true;
			this.refs.kpiSnapBadge.textContent = '未生成';
			this.refs.kpiSnapBadge.className = 'n1-ov-badge';
			this.refs.kpiSnapHero.textContent = '暂无快照';
			this.refs.kpiSnapMeta1.textContent = '点击下方一键打包脱敏配置';
			this.refs.kpiSnapMeta2.textContent = '自动排除二进制与全部密钥';
		}
	},

	loadLogs: function() {
		var self = this;
		var kind = this.logKind;
		var lines = this.refs.logLines ? this.refs.logLines.value : '100';
		var filter = this.refs.logFilter ? (this.refs.logFilter.value || '').trim() : '';

		if (this.refs.kpiLogHero)
			this.refs.kpiLogHero.textContent = kind;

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
		this.refs.dryOut.textContent = '正在执行 n1-watchdog --dry-run（仅探活不重启）…';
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

		this.refs.shellHeader = n1api.renderShellHeader('ops', {
			statusLevel: 'ok',
			statusText: '在线',
			refreshText: '刷新全部',
			metaPillText: 'Watchdog & Cron',
			onRefresh: function() {
				self.reloadInfo(true);
				self.loadLogs();
			}
		});

		this.refs.svcStateBadge = E('span', { 'class': 'n1-ov-badge ok' }, '守护心跳正常');
		this.refs.refreshIcon = n1api.icon('refresh', 14);
		this.refs.doctorPanel = n1api.createDoctorPanel({ collapsible: false });

		var actionBar = E('div', { 'class': 'n1-ov-actionbar' }, [
			E('div', { 'class': 'n1-ov-subtitle-wrap' }, [
				E('p', { 'class': 'n1-ov-subtitle' }, '一键执行 8 项全链路体检、调整 Watchdog 守护策略、可视化编辑 Cron 定时任务、检索 7 源脱敏日志并导出快照'),
				this.refs.svcStateBadge
			]),
			E('div', { 'class': 'n1-ov-actions' }, [
				E('button', {
					'type': 'button',
					'class': 'n1-ov-btn',
					'click': function() {
						self.reloadInfo(true);
						self.loadLogs();
					}
				}, [ this.refs.refreshIcon, '刷新全部' ]),
				E('button', {
					'type': 'button',
					'class': 'n1-ov-btn',
					'click': function(ev) { self.handleWatchdogDry(ev); }
				}, [ n1api.icon('bolt', 14), '运行 --dry-run' ]),
				E('button', {
					'type': 'button',
					'class': 'n1-ov-btn n1-ov-btn-primary',
					'click': function(ev) { self.refs.doctorPanel.run(ev.currentTarget); }
				}, [ n1api.ovIcon('check-circle', 14), '一键全链路体检' ])
			])
		]);

		// 4-Column Compact KPI Strip
		this.refs.kpiWdBadge = E('span', { 'class': 'n1-ov-badge ok' }, '探活正常');
		this.refs.kpiWdHero = E('div', { 'class': 'n1-ov-kpi-hero' }, '每 2 分钟');
		this.refs.kpiWdMeta1 = E('div', {}, '最近巡检 —');
		this.refs.kpiWdMeta2 = E('div', {}, '守护 —');

		this.refs.kpiCronBadge = E('span', { 'class': 'n1-ov-badge ok' }, 'crontabs/root');
		this.refs.kpiCronHero = E('div', { 'class': 'n1-ov-kpi-hero' }, '— / 2 启用');
		this.refs.kpiCronMeta1 = E('div', {}, '规则 —');
		this.refs.kpiCronMeta2 = E('div', {}, 'Magpie —');

		this.refs.kpiLogHero = E('div', { 'class': 'n1-ov-kpi-hero' }, this.logKind);

		this.refs.kpiSnapBadge = E('span', { 'class': 'n1-ov-badge' }, '未生成');
		this.refs.kpiSnapHero = E('div', { 'class': 'n1-ov-kpi-hero' }, '暂无快照');
		this.refs.kpiSnapMeta1 = E('div', {}, '一键打包持久化配置');
		this.refs.kpiSnapMeta2 = E('div', {}, '自动排除密钥与二进制');

		var kpiGrid = E('section', { 'class': 'n1-ov-kpi-grid-4', 'aria-label': '运维守护与日志核心指标' }, [
			E('div', { 'class': 'n1-ov-kpi-card is-compact' }, [
				E('div', { 'class': 'n1-ov-kpi-head' }, [
					E('span', { 'class': 'n1-ov-kpi-title' }, [ n1api.icon('shield', 15), 'Watchdog 心跳' ]),
					this.refs.kpiWdBadge
				]),
				this.refs.kpiWdHero,
				E('div', { 'class': 'n1-ov-kpi-meta' }, [ this.refs.kpiWdMeta1, this.refs.kpiWdMeta2 ])
			]),
			E('div', { 'class': 'n1-ov-kpi-card is-compact' }, [
				E('div', { 'class': 'n1-ov-kpi-head' }, [
					E('span', { 'class': 'n1-ov-kpi-title' }, [ n1api.icon('clock', 15), '定时任务调度' ]),
					this.refs.kpiCronBadge
				]),
				this.refs.kpiCronHero,
				E('div', { 'class': 'n1-ov-kpi-meta' }, [ this.refs.kpiCronMeta1, this.refs.kpiCronMeta2 ])
			]),
			E('div', { 'class': 'n1-ov-kpi-card is-compact' }, [
				E('div', { 'class': 'n1-ov-kpi-head' }, [
					E('span', { 'class': 'n1-ov-kpi-title' }, [ n1api.icon('terminal', 15), '脱敏日志源' ]),
					E('span', { 'class': 'n1-ov-badge info' }, LOG_SOURCES.length + ' 源可选')
				]),
				this.refs.kpiLogHero,
				E('div', { 'class': 'n1-ov-kpi-meta' }, [
					E('div', {}, '支持按行数与关键字实时筛选'),
					E('div', {}, '后端输出前自动脱敏密钥与 Token')
				])
			]),
			E('div', { 'class': 'n1-ov-kpi-card is-compact' }, [
				E('div', { 'class': 'n1-ov-kpi-head' }, [
					E('span', { 'class': 'n1-ov-kpi-title' }, [ n1api.icon('download', 15), '配置快照归档' ]),
					this.refs.kpiSnapBadge
				]),
				this.refs.kpiSnapHero,
				E('div', { 'class': 'n1-ov-kpi-meta' }, [ this.refs.kpiSnapMeta1, this.refs.kpiSnapMeta2 ])
			])
		]);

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
		}, [ n1api.icon('download', 14), '下载快照（.tar.gz）' ]);

		var node = E('div', { 'class': 'cbi-map n1-app n1-ov-app' }, [
			n1api.dashboardCss(),
			this.refs.shellHeader.el,
			E('div', { 'class': 'n1-ov-body' }, [
				actionBar,
				kpiGrid,

				this.refs.doctorPanel.el,

				E('section', { 'class': 'n1-section', 'aria-label': 'Watchdog 守护自愈参数' }, [
					E('div', { 'class': 'n1-section-header' }, [
						E('div', {}, [
							E('h3', {}, [ n1api.icon('shield', 16), 'Watchdog 守护自愈' ]),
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
						}, [ n1api.icon('save', 14), '保存守护参数' ]),
						E('button', {
							'type': 'button',
							'class': 'n1-btn has-icon',
							'click': function(ev) { self.handleWatchdogDry(ev); }
						}, [ n1api.icon('bolt', 14), '运行 --dry-run 演练' ])
					]),
					this.refs.dryOut
				]),

				E('section', { 'class': 'n1-section', 'aria-label': '定时任务可视化编辑' }, [
					E('div', { 'class': 'n1-section-header' }, [
						E('div', {}, [
							E('h3', {}, [ n1api.icon('clock', 16), '定时任务调度（/etc/crontabs/root）' ]),
							E('p', { 'class': 'n1-section-desc' }, '可视化配置每周或每日更新计划，支持随时手动触发一次后台运行。')
						])
					]),
					E('div', { 'class': 'n1-subcard' }, [
						E('div', { 'class': 'n1-ov-cron-row' }, [
							E('label', { 'class': 'n1-check-label', 'style': 'min-width:170px;font-weight:600' }, [
								this.refs.crRulesEn, E('span', {}, '规则与订阅自动更新')
							]),
							E('div', { 'class': 'n1-ov-cron-fields' }, [
								this.refs.crRulesDow,
								E('span', { 'class': 'n1-muted' }, '时'), this.refs.crRulesHr,
								E('span', { 'class': 'n1-muted' }, '分'), this.refs.crRulesMin,
								E('button', {
									'type': 'button',
									'class': 'n1-btn n1-btn-sm has-icon',
									'click': function(ev) { self.handleRunCron('rules', ev); }
								}, [ n1api.icon('bolt', 13), '立即运行' ])
							])
						])
					]),
					E('div', { 'class': 'n1-subcard' }, [
						E('div', { 'class': 'n1-ov-cron-row' }, [
							E('label', { 'class': 'n1-check-label', 'style': 'min-width:170px;font-weight:600' }, [
								this.refs.crMagpieEn, E('span', {}, 'Magpie 自动更新')
							]),
							E('div', { 'class': 'n1-ov-cron-fields' }, [
								this.refs.crMagpieDow,
								E('span', { 'class': 'n1-muted' }, '时'), this.refs.crMagpieHr,
								E('span', { 'class': 'n1-muted' }, '分'), this.refs.crMagpieMin,
								E('button', {
									'type': 'button',
									'class': 'n1-btn n1-btn-sm has-icon',
									'click': function(ev) { self.handleRunCron('magpie', ev); }
								}, [ n1api.icon('bolt', 13), '立即运行' ])
							])
						])
					]),
					E('div', { 'class': 'n1-actions' }, [
						E('button', {
							'type': 'button',
							'class': 'n1-btn n1-btn-primary has-icon',
							'click': function(ev) { self.handleSaveCron(ev); }
						}, [ n1api.icon('save', 14), '保存并重载 Cron' ])
					])
				]),

				E('section', { 'class': 'n1-section', 'aria-label': '多源脱敏日志查看器' }, [
					E('div', { 'class': 'n1-section-header' }, [
						E('div', {}, [
							E('h3', {}, [ n1api.icon('terminal', 16), '多源脱敏日志' ]),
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
						}, [ n1api.icon('search', 14), '筛选并刷新' ]),
						this.refs.logClearBtn
					]),
					this.refs.logPre
				]),

				E('section', { 'class': 'n1-section', 'aria-label': '一键脱敏配置快照' }, [
					E('div', { 'class': 'n1-section-header' }, [
						E('div', {}, [
							E('h3', {}, [ n1api.icon('download', 16), '脱敏配置快照' ]),
							E('p', { 'class': 'n1-section-desc' }, '一键打包持久化配置供迁移或归档，严格排除所有二进制程序与密钥文件。')
						])
					]),
					this.refs.snapMeta,
					E('div', { 'class': 'n1-actions' }, [
						E('button', {
							'type': 'button',
							'class': 'n1-btn n1-btn-primary has-icon',
							'click': function(ev) { self.handleSnapshot(ev); }
						}, [ n1api.icon('save', 14), '生成配置快照' ]),
						this.refs.snapDlBtn
					]),
					this.refs.snapFiles
				])
			])
		]);

		if (this.data && this.data.ok) {
			this.populate();
		}
		else {
			this.refs.svcStateBadge.className = 'n1-ov-badge info';
			this.refs.svcStateBadge.textContent = '载入状态中…';
			this.reloadInfo(true);
			this.loadLogs();
		}
		return node;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
