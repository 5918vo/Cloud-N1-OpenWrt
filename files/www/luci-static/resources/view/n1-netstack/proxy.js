'use strict';
'require view';
'require n1-netstack.api as n1api';

/*
 * Tab 3: 代理与透明转发（mihomo & n1-tproxy）
 * 严格脱敏：订阅 URL 只写不回显；.api-secret 仅在后端使用，前端永不接触。
 */

function delayMeta(d) {
	if (!d || d <= 0) return { cls: 'n1-muted', text: '未测速' };
	if (d < 150) return { cls: 'n1-delay-ok', text: d + ' ms（快）' };
	if (d < 400) return { cls: 'n1-delay-mid', text: d + ' ms（中）' };
	return { cls: 'n1-delay-bad', text: d + ' ms（慢）' };
}

return view.extend({
	data: null,
	devicesData: null,
	selectedGroup: null,
	refs: {},

	load: function() {
		return Promise.all([
			n1api.call('proxy-info'),
			n1api.call('proxy-devices')
		]);
	},

	reloadData: function(showSpin) {
		var self = this;
		var iconEl = this.refs.refreshIcon;
		if (showSpin && iconEl) iconEl.classList.add('n1-spin');
		return Promise.all([
			n1api.call('proxy-info'),
			n1api.call('proxy-devices')
		]).then(function(res) {
			if (iconEl) iconEl.classList.remove('n1-spin');
			self.data = res[0] || {};
			self.devicesData = res[1] || {};
			self.populate();
			self.renderDevices();
			return res[0];
		});
	},

	reloadDevices: function(btnEl) {
		var self = this;
		if (btnEl) btnEl.disabled = true;
		return n1api.call('proxy-devices').then(function(d) {
			if (btnEl) btnEl.disabled = false;
			self.devicesData = d || {};
			self.renderDevices();
			return d;
		});
	},

	renderDevices: function() {
		var self = this;
		if (!this.refs.devTbody) return;
		this.refs.devTbody.innerHTML = '';

		var dd = this.devicesData || {};
		var list = Array.isArray(dd.devices) ? dd.devices : [];
		var q = this.refs.devSearch ? (this.refs.devSearch.value || '').trim().toLowerCase() : '';
		if (this.refs.devSearchClear)
			this.refs.devSearchClear.style.display = q ? '' : 'none';

		var modeLabel = (dd.mode === 'whitelist') ? '白名单模式（仅选中设备代理）' : '黑名单模式（默认全屋代理）';
		if (this.refs.devCountPill)
			this.refs.devCountPill.textContent = '在线/已知 ' + list.length + ' 台';
		if (this.refs.devModeMeta)
			this.refs.devModeMeta.textContent = modeLabel;

		var filtered = list.filter(function(dev) {
			if (!q) return true;
			var hay = [ dev.remark, dev.hostname, dev.ip, dev.mac, dev.state ].join(' ').toLowerCase();
			return hay.indexOf(q) !== -1;
		});

		if (!filtered.length) {
			this.refs.devTbody.appendChild(E('tr', {}, [
				E('td', { 'colspan': '5' }, [
					n1api.emptyState({
						icon: 'laptop',
						title: q ? ('未找到匹配「' + q + '」的局域网设备') : '暂未发现局域网 ARP 邻接设备',
						desc: q ? '尝试清空搜索词，或点击「刷新设备」重新扫描 br-lan。' : '当 192.168.5.0/24 设备经过 N1 旁路由通信后将自动出现在此列表。'
					})
				])
			]));
			return;
		}

		filtered.forEach(function(dev) {
			var st = String(dev.state || '').toUpperCase();
			var stCls = (st === 'REACHABLE' || st === 'DELAY') ? 'ok' : ((st === 'STALE' || st === 'PROBE') ? 'warn' : '');

			var primaryName = dev.remark || dev.hostname || '未命名设备';
			var subHost = (dev.remark && dev.hostname && dev.remark !== dev.hostname)
				? E('span', { 'class': 'n1-muted n1-mono' }, dev.hostname)
				: document.createTextNode('');

			var editBtn = E('button', {
				'type': 'button',
				'class': 'n1-btn n1-btn-ghost n1-btn-sm n1-btn-icon',
				'aria-label': '编辑设备 ' + dev.ip + ' 的备注名',
				'title': '编辑备注',
				'click': function() { self.handleRenameDevice(dev); }
			}, [ n1api.icon('edit', 14) ]);

			var sw = n1api.makeSwitch({
				initial: !!dev.proxied,
				onLabel: '走透明代理',
				offLabel: '绕过直连',
				ariaLabel: '设备 ' + (dev.display_name || dev.ip) + ' 透明代理开关',
				onToggle: function(wantProxy, setState, btnEl) {
					btnEl.disabled = true;
					n1api.callJson('proxy-device-toggle', {
						ip: dev.ip,
						mac: dev.mac,
						proxied: !!wantProxy
					}).then(function(res) {
						btnEl.disabled = false;
						if (!res.ok) {
							setState(!wantProxy);
							n1api.toast(res.message || '切换设备分流状态失败', 'danger');
							return;
						}
						setState(wantProxy);
						n1api.toast(res.message || ('已切换 ' + dev.ip + ' 分流状态'), 'ok');
						self.reloadData(false);
					});
				}
			});

			self.refs.devTbody.appendChild(E('tr', {}, [
				E('td', {}, [
					E('div', { 'class': 'n1-dev-name-cell' }, [
						E('div', { 'class': 'n1-dev-name-stack' }, [
							E('span', { 'class': dev.display_name ? 'n1-dev-primary' : 'n1-muted' }, primaryName),
							subHost
						]),
						editBtn
					])
				]),
				E('td', { 'class': 'n1-mono' }, dev.ip || '—'),
				E('td', { 'class': 'n1-mono' }, dev.mac || '—'),
				E('td', {}, [
					E('span', { 'class': 'n1-pill ' + stCls }, st || 'UNKNOWN')
				]),
				E('td', {}, [ sw.el ])
			]));
		});
	},

	handleRenameDevice: function(dev) {
		var self = this;
		var inputId = n1api.uid('dev-rename');
		var errEl = E('div', { 'class': 'n1-field-error', 'style': 'display:none' }, '');
		var input = E('input', {
			'id': inputId,
			'type': 'text',
			'class': 'n1-input',
			'value': dev.remark || '',
			'placeholder': '例如：客厅 Apple TV / 三楼电脑（留空清除备注）',
			'maxlength': '48'
		});

		var saveBtn = E('button', {
			'type': 'button',
			'class': 'n1-btn n1-btn-primary',
			'click': function() {
				var nm = (input.value || '').trim();
				saveBtn.disabled = true;
				errEl.style.display = 'none';
				n1api.callJson('proxy-device-rename', {
					mac: dev.mac || '',
					ip: dev.ip || '',
					name: nm
				}).then(function(res) {
					saveBtn.disabled = false;
					if (!res.ok) {
						errEl.textContent = res.message || '保存备注失败';
						errEl.style.display = '';
						return;
					}
					n1api.hideModal();
					n1api.toast(res.message || '设备备注已更新', 'ok');
					self.reloadDevices();
				});
			}
		}, '保存备注');

		input.addEventListener('keydown', function(ev) {
			if (ev.key === 'Enter') {
				ev.preventDefault();
				saveBtn.click();
			}
		});

		n1api.showModal({
			title: '编辑设备备注',
			body: [
				E('div', { 'class': 'n1-muted n1-mono' }, 'IP：' + (dev.ip || '—') + ' · MAC：' + (dev.mac || '—')),
				n1api.formRow({ label: '设备备注名', forId: inputId, control: input, hint: '持久化保存在 N1 本地配置目录，不进入 Git 仓库。' }),
				errEl
			],
			actions: [
				E('button', { 'type': 'button', 'class': 'n1-btn', 'click': function() { n1api.hideModal(); } }, '取消'),
				saveBtn
			],
			initialFocus: input
		});
	},

	populate: function() {
		var d = this.data || {};
		if (!d.ok) {
			n1api.toast('无法加载代理状态：' + (d.message || '请检查 mihomo 服务并重试'), 'danger');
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
		this.refs.tpBadge.className = tp.nft_active ? 'n1-pill ok' : 'n1-pill warn';
		this.refs.tpChinaCount.textContent = '国内直连段：' + n1api.fmtNum(tp.china_ip_count || 0) + ' 条';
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
			this.refs.groupMeta.textContent = '';
			this.refs.nodeGrid.appendChild(n1api.emptyState({
				icon: 'shield',
				title: '未获取到 mihomo 策略组',
				desc: '请确认 mihomo 正在运行且 9095 控制接口可访问，随后刷新节点列表。',
				action: E('button', {
					'type': 'button',
					'class': 'n1-btn has-icon',
					'click': function() { self.reloadData(true); }
				}, [ n1api.icon('refresh', 14), '重新读取节点' ])
			}));
			return;
		}

		var activeGroup = null;
		groups.forEach(function(g) {
			var isSel = (g.name === self.selectedGroup);
			if (isSel) activeGroup = g;
			var btn = E('button', {
				'type': 'button',
				'class': 'n1-seg-btn' + (isSel ? ' is-active' : ''),
				'aria-pressed': isSel ? 'true' : 'false',
				'click': function() {
					self.selectedGroup = g.name;
					self.renderGroups(groups);
				}
			}, g.name + ' · ' + (g.now || '—'));
			self.refs.groupPills.appendChild(btn);
		});

		if (!activeGroup) activeGroup = groups[0];
		this.refs.groupMeta.textContent = '策略组：' + activeGroup.name
			+ ' · 类型：' + activeGroup.type
			+ ' · 当前节点：' + (activeGroup.now || '—')
			+ '（共 ' + (activeGroup.all || []).length + ' 个候选）';

		(activeGroup.all || []).forEach(function(node) {
			var isNow = (node.name === activeGroup.now);
			var dm = delayMeta(node.delay);
			var delayEl = E('span', { 'class': 'n1-mono ' + dm.cls }, dm.text);

			var pingBtn = E('button', {
				'type': 'button',
				'class': 'n1-btn n1-btn-sm',
				'aria-label': '测试节点 ' + node.name + ' 延迟',
				'click': function() {
					pingBtn.disabled = true;
					delayEl.className = 'n1-mono n1-muted';
					delayEl.textContent = '测速中…';
					n1api.callJson('proxy-delay', { name: node.name, type: 'node' }).then(function(res) {
						pingBtn.disabled = false;
						var d = (res.delays && res.delays[node.name]) || 0;
						node.delay = d;
						if (d > 0) {
							var m = delayMeta(d);
							delayEl.className = 'n1-mono ' + m.cls;
							delayEl.textContent = m.text;
						}
						else {
							delayEl.className = 'n1-mono n1-delay-bad';
							delayEl.textContent = '超时';
						}
					});
				}
			}, '测速');

			var selectBtn = E('button', {
				'type': 'button',
				'class': 'n1-node-select',
				'aria-pressed': isNow ? 'true' : 'false',
				'aria-label': '切换策略组 ' + activeGroup.name + ' 到节点 ' + node.name + (isNow ? '（当前已选中）' : ''),
				'click': function() {
					if (activeGroup.type !== 'Selector') {
						n1api.toast('策略组类型为 ' + activeGroup.type + '，仅 Selector 类型支持手动切换节点', 'warning');
						return;
					}
					n1api.callJson('proxy-select', { group: activeGroup.name, node: node.name }).then(function(res) {
						n1api.toast(res.ok ? (activeGroup.name + ' 已切换至 ' + node.name) : (res.message || '节点切换失败'),
							res.ok ? 'ok' : 'danger');
						if (res.ok) {
							activeGroup.now = node.name;
							self.renderGroups(groups);
						}
					});
				}
			}, [
				E('span', {}, node.name),
				isNow ? E('span', { 'class': 'n1-pill info' }, [ n1api.icon('check', 12), '当前' ]) : document.createTextNode('')
			]);

			var card = E('div', { 'class': 'n1-node-card' + (isNow ? ' is-active' : '') }, [
				selectBtn,
				E('div', { 'class': 'n1-node-foot' }, [
					E('span', { 'class': 'n1-muted' }, node.type || '节点'),
					E('span', { 'class': 'n1-inline-row' }, [ delayEl, pingBtn ])
				])
			]);
			self.refs.nodeGrid.appendChild(card);
		});
	},

	handleGroupDelay: function(ev) {
		var self = this;
		var btn = ev.currentTarget;
		if (!this.selectedGroup) return;
		btn.disabled = true;
		n1api.toast('正在测试策略组「' + this.selectedGroup + '」延迟…', 'info');
		n1api.callJson('proxy-delay', { name: this.selectedGroup, type: 'group' }).then(function(res) {
			btn.disabled = false;
			if (!res.ok) {
				n1api.toast(res.message || '策略组延迟测试失败，请稍后重试', 'danger');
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
			n1api.toast('策略组「' + self.selectedGroup + '」延迟测试完成', 'ok');
		});
	},

	handleSaveSub: function(runUpdate, ev) {
		var self = this;
		var btn = ev.currentTarget;
		var url = this.refs.subWidget.getValue();
		if (!url) {
			this.refs.subWidget.input.setAttribute('aria-invalid', 'true');
			this.refs.subErr.textContent = '请输入以 http:// 或 https:// 开头的新订阅地址';
			this.refs.subErr.style.display = '';
			this.refs.subWidget.input.focus();
			return;
		}
		this.refs.subWidget.input.removeAttribute('aria-invalid');
		this.refs.subErr.style.display = 'none';

		btn.disabled = true;
		n1api.callJson('proxy-save-sub', { sub_url: url, run_update: !!runUpdate }).then(function(res) {
			btn.disabled = false;
			self.refs.subWidget.clear();
			if (res.log_tail) {
				self.refs.subLog.style.display = '';
				self.refs.subLog.textContent = res.log_tail;
			}
			n1api.toast(res.message || (res.ok ? '订阅地址已更新' : '保存失败，请检查地址格式'), res.ok ? 'ok' : 'danger');
			return self.reloadData(false);
		});
	},

	handleTestSub: function(ev) {
		var self = this;
		var btn = ev.currentTarget;
		btn.disabled = true;
		this.refs.subLog.style.display = '';
		this.refs.subLog.textContent = '正在拉取并校验订阅（mihomo -t）…';
		n1api.call('proxy-test-sub').then(function(res) {
			btn.disabled = false;
			self.refs.subLog.textContent = res.log_tail || res.message || '';
			n1api.toast(res.message || (res.ok ? '订阅拉取与校验通过' : '订阅拉取失败，请查看下方输出'), res.ok ? 'ok' : 'danger');
			if (res.ok) return self.reloadData(false);
		});
	},

	handleSaveMihomo: function(ev) {
		var self = this;
		var btn = ev.currentTarget;
		var payload = {
			mixed_port: parseInt(this.refs.mixedPort.value, 10) || 7890,
			tproxy_port: parseInt(this.refs.tproxyPort.value, 10) || 7893,
			allow_lan: !!this.refs.allowLan.checked,
			mode: this.refs.mode.value,
			ipv6: !!this.refs.ipv6.checked,
			log_level: this.refs.logLevel.value
		};
		n1api.confirm(
			'保存 mihomo 核心参数？',
			'保存前会执行 mihomo -t 校验拼装后的完整配置，保留 .bak 备份并热重载；失败自动回滚。',
			'校验并保存',
			'primary',
			function() {
				btn.disabled = true;
				n1api.callJson('proxy-save-mihomo', payload).then(function(res) {
					btn.disabled = false;
					n1api.toast(res.message || (res.ok ? 'mihomo 参数已生效' : '保存失败，请检查端口与参数'), res.ok ? 'ok' : 'danger');
					if (res.ok) return self.reloadData(false);
				});
			}
		);
	},

	handleSaveHeader: function(ev) {
		var self = this;
		var btn = ev.currentTarget;
		var content = this.refs.headerYaml.value || '';
		n1api.confirm(
			'应用原始 header.yaml？',
			'后端会自动注入本机 .api-secret 并执行 mihomo -t 校验；校验不通过将拒绝写入，重载失败自动回滚。',
			'校验并应用',
			'primary',
			function() {
				btn.disabled = true;
				n1api.callJson('proxy-save-header', { content: content }).then(function(res) {
					btn.disabled = false;
					n1api.toast(res.message || (res.ok ? 'header.yaml 已生效' : '校验未通过，未改动现网配置'), res.ok ? 'ok' : 'danger');
					if (res.ok) return self.reloadData(false);
				});
			}
		);
	},

	handleSaveTproxy: function(ev) {
		var self = this;
		var btn = ev.currentTarget;
		var payload = {
			enabled: !!this.refs.tpEnabled.checked,
			mode: this.refs.tpMode.value,
			bypass_ips: n1api.splitLines(this.refs.tpBypassIps.value),
			bypass_macs: n1api.splitLines(this.refs.tpBypassMacs.value),
			whitelist_ips: n1api.splitLines(this.refs.tpWhiteIps.value),
			whitelist_macs: n1api.splitLines(this.refs.tpWhiteMacs.value),
			custom_direct_cidrs: n1api.splitLines(this.refs.tpDirectCidrs.value)
		};
		n1api.confirm(
			'应用 n1-tproxy 透明转发配置？',
			'应用前会通过 nft -c 预检完整规则表；预检不通过不会修改现网规则，加载失败自动回滚。',
			'预检并生效',
			'primary',
			function() {
				btn.disabled = true;
				n1api.callJson('proxy-save-tproxy', payload).then(function(res) {
					btn.disabled = false;
					n1api.toast(res.message || (res.ok ? '透明转发规则已生效' : '预检失败，请检查 IP/MAC/CIDR 格式'), res.ok ? 'ok' : 'danger');
					if (res.ok) return self.reloadData(false);
				});
			}
		);
	},

	render: function(initial) {
		var self = this;
		if (Array.isArray(initial)) {
			this.data = initial[0] || {};
			this.devicesData = initial[1] || {};
		}
		else {
			this.data = initial || {};
			this.devicesData = {};
		}
		this.refs = {};

		var ids = {
			sub: n1api.uid('prx-sub'),
			subErr: n1api.uid('prx-sub-err'),
			mixed: n1api.uid('prx-mixed'),
			tport: n1api.uid('prx-tport'),
			mode: n1api.uid('prx-mode'),
			loglvl: n1api.uid('prx-loglvl'),
			hdr: n1api.uid('prx-hdr'),
			tpMode: n1api.uid('prx-tpmode'),
			bIp: n1api.uid('prx-bip'),
			bMac: n1api.uid('prx-bmac'),
			wIp: n1api.uid('prx-wip'),
			wMac: n1api.uid('prx-wmac'),
			dCidr: n1api.uid('prx-dcidr')
		};

		this.refs.refreshIcon = n1api.icon('refresh', 15);
		this.refs.mhRunSw = n1api.runningSwitch('mihomo', {
			prefix: 'mihomo',
			initial: false,
			onChanged: function() { self.reloadData(false); }
		});
		this.refs.tpRunSw = n1api.runningSwitch('n1-tproxy', {
			prefix: 'n1-tproxy',
			initial: false,
			onChanged: function() { self.reloadData(false); }
		});
		this.refs.modMeta = E('span', { 'class': 'n1-mod-meta' }, '');

		this.refs.subWidget = n1api.secretInput({
			id: ids.sub,
			label: '订阅地址',
			placeholder: 'https://example.com/subscribe?token=…'
		});
		this.refs.subWidget.input.setAttribute('aria-describedby', ids.subErr);
		this.refs.subErr = E('div', { 'id': ids.subErr, 'class': 'n1-field-error', 'style': 'display:none' }, '');
		this.refs.subLog = E('pre', { 'class': 'n1-log', 'aria-live': 'polite', 'style': 'display:none;max-height:14rem' }, '');

		this.refs.groupPills = E('div', { 'class': 'n1-pill-list', 'role': 'group', 'aria-label': '选择策略组' });
		this.refs.groupMeta = E('div', { 'class': 'n1-muted n1-num' }, '');
		this.refs.nodeGrid = E('div', { 'class': 'n1-node-grid' });

		this.refs.mixedPort = E('input', { 'id': ids.mixed, 'type': 'number', 'class': 'n1-input is-mono n1-input-sm', 'min': '1024', 'max': '65535' });
		this.refs.tproxyPort = E('input', { 'id': ids.tport, 'type': 'number', 'class': 'n1-input is-mono n1-input-sm', 'min': '1024', 'max': '65535' });
		this.refs.allowLan = E('input', { 'type': 'checkbox' });
		this.refs.mode = E('select', { 'id': ids.mode, 'class': 'n1-select n1-select-auto' }, [
			E('option', { 'value': 'rule' }, 'rule（规则分流）'),
			E('option', { 'value': 'global' }, 'global（全局代理）'),
			E('option', { 'value': 'direct' }, 'direct（全局直连）')
		]);
		this.refs.ipv6 = E('input', { 'type': 'checkbox' });
		this.refs.logLevel = E('select', { 'id': ids.loglvl, 'class': 'n1-select n1-select-auto' }, [
			E('option', { 'value': 'silent' }, 'silent'),
			E('option', { 'value': 'error' }, 'error'),
			E('option', { 'value': 'warning' }, 'warning'),
			E('option', { 'value': 'info' }, 'info'),
			E('option', { 'value': 'debug' }, 'debug')
		]);
		this.refs.headerYaml = E('textarea', { 'id': ids.hdr, 'class': 'n1-textarea n1-textarea-lg', 'spellcheck': 'false' });

		this.refs.tpEnabled = E('input', { 'type': 'checkbox' });
		this.refs.tpBadge = E('span', { 'class': 'n1-pill' }, '—');
		this.refs.tpChinaCount = E('span', { 'class': 'n1-muted n1-num' }, '');
		this.refs.devCountPill = E('span', { 'class': 'n1-pill info' }, '载入中');
		this.refs.devModeMeta = E('span', { 'class': 'n1-muted' }, '');
		this.refs.devSearch = E('input', {
			'type': 'text',
			'class': 'n1-input',
			'aria-label': '搜索局域网设备',
			'placeholder': '搜索备注 / IP / MAC…',
			'input': function() { self.renderDevices(); }
		});
		this.refs.devSearchClear = E('button', {
			'type': 'button',
			'class': 'n1-btn n1-btn-ghost n1-btn-sm',
			'style': 'display:none',
			'click': function() {
				self.refs.devSearch.value = '';
				self.renderDevices();
				self.refs.devSearch.focus();
			}
		}, '清空');
		this.refs.devTbody = E('tbody', {});
		this.refs.tpMode = E('select', {
			'id': ids.tpMode,
			'class': 'n1-select n1-select-auto',
			'change': function() { self.syncTproxyModeUI(); }
		}, [
			E('option', { 'value': 'blacklist' }, '全屋代理（黑名单设备绕过）'),
			E('option', { 'value': 'whitelist' }, '仅指定设备代理（白名单模式）')
		]);
		this.refs.tpBypassIps = E('textarea', { 'id': ids.bIp, 'class': 'n1-textarea', 'placeholder': '192.168.5.50' });
		this.refs.tpBypassMacs = E('textarea', { 'id': ids.bMac, 'class': 'n1-textarea', 'placeholder': 'aa:bb:cc:dd:ee:ff' });
		this.refs.tpWhiteIps = E('textarea', { 'id': ids.wIp, 'class': 'n1-textarea', 'placeholder': '192.168.5.60' });
		this.refs.tpWhiteMacs = E('textarea', { 'id': ids.wMac, 'class': 'n1-textarea', 'placeholder': 'aa:bb:cc:dd:ee:ff' });
		this.refs.tpDirectCidrs = E('textarea', { 'id': ids.dCidr, 'class': 'n1-textarea n1-textarea-sm', 'placeholder': '1.2.3.0/24' });

		this.refs.tpBlacklistBox = E('div', { 'class': 'n1-grid-2' }, [
			E('div', { 'class': 'n1-subcard' }, [
				E('label', { 'for': ids.bIp, 'class': 'n1-subcard-title' }, '绕过代理的设备 IP'),
				E('span', { 'class': 'n1-field-hint' }, '每行 1 个 IPv4 地址，列表中设备直连不经代理'),
				this.refs.tpBypassIps
			]),
			E('div', { 'class': 'n1-subcard' }, [
				E('label', { 'for': ids.bMac, 'class': 'n1-subcard-title' }, '绕过代理的设备 MAC'),
				E('span', { 'class': 'n1-field-hint' }, '每行 1 个 MAC 地址'),
				this.refs.tpBypassMacs
			])
		]);
		this.refs.tpWhitelistBox = E('div', { 'class': 'n1-grid-2', 'style': 'display:none' }, [
			E('div', { 'class': 'n1-subcard' }, [
				E('label', { 'for': ids.wIp, 'class': 'n1-subcard-title' }, '仅代理的设备 IP'),
				E('span', { 'class': 'n1-field-hint' }, '每行 1 个 IPv4 地址，仅列表中设备走透明代理'),
				this.refs.tpWhiteIps
			]),
			E('div', { 'class': 'n1-subcard' }, [
				E('label', { 'for': ids.wMac, 'class': 'n1-subcard-title' }, '仅代理的设备 MAC'),
				E('span', { 'class': 'n1-field-hint' }, '每行 1 个 MAC 地址'),
				this.refs.tpWhiteMacs
			])
		]);

		var node = E('div', { 'class': 'cbi-map n1-app' }, [
			n1api.dashboardCss(),
			n1api.pageHeader({
				icon: 'shield',
				title: '代理与透明转发（mihomo & n1-tproxy）',
				subtitle: '管理脱敏订阅源、在线切换策略组节点、调整内核参数与设备级 nftables 透明代理分流。',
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
					this.refs.mhRunSw.el,
					this.refs.tpRunSw.el,
					this.refs.modMeta
				])
			]),

			E('section', { 'class': 'n1-section', 'aria-label': '订阅源管理' }, [
				E('div', { 'class': 'n1-section-header' }, [
					E('div', {}, [
						E('h3', {}, '订阅源管理'),
						E('p', { 'class': 'n1-section-desc' }, '订阅链接采用只写不回显策略；留空不会改动已有订阅。')
					])
				]),
				n1api.formRow({
					label: '新订阅 URL',
					forId: ids.sub,
					control: [ this.refs.subWidget.el, this.refs.subErr ]
				}),
				E('div', { 'class': 'n1-actions' }, [
					E('button', {
						'type': 'button',
						'class': 'n1-btn n1-btn-primary has-icon',
						'click': function(ev) { self.handleSaveSub(true, ev); }
					}, [ n1api.icon('download', 15), '保存并拉取更新' ]),
					E('button', {
						'type': 'button',
						'class': 'n1-btn',
						'click': function(ev) { self.handleSaveSub(false, ev); }
					}, '仅保存地址'),
					E('button', {
						'type': 'button',
						'class': 'n1-btn has-icon',
						'click': function(ev) { self.handleTestSub(ev); }
					}, [ n1api.icon('bolt', 15), '测试现有订阅' ])
				]),
				this.refs.subLog
			]),

			E('section', { 'class': 'n1-section', 'aria-label': '策略组切换与延迟测试' }, [
				E('div', { 'class': 'n1-section-header' }, [
					E('div', {}, [
						E('h3', {}, '策略组与节点切换'),
						E('p', { 'class': 'n1-section-desc' }, '通过本地 9095 控制 API 实时测速并切换 Selector 节点。')
					]),
					E('div', { 'class': 'n1-inline-row' }, [
						E('button', {
							'type': 'button',
							'class': 'n1-btn n1-btn-primary n1-btn-sm has-icon',
							'click': function(ev) { self.handleGroupDelay(ev); }
						}, [ n1api.icon('bolt', 13), '测当前组延迟' ]),
						E('button', {
							'type': 'button',
							'class': 'n1-btn n1-btn-sm has-icon',
							'click': function() { self.reloadData(true); }
						}, [ n1api.icon('refresh', 13), '刷新节点' ])
					])
				]),
				this.refs.groupPills,
				this.refs.groupMeta,
				this.refs.nodeGrid
			]),

			E('section', { 'class': 'n1-section', 'aria-label': 'mihomo 核心参数' }, [
				E('div', { 'class': 'n1-section-header' }, [
					E('div', {}, [
						E('h3', {}, 'mihomo 核心参数'),
						E('p', { 'class': 'n1-section-desc' }, '保存前强制运行 mihomo -t 预检，避免错误配置中断网络。')
					])
				]),
				E('div', { 'class': 'n1-form' }, [
					n1api.formRow({ label: '混合代理端口', forId: ids.mixed, control: this.refs.mixedPort, hint: '对应 mixed-port，默认 7890。' }),
					n1api.formRow({ label: '透明代理端口', forId: ids.tport, control: this.refs.tproxyPort, hint: '对应 tproxy-port，默认 7893。' }),
					n1api.formRow({ label: '运行模式', forId: ids.mode, control: this.refs.mode }),
					n1api.formRow({ label: '日志级别', forId: ids.loglvl, control: this.refs.logLevel }),
					n1api.formRow({
						label: '网络选项',
						control: E('div', { 'class': 'n1-inline-row' }, [
							E('label', { 'class': 'n1-check-label' }, [ this.refs.allowLan, E('span', {}, '允许局域网设备连接（allow-lan）') ]),
							E('label', { 'class': 'n1-check-label' }, [ this.refs.ipv6, E('span', {}, '启用 IPv6 支持') ])
						])
					})
				]),
				E('div', { 'class': 'n1-actions' }, [
					E('button', {
						'type': 'button',
						'class': 'n1-btn n1-btn-primary has-icon',
						'click': function(ev) { self.handleSaveMihomo(ev); }
					}, [ n1api.icon('save', 15), '校验并保存参数' ])
				]),
				E('details', { 'class': 'n1-details' }, [
					E('summary', {}, [
						E('span', { 'class': 'n1-details-chevron n1-icon', 'aria-hidden': 'true' }, [ n1api.icon('chevron-right', 15) ]),
						'进阶：编辑 header.yaml（已自动脱敏 secret）'
					]),
					E('div', { 'class': 'n1-details-body' }, [
						E('label', { 'for': ids.hdr, 'class': 'n1-field-hint' },
							'请保留 secret: "__API_SECRET__" 占位符，保存时后端自动补齐真实密钥并执行 mihomo -t 校验。'),
						this.refs.headerYaml,
						E('div', { 'class': 'n1-actions' }, [
							E('button', {
								'type': 'button',
								'class': 'n1-btn n1-btn-primary has-icon',
								'click': function(ev) { self.handleSaveHeader(ev); }
							}, [ n1api.icon('save', 15), '校验并保存 header.yaml' ])
						])
					])
				])
			]),

			E('section', { 'class': 'n1-section', 'aria-label': 'n1-tproxy 透明转发分流' }, [
				E('div', { 'class': 'n1-section-header' }, [
					E('div', {}, [
						E('h3', {}, 'n1-tproxy 透明转发分流'),
						E('p', { 'class': 'n1-section-desc' }, '按设备 IP/MAC 与目标 CIDR 精准控制局域网透明代理流量。')
					]),
					E('div', { 'class': 'n1-inline-row' }, [ this.refs.tpBadge, this.refs.tpChinaCount ])
				]),
				E('div', { 'class': 'n1-dev-card', 'aria-label': '局域网设备分流表' }, [
					E('div', { 'class': 'n1-dev-toolbar' }, [
						E('div', { 'class': 'n1-inline-row' }, [
							E('strong', { 'class': 'n1-subcard-title' }, '局域网设备一键分流（br-lan）'),
							this.refs.devCountPill,
							this.refs.devModeMeta
						]),
						E('div', { 'class': 'n1-dev-search' }, [
							this.refs.devSearch,
							this.refs.devSearchClear,
							E('button', {
								'type': 'button',
								'class': 'n1-btn n1-btn-sm has-icon',
								'click': function(ev) { self.reloadDevices(ev.currentTarget); }
							}, [ n1api.icon('refresh', 13), '刷新设备' ])
						])
					]),
					E('div', { 'class': 'n1-table-wrap' }, [
						E('table', { 'class': 'n1-table' }, [
							E('thead', {}, [
								E('tr', {}, [
									E('th', {}, '设备备注 / 主机名'),
									E('th', {}, 'IPv4 地址'),
									E('th', {}, 'MAC 地址'),
									E('th', {}, 'ARP 状态'),
									E('th', {}, '透明代理分流')
								])
							]),
							this.refs.devTbody
						])
					])
				]),
				E('div', { 'class': 'n1-form' }, [
					n1api.formRow({
						label: '透明转发开关',
						control: E('label', { 'class': 'n1-check-label' }, [ this.refs.tpEnabled, E('span', {}, '启用 nftables TPROXY 透明转发') ])
					}),
					n1api.formRow({ label: '设备分流模式', forId: ids.tpMode, control: this.refs.tpMode })
				]),
				this.refs.tpBlacklistBox,
				this.refs.tpWhitelistBox,
				E('div', { 'class': 'n1-subcard' }, [
					E('label', { 'for': ids.dCidr, 'class': 'n1-subcard-title' }, '自定义直连目标 CIDR'),
					E('span', { 'class': 'n1-field-hint' }, '每行 1 个目标 IP 或 CIDR 网段，自动叠加到 bypass_v4 集合'),
					this.refs.tpDirectCidrs
				]),
				E('div', { 'class': 'n1-actions' }, [
					E('button', {
						'type': 'button',
						'class': 'n1-btn n1-btn-primary has-icon',
						'click': function(ev) { self.handleSaveTproxy(ev); }
					}, [ n1api.icon('save', 15), '预检（nft -c）并生效' ])
				])
			])
		]);

		this.populate();
		this.renderDevices();
		return node;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
