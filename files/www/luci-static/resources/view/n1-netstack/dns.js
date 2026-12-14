'use strict';
'require view';
'require n1-netstack.api as n1api';

/*
 * Tab 2: DNS 与分流（mosdns）
 * 实时缓存指标、规则表、DNS 诊断、核心参数、自定义分流规则与原始 YAML 预检编辑。
 */

var CACHE_TAGS = [
	{ id: 'cache_cn',       title: '国内缓存',   tag: 'cache_cn' },
	{ id: 'cache_global',   title: '境外缓存',   tag: 'cache_global' },
	{ id: 'cache_fallback', title: '兜底缓存',   tag: 'cache_fallback' }
];

return view.extend({
	data: null,
	refs: {},

	load: function() {
		return n1api.call('dns-info');
	},

	reloadData: function(showSpin) {
		var self = this;
		var iconEl = this.refs.refreshIcon;
		if (showSpin && iconEl) iconEl.classList.add('n1-spin');
		return n1api.call('dns-info').then(function(d) {
			if (iconEl) iconEl.classList.remove('n1-spin');
			self.data = d;
			self.populate();
			return d;
		});
	},

	populate: function() {
		var d = this.data || {};
		if (!d.ok) {
			n1api.toast('无法加载 mosdns 状态：' + (d.message || '请检查服务运行状态并重试'), 'danger');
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
				ref.rate.className = 'n1-pill bad';
				ref.detail.textContent = '127.0.0.1:9090/metrics 未响应';
				return;
			}
			var rateNum = typeof m.hit_rate === 'number' ? m.hit_rate : 0;
			ref.rate.textContent = rateNum.toFixed(1) + '%';
			ref.rate.className = 'n1-pill ' + (rateNum >= 50 ? 'ok' : 'info');
			ref.detail.textContent = '查询 ' + n1api.fmtNum(m.query_total || 0)
				+ ' · 命中 ' + n1api.fmtNum(m.hit_total || 0)
				+ '（惰性 ' + n1api.fmtNum(m.lazy_hit_total || 0) + '）'
				+ ' · 条目 ' + n1api.fmtNum(m.size_current || 0);
		});

		this.refs.ruleTbody.innerHTML = '';
		var ruleFiles = d.rule_files || [];
		if (!ruleFiles.length) {
			this.refs.ruleTbody.appendChild(E('tr', {}, [
				E('td', { 'colspan': '5' }, [
					n1api.emptyState({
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
					E('td', { 'class': 'n1-mono' }, rf.name),
					E('td', {}, rf.desc || '—'),
					E('td', { 'class': 'n1-mono' }, rf.exists ? n1api.fmtNum(rf.lines) : E('span', { 'class': 'n1-pill warn' }, '缺失')),
					E('td', { 'class': 'n1-mono' }, rf.exists ? n1api.fmtBytes(rf.bytes) : '—'),
					E('td', { 'class': 'n1-mono n1-muted' }, rf.updated_at || '—')
				]));
			});
		}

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
		var btn = ev.currentTarget;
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

		n1api.confirm(
			'保存 mosdns 核心配置？',
			'系统会先校验 YAML 语法并保留 .bak 备份，随后平滑重启 mosdns 并验证 53 端口存活；若探测失败会自动回滚。',
			'校验并保存',
			'primary',
			function() {
				btn.disabled = true;
				n1api.callJson('dns-save-config', payload).then(function(res) {
					n1api.toast(res.message || (res.ok ? 'mosdns 配置已保存' : '保存失败，请检查参数格式'), res.ok ? 'ok' : 'danger');
					if (res.ok) return self.reloadData(false);
				}).then(function() {
					btn.disabled = false;
				});
			}
		);
	},

	handleSaveRules: function(ev) {
		var self = this;
		var btn = ev.currentTarget;
		var payload = {
			blacklist: this.refs.blacklist.value || '',
			custom_cn: this.refs.customCn.value || '',
			custom_gfw: this.refs.customGfw.value || ''
		};

		n1api.confirm(
			'保存自定义分流规则？',
			'将校验 blacklist.txt、custom_cn.txt 与 custom_gfw.txt 语法并平滑重启 mosdns，异常时自动回滚。',
			'校验并保存规则',
			'primary',
			function() {
				btn.disabled = true;
				n1api.callJson('dns-save-rules', payload).then(function(res) {
					n1api.toast(res.message || (res.ok ? '自定义规则已保存' : '规则保存失败，请检查域名语法'), res.ok ? 'ok' : 'danger');
					if (res.ok) return self.reloadData(false);
				}).then(function() {
					btn.disabled = false;
				});
			}
		);
	},

	handleSaveRaw: function(ev) {
		var self = this;
		var btn = ev.currentTarget;
		var content = this.refs.rawYaml.value || '';

		n1api.confirm(
			'应用原始 config.yaml？',
			'应用前会通过 mosdns config conv 校验结构与插件依赖，替换后验证 53 端口存活，失败则自动回滚。',
			'校验并应用',
			'primary',
			function() {
				btn.disabled = true;
				n1api.callJson('dns-save-raw', { content: content }).then(function(res) {
					n1api.toast(res.message || (res.ok ? '原始 YAML 已生效' : 'YAML 校验失败，已拒绝写入'), res.ok ? 'ok' : 'danger');
					if (res.ok) return self.reloadData(false);
				}).then(function() {
					btn.disabled = false;
				});
			}
		);
	},

	handleRestoreDefault: function(ev) {
		var self = this;
		var btn = ev.currentTarget;
		n1api.confirm(
			'恢复 mosdns 默认模板？',
			'当前 config.yaml 会被备份为 config.yaml.bak，并替换为固件内置默认模板，随后重启验证 53 端口存活。',
			'恢复默认模板',
			'danger',
			function() {
				btn.disabled = true;
				n1api.call('dns-restore-default').then(function(res) {
					n1api.toast(res.message || (res.ok ? '已恢复默认模板' : '恢复失败，请查看日志'), res.ok ? 'ok' : 'danger');
					if (res.ok) return self.reloadData(false);
				}).then(function() {
					btn.disabled = false;
				});
			}
		);
	},

	handleQuery: function(ev) {
		var self = this;
		var btn = ev.currentTarget;
		var domain = (this.refs.diagDomain.value || '').trim();
		if (!domain) {
			this.refs.diagDomain.setAttribute('aria-invalid', 'true');
			this.refs.diagErr.textContent = '请输入要诊断的域名，例如 www.google.com';
			this.refs.diagErr.style.display = '';
			this.refs.diagDomain.focus();
			return;
		}
		this.refs.diagDomain.removeAttribute('aria-invalid');
		this.refs.diagErr.style.display = 'none';

		btn.disabled = true;
		this.refs.diagOut.textContent = '正在向 127.0.0.1:53 查询 ' + domain + '（A 与 AAAA）…';
		n1api.call('dns-query', [ domain ]).then(function(res) {
			if (!res.ok) {
				self.refs.diagOut.textContent = '查询失败：' + (res.message || '请确认 mosdns 正在运行');
				return;
			}
			var lines = [
				'查询目标：' + res.domain + ' @ ' + res.server,
				'A    记录 (' + res.latency_a_ms + ' ms)：' + ((res.a && res.a.length) ? res.a.join(', ') : '（无记录）'),
				'AAAA 记录 (' + res.latency_aaaa_ms + ' ms)：' + ((res.aaaa && res.aaaa.length) ? res.aaaa.join(', ') : '（无记录或已屏蔽）')
			];
			self.refs.diagOut.textContent = lines.join('\n');
		}).then(function() {
			btn.disabled = false;
		});
	},

	render: function(initialData) {
		var self = this;
		this.data = initialData || {};
		this.refs = { metrics: {} };

		var ids = {
			diag: n1api.uid('dns-diag'),
			diagErr: n1api.uid('dns-diag-err'),
			listen: n1api.uid('dns-listen'),
			logLevel: n1api.uid('dns-loglvl'),
			cnUp: n1api.uid('dns-cnup'),
			glUp: n1api.uid('dns-glup'),
			ttlCn: n1api.uid('dns-ttlcn'),
			ttlGl: n1api.uid('dns-ttlgl'),
			ttlFb: n1api.uid('dns-ttlfb'),
			ecsSub: n1api.uid('dns-ecssub'),
			bl: n1api.uid('dns-bl'),
			ccn: n1api.uid('dns-ccn'),
			cgfw: n1api.uid('dns-cgfw'),
			raw: n1api.uid('dns-raw')
		};

		this.refs.refreshIcon = n1api.icon('refresh', 15);
		this.refs.runSw = n1api.runningSwitch('mosdns', {
			prefix: 'mosdns',
			initial: false,
			onChanged: function() { self.reloadData(false); }
		});
		this.refs.svcMeta = E('span', { 'class': 'n1-mod-meta' }, '');

		var metricCards = E('div', { 'class': 'n1-grid-3' }, CACHE_TAGS.map(function(ct) {
			var rate = E('span', { 'class': 'n1-pill info' }, '—');
			var detail = E('div', { 'class': 'n1-mono n1-muted' }, '—');
			self.refs.metrics[ct.id] = { rate: rate, detail: detail };
			return E('div', { 'class': 'n1-subcard' }, [
				E('div', { 'class': 'n1-subcard-head' }, [
					E('span', { 'class': 'n1-subcard-title' }, ct.title),
					rate
				]),
				E('span', { 'class': 'n1-mono n1-muted' }, ct.tag),
				detail
			]);
		}));

		this.refs.ruleTbody = E('tbody', {});

		this.refs.listen = E('input', { 'id': ids.listen, 'type': 'text', 'class': 'n1-input is-mono n1-input-md', 'placeholder': '0.0.0.0:53' });
		this.refs.logLevel = E('select', { 'id': ids.logLevel, 'class': 'n1-select n1-select-auto' }, [
			E('option', { 'value': 'debug' }, 'debug'),
			E('option', { 'value': 'info' }, 'info'),
			E('option', { 'value': 'warn' }, 'warn'),
			E('option', { 'value': 'error' }, 'error')
		]);
		this.refs.cnUpstreams = E('textarea', { 'id': ids.cnUp, 'class': 'n1-textarea n1-textarea-sm', 'placeholder': 'https://dns.alidns.com/dns-query' });
		this.refs.globalUpstreams = E('textarea', { 'id': ids.glUp, 'class': 'n1-textarea n1-textarea-sm', 'placeholder': 'https://dns.google/dns-query' });
		this.refs.ttlCn = E('input', { 'id': ids.ttlCn, 'type': 'number', 'class': 'n1-input is-mono n1-input-sm', 'min': '60', 'max': '604800' });
		this.refs.ttlGlobal = E('input', { 'id': ids.ttlGl, 'type': 'number', 'class': 'n1-input is-mono n1-input-sm', 'min': '60', 'max': '604800' });
		this.refs.ttlFallback = E('input', { 'id': ids.ttlFb, 'type': 'number', 'class': 'n1-input is-mono n1-input-sm', 'min': '60', 'max': '604800' });
		this.refs.blockGfwAaaa = E('input', { 'type': 'checkbox' });
		this.refs.blockBiliAaaa = E('input', { 'type': 'checkbox' });
		this.refs.estgossEcs = E('input', { 'type': 'checkbox' });
		this.refs.estgossSubnet = E('input', {
			'id': ids.ecsSub,
			'type': 'text',
			'class': 'n1-input is-mono n1-input-md',
			'aria-label': 'ECS 子网 CIDR',
			'placeholder': '120.233.0.0/16'
		});

		this.refs.blacklist = E('textarea', { 'id': ids.bl, 'class': 'n1-textarea', 'placeholder': 'pcdn.bilivideo.com' });
		this.refs.customCn = E('textarea', { 'id': ids.ccn, 'class': 'n1-textarea', 'placeholder': 'example.cn' });
		this.refs.customGfw = E('textarea', { 'id': ids.cgfw, 'class': 'n1-textarea', 'placeholder': 'openai.com' });
		this.refs.rawYaml = E('textarea', { 'id': ids.raw, 'class': 'n1-textarea n1-textarea-lg', 'spellcheck': 'false' });

		this.refs.diagErr = E('div', { 'id': ids.diagErr, 'class': 'n1-field-error', 'style': 'display:none' }, '');
		this.refs.diagDomain = E('input', {
			'id': ids.diag,
			'type': 'text',
			'class': 'n1-input is-mono',
			'value': 'www.baidu.com',
			'placeholder': 'www.google.com',
			'aria-describedby': ids.diagErr,
			'keydown': function(ev) {
				if (ev.key === 'Enter') {
					ev.preventDefault();
					self.refs.diagBtn.click();
				}
			}
		});
		this.refs.diagBtn = E('button', {
			'type': 'button',
			'class': 'n1-btn n1-btn-primary has-icon',
			'click': function(ev) { self.handleQuery(ev); }
		}, [ n1api.icon('search', 15), '查询解析' ]);

		this.refs.diagOut = E('pre', { 'class': 'n1-log', 'aria-live': 'polite' },
			'输入域名并点击「查询解析」，检测 127.0.0.1:53 的 A 与 AAAA 返回及耗时。');

		var node = E('div', { 'class': 'cbi-map n1-app' }, [
			n1api.dashboardCss(),
			n1api.pageHeader({
				icon: 'dns',
				title: 'DNS 与分流（mosdns）',
				subtitle: '查看缓存命中率与规则状态，调整国内外 DoH 上游、分流清单或执行本地 53 解析诊断。',
				actions: [
					E('button', {
						'type': 'button',
						'class': 'n1-btn has-icon',
						'click': function() { self.reloadData(true); }
					}, [ this.refs.refreshIcon, '刷新状态' ])
				]
			}),

			E('div', { 'class': 'n1-mod-bar' }, [
				E('div', { 'class': 'n1-mod-bar-left' }, [
					this.refs.runSw.el,
					this.refs.svcMeta
				]),
				E('div', { 'class': 'n1-mod-bar-right' }, [
					E('span', { 'class': 'n1-muted' }, '配置变更采用预检 + 备份 + 53 端口存活校验事务')
				])
			]),

			E('section', { 'class': 'n1-section', 'aria-label': '实时缓存指标与规则状态' }, [
				E('div', { 'class': 'n1-section-header' }, [
					E('div', {}, [
						E('h3', {}, '实时缓存指标'),
						E('p', { 'class': 'n1-section-desc' }, '采集自本地 Prometheus 端点 127.0.0.1:9090/metrics。')
					]),
					E('button', {
						'type': 'button',
						'class': 'n1-btn n1-btn-sm has-icon',
						'click': function() { self.reloadData(true); }
					}, [ n1api.icon('refresh', 13), '刷新指标' ])
				]),
				metricCards,
				E('div', { 'class': 'n1-table-wrap' }, [
					E('table', { 'class': 'n1-table' }, [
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
			]),

			E('section', { 'class': 'n1-section', 'aria-label': '内置 DNS 诊断' }, [
				E('div', { 'class': 'n1-section-header' }, [
					E('div', {}, [
						E('h3', {}, '内置 DNS 诊断'),
						E('p', { 'class': 'n1-section-desc' }, '直查 127.0.0.1:53，验证国内外分流结果与 AAAA 过滤策略。')
					])
				]),
				E('div', { 'class': 'n1-field-body' }, [
					E('label', { 'for': ids.diag, 'class': 'n1-sr-only' }, '诊断域名'),
					E('div', { 'class': 'n1-inline-row' }, [
						this.refs.diagDomain,
						this.refs.diagBtn,
						E('button', {
							'type': 'button',
							'class': 'n1-btn',
							'click': function() { self.refs.diagDomain.value = 'www.google.com'; self.refs.diagDomain.focus(); }
						}, '填入 google.com'),
						E('button', {
							'type': 'button',
							'class': 'n1-btn',
							'click': function() { self.refs.diagDomain.value = 'upos-sz-estgoss.bilivideo.com'; self.refs.diagDomain.focus(); }
						}, '填入 B 站 CDN')
					]),
					this.refs.diagErr
				]),
				this.refs.diagOut
			]),

			E('section', { 'class': 'n1-section', 'aria-label': 'mosdns 核心参数' }, [
				E('div', { 'class': 'n1-section-header' }, [
					E('div', {}, [
						E('h3', {}, '核心参数配置'),
						E('p', { 'class': 'n1-section-desc' }, '修改监听地址、上下游 DoH 与缓存策略，保存后自动平滑重启并校验端口。')
					])
				]),
				E('div', { 'class': 'n1-form' }, [
					n1api.formRow({ label: '监听地址与端口', forId: ids.listen, control: this.refs.listen }),
					n1api.formRow({ label: '日志级别', forId: ids.logLevel, control: this.refs.logLevel }),
					n1api.formRow({ label: '国内 DoH 上游', forId: ids.cnUp, control: this.refs.cnUpstreams, hint: '每行填写 1 个 DoH/DNS 上游地址。' }),
					n1api.formRow({ label: '境外 DoH 上游', forId: ids.glUp, control: this.refs.globalUpstreams, hint: '每行填写 1 个境外加密上游地址。' }),
					n1api.formRow({ label: '国内缓存惰性 TTL（秒）', forId: ids.ttlCn, control: this.refs.ttlCn }),
					n1api.formRow({ label: '境外缓存惰性 TTL（秒）', forId: ids.ttlGl, control: this.refs.ttlGlobal }),
					n1api.formRow({ label: '兜底缓存惰性 TTL（秒）', forId: ids.ttlFb, control: this.refs.ttlFallback }),
					n1api.formRow({
						label: 'IPv6 AAAA 过滤',
						control: E('div', { 'class': 'n1-check-stack' }, [
							E('label', { 'class': 'n1-check-label' }, [ this.refs.blockGfwAaaa, E('span', {}, '对境外分流域名（$gfw）屏蔽 AAAA，避免 IPv6 绕过 IPv4 tproxy') ]),
							E('label', { 'class': 'n1-check-label' }, [ this.refs.blockBiliAaaa, E('span', {}, '对 bilivideo.com 屏蔽 AAAA，优化 B 站播放调度') ])
						])
					}),
					n1api.formRow({
						label: 'estgoss ECS 调度',
						forId: ids.ecsSub,
						control: E('div', { 'class': 'n1-inline-row' }, [
							E('label', { 'class': 'n1-check-label' }, [ this.refs.estgossEcs, E('span', {}, '启用 ECS 子网附加') ]),
							this.refs.estgossSubnet
						])
					})
				]),
				E('div', { 'class': 'n1-actions' }, [
					E('button', {
						'type': 'button',
						'class': 'n1-btn n1-btn-primary has-icon',
						'click': function(ev) { self.handleSaveConfig(ev); }
					}, [ n1api.icon('save', 15), '校验并保存配置' ])
				])
			]),

			E('section', { 'class': 'n1-section', 'aria-label': '自定义分流规则' }, [
				E('div', { 'class': 'n1-section-header' }, [
					E('div', {}, [
						E('h3', {}, '自定义分流规则'),
						E('p', { 'class': 'n1-section-desc' }, '每行填写一个域名后缀，支持以 # 开头添加注释。')
					])
				]),
				E('div', { 'class': 'n1-grid-3' }, [
					E('div', { 'class': 'n1-subcard' }, [
						E('label', { 'for': ids.bl, 'class': 'n1-subcard-title' }, 'blacklist.txt（拦截与去 PCDN）'),
						E('span', { 'class': 'n1-field-hint' }, '匹配的域名直接返回空应答'),
						this.refs.blacklist
					]),
					E('div', { 'class': 'n1-subcard' }, [
						E('label', { 'for': ids.ccn, 'class': 'n1-subcard-title' }, 'custom_cn.txt（强制国内直连）'),
						E('span', { 'class': 'n1-field-hint' }, '追加挂载到 cn 域名集'),
						this.refs.customCn
					]),
					E('div', { 'class': 'n1-subcard' }, [
						E('label', { 'for': ids.cgfw, 'class': 'n1-subcard-title' }, 'custom_gfw.txt（强制境外代理）'),
						E('span', { 'class': 'n1-field-hint' }, '追加挂载到 gfw 域名集'),
						this.refs.customGfw
					])
				]),
				E('div', { 'class': 'n1-actions' }, [
					E('button', {
						'type': 'button',
						'class': 'n1-btn n1-btn-primary has-icon',
						'click': function(ev) { self.handleSaveRules(ev); }
					}, [ n1api.icon('save', 15), '校验并保存规则' ])
				])
			]),

			E('section', { 'class': 'n1-section', 'aria-label': '进阶 YAML 编辑' }, [
				E('details', { 'class': 'n1-details' }, [
					E('summary', {}, [
						E('span', { 'class': 'n1-details-chevron n1-icon', 'aria-hidden': 'true' }, [ n1api.icon('chevron-right', 15) ]),
						'进阶：在线编辑原始 mosdns/config.yaml'
					]),
					E('div', { 'class': 'n1-details-body' }, [
						E('label', { 'for': ids.raw, 'class': 'n1-field-hint' },
							'应用前会执行 mosdns config conv 严格校验并备份 .bak；若重启后 53 端口不可达则自动回滚。'),
						this.refs.rawYaml,
						E('div', { 'class': 'n1-actions' }, [
							E('button', {
								'type': 'button',
								'class': 'n1-btn n1-btn-primary has-icon',
								'click': function(ev) { self.handleSaveRaw(ev); }
							}, [ n1api.icon('save', 15), '校验并应用 YAML' ]),
							E('button', {
								'type': 'button',
								'class': 'n1-btn n1-btn-danger-outline has-icon',
								'click': function(ev) { self.handleRestoreDefault(ev); }
							}, [ n1api.icon('restart', 15), '恢复默认模板' ])
						])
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
