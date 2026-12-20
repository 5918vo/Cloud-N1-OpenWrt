'use strict';
'require view';
'require n1-netstack.api as api';

/*
 * Tab 3: 代理与透明转发（mihomo & n1-tproxy）— V4 Dark-First Graphite + Acid Lime
 * 单一顶栏刷新入口 + 双服务控制条（端口过滤噪音）+ 4 列骨架屏 KPI + 4 个框线胶囊子标签
 * （节点与策略组 #nodes / 局域网设备分流 #devices / 订阅源管理 #sub / 内核与高级配置 #kernel）
 * 严格脱敏：订阅 URL 经 api.secretInput 只写不回显；.api-secret 仅在后端使用，前端永不接触。
 */

var CACHE_INFO_KEY = 'proxy_info';
var CACHE_DEV_KEY = 'proxy_devices';
var CACHE_TTL_MS = 30000;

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
	return ip !== '0.0.0.0' && ip !== '255.255.255.255';
}

function isValidCidr4(cidr) {
	var idx = cidr.indexOf('/');
	if (idx < 0) return isValidIpv4(cidr);
	var ip = cidr.slice(0, idx);
	var mask = parseStrictInt(cidr.slice(idx + 1));
	if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(ip)) return false;
	var parts = ip.split('.');
	for (var i = 0; i < 4; i++) {
		if (parts[i].length > 1 && parts[i].charAt(0) === '0') return false;
		var n = Number(parts[i]);
		if (n < 0 || n > 255) return false;
	}
	return !isNaN(mask) && mask >= 0 && mask <= 32;
}

function isValidMac(mac) {
	return /^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$/.test(mac);
}

function groupRank(name) {
	var n = String(name || '');
	if (/^(节点选择|默认代理|手动选择|手动切换|Proxy|Select|Main)$/i.test(n)) return 0;
	if (/(节点选择|手动选择|手动切换|Proxy)/i.test(n) && n !== 'GLOBAL') return 1;
	if (/^(自动选择|延迟最低|故障转移|Auto|Fallback|UrlTest)$/i.test(n)) return 2;
	if (/(自动选择|Auto)/i.test(n)) return 3;
	if (n === 'GLOBAL') return 9;
	return 5;
}

function sortPolicyGroups(groups) {
	return (Array.isArray(groups) ? groups.slice() : []).sort(function(a, b) {
		var ra = groupRank(a && a.name);
		var rb = groupRank(b && b.name);
		if (ra !== rb) return ra - rb;
		return String((a && a.name) || '').localeCompare(String((b && b.name) || ''));
	});
}

function delayMeta(node) {
	var d = node ? node.delay : 0;
	if (node && node._timedOut && (!d || d <= 0))
		return { cls: 'n1-delay-bad', text: '超时 · 不可达' };
	if (!d || d <= 0)
		return { cls: 'n1-muted', text: '未测速' };
	if (d < 150)
		return { cls: 'n1-delay-ok', text: d + ' ms · 快' };
	if (d < 400)
		return { cls: 'n1-delay-mid', text: d + ' ms · 中' };
	return { cls: 'n1-delay-bad', text: d + ' ms · 慢' };
}

function validateLineList(text, checkFn, label) {
	var list = api.splitLines(text);
	for (var i = 0; i < list.length; i++) {
		if (!checkFn(list[i]))
			return label + '包含无效条目：' + list[i];
	}
	return null;
}

