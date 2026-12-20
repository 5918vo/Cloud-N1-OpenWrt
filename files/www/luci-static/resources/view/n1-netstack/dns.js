'use strict';
'require view';
'require n1-netstack.api as api';

/*
 * Tab 2: DNS 与分流（mosdns）— V4 Dark-First Graphite + Acid Lime
 * 单一顶栏刷新入口 + 单服务控制条 + 4 列骨架屏 KPI + 3 个框线胶囊子标签
 * （状态与拨测 #diag / 核心参数 #config / 自定义规则 & YAML #rules）+ 底部悬浮操作栏。
 */

var CACHE_KEY = 'dns';
var CACHE_TTL_MS = 30000;

var CACHE_TAGS = [
	{ id: 'cache_cn',       title: '国内缓存', tag: 'cache_cn',       icon: 'dns' },
	{ id: 'cache_global',   title: '境外缓存', tag: 'cache_global',   icon: 'shield' },
	{ id: 'cache_fallback', title: '兜底缓存', tag: 'cache_fallback', icon: 'activity' }
];

var DIAG_PRESETS = [
	{ label: '百度 (国内)',    domain: 'www.baidu.com' },
	{ label: 'Google (境外)',  domain: 'www.google.com' },
	{ label: 'B 站 PCDN',      domain: 'mcdn.bilivideo.com' },
	{ label: 'B 站 estgoss',   domain: 'upos-sz-estgoss.bilivideo.com' }
];

function clearNode(el) {
	if (!el) return;
	while (el.firstChild) el.removeChild(el.firstChild);
}

function parseStrictInt(val) {
	var s = String(val === undefined || val === null ? '' : val).trim();
	if (!/^\d+$/.test(s)) return NaN;
	return Number(s);
}

function isValidIpv4(ip) {
	if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(ip)) return false;
	var parts = ip.split('.');
	for (var i = 0; i < 4; i++) {
		if (parts[i].length > 1 && parts[i].charAt(0) === '0') return false;
		var n = Number(parts[i]);
		if (n < 0 || n > 255) return false;
	}
	return true;
}

function isValidCidr4(cidr) {
	var idx = cidr.indexOf('/');
	if (idx <= 0) return false;
	var ip = cidr.slice(0, idx);
	var maskStr = cidr.slice(idx + 1);
	if (!isValidIpv4(ip)) return false;
	var mask = parseStrictInt(maskStr);
	return !isNaN(mask) && mask >= 0 && mask <= 32;
}

function isValidListen(addr) {
	var s = String(addr || '').trim();
	var lastColon = s.lastIndexOf(':');
	if (lastColon < 0) return false;
	var host = s.slice(0, lastColon);
	var port = parseStrictInt(s.slice(lastColon + 1));
	if (isNaN(port) || port < 1 || port > 65535) return false;
	if (!host) return true;
	if (host.charAt(0) === '[' && host.charAt(host.length - 1) === ']')
		return /^\[[0-9a-fA-F:]+\]$/.test(host);
	return isValidIpv4(host);
}

function isValidUpstream(u) {
	return /^(https|tls|udp|tcp):\/\/[A-Za-z0-9._:/?=&%-]+$/.test(u);
}

function isValidDomain(d) {
	return /^[A-Za-z0-9]([A-Za-z0-9._-]{0,251}[A-Za-z0-9])?$/.test(d);
}

function countRuleLines(text) {
	return String(text || '')
		.split(/\r?\n/)
		.map(function(l) { return l.trim(); })
		.filter(function(l) { return l.length > 0 && l.charAt(0) !== '#'; })
		.length;
}

