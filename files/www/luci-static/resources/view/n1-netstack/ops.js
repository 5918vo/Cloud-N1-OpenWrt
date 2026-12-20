'use strict';
'require view';
'require n1-netstack.api as n1api';

/*
 * Tab 6: 运维与日志（实时日志 / 全链路体检 / 守护与定时任务 / 脱敏配置快照）
 * 统一 Dark-First 石墨+酸橙绿 / 浅色双主题设计系统：
 *   - 共享壳层顶栏（单枚刷新胶囊 + 主题切换）+ 移动端 6 图标底栏
 *   - 4 列紧凑 KPI（中性骨架初载，统一 Cron 统计口径：更新任务 2 项 + Watchdog 独立心跳）
 *   - 4 个框线胶囊子标签（#logs / #doctor / #schedule / #snapshot，支持 URL Hash & 键盘导航）
 *   - 实时日志自动滚到底部 + ERR/WARN/OK 级别着色 + 自动换行切换 + 一键复制 + reqSeq 竞态隔离
 *   - Watchdog & Cron 2 列紧凑表单 + createFieldValidator + createActionDock 底部悬浮保存栏
 */

var WD_SERVICES = [
	{ id: 'mosdns',      label: 'mosdns' },
	{ id: 'mihomo',      label: 'mihomo' },
	{ id: 'n1-tproxy',   label: 'n1-tproxy' },
	{ id: 'magpie',      label: 'magpie' },
	{ id: 'cloudflared', label: 'cloudflared' }
];