return view.extend({
	data: null,
	devicesData: null,
	selectedGroup: null,
	refs: {},
	rootEl: null,
	infoGuard: null,
	devGuard: null,
	nodeFilterQuery: '',
	nodeSortByDelay: false,
	nodeOnlyReachable: false,
	nodeSwitchBusy: false,
	groupDelayBusy: false,
	pingingNodes: null,
	togglingDevices: null,
	subBusy: false,
	kernelDirty: false,
	tproxyManualDirty: false,
	savedKernel: null,
	savedTproxyPort: 7893,

	load: function() {
		return Promise.resolve(null);
	},

	getKernelFormState: function() {
		return {
			mixed_port: (this.refs.mixedPort.value || '').trim(),
			tproxy_port: (this.refs.tproxyPort.value || '').trim(),
			allow_lan: !!this.refs.allowLan.checked,
			mode: this.refs.mode.value || 'rule',
			ipv6: !!this.refs.ipv6.checked,
			log_level: this.refs.logLevel.value || 'warning'
		};
	},

	applyKernelToForm: function(mh) {
		mh = mh || {};
		var mp = (mh.mixed_port !== undefined && mh.mixed_port !== null) ? String(mh.mixed_port) : '7890';
		var tp = (mh.tproxy_port !== undefined && mh.tproxy_port !== null) ? String(mh.tproxy_port) : '7893';
		this.savedTproxyPort = parseStrictInt(tp) || 7893;
		this.refs.mixedPort.value = mp;
		this.refs.tproxyPort.value = tp;
		this.refs.allowLan.checked = mh.allow_lan !== false;
		this.refs.mode.value = mh.mode || 'rule';
		this.refs.ipv6.checked = !!mh.ipv6;
		this.refs.logLevel.value = mh.log_level || 'warning';
		this.savedKernel = this.getKernelFormState();
		if (this.refs.kernelValidator) this.refs.kernelValidator.clearAll();
		this.syncKernelDirty();
	},

	syncKernelDirty: function() {
		var cur = this.getKernelFormState();
		var dirty = this.savedKernel ? (JSON.stringify(cur) !== JSON.stringify(this.savedKernel)) : false;
		this.kernelDirty = dirty;

		if (this.refs.tproxyPortWarn) {
			var curTp = parseStrictInt(cur.tproxy_port);
			var tpChanged = !isNaN(curTp) && curTp >= 1 && curTp <= 65535 && curTp !== this.savedTproxyPort;
			this.refs.tproxyPortWarn.style.display = tpChanged ? '' : 'none';
			if (tpChanged) {
				this.refs.tproxyPortWarnText.textContent =
					'透明代理端口将从 :' + this.savedTproxyPort + ' 变更为 :' + curTp + '，保存生效后后端会自动联动更新 tproxy.conf 并重载 n1-tproxy。';
			}
		}

		if (this.refs.actionDock) {
			this.refs.actionDock.setDirty(dirty, dirty ? '内核参数有未保存修改' : '内核参数已同步');
			this.refs.actionDock.setDisabled('reset', !dirty);
		}
		if (this.refs.subTabs) {
			this.refs.subTabs.setBadge('kernel', dirty ? '未保存' : null, dirty ? 'warn' : '');
		}
	},

	syncActionDockVisibility: function(tabId) {
		var showDock = (tabId === 'kernel');
		if (this.refs.actionDock) this.refs.actionDock.setVisible(showDock);
		if (this.rootEl) {
			if (showDock) this.rootEl.classList.add('has-action-dock');
			else this.rootEl.classList.remove('has-action-dock');
		}
	},

	reloadInfo: function(showSpin, opts) {
		var self = this;
		opts = opts || {};
		var seq = this.infoGuard.next();
		if (showSpin && this.refs.shellHeader)
			this.refs.shellHeader.setRefreshing(true);

		return api.call('proxy-info').then(function(info) {
			if (!self.infoGuard.isMounted(self.rootEl) || !self.infoGuard.isCurrent(seq))
				return info;
			if (self.refs.shellHeader)
				self.refs.shellHeader.setRefreshing(false);
			self.data = info || {};
			if (info && info.ok)
				api.cacheSet(CACHE_INFO_KEY, info);
			self.populate({ forceForms: !!opts.forceForms });
			return info;
		}).catch(function(err) {
			if (!self.infoGuard.isMounted(self.rootEl) || !self.infoGuard.isCurrent(seq))
				return null;
			if (self.refs.shellHeader)
				self.refs.shellHeader.setRefreshing(false);
			api.toast('读取代理状态失败：' + ((err && err.message) || '请稍后重试'), 'danger');
			return null;
		});
	},

	reloadDevices: function(btnEl) {
		var self = this;
		var seq = this.devGuard.next();
		if (btnEl) btnEl.disabled = true;

		return api.call('proxy-devices').then(function(d) {
			if (btnEl) btnEl.disabled = false;
			if (!self.devGuard.isMounted(self.rootEl) || !self.devGuard.isCurrent(seq))
				return d;
			self.devicesData = d || {};
			if (d && d.ok)
				api.cacheSet(CACHE_DEV_KEY, d);
			self.renderDevices();
			return d;
		}).catch(function(err) {
			if (btnEl) btnEl.disabled = false;
			if (!self.devGuard.isMounted(self.rootEl) || !self.devGuard.isCurrent(seq))
				return null;
			api.toast('读取局域网设备失败：' + ((err && err.message) || '请稍后重试'), 'danger');
			return null;
		});
	},

	reloadData: function(showSpin, opts) {
		var p1 = this.reloadInfo(showSpin, opts);
		var p2 = this.reloadDevices();
		return Promise.all([ p1, p2 ]).then(function(res) { return res[0]; });
	},

	syncTproxyModeUI: function() {
		var isWhite = (this.refs.tpMode.value === 'whitelist');
		this.refs.tpBlacklistBox.style.display = isWhite ? 'none' : '';
		this.refs.tpWhitelistBox.style.display = isWhite ? '' : 'none';
	},

	updateModePills: function(mode) {
		var isWhite = (mode === 'whitelist');
		if (this.refs.modeBlackBtn) {
			this.refs.modeBlackBtn.className = 'n1-seg-btn' + (!isWhite ? ' is-active' : '');
			this.refs.modeBlackBtn.setAttribute('aria-pressed', !isWhite ? 'true' : 'false');
		}
		if (this.refs.modeWhiteBtn) {
			this.refs.modeWhiteBtn.className = 'n1-seg-btn' + (isWhite ? ' is-active' : '');
			this.refs.modeWhiteBtn.setAttribute('aria-pressed', isWhite ? 'true' : 'false');
		}
	},

	handleQuickModeSwitch: function(targetMode) {
		var self = this;
		var curTp = (this.data && this.data.tproxy) || {};
		var curMode = curTp.mode || (this.devicesData && this.devicesData.mode) || 'blacklist';
		if (targetMode === curMode) return;

		var label = (targetMode === 'whitelist')
			? '白名单模式（仅选中设备走透明代理）'
			: '全屋黑名单模式（默认全屋代理，可单设备绕过）';

		api.confirm(
			'切换局域网设备分流模式？',
			'将把 n1-tproxy 切换为「' + label + '」，保留现有设备 IP/MAC 与直连 CIDR 列表，经 nft -c 预检后立即生效。',
			'切换模式',
			'primary',
			function() {
				if (self.refs.modeBlackBtn) self.refs.modeBlackBtn.disabled = true;
				if (self.refs.modeWhiteBtn) self.refs.modeWhiteBtn.disabled = true;
				var payload = {
					enabled: curTp.enabled !== false,
					mode: targetMode,
					bypass_ips: curTp.bypass_ips || [],
					bypass_macs: curTp.bypass_macs || [],
					whitelist_ips: curTp.whitelist_ips || [],
					whitelist_macs: curTp.whitelist_macs || [],
					custom_direct_cidrs: curTp.custom_direct_cidrs || []
				};
				api.callJson('proxy-save-tproxy', payload).then(function(res) {
					if (self.refs.modeBlackBtn) self.refs.modeBlackBtn.disabled = false;
					if (self.refs.modeWhiteBtn) self.refs.modeWhiteBtn.disabled = false;
					api.toast((res && res.message) || ((res && res.ok) ? ('已切换为' + label) : '切换模式失败'), (res && res.ok) ? 'ok' : 'danger');
					if (res && res.ok) {
						api.cacheClear(CACHE_INFO_KEY);
						api.cacheClear(CACHE_DEV_KEY);
						return self.reloadData(false, { forceForms: true });
					}
				}).catch(function(err) {
					if (self.refs.modeBlackBtn) self.refs.modeBlackBtn.disabled = false;
					if (self.refs.modeWhiteBtn) self.refs.modeWhiteBtn.disabled = false;
					api.toast('切换模式请求异常：' + ((err && err.message) || '请稍后重试'), 'danger');
				});
			}
		);
	},

	renderDevices: function() {
		var self = this;
		if (!this.refs.devTbody) return;
		clearNode(this.refs.devTbody);

		var dd = this.devicesData || {};
		var list = Array.isArray(dd.devices) ? dd.devices : [];
		var q = this.refs.devSearch ? (this.refs.devSearch.value || '').trim().toLowerCase() : '';
		if (this.refs.devSearchClear)
			this.refs.devSearchClear.style.display = q ? '' : 'none';

		var proxiedCnt = 0;
		var bypassCnt = 0;
		list.forEach(function(dev) {
			if (dev.proxied) proxiedCnt += 1;
			else bypassCnt += 1;
		});

		var curMode = dd.mode || ((this.data && this.data.tproxy && this.data.tproxy.mode) || 'blacklist');
		this.updateModePills(curMode);

		if (this.refs.devCountPill)
			this.refs.devCountPill.textContent = list.length + ' 台设备';

		if (this.refs.kpiDev) {
			this.refs.kpiDev.setBadge('br-lan', list.length ? 'info' : 'warn');
			this.refs.kpiDev.setValue(list.length + ' 台设备');
			this.refs.kpiDev.setMeta(
				'走代理 ' + proxiedCnt + ' 台 · 绕过直连 ' + bypassCnt + ' 台',
				(curMode === 'whitelist') ? '仅白名单设备走透明代理' : '默认全屋代理，可单设备切换'
			);
		}
		if (this.refs.subTabs) {
			this.refs.subTabs.setBadge('devices', list.length + ' 台', 'info');
		}

		var filtered = list.filter(function(dev) {
			if (!q) return true;
			var hay = [ dev.remark, dev.wol_name, dev.hostname, dev.display_name, dev.ip, dev.mac, dev.state ].join(' ').toLowerCase();
			return hay.indexOf(q) !== -1;
		});

		if (!filtered.length) {
			var subnetHint = dd.subnet_prefix ? (dd.subnet_prefix + '0/24') : '局域网';
			this.refs.devTbody.appendChild(E('tr', {}, [
				E('td', { 'colspan': '5' }, [
					api.emptyState({
						icon: 'laptop',
						title: q ? ('未找到匹配「' + q + '」的局域网设备') : '暂未发现局域网 ARP 邻接设备',
						desc: q ? '尝试清空搜索词，或点击「刷新设备」重新扫描 br-lan。' : ('当 ' + subnetHint + ' 设备经过 N1 旁路由通信后将自动出现在此列表。')
					})
				])
			]));
			return;
		}

		filtered.forEach(function(dev) {
			var st = String(dev.state || '').toUpperCase();
			var stCls = (st === 'REACHABLE' || st === 'DELAY') ? 'ok' : ((st === 'STALE' || st === 'PROBE') ? 'warn' : '');

			var primaryName = dev.display_name || dev.remark || dev.wol_name || dev.hostname || '未命名设备';
			var subParts = [];
			if (dev.remark && dev.wol_name && dev.wol_name !== dev.remark)
				subParts.push('WOL: ' + dev.wol_name);
			if (dev.hostname && dev.hostname !== primaryName)
				subParts.push(dev.hostname);
			var subNode = subParts.length
				? E('span', { 'class': 'n1-muted n1-mono' }, subParts.join(' · '))
				: document.createTextNode('');

			var editBtn = E('button', {
				'type': 'button',
				'class': 'n1-btn is-ghost is-sm is-icon',
				'aria-label': '编辑设备 ' + dev.ip + ' 的备注名',
				'title': '编辑备注',
				'click': function() { self.handleRenameDevice(dev); }
			}, [ api.icon('edit', 14) ]);

			var devKey = dev.ip || dev.mac || '';
			var sw = api.makeSwitch({
				initial: !!dev.proxied,
				onLabel: '走透明代理',
				offLabel: '绕过直连',
				ariaLabel: '设备 ' + primaryName + '（' + (dev.ip || dev.mac) + '）透明代理开关',
				onToggle: function(wantProxy, setState, btnEl, setBusy) {
					if (self.togglingDevices[devKey]) return;
					self.togglingDevices[devKey] = true;
					setBusy(true);
					api.callJson('proxy-device-toggle', {
						ip: dev.ip,
						mac: dev.mac,
						proxied: !!wantProxy
					}).then(function(res) {
						delete self.togglingDevices[devKey];
						setBusy(false);
						if (!res || !res.ok) {
							setState(!wantProxy);
							api.toast((res && res.message) || '切换设备分流状态失败', 'danger');
							return;
						}
						setState(wantProxy);
						api.toast(res.message || ('已切换 ' + dev.ip + ' 分流状态'), 'ok');
						api.cacheClear(CACHE_INFO_KEY);
						api.cacheClear(CACHE_DEV_KEY);
						self.reloadData(false);
					}).catch(function(err) {
						delete self.togglingDevices[devKey];
						setBusy(false);
						setState(!wantProxy);
						api.toast('切换设备分流异常：' + ((err && err.message) || '请稍后重试'), 'danger');
					});
				}
			});
			if (self.togglingDevices[devKey]) sw.setBusy(true);

			self.refs.devTbody.appendChild(E('tr', {}, [
				E('td', { 'data-label': '设备' }, [
					E('div', { 'class': 'n1-dev-name-cell' }, [
						E('div', { 'class': 'n1-dev-name-stack' }, [
							E('span', { 'class': dev.display_name ? 'n1-dev-primary' : 'n1-muted' }, primaryName),
							subNode
						]),
						editBtn
					])
				]),
				E('td', { 'data-label': 'IPv4', 'class': 'n1-mono' }, dev.ip || '—'),
				E('td', { 'data-label': 'MAC', 'class': 'n1-mono' }, dev.mac || '—'),
				E('td', { 'data-label': 'ARP 状态' }, [
					E('span', { 'class': 'n1-badge ' + stCls }, st || 'UNKNOWN')
				]),
				E('td', { 'data-label': '走透明代理' }, [ sw.el ])
			]));
		});
	},

	handleRenameDevice: function(dev) {
		var self = this;
		var inputId = api.uid('dev-rename');
		var errEl = E('div', { 'class': 'n1-field-error', 'style': 'display:none' }, '');
		var input = E('input', {
			'id': inputId,
			'type': 'text',
			'class': 'n1-input',
			'value': dev.remark || '',
			'placeholder': '例如：客厅电视 / 书房工作站（留空清除备注）',
			'maxlength': '48',
			'input': function() { errEl.style.display = 'none'; }
		});

		var saving = false;
		var saveBtn = E('button', {
			'type': 'button',
			'class': 'n1-btn is-primary',
			'click': function() {
				if (saving) return;
				var nm = (input.value || '').trim();
				if (nm && /[\x00-\x1f`$\\|;<>]/.test(nm)) {
					errEl.textContent = '备注名不能包含控制字符或特殊符号（` $ \\ | ; < >）';
					errEl.style.display = '';
					input.focus();
					return;
				}
				saving = true;
				saveBtn.disabled = true;
				errEl.style.display = 'none';
				api.callJson('proxy-device-rename', {
					mac: dev.mac || '',
					ip: dev.ip || '',
					name: nm
				}).then(function(res) {
					saving = false;
					saveBtn.disabled = false;
					if (!res || !res.ok) {
						errEl.textContent = (res && res.message) || '保存备注失败';
						errEl.style.display = '';
						return;
					}
					api.hideModal();
					api.toast(res.message || '设备备注已更新', 'ok');
					api.cacheClear(CACHE_DEV_KEY);
					self.reloadDevices();
				}).catch(function(err) {
					saving = false;
					saveBtn.disabled = false;
					errEl.textContent = '请求异常：' + ((err && err.message) || '请稍后重试');
					errEl.style.display = '';
				});
			}
		}, '保存备注');

		input.addEventListener('keydown', function(ev) {
			if (ev.key === 'Enter') {
				ev.preventDefault();
				saveBtn.click();
			}
		});

		api.showModal({
			title: '编辑设备备注',
			body: [
				E('div', { 'class': 'n1-muted n1-mono' }, 'IP：' + (dev.ip || '—') + ' · MAC：' + (dev.mac || '—')),
				api.formRow({
					label: '设备备注名',
					forId: inputId,
					control: input,
					hint: '持久化保存在 N1 本地配置目录（device-names.conf），优先级高于 WOL / DHCP 主机名。'
				}),
				errEl
			],
			actions: [
				E('button', { 'type': 'button', 'class': 'n1-btn', 'click': function() { api.hideModal(); } }, '取消'),
				saveBtn
			],
			initialFocus: input
		});
	},

	populate: function(opts) {
		opts = opts || {};
		var d = this.data || {};
		if (!d.ok) {
			if (this.refs.shellHeader)
				this.refs.shellHeader.setStatus('bad', '连接异常');
			if (this.refs.svcStateBadge) {
				this.refs.svcStateBadge.className = 'n1-badge bad';
				this.refs.svcStateBadge.textContent = '状态读取失败';
			}
			if (!opts.fromCache)
				api.toast('无法加载代理状态：' + (d.message || '请检查 mihomo 服务并重试'), 'danger');
			return;
		}

		var svcs = d.services || {};
		var mhSvc = svcs.mihomo || {};
		var tpSvc = svcs['n1-tproxy'] || {};
		var bothUp = !!(mhSvc.running && tpSvc.running);
		var anyUp = !!(mhSvc.running || tpSvc.running);
		var mh = d.mihomo || {};
		var sub = d.subscription || {};
		var tp = d.tproxy || {};
		var groups = sortPolicyGroups(d.groups || []);
		d.groups = groups;

		if (this.refs.shellHeader) {
			this.refs.shellHeader.setStatus(bothUp ? 'ok' : (anyUp ? 'warn' : 'bad'), bothUp ? '运行中' : (anyUp ? '部分离线' : '代理离线'));
			this.refs.shellHeader.setMetaPill('mihomo :' + (mh.mixed_port || 7890) + ' / :' + (mh.tproxy_port || 7893));
		}
		if (this.refs.svcStateBadge) {
			this.refs.svcStateBadge.className = 'n1-badge ' + (bothUp ? 'ok' : (anyUp ? 'warn' : 'bad'));
			this.refs.svcStateBadge.textContent = bothUp ? '透明转发就绪' : (mhSvc.running ? 'tproxy 未激活' : 'mihomo 已停止');
		}

		if (!this.refs.mhStrip.isBusy()) {
			this.refs.mhStrip.update(mhSvc, '模式 ' + (mh.mode || 'rule') + ' · allow-lan ' + (mh.allow_lan !== false ? '开' : '关'));
		}
		if (!this.refs.tpStrip.isBusy()) {
			this.refs.tpStrip.update(tpSvc, (tp.mode === 'whitelist' ? '白名单模式' : '黑名单模式') + ' · 国内段 ' + api.fmtNum(tp.china_ip_count || 0));
		}

		// KPI 1: Primary Policy Group & Active Node
		var primaryGrp = groups.length ? groups[0] : null;
		this.refs.kpiGrp.setBadge(groups.length ? '9095 在线' : '9095 不可达', groups.length ? 'ok' : 'warn');
		this.refs.kpiGrp.setValue(groups.length + ' 策略组');
		this.refs.kpiGrp.setMeta(
			primaryGrp ? ('主组 ' + primaryGrp.name + ' → ' + (primaryGrp.now || '—')) : '未获取到策略组',
			primaryGrp ? ('候选 ' + (primaryGrp.all || []).length + ' 个节点 · 支持单点/整组测速') : '请检查 9095 控制接口'
		);

		// KPI 2: Subscription & Ports
		this.refs.kpiSub.setBadge(sub.configured ? '已配置' : '未配置', sub.configured ? 'ok' : 'warn');
		this.refs.kpiSub.setValue((mh.mode === 'global') ? '全局代理' : ((mh.mode === 'direct') ? '全局直连' : '规则分流'));
		this.refs.kpiSub.setMeta(
			'混合 :' + (mh.mixed_port || 7890) + ' · 透明 :' + (mh.tproxy_port || 7893),
			(sub.updated_at || sub.config_updated_at) ? ('更新于 ' + (sub.updated_at || sub.config_updated_at)) : '订阅链接只写不回显'
		);

		// KPI 3: n1-tproxy Rules
		this.refs.kpiTp.setBadge(tp.nft_active ? 'nft 已激活' : 'nft 未加载', tp.nft_active ? 'ok' : 'warn');
		this.refs.kpiTp.setValue((tp.mode === 'whitelist') ? '白名单模式' : '全屋黑名单');
		var customCnt = ((tp.bypass_ips || []).length + (tp.bypass_macs || []).length + (tp.whitelist_ips || []).length + (tp.whitelist_macs || []).length);
		this.refs.kpiTp.setMeta(
			'国内直连段 ' + api.fmtNum(tp.china_ip_count || 0) + ' 条',
			'自定义设备规则 ' + customCnt + ' 条 · 直连 CIDR ' + (tp.custom_direct_cidrs || []).length + ' 条'
		);

		if (this.refs.subTabs) {
			this.refs.subTabs.setBadge('nodes', groups.length + ' 组', groups.length ? 'ok' : 'warn');
			this.refs.subTabs.setBadge('sub', sub.configured ? '已配置' : '未配置', sub.configured ? 'ok' : 'warn');
		}

		this.refs.subWidget.setStatus(!!sub.configured, sub.updated_at || sub.config_updated_at || '');

		if (opts.forceForms || !this.kernelDirty) {
			this.applyKernelToForm(mh);
		}
		if (opts.forceForms || document.activeElement !== this.refs.headerYaml) {
			this.refs.headerYaml.value = d.header_yaml || '';
		}

		if (!this.selectedGroup || !groups.some(function(g) { return g.name === this.selectedGroup; }, this))
			this.selectedGroup = groups.length ? groups[0].name : null;
		this.renderGroups(groups);

		this.refs.tpBadge.textContent = tp.nft_active ? 'nft 已激活' : 'nft 未加载';
		this.refs.tpBadge.className = tp.nft_active ? 'n1-badge ok' : 'n1-badge warn';
		this.updateModePills(tp.mode || 'blacklist');

		if (opts.forceForms || !this.tproxyManualDirty) {
			this.refs.tpEnabled.checked = !!tp.enabled;
			this.refs.tpMode.value = tp.mode || 'blacklist';
			this.refs.tpBypassIps.value = (tp.bypass_ips || []).join('\n');
			this.refs.tpBypassMacs.value = (tp.bypass_macs || []).join('\n');
			this.refs.tpWhiteIps.value = (tp.whitelist_ips || []).join('\n');
			this.refs.tpWhiteMacs.value = (tp.whitelist_macs || []).join('\n');
			this.refs.tpDirectCidrs.value = (tp.custom_direct_cidrs || []).join('\n');
			this.tproxyManualDirty = false;
			if (this.refs.tproxyValidator) this.refs.tproxyValidator.clearAll();
			this.syncTproxyModeUI();
		}
	},

	renderGroups: function(groups) {
		var self = this;
		clearNode(this.refs.groupPills);
		clearNode(this.refs.nodeGrid);

		if (this.refs.groupDelayBtn)
			this.refs.groupDelayBtn.disabled = !groups.length || this.groupDelayBusy;

		if (!groups.length) {
			this.refs.groupMeta.textContent = '未检测到活跃策略组';
			if (this.refs.groupSelectWrap) this.refs.groupSelectWrap.style.display = 'none';
			this.refs.nodeGrid.appendChild(api.emptyState({
				icon: 'shield',
				title: '未获取到 mihomo 策略组',
				desc: '请确认 mihomo 正在运行且 9095 控制接口可访问，随后点击顶栏刷新重新加载。'
			}));
			return;
		}

		var activeGroup = null;
		var activeBtnEl = null;

		// Quick select dropdown for large group counts (> 8)
		if (this.refs.groupSelect && this.refs.groupSelectWrap) {
			clearNode(this.refs.groupSelect);
			this.refs.groupSelectWrap.style.display = (groups.length > 8) ? '' : 'none';
			groups.forEach(function(g) {
				var opt = E('option', { 'value': g.name }, g.name + ' · ' + (g.now || '—'));
				if (g.name === self.selectedGroup) opt.selected = true;
				self.refs.groupSelect.appendChild(opt);
			});
		}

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
			if (isSel) activeBtnEl = btn;
			self.refs.groupPills.appendChild(btn);
		});

		if (activeBtnEl && typeof activeBtnEl.scrollIntoView === 'function') {
			try { activeBtnEl.scrollIntoView({ behavior: 'auto', inline: 'nearest', block: 'nearest' }); }
			catch (e) {}
		}

		if (!activeGroup) activeGroup = groups[0];
		var allNodes = Array.isArray(activeGroup.all) ? activeGroup.all : [];
		var q = (this.nodeFilterQuery || '').trim().toLowerCase();

		var filtered = allNodes.filter(function(node) {
			if (self.nodeOnlyReachable && !(node.delay > 0)) return false;
			if (q && String(node.name || '').toLowerCase().indexOf(q) === -1) return false;
			return true;
		});

		if (this.nodeSortByDelay) {
			filtered = filtered.slice().sort(function(a, b) {
				var da = (a.delay > 0) ? a.delay : 999999;
				var db = (b.delay > 0) ? b.delay : 999999;
				if (da !== db) return da - db;
				return String(a.name || '').localeCompare(String(b.name || ''));
			});
		}

		this.refs.groupMeta.textContent = '策略组：' + activeGroup.name
			+ ' · 类型：' + activeGroup.type
			+ ' · 当前：' + (activeGroup.now || '—')
			+ ' · 显示 ' + filtered.length + '/' + allNodes.length + ' 节点';

		if (!filtered.length) {
			this.refs.nodeGrid.appendChild(api.emptyState({
				icon: 'filter',
				title: '当前筛选条件下无匹配节点',
				desc: this.nodeOnlyReachable
					? '请先点击「测当前组延迟」获取延迟，或关闭「仅看已通节点」筛选。'
					: '尝试清空关键字以查看当前策略组的全部节点。'
			}));
			return;
		}

		filtered.forEach(function(node) {
			var isNow = (node.name === activeGroup.now);
			var dm = delayMeta(node);
			var delayEl = E('span', { 'class': 'n1-mono ' + dm.cls }, dm.text);
			var pingKey = activeGroup.name + '::' + node.name;

			var pingBtn = E('button', {
				'type': 'button',
				'class': 'n1-btn is-xs',
				'aria-label': '测试节点 ' + node.name + ' 延迟',
				'click': function(ev) {
					ev.stopPropagation();
					if (self.pingingNodes[pingKey]) return;
					self.pingingNodes[pingKey] = true;
					pingBtn.disabled = true;
					delayEl.className = 'n1-mono n1-muted';
					delayEl.textContent = '测速中…';
					api.callJson('proxy-delay', { name: node.name, type: 'node' }).then(function(res) {
						delete self.pingingNodes[pingKey];
						pingBtn.disabled = false;
						var d = (res && res.ok && res.delays && res.delays[node.name]) || 0;
						node.delay = d;
						node._timedOut = !(d > 0);
						var m = delayMeta(node);
						delayEl.className = 'n1-mono ' + m.cls;
						delayEl.textContent = m.text;
						if (self.nodeSortByDelay || self.nodeOnlyReachable)
							self.renderGroups(groups);
					}).catch(function() {
						delete self.pingingNodes[pingKey];
						pingBtn.disabled = false;
						node.delay = 0;
						node._timedOut = true;
						var m = delayMeta(node);
						delayEl.className = 'n1-mono ' + m.cls;
						delayEl.textContent = m.text;
					});
				}
			}, '测速');
			if (self.pingingNodes[pingKey]) pingBtn.disabled = true;

			var selectBtn = E('button', {
				'type': 'button',
				'class': 'n1-node-select',
				'aria-pressed': isNow ? 'true' : 'false',
				'aria-label': '切换策略组 ' + activeGroup.name + ' 到节点 ' + node.name + (isNow ? '（当前已选中）' : ''),
				'click': function() {
					if (self.nodeSwitchBusy) return;
					if (activeGroup.type !== 'Selector') {
						api.toast('策略组类型为 ' + activeGroup.type + '，仅 Selector 类型支持手动切换节点', 'warning');
						return;
					}
					if (isNow) return;
					self.nodeSwitchBusy = true;
					selectBtn.disabled = true;
					api.callJson('proxy-select', { group: activeGroup.name, node: node.name }).then(function(res) {
						self.nodeSwitchBusy = false;
						selectBtn.disabled = false;
						api.toast((res && res.ok) ? (activeGroup.name + ' 已切换至 ' + node.name) : ((res && res.message) || '节点切换失败'),
							(res && res.ok) ? 'ok' : 'danger');
						if (res && res.ok) {
							activeGroup.now = node.name;
							if (groups[0] && groups[0].name === activeGroup.name) {
								self.refs.kpiGrp.setMeta(
									'主组 ' + activeGroup.name + ' → ' + node.name,
									'候选 ' + allNodes.length + ' 个节点 · 支持单点/整组测速'
								);
							}
							api.cacheSet(CACHE_INFO_KEY, self.data);
							self.renderGroups(groups);
						}
					}).catch(function(err) {
						self.nodeSwitchBusy = false;
						selectBtn.disabled = false;
						api.toast('切换节点请求异常：' + ((err && err.message) || '请稍后重试'), 'danger');
					});
				}
			}, [
				E('span', {}, node.name),
				isNow ? E('span', { 'class': 'n1-badge accent' }, [ api.icon('check', 12), '当前' ]) : document.createTextNode('')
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

	handleGroupDelay: function() {
		var self = this;
		if (!this.selectedGroup || this.groupDelayBusy) return;
		var targetGrp = this.selectedGroup;
		this.groupDelayBusy = true;
		if (this.refs.groupDelayBtn) this.refs.groupDelayBtn.disabled = true;
		api.toast('正在测试策略组「' + targetGrp + '」延迟…', 'info');

		api.callJson('proxy-delay', { name: targetGrp, type: 'group' }).then(function(res) {
			self.groupDelayBusy = false;
			if (self.refs.groupDelayBtn) self.refs.groupDelayBtn.disabled = false;
			if (!res || !res.ok) {
				api.toast((res && res.message) || '策略组延迟测试失败，请稍后重试', 'danger');
				return;
			}
			var delays = res.delays || {};
			var groups = (self.data && self.data.groups) || [];
			var okCnt = 0;
			groups.forEach(function(g) {
				if (g.name !== targetGrp) return;
				(g.all || []).forEach(function(n) {
					if (typeof delays[n.name] === 'number' && delays[n.name] > 0) {
						n.delay = delays[n.name];
						n._timedOut = false;
						okCnt += 1;
					}
					else {
						n.delay = 0;
						n._timedOut = true;
					}
				});
			});
			api.cacheSet(CACHE_INFO_KEY, self.data);
			self.renderGroups(groups);
			api.toast('策略组「' + targetGrp + '」测速完成，' + okCnt + ' 个节点可达', 'ok');
		}).catch(function(err) {
			self.groupDelayBusy = false;
			if (self.refs.groupDelayBtn) self.refs.groupDelayBtn.disabled = false;
			api.toast('策略组测速异常：' + ((err && err.message) || '请稍后重试'), 'danger');
		});
	},

	setSubButtonsBusy: function(busy) {
		this.subBusy = !!busy;
		if (this.refs.subSaveRunBtn) this.refs.subSaveRunBtn.disabled = !!busy;
		if (this.refs.subSaveOnlyBtn) this.refs.subSaveOnlyBtn.disabled = !!busy;
		if (this.refs.subTestBtn) this.refs.subTestBtn.disabled = !!busy;
	},

	handleSaveSub: function(runUpdate) {
		var self = this;
		if (this.subBusy) return;
		var url = this.refs.subWidget.getValue();
		if (!url || !/^https?:\/\/\S+$/.test(url)) {
			this.refs.subWidget.input.setAttribute('aria-invalid', 'true');
			this.refs.subErr.textContent = !url
				? '请输入以 http:// 或 https:// 开头的新订阅地址'
				: '订阅地址格式无效（须以 http:// 或 https:// 开头且不含空白字符）';
			this.refs.subErr.style.display = '';
			this.refs.subWidget.input.focus();
			return;
		}
		this.refs.subWidget.input.removeAttribute('aria-invalid');
		this.refs.subErr.style.display = 'none';

		this.setSubButtonsBusy(true);
		if (runUpdate) {
			this.refs.subLog.style.display = '';
			this.refs.subLog.textContent = '正在保存订阅并执行拉取校验（mihomo -t）…';
		}

		api.callJson('proxy-save-sub', { sub_url: url, run_update: !!runUpdate }).then(function(res) {
			self.setSubButtonsBusy(false);
			self.refs.subWidget.clear();
			if (res && res.log_tail) {
				self.refs.subLog.style.display = '';
				self.refs.subLog.textContent = res.log_tail;
			}
			api.toast((res && res.message) || ((res && res.ok) ? '订阅地址已更新' : '保存失败，请检查地址格式'), (res && res.ok) ? 'ok' : 'danger');
			api.cacheClear(CACHE_INFO_KEY);
			return self.reloadInfo(false);
		}).catch(function(err) {
			self.setSubButtonsBusy(false);
			api.toast('订阅保存请求异常：' + ((err && err.message) || '请稍后重试'), 'danger');
		});
	},

	handleTestSub: function() {
		var self = this;
		if (this.subBusy) return;
		this.setSubButtonsBusy(true);
		this.refs.subLog.style.display = '';
		this.refs.subLog.textContent = '正在拉取并校验现有订阅（mihomo -t）…';

		api.call('proxy-test-sub').then(function(res) {
			self.setSubButtonsBusy(false);
			self.refs.subLog.textContent = (res && (res.log_tail || res.message)) || '';
			api.toast((res && res.message) || ((res && res.ok) ? '订阅拉取与校验通过' : '订阅拉取失败，请查看下方脱敏输出'), (res && res.ok) ? 'ok' : 'danger');
			if (res && res.ok) {
				api.cacheClear(CACHE_INFO_KEY);
				return self.reloadInfo(false);
			}
		}).catch(function(err) {
			self.setSubButtonsBusy(false);
			self.refs.subLog.textContent = '拉取请求异常：' + ((err && err.message) || '请稍后重试');
			api.toast('订阅测试请求异常', 'danger');
		});
	},

	handleSaveTproxy: function(btn) {
		var self = this;
		if (!this.refs.tproxyValidator.validateAll()) {
			api.toast('请先修正标红的 IP / MAC / CIDR 规则', 'warning');
			return;
		}
		var payload = {
			enabled: !!this.refs.tpEnabled.checked,
			mode: this.refs.tpMode.value,
			bypass_ips: api.splitLines(this.refs.tpBypassIps.value),
			bypass_macs: api.splitLines(this.refs.tpBypassMacs.value),
			whitelist_ips: api.splitLines(this.refs.tpWhiteIps.value),
			whitelist_macs: api.splitLines(this.refs.tpWhiteMacs.value),
			custom_direct_cidrs: api.splitLines(this.refs.tpDirectCidrs.value)
		};

		api.confirm(
			'应用 n1-tproxy 透明转发配置？',
			'应用前会通过 nft -c 预检完整规则表；预检不通过不会修改现网规则，加载失败自动回滚。',
			'预检并生效',
			'primary',
			function() {
				btn.disabled = true;
				api.callJson('proxy-save-tproxy', payload).then(function(res) {
					btn.disabled = false;
					api.toast((res && res.message) || ((res && res.ok) ? '透明转发规则已生效' : '预检失败，请检查 IP/MAC/CIDR 格式'), (res && res.ok) ? 'ok' : 'danger');
					if (res && res.ok) {
						api.cacheClear(CACHE_INFO_KEY);
						api.cacheClear(CACHE_DEV_KEY);
						return self.reloadData(false, { forceForms: true });
					}
				}).catch(function(err) {
					btn.disabled = false;
					api.toast('应用透明转发规则异常：' + ((err && err.message) || '请稍后重试'), 'danger');
				});
			}
		);
	},

	handleSaveMihomo: function() {
		var self = this;
		if (!this.refs.kernelValidator.validateAll()) {
			api.toast('请先修正标红的端口或参数字段', 'warning');
			return;
		}
		var mp = parseStrictInt(this.refs.mixedPort.value);
		var tp = parseStrictInt(this.refs.tproxyPort.value);
		var payload = {
			mixed_port: mp,
			tproxy_port: tp,
			allow_lan: !!this.refs.allowLan.checked,
			mode: this.refs.mode.value,
			ipv6: !!this.refs.ipv6.checked,
			log_level: this.refs.logLevel.value
		};

		var extraWarn = (tp !== this.savedTproxyPort)
			? ('检测到透明代理端口变更为 :' + tp + '，生效后将自动联动更新 tproxy.conf 并重载 n1-tproxy。')
			: '';

		api.confirm(
			'保存并应用 mihomo 核心参数？',
			'保存前会执行 mihomo -t 校验完整配置，保留 .bak 备份并轮询探活 9095 接口，失败自动回滚。' + (extraWarn ? ('\n' + extraWarn) : ''),
			'保存并应用',
			'primary',
			function() {
				self.refs.actionDock.setBusy('save', true, '校验应用中…');
				self.refs.actionDock.setDisabled('reset', true);
				api.callJson('proxy-save-mihomo', payload).then(function(res) {
					self.refs.actionDock.setBusy('save', false);
					api.toast((res && res.message) || ((res && res.ok) ? 'mihomo 参数已生效' : '保存失败，请检查端口与参数'), (res && res.ok) ? 'ok' : 'danger');
					if (res && res.ok) {
						api.cacheClear(CACHE_INFO_KEY);
						return self.reloadInfo(false, { forceForms: true });
					}
					self.syncKernelDirty();
				}).catch(function(err) {
					self.refs.actionDock.setBusy('save', false);
					self.syncKernelDirty();
					api.toast('保存内核参数异常：' + ((err && err.message) || '请稍后重试'), 'danger');
				});
			}
		);
	},

	handleSaveHeader: function(btn) {
		var self = this;
		var content = (this.refs.headerYaml.value || '').trim();
		if (!content) {
			api.toast('header.yaml 内容不能为空', 'warning');
			this.refs.headerYaml.focus();
			return;
		}
		api.confirm(
			'应用原始 header.yaml？',
			'后端会通过环境变量安全注入本机 .api-secret 并执行 mihomo -t 校验；校验不通过将拒绝写入，重载探活失败自动回滚。',
			'校验并应用',
			'primary',
			function() {
				btn.disabled = true;
				api.callJson('proxy-save-header', { content: self.refs.headerYaml.value || '' }).then(function(res) {
					btn.disabled = false;
					api.toast((res && res.message) || ((res && res.ok) ? 'header.yaml 已生效' : '校验未通过，未改动现网配置'), (res && res.ok) ? 'ok' : 'danger');
					if (res && res.ok) {
						api.cacheClear(CACHE_INFO_KEY);
						return self.reloadInfo(false, { forceForms: true });
					}
				}).catch(function(err) {
					btn.disabled = false;
					api.toast('保存 header.yaml 异常：' + ((err && err.message) || '请稍后重试'), 'danger');
				});
			}
		);
	},

	render: function() {
		var self = this;
		this.data = {};
		this.devicesData = {};
		this.refs = {};
		this.infoGuard = api.createRequestGuard();
		this.devGuard = api.createRequestGuard();
		this.nodeFilterQuery = '';
		this.nodeSortByDelay = false;
		this.nodeOnlyReachable = false;
		this.nodeSwitchBusy = false;
		this.groupDelayBusy = false;
		this.pingingNodes = {};
		this.togglingDevices = {};
		this.subBusy = false;
		this.kernelDirty = false;
		this.tproxyManualDirty = false;
		this.savedKernel = null;

		var ids = {
			sub: api.uid('prx-sub'),
			subErr: api.uid('prx-sub-err'),
			mixed: api.uid('prx-mixed'),
			tport: api.uid('prx-tport'),
			mode: api.uid('prx-mode'),
			loglvl: api.uid('prx-loglvl'),
			hdr: api.uid('prx-hdr'),
			tpMode: api.uid('prx-tpmode'),
			bIp: api.uid('prx-bip'),
			bMac: api.uid('prx-bmac'),
			wIp: api.uid('prx-wip'),
			wMac: api.uid('prx-wmac'),
			dCidr: api.uid('prx-dcidr')
		};

		this.refs.shellHeader = api.renderShellHeader('proxy', {
			statusLevel: 'ok',
			statusText: '检测中',
			refreshText: '刷新',
			refreshLabel: '刷新代理与透明转发状态',
			metaPillText: 'mihomo :7890 / :7893',
			onRefresh: function() { self.reloadData(true); }
		});

		this.refs.svcStateBadge = E('span', { 'class': 'n1-badge' }, '检测中…');

		var actionBar = E('div', { 'class': 'n1-actionbar' }, [
			E('div', { 'class': 'n1-subtitle-wrap' }, [
				E('p', { 'class': 'n1-subtitle' }, '在线切换 9095 策略组节点与测速、按局域网设备精准控制透明转发分流、管理脱敏订阅与 mihomo 内核参数'),
				this.refs.svcStateBadge
			])
		]);

		this.refs.mhStrip = api.createServiceStrip('mihomo', {
			single: false,
			onChanged: function() {
				api.cacheClear(CACHE_INFO_KEY);
				self.reloadData(false);
			}
		});
		this.refs.tpStrip = api.createServiceStrip('n1-tproxy', {
			single: false,
			onChanged: function() {
				api.cacheClear(CACHE_INFO_KEY);
				api.cacheClear(CACHE_DEV_KEY);
				self.reloadData(false);
			}
		});
		var svcStrips = E('div', { 'class': 'n1-svc-strip-grid' }, [
			this.refs.mhStrip.el,
			this.refs.tpStrip.el
		]);

		// 4-Column Compact KPI Grid (Skeleton by default)
		this.refs.kpiGrp = api.createKpiCard({ title: '策略组与主节点', icon: 'svc-mihomo', loading: true, compact: true });
		this.refs.kpiSub = api.createKpiCard({ title: '订阅与端口', icon: 'download', loading: true, compact: true });
		this.refs.kpiTp  = api.createKpiCard({ title: '透明转发规则', icon: 'svc-tproxy', loading: true, compact: true });
		this.refs.kpiDev = api.createKpiCard({ title: '局域网分流设备', icon: 'laptop', loading: true, compact: true });

		var kpiGrid = E('section', { 'class': 'n1-kpi-grid cols-4', 'aria-label': '代理与透明转发核心指标' }, [
			this.refs.kpiGrp.el,
			this.refs.kpiSub.el,
			this.refs.kpiTp.el,
			this.refs.kpiDev.el
		]);

		/* ===== Subtab 1: 节点与策略组 (#nodes) ===== */
		this.refs.groupDelayBtn = E('button', {
			'type': 'button',
			'class': 'n1-btn is-primary is-sm',
			'disabled': true,
			'click': function() { self.handleGroupDelay(); }
		}, [ api.icon('bolt', 13), E('span', {}, '测当前组延迟') ]);

		this.refs.groupSelect = E('select', {
			'class': 'n1-select is-auto',
			'aria-label': '快速跳转策略组',
			'change': function() {
				self.selectedGroup = self.refs.groupSelect.value;
				self.renderGroups((self.data && self.data.groups) || []);
			}
		});
		this.refs.groupSelectWrap = E('div', { 'style': 'display:none' }, [ this.refs.groupSelect ]);

		this.refs.groupPills = E('div', { 'class': 'n1-pill-list', 'role': 'group', 'aria-label': '选择策略组' });
		this.refs.groupMeta = E('div', { 'class': 'n1-muted n1-num' }, '正在载入策略组…');

		this.refs.nodeSearch = E('input', {
			'type': 'text',
			'class': 'n1-input',
			'aria-label': '搜索节点名称',
			'placeholder': '搜索节点关键字…',
			'input': function() {
				self.nodeFilterQuery = self.refs.nodeSearch.value || '';
				self.refs.nodeSearchClear.style.display = self.nodeFilterQuery.trim() ? '' : 'none';
				self.renderGroups((self.data && self.data.groups) || []);
			}
		});
		this.refs.nodeSearchClear = E('button', {
			'type': 'button',
			'class': 'n1-btn is-ghost is-sm',
			'style': 'display:none',
			'click': function() {
				self.refs.nodeSearch.value = '';
				self.nodeFilterQuery = '';
				self.refs.nodeSearchClear.style.display = 'none';
				self.renderGroups((self.data && self.data.groups) || []);
				self.refs.nodeSearch.focus();
			}
		}, '清空');

		this.refs.sortDelayBtn = E('button', {
			'type': 'button',
			'class': 'n1-seg-btn',
			'aria-pressed': 'false',
			'click': function() {
				self.nodeSortByDelay = !self.nodeSortByDelay;
				self.refs.sortDelayBtn.className = 'n1-seg-btn' + (self.nodeSortByDelay ? ' is-active' : '');
				self.refs.sortDelayBtn.setAttribute('aria-pressed', self.nodeSortByDelay ? 'true' : 'false');
				self.renderGroups((self.data && self.data.groups) || []);
			}
		}, [ api.icon('gauge', 13), E('span', {}, '按延迟排序') ]);

		this.refs.onlyReachBtn = E('button', {
			'type': 'button',
			'class': 'n1-seg-btn',
			'aria-pressed': 'false',
			'click': function() {
				self.nodeOnlyReachable = !self.nodeOnlyReachable;
				self.refs.onlyReachBtn.className = 'n1-seg-btn' + (self.nodeOnlyReachable ? ' is-active' : '');
				self.refs.onlyReachBtn.setAttribute('aria-pressed', self.nodeOnlyReachable ? 'true' : 'false');
				self.renderGroups((self.data && self.data.groups) || []);
			}
		}, [ api.icon('filter', 13), E('span', {}, '仅看已通节点') ]);

		this.refs.nodeGrid = E('div', { 'class': 'n1-node-grid' }, [
			E('div', { 'class': 'n1-node-card' }, [ api.skeletonBlock('64%', '16px'), api.skeletonBlock('42%', '12px') ]),
			E('div', { 'class': 'n1-node-card' }, [ api.skeletonBlock('58%', '16px'), api.skeletonBlock('48%', '12px') ]),
			E('div', { 'class': 'n1-node-card' }, [ api.skeletonBlock('72%', '16px'), api.skeletonBlock('38%', '12px') ])
		]);

		var nodesPanel = E('div', {}, [
			E('section', { 'class': 'n1-card', 'aria-label': '策略组与节点切换' }, [
				E('div', { 'class': 'n1-card-head' }, [
					E('h3', { 'class': 'n1-card-title' }, [ api.icon('svc-mihomo', 16), '策略组与节点切换' ]),
					E('div', { 'class': 'n1-inline-row' }, [
						this.refs.groupSelectWrap,
						this.refs.groupDelayBtn
					])
				]),
				E('div', { 'class': 'n1-card-body' }, [
					this.refs.groupPills,
					E('div', { 'class': 'n1-dev-toolbar' }, [
						this.refs.groupMeta,
						E('div', { 'class': 'n1-inline-row' }, [
							E('div', { 'class': 'n1-dev-search' }, [
								this.refs.nodeSearch,
								this.refs.nodeSearchClear
							]),
							E('div', { 'class': 'n1-pill-list', 'role': 'group', 'aria-label': '节点筛选与排序' }, [
								this.refs.sortDelayBtn,
								this.refs.onlyReachBtn
							])
						])
					]),
					this.refs.nodeGrid
				])
			])
		]);

		/* ===== Subtab 2: 局域网设备分流 (#devices) ===== */
		this.refs.tpBadge = E('span', { 'class': 'n1-badge' }, '检测中');
		this.refs.devCountPill = E('span', { 'class': 'n1-badge info' }, '载入中');

		this.refs.modeBlackBtn = E('button', {
			'type': 'button',
			'class': 'n1-seg-btn is-active',
			'aria-pressed': 'true',
			'click': function() { self.handleQuickModeSwitch('blacklist'); }
		}, '全屋黑名单');
		this.refs.modeWhiteBtn = E('button', {
			'type': 'button',
			'class': 'n1-seg-btn',
			'aria-pressed': 'false',
			'click': function() { self.handleQuickModeSwitch('whitelist'); }
		}, '白名单模式');

		this.refs.devSearch = E('input', {
			'type': 'text',
			'class': 'n1-input',
			'aria-label': '搜索局域网设备',
			'placeholder': '搜索备注 / 主机名 / IP / MAC…',
			'input': function() { self.renderDevices(); }
		});
		this.refs.devSearchClear = E('button', {
			'type': 'button',
			'class': 'n1-btn is-ghost is-sm',
			'style': 'display:none',
			'click': function() {
				self.refs.devSearch.value = '';
				self.renderDevices();
				self.refs.devSearch.focus();
			}
		}, '清空');

		this.refs.devTbody = E('tbody', {}, api.skeletonRows(5, 4));

		var onTpManualInput = function() { self.tproxyManualDirty = true; };
		this.refs.tpEnabled = E('input', { 'type': 'checkbox', 'change': onTpManualInput });
		this.refs.tpMode = E('select', {
			'id': ids.tpMode,
			'class': 'n1-select is-auto',
			'change': function() {
				self.tproxyManualDirty = true;
				self.syncTproxyModeUI();
			}
		}, [
			E('option', { 'value': 'blacklist' }, '全屋代理（黑名单设备绕过）'),
			E('option', { 'value': 'whitelist' }, '仅指定设备代理（白名单模式）')
		]);
		this.refs.tpBypassIps = E('textarea', { 'id': ids.bIp, 'class': 'n1-textarea is-sm', 'spellcheck': 'false', 'placeholder': '每行 1 个 IPv4 地址', 'input': onTpManualInput });
		this.refs.tpBypassMacs = E('textarea', { 'id': ids.bMac, 'class': 'n1-textarea is-sm', 'spellcheck': 'false', 'placeholder': 'aa:bb:cc:dd:ee:ff', 'input': onTpManualInput });
		this.refs.tpWhiteIps = E('textarea', { 'id': ids.wIp, 'class': 'n1-textarea is-sm', 'spellcheck': 'false', 'placeholder': '每行 1 个 IPv4 地址', 'input': onTpManualInput });
		this.refs.tpWhiteMacs = E('textarea', { 'id': ids.wMac, 'class': 'n1-textarea is-sm', 'spellcheck': 'false', 'placeholder': 'aa:bb:cc:dd:ee:ff', 'input': onTpManualInput });
		this.refs.tpDirectCidrs = E('textarea', { 'id': ids.dCidr, 'class': 'n1-textarea is-sm', 'spellcheck': 'false', 'placeholder': '1.2.3.0/24', 'input': onTpManualInput });

		this.refs.tproxyValidator = api.createFieldValidator([
			{ el: this.refs.tpBypassIps,   validate: function(v) { return validateLineList(v, isValidIpv4, '绕过设备 IP '); } },
			{ el: this.refs.tpBypassMacs,  validate: function(v) { return validateLineList(v, isValidMac, '绕过设备 MAC '); } },
			{ el: this.refs.tpWhiteIps,    validate: function(v) { return validateLineList(v, isValidIpv4, '白名单设备 IP '); } },
			{ el: this.refs.tpWhiteMacs,   validate: function(v) { return validateLineList(v, isValidMac, '白名单设备 MAC '); } },
			{ el: this.refs.tpDirectCidrs, validate: function(v) { return validateLineList(v, isValidCidr4, '自定义直连 CIDR '); } }
		]);

		this.refs.tpBlacklistBox = E('div', { 'class': 'n1-grid-2' }, [
			E('div', { 'class': 'n1-subcard' }, [
				E('label', { 'for': ids.bIp, 'class': 'n1-subcard-title' }, '绕过代理的设备 IP'),
				E('span', { 'class': 'n1-field-hint' }, '每行 1 个 IPv4 地址，列表中设备直连不经代理'),
				this.refs.tpBypassIps
			]),
			E('div', { 'class': 'n1-subcard' }, [
				E('label', { 'for': ids.bMac, 'class': 'n1-subcard-title' }, '绕过代理的设备 MAC'),
				E('span', { 'class': 'n1-field-hint' }, '每行 1 个 MAC 地址（冒号分隔）'),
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
				E('span', { 'class': 'n1-field-hint' }, '每行 1 个 MAC 地址（冒号分隔）'),
				this.refs.tpWhiteMacs
			])
		]);

		var devicesPanel = E('div', {}, [
			E('section', { 'class': 'n1-card', 'aria-label': '局域网设备分流表' }, [
				E('div', { 'class': 'n1-card-head' }, [
					E('div', { 'class': 'n1-inline-row' }, [
						E('h3', { 'class': 'n1-card-title' }, [ api.icon('laptop', 16), '局域网设备分流（br-lan）' ]),
						this.refs.devCountPill,
						this.refs.tpBadge
					]),
					E('div', { 'class': 'n1-pill-list', 'role': 'group', 'aria-label': '透明代理分流模式' }, [
						this.refs.modeBlackBtn,
						this.refs.modeWhiteBtn
					])
				]),
				E('div', { 'class': 'n1-card-body' }, [
					E('div', { 'class': 'n1-dev-toolbar' }, [
						E('span', { 'class': 'n1-muted' }, '自动合并 device-names 备注、WOL 主机名与 DHCP/hosts 名称；开关实时通过 nft -c 预检生效。'),
						E('div', { 'class': 'n1-dev-search' }, [
							this.refs.devSearch,
							this.refs.devSearchClear,
							E('button', {
								'type': 'button',
								'class': 'n1-btn is-sm',
								'click': function(ev) { self.reloadDevices(ev.currentTarget); }
							}, [ api.icon('refresh', 13), E('span', {}, '刷新设备') ])
						])
					]),
					E('div', { 'class': 'n1-table-wrap' }, [
						E('table', { 'class': 'n1-table is-card-mobile' }, [
							E('thead', {}, [
								E('tr', {}, [
									E('th', {}, '设备备注 / 主机名'),
									E('th', {}, 'IPv4 地址'),
									E('th', {}, 'MAC 地址'),
									E('th', {}, 'ARP 状态'),
									E('th', {}, '走透明代理')
								])
							]),
							this.refs.devTbody
						])
					])
				])
			]),
			E('details', { 'class': 'n1-details' }, [
				E('summary', {}, [
					E('span', { 'class': 'n1-inline-row' }, [
						api.icon('sliders', 15),
						E('span', {}, '高级：手动 IP / MAC 与自定义直连 CIDR 规则'),
						E('span', { 'class': 'n1-badge info' }, 'nft -c 预检')
					]),
					E('span', { 'class': 'n1-details-chevron', 'aria-hidden': 'true' }, [ api.icon('chevron-right', 15) ])
				]),
				E('div', { 'class': 'n1-details-body' }, [
					E('div', { 'class': 'n1-form-grid-2' }, [
						api.formRow({
							label: '透明转发开关',
							control: E('label', { 'class': 'n1-check-label' }, [ this.refs.tpEnabled, E('span', {}, '启用 nftables TPROXY 透明转发') ])
						}),
						api.formRow({ label: '设备分流模式', forId: ids.tpMode, control: this.refs.tpMode })
					]),
					this.refs.tpBlacklistBox,
					this.refs.tpWhitelistBox,
					E('div', { 'class': 'n1-subcard' }, [
						E('label', { 'for': ids.dCidr, 'class': 'n1-subcard-title' }, '自定义直连目标 CIDR'),
						E('span', { 'class': 'n1-field-hint' }, '每行 1 个目标 IPv4 或 CIDR 网段，自动叠加到 bypass_v4 集合'),
						this.refs.tpDirectCidrs
					]),
					E('div', { 'class': 'n1-actions' }, [
						E('button', {
							'type': 'button',
							'class': 'n1-btn is-primary',
							'click': function(ev) { self.handleSaveTproxy(ev.currentTarget); }
						}, [ api.icon('save', 14), E('span', {}, '预检（nft -c）并生效') ])
					])
				])
			])
		]);

		/* ===== Subtab 3: 订阅源管理 (#sub) ===== */
		this.refs.subWidget = api.secretInput({
			id: ids.sub,
			name: 'mihomo_sub_url',
			label: '订阅地址',
			placeholder: 'https://example.com/subscribe?token=…'
		});
		this.refs.subWidget.input.setAttribute('aria-describedby', ids.subErr);
		this.refs.subWidget.input.addEventListener('input', function() {
			if (self.refs.subWidget.input.getAttribute('aria-invalid') === 'true') {
				self.refs.subWidget.input.removeAttribute('aria-invalid');
				self.refs.subErr.style.display = 'none';
			}
		});
		this.refs.subErr = E('div', { 'id': ids.subErr, 'class': 'n1-field-error', 'style': 'display:none' }, '');
		this.refs.subLog = E('pre', { 'class': 'n1-log-console', 'aria-live': 'polite', 'style': 'display:none;max-height:16rem' }, '');

		this.refs.subSaveRunBtn = E('button', {
			'type': 'button',
			'class': 'n1-btn is-primary',
			'click': function() { self.handleSaveSub(true); }
		}, [ api.icon('download', 14), E('span', {}, '保存并拉取更新') ]);
		this.refs.subSaveOnlyBtn = E('button', {
			'type': 'button',
			'class': 'n1-btn',
			'click': function() { self.handleSaveSub(false); }
		}, '仅保存地址');
		this.refs.subTestBtn = E('button', {
			'type': 'button',
			'class': 'n1-btn',
			'click': function() { self.handleTestSub(); }
		}, [ api.icon('bolt', 14), E('span', {}, '测试现有订阅') ]);

		var subPanel = E('div', {}, [
			E('section', { 'class': 'n1-card', 'aria-label': '订阅源管理' }, [
				E('div', { 'class': 'n1-card-head' }, [
					E('h3', { 'class': 'n1-card-title' }, [ api.icon('download', 16), '订阅源管理' ]),
					E('span', { 'class': 'n1-badge info' }, '只写不回显 · 自动脱敏')
				]),
				E('div', { 'class': 'n1-card-body' }, [
					E('p', { 'class': 'n1-card-desc' }, '订阅链接以 600 权限原子保存至本机，前端永不回显；拉取更新前强制执行 mihomo -t 校验，失败不影响现网节点。'),
					api.formRow({
						label: '新订阅 URL',
						forId: ids.sub,
						control: [ this.refs.subWidget.el, this.refs.subErr ]
					}),
					E('div', { 'class': 'n1-actions' }, [
						this.refs.subSaveRunBtn,
						this.refs.subSaveOnlyBtn,
						this.refs.subTestBtn
					]),
					this.refs.subLog
				])
			])
		]);

		/* ===== Subtab 4: 内核与高级配置 (#kernel) ===== */
		var onKernelInput = function() { self.syncKernelDirty(); };

		this.refs.mixedPort = E('input', {
			'id': ids.mixed, 'type': 'number', 'class': 'n1-input is-mono',
			'min': '1', 'max': '65535', 'input': onKernelInput
		});
		this.refs.tproxyPort = E('input', {
			'id': ids.tport, 'type': 'number', 'class': 'n1-input is-mono',
			'min': '1', 'max': '65535', 'input': onKernelInput
		});
		this.refs.mode = E('select', {
			'id': ids.mode, 'class': 'n1-select', 'change': onKernelInput
		}, [
			E('option', { 'value': 'rule' }, 'rule（规则分流）'),
			E('option', { 'value': 'global' }, 'global（全局代理）'),
			E('option', { 'value': 'direct' }, 'direct（全局直连）')
		]);
		this.refs.logLevel = E('select', {
			'id': ids.loglvl, 'class': 'n1-select', 'change': onKernelInput
		}, [
			E('option', { 'value': 'silent' }, 'silent（静默）'),
			E('option', { 'value': 'error' }, 'error（仅错误）'),
			E('option', { 'value': 'warning' }, 'warning（警告 · 推荐）'),
			E('option', { 'value': 'info' }, 'info（信息）'),
			E('option', { 'value': 'debug' }, 'debug（调试）')
		]);
		this.refs.allowLan = E('input', { 'type': 'checkbox', 'change': onKernelInput });
		this.refs.ipv6 = E('input', { 'type': 'checkbox', 'change': onKernelInput });
		this.refs.headerYaml = E('textarea', {
			'id': ids.hdr, 'class': 'n1-textarea is-lg', 'spellcheck': 'false'
		});

		this.refs.tproxyPortWarnText = E('span', {}, '');
		this.refs.tproxyPortWarn = E('div', { 'class': 'n1-alert warn', 'style': 'display:none;margin-bottom:0' }, [
			api.icon('alert', 16),
			this.refs.tproxyPortWarnText
		]);

		this.refs.kernelValidator = api.createFieldValidator([
			{
				el: this.refs.mixedPort,
				validate: function(v) {
					var p = parseStrictInt(v);
					if (isNaN(p) || p < 1 || p > 65535) return '混合代理端口须为 1 ~ 65535 之间的整数';
					var tp = parseStrictInt(self.refs.tproxyPort.value);
					if (!isNaN(tp) && p === tp) return '混合代理端口不能与透明代理端口相同';
					return null;
				}
			},
			{
				el: this.refs.tproxyPort,
				validate: function(v) {
					var p = parseStrictInt(v);
					if (isNaN(p) || p < 1 || p > 65535) return '透明代理端口须为 1 ~ 65535 之间的整数';
					var mp = parseStrictInt(self.refs.mixedPort.value);
					if (!isNaN(mp) && p === mp) return '透明代理端口不能与混合代理端口相同';
					return null;
				}
			}
		]);

		// Cross-revalidate port conflict when either port changes
		this.refs.mixedPort.addEventListener('input', function() {
			if (self.refs.tproxyPort.getAttribute('aria-invalid') === 'true')
				self.refs.kernelValidator.validateField(self.refs.tproxyPort);
		});
		this.refs.tproxyPort.addEventListener('input', function() {
			if (self.refs.mixedPort.getAttribute('aria-invalid') === 'true')
				self.refs.kernelValidator.validateField(self.refs.mixedPort);
		});

		this.refs.actionDock = api.createActionDock({
			dirtyText: '内核参数已同步',
			visible: false,
			ariaLabel: 'mihomo 内核参数保存栏',
			actions: [
				{
					id: 'reset',
					label: '复位修改',
					variant: 'default',
					icon: 'restart',
					onClick: function() {
						if (!self.savedKernel) return;
						self.applyKernelToForm((self.data && self.data.mihomo) || {});
						api.toast('已复位未保存的内核参数修改', 'info');
					}
				},
				{
					id: 'save',
					label: '保存并应用',
					variant: 'primary',
					icon: 'save',
					onClick: function() { self.handleSaveMihomo(); }
				}
			]
		});
		this.refs.actionDock.setDisabled('reset', true);

		var kernelPanel = E('div', {}, [
			E('section', { 'class': 'n1-card', 'aria-label': 'mihomo 核心参数' }, [
				E('div', { 'class': 'n1-card-head' }, [
					E('h3', { 'class': 'n1-card-title' }, [ api.icon('settings', 16), 'mihomo 核心参数' ]),
					E('span', { 'class': 'n1-muted' }, 'mihomo -t 预检 + 10s 轮询探活 + 失败回滚')
				]),
				E('div', { 'class': 'n1-card-body' }, [
					E('div', { 'class': 'n1-form-grid-3' }, [
						api.formRow({
							label: '混合代理端口（mixed-port）',
							forId: ids.mixed,
							control: this.refs.mixedPort,
							hint: 'HTTP / SOCKS5 混合监听端口，默认 7890。'
						}),
						api.formRow({
							label: '透明代理端口（tproxy-port）',
							forId: ids.tport,
							control: this.refs.tproxyPort,
							hint: '默认 7893；修改后将自动联动 n1-tproxy。'
						}),
						api.formRow({
							label: '运行模式（mode）',
							forId: ids.mode,
							control: this.refs.mode,
							hint: '日常建议 rule 规则分流。'
						})
					]),
					E('div', { 'class': 'n1-form-grid-2' }, [
						api.formRow({
							label: '日志级别（log-level）',
							forId: ids.loglvl,
							control: this.refs.logLevel
						}),
						api.formRow({
							label: '网络选项',
							control: E('div', { 'class': 'n1-check-stack' }, [
								E('label', { 'class': 'n1-check-label' }, [ this.refs.allowLan, E('span', {}, '允许局域网设备连接（allow-lan）') ]),
								E('label', { 'class': 'n1-check-label' }, [ this.refs.ipv6, E('span', {}, '启用 IPv6 代理支持（ipv6）') ])
							])
						})
					]),
					this.refs.tproxyPortWarn
				])
			]),
			E('details', { 'class': 'n1-details' }, [
				E('summary', {}, [
					E('span', { 'class': 'n1-inline-row' }, [
						api.icon('terminal', 15),
						E('span', {}, '进阶：编辑脱敏 header.yaml'),
						E('span', { 'class': 'n1-badge info' }, 'mihomo -t 预检')
					]),
					E('span', { 'class': 'n1-details-chevron', 'aria-hidden': 'true' }, [ api.icon('chevron-right', 15) ])
				]),
				E('div', { 'class': 'n1-details-body' }, [
					E('label', { 'for': ids.hdr, 'class': 'n1-field-hint' },
						'请保留 secret: "__API_SECRET__" 占位符；保存时后端自动以安全环境变量回填真实密钥并执行 mihomo -t 校验。'),
					this.refs.headerYaml,
					E('div', { 'class': 'n1-actions' }, [
						E('button', {
							'type': 'button',
							'class': 'n1-btn is-primary',
							'click': function(ev) { self.handleSaveHeader(ev.currentTarget); }
						}, [ api.icon('save', 14), E('span', {}, '校验并保存 header.yaml') ])
					])
				])
			]),
			this.refs.actionDock.el
		]);

		this.refs.subTabs = api.createSubTabs([
			{ id: 'nodes',   label: '节点与策略组',   panel: nodesPanel },
			{ id: 'devices', label: '局域网设备分流', panel: devicesPanel },
			{ id: 'sub',     label: '订阅源管理',     panel: subPanel },
			{ id: 'kernel',  label: '内核与高级配置', panel: kernelPanel }
		], {
			initial: 'nodes',
			hashSync: true,
			ariaLabel: '代理与透明转发子页面切换',
			onChange: function(tabId) {
				self.syncActionDockVisibility(tabId);
			}
		});

		this.rootEl = E('div', { 'class': 'cbi-map n1-shell' }, [
			api.ensureCss(),
			this.refs.shellHeader.el,
			E('div', { 'class': 'n1-container' }, [
				actionBar,
				svcStrips,
				kpiGrid,
				this.refs.subTabs.el,
				nodesPanel,
				devicesPanel,
				subPanel,
				kernelPanel
			])
		]);

		this.syncActionDockVisibility(this.refs.subTabs.getActive());

		var cachedInfo = api.cacheGet(CACHE_INFO_KEY, CACHE_TTL_MS);
		var cachedDev = api.cacheGet(CACHE_DEV_KEY, CACHE_TTL_MS);
		if (cachedInfo && cachedInfo.ok) {
			this.data = cachedInfo;
			this.populate({ fromCache: true, forceForms: true });
			this.reloadInfo(false);
		}
		else {
			this.reloadInfo(true, { forceForms: true });
		}

		if (cachedDev && cachedDev.ok) {
			this.devicesData = cachedDev;
			this.renderDevices();
			this.reloadDevices();
		}
		else {
			this.reloadDevices();
		}

		return this.rootEl;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
