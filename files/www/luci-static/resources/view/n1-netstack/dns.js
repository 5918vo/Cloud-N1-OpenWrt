'use strict';
'require view';
'require n1-netstack.api as n1api';

/*
 * Tab 2: DNS 与分流（mosdns）
 * 展示 metrics 缓存指标与规则表；支持结构化参数配置、自定义规则编辑、原始 YAML 进阶编辑与内置 DNS 诊断。
 */

var CACHE_TAGS = [
	{ id: 'cache_cn',       title: '国内缓存 (cache_cn)' },
	{ id: 'cache_global',   title: '境外缓存 (cache_global)' },
	{ id: 'cache_fallback', title: '兜底缓存 (cache_fallback)' }
];

return view.extend({
	data: null,
	refs: {},

	load: function() {
		return n1api.call('dns-info');
	},

	reloadData: function() {
		var self = this;
		return n1api.call('dns-info').then(function(d) {
			self.data = d;
			self.populate();
			return d;
		});
	},

	populate: function() {
		var d = this.data || {};
		if (!d.ok) {
			n1api.toast('加载 mosdns 状态失败：' + (d.message || '未知错误'), 'danger');
			return;
		}

		var svc = d.service || {};
		this.refs.runSw.setRunning(!!svc.running);
		this.refs.svcMeta.textContent = (svc.pid ? ('PID ' + svc.pid + ' · 内存 ' + n1api.fmtKb(svc.rss_kb)) : '未运行')
			+ ' · 开机自启：' + (svc.enabled ? '开' : '关');

		var metrics = d.metrics || {};
		var caches = metrics.caches || {};
		var self = this;
		CACHE_TAGS.forEach(function(ct) {
			var m = caches[ct.id] || {};
			var ref = self.refs.metrics[ct.id];
			if (!ref) return;
			if (!metrics.reachable) {
				ref.rate.textContent = '不可达';
				ref.detail.textContent = '127.0.0.1:9090/metrics 未响应';
				return;
			}
			ref.rate.textContent = (typeof m.hit_rate === 'number' ? m.hit_rate.toFixed(1) : '0.0') + '%';
			ref.detail.textContent = '查询 ' + (m.query_total || 0)
				+ ' · 命中 ' + (m.hit_total || 0)
				+ '（惰性 ' + (m.lazy_hit_total || 0) + '）'
				+ ' · 条目 ' + (m.size_current || 0);
		});

		this.refs.ruleTbody.innerHTML = '';
		(d.rule_files || []).forEach(function(rf) {
			self.refs.ruleTbody.appendChild(E('tr', {}, [
				E('td', { 'class': 'n1-mono' }, rf.name),
				E('td', {}, rf.desc || ''),
				E('td', { 'class': 'n1-mono' }, rf.exists ? String(rf.lines) : '缺失'),
				E('td', { 'class': 'n1-mono' }, rf.exists ? n1api.fmtBytes(rf.bytes) : '—'),
				E('td', { 'class': 'n1-mono' }, rf.updated_at || '—')
			]));
		});

		var cfg = d.config || {};
		this.refs.listen.value = cfg.listen || '0.0.0.0:53';
		this.refs.logLevel.value = cfg.log_level || 'warn';
		this.refs.cnUpstreams.value = (cfg.cn_upstreams || []).join('\n');
		this.refs.globalUpstreams.value = (cfg.global_upstreams || []).join('\n');
		this.refs.ttlCn.value = cfg.cache_cn_ttl || 1800;
		this.refs.ttlGlobal.value = cfg.cache_global_ttl || 86400;
		this.refs.ttlFallback.value = cfg.cache_fallback_ttl || 1800;
		this.refs.blockGfwAaaa.checked = !!cfg.block_gfw_aaaa;
		this.refs.blockBiliAaaa.checked = !!cfg.block_bilivideo_aaaa;
		this.refs.estgossEcs.checked = !!cfg.estgoss_ecs_enabled;
		this.refs.estgossSubnet.value = cfg.estgoss_ecs_subnet || '120.233.0.0/16';

		var cr = d.custom_rules || {};
		this.refs.blacklist.value = cr.blacklist || '';
		this.refs.customCn.value = cr.custom_cn || '';
		this.refs.customGfw.value = cr.custom_gfw || '';
		this.refs.rawYaml.value = d.raw_yaml || '';
	},

	handleSaveConfig: function(ev) {
		var self = this;
		var payload = {
			listen: (this.refs.listen.value || '').trim(),
			log_level: this.refs.logLevel.value,
			cn_upstreams: n1api.splitLines(this.refs.cnUpstreams.value),
			global_upstreams: n1api.splitLines(this.refs.globalUpstreams.value),
			cache_cn_ttl: parseInt(this.refs.ttlCn.value, 10) || 1800,
			cache_global_ttl: parseInt(this.refs.ttlGlobal.value, 10) || 86400,
			cache_fallback_ttl: parseInt(this.refs.ttlFallback.value, 10) || 1800,
			block_gfw_aaaa: !!this.refs.blockGfwAaaa.checked,
			block_bilivideo_aaaa: !!this.refs.blockBiliAaaa.checked,
			estgoss_ecs_enabled: !!this.refs.estgossEcs.checked,
			estgoss_ecs_subnet: (this.refs.estgossSubnet.value || '').trim()
		};

		n1api.confirm('保存 mosdns 核心配置',
			'将按 4 步防改坏事务校验 YAML、留存 .bak 备份、平滑重启 mosdns 并验证 53 端口存活（失败自动回滚）。确认继续？',
			'校验并生效', 'cbi-button-apply',
			function() {
				ev.target.disabled = true;
				n1api.callJson('dns-save-config', payload).then(function(res) {
					n1api.toast(res.message || (res.ok ? '已保存' : '保存失败'), res.ok ? 'info' : 'danger');
					if (res.ok) return self.reloadData();
				}).then(function() {
					ev.target.disabled = false;
				});
			});
	},

	handleSaveRules: function(ev) {
		var self = this;
		var payload = {
			blacklist: this.refs.blacklist.value || '',
			custom_cn: this.refs.customCn.value || '',
			custom_gfw: this.refs.customGfw.value || ''
		};

		n1api.confirm('保存自定义分流规则',
			'将校验 blacklist.txt / custom_cn.txt / custom_gfw.txt 语法并平滑重启 mosdns（自动挂载规则集并在失败时回滚）。确认保存？',
			'校验并保存', 'cbi-button-apply',
			function() {
				ev.target.disabled = true;
				n1api.callJson('dns-save-rules', payload).then(function(res) {
					n1api.toast(res.message || (res.ok ? '规则已保存' : '保存失败'), res.ok ? 'info' : 'danger');
					if (res.ok) return self.reloadData();
				}).then(function() {
					ev.target.disabled = false;
				});
			});
	},

	handleSaveRaw: function(ev) {
		var self = this;
		var content = this.refs.rawYaml.value || '';

		n1api.confirm('应用原始 config.yaml',
			'将先通过 mosdns config conv 校验 YAML 结构与必要插件，再原子替换并验证 53 端口存活（失败自动回滚）。确认应用？',
			'校验并应用', 'cbi-button-apply',
			function() {
				ev.target.disabled = true;
				n1api.callJson('dns-save-raw', { content: content }).then(function(res) {
					n1api.toast(res.message || (res.ok ? '已应用' : '应用失败'), res.ok ? 'info' : 'danger');
					if (res.ok) return self.reloadData();
				}).then(function() {
					ev.target.disabled = false;
				});
			});
	},

	handleRestoreDefault: function(ev) {
		var self = this;
		n1api.confirm('恢复默认 mosdns 模板',
			'将使用固件内置模板覆盖当前 config.yaml（原文件保留为 config.yaml.bak），并重启验证 53 端口存活。确认恢复？',
			'确认恢复默认', 'cbi-button-reset',
			function() {
				ev.target.disabled = true;
				n1api.call('dns-restore-default').then(function(res) {
					n1api.toast(res.message || (res.ok ? '已恢复默认模板' : '恢复失败'), res.ok ? 'info' : 'danger');
					if (res.ok) return self.reloadData();
				}).then(function() {
					ev.target.disabled = false;
				});
			});
	},

	handleQuery: function(ev) {
		var self = this;
		var domain = (this.refs.diagDomain.value || '').trim();
		if (!domain) {
			n1api.toast('请输入要诊断的域名', 'warning');
			return;
		}
		ev.target.disabled = true;
		this.refs.diagOut.textContent = '正在向 127.0.0.1:53 查询 ' + domain + ' (A & AAAA)…';
		n1api.call('dns-query', [ domain ]).then(function(res) {
			if (!res.ok) {
				self.refs.diagOut.textContent = '查询失败：' + (res.message || '未知错误');
				return;
			}
			var lines = [
				'查询目标：' + res.domain + ' @ ' + res.server,
				'A    记录 (' + res.latency_a_ms + ' ms): ' + ((res.a && res.a.length) ? res.a.join(', ') : '（无记录）'),
				'AAAA 记录 (' + res.latency_aaaa_ms + ' ms): ' + ((res.aaaa && res.aaaa.length) ? res.aaaa.join(', ') : '（无记录 / 已屏蔽）')
			];
			self.refs.diagOut.textContent = lines.join('\n');
		}).then(function() {
			ev.target.disabled = false;
		});
	},

	render: function(initialData) {
		var self = this;
		this.data = initialData || {};
		this.refs = { metrics: {} };

		var metricCards = E('div', { 'class': 'n1-grid-3' }, CACHE_TAGS.map(function(ct) {
			var rate = E('span', { 'class': 'label success' }, '—');
			var detail = E('div', { 'class': 'n1-mono n1-muted', 'style': 'margin-top:6px' }, '—');
			self.refs.metrics[ct.id] = { rate: rate, detail: detail };
			return E('div', { 'class': 'n1-card' }, [
				E('div', { 'class': 'n1-card-head' }, [
					E('strong', {}, ct.title),
					rate
				]),
				detail
			]);
		}));

		this.refs.ruleTbody = E('tbody', {});

		this.refs.listen = E('input', { 'type': 'text', 'class': 'cbi-input-text' });
		this.refs.logLevel = E('select', { 'class': 'cbi-input-select' }, [
			E('option', { 'value': 'debug' }, 'debug'),
			E('option', { 'value': 'info' }, 'info'),
			E('option', { 'value': 'warn' }, 'warn'),
			E('option', { 'value': 'error' }, 'error')
		]);
		this.refs.cnUpstreams = E('textarea', { 'class': 'n1-textarea', 'style': 'min-height:70px' });
		this.refs.globalUpstreams = E('textarea', { 'class': 'n1-textarea', 'style': 'min-height:70px' });
		this.refs.ttlCn = E('input', { 'type': 'number', 'class': 'cbi-input-text', 'min': '60', 'max': '604800' });
		this.refs.ttlGlobal = E('input', { 'type': 'number', 'class': 'cbi-input-text', 'min': '60', 'max': '604800' });
		this.refs.ttlFallback = E('input', { 'type': 'number', 'class': 'cbi-input-text', 'min': '60', 'max': '604800' });
		this.refs.blockGfwAaaa = E('input', { 'type': 'checkbox' });
		this.refs.blockBiliAaaa = E('input', { 'type': 'checkbox' });
		this.refs.estgossEcs = E('input', { 'type': 'checkbox' });
		this.refs.estgossSubnet = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'placeholder': '120.233.0.0/16' });

		this.refs.blacklist = E('textarea', { 'class': 'n1-textarea', 'placeholder': '每行一个域名，如 pcdn.bilivideo.com' });
		this.refs.customCn = E('textarea', { 'class': 'n1-textarea', 'placeholder': '每行一个强制走国内直连的域名' });
		this.refs.customGfw = E('textarea', { 'class': 'n1-textarea', 'placeholder': '每行一个强制走境外代理的域名' });
		this.refs.rawYaml = E('textarea', { 'class': 'n1-textarea-lg' });

		this.refs.diagDomain = E('input', {
			'type': 'text',
			'class': 'cbi-input-text',
			'value': 'www.baidu.com',
			'placeholder': '输入域名，例如 www.google.com',
			'style': 'min-width:240px'
		});
		this.refs.diagOut = E('pre', { 'class': 'n1-log', 'style': 'max-height:10em;margin-top:8px' }, '输入域名并点击查询，检测 127.0.0.1:53 的 A / AAAA 解析结果与耗时。');

		this.refs.runSw = n1api.runningSwitch('mosdns', {
			prefix: 'mosdns',
			initial: false,
			onChanged: function() { self.reloadData(); }
		});
		this.refs.svcMeta = E('span', { 'class': 'n1-muted n1-mono' }, '');

		var node = E('div', { 'class': 'cbi-map' }, [
			n1api.baseStyle(),
			n1api.dashboardCss(),
			E('h2', {}, 'DNS 与分流（mosdns）'),

			E('div', { 'class': 'n1-mod-bar' }, [
				E('div', { 'class': 'n1-mod-bar-item' }, [
					this.refs.runSw.el,
					this.refs.svcMeta
				]),
				E('div', { 'class': 'n1-mod-bar-item' }, [
					E('button', {
						'type': 'button',
						'class': 'btn cbi-button n1-btn-sm',
						'click': function() { self.reloadData(); }
					}, '刷新状态')
				])
			]),

			E('div', { 'class': 'cbi-section' }, [
				E('div', { 'class': 'n1-card-head' }, [
					E('h3', { 'style': 'margin:0' }, '实时缓存指标（127.0.0.1:9090/metrics）'),
					E('button', { 'class': 'btn cbi-button', 'click': function() { self.reloadData(); } }, '刷新指标')
				]),
				metricCards,
				E('h3', {}, '规则文件状态'),
				E('table', { 'class': 'n1-table' }, [
					E('thead', {}, [
						E('tr', {}, [
							E('th', {}, '文件'),
							E('th', {}, '用途'),
							E('th', {}, '行数'),
							E('th', {}, '大小'),
							E('th', {}, '更新时间')
						])
					]),
					this.refs.ruleTbody
				])
			]),

			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, '内置 DNS 诊断（直查 127.0.0.1:53）'),
				E('div', { 'class': 'n1-inline-row' }, [
					this.refs.diagDomain,
					E('button', {
						'class': 'btn cbi-button cbi-button-action',
						'click': function(ev) { self.handleQuery(ev); }
					}, '查询 A / AAAA'),
					E('button', {
						'class': 'btn cbi-button',
						'click': function() { self.refs.diagDomain.value = 'www.google.com'; }
					}, '测试 google.com'),
					E('button', {
						'class': 'btn cbi-button',
						'click': function() { self.refs.diagDomain.value = 'upos-sz-estgoss.bilivideo.com'; }
					}, '测试 B 站 CDN')
				]),
				this.refs.diagOut
			]),

			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, 'mosdns 核心参数配置'),
				E('div', { 'class': 'n1-form-row' }, [ E('label', {}, '监听地址与端口'), this.refs.listen ]),
				E('div', { 'class': 'n1-form-row' }, [ E('label', {}, '日志级别'), this.refs.logLevel ]),
				E('div', { 'class': 'n1-form-row' }, [ E('label', {}, '国内 DoH 上游（每行 1 条）'), this.refs.cnUpstreams ]),
				E('div', { 'class': 'n1-form-row' }, [ E('label', {}, '境外 DoH 上游（每行 1 条）'), this.refs.globalUpstreams ]),
				E('div', { 'class': 'n1-form-row' }, [ E('label', {}, 'cache_cn 惰性 TTL（秒）'), this.refs.ttlCn ]),
				E('div', { 'class': 'n1-form-row' }, [ E('label', {}, 'cache_global 惰性 TTL（秒）'), this.refs.ttlGlobal ]),
				E('div', { 'class': 'n1-form-row' }, [ E('label', {}, 'cache_fallback 惰性 TTL（秒）'), this.refs.ttlFallback ]),
				E('div', { 'class': 'n1-form-row' }, [
					E('label', {}, 'IPv6 AAAA 过滤开关'),
					E('div', { 'style': 'display:flex;flex-direction:column;gap:6px' }, [
						E('label', { 'class': 'n1-switch' }, [ this.refs.blockGfwAaaa, E('span', {}, '对 $gfw 境外域名屏蔽 AAAA（防 IPv6 绕过 IPv4 tproxy）') ]),
						E('label', { 'class': 'n1-switch' }, [ this.refs.blockBiliAaaa, E('span', {}, '对 bilivideo.com 屏蔽 AAAA（优化 B 站视频流）') ])
					])
				]),
				E('div', { 'class': 'n1-form-row' }, [
					E('label', {}, 'estgoss ECS 精准优化'),
					E('div', { 'class': 'n1-inline-row' }, [
						E('label', { 'class': 'n1-switch' }, [ this.refs.estgossEcs, E('span', {}, '启用 ECS') ]),
						this.refs.estgossSubnet
					])
				]),
				E('div', { 'class': 'n1-actions' }, [
					E('button', {
						'class': 'btn cbi-button cbi-button-apply',
						'click': function(ev) { self.handleSaveConfig(ev); }
					}, '校验并保存配置')
				])
			]),

			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, '自定义分流规则编辑'),
				E('div', { 'class': 'n1-grid-3' }, [
					E('div', { 'class': 'n1-card' }, [
						E('strong', {}, 'blacklist.txt（黑名单 / PCDN 拦截）'),
						E('div', { 'class': 'n1-muted', 'style': 'margin:4px 0' }, '支持裸域名后缀匹配或 # 注释'),
						this.refs.blacklist
					]),
					E('div', { 'class': 'n1-card' }, [
						E('strong', {}, 'custom_cn.txt（强制国内直连）'),
						E('div', { 'class': 'n1-muted', 'style': 'margin:4px 0' }, '追加挂载到 cn 域名集'),
						this.refs.customCn
					]),
					E('div', { 'class': 'n1-card' }, [
						E('strong', {}, 'custom_gfw.txt（强制境外代理）'),
						E('div', { 'class': 'n1-muted', 'style': 'margin:4px 0' }, '追加挂载到 gfw 域名集'),
						this.refs.customGfw
					])
				]),
				E('div', { 'class': 'n1-actions' }, [
					E('button', {
						'class': 'btn cbi-button cbi-button-apply',
						'click': function(ev) { self.handleSaveRules(ev); }
					}, '校验并保存自定义规则')
				])
			]),

			E('div', { 'class': 'cbi-section' }, [
				E('details', { 'class': 'n1-details' }, [
					E('summary', {}, '进阶：在线编辑原始 mosdns/config.yaml'),
					E('p', { 'class': 'n1-muted' }, '保存前会执行 mosdns config conv 严格校验，并保留 .bak 备份；若重启后 53 端口探测失败将自动回滚。'),
					this.refs.rawYaml,
					E('div', { 'class': 'n1-actions' }, [
						E('button', {
							'class': 'btn cbi-button cbi-button-apply',
							'click': function(ev) { self.handleSaveRaw(ev); }
						}, '校验并应用原始 YAML'),
						E('button', {
							'class': 'btn cbi-button cbi-button-reset',
							'click': function(ev) { self.handleRestoreDefault(ev); }
						}, '恢复默认模板')
					])
				])
			])
		]);

		this.populate();
		return node;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
