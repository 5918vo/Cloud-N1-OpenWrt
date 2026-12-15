'use strict';
'require view';
'require n1-netstack.api as n1api';

/*
 * Tab 2: DNS 与分流（mosdns）
 * 统一浅色监控台风格：共享顶栏 + 副标题操作栏 + 4 列紧凑指标卡 + 双药丸服务控制卡 +
 * 规则文件表 + 内置 DNS 诊断 + 核心参数 + 自定义分流规则 + 原始 YAML 预检编辑。
 */

var CACHE_TAGS = [
	{ id: 'cache_cn',       title: '国内缓存', tag: 'cache_cn',       icon: 'dns' },
	{ id: 'cache_global',   title: '境外缓存', tag: 'cache_global',   icon: 'shield' },
	{ id: 'cache_fallback', title: '兜底缓存', tag: 'cache_fallback', icon: 'activity' }
];

return view.extend({
	data: null,
	refs: {},

	load: function() {
		return Promise.resolve(null);
	},

	reloadData: function(showSpin) {
		var self = this;
		var iconEl = this.refs.refreshIcon;
		var topIconEl = this.refs.shellHeader && this.refs.shellHeader.refreshIcon;
		if (showSpin && iconEl) iconEl.classList.add('n1-spin');
		if (showSpin && topIconEl) topIconEl.classList.add('n1-spin');
		return n1api.call('dns-info').then(function(d) {
			if (iconEl) iconEl.classList.remove('n1-spin');
			if (topIconEl) topIconEl.classList.remove('n1-spin');
			self.data = d;
			self.populate();
			return d;
		});
	},

	populate: function() {
		var d = this.data || {};
		if (!d.ok) {
			if (this.refs.shellHeader)
				this.refs.shellHeader.setStatus('bad', '连接异常');
			if (this.refs.svcStateBadge) {
				this.refs.svcStateBadge.className = 'n1-ov-badge bad';
				this.refs.svcStateBadge.textContent = '数据读取失败';
			}
			n1api.toast('无法加载 mosdns 状态：' + (d.message || '请检查服务运行状态并重试'), 'danger');
			return;
		}

		var svc = d.service || {};
		var isUp = !!svc.running;
		if (this.refs.shellHeader) {
			this.refs.shellHeader.setStatus(isUp ? 'ok' : 'bad', isUp ? '在线' : '服务离线');
			this.refs.shellHeader.setMetaPill(isUp ? 'mosdns :53 运行中' : 'mosdns 已停止');
		}
		if (this.refs.svcStateBadge) {
			this.refs.svcStateBadge.className = 'n1-ov-badge ' + (isUp ? 'ok' : 'bad');
			this.refs.svcStateBadge.textContent = isUp ? 'DNS 解析正常' : 'mosdns 已停止';
		}

		var metrics = d.metrics || {};
		var caches = metrics.caches || {};
		var self = this;
		var totalQueries = 0;

		CACHE_TAGS.forEach(function(ct) {
			var m = caches[ct.id] || {};
			var ref = self.refs.metrics[ct.id];
			if (!ref) return;
			totalQueries += (parseInt(m.query_total, 10) || 0);
			if (!metrics.reachable) {
				ref.badge.textContent = ':9090 不可达';
				ref.badge.className = 'n1-ov-badge bad';
				ref.hero.textContent = '离线';
				ref.meta1.textContent = '127.0.0.1:9090/metrics 未响应';
				ref.meta2.textContent = ct.tag;
				return;
			}
			var rateNum = typeof m.hit_rate === 'number' ? m.hit_rate : 0;
			ref.badge.textContent = ct.tag;
			ref.badge.className = 'n1-ov-badge ' + (rateNum >= 50 ? 'ok' : 'info');
			ref.hero.textContent = rateNum.toFixed(1) + '%';
			ref.meta1.textContent = '查询 ' + n1api.fmtNum(m.query_total || 0) + ' · 命中 ' + n1api.fmtNum(m.hit_total || 0);
			ref.meta2.textContent = '惰性 ' + n1api.fmtNum(m.lazy_hit_total || 0) + ' · 条目 ' + n1api.fmtNum(m.size_current || 0);
		});

		this.refs.svcStrip.update(svc, metrics.reachable
			? ('累计查询 ' + n1api.fmtNum(totalQueries) + ' · 预检 + 53 端口存活事务保护')
			: '配置变更采用预检 + 备份 + 53 端口存活校验事务');

		this.refs.ruleTbody.innerHTML = '';
		var ruleFiles = d.rule_files || [];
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

		this.refs.kpiRuleBadge.textContent = existingCnt + '/' + ruleFiles.length + ' 文件就绪';
		this.refs.kpiRuleBadge.className = 'n1-ov-badge ' + (ruleFiles.length && existingCnt === ruleFiles.length ? 'ok' : 'warn');
		this.refs.kpiRuleHero.textContent = n1api.fmtNum(totalLines) + ' 行';
		this.refs.kpiRuleMeta1.textContent = '覆盖国内 / 境外 / 去广告与自定义规则集';
		this.refs.kpiRuleMeta2.textContent = latestUpd ? ('最近更新 ' + latestUpd) : '暂无规则更新时间';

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
					E('td', { 'class': 'n1-mono', 'style': 'font-weight:600' }, rf.name),
					E('td', {}, rf.desc || '—'),
					E('td', { 'class': 'n1-mono' }, rf.exists ? n1api.fmtNum(rf.lines) : E('span', { 'class': 'n1-ov-badge warn' }, '缺失')),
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

		this.refs.shellHeader = n1api.renderShellHeader('dns', {
			statusLevel: 'ok',
			statusText: '在线',
			refreshText: '刷新状态',
			metaPillText: 'mosdns :53',
			onRefresh: function() { self.reloadData(true); }
		});

		this.refs.svcStateBadge = E('span', { 'class': 'n1-ov-badge ok' }, 'DNS 解析正常');
		this.refs.refreshIcon = n1api.icon('refresh', 14);

		var actionBar = E('div', { 'class': 'n1-ov-actionbar' }, [
			E('div', { 'class': 'n1-ov-subtitle-wrap' }, [
				E('p', { 'class': 'n1-ov-subtitle' }, '查看 mosdns 实时缓存命中率与分流规则，调整国内外 DoH 上游、自定义清单或执行本地 53 解析诊断'),
				this.refs.svcStateBadge
			]),
			E('div', { 'class': 'n1-ov-actions' }, [
				E('button', {
					'type': 'button',
					'class': 'n1-ov-btn',
					'click': function() { self.reloadData(true); }
				}, [ this.refs.refreshIcon, '刷新状态' ]),
				E('button', {
					'type': 'button',
					'class': 'n1-ov-btn n1-ov-btn-primary',
					'click': function(ev) { self.handleSaveConfig(ev); }
				}, [ n1api.icon('save', 14), '校验并保存配置' ])
			])
		]);

		this.refs.svcStrip = n1api.makeServiceStrip('mosdns', {
			onChanged: function() { self.reloadData(false); }
		});
		this.refs.svcStrip.el.classList.add('is-single');

		// 4-Column Compact KPI Strip: 3 Caches + Rule Files Summary
		var kpiCards = CACHE_TAGS.map(function(ct) {
			var badge = E('span', { 'class': 'n1-ov-badge info' }, ct.tag);
			var hero = E('div', { 'class': 'n1-ov-kpi-hero' }, '—%');
			var meta1 = E('div', {}, '查询 —');
			var meta2 = E('div', {}, '惰性 —');
			self.refs.metrics[ct.id] = { badge: badge, hero: hero, meta1: meta1, meta2: meta2 };
			return E('div', { 'class': 'n1-ov-kpi-card is-compact' }, [
				E('div', { 'class': 'n1-ov-kpi-head' }, [
					E('span', { 'class': 'n1-ov-kpi-title' }, [ n1api.icon(ct.icon, 15), ct.title ]),
					badge
				]),
				hero,
				E('div', { 'class': 'n1-ov-kpi-meta' }, [ meta1, meta2 ])
			]);
		});

		this.refs.kpiRuleBadge = E('span', { 'class': 'n1-ov-badge ok' }, '规则集');
		this.refs.kpiRuleHero = E('div', { 'class': 'n1-ov-kpi-hero' }, '— 行');
		this.refs.kpiRuleMeta1 = E('div', {}, '规则文件统计');
		this.refs.kpiRuleMeta2 = E('div', {}, '最近更新 —');

		kpiCards.push(E('div', { 'class': 'n1-ov-kpi-card is-compact' }, [
			E('div', { 'class': 'n1-ov-kpi-head' }, [
				E('span', { 'class': 'n1-ov-kpi-title' }, [ n1api.icon('server', 15), '分流规则集' ]),
				this.refs.kpiRuleBadge
			]),
			this.refs.kpiRuleHero,
			E('div', { 'class': 'n1-ov-kpi-meta' }, [
				this.refs.kpiRuleMeta1,
				this.refs.kpiRuleMeta2
			])
		]));

		var kpiGrid = E('section', { 'class': 'n1-ov-kpi-grid-4', 'aria-label': 'DNS 缓存与规则核心指标' }, kpiCards);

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
		}, [ n1api.icon('search', 14), '查询解析' ]);

		this.refs.diagOut = E('pre', { 'class': 'n1-log', 'aria-live': 'polite' },
			'输入域名并点击「查询解析」，检测 127.0.0.1:53 的 A 与 AAAA 返回及耗时。');

		var node = E('div', { 'class': 'cbi-map n1-app n1-ov-app' }, [
			n1api.dashboardCss(),
			this.refs.shellHeader.el,
			E('div', { 'class': 'n1-ov-body' }, [
				actionBar,
				this.refs.svcStrip.el,
				kpiGrid,

				E('section', { 'class': 'n1-section', 'aria-label': '内置 DNS 诊断' }, [
					E('div', { 'class': 'n1-section-header' }, [
						E('div', {}, [
							E('h3', {}, [ n1api.icon('search', 16), '内置 DNS 诊断' ]),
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

				E('section', { 'class': 'n1-section', 'aria-label': '规则文件状态' }, [
					E('div', { 'class': 'n1-section-header' }, [
						E('div', {}, [
							E('h3', {}, [ n1api.icon('dns', 16), '分流规则文件状态' ]),
							E('p', { 'class': 'n1-section-desc' }, '采集自本地规则目录及 Prometheus 端点 127.0.0.1:9090/metrics。')
						]),
						E('button', {
							'type': 'button',
							'class': 'n1-btn n1-btn-sm has-icon',
							'click': function() { self.reloadData(true); }
						}, [ n1api.icon('refresh', 13), '刷新指标' ])
					]),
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

				E('section', { 'class': 'n1-section', 'aria-label': 'mosdns 核心参数' }, [
					E('div', { 'class': 'n1-section-header' }, [
						E('div', {}, [
							E('h3', {}, [ n1api.icon('settings', 16), '核心参数配置' ]),
							E('p', { 'class': 'n1-section-desc' }, '修改监听地址、上下游 DoH 与缓存策略，保存后自动平滑重启并校验 53 端口。')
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
						}, [ n1api.icon('save', 14), '校验并保存配置' ])
					])
				]),

				E('section', { 'class': 'n1-section', 'aria-label': '自定义分流规则' }, [
					E('div', { 'class': 'n1-section-header' }, [
						E('div', {}, [
							E('h3', {}, [ n1api.icon('edit', 16), '自定义分流规则' ]),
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
						}, [ n1api.icon('save', 14), '校验并保存规则' ])
					])
				]),

				E('details', { 'class': 'n1-ov-diag-details' }, [
					E('summary', {}, [
						E('span', { 'class': 'n1-ov-diag-summary-left' }, [
							n1api.icon('terminal', 15),
							E('span', {}, '进阶：在线编辑原始 mosdns/config.yaml'),
							E('span', { 'class': 'n1-ov-badge info' }, '预检 + 自动回滚')
						]),
						E('span', { 'class': 'n1-ov-diag-summary-right' }, [
							'展开编辑器',
							E('span', { 'class': 'n1-ov-diag-chevron', 'aria-hidden': 'true' }, [ n1api.icon('chevron-right', 14) ])
						])
					]),
					E('div', { 'class': 'n1-ov-diag-body' }, [
						E('div', { 'class': 'n1-details-body', 'style': 'margin-top:0' }, [
							E('label', { 'for': ids.raw, 'class': 'n1-field-hint' },
								'应用前会执行 mosdns config conv 严格校验并备份 .bak；若重启后 53 端口不可达则自动回滚。'),
							this.refs.rawYaml,
							E('div', { 'class': 'n1-actions' }, [
								E('button', {
									'type': 'button',
									'class': 'n1-btn n1-btn-primary has-icon',
									'click': function(ev) { self.handleSaveRaw(ev); }
								}, [ n1api.icon('save', 14), '校验并应用 YAML' ]),
								E('button', {
									'type': 'button',
									'class': 'n1-btn n1-btn-danger-outline has-icon',
									'click': function(ev) { self.handleRestoreDefault(ev); }
								}, [ n1api.icon('restart', 14), '恢复默认模板' ])
							])
						])
					])
				])
			])
		]);

		if (this.data && this.data.ok) {
			this.populate();
		}
		else {
			this.refs.svcStateBadge.className = 'n1-ov-badge info';
			this.refs.svcStateBadge.textContent = '载入状态中…';
			this.refs.ruleTbody.appendChild(E('tr', {}, [
				E('td', { 'colspan': '5', 'class': 'n1-muted', 'style': 'padding:16px;text-align:center' }, '正在加载规则文件与配置…')
			]));
			this.reloadData(true);
		}
		return node;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