var LOG_SOURCES = [
	{ id: 'watchdog',      label: 'watchdog' },
	{ id: 'mosdns',        label: 'mosdns' },
	{ id: 'mihomo',        label: 'mihomo' },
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

function clearChildren(el) {
	while (el && el.firstChild) el.removeChild(el.firstChild);
}

function makeDowSelect(ariaLabel) {
	return E('select', {
		'class': 'n1-select is-auto',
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
	var v = parseInt(n, 10);
	if (isNaN(v) || v < 0) v = 0;
	return (v < 10 ? '0' : '') + v;
}

function parseIntStrict(raw) {
	var s = String(raw === undefined || raw === null ? '' : raw).trim();
	if (!/^\d+$/.test(s)) return NaN;
	return parseInt(s, 10);
}

function classifyLogLine(line) {
	if (/\b(ERR|ERROR|FATAL|FAIL|FAILED|PANIC|CRITICAL)\b|异常|失败/i.test(line))
		return 'log-line log-err';
	if (/\b(WARN|WARNING|TIMEOUT|RETRY)\b|告警|警告|超时/i.test(line))
		return 'log-line log-warn';
	if (/\b(OK|READY|SUCCESS|PASS|PASSED|REGISTERED)\b|通过|成功|正常|就绪/i.test(line))
		return 'log-line log-ok';
	return 'log-line';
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
		if (a.parentNode) a.parentNode.removeChild(a);
		window.URL.revokeObjectURL(url);
	}, 1000);
}

return view.extend({
	data: null,
	logKind: 'watchdog',
	logRawText: '',
	logWrap: true,
	refs: {},
	rootEl: null,
	infoGuard: null,
	logGuard: null,
	filterTimer: null,
	shellHeader: null,
	subTabs: null,
	actionDock: null,
	scheduleValidator: null,
	doctorPanel: null,

	load: function() {
		return Promise.resolve(null);
	},

	reloadInfo: function(showSpin) {
		var self = this;
		var seq = this.infoGuard ? this.infoGuard.next() : 0;
		if (showSpin && this.shellHeader) this.shellHeader.setRefreshing(true);
		return n1api.call('ops-info').then(function(d) {
			if (self.shellHeader) self.shellHeader.setRefreshing(false);
			if (!self.infoGuard || !self.infoGuard.isMounted(self.rootEl)) return d;
			if (!self.infoGuard.isCurrent(seq)) return d;
			self.data = d;
			if (d && d.ok) n1api.cacheSet('ops_info', d);
			self.populate();
			return d;
		}).catch(function() {
			if (self.shellHeader) self.shellHeader.setRefreshing(false);
			return null;
		});
	},

	populate: function() {
		var self = this;
		var d = this.data || {};
		if (!d.ok) {
			if (this.shellHeader) this.shellHeader.setStatus('bad', '连接异常');
			if (this.refs.svcStateBadge) {
				this.refs.svcStateBadge.className = 'n1-badge bad';
				this.refs.svcStateBadge.textContent = '数据读取失败';
			}
			n1api.toast('无法加载运维配置：' + (d.message || '请稍后重试'), 'danger');
			return;
		}

		var wd = d.watchdog || {};
		var last = d.watchdog_last;
		var wdEnabled = wd.enabled !== false;
		var lastOk = !!(last && last.ts && last.mosdns === 'ok' && last.mihomo === 'ok' && last['n1-tproxy'] === 'ok');

		if (this.shellHeader) {
			this.shellHeader.setStatus(wdEnabled ? (last && !lastOk ? 'warn' : 'ok') : 'warn',
				wdEnabled ? (last && !lastOk ? '探活告警' : '在线') : '守护关闭');
			this.shellHeader.setMetaPill('Watchdog ' + (wdEnabled ? ('每 ' + (wd.interval_min || 2) + 'm') : '已停用'));
		}
		if (this.refs.svcStateBadge) {
			this.refs.svcStateBadge.className = 'n1-badge ' + (wdEnabled ? (last && !lastOk ? 'warn' : 'ok') : 'warn');
			this.refs.svcStateBadge.textContent = wdEnabled
				? (last ? (lastOk ? '守护心跳正常' : '守护存在告警') : '守护已启用')
				: 'Watchdog 未启用';
		}

		// Populate Watchdog form
		this.refs.wdEnabled.checked = wdEnabled;
		this.refs.wdInterval.value = String(wd.interval_min !== undefined ? wd.interval_min : 2);
		this.refs.wdFail.value = String(wd.fail_threshold !== undefined ? wd.fail_threshold : 2);
		this.refs.wdCoolWin.value = String(wd.cooldown_window !== undefined ? wd.cooldown_window : 600);
		this.refs.wdCoolMax.value = String(wd.cooldown_max !== undefined ? wd.cooldown_max : 2);
		this.refs.wdDnsDom.value = wd.dns_test_domain || 'www.baidu.com';

		var activeSvcs = Array.isArray(wd.services) ? wd.services : [ 'mosdns', 'mihomo', 'n1-tproxy' ];
		WD_SERVICES.forEach(function(s) {
			if (self.refs.wdSvcs[s.id])
				self.refs.wdSvcs[s.id].checked = (activeSvcs.indexOf(s.id) !== -1);
		});

		this.refs.wdLast.textContent = (last && last.ts)
			? ('最近巡检（' + last.ts + '）：mosdns=' + last.mosdns + ' · mihomo=' + last.mihomo + ' · n1-tproxy=' + last['n1-tproxy'])
			: '最近巡检：暂无记录（点击「--dry-run 演练」可立即无害验证探活链路）';

		// KPI 1: Watchdog Heartbeat
		this.refs.kpiWd.setValue(wdEnabled ? ('每 ' + (wd.interval_min || 2) + ' 分钟') : '已停用');
		this.refs.kpiWd.setBadge(wdEnabled ? (lastOk ? '探活正常' : (last ? '存在告警' : '已启用')) : '已停用',
			wdEnabled ? (last && !lastOk ? 'warn' : 'ok') : 'warn');
		this.refs.kpiWd.setMeta(
			(last && last.ts) ? ('最近 ' + last.ts.replace('T', ' ').slice(0, 19)) : '等待首次巡检记录',
			'守护 ' + activeSvcs.length + ' 项服务 · 阈值 ' + (wd.fail_threshold || 2) + ' 次'
		);

		// Populate Cron form (pad minutes with 00)
		var cr = d.cron || {};
		var r = cr.rules || {};
		var rEn = r.enabled !== false;
		var rDow = String(r.dow !== undefined ? r.dow : '0');
		var rHr = (r.hour !== undefined ? r.hour : 4);
		var rMin = (r.minute !== undefined ? r.minute : 30);
		this.refs.crRulesEn.checked = rEn;
		this.refs.crRulesDow.value = rDow;
		this.refs.crRulesHr.value = pad2(rHr);
		this.refs.crRulesMin.value = pad2(rMin);

		var m = cr.magpie || {};
		var mEn = m.enabled !== false;
		var mDow = String(m.dow !== undefined ? m.dow : '0');
		var mHr = (m.hour !== undefined ? m.hour : 5);
		var mMin = (m.minute !== undefined ? m.minute : 0);
		this.refs.crMagpieEn.checked = mEn;
		this.refs.crMagpieDow.value = mDow;
		this.refs.crMagpieHr.value = pad2(mHr);
		this.refs.crMagpieMin.value = pad2(mMin);

		// KPI 2: Cron Tasks (explicitly distinguish 2 update tasks vs Watchdog heartbeat)
		var cronOn = (rEn ? 1 : 0) + (mEn ? 1 : 0);
		this.refs.kpiCron.setValue(cronOn + ' / 2 项更新');
		this.refs.kpiCron.setBadge(wdEnabled ? '含守护共 ' + (cronOn + 1) + ' 项' : '仅更新任务',
			cronOn === 2 ? 'ok' : (cronOn > 0 ? 'info' : 'warn'));
		this.refs.kpiCron.setMeta(
			'规则：' + (rEn ? (dowLabel(rDow) + ' ' + pad2(rHr) + ':' + pad2(rMin)) : '已停用'),
			'Magpie：' + (mEn ? (dowLabel(mDow) + ' ' + pad2(mHr) + ':' + pad2(mMin)) : '已停用')
		);

		// KPI 3: Logs
		this.refs.kpiLog.setValue(this.logKind);
		this.refs.kpiLog.setBadge(LOG_SOURCES.length + ' 源可选', 'info');
		this.refs.kpiLog.setMeta('按行数与关键字防抖检索', '输出前已全量脱敏密钥/UUID');

		// KPI 4: Snapshot
		var snap = d.snapshot || {};
		if (snap.exists) {
			this.refs.snapMeta.textContent = '已有快照：' + snap.path
				+ ' · 大小 ' + n1api.fmtBytes(snap.size_bytes)
				+ ' · 生成于 ' + (snap.mtime || '—');
			this.refs.snapDlBtn.disabled = false;
			this.refs.kpiSnap.setValue(n1api.fmtBytes(snap.size_bytes));
			this.refs.kpiSnap.setBadge('可下载', 'ok');
			this.refs.kpiSnap.setMeta('生成于 ' + (snap.mtime || '—'), '零密钥 · 零 UUID 安全归档');
		}
		else {
			this.refs.snapMeta.textContent = '尚未生成快照。将打包 /mnt/mmcblk2p4 核心配置，自动排除大二进制与全部密钥/UUID。';
			this.refs.snapDlBtn.disabled = true;
			this.refs.kpiSnap.setValue('暂无快照');
			this.refs.kpiSnap.setBadge('未生成', '');
			this.refs.kpiSnap.setMeta('点击「脱敏配置快照」一键打包', '自动排除二进制与敏感凭据');
		}

		if (this.scheduleValidator) this.scheduleValidator.clearAll();
		if (this.actionDock) this.actionDock.setDirty(false, '配置已同步');
	},

	markScheduleDirty: function() {
		if (this.actionDock) this.actionDock.setDirty(true, '守护 / 定时配置有未保存修改');
	},

	renderLogLines: function(text, emptyMsg) {
		var box = this.refs.logPre;
		if (!box) return;
		clearChildren(box);
		if (!text) {
			box.appendChild(E('span', { 'class': 'n1-muted' }, emptyMsg || '当前暂无日志记录。'));
			return;
		}
		var lines = text.split(/\r?\n/);
		if (lines.length && lines[lines.length - 1] === '') lines.pop();
		var frag = document.createDocumentFragment();
		for (var i = 0; i < lines.length; i++) {
			var span = document.createElement('span');
			span.className = classifyLogLine(lines[i]);
			span.textContent = lines[i];
			frag.appendChild(span);
		}
		box.appendChild(frag);
		// Auto-scroll to bottom so the newest entries are immediately visible (fixes P1 #9)
		window.requestAnimationFrame(function() {
			box.scrollTop = box.scrollHeight;
		});
	},

	loadLogs: function() {
		var self = this;
		var kind = this.logKind;
		var lines = this.refs.logLines ? this.refs.logLines.value : '100';
		var filter = this.refs.logFilter ? (this.refs.logFilter.value || '').trim() : '';
		var seq = this.logGuard ? this.logGuard.next() : 0;

		if (this.refs.kpiLog) this.refs.kpiLog.setValue(kind);

		Object.keys(this.refs.logTabs || {}).forEach(function(id) {
			var active = (id === kind);
			self.refs.logTabs[id].className = 'n1-seg-btn' + (active ? ' is-active' : '');
			self.refs.logTabs[id].setAttribute('aria-pressed', active ? 'true' : 'false');
		});

		if (this.refs.logClearBtn)
			this.refs.logClearBtn.style.display = filter ? '' : 'none';

		this.logRawText = '';
		this.renderLogLines('', '正在读取 ' + kind + ' 日志…');

		return n1api.call('logs', [ kind, String(lines), filter ]).then(function(res) {
			if (!self.logGuard || !self.logGuard.isMounted(self.rootEl)) return res;
			if (!self.logGuard.isCurrent(seq)) return res;

			if (!res || !res.ok) {
				self.logRawText = '';
				self.renderLogLines('', '读取日志失败：' + ((res && res.message) || '请稍后重试'));
				return res;
			}
			if (res.content && res.content.length) {
				self.logRawText = res.content;
				self.renderLogLines(res.content);
			}
			else if (filter) {
				self.logRawText = '';
				self.renderLogLines('', '在 ' + kind + ' 日志中未找到包含「' + filter + '」的记录，可清空筛选或增加显示行数后重试。');
			}
			else {
				self.logRawText = '';
				self.renderLogLines('', '当前 ' + kind + ' 暂无日志记录。');
			}
			return res;
		}).catch(function() {
			if (!self.logGuard || !self.logGuard.isCurrent(seq)) return null;
			self.logRawText = '';
			self.renderLogLines('', '读取日志请求异常，请点击刷新重试。');
			return null;
		});
	},

	handleSaveScheduleAll: function() {
		var self = this;
		if (this.scheduleValidator && !this.scheduleValidator.validateAll()) {
			n1api.toast('请先修正标红的参数范围错误', 'warning');
			return;
		}

		var svcs = [];
		WD_SERVICES.forEach(function(s) {
			if (self.refs.wdSvcs[s.id] && self.refs.wdSvcs[s.id].checked)
				svcs.push(s.id);
		});
		if (!svcs.length) {
			n1api.toast('请至少勾选 1 项 Watchdog 监控服务', 'warning');
			return;
		}

		var wdPayload = {
			enabled: !!this.refs.wdEnabled.checked,
			interval_min: parseIntStrict(this.refs.wdInterval.value),
			fail_threshold: parseIntStrict(this.refs.wdFail.value),
			cooldown_window: parseIntStrict(this.refs.wdCoolWin.value),
			cooldown_max: parseIntStrict(this.refs.wdCoolMax.value),
			dns_test_domain: (this.refs.wdDnsDom.value || '').trim(),
			services: svcs
		};

		var cronPayload = {
			rules: {
				enabled: !!this.refs.crRulesEn.checked,
				dow: this.refs.crRulesDow.value,
				hour: parseIntStrict(this.refs.crRulesHr.value),
				minute: parseIntStrict(this.refs.crRulesMin.value)
			},
			magpie: {
				enabled: !!this.refs.crMagpieEn.checked,
				dow: this.refs.crMagpieDow.value,
				hour: parseIntStrict(this.refs.crMagpieHr.value),
				minute: parseIntStrict(this.refs.crMagpieMin.value)
			}
		};

		if (this.actionDock) this.actionDock.setBusy('save', true, '保存中…');
		n1api.callJson('ops-save-watchdog', wdPayload).then(function(wdRes) {
			if (!wdRes || !wdRes.ok) {
				if (self.actionDock) self.actionDock.setBusy('save', false);
				n1api.toast((wdRes && wdRes.message) || 'Watchdog 参数保存失败', 'danger');
				return null;
			}
			return n1api.callJson('ops-save-cron', cronPayload).then(function(crRes) {
				if (self.actionDock) self.actionDock.setBusy('save', false);
				if (!crRes || !crRes.ok) {
					n1api.toast((crRes && crRes.message) || 'Cron 调度保存失败', 'danger');
					return null;
				}
				n1api.toast('Watchdog 与定时任务已保存并重载 cron', 'ok');
				return self.reloadInfo(false);
			});
		}).catch(function() {
			if (self.actionDock) self.actionDock.setBusy('save', false);
			n1api.toast('保存配置请求异常', 'danger');
		});
	},

	handleWatchdogDry: function(ev) {
		var self = this;
		var btn = ev && ev.currentTarget;
		if (btn) btn.disabled = true;
		this.refs.dryOut.style.display = '';
		this.refs.dryOut.textContent = '正在执行 n1-watchdog --dry-run（仅探活不重启）…';
		n1api.call('ops-watchdog-dry').then(function(res) {
			if (btn) btn.disabled = false;
			if (!res) {
				self.refs.dryOut.textContent = '演练返回空响应，请稍后重试。';
				return;
			}
			var st = res.state || {};
			var header = '演练结果：' + (res.message || '') + ' (exit ' + res.exit_code + ')'
				+ (st.ts ? ('\n探活快照：mosdns=' + st.mosdns + ', mihomo=' + st.mihomo + ', n1-tproxy=' + st['n1-tproxy'] + ' @ ' + st.ts) : '');
			self.refs.dryOut.textContent = header + (res.log_tail ? ('\n\n--- 最近日志 ---\n' + res.log_tail) : '');
			self.refs.dryOut.scrollTop = self.refs.dryOut.scrollHeight;
			n1api.toast(res.message || 'Watchdog 演练完成', res.ok ? 'ok' : 'warning');
		}).catch(function() {
			if (btn) btn.disabled = false;
			self.refs.dryOut.textContent = 'Watchdog 演练请求异常。';
			n1api.toast('Watchdog 演练请求异常', 'danger');
		});
	},

	handleRunCron: function(target, ev) {
		var self = this;
		var btn = ev.currentTarget;
		btn.disabled = true;
		var logTarget = (target === 'rules') ? 'update-rules' : 'update-magpie';
		n1api.call('ops-run-cron', [ target ]).then(function(res) {
			btn.disabled = false;
			n1api.toast((res && res.message) || '已触发后台任务', (res && res.ok) ? 'ok' : 'warning');
			if (res && res.ok) {
				self.refs.cronRunNoticeText.textContent = '已在后台启动 ' + (target === 'rules' ? '规则与订阅更新' : 'Magpie 自动更新') + '，可立即切至实时日志查看输出。';
				self.refs.cronRunJumpBtn.setAttribute('data-log-kind', logTarget);
				self.refs.cronRunNotice.style.display = '';
			}
		}).catch(function() {
			btn.disabled = false;
			n1api.toast('触发后台任务异常', 'danger');
		});
	},

	handleSnapshot: function(ev) {
		var self = this;
		var btn = ev.currentTarget;
		btn.disabled = true;
		n1api.call('ops-snapshot').then(function(res) {
			btn.disabled = false;
			n1api.toast((res && res.message) || ((res && res.ok) ? '脱敏快照已生成' : '生成快照失败，请检查 /tmp 空间'),
				(res && res.ok) ? 'ok' : 'danger');
			if (res && res.ok && Array.isArray(res.files)) {
				self.refs.snapFiles.style.display = '';
				self.refs.snapFiles.textContent = '已打包文件（共 ' + res.files.length + ' 项，已全部脱敏）：\n' + res.files.join('\n');
			}
			return self.reloadInfo(false);
		}).catch(function() {
			btn.disabled = false;
			n1api.toast('生成快照请求异常', 'danger');
		});
	},

	handleSnapshotDownload: function(ev) {
		var btn = ev.currentTarget;
		btn.disabled = true;
		n1api.call('ops-snapshot-download').then(function(res) {
			btn.disabled = false;
			if (!res || !res.ok || !res.base64) {
				n1api.toast((res && res.message) || '下载快照失败，请先重新生成快照', 'danger');
				return;
			}
			downloadBase64(res.filename, res.base64);
			n1api.toast('已开始下载：' + res.filename, 'ok');
		}).catch(function() {
			btn.disabled = false;
			n1api.toast('下载快照请求异常', 'danger');
		});
	},

	render: function() {
		var self = this;
		n1api.ensureCss();

		this.infoGuard = n1api.createRequestGuard();
		this.logGuard = n1api.createRequestGuard();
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

		// ===== 1. Unified Topbar + Mobile Bottom 6-Icon Dock =====
		this.shellHeader = n1api.renderShellHeader('ops', {
			statusLevel: 'ok',
			statusText: '检测中',
			refreshText: '刷新',
			metaPillText: 'Watchdog & Cron',
			onRefresh: function() {
				self.reloadInfo(true);
				if (self.subTabs && self.subTabs.getActive() === 'logs')
					self.loadLogs();
			}
		});

		this.refs.svcStateBadge = E('span', { 'class': 'n1-badge' }, '检测中…');

		// Clean Action Bar (No duplicate Doctor or Refresh buttons)
		var actionBar = E('div', { 'class': 'n1-actionbar' }, [
			E('div', { 'class': 'n1-subtitle-wrap' }, [
				E('p', { 'class': 'n1-subtitle' }, '集中检索 7 源脱敏日志、执行全链路体检、配置 Watchdog 守护与 Cron 调度并导出安全快照'),
				this.refs.svcStateBadge
			])
		]);

		// ===== 2. Top 4 Compact KPI Cards (Neutral Skeleton Default) =====
		this.refs.kpiWd = n1api.createKpiCard({ title: 'Watchdog 心跳', icon: 'shield', loading: true, compact: true });
		this.refs.kpiCron = n1api.createKpiCard({ title: '定时任务调度', icon: 'clock', loading: true, compact: true });
		this.refs.kpiLog = n1api.createKpiCard({ title: '脱敏日志源', icon: 'terminal', loading: true, compact: true });
		this.refs.kpiSnap = n1api.createKpiCard({ title: '配置快照归档', icon: 'download', loading: true, compact: true });

		var kpiGrid = E('section', { 'class': 'n1-kpi-grid cols-4', 'aria-label': '运维守护与日志核心指标' }, [
			this.refs.kpiWd.el,
			this.refs.kpiCron.el,
			this.refs.kpiLog.el,
			this.refs.kpiSnap.el
		]);

		// ===== Sub-tab 1: 实时日志 (#logs) =====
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
			'class': 'n1-select is-auto',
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
			'placeholder': '按关键字过滤（自动防抖，不区分大小写）',
			'input': function() {
				if (self.filterTimer) window.clearTimeout(self.filterTimer);
				self.filterTimer = window.setTimeout(function() {
					self.filterTimer = null;
					self.loadLogs();
				}, 320);
			},
			'keydown': function(ev) {
				if (ev.key === 'Enter') {
					ev.preventDefault();
					if (self.filterTimer) {
						window.clearTimeout(self.filterTimer);
						self.filterTimer = null;
					}
					self.loadLogs();
				}
			}
		});

		this.refs.logClearBtn = E('button', {
			'type': 'button',
			'class': 'n1-btn is-ghost is-sm',
			'style': 'display:none',
			'click': function() {
				self.refs.logFilter.value = '';
				self.loadLogs();
			}
		}, '清空');

		var wrapCheck = E('input', { 'type': 'checkbox', 'checked': 'checked' });
		wrapCheck.addEventListener('change', function() {
			self.logWrap = !!wrapCheck.checked;
			if (self.refs.logPre) {
				if (self.logWrap) self.refs.logPre.classList.remove('is-nowrap');
				else self.refs.logPre.classList.add('is-nowrap');
			}
		});

		var copyLogBtn = n1api.copyButton(function() {
			return self.logRawText;
		}, {
			label: '一键复制',
			doneLabel: '已复制',
			toastMsg: '已复制当前脱敏日志到剪贴板'
		});

		this.refs.logPre = E('pre', { 'class': 'n1-log-console', 'aria-live': 'polite' }, '正在读取日志…');

		var logsPanel = E('div', {}, [
			E('section', { 'class': 'n1-card', 'aria-label': '多源脱敏实时日志' }, [
				E('div', { 'class': 'n1-card-head' }, [
					E('h3', { 'class': 'n1-card-title' }, [ n1api.icon('terminal', 16), E('span', {}, '多源脱敏实时日志') ]),
					E('div', { 'class': 'n1-inline-row' }, [
						E('label', { 'class': 'n1-check-label' }, [ wrapCheck, E('span', {}, '自动换行') ]),
						copyLogBtn,
						E('button', {
							'type': 'button',
							'class': 'n1-btn is-sm',
							'click': function() { self.loadLogs(); }
						}, [ n1api.icon('refresh', 13), E('span', {}, '刷新日志') ])
					])
				]),
				E('div', { 'class': 'n1-card-body' }, [
					logTabBar,
					E('div', { 'class': 'n1-inline-row' }, [
						this.refs.logLines,
						this.refs.logFilter,
						this.refs.logClearBtn,
						E('button', {
							'type': 'button',
							'class': 'n1-btn is-primary is-sm',
							'click': function() { self.loadLogs(); }
						}, [ n1api.icon('search', 13), E('span', {}, '筛选') ])
					]),
					this.refs.logPre
				])
			])
		]);

		// ===== Sub-tab 2: 全链路体检 (#doctor) =====
		this.doctorPanel = n1api.createDoctorPanel({
			cacheKey: 'doctor_last',
			onResult: function(rep) {
				if (self.subTabs && rep && rep.summary) {
					var ov = rep.summary.overall;
					self.subTabs.setBadge('doctor',
						ov === 'ok' ? (rep.summary.ok + '/8') : ((rep.summary.fail || rep.summary.warn) + ' 告警'),
						ov === 'ok' ? 'ok' : (ov === 'warn' ? 'warn' : 'bad'));
				}
			}
		});
		var doctorPanelWrap = E('div', {}, [ this.doctorPanel.el ]);

		// ===== Sub-tab 3: 守护与定时任务 (#schedule) =====
		this.refs.wdEnabled = E('input', { 'type': 'checkbox' });
		this.refs.wdInterval = E('input', { 'id': ids.wdInt, 'type': 'number', 'class': 'n1-input is-mono', 'min': '1', 'max': '60' });
		this.refs.wdFail = E('input', { 'id': ids.wdFail, 'type': 'number', 'class': 'n1-input is-mono', 'min': '1', 'max': '10' });
		this.refs.wdCoolWin = E('input', { 'id': ids.wdCwin, 'type': 'number', 'class': 'n1-input is-mono', 'min': '60', 'max': '86400' });
		this.refs.wdCoolMax = E('input', { 'id': ids.wdCmax, 'type': 'number', 'class': 'n1-input is-mono', 'min': '1', 'max': '20' });
		this.refs.wdDnsDom = E('input', { 'id': ids.wdDom, 'type': 'text', 'class': 'n1-input is-mono', 'placeholder': 'www.baidu.com' });
		this.refs.wdLast = E('div', { 'class': 'n1-subcard n1-mono n1-muted' }, '最近巡检：检测中…');
		this.refs.dryOut = E('pre', { 'class': 'n1-log-console', 'aria-live': 'polite', 'style': 'display:none;max-height:14rem' }, '');

		var svcChecks = E('div', { 'class': 'n1-inline-row' }, WD_SERVICES.map(function(s) {
			var chk = E('input', { 'type': 'checkbox' });
			chk.addEventListener('change', function() { self.markScheduleDirty(); });
			self.refs.wdSvcs[s.id] = chk;
			return E('label', { 'class': 'n1-check-label' }, [ chk, E('span', {}, s.label) ]);
		}));

		this.refs.crRulesEn = E('input', { 'type': 'checkbox' });
		this.refs.crRulesDow = makeDowSelect('规则与订阅更新周期');
		this.refs.crRulesHr = E('input', { 'type': 'text', 'inputmode': 'numeric', 'maxlength': '2', 'class': 'n1-input is-mono is-sm', 'aria-label': '规则更新小时（00-23）' });
		this.refs.crRulesMin = E('input', { 'type': 'text', 'inputmode': 'numeric', 'maxlength': '2', 'class': 'n1-input is-mono is-sm', 'aria-label': '规则更新分钟（00-59）' });

		this.refs.crMagpieEn = E('input', { 'type': 'checkbox' });
		this.refs.crMagpieDow = makeDowSelect('Magpie 自动更新周期');
		this.refs.crMagpieHr = E('input', { 'type': 'text', 'inputmode': 'numeric', 'maxlength': '2', 'class': 'n1-input is-mono is-sm', 'aria-label': 'Magpie 更新小时（00-23）' });
		this.refs.crMagpieMin = E('input', { 'type': 'text', 'inputmode': 'numeric', 'maxlength': '2', 'class': 'n1-input is-mono is-sm', 'aria-label': 'Magpie 更新分钟（00-59）' });

		// Format 2-digit zero-padding on blur
		[ this.refs.crRulesHr, this.refs.crRulesMin, this.refs.crMagpieHr, this.refs.crMagpieMin ].forEach(function(inp) {
			inp.addEventListener('blur', function() {
				var v = parseIntStrict(inp.value);
				if (!isNaN(v)) inp.value = pad2(v);
			});
		});

		// Mark dirty on any schedule input change
		[
			this.refs.wdEnabled, this.refs.wdInterval, this.refs.wdFail,
			this.refs.wdCoolWin, this.refs.wdCoolMax, this.refs.wdDnsDom,
			this.refs.crRulesEn, this.refs.crRulesDow, this.refs.crRulesHr, this.refs.crRulesMin,
			this.refs.crMagpieEn, this.refs.crMagpieDow, this.refs.crMagpieHr, this.refs.crMagpieMin
		].forEach(function(el) {
			el.addEventListener('input', function() { self.markScheduleDirty(); });
			el.addEventListener('change', function() { self.markScheduleDirty(); });
		});

		this.refs.cronRunNoticeText = E('span', {}, '');
		this.refs.cronRunJumpBtn = E('button', {
			'type': 'button',
			'class': 'n1-btn is-sm',
			'click': function(ev) {
				var targetKind = ev.currentTarget.getAttribute('data-log-kind') || 'update-rules';
				self.logKind = targetKind;
				if (self.subTabs) self.subTabs.activate('logs');
				self.loadLogs();
			}
		}, [ n1api.icon('terminal', 13), E('span', {}, '前往查看实时日志') ]);
		this.refs.cronRunNotice = E('div', { 'class': 'n1-alert info', 'style': 'display:none;align-items:center;justify-content:space-between' }, [
			E('div', { 'class': 'n1-inline-row' }, [ n1api.icon('info', 15), this.refs.cronRunNoticeText ]),
			this.refs.cronRunJumpBtn
		]);

		var wdFormGrid = E('div', { 'class': 'n1-form-grid-2' }, [
			n1api.formRow({
				label: '守护总开关',
				control: E('label', { 'class': 'n1-check-label' }, [ this.refs.wdEnabled, E('span', {}, '启用周期探活与故障自愈') ])
			}),
			n1api.formRow({ label: '探活间隔（分钟）', forId: ids.wdInt, control: this.refs.wdInterval, hint: '支持 1–60 分钟，写入独立 Watchdog Cron 条目。' }),
			n1api.formRow({ label: '连续失败阈值（次）', forId: ids.wdFail, control: this.refs.wdFail, hint: '范围 1–10 次，连续失败达到阈值后触发拉起。' }),
			n1api.formRow({ label: '冷却窗口（秒）', forId: ids.wdCwin, control: this.refs.wdCoolWin, hint: '范围 60–86400 秒，防止故障服务无限循环重启。' }),
			n1api.formRow({ label: '窗口内最大重启数', forId: ids.wdCmax, control: this.refs.wdCoolMax, hint: '范围 1–20 次。' }),
			n1api.formRow({ label: 'DNS 探活测试域名', forId: ids.wdDom, control: this.refs.wdDnsDom, hint: '通过本地 127.0.0.1:53 解析验证 DNS 存活。' })
		]);

		var schedulePanel = E('div', {}, [
			E('section', { 'class': 'n1-card', 'aria-label': 'Watchdog 守护自愈策略' }, [
				E('div', { 'class': 'n1-card-head' }, [
					E('h3', { 'class': 'n1-card-title' }, [ n1api.icon('shield', 16), E('span', {}, 'Watchdog 守护自愈') ]),
					E('button', {
						'type': 'button',
						'class': 'n1-btn is-sm',
						'click': function(ev) { self.handleWatchdogDry(ev); }
					}, [ n1api.icon('bolt', 13), E('span', {}, '--dry-run 演练') ])
				]),
				E('div', { 'class': 'n1-card-body' }, [
					E('p', { 'class': 'n1-card-desc' }, '周期探测核心服务与本地 53 解析，达到失败阈值时在冷却窗口内自动拉起。'),
					this.refs.wdLast,
					wdFormGrid,
					n1api.formRow({ label: '受守护服务列表', control: svcChecks }),
					this.refs.dryOut
				])
			]),

			E('section', { 'class': 'n1-card', 'aria-label': '定时更新任务调度' }, [
				E('div', { 'class': 'n1-card-head' }, [
					E('h3', { 'class': 'n1-card-title' }, [ n1api.icon('clock', 16), E('span', {}, '定时更新任务（/etc/crontabs/root）') ]),
					E('span', { 'class': 'n1-badge' }, '2 项周期更新（不含 Watchdog 心跳）')
				]),
				E('div', { 'class': 'n1-card-body' }, [
					E('p', { 'class': 'n1-card-desc' }, '可视化设置每周或每日定时更新计划，点击「立即运行」可在后台触发一次并直达对应实时日志。'),
					this.refs.cronRunNotice,
					E('div', { 'class': 'n1-grid-2' }, [
						E('div', { 'class': 'n1-subcard' }, [
							E('div', { 'class': 'n1-subcard-head' }, [
								E('label', { 'class': 'n1-check-label' }, [
									this.refs.crRulesEn,
									E('strong', {}, '规则与订阅自动更新')
								]),
								E('button', {
									'type': 'button',
									'class': 'n1-btn is-sm',
									'click': function(ev) { self.handleRunCron('rules', ev); }
								}, [ n1api.icon('bolt', 13), E('span', {}, '立即运行') ])
							]),
							E('div', { 'class': 'n1-cron-fields' }, [
								this.refs.crRulesDow,
								E('span', { 'class': 'n1-muted' }, '时'), this.refs.crRulesHr,
								E('span', { 'class': 'n1-muted' }, '分'), this.refs.crRulesMin
							])
						]),
						E('div', { 'class': 'n1-subcard' }, [
							E('div', { 'class': 'n1-subcard-head' }, [
								E('label', { 'class': 'n1-check-label' }, [
									this.refs.crMagpieEn,
									E('strong', {}, 'Magpie 自动更新')
								]),
								E('button', {
									'type': 'button',
									'class': 'n1-btn is-sm',
									'click': function(ev) { self.handleRunCron('magpie', ev); }
								}, [ n1api.icon('bolt', 13), E('span', {}, '立即运行') ])
							]),
							E('div', { 'class': 'n1-cron-fields' }, [
								this.refs.crMagpieDow,
								E('span', { 'class': 'n1-muted' }, '时'), this.refs.crMagpieHr,
								E('span', { 'class': 'n1-muted' }, '分'), this.refs.crMagpieMin
							])
						])
					])
				])
			])
		]);

		this.scheduleValidator = n1api.createFieldValidator([
			{
				el: this.refs.wdInterval,
				validate: function(v) {
					var n = parseIntStrict(v);
					return (isNaN(n) || n < 1 || n > 60) ? '探活间隔须为 1–60 的整数' : null;
				}
			},
			{
				el: this.refs.wdFail,
				validate: function(v) {
					var n = parseIntStrict(v);
					return (isNaN(n) || n < 1 || n > 10) ? '失败阈值须为 1–10 的整数' : null;
				}
			},
			{
				el: this.refs.wdCoolWin,
				validate: function(v) {
					var n = parseIntStrict(v);
					return (isNaN(n) || n < 60 || n > 86400) ? '冷却窗口须为 60–86400 的整数' : null;
				}
			},
			{
				el: this.refs.wdCoolMax,
				validate: function(v) {
					var n = parseIntStrict(v);
					return (isNaN(n) || n < 1 || n > 20) ? '最大重启数须为 1–20 的整数' : null;
				}
			},
			{
				el: this.refs.wdDnsDom,
				validate: function(v) {
					if (!v || !/^[A-Za-z0-9]([A-Za-z0-9._-]{0,251}[A-Za-z0-9])?$/.test(v))
						return '请输入合法域名（如 www.baidu.com）';
					return null;
				}
			},
			{
				el: this.refs.crRulesHr,
				validate: function(v) {
					var n = parseIntStrict(v);
					return (isNaN(n) || n < 0 || n > 23) ? '小时须为 00–23' : null;
				}
			},
			{
				el: this.refs.crRulesMin,
				validate: function(v) {
					var n = parseIntStrict(v);
					return (isNaN(n) || n < 0 || n > 59) ? '分钟须为 00–59' : null;
				}
			},
			{
				el: this.refs.crMagpieHr,
				validate: function(v) {
					var n = parseIntStrict(v);
					return (isNaN(n) || n < 0 || n > 23) ? '小时须为 00–23' : null;
				}
			},
			{
				el: this.refs.crMagpieMin,
				validate: function(v) {
					var n = parseIntStrict(v);
					return (isNaN(n) || n < 0 || n > 59) ? '分钟须为 00–59' : null;
				}
			}
		]);

		// Floating Action Dock (visible only on #schedule sub-tab)
		this.actionDock = n1api.createActionDock({
			dirtyText: '配置已同步',
			visible: false,
			ariaLabel: '守护与定时任务保存栏',
			actions: [
				{
					id: 'reset',
					label: '复位修改',
					variant: 'default',
					icon: 'restart',
					onClick: function() {
						if (self.data && self.data.ok) {
							self.populate();
							n1api.toast('已还原为当前已保存的配置', 'info');
						}
					}
				},
				{
					id: 'save',
					label: '保存并应用',
					variant: 'primary',
					icon: 'save',
					onClick: function() { self.handleSaveScheduleAll(); }
				}
			]
		});
		schedulePanel.appendChild(this.actionDock.el);

		// ===== Sub-tab 4: 脱敏配置快照 (#snapshot) =====
		this.refs.snapMeta = E('div', { 'class': 'n1-subcard n1-mono n1-muted' }, '检测中…');
		this.refs.snapFiles = E('pre', { 'class': 'n1-log-console', 'style': 'display:none;max-height:14rem' }, '');
		this.refs.snapDlBtn = E('button', {
			'type': 'button',
			'class': 'n1-btn',
			'disabled': 'disabled',
			'click': function(ev) { self.handleSnapshotDownload(ev); }
		}, [ n1api.icon('download', 14), E('span', {}, '下载快照 (.tar.gz)') ]);

		var snapshotPanel = E('div', {}, [
			E('section', { 'class': 'n1-card', 'aria-label': '脱敏配置快照' }, [
				E('div', { 'class': 'n1-card-head' }, [
					E('h3', { 'class': 'n1-card-title' }, [ n1api.icon('download', 16), E('span', {}, '脱敏配置快照归档') ]),
					E('span', { 'class': 'n1-badge ok' }, '全量脱敏 · 零二进制')
				]),
				E('div', { 'class': 'n1-card-body' }, [
					E('p', { 'class': 'n1-card-desc' }, '一键打包 N1 旁路由关键配置文件供迁移或故障排查。所有文件均经后端 redact_stream 过滤后打包。'),
					this.refs.snapMeta,
					E('div', { 'class': 'n1-grid-2' }, [
						E('div', { 'class': 'n1-subcard' }, [
							E('span', { 'class': 'n1-subcard-title' }, '包含文件（已脱敏）'),
							E('span', { 'class': 'n1-muted' }, 'mosdns/config.yaml 与自定义名单、tproxy.conf、setup-tproxy.sh、watchdog.conf、crontabs/root、脱敏 header.yaml 与 cloudflared/config.yml。')
						]),
						E('div', { 'class': 'n1-subcard' }, [
							E('span', { 'class': 'n1-subcard-title' }, '严格排除 / 抹除项'),
							E('span', { 'class': 'n1-muted' }, '全部大二进制程序、.api-secret / .sub-url / .web-key / .gateway-key / .tunnel-token、credentials/*.json、Tunnel UUID、mgk_* 密钥与 URL query Token。')
						])
					]),
					E('div', { 'class': 'n1-actions' }, [
						E('button', {
							'type': 'button',
							'class': 'n1-btn is-primary',
							'click': function(ev) { self.handleSnapshot(ev); }
						}, [ n1api.icon('save', 14), E('span', {}, '生成脱敏快照') ]),
						this.refs.snapDlBtn
					]),
					this.refs.snapFiles
				])
			])
		]);

		// ===== 3. Outlined Capsule Sub-tabs (#logs / #doctor / #schedule / #snapshot) =====
		var node = E('div', { 'class': 'cbi-map n1-shell' });
		this.subTabs = n1api.createSubTabs([
			{ id: 'logs',     label: '实时日志',     badge: String(LOG_SOURCES.length), badgeLevel: 'info', panel: logsPanel },
			{ id: 'doctor',   label: '全链路体检',   panel: doctorPanelWrap },
			{ id: 'schedule', label: '守护与定时任务', panel: schedulePanel },
			{ id: 'snapshot', label: '脱敏配置快照', panel: snapshotPanel }
		], {
			initial: 'logs',
			hashSync: true,
			ariaLabel: '运维与日志功能切换',
			onChange: function(tabId) {
				var onSched = (tabId === 'schedule');
				if (self.actionDock) self.actionDock.setVisible(onSched);
				if (onSched) node.classList.add('has-action-dock');
				else node.classList.remove('has-action-dock');
				if (tabId === 'logs' && self.refs.logPre) {
					window.requestAnimationFrame(function() {
						self.refs.logPre.scrollTop = self.refs.logPre.scrollHeight;
					});
				}
			}
		});

		// Hydrate Doctor badge if cached from Overview
		var cachedDoc = n1api.cacheGet('doctor_last', 600000);
		if (cachedDoc && cachedDoc.summary) {
			var ov = cachedDoc.summary.overall;
			this.subTabs.setBadge('doctor',
				ov === 'ok' ? (cachedDoc.summary.ok + '/8') : ((cachedDoc.summary.fail || cachedDoc.summary.warn) + ' 告警'),
				ov === 'ok' ? 'ok' : (ov === 'warn' ? 'warn' : 'bad'));
		}

		node.appendChild(this.shellHeader.el);
		node.appendChild(E('div', { 'class': 'n1-container' }, [
			actionBar,
			kpiGrid,
			this.subTabs.el,
			logsPanel,
			doctorPanelWrap,
			schedulePanel,
			snapshotPanel
		]));
		this.rootEl = node;

		// Instant session-cache echo + live refresh
		var cachedInfo = n1api.cacheGet('ops_info', 30000);
		if (cachedInfo && cachedInfo.ok) {
			this.data = cachedInfo;
			this.populate();
		}
		this.reloadInfo(true);
		this.loadLogs();

		return node;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
