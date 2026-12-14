'use strict';
'require view';
'require n1-netstack.api as n1api';

/*
 * Tab 3: 代理与透明转发（mihomo & n1-tproxy）
 * 严格脱敏：订阅 URL 只写不回显；.api-secret 仅在后端使用，前端永不接触。
 */

function delayClass(d) {
	if (!d || d <= 0) return 'n1-muted';
	if (d < 150) return 'n1-delay-ok';
	if (d < 400) return 'n1-delay-mid';
	return 'n1-delay-bad';
}

return view.extend({
	data: null,
	selectedGroup: null,
	refs: {},

	load: function() {
		return n1api.call('proxy-info');
	},

	reloadData: function() {
		var self = this;
		return n1api.call('proxy-info').then(function(d) {
			self.data = d;
			self.populate();
			return d;
		});
	},

	populate: function() {
		var d = this.data || {};
		if (!d.ok) {
			n1api.toast('加载代理信息失败：' + (d.message || '未知错误'), 'danger');
			return;
		}

		var svcs = d.services || {};
		var mhSvc = svcs.mihomo || {};
		var tpSvc = svcs['n1-tproxy'] || {};
		this.refs.mhRunSw.setRunning(!!mhSvc.running);
		this.refs.tpRunSw.setRunning(!!tpSvc.running);
		this.refs.modMeta.textContent = 'mihomo PID ' + (mhSvc.pid || '—')
			+ (mhSvc.running ? (' · 内存 ' + n1api.fmtKb(mhSvc.rss_kb)) : '')
			+ ' · 自启：mihomo ' + (mhSvc.enabled ? '开' : '关') + ' / tproxy ' + (tpSvc.enabled ? '开' : '关');

		var sub = d.subscription || {};
		this.refs.subWidget.setStatus(!!sub.configured, sub.updated_at || sub.config_updated_at || '');

		var mh = d.mihomo || {};
		this.refs.mixedPort.value = mh.mixed_port || 7890;
		this.refs.tproxyPort.value = mh.tproxy_port || 7893;
		this.refs.allowLan.checked = mh.allow_lan !== false;
		this.refs.mode.value = mh.mode || 'rule';
		this.refs.ipv6.checked = !!mh.ipv6;
		this.refs.logLevel.value = mh.log_level || 'warning';
		this.refs.headerYaml.value = d.header_yaml || '';

		var groups = d.groups || [];
		if (!this.selectedGroup || !groups.some(function(g) { return g.name === this.selectedGroup; }, this))
			this.selectedGroup = groups.length ? groups[0].name : null;
		this.renderGroups(groups);

		var tp = d.tproxy || {};
		this.refs.tpEnabled.checked = !!tp.enabled;
		this.refs.tpBadge.textContent = tp.nft_active ? 'nft 表已激活' : 'nft 表未加载';
		this.refs.tpBadge.className = tp.nft_active ? 'label success' : 'label warning';
		this.refs.tpChinaCount.textContent = '国内直连 IP 段：' + (tp.china_ip_count || 0) + ' 条';
		this.refs.tpMode.value = tp.mode || 'blacklist';
		this.refs.tpBypassIps.value = (tp.bypass_ips || []).join('\n');
		this.refs.tpBypassMacs.value = (tp.bypass_macs || []).join('\n');
		this.refs.tpWhiteIps.value = (tp.whitelist_ips || []).join('\n');
		this.refs.tpWhiteMacs.value = (tp.whitelist_macs || []).join('\n');
		this.refs.tpDirectCidrs.value = (tp.custom_direct_cidrs || []).join('\n');
		this.syncTproxyModeUI();
	},

	syncTproxyModeUI: function() {
		var isWhite = (this.refs.tpMode.value === 'whitelist');
		this.refs.tpBlacklistBox.style.display = isWhite ? 'none' : '';
		this.refs.tpWhitelistBox.style.display = isWhite ? '' : 'none';
	},

	renderGroups: function(groups) {
		var self = this;
		this.refs.groupPills.innerHTML = '';
		this.refs.nodeGrid.innerHTML = '';

		if (!groups.length) {
			this.refs.groupMeta.textContent = '未获取到 mihomo 策略组（请检查 mihomo 是否运行及 9095 API 是否正常）';
			return;
		}

		var activeGroup = null;
		groups.forEach(function(g) {
			if (g.name === self.selectedGroup) activeGroup = g;
			var btn = E('button', {
				'type': 'button',
				'class': (g.name === self.selectedGroup) ? 'btn cbi-button cbi-button-action' : 'btn cbi-button',
				'click': function() {
					self.selectedGroup = g.name;
					self.renderGroups(groups);
				}
			}, g.name + ' (' + (g.now || '—') + ')');
			self.refs.groupPills.appendChild(btn);
		});

		if (!activeGroup) activeGroup = groups[0];
		this.refs.groupMeta.textContent = '策略组：' + activeGroup.name
			+ ' · 类型：' + activeGroup.type
			+ ' · 当前节点：' + (activeGroup.now || '—')
			+ '（共 ' + (activeGroup.all || []).length + ' 个候选）';

		(activeGroup.all || []).forEach(function(node) {
			var isNow = (node.name === activeGroup.now);
			var delayEl = E('span', { 'class': 'n1-mono ' + delayClass(node.delay) },
				node.delay > 0 ? (node.delay + ' ms') : '—');
			var pingBtn = E('button', {
				'type': 'button',
				'class': 'btn cbi-button',
				'style': 'padding:2px 6px;font-size:82%',
				'click': function(ev) {
					ev.stopPropagation();
					pingBtn.disabled = true;
					delayEl.textContent = '测速中…';
					n1api.callJson('proxy-delay', { name: node.name, type: 'node' }).then(function(res) {
						pingBtn.disabled = false;
						var d = (res.delays && res.delays[node.name]) || 0;
						node.delay = d;
						delayEl.className = 'n1-mono ' + delayClass(d);
						delayEl.textContent = d > 0 ? (d + ' ms') : '超时';
					});
				}
			}, '测速');

			var card = E('div', {
				'class': 'n1-node-card' + (isNow ? ' active' : ''),
				'click': function() {
					if (activeGroup.type !== 'Selector') {
						n1api.toast('当前策略组类型为 ' + activeGroup.type + '，仅 Selector 类型支持手动切换节点', 'warning');
						return;
					}
					n1api.callJson('proxy-select', { group: activeGroup.name, node: node.name }).then(function(res) {
						n1api.toast(res.ok ? (activeGroup.name + ' 已切换至 ' + node.name) : (res.message || '切换失败'),
							res.ok ? 'info' : 'danger');
						if (res.ok) {
							activeGroup.now = node.name;
							self.renderGroups(groups);
						}
					});
				}
			}, [
				E('div', { 'style': 'font-weight:600;word-break:break-all' }, node.name),
				E('div', { 'class': 'n1-card-head', 'style': 'margin:0' }, [
					E('span', { 'class': 'n1-muted' }, node.type || ''),
					E('span', { 'class': 'n1-badge-gap' }, [ delayEl, pingBtn ])
				])
			]);
			self.refs.nodeGrid.appendChild(card);
		});
	},

	handleGroupDelay: function(ev) {
		var self = this;
		if (!this.selectedGroup) return;
		ev.target.disabled = true;
		n1api.toast('正在测试策略组「' + this.selectedGroup + '」延迟…', 'info');
		n1api.callJson('proxy-delay', { name: this.selectedGroup, type: 'group' }).then(function(res) {
			ev.target.disabled = false;
			if (!res.ok) {
				n1api.toast(res.message || '延迟测试失败', 'danger');
				return;
			}
			var delays = res.delays || {};
			var groups = (self.data && self.data.groups) || [];
			groups.forEach(function(g) {
				if (g.name !== self.selectedGroup) return;
				(g.all || []).forEach(function(n) {
					if (typeof delays[n.name] === 'number') n.delay = delays[n.name];
				});
			});
			self.renderGroups(groups);
			n1api.toast('策略组延迟测试完成', 'info');
		});
	},

	handleSaveSub: function(runUpdate, ev) {
		var self = this;
		var url = this.refs.subWidget.getValue();
		if (!url) {
			n1api.toast('请输入新的订阅地址（以 http:// 或 https:// 开头）', 'warning');
			return;
		}
		ev.target.disabled = true;
		n1api.callJson('proxy-save-sub', { sub_url: url, run_update: !!runUpdate }).then(function(res) {
			ev.target.disabled = false;
			self.refs.subWidget.clear();
			if (res.log_tail) {
				self.refs.subLog.style.display = '';
				self.refs.subLog.textContent = res.log_tail;
			}
			n1api.toast(res.message || (res.ok ? '操作完成' : '失败'), res.ok ? 'info' : 'danger');
			return self.reloadData();
		});
	},

	handleTestSub: function(ev) {
		var self = this;
		ev.target.disabled = true;
		this.refs.subLog.style.display = '';
		this.refs.subLog.textContent = '正在拉取并校验订阅（mihomo -t），请稍候…';
		n1api.call('proxy-test-sub').then(function(res) {
			ev.target.disabled = false;
			self.refs.subLog.textContent = res.log_tail || res.message || '';
			n1api.toast(res.message || (res.ok ? '拉取成功' : '拉取失败'), res.ok ? 'info' : 'danger');
			if (res.ok) return self.reloadData();
		});
	},

	handleSaveMihomo: function(ev) {
		var self = this;
		var payload = {
			mixed_port: parseInt(this.refs.mixedPort.value, 10) || 7890,
			tproxy_port: parseInt(this.refs.tproxyPort.value, 10) || 7893,
			allow_lan: !!this.refs.allowLan.checked,
			mode: this.refs.mode.value,
			ipv6: !!this.refs.ipv6.checked,
			log_level: this.refs.logLevel.value
		};
		n1api.confirm('保存 mihomo 核心配置',
			'将使用 mihomo -t 严格校验拼装后的配置，再留存 .bak 备份并热重载（失败自动回滚）。确认继续？',
			'校验并保存', 'cbi-button-apply',
			function() {
				ev.target.disabled = true;
				n1api.callJson('proxy-save-mihomo', payload).then(function(res) {
					ev.target.disabled = false;
					n1api.toast(res.message || (res.ok ? '已生效' : '失败'), res.ok ? 'info' : 'danger');
					if (res.ok) return self.reloadData();
				});
			});
	},

	handleSaveHeader: function(ev) {
		var self = this;
		var content = this.refs.headerYaml.value || '';
		n1api.confirm('应用原始 header.yaml',
			'后端会自动补齐本机 .api-secret 并执行 mihomo -t 校验；不通过拒绝生效，重载失败自动回滚。确认继续？',
			'校验并应用', 'cbi-button-apply',
			function() {
				ev.target.disabled = true;
				n1api.callJson('proxy-save-header', { content: content }).then(function(res) {
					ev.target.disabled = false;
					n1api.toast(res.message || (res.ok ? '已生效' : '失败'), res.ok ? 'info' : 'danger');
					if (res.ok) return self.reloadData();
				});
			});
	},

	handleSaveTproxy: function(ev) {
		var self = this;
		var payload = {
			enabled: !!this.refs.tpEnabled.checked,
			mode: this.refs.tpMode.value,
			bypass_ips: n1api.splitLines(this.refs.tpBypassIps.value),
			bypass_macs: n1api.splitLines(this.refs.tpBypassMacs.value),
			whitelist_ips: n1api.splitLines(this.refs.tpWhiteIps.value),
			whitelist_macs: n1api.splitLines(this.refs.tpWhiteMacs.value),
			custom_direct_cidrs: n1api.splitLines(this.refs.tpDirectCidrs.value)
		};
		n1api.confirm('应用 n1-tproxy 透明转发配置',
			'保存前会运行 nft -c 预检完整规则表，预检不通过绝不改动现网表；应用失败自动回滚。确认保存？',
			'预检并生效', 'cbi-button-apply',
			function() {
				ev.target.disabled = true;
				n1api.callJson('proxy-save-tproxy', payload).then(function(res) {
					ev.target.disabled = false;
					n1api.toast(res.message || (res.ok ? '已生效' : '失败'), res.ok ? 'info' : 'danger');
					if (res.ok) return self.reloadData();
				});
			});
	},

	render: function(initialData) {
		var self = this;
		this.data = initialData || {};
		this.refs = {};

		this.refs.subWidget = n1api.secretInput({
			label: '订阅地址',
			placeholder: '粘贴新订阅 URL（http:// 或 https://，只写不回显）'
		});
		this.refs.subLog = E('pre', { 'class': 'n1-log', 'style': 'display:none;max-height:14em;margin-top:8px' }, '');

		this.refs.groupPills = E('div', { 'class': 'n1-pill-list' });
		this.refs.groupMeta = E('div', { 'class': 'n1-muted', 'style': 'margin:6px 0' }, '');
		this.refs.nodeGrid = E('div', { 'class': 'n1-node-grid' });

		this.refs.mixedPort = E('input', { 'type': 'number', 'class': 'cbi-input-text', 'min': '1024', 'max': '65535' });
		this.refs.tproxyPort = E('input', { 'type': 'number', 'class': 'cbi-input-text', 'min': '1024', 'max': '65535' });
		this.refs.allowLan = E('input', { 'type': 'checkbox' });
		this.refs.mode = E('select', { 'class': 'cbi-input-select' }, [
			E('option', { 'value': 'rule' }, 'rule（规则分流）'),
			E('option', { 'value': 'global' }, 'global（全局代理）'),
			E('option', { 'value': 'direct' }, 'direct（全局直连）')
		]);
		this.refs.ipv6 = E('input', { 'type': 'checkbox' });
		this.refs.logLevel = E('select', { 'class': 'cbi-input-select' }, [
			E('option', { 'value': 'silent' }, 'silent'),
			E('option', { 'value': 'error' }, 'error'),
			E('option', { 'value': 'warning' }, 'warning'),
			E('option', { 'value': 'info' }, 'info'),
			E('option', { 'value': 'debug' }, 'debug')
		]);
		this.refs.headerYaml = E('textarea', { 'class': 'n1-textarea-lg' });

		this.refs.tpEnabled = E('input', { 'type': 'checkbox' });
		this.refs.tpBadge = E('span', { 'class': 'label' }, '—');
		this.refs.tpChinaCount = E('span', { 'class': 'n1-muted' }, '');
		this.refs.tpMode = E('select', {
			'class': 'cbi-input-select',
			'change': function() { self.syncTproxyModeUI(); }
		}, [
			E('option', { 'value': 'blacklist' }, '全屋代理（黑名单绕过模式）'),
			E('option', { 'value': 'whitelist' }, '仅指定设备代理（白名单模式）')
		]);
		this.refs.tpBypassIps = E('textarea', { 'class': 'n1-textarea', 'placeholder': '每行一个 IPv4，如 192.168.5.50' });
		this.refs.tpBypassMacs = E('textarea', { 'class': 'n1-textarea', 'placeholder': '每行一个 MAC，如 aa:bb:cc:dd:ee:ff' });
		this.refs.tpWhiteIps = E('textarea', { 'class': 'n1-textarea', 'placeholder': '每行一个需要走代理的设备 IPv4' });
		this.refs.tpWhiteMacs = E('textarea', { 'class': 'n1-textarea', 'placeholder': '每行一个需要走代理的设备 MAC' });
		this.refs.tpDirectCidrs = E('textarea', { 'class': 'n1-textarea', 'placeholder': '每行一个直连目标 IP/CIDR，如 1.2.3.0/24' });

		this.refs.tpBlacklistBox = E('div', { 'class': 'n1-grid-2' }, [
			E('div', { 'class': 'n1-card' }, [ E('strong', {}, '绕过代理的设备 IP 列表'), this.refs.tpBypassIps ]),
			E('div', { 'class': 'n1-card' }, [ E('strong', {}, '绕过代理的设备 MAC 列表'), this.refs.tpBypassMacs ])
		]);
		this.refs.tpWhitelistBox = E('div', { 'class': 'n1-grid-2', 'style': 'display:none' }, [
			E('div', { 'class': 'n1-card' }, [ E('strong', {}, '仅代理的设备 IP 列表'), this.refs.tpWhiteIps ]),
			E('div', { 'class': 'n1-card' }, [ E('strong', {}, '仅代理的设备 MAC 列表'), this.refs.tpWhiteMacs ])
		]);

		this.refs.mhRunSw = n1api.runningSwitch('mihomo', {
			prefix: 'mihomo',
			initial: false,
			onChanged: function() { self.reloadData(); }
		});
		this.refs.tpRunSw = n1api.runningSwitch('n1-tproxy', {
			prefix: 'n1-tproxy',
			initial: false,
			onChanged: function() { self.reloadData(); }
		});
		this.refs.modMeta = E('span', { 'class': 'n1-muted n1-mono' }, '');

		var node = E('div', { 'class': 'cbi-map' }, [
			n1api.baseStyle(),
			n1api.dashboardCss(),
			E('h2', {}, '代理与透明转发（mihomo & n1-tproxy）'),

			E('div', { 'class': 'n1-mod-bar' }, [
				E('div', { 'class': 'n1-mod-bar-item' }, [
					this.refs.mhRunSw.el,
					this.refs.tpRunSw.el,
					this.refs.modMeta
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
				E('h3', {}, '订阅源管理（只写不回显）'),
				this.refs.subWidget.el,
				E('div', { 'class': 'n1-actions' }, [
					E('button', {
						'class': 'btn cbi-button cbi-button-apply',
						'click': function(ev) { self.handleSaveSub(false, ev); }
					}, '仅保存订阅地址'),
					E('button', {
						'class': 'btn cbi-button cbi-button-action',
						'click': function(ev) { self.handleSaveSub(true, ev); }
					}, '保存并拉取更新'),
					E('button', {
						'class': 'btn cbi-button',
						'click': function(ev) { self.handleTestSub(ev); }
					}, '一键拉取测试现有订阅')
				]),
				this.refs.subLog
			]),

			E('div', { 'class': 'cbi-section' }, [
				E('div', { 'class': 'n1-card-head' }, [
					E('h3', { 'style': 'margin:0' }, '策略组切换与延迟测试'),
					E('div', { 'class': 'n1-inline-row' }, [
						E('button', {
							'class': 'btn cbi-button cbi-button-action',
							'click': function(ev) { self.handleGroupDelay(ev); }
						}, '一键测当前组延迟'),
						E('button', {
							'class': 'btn cbi-button',
							'click': function() { self.reloadData(); }
						}, '刷新节点')
					])
				]),
				this.refs.groupPills,
				this.refs.groupMeta,
				this.refs.nodeGrid
			]),

			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, 'mihomo 核心参数'),
				E('div', { 'class': 'n1-form-row' }, [ E('label', {}, '混合代理端口 (mixed-port)'), this.refs.mixedPort ]),
				E('div', { 'class': 'n1-form-row' }, [ E('label', {}, '透明代理端口 (tproxy-port)'), this.refs.tproxyPort ]),
				E('div', { 'class': 'n1-form-row' }, [ E('label', {}, '运行模式 (mode)'), this.refs.mode ]),
				E('div', { 'class': 'n1-form-row' }, [ E('label', {}, '日志级别 (log-level)'), this.refs.logLevel ]),
				E('div', { 'class': 'n1-form-row' }, [
					E('label', {}, '网络开关'),
					E('div', { 'class': 'n1-inline-row' }, [
						E('label', { 'class': 'n1-switch' }, [ this.refs.allowLan, E('span', {}, '允许局域网连接 (allow-lan)') ]),
						E('label', { 'class': 'n1-switch', 'style': 'margin-left:16px' }, [ this.refs.ipv6, E('span', {}, '启用 IPv6') ])
					])
				]),
				E('div', { 'class': 'n1-actions' }, [
					E('button', {
						'class': 'btn cbi-button cbi-button-apply',
						'click': function(ev) { self.handleSaveMihomo(ev); }
					}, '校验 (mihomo -t) 并保存')
				]),
				E('details', { 'class': 'n1-details' }, [
					E('summary', {}, '进阶：编辑 mihomo header.yaml（已自动脱敏 secret）'),
					E('p', { 'class': 'n1-muted' }, '请保持 secret: "__API_SECRET__" 占位符，保存时后端自动注入本机真实密钥并执行 mihomo -t 校验。'),
					this.refs.headerYaml,
					E('div', { 'class': 'n1-actions' }, [
						E('button', {
							'class': 'btn cbi-button cbi-button-apply',
							'click': function(ev) { self.handleSaveHeader(ev); }
						}, '校验并保存 header.yaml')
					])
				])
			]),

			E('div', { 'class': 'cbi-section' }, [
				E('div', { 'class': 'n1-card-head' }, [
					E('h3', { 'style': 'margin:0' }, 'n1-tproxy 透明转发分流'),
					E('div', { 'class': 'n1-badge-gap' }, [ this.refs.tpBadge, this.refs.tpChinaCount ])
				]),
				E('div', { 'class': 'n1-form-row' }, [
					E('label', {}, '透明转发总开关'),
					E('label', { 'class': 'n1-switch' }, [ this.refs.tpEnabled, E('span', {}, '启用 nftables TPROXY 转发') ])
				]),
				E('div', { 'class': 'n1-form-row' }, [ E('label', {}, '设备分流模式'), this.refs.tpMode ]),
				this.refs.tpBlacklistBox,
				this.refs.tpWhitelistBox,
				E('div', { 'class': 'n1-card', 'style': 'margin-top:10px' }, [
					E('strong', {}, '自定义直连目标 CIDR 列表（叠加到 bypass_v4）'),
					this.refs.tpDirectCidrs
				]),
				E('div', { 'class': 'n1-actions' }, [
					E('button', {
						'class': 'btn cbi-button cbi-button-apply',
						'click': function(ev) { self.handleSaveTproxy(ev); }
					}, '预检 (nft -c) 并保存生效')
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