function validateDomainListClient(text, filename) {
	var raw = String(text || '');
	if (/<html|<script|<!doctype/i.test(raw))
		return filename + ' 不能包含 HTML 或脚本内容';
	var lines = raw.split(/\r?\n/);
	var ruleRe = /^((full|domain|keyword|regexp):)?[A-Za-z0-9._*^$+?()\[\]|\\\/-]+(\s*#.*)?$/;
	for (var i = 0; i < lines.length; i++) {
		var line = lines[i].trim();
		if (!line || line.charAt(0) === '#') continue;
		if (!ruleRe.test(line))
			return filename + ' 第 ' + (i + 1) + ' 行格式异常：' + line.slice(0, 48);
	}
	return null;
}

return view.extend({
	data: null,
	refs: {},
	guard: null,
	rootEl: null,
	queryBusy: false,
	configDirty: false,
	rulesDirty: false,
	savedConfig: null,

	load: function() {
		return Promise.resolve(null);
	},

	getConfigFormState: function() {
		return {
			listen: (this.refs.listen.value || '').trim(),
			log_level: this.refs.logLevel.value || 'warn',
			cn_upstreams: api.splitLines(this.refs.cnUpstreams.value),
			global_upstreams: api.splitLines(this.refs.globalUpstreams.value),
			cache_cn_ttl: (this.refs.ttlCn.value || '').trim(),
			cache_global_ttl: (this.refs.ttlGlobal.value || '').trim(),
			cache_fallback_ttl: (this.refs.ttlFallback.value || '').trim(),
			block_gfw_aaaa: !!this.refs.blockGfwAaaa.checked,
			block_bilivideo_aaaa: !!this.refs.blockBiliAaaa.checked,
			estgoss_ecs_enabled: !!this.refs.estgossEcs.checked,
			estgoss_ecs_subnet: (this.refs.estgossSubnet.value || '').trim()
		};
	},

	applyConfigToForm: function(cfg) {
		cfg = cfg || {};
		this.refs.listen.value = cfg.listen || '0.0.0.0:53';
		this.refs.logLevel.value = cfg.log_level || 'warn';
		this.refs.cnUpstreams.value = (cfg.cn_upstreams || []).join('\n');
		this.refs.globalUpstreams.value = (cfg.global_upstreams || []).join('\n');
		this.refs.ttlCn.value = (cfg.cache_cn_ttl !== undefined && cfg.cache_cn_ttl !== null) ? String(cfg.cache_cn_ttl) : '1800';
		this.refs.ttlGlobal.value = (cfg.cache_global_ttl !== undefined && cfg.cache_global_ttl !== null) ? String(cfg.cache_global_ttl) : '86400';
		this.refs.ttlFallback.value = (cfg.cache_fallback_ttl !== undefined && cfg.cache_fallback_ttl !== null) ? String(cfg.cache_fallback_ttl) : '1800';
		this.refs.blockGfwAaaa.checked = !!cfg.block_gfw_aaaa;
		this.refs.blockBiliAaaa.checked = !!cfg.block_bilivideo_aaaa;
		this.refs.estgossEcs.checked = !!cfg.estgoss_ecs_enabled;
		this.refs.estgossSubnet.value = cfg.estgoss_ecs_subnet || '120.233.0.0/16';
		this.syncEcsInputState();
		this.savedConfig = this.getConfigFormState();
		if (this.refs.validator) this.refs.validator.clearAll();
		this.syncConfigDirty();
	},

	syncEcsInputState: function() {
		var enabled = !!this.refs.estgossEcs.checked;
		this.refs.estgossSubnet.disabled = !enabled;
		if (!enabled && this.refs.validator)
			this.refs.validator.setError(this.refs.estgossSubnet, null);
	},

	syncConfigDirty: function() {
		var dirty = false;
		if (this.savedConfig) {
			dirty = JSON.stringify(this.getConfigFormState()) !== JSON.stringify(this.savedConfig);
		}
		this.configDirty = dirty;
		if (this.refs.actionDock) {
			this.refs.actionDock.setDirty(dirty, dirty ? '核心参数有未保存修改' : '核心参数已同步');
			this.refs.actionDock.setDisabled('reset', !dirty);
		}
		if (this.refs.subTabs) {
			this.refs.subTabs.setBadge('config', dirty ? '未保存' : null, dirty ? 'warn' : '');
		}
	},

	updateRuleCounts: function() {
		var blCnt = countRuleLines(this.refs.blacklist.value);
		var cnCnt = countRuleLines(this.refs.customCn.value);
		var gfwCnt = countRuleLines(this.refs.customGfw.value);
		this.refs.blCount.textContent = blCnt + ' 条规则';
		this.refs.cnCount.textContent = cnCnt + ' 条规则';
		this.refs.gfwCount.textContent = gfwCnt + ' 条规则';
	},

	syncActionDockVisibility: function(tabId) {
		var showDock = (tabId === 'config');
		if (this.refs.actionDock) this.refs.actionDock.setVisible(showDock);
		if (this.rootEl) {
			if (showDock) this.rootEl.classList.add('has-action-dock');
			else this.rootEl.classList.remove('has-action-dock');
		}
	},

	reloadData: function(showSpin, opts) {
		var self = this;
		opts = opts || {};
		var seq = this.guard.next();
		if (showSpin && this.refs.shellHeader)
			this.refs.shellHeader.setRefreshing(true);

		return api.call('dns-info').then(function(d) {
			if (!self.guard.isMounted(self.rootEl) || !self.guard.isCurrent(seq))
				return d;
			if (self.refs.shellHeader)
				self.refs.shellHeader.setRefreshing(false);
			self.data = d || {};
			if (d && d.ok)
				api.cacheSet(CACHE_KEY, d);
			self.populate({ forceForms: !!opts.forceForms });
			return d;
		}).catch(function(err) {
			if (!self.guard.isMounted(self.rootEl) || !self.guard.isCurrent(seq))
				return null;
			if (self.refs.shellHeader)
				self.refs.shellHeader.setRefreshing(false);
			api.toast('读取 mosdns 状态失败：' + ((err && err.message) || '请稍后重试'), 'danger');
			return null;
		});
	},

	populate: function(opts) {
		opts = opts || {};
		var d = this.data || {};
		var self = this;

		if (!d.ok) {
			if (this.refs.shellHeader)
				this.refs.shellHeader.setStatus('bad', '连接异常');
			if (this.refs.svcStateBadge) {
				this.refs.svcStateBadge.className = 'n1-badge bad';
				this.refs.svcStateBadge.textContent = '状态读取失败';
			}
			CACHE_TAGS.forEach(function(ct) {
				var kpi = self.refs.kpis[ct.id];
				if (!kpi) return;
				kpi.setValue('异常');
				kpi.setBadge('读取失败', 'bad');
				kpi.setMeta(d.message || '无法读取指标', '请点击顶栏刷新重试');
			});
			if (this.refs.kpis.rules) {
				this.refs.kpis.rules.setValue('—');
				this.refs.kpis.rules.setBadge('异常', 'bad');
				this.refs.kpis.rules.setMeta('无法获取规则文件信息', '');
			}
			if (!opts.fromCache)
				api.toast('无法加载 mosdns 状态：' + (d.message || '请检查服务运行状态并重试'), 'danger');
			return;
		}

		var svc = d.service || {};
		var cfg = d.config || {};
		var isUp = !!svc.running;
		var listenAddr = cfg.listen || '0.0.0.0:53';
		var listenPort = listenAddr.indexOf(':') >= 0 ? listenAddr.slice(listenAddr.lastIndexOf(':') + 1) : '53';

		if (this.refs.shellHeader) {
			this.refs.shellHeader.setStatus(isUp ? 'ok' : 'bad', isUp ? '运行中' : '服务离线');
			this.refs.shellHeader.setMetaPill(isUp ? ('mosdns :' + listenPort + ' 运行中') : 'mosdns 已停止');
		}
		if (this.refs.svcStateBadge) {
			this.refs.svcStateBadge.className = 'n1-badge ' + (isUp ? 'ok' : 'bad');
			this.refs.svcStateBadge.textContent = isUp ? ('DNS 解析正常 (:' + listenPort + ')') : 'mosdns 已停止';
		}

		var metrics = d.metrics || {};
		var caches = metrics.caches || {};
		var totalQueries = 0;

		CACHE_TAGS.forEach(function(ct) {
			var m = caches[ct.id] || {};
			var kpi = self.refs.kpis[ct.id];
			if (!kpi) return;
			totalQueries += (parseInt(m.query_total, 10) || 0);
			if (!metrics.reachable) {
				kpi.setBadge(':9090 不可达', 'bad');
				kpi.setValue('离线');
				kpi.setMeta('127.0.0.1:9090/metrics 未响应', ct.tag);
				return;
			}
			var rateNum = typeof m.hit_rate === 'number' ? m.hit_rate : 0;
			kpi.setBadge(ct.tag, rateNum >= 50 ? 'ok' : 'info');
			kpi.setValue(rateNum.toFixed(1) + '%');
			kpi.setMeta(
				'查询 ' + api.fmtNum(m.query_total || 0) + ' · 命中 ' + api.fmtNum(m.hit_total || 0),
				'惰性 ' + api.fmtNum(m.lazy_hit_total || 0) + ' · 条目 ' + api.fmtNum(m.size_current || 0)
			);
		});

		if (!this.refs.svcStrip.isBusy()) {
			this.refs.svcStrip.update(svc, metrics.reachable
				? ('累计查询 ' + api.fmtNum(totalQueries) + ' · 预检 + :' + listenPort + ' 端口存活事务保护')
				: ('配置变更采用预检 + 备份 + :' + listenPort + ' 端口存活校验事务'));
		}

		var ruleFiles = Array.isArray(d.rule_files) ? d.rule_files : [];
		var totalLines = 0;
		var existingCnt = 0;
		var latestUpd = '';
		ruleFiles.forEach(function(rf) {
			if (rf.exists) {
				existingCnt += 1;
				totalLines += (parseInt(rf.lines, 10) || 0);
				if (rf.updated_at && (!latestUpd || rf.updated_at > latestUpd))
					latestUpd = rf.updated_at;
			}
		});

		if (this.refs.kpis.rules) {
			var allReady = ruleFiles.length > 0 && existingCnt === ruleFiles.length;
			this.refs.kpis.rules.setBadge(existingCnt + '/' + ruleFiles.length + ' 文件就绪', allReady ? 'ok' : 'warn');
			this.refs.kpis.rules.setValue(api.fmtNum(totalLines) + ' 行');
			this.refs.kpis.rules.setMeta(
				'覆盖国内 / 境外 / 去广告与自定义规则集',
				latestUpd ? ('最近更新 ' + latestUpd) : '暂无规则更新时间'
			);
		}

		if (this.refs.subTabs) {
			this.refs.subTabs.setBadge('diag', existingCnt + '/' + ruleFiles.length, existingCnt === ruleFiles.length ? 'ok' : 'warn');
		}

		clearNode(this.refs.ruleTbody);
		if (!ruleFiles.length) {
			this.refs.ruleTbody.appendChild(E('tr', {}, [
				E('td', { 'colspan': '5' }, [
					api.emptyState({
						icon: 'dns',
						title: '暂无规则文件记录',
						desc: '可前往总览页点击「更新规则与订阅」拉取最新分流规则。'
					})
				])
			]));
		}
		else {
			ruleFiles.forEach(function(rf) {
				self.refs.ruleTbody.appendChild(E('tr', {}, [
					E('td', { 'data-label': '规则文件', 'class': 'n1-mono', 'style': 'font-weight:600' }, rf.name || '—'),
					E('td', { 'data-label': '用途' }, rf.desc || '—'),
					E('td', { 'data-label': '行数', 'class': 'n1-mono' }, rf.exists ? api.fmtNum(rf.lines) : E('span', { 'class': 'n1-badge warn' }, '缺失')),
					E('td', { 'data-label': '大小', 'class': 'n1-mono' }, rf.exists ? api.fmtBytes(rf.bytes) : '—'),
					E('td', { 'data-label': '更新时间', 'class': 'n1-mono n1-muted' }, rf.updated_at || '—')
				]));
			});
		}

		if (opts.forceForms || !this.configDirty) {
			this.applyConfigToForm(cfg);
		}

		var cr = d.custom_rules || {};
		if (opts.forceForms || !this.rulesDirty) {
			this.refs.blacklist.value = cr.blacklist || '';
			this.refs.customCn.value = cr.custom_cn || '';
			this.refs.customGfw.value = cr.custom_gfw || '';
			this.rulesDirty = false;
			this.updateRuleCounts();
		}
		if (opts.forceForms || document.activeElement !== this.refs.rawYaml) {
			this.refs.rawYaml.value = d.raw_yaml || '';
		}

		var totalCustom = countRuleLines(cr.blacklist) + countRuleLines(cr.custom_cn) + countRuleLines(cr.custom_gfw);
		if (this.refs.subTabs) {
			this.refs.subTabs.setBadge('rules', totalCustom + ' 条', 'info');
		}
	},

	setDiagBusy: function(busy) {
		this.queryBusy = !!busy;
		if (this.refs.diagBtn) this.refs.diagBtn.disabled = !!busy;
		(this.refs.presetBtns || []).forEach(function(b) {
			b.disabled = !!busy;
		});
	},

	renderDiagResult: function(res) {
		clearNode(this.refs.diagResultBox);
		if (!res || !res.ok) {
			this.refs.diagResultBox.appendChild(E('div', { 'class': 'n1-alert bad', 'style': 'margin-bottom:0' }, [
				api.icon('error', 16),
				E('span', {}, '查询失败：' + ((res && res.message) || '请确认 mosdns 正在运行'))
			]));
			return;
		}

		var aList = Array.isArray(res.a) ? res.a : [];
		var aaaaList = Array.isArray(res.aaaa) ? res.aaaa : [];

		var aChips = aList.length
			? aList.map(function(ip) { return E('span', { 'class': 'n1-badge ok n1-mono' }, ip); })
			: [ E('span', { 'class': 'n1-badge warn' }, '无 A 记录') ];

		var aaaaChips = aaaaList.length
			? aaaaList.map(function(ip) { return E('span', { 'class': 'n1-badge info n1-mono' }, ip); })
			: [ E('span', { 'class': 'n1-badge' }, '无 AAAA 记录 / 已过滤') ];

		var rawText = [
			'=== A (' + (res.latency_a_ms || 0) + ' ms) ===',
			(res.raw_a || '').trim() || '(无原始输出)',
			'',
			'=== AAAA (' + (res.latency_aaaa_ms || 0) + ' ms) ===',
			(res.raw_aaaa || '').trim() || '(无原始输出)'
		].join('\n');

		this.refs.diagResultBox.appendChild(E('div', { 'class': 'n1-subcard' }, [
			E('div', { 'class': 'n1-subcard-head' }, [
				E('span', { 'class': 'n1-subcard-title n1-mono' }, (res.domain || '') + ' @ ' + (res.server || '127.0.0.1:53')),
				E('span', { 'class': 'n1-badge accent' }, '总耗时 ' + ((res.latency_a_ms || 0) + (res.latency_aaaa_ms || 0)) + ' ms')
			]),
			E('div', { 'class': 'n1-inline-row' }, [
				E('span', { 'class': 'n1-badge is-sq' }, 'A'),
				E('span', { 'class': 'n1-muted n1-mono' }, (res.latency_a_ms || 0) + ' ms')
			].concat(aChips)),
			E('div', { 'class': 'n1-inline-row' }, [
				E('span', { 'class': 'n1-badge is-sq' }, 'AAAA'),
				E('span', { 'class': 'n1-muted n1-mono' }, (res.latency_aaaa_ms || 0) + ' ms')
			].concat(aaaaChips)),
			E('details', { 'class': 'n1-details', 'style': 'margin-bottom:0;margin-top:4px;padding:10px 12px' }, [
				E('summary', {}, [
					E('span', { 'class': 'n1-inline-row' }, [
						api.icon('terminal', 14),
						E('span', {}, '展开原始 nslookup 输出')
					]),
					E('span', { 'class': 'n1-details-chevron', 'aria-hidden': 'true' }, [ api.icon('chevron-right', 14) ])
				]),
				E('div', { 'class': 'n1-details-body' }, [
					E('pre', { 'class': 'n1-log', 'style': 'max-height:16rem' }, rawText)
				])
			])
		]));
	},

	runQuery: function(domainOverride) {
		var self = this;
		if (this.queryBusy) return;
		if (typeof domainOverride === 'string') {
			this.refs.diagDomain.value = domainOverride;
		}
		var domain = (this.refs.diagDomain.value || '').trim();
		if (!domain || !isValidDomain(domain)) {
			this.refs.diagDomain.setAttribute('aria-invalid', 'true');
			this.refs.diagErr.textContent = !domain ? '请输入要诊断的域名，例如 www.google.com' : '域名格式无效，请仅输入合法域名（不含协议与路径）';
			this.refs.diagErr.style.display = '';
			this.refs.diagDomain.focus();
			return;
		}
		this.refs.diagDomain.removeAttribute('aria-invalid');
		this.refs.diagErr.style.display = 'none';

		this.setDiagBusy(true);
		clearNode(this.refs.diagResultBox);
		this.refs.diagResultBox.appendChild(E('div', { 'class': 'n1-subcard' }, [
			E('div', { 'class': 'n1-inline-row' }, [
				api.icon('refresh', 14, 'n1-spin'),
				E('span', { 'class': 'n1-muted n1-mono' }, '正在向本地 mosdns 查询 ' + domain + '（A 与 AAAA）…')
			])
		]));

		api.call('dns-query', [ domain ]).then(function(res) {
			self.setDiagBusy(false);
			if (!self.guard.isMounted(self.rootEl)) return;
			self.renderDiagResult(res);
		}).catch(function(err) {
			self.setDiagBusy(false);
			if (!self.guard.isMounted(self.rootEl)) return;
			self.renderDiagResult({ ok: false, message: (err && err.message) || '查询请求异常' });
		});
	},

	handleSaveConfig: function() {
		var self = this;
		if (!this.refs.validator.validateAll()) {
			api.toast('请先修正标红的配置字段', 'warning');
			return;
		}

		var ttlCn = parseStrictInt(this.refs.ttlCn.value);
		var ttlGlobal = parseStrictInt(this.refs.ttlGlobal.value);
		var ttlFallback = parseStrictInt(this.refs.ttlFallback.value);
		var payload = {
			listen: (this.refs.listen.value || '').trim(),
			log_level: this.refs.logLevel.value,
			cn_upstreams: api.splitLines(this.refs.cnUpstreams.value),
			global_upstreams: api.splitLines(this.refs.globalUpstreams.value),
			cache_cn_ttl: ttlCn,
			cache_global_ttl: ttlGlobal,
			cache_fallback_ttl: ttlFallback,
			block_gfw_aaaa: !!this.refs.blockGfwAaaa.checked,
			block_bilivideo_aaaa: !!this.refs.blockBiliAaaa.checked,
			estgoss_ecs_enabled: !!this.refs.estgossEcs.checked,
			estgoss_ecs_subnet: (this.refs.estgossSubnet.value || '').trim()
		};

		api.confirm(
			'保存并应用 mosdns 核心参数？',
			'系统会先校验 YAML 语法并保留 .bak 备份，随后平滑重启 mosdns 并验证监听端口存活；若探测失败会自动回滚。',
			'保存并应用',
			'primary',
			function() {
				self.refs.actionDock.setBusy('save', true, '校验应用中…');
				self.refs.actionDock.setDisabled('reset', true);
				api.callJson('dns-save-config', payload).then(function(res) {
					self.refs.actionDock.setBusy('save', false);
					api.toast((res && res.message) || (res && res.ok ? 'mosdns 配置已保存并生效' : '保存失败，请检查参数格式'), (res && res.ok) ? 'ok' : 'danger');
					if (res && res.ok) {
						api.cacheClear(CACHE_KEY);
						return self.reloadData(false, { forceForms: true });
					}
					self.syncConfigDirty();
				}).catch(function(err) {
					self.refs.actionDock.setBusy('save', false);
					self.syncConfigDirty();
					api.toast('保存请求异常：' + ((err && err.message) || '请稍后重试'), 'danger');
				});
			}
		);
	},

	handleSaveRules: function(btn) {
		var self = this;
		var bl = this.refs.blacklist.value || '';
		var ccn = this.refs.customCn.value || '';
		var cgfw = this.refs.customGfw.value || '';

		var badMsg = validateDomainListClient(bl, 'blacklist.txt')
			|| validateDomainListClient(ccn, 'custom_cn.txt')
			|| validateDomainListClient(cgfw, 'custom_gfw.txt');
		if (badMsg) {
			this.refs.rulesErr.textContent = badMsg;
			this.refs.rulesErr.style.display = '';
			api.toast(badMsg, 'warning');
			return;
		}
		this.refs.rulesErr.style.display = 'none';

		api.confirm(
			'保存自定义分流规则？',
			'将校验 blacklist.txt、custom_cn.txt 与 custom_gfw.txt 语法并平滑重启 mosdns（自动探测当前监听端口），异常时自动回滚。',
			'校验并保存规则',
			'primary',
			function() {
				btn.disabled = true;
				api.callJson('dns-save-rules', {
					blacklist: bl,
					custom_cn: ccn,
					custom_gfw: cgfw
				}).then(function(res) {
					btn.disabled = false;
					api.toast((res && res.message) || (res && res.ok ? '自定义规则已保存生效' : '规则保存失败，请检查域名语法'), (res && res.ok) ? 'ok' : 'danger');
					if (res && res.ok) {
						api.cacheClear(CACHE_KEY);
						return self.reloadData(false, { forceForms: true });
					}
				}).catch(function(err) {
					btn.disabled = false;
					api.toast('保存规则异常：' + ((err && err.message) || '请稍后重试'), 'danger');
				});
			}
		);
	},

	handleSaveRaw: function(btn) {
		var self = this;
		var content = (this.refs.rawYaml.value || '').trim();
		if (!content) {
			api.toast('原始 YAML 内容不能为空', 'warning');
			this.refs.rawYaml.focus();
			return;
		}

		api.confirm(
			'应用原始 mosdns/config.yaml？',
			'应用前会通过 mosdns config conv 校验结构与插件依赖，替换后验证实际监听端口存活，失败则自动回滚。',
			'校验并应用',
			'primary',
			function() {
				btn.disabled = true;
				api.callJson('dns-save-raw', { content: self.refs.rawYaml.value || '' }).then(function(res) {
					btn.disabled = false;
					api.toast((res && res.message) || (res && res.ok ? '原始 YAML 已生效' : 'YAML 校验失败，已拒绝写入'), (res && res.ok) ? 'ok' : 'danger');
					if (res && res.ok) {
						api.cacheClear(CACHE_KEY);
						return self.reloadData(false, { forceForms: true });
					}
				}).catch(function(err) {
					btn.disabled = false;
					api.toast('应用 YAML 异常：' + ((err && err.message) || '请稍后重试'), 'danger');
				});
			}
		);
	},

	handleRestoreDefault: function(btn) {
		var self = this;
		api.confirm(
			'恢复 mosdns 默认模板？',
			'当前 config.yaml 会被备份为 config.yaml.bak，并替换为固件内置默认模板，随后重启验证监听端口存活。此操作将覆盖您在 YAML 中的自定义配置。',
			'确认恢复默认模板',
			'danger',
			function() {
				btn.disabled = true;
				api.call('dns-restore-default').then(function(res) {
					btn.disabled = false;
					api.toast((res && res.message) || (res && res.ok ? '已恢复默认模板' : '恢复失败，请查看日志'), (res && res.ok) ? 'ok' : 'danger');
					if (res && res.ok) {
						api.cacheClear(CACHE_KEY);
						return self.reloadData(false, { forceForms: true });
					}
				}).catch(function(err) {
					btn.disabled = false;
					api.toast('恢复默认模板异常：' + ((err && err.message) || '请稍后重试'), 'danger');
				});
			}
		);
	},

	render: function() {
		var self = this;
		this.data = {};
		this.refs = { kpis: {}, presetBtns: [] };
		this.guard = api.createRequestGuard();
		this.queryBusy = false;
		this.configDirty = false;
		this.rulesDirty = false;
		this.savedConfig = null;

		var ids = {
			diag: api.uid('dns-diag'),
			diagErr: api.uid('dns-diag-err'),
			listen: api.uid('dns-listen'),
			logLevel: api.uid('dns-loglvl'),
			cnUp: api.uid('dns-cnup'),
			glUp: api.uid('dns-glup'),
			ttlCn: api.uid('dns-ttlcn'),
			ttlGl: api.uid('dns-ttlgl'),
			ttlFb: api.uid('dns-ttlfb'),
			ecsSub: api.uid('dns-ecssub'),
			bl: api.uid('dns-bl'),
			ccn: api.uid('dns-ccn'),
			cgfw: api.uid('dns-cgfw'),
			raw: api.uid('dns-raw')
		};

		this.refs.shellHeader = api.renderShellHeader('dns', {
			statusLevel: 'ok',
			statusText: '检测中',
			refreshText: '刷新',
			refreshLabel: '刷新 DNS 与规则状态',
			metaPillText: 'mosdns :53',
			onRefresh: function() { self.reloadData(true); }
		});

		this.refs.svcStateBadge = E('span', { 'class': 'n1-badge' }, '检测中…');

		var actionBar = E('div', { 'class': 'n1-actionbar' }, [
			E('div', { 'class': 'n1-subtitle-wrap' }, [
				E('p', { 'class': 'n1-subtitle' }, '管理 mosdns 双缓存分流引擎、实时域名拨测、国内外 DoH 上游与自定义规则集'),
				this.refs.svcStateBadge
			])
		]);

		this.refs.svcStrip = api.createServiceStrip('mosdns', {
			single: true,
			onChanged: function() {
				api.cacheClear(CACHE_KEY);
				self.reloadData(false);
			}
		});

		// 4-Column Compact KPI Grid (Loading skeleton by default)
		var kpiNodes = CACHE_TAGS.map(function(ct) {
			var kpi = api.createKpiCard({
				title: ct.title,
				icon: ct.icon,
				loading: true,
				compact: true
			});
			self.refs.kpis[ct.id] = kpi;
			return kpi.el;
		});

		this.refs.kpis.rules = api.createKpiCard({
			title: '分流规则集',
			icon: 'server',
			loading: true,
			compact: true
		});
		kpiNodes.push(this.refs.kpis.rules.el);

		var kpiGrid = E('section', { 'class': 'n1-kpi-grid cols-4', 'aria-label': 'DNS 缓存与规则核心指标' }, kpiNodes);

		/* ===== Subtab 1: 状态与拨测 (#diag) ===== */
		this.refs.diagErr = E('div', { 'id': ids.diagErr, 'class': 'n1-field-error', 'style': 'display:none' }, '');
		this.refs.diagDomain = E('input', {
			'id': ids.diag,
			'type': 'text',
			'class': 'n1-input is-mono',
			'value': 'www.baidu.com',
			'placeholder': '输入要拨测的域名，例如 www.google.com',
			'aria-describedby': ids.diagErr,
			'input': function() {
				if (self.refs.diagDomain.getAttribute('aria-invalid') === 'true') {
					self.refs.diagDomain.removeAttribute('aria-invalid');
					self.refs.diagErr.style.display = 'none';
				}
			},
			'keydown': function(ev) {
				if (ev.key === 'Enter') {
					ev.preventDefault();
					self.runQuery();
				}
			}
		});
		this.refs.diagBtn = E('button', {
			'type': 'button',
			'class': 'n1-btn is-primary',
			'click': function() { self.runQuery(); }
		}, [ api.icon('search', 14), E('span', {}, '查询解析') ]);

		var presetRow = E('div', { 'class': 'n1-inline-row' }, [
			E('span', { 'class': 'n1-muted' }, '快捷直查：')
		].concat(DIAG_PRESETS.map(function(p) {
			var b = E('button', {
				'type': 'button',
				'class': 'n1-btn is-sm',
				'title': '点击立即拨测 ' + p.domain,
				'click': function() { self.runQuery(p.domain); }
			}, [ api.icon('bolt', 12), E('span', {}, p.label) ]);
			self.refs.presetBtns.push(b);
			return b;
		})));

		this.refs.diagResultBox = E('div', { 'aria-live': 'polite' }, [
			E('div', { 'class': 'n1-subcard' }, [
				E('span', { 'class': 'n1-muted' }, '点击上方任意快捷域名或输入目标域名后按「查询解析」，实时检测本地 mosdns 的 A / AAAA 返回与延迟。')
			])
		]);

		this.refs.ruleTbody = E('tbody', {}, api.skeletonRows(5, 4));

		var diagPanel = E('div', {}, [
			E('section', { 'class': 'n1-card', 'aria-label': '内置 DNS 实时拨测' }, [
				E('div', { 'class': 'n1-card-head' }, [
					E('h3', { 'class': 'n1-card-title' }, [ api.icon('search', 16), '内置 DNS 实时拨测' ]),
					E('span', { 'class': 'n1-muted' }, '直查本地 mosdns · 返回 A / AAAA 与延迟')
				]),
				E('div', { 'class': 'n1-card-body' }, [
					E('div', { 'class': 'n1-field-body' }, [
						E('label', { 'for': ids.diag, 'class': 'n1-sr-only' }, '拨测域名'),
						E('div', { 'class': 'n1-inline-row' }, [
							this.refs.diagDomain,
							this.refs.diagBtn
						]),
						this.refs.diagErr
					]),
					presetRow,
					this.refs.diagResultBox
				])
			]),
			E('section', { 'class': 'n1-card', 'aria-label': '分流规则文件状态' }, [
				E('div', { 'class': 'n1-card-head' }, [
					E('h3', { 'class': 'n1-card-title' }, [ api.icon('dns', 16), '分流规则文件状态' ]),
					E('span', { 'class': 'n1-muted' }, '6 份核心规则集 · 自动统计行数与更新时间')
				]),
				E('div', { 'class': 'n1-card-body' }, [
					E('div', { 'class': 'n1-table-wrap' }, [
						E('table', { 'class': 'n1-table is-card-mobile' }, [
							E('thead', {}, [
								E('tr', {}, [
									E('th', {}, '规则文件'),
									E('th', {}, '用途'),
									E('th', {}, '行数'),
									E('th', {}, '大小'),
									E('th', {}, '更新时间')
								])
							]),
							this.refs.ruleTbody
						])
					])
				])
			])
		]);

		/* ===== Subtab 2: 核心参数 (#config) ===== */
		var onCfgInput = function() { self.syncConfigDirty(); };

		this.refs.listen = E('input', {
			'id': ids.listen, 'type': 'text', 'class': 'n1-input is-mono',
			'placeholder': '0.0.0.0:53', 'input': onCfgInput
		});
		this.refs.logLevel = E('select', {
			'id': ids.logLevel, 'class': 'n1-select', 'change': onCfgInput
		}, [
			E('option', { 'value': 'debug' }, 'debug（调试）'),
			E('option', { 'value': 'info' }, 'info（信息）'),
			E('option', { 'value': 'warn' }, 'warn（警告 · 推荐）'),
			E('option', { 'value': 'error' }, 'error（仅错误）')
		]);
		this.refs.cnUpstreams = E('textarea', {
			'id': ids.cnUp, 'class': 'n1-textarea is-sm', 'spellcheck': 'false',
			'placeholder': 'https://dns.alidns.com/dns-query', 'input': onCfgInput
		});
		this.refs.globalUpstreams = E('textarea', {
			'id': ids.glUp, 'class': 'n1-textarea is-sm', 'spellcheck': 'false',
			'placeholder': 'https://dns.google/dns-query', 'input': onCfgInput
		});
		this.refs.ttlCn = E('input', {
			'id': ids.ttlCn, 'type': 'number', 'class': 'n1-input is-mono',
			'min': '60', 'max': '604800', 'input': onCfgInput
		});
		this.refs.ttlGlobal = E('input', {
			'id': ids.ttlGl, 'type': 'number', 'class': 'n1-input is-mono',
			'min': '60', 'max': '604800', 'input': onCfgInput
		});
		this.refs.ttlFallback = E('input', {
			'id': ids.ttlFb, 'type': 'number', 'class': 'n1-input is-mono',
			'min': '60', 'max': '604800', 'input': onCfgInput
		});
		this.refs.blockGfwAaaa = E('input', { 'type': 'checkbox', 'change': onCfgInput });
		this.refs.blockBiliAaaa = E('input', { 'type': 'checkbox', 'change': onCfgInput });
		this.refs.estgossEcs = E('input', {
			'type': 'checkbox',
			'change': function() {
				self.syncEcsInputState();
				self.syncConfigDirty();
			}
		});
		this.refs.estgossSubnet = E('input', {
			'id': ids.ecsSub, 'type': 'text', 'class': 'n1-input is-mono',
			'aria-label': 'ECS 子网 CIDR', 'placeholder': '120.233.0.0/16', 'input': onCfgInput
		});

		this.refs.validator = api.createFieldValidator([
			{
				el: this.refs.listen,
				validate: function(v) {
					if (!v) return '监听地址不能为空（示例 0.0.0.0:53）';
					return isValidListen(v) ? null : '监听地址格式无效（须为 IP:端口，端口 1~65535）';
				}
			},
			{
				el: this.refs.cnUpstreams,
				validate: function(v) {
					var list = api.splitLines(v);
					if (!list.length) return '国内 DoH 上游至少填写 1 条地址';
					for (var i = 0; i < list.length; i++) {
						if (!isValidUpstream(list[i]))
							return '国内上游地址无效：' + list[i];
					}
					return null;
				}
			},
			{
				el: this.refs.globalUpstreams,
				validate: function(v) {
					var list = api.splitLines(v);
					if (!list.length) return '境外 DoH 上游至少填写 1 条地址';
					for (var i = 0; i < list.length; i++) {
						if (!isValidUpstream(list[i]))
							return '境外上游地址无效：' + list[i];
					}
					return null;
				}
			},
			{
				el: this.refs.ttlCn,
				validate: function(v) {
					var n = parseStrictInt(v);
					return (!isNaN(n) && n >= 60 && n <= 604800) ? null : '请输入 60 ~ 604800 之间的整数（秒）';
				}
			},
			{
				el: this.refs.ttlGlobal,
				validate: function(v) {
					var n = parseStrictInt(v);
					return (!isNaN(n) && n >= 60 && n <= 604800) ? null : '请输入 60 ~ 604800 之间的整数（秒）';
				}
			},
			{
				el: this.refs.ttlFallback,
				validate: function(v) {
					var n = parseStrictInt(v);
					return (!isNaN(n) && n >= 60 && n <= 604800) ? null : '请输入 60 ~ 604800 之间的整数（秒）';
				}
			},
			{
				el: this.refs.estgossSubnet,
				validate: function(v) {
					if (!self.refs.estgossEcs.checked && !v) return null;
					if (!v) return '启用 ECS 时必须填写 IPv4/掩码 子网（如 120.233.0.0/16）';
					return isValidCidr4(v) ? null : 'CIDR 格式无效（示例 120.233.0.0/16，掩码 0~32）';
				}
			}
		]);

		this.refs.actionDock = api.createActionDock({
			dirtyText: '核心参数已同步',
			visible: false,
			ariaLabel: 'mosdns 核心参数保存栏',
			actions: [
				{
					id: 'reset',
					label: '复位修改',
					variant: 'default',
					icon: 'restart',
					onClick: function() {
						if (!self.savedConfig) return;
						self.applyConfigToForm((self.data && self.data.config) || {});
						api.toast('已复位未保存的核心参数修改', 'info');
					}
				},
				{
					id: 'save',
					label: '保存并应用',
					variant: 'primary',
					icon: 'save',
					onClick: function() { self.handleSaveConfig(); }
				}
			]
		});
		this.refs.actionDock.setDisabled('reset', true);

		var configPanel = E('div', {}, [
			E('section', { 'class': 'n1-card', 'aria-label': '监听与上下游 DoH' }, [
				E('div', { 'class': 'n1-card-head' }, [
					E('h3', { 'class': 'n1-card-title' }, [ api.icon('settings', 16), '监听与上下游 DoH 配置' ]),
					E('span', { 'class': 'n1-muted' }, '支持 https://、tls://、udp://、tcp:// 上游')
				]),
				E('div', { 'class': 'n1-card-body' }, [
					E('div', { 'class': 'n1-form-grid-2' }, [
						api.formRow({
							label: '监听地址与端口',
							forId: ids.listen,
							control: this.refs.listen,
							hint: '同时作用于 udp_server 与 tcp_server，默认 0.0.0.0:53。'
						}),
						api.formRow({
							label: '日志级别',
							forId: ids.logLevel,
							control: this.refs.logLevel,
							hint: '日常建议 warn，排障时可临时切至 info/debug。'
						}),
						api.formRow({
							label: '国内 DoH 上游（remote_cn）',
							forId: ids.cnUp,
							control: this.refs.cnUpstreams,
							hint: '每行填写 1 个国内解析上游地址，至少保留 1 条。'
						}),
						api.formRow({
							label: '境外 DoH 上游（remote_global）',
							forId: ids.glUp,
							control: this.refs.globalUpstreams,
							hint: '每行填写 1 个境外加密上游地址，至少保留 1 条。'
						})
					])
				])
			]),
			E('section', { 'class': 'n1-card', 'aria-label': '惰性缓存 TTL 与分流策略' }, [
				E('div', { 'class': 'n1-card-head' }, [
					E('h3', { 'class': 'n1-card-title' }, [ api.icon('sliders', 16), '惰性缓存 TTL 与分流策略' ]),
					E('span', { 'class': 'n1-muted' }, 'TTL 范围 60 ~ 604800 秒')
				]),
				E('div', { 'class': 'n1-card-body' }, [
					E('div', { 'class': 'n1-form-grid-3' }, [
						api.formRow({
							label: '国内缓存 TTL（秒）',
							forId: ids.ttlCn,
							control: this.refs.ttlCn,
							hint: 'cache_cn · 默认 1800'
						}),
						api.formRow({
							label: '境外缓存 TTL（秒）',
							forId: ids.ttlGl,
							control: this.refs.ttlGlobal,
							hint: 'cache_global · 默认 86400'
						}),
						api.formRow({
							label: '兜底缓存 TTL（秒）',
							forId: ids.ttlFb,
							control: this.refs.ttlFallback,
							hint: 'cache_fallback · 默认 1800'
						})
					]),
					E('div', { 'class': 'n1-form-grid-2' }, [
						api.formRow({
							label: 'IPv6 AAAA 过滤',
							control: E('div', { 'class': 'n1-check-stack' }, [
								E('label', { 'class': 'n1-check-label' }, [ this.refs.blockGfwAaaa, E('span', {}, '对境外分流域名（$gfw）屏蔽 AAAA，避免 IPv6 绕过 IPv4 tproxy') ]),
								E('label', { 'class': 'n1-check-label' }, [ this.refs.blockBiliAaaa, E('span', {}, '对 bilivideo.com 屏蔽 AAAA，优化 B 站播放调度') ])
							])
						}),
						api.formRow({
							label: 'estgoss ECS 调度',
							forId: ids.ecsSub,
							control: [
								E('label', { 'class': 'n1-check-label' }, [ this.refs.estgossEcs, E('span', {}, '对 upos-sz-estgoss.bilivideo.com 附加 ECS 子网') ]),
								this.refs.estgossSubnet
							],
							hint: '指定出口运营商 IPv4/掩码 网段，默认 120.233.0.0/16。'
						})
					])
				])
			]),
			this.refs.actionDock.el
		]);

		/* ===== Subtab 3: 自定义规则 & YAML (#rules) ===== */
		var onRuleInput = function() {
			self.rulesDirty = true;
			self.refs.rulesErr.style.display = 'none';
			self.updateRuleCounts();
		};

		this.refs.blCount = E('span', { 'class': 'n1-badge' }, '0 条规则');
		this.refs.cnCount = E('span', { 'class': 'n1-badge' }, '0 条规则');
		this.refs.gfwCount = E('span', { 'class': 'n1-badge' }, '0 条规则');
		this.refs.rulesErr = E('div', { 'class': 'n1-field-error', 'style': 'display:none' }, '');

		this.refs.blacklist = E('textarea', {
			'id': ids.bl, 'class': 'n1-textarea', 'style': 'min-height:180px',
			'spellcheck': 'false', 'placeholder': 'pcdn.bilivideo.com', 'input': onRuleInput
		});
		this.refs.customCn = E('textarea', {
			'id': ids.ccn, 'class': 'n1-textarea', 'style': 'min-height:180px',
			'spellcheck': 'false', 'placeholder': 'example.cn', 'input': onRuleInput
		});
		this.refs.customGfw = E('textarea', {
			'id': ids.cgfw, 'class': 'n1-textarea', 'style': 'min-height:180px',
			'spellcheck': 'false', 'placeholder': 'openai.com', 'input': onRuleInput
		});
		this.refs.rawYaml = E('textarea', {
			'id': ids.raw, 'class': 'n1-textarea is-lg', 'spellcheck': 'false'
		});

		var rulesPanel = E('div', {}, [
			E('section', { 'class': 'n1-card', 'aria-label': '自定义分流域名清单' }, [
				E('div', { 'class': 'n1-card-head' }, [
					E('h3', { 'class': 'n1-card-title' }, [ api.icon('edit', 16), '自定义分流域名清单' ]),
					E('button', {
						'type': 'button',
						'class': 'n1-btn is-primary is-sm',
						'click': function(ev) { self.handleSaveRules(ev.currentTarget); }
					}, [ api.icon('save', 14), E('span', {}, '校验并保存规则') ])
				]),
				E('div', { 'class': 'n1-card-body' }, [
					E('p', { 'class': 'n1-card-desc' }, '每行填写一个域名规则（支持 full:/domain:/keyword:/regexp: 前缀与 # 注释），保存后自动探测当前监听端口并重启生效。'),
					this.refs.rulesErr,
					E('div', { 'class': 'n1-grid-3' }, [
						E('div', { 'class': 'n1-subcard' }, [
							E('div', { 'class': 'n1-subcard-head' }, [
								E('label', { 'for': ids.bl, 'class': 'n1-subcard-title' }, 'blacklist.txt'),
								this.refs.blCount
							]),
							E('span', { 'class': 'n1-field-hint' }, '拦截与去 PCDN · 匹配域名直接返回空应答'),
							this.refs.blacklist
						]),
						E('div', { 'class': 'n1-subcard' }, [
							E('div', { 'class': 'n1-subcard-head' }, [
								E('label', { 'for': ids.ccn, 'class': 'n1-subcard-title' }, 'custom_cn.txt'),
								this.refs.cnCount
							]),
							E('span', { 'class': 'n1-field-hint' }, '强制国内直连 · 自动追加挂载到 cn 规则集'),
							this.refs.customCn
						]),
						E('div', { 'class': 'n1-subcard' }, [
							E('div', { 'class': 'n1-subcard-head' }, [
								E('label', { 'for': ids.cgfw, 'class': 'n1-subcard-title' }, 'custom_gfw.txt'),
								this.refs.gfwCount
							]),
							E('span', { 'class': 'n1-field-hint' }, '强制境外代理 · 自动追加挂载到 gfw 规则集'),
							this.refs.customGfw
						])
					])
				])
			]),
			E('details', { 'class': 'n1-details' }, [
				E('summary', {}, [
					E('span', { 'class': 'n1-inline-row' }, [
						api.icon('terminal', 15),
						E('span', {}, '进阶：在线编辑原始 mosdns/config.yaml'),
						E('span', { 'class': 'n1-badge info' }, '预检 + 自动回滚')
					]),
					E('span', { 'class': 'n1-details-chevron', 'aria-hidden': 'true' }, [ api.icon('chevron-right', 15) ])
				]),
				E('div', { 'class': 'n1-details-body' }, [
					E('label', { 'for': ids.raw, 'class': 'n1-field-hint' },
						'应用前会执行 mosdns config conv 严格校验结构与插件依赖，替换前保留 .bak；若重启后监听端口不可达则自动回滚。'),
					this.refs.rawYaml,
					E('div', { 'class': 'n1-actions' }, [
						E('button', {
							'type': 'button',
							'class': 'n1-btn is-primary',
							'click': function(ev) { self.handleSaveRaw(ev.currentTarget); }
						}, [ api.icon('save', 14), E('span', {}, '校验并应用 YAML') ]),
						E('button', {
							'type': 'button',
							'class': 'n1-btn is-danger-outline',
							'click': function(ev) { self.handleRestoreDefault(ev.currentTarget); }
						}, [ api.icon('restart', 14), E('span', {}, '恢复默认模板') ])
					])
				])
			])
		]);

		this.refs.subTabs = api.createSubTabs([
			{ id: 'diag',   label: '状态与拨测',        panel: diagPanel },
			{ id: 'config', label: '核心参数',          panel: configPanel },
			{ id: 'rules',  label: '自定义规则 & YAML', panel: rulesPanel }
		], {
			initial: 'diag',
			hashSync: true,
			ariaLabel: 'DNS 与分流子页面切换',
			onChange: function(tabId) {
				self.syncActionDockVisibility(tabId);
			}
		});

		this.rootEl = E('div', { 'class': 'cbi-map n1-shell' }, [
			api.ensureCss(),
			this.refs.shellHeader.el,
			E('div', { 'class': 'n1-container' }, [
				actionBar,
				this.refs.svcStrip.el,
				kpiGrid,
				this.refs.subTabs.el,
				diagPanel,
				configPanel,
				rulesPanel
			])
		]);

		this.syncActionDockVisibility(this.refs.subTabs.getActive());

		var cached = api.cacheGet(CACHE_KEY, CACHE_TTL_MS);
		if (cached && cached.ok) {
			this.data = cached;
			this.populate({ fromCache: true, forceForms: true });
			this.reloadData(false);
		}
		else {
			this.reloadData(true, { forceForms: true });
		}

		return this.rootEl;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
