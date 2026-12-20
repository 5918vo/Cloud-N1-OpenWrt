'use strict';
'require view';
'require n1-netstack.api as api';

/*
 * Tab 5: 隧道与组网（cloudflared & tailscale · V4 Dark-First Graphite + Acid Lime）
 * 结构：共享顶栏（单一刷新入口）+ 并排双服务控制条 + 4 列紧凑 KPI 骨架卡 + 2 个框线胶囊子标签：
 *   #cloudflare Cloudflare Tunnel（credentials / token 动态显隐 + Ingress 校验 + 独立底部保存栏）
 *   #tailscale  Tailscale 远程组网（2 列参数表单 + CIDR 校验 + 独立保存栏 + 可搜可筛移动端 Peer 表）
 */

var CACHE_KEY = 'tunnel';
var CACHE_TTL_MS = 30000;
var HOSTNAME_RE = /^(\*\.)?[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/;
var SERVICE_RE = /^(https?|tcp|ssh|rdp|unix|ws|wss):\/\/[A-Za-z0-9._:/-]+$|^http_status:[0-9]{3}$/;

function clearNode(el) {
	if (!el) return;
	while (el.firstChild) el.removeChild(el.firstChild);
}

function parseStrictPort(raw) {
	var s = String(raw == null ? '' : raw).trim();
	if (!/^\d+$/.test(s)) return null;
	var n = parseInt(s, 10);
	if (isNaN(n) || n < 1 || n > 65535) return null;
	return n;
}

function isValidIpv4(ip) {
	if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(ip)) return false;
	var parts = ip.split('.');
	for (var i = 0; i < 4; i++) {
		if (parts[i].length > 1 && parts[i].charAt(0) === '0') return false;
		var num = parseInt(parts[i], 10);
		if (isNaN(num) || num < 0 || num > 255) return false;
	}
	return true;
}

function isValidCidr(entry) {
	var s = String(entry || '').trim();
	var slash = s.indexOf('/');
	if (slash <= 0 || slash !== s.lastIndexOf('/')) return false;
	var addr = s.slice(0, slash);
	var maskStr = s.slice(slash + 1);
	if (!/^\d+$/.test(maskStr)) return false;
	var mask = parseInt(maskStr, 10);

	if (addr.indexOf(':') !== -1) {
		if (!/^[0-9A-Fa-f:]+$/.test(addr)) return false;
		return mask >= 0 && mask <= 128;
	}
	return isValidIpv4(addr) && mask >= 0 && mask <= 32;
}

function cloneIngress(list) {
	return (Array.isArray(list) ? list : []).map(function(item) {
		return {
			hostname: String((item && item.hostname) || ''),
			service: String((item && item.service) || '')
		};
	});
}

return view.extend({
	data: null,
	refs: {},
	guard: null,
	cfMode: 'credentials',
	cfTokenConfigured: false,
	ingressRows: [],
	ingressInputs: [],
	savedCf: null,
	savedTs: null,
	cfSaving: false,
	tsSaving: false,
	allPeers: [],
	peerQuery: '',
	peerOnlyOnline: false,

	load: function() {
		return Promise.resolve(null);
	},

	reloadData: function(showSpin) {
		var self = this;
		var seq = this.guard.next();
		if (showSpin && this.refs.shellHeader)
			this.refs.shellHeader.setRefreshing(true);

		return api.call('tunnel-info').then(function(d) {
			if (!self.guard.isMounted(self.refs.root) || !self.guard.isCurrent(seq))
				return d;
			if (self.refs.shellHeader)
				self.refs.shellHeader.setRefreshing(false);
			if (d && d.ok) {
				api.cacheSet(CACHE_KEY, d);
				self.data = d;
				self.populate(d, false);
			}
			else {
				self.handleLoadError(d);
			}
			return d;
		}).catch(function(err) {
			if (!self.guard.isMounted(self.refs.root) || !self.guard.isCurrent(seq))
				return null;
			if (self.refs.shellHeader)
				self.refs.shellHeader.setRefreshing(false);
			self.handleLoadError({ message: (err && err.message) || '请求异常' });
			return null;
		});
	},

	handleLoadError: function(d) {
		if (this.refs.shellHeader)
			this.refs.shellHeader.setStatus('bad', '连接异常');
		if (this.refs.svcStateBadge) {
			this.refs.svcStateBadge.className = 'n1-badge bad';
			this.refs.svcStateBadge.textContent = '数据读取失败';
		}
		if (!this.data || !this.data.ok) {
			this.refs.kpiCf.setLoading(false);
			this.refs.kpiCf.setValue('—');
			this.refs.kpiCf.setBadge('读取失败', 'bad');
			this.refs.kpiIng.setLoading(false);
			this.refs.kpiIng.setValue('—');
			this.refs.kpiIng.setBadge('未知', 'bad');
			this.refs.kpiTs.setLoading(false);
			this.refs.kpiTs.setValue('—');
			this.refs.kpiTs.setBadge('未知', 'bad');
			this.refs.kpiRt.setLoading(false);
			this.refs.kpiRt.setValue('—');
			this.refs.kpiRt.setBadge('未知', 'bad');
		}
		api.toast('无法加载隧道与组网状态：' + ((d && d.message) || '请检查服务并重试'), 'danger');
	},

	normalizeCfState: function(cf) {
		cf = cf || {};
		return {
			mode: (cf.mode === 'token') ? 'token' : 'credentials',
			protocol: cf.protocol || 'http2',
			ingress: cloneIngress(cf.ingress)
		};
	},

	normalizeTsState: function(ts) {
		ts = ts || {};
		var uci = ts.uci || {};
		var prefs = ts.prefs || {};
		var routes = Array.isArray(prefs.advertise_routes) ? prefs.advertise_routes : [];
		return {
			fw_mode: uci.fw_mode || 'nftables',
			port: String(uci.port || 41641),
			advertise_routes: routes.join(', '),
			advertise_exit_node: !!prefs.advertise_exit_node,
			accept_routes: !!prefs.accept_routes,
			accept_dns: !!prefs.accept_dns
		};
	},

	isCfDirty: function() {
		if (!this.savedCf) return false;
		if (this.cfMode !== this.savedCf.mode) return true;
		if (this.refs.cfProtocol.value !== this.savedCf.protocol) return true;
		if (this.refs.cfTokenWidget.getValue()) return true;
		if (this.cfMode === 'credentials') {
			if (this.ingressRows.length !== this.savedCf.ingress.length) return true;
			for (var i = 0; i < this.ingressRows.length; i++) {
				var a = this.ingressRows[i];
				var b = this.savedCf.ingress[i];
				if ((a.hostname || '').trim() !== (b.hostname || '').trim()
					|| (a.service || '').trim() !== (b.service || '').trim()) {
					return true;
				}
			}
		}
		return false;
	},

	isTsDirty: function() {
		if (!this.savedTs) return false;
		var s = this.savedTs;
		return this.refs.tsFwMode.value !== s.fw_mode
			|| (this.refs.tsPort.value || '').trim() !== s.port
			|| (this.refs.tsRoutes.value || '').trim() !== s.advertise_routes
			|| this.refs.tsExitSwitch.isChecked() !== s.advertise_exit_node
			|| this.refs.tsAccRoutesSwitch.isChecked() !== s.accept_routes
			|| this.refs.tsAccDnsSwitch.isChecked() !== s.accept_dns;
	},

	syncCfDock: function() {
		var dirty = this.isCfDirty();
		if (this.refs.cfDock) {
			this.refs.cfDock.setDirty(dirty, dirty ? '有未保存的 Cloudflare 隧道修改' : 'Cloudflare 配置已同步');
			this.refs.cfDock.setDisabled('reset', !dirty || this.cfSaving);
		}
	},

	syncTsDock: function() {
		var dirty = this.isTsDirty();
		if (this.refs.tsDock) {
			this.refs.tsDock.setDirty(dirty, dirty ? '有未保存的 Tailscale 组网修改' : 'Tailscale 配置已同步');
			this.refs.tsDock.setDisabled('reset', !dirty || this.tsSaving);
		}
	},

	setCfModeUI: function(nextMode, markDirty) {
		this.cfMode = (nextMode === 'token') ? 'token' : 'credentials';
		var isCreds = (this.cfMode === 'credentials');

		this.refs.modeCredsBtn.className = 'n1-seg-btn' + (isCreds ? ' is-active' : '');
		this.refs.modeCredsBtn.setAttribute('aria-pressed', isCreds ? 'true' : 'false');
		this.refs.modeTokenBtn.className = 'n1-seg-btn' + (!isCreds ? ' is-active' : '');
		this.refs.modeTokenBtn.setAttribute('aria-pressed', !isCreds ? 'true' : 'false');

		this.refs.cfIngressCard.hidden = !isCreds;
		this.refs.cfTokenDetails.hidden = !isCreds;
		this.refs.cfTokenPrimaryCard.hidden = isCreds;

		// 将唯一的 secretInput 实例移动到当前可见区块，避免重复 DOM 密码框
		if (isCreds) {
			this.refs.cfTokenSlotDetails.appendChild(this.refs.cfTokenWidget.el);
		}
		else {
			this.refs.cfTokenSlotPrimary.appendChild(this.refs.cfTokenWidget.el);
		}

		this.clearCfErrors();
		if (markDirty !== false)
			this.syncCfDock();
	},

	clearCfErrors: function() {
		if (this.refs.ingErrBanner) {
			this.refs.ingErrBanner.style.display = 'none';
			this.refs.ingErrText.textContent = '';
		}
		if (this.refs.cfTokenErr) {
			this.refs.cfTokenErr.style.display = 'none';
			this.refs.cfTokenErr.textContent = '';
		}
		if (this.refs.cfTokenWidget && this.refs.cfTokenWidget.input)
			this.refs.cfTokenWidget.input.removeAttribute('aria-invalid');
		for (var i = 0; i < this.ingressInputs.length; i++) {
			this.ingressInputs[i].h.removeAttribute('aria-invalid');
			this.ingressInputs[i].s.removeAttribute('aria-invalid');
		}
	},

	applyCfToForm: function(cfState) {
		this.savedCf = {
			mode: cfState.mode,
			protocol: cfState.protocol,
			ingress: cloneIngress(cfState.ingress)
		};
		this.refs.cfProtocol.value = cfState.protocol;
		this.ingressRows = cloneIngress(cfState.ingress);
		this.refs.cfTokenWidget.clear();
		this.setCfModeUI(cfState.mode, false);
		this.renderIngressTable();
		this.syncCfDock();
	},

	applyTsToForm: function(tsState) {
		this.savedTs = {
			fw_mode: tsState.fw_mode,
			port: tsState.port,
			advertise_routes: tsState.advertise_routes,
			advertise_exit_node: tsState.advertise_exit_node,
			accept_routes: tsState.accept_routes,
			accept_dns: tsState.accept_dns
		};
		this.refs.tsFwMode.value = tsState.fw_mode;
		this.refs.tsPort.value = tsState.port;
		this.refs.tsRoutes.value = tsState.advertise_routes;
		this.refs.tsExitSwitch.setChecked(tsState.advertise_exit_node);
		this.refs.tsAccRoutesSwitch.setChecked(tsState.accept_routes);
		this.refs.tsAccDnsSwitch.setChecked(tsState.accept_dns);
		if (this.refs.tsValidator)
			this.refs.tsValidator.clearAll();
		this.syncTsDock();
	},

	populate: function(d, fromCache) {
		if (!d || !d.ok) return;

		var cf = d.cloudflared || {};
		var cfSvc = cf.service || {};
		var ts = d.tailscale || {};
		var tsSvc = ts.service || {};
		var tsSt = ts.status || {};
		var tsUci = ts.uci || {};
		var tsPrefs = ts.prefs || {};

		var bothUp = !!(cfSvc.running && tsSvc.running);
		var anyUp = !!(cfSvc.running || tsSvc.running);
		var ha = parseInt(cf.ha_connections, 10) || 0;
		var ingList = Array.isArray(cf.ingress) ? cf.ingress : [];
		var peers = Array.isArray(tsSt.peers) ? tsSt.peers : [];
		var onlinePeers = peers.filter(function(p) { return !!p.online; }).length;
		var advRoutes = Array.isArray(tsPrefs.advertise_routes) ? tsPrefs.advertise_routes : [];

		if (this.refs.shellHeader) {
			this.refs.shellHeader.setStatus(
				bothUp ? 'ok' : (anyUp ? 'warn' : 'bad'),
				bothUp ? '穿透与组网在线' : (anyUp ? '部分离线' : '服务离线')
			);
			this.refs.shellHeader.setMetaPill(ha + '/4 HA · ' + (tsSt.state || 'Tailscale') + (fromCache ? ' · 缓存' : ''));
		}

		if (this.refs.svcStateBadge) {
			this.refs.svcStateBadge.className = 'n1-badge ' + (bothUp ? 'ok' : (anyUp ? 'warn' : 'bad'));
			this.refs.svcStateBadge.textContent = bothUp ? 'cloudflared & tailscale 均在线' : (anyUp ? '部分服务离线' : '隧道与组网均已停止');
		}

		var cfVerStr = 'v' + String(cf.version || 'unknown').replace(/^v/, '');
		this.refs.cfStrip.update(cfSvc, cfVerStr + ' · ' + ha + '/4 HA · 协议 ' + (cf.protocol || 'http2'));
		this.refs.tsStrip.update(tsSvc, (tsSt.hostname || '—') + ' · ' + ((tsSt.ips && tsSt.ips.length) ? tsSt.ips[0] : '未分配 IP'));

		// KPI 1: Cloudflare HA
		this.refs.kpiCf.setLoading(false);
		this.refs.kpiCf.setValue(ha + ' / 4 HA');
		this.refs.kpiCf.setBadge(
			cfSvc.running ? (ha >= 4 ? '全高可用' : '部分连接') : '已停止',
			cfSvc.running ? (ha >= 4 ? 'ok' : 'warn') : 'bad'
		);
		this.refs.kpiCf.setMeta(
			'cloudflared ' + cfVerStr + ' · 协议 ' + (cf.protocol || 'http2'),
			cf.config_updated_at ? ('配置更新 ' + cf.config_updated_at) : '隧道私钥仅本机保留'
		);

		// KPI 2: Ingress 映射数
		this.refs.kpiIng.setLoading(false);
		this.refs.kpiIng.setValue(cf.mode === 'token' ? '远程托管' : (ingList.length + ' 条映射'));
		this.refs.kpiIng.setBadge(cf.mode === 'token' ? 'Token 模式' : '本地凭据', 'info');
		this.refs.kpiIng.setMeta(
			cf.credentials_configured ? '本地凭据 config.yml 已就绪' : '本地凭据未配置',
			'保存自动保留 metrics:20241 与 404 兜底'
		);

		// KPI 3: Tailscale 节点数
		this.refs.kpiTs.setLoading(false);
		this.refs.kpiTs.setValue(peers.length + ' 个节点');
		this.refs.kpiTs.setBadge(
			tsSvc.running ? (tsSt.state || 'Running') : '已停止',
			(tsSvc.running && tsSt.state === 'Running') ? 'ok' : 'warn'
		);
		this.refs.kpiTs.setMeta(
			'在线 ' + onlinePeers + ' 台 · 本机 ' + (tsSt.hostname || '—'),
			'IP ' + ((tsSt.ips && tsSt.ips.length) ? tsSt.ips.join(', ') : '—')
		);

		// KPI 4: 组网路由策略
		this.refs.kpiRt.setLoading(false);
		this.refs.kpiRt.setValue('UDP :' + (tsUci.port || 41641));
		this.refs.kpiRt.setBadge(tsUci.fw_mode || 'nftables', 'info');
		this.refs.kpiRt.setMeta(
			'Exit Node：' + (tsPrefs.advertise_exit_node ? '已广播' : '未开启') + ' · MagicDNS：' + (tsPrefs.accept_dns ? '开' : '关'),
			advRoutes.length ? ('广播子网：' + advRoutes.join(', ')) : '未广播内网子网'
		);

		// 子标签实时角标
		if (this.refs.subTabs) {
			this.refs.subTabs.setBadge('cloudflare', ha + '/4 HA', cfSvc.running ? (ha >= 4 ? 'ok' : 'warn') : 'bad');
			this.refs.subTabs.setBadge('tailscale', onlinePeers + '/' + peers.length + ' 在线', tsSvc.running ? 'info' : 'warn');
		}

		// Cloudflare 状态徽章
		this.cfTokenConfigured = !!cf.token_configured;
		this.refs.cfBadge.className = cfSvc.running ? 'n1-badge ok' : 'n1-badge bad';
		this.refs.cfBadge.textContent = cfSvc.running ? '在线' : '离线';
		this.refs.cfCredsBadge.className = cf.credentials_configured ? 'n1-badge ok' : 'n1-badge warn';
		this.refs.cfCredsBadge.textContent = cf.credentials_configured ? '本地凭据已就绪' : '本地凭据未配置';
		this.refs.cfTokBadge.className = cf.token_configured ? 'n1-badge ok' : 'n1-badge';
		this.refs.cfTokBadge.textContent = cf.token_configured ? 'Token 已配置' : 'Token 未配置';

		// 修复 P2 #15：仅在 token_configured 为 true 时传递 updatedAt
		this.refs.cfTokenWidget.setStatus(!!cf.token_configured, cf.token_configured ? (cf.token_updated_at || '') : '');

		// 未脏时回填 CF 表单
		var nextCf = this.normalizeCfState(cf);
		if (!this.savedCf || !this.isCfDirty()) {
			this.applyCfToForm(nextCf);
		}

		// Tailscale 状态徽章与表单
		this.refs.tsBadge.className = (tsSvc.running && tsSt.state === 'Running') ? 'n1-badge ok' : 'n1-badge warn';
		this.refs.tsBadge.textContent = tsSvc.running ? ('在线 · ' + (tsSt.state || 'Running')) : '离线';

		var nextTs = this.normalizeTsState(ts);
		if (!this.savedTs || !this.isTsDirty()) {
			this.applyTsToForm(nextTs);
		}

		// Peer 列表
		this.allPeers = peers;
		this.refs.peerCountBadge.textContent = '在线 ' + onlinePeers + ' / 共 ' + peers.length;
		this.renderPeers();
	},

	renderIngressTable: function() {
		var self = this;
		clearNode(this.refs.ingTbody);
		this.ingressInputs = [];

		if (!this.ingressRows.length) {
			this.refs.ingTbody.appendChild(E('tr', {}, [
				E('td', { 'colspan': '3' }, [
					api.emptyState({
						icon: 'cloud',
						title: '暂无 Ingress 域名映射',
						desc: '添加公网域名与本地服务的映射关系；保存时会自动保留 metrics: 127.0.0.1:20241 与末尾 http_status:404 兜底规则。',
						action: E('button', {
							'type': 'button',
							'class': 'n1-btn is-sm',
							'click': function() {
								self.ingressRows.push({ hostname: '', service: 'http://127.0.0.1:' });
								self.renderIngressTable();
								self.syncCfDock();
							}
						}, [ api.icon('plus', 14), E('span', {}, '添加第一条映射') ])
					})
				])
			]));
			return;
		}

		this.ingressRows.forEach(function(row, idx) {
			var hInput = E('input', {
				'type': 'text',
				'class': 'n1-input is-mono',
				'aria-label': '第 ' + (idx + 1) + ' 条公网域名',
				'placeholder': 'app.example.com',
				'value': row.hostname,
				'spellcheck': 'false',
				'input': function(ev) {
					row.hostname = ev.target.value;
					hInput.removeAttribute('aria-invalid');
					self.syncCfDock();
				}
			});
			var sInput = E('input', {
				'type': 'text',
				'class': 'n1-input is-mono',
				'aria-label': '第 ' + (idx + 1) + ' 条目标服务地址',
				'placeholder': 'http://127.0.0.1:3425',
				'value': row.service,
				'spellcheck': 'false',
				'input': function(ev) {
					row.service = ev.target.value;
					sInput.removeAttribute('aria-invalid');
					self.syncCfDock();
				}
			});

			self.ingressInputs.push({ h: hInput, s: sInput });

			self.refs.ingTbody.appendChild(E('tr', {}, [
				E('td', { 'data-label': '公网域名' }, hInput),
				E('td', { 'data-label': '目标服务' }, sInput),
				E('td', { 'data-label': '操作' }, E('button', {
					'type': 'button',
					'class': 'n1-btn is-sm is-danger-outline',
					'aria-label': '删除第 ' + (idx + 1) + ' 条映射',
					'click': function() {
						self.ingressRows.splice(idx, 1);
						self.renderIngressTable();
						self.clearCfErrors();
						self.syncCfDock();
					}
				}, [ api.icon('trash', 13), E('span', {}, '删除') ]))
			]));
		});
	},

	validateCfForm: function() {
		this.clearCfErrors();

		var tokVal = this.refs.cfTokenWidget.getValue();
		if (tokVal && /\s/.test(tokVal)) {
			this.refs.cfTokenWidget.input.setAttribute('aria-invalid', 'true');
			this.refs.cfTokenErr.textContent = 'Tunnel Token 不能包含空格、制表符或换行符';
			this.refs.cfTokenErr.style.display = '';
			if (this.cfMode === 'credentials') this.refs.cfTokenDetails.open = true;
			this.refs.cfTokenWidget.input.focus();
			return { ok: false };
		}

		if (this.cfMode === 'token') {
			if (!tokVal && !this.cfTokenConfigured) {
				this.refs.cfTokenWidget.input.setAttribute('aria-invalid', 'true');
				this.refs.cfTokenErr.textContent = 'Token 模式下尚未配置凭据，请粘贴有效的 Tunnel Token';
				this.refs.cfTokenErr.style.display = '';
				this.refs.cfTokenWidget.input.focus();
				return { ok: false };
			}
			return { ok: true, ingress: null };
		}

		// credentials 模式：严格校验每一条 Ingress 映射
		var cleaned = [];
		var seenHosts = {};
		var firstBad = null;
		var firstErr = '';

		for (var i = 0; i < this.ingressRows.length; i++) {
			var h = (this.ingressRows[i].hostname || '').trim();
			var s = (this.ingressRows[i].service || '').trim();
			var inp = this.ingressInputs[i];

			if (!h && !s) continue;

			if (!h) {
				if (inp) inp.h.setAttribute('aria-invalid', 'true');
				if (!firstBad) { firstBad = inp && inp.h; firstErr = '第 ' + (i + 1) + ' 行公网域名不能为空'; }
				continue;
			}
			if (!HOSTNAME_RE.test(h)) {
				if (inp) inp.h.setAttribute('aria-invalid', 'true');
				if (!firstBad) { firstBad = inp && inp.h; firstErr = '第 ' + (i + 1) + ' 行公网域名格式无效：' + h; }
			}
			var lower = h.toLowerCase();
			if (seenHosts[lower]) {
				if (inp) inp.h.setAttribute('aria-invalid', 'true');
				if (!firstBad) { firstBad = inp && inp.h; firstErr = '第 ' + (i + 1) + ' 行存在重复的公网域名：' + h; }
			}
			seenHosts[lower] = true;

			if (!s) {
				if (inp) inp.s.setAttribute('aria-invalid', 'true');
				if (!firstBad) { firstBad = inp && inp.s; firstErr = '第 ' + (i + 1) + ' 行目标服务地址不能为空'; }
			}
			else if (!SERVICE_RE.test(s)) {
				if (inp) inp.s.setAttribute('aria-invalid', 'true');
				if (!firstBad) { firstBad = inp && inp.s; firstErr = '第 ' + (i + 1) + ' 行目标服务 URL 无效（需如 http://127.0.0.1:3425）：' + s; }
			}

			cleaned.push({ hostname: h, service: s });
		}

		if (firstBad || firstErr) {
			this.refs.ingErrText.textContent = firstErr;
			this.refs.ingErrBanner.style.display = '';
			if (firstBad && typeof firstBad.focus === 'function')
				firstBad.focus();
			return { ok: false };
		}

		return { ok: true, ingress: cleaned };
	},

	handleSaveCf: function() {
		var self = this;
		if (this.cfSaving) return;

		var check = this.validateCfForm();
		if (!check.ok) return;

		var payload = {
			mode: this.cfMode,
			protocol: this.refs.cfProtocol.value,
			tunnel_token: this.refs.cfTokenWidget.getValue()
		};
		if (this.cfMode === 'credentials') {
			payload.ingress = check.ingress;
		}

		var desc = (this.cfMode === 'credentials')
			? '保存前将执行 cloudflared tunnel ingress validate 校验映射规则，完整保留 metrics: 127.0.0.1:20241 与顶层凭据，随后平滑重启；失败自动回滚。'
			: '将以 Token 模式保存运行参数并平滑重启 cloudflared，本地 config.yml 不会被覆盖；失败自动回滚。';

		api.confirm({
			title: '保存 Cloudflare Tunnel 配置？',
			body: desc,
			confirmLabel: '预检并保存',
			variant: 'primary',
			onConfirm: function() {
				self.cfSaving = true;
				self.refs.cfDock.setBusy('save', true, '正在预检并重启…');
				self.refs.cfDock.setDisabled('reset', true);

				api.callJson('tunnel-save-cf', payload).then(function(res) {
					self.cfSaving = false;
					self.refs.cfDock.setBusy('save', false);
					if (res && res.ok) {
						self.refs.cfTokenWidget.clear();
						self.savedCf = {
							mode: payload.mode,
							protocol: payload.protocol,
							ingress: payload.ingress ? cloneIngress(payload.ingress) : cloneIngress(self.ingressRows)
						};
						self.syncCfDock();
						api.toast(res.message || 'Cloudflare Tunnel 配置已生效', 'ok');
						return self.reloadData(false);
					}
					self.syncCfDock();
					api.toast((res && res.message) || '预检未通过，请检查域名与服务地址', 'danger');
				}).catch(function() {
					self.cfSaving = false;
					self.refs.cfDock.setBusy('save', false);
					self.syncCfDock();
					api.toast('保存 Cloudflare 配置请求异常，请重试', 'danger');
				});
			}
		});
	},

	handleResetCf: function() {
		if (!this.savedCf) return;
		this.applyCfToForm(this.savedCf);
		api.toast('已复位未保存的 Cloudflare 配置修改', 'info');
	},

	handleSaveTs: function() {
		var self = this;
		if (this.tsSaving) return;
		if (!this.refs.tsValidator.validateAll()) return;

		var port = parseStrictPort(this.refs.tsPort.value);
		var routesList = api.splitLines(this.refs.tsRoutes.value);

		var payload = {
			fw_mode: this.refs.tsFwMode.value,
			port: port,
			advertise_exit_node: this.refs.tsExitSwitch.isChecked(),
			advertise_routes: routesList,
			accept_routes: this.refs.tsAccRoutesSwitch.isChecked(),
			accept_dns: this.refs.tsAccDnsSwitch.isChecked()
		};

		api.confirm({
			title: '保存 Tailscale 组网配置？',
			body: '修改 fw_mode 或 UDP 端口会更新 UCI 并平滑重启 tailscale；其余路由广播、Exit Node 与 MagicDNS 选项即时生效。',
			confirmLabel: '保存配置',
			variant: 'primary',
			onConfirm: function() {
				self.tsSaving = true;
				self.refs.tsDock.setBusy('save', true, '正在应用配置…');
				self.refs.tsDock.setDisabled('reset', true);

				api.callJson('tunnel-save-tailscale', payload).then(function(res) {
					self.tsSaving = false;
					self.refs.tsDock.setBusy('save', false);
					if (res && res.ok) {
						self.savedTs = {
							fw_mode: payload.fw_mode,
							port: String(payload.port),
							advertise_routes: routesList.join(', '),
							advertise_exit_node: payload.advertise_exit_node,
							accept_routes: payload.accept_routes,
							accept_dns: payload.accept_dns
						};
						self.syncTsDock();
						api.toast(res.message || 'Tailscale 配置已生效', 'ok');
						return self.reloadData(false);
					}
					self.syncTsDock();
					api.toast((res && res.message) || '保存失败，请检查网段或端口格式', 'danger');
				}).catch(function() {
					self.tsSaving = false;
					self.refs.tsDock.setBusy('save', false);
					self.syncTsDock();
					api.toast('保存 Tailscale 配置请求异常，请重试', 'danger');
				});
			}
		});
	},

	handleResetTs: function() {
		if (!this.savedTs) return;
		this.applyTsToForm(this.savedTs);
		api.toast('已复位未保存的 Tailscale 配置修改', 'info');
	},

	renderPeers: function() {
		var self = this;
		clearNode(this.refs.peersTbody);
		var peers = Array.isArray(this.allPeers) ? this.allPeers : [];

		if (!peers.length) {
			this.refs.peersTbody.appendChild(E('tr', {}, [
				E('td', { 'colspan': '4' }, [
					api.emptyState({
						icon: 'network',
						title: '暂无同网段 Peer 节点',
						desc: '确认 Tailscale 已登录且处于 Running 状态后，点击顶栏刷新即可显示对端节点。'
					})
				])
			]));
			return;
		}

		var q = (this.peerQuery || '').trim().toLowerCase();
		var filtered = peers.filter(function(p) {
			if (self.peerOnlyOnline && !p.online) return false;
			if (!q) return true;
			var hay = [ p.host || '', (p.ips || []).join(' '), p.os || '' ].join(' ').toLowerCase();
			return hay.indexOf(q) !== -1;
		});

		if (!filtered.length) {
			this.refs.peersTbody.appendChild(E('tr', {}, [
				E('td', { 'colspan': '4' }, [
					api.emptyState({
						icon: 'search',
						title: '没有匹配的 Peer 节点',
						desc: '尝试清空搜索关键字或关闭「仅看在线」筛选条件。',
						action: E('button', {
							'type': 'button',
							'class': 'n1-btn is-sm',
							'click': function() {
								self.peerQuery = '';
								self.peerOnlyOnline = false;
								self.refs.peerSearch.value = '';
								self.refs.peerOnlineBtn.className = 'n1-seg-btn';
								self.refs.peerOnlineBtn.setAttribute('aria-pressed', 'false');
								self.renderPeers();
							}
						}, '重置筛选')
					})
				])
			]));
			return;
		}

		filtered.forEach(function(p) {
			self.refs.peersTbody.appendChild(E('tr', {}, [
				E('td', { 'data-label': '主机名', 'style': 'font-weight:600' }, p.host || '—'),
				E('td', { 'data-label': 'Tailscale IP', 'class': 'n1-mono' }, (p.ips || []).join(', ') || '—'),
				E('td', { 'data-label': '系统', 'class': 'n1-muted' }, p.os || '—'),
				E('td', { 'data-label': '状态' }, E('span', {
					'class': p.online ? 'n1-badge ok' : 'n1-badge'
				}, p.online ? '在线' : '离线'))
			]));
		});
	},

	render: function() {
		var self = this;
		this.data = null;
		this.refs = {};
		this.guard = api.createRequestGuard();
		this.cfMode = 'credentials';
		this.cfTokenConfigured = false;
		this.ingressRows = [];
		this.ingressInputs = [];
		this.savedCf = null;
		this.savedTs = null;
		this.cfSaving = false;
		this.tsSaving = false;
		this.allPeers = [];
		this.peerQuery = '';
		this.peerOnlyOnline = false;

		var ids = {
			cfProto: api.uid('tn-cfproto'),
			cfTok: api.uid('tn-cftok'),
			tsFw: api.uid('tn-tsfw'),
			tsPort: api.uid('tn-tsport'),
			tsRoutes: api.uid('tn-tsroutes'),
			peerSearch: api.uid('tn-peer-q')
		};

		// 1. 顶栏（单一刷新入口）
		this.refs.shellHeader = api.renderShellHeader('tunnel', {
			statusLevel: 'ok',
			statusText: '检测中',
			metaPillText: 'Tunnel & Mesh',
			refreshText: '刷新',
			refreshLabel: '刷新隧道与组网状态',
			onRefresh: function() { self.reloadData(true); }
		});

		// 2. 紧凑副标题栏（消除旧版只保存 CF 忽略 Tailscale 的顶部按钮）
		this.refs.svcStateBadge = E('span', { 'class': 'n1-badge' }, '检测中…');
		var actionBar = E('div', { 'class': 'n1-actionbar' }, [
			E('div', { 'class': 'n1-subtitle-wrap' }, [
				E('p', { 'class': 'n1-subtitle' }, '分面板独立维护 Cloudflare Tunnel 公网穿透与 Tailscale 私有远程组网策略，所有密钥仅保留在路由器本地'),
				this.refs.svcStateBadge
			])
		]);

		// 3. 并排双服务控制条（cloudflared + tailscale，核心端口已过滤高位随机端口）
		this.refs.cfStrip = api.createServiceStrip('cloudflared', {
			single: false,
			onChanged: function() { self.reloadData(false); }
		});
		this.refs.tsStrip = api.createServiceStrip('tailscale', {
			single: false,
			onChanged: function() { self.reloadData(false); }
		});
		var svcStrips = E('div', { 'class': 'n1-svc-strip-grid' }, [
			this.refs.cfStrip.el,
			this.refs.tsStrip.el
		]);

		// 4. 4 列紧凑 KPI 卡片（初始骨架态）
		this.refs.kpiCf = api.createKpiCard({ title: 'Cloudflare HA', icon: 'svc-cloud', compact: true, loading: true });
		this.refs.kpiIng = api.createKpiCard({ title: 'Ingress 映射', icon: 'dns', compact: true, loading: true });
		this.refs.kpiTs = api.createKpiCard({ title: 'Tailscale 节点', icon: 'svc-mesh', compact: true, loading: true });
		this.refs.kpiRt = api.createKpiCard({ title: '组网路由策略', icon: 'shield', compact: true, loading: true });

		var kpiGrid = E('section', { 'class': 'n1-kpi-grid cols-4', 'aria-label': '隧道与组网核心指标' }, [
			this.refs.kpiCf.el,
			this.refs.kpiIng.el,
			this.refs.kpiTs.el,
			this.refs.kpiRt.el
		]);

		// ===== Sub-tab 1: Cloudflare Tunnel (#cloudflare) =====
		this.refs.cfBadge = E('span', { 'class': 'n1-badge' }, '—');
		this.refs.cfCredsBadge = E('span', { 'class': 'n1-badge' }, '—');
		this.refs.cfTokBadge = E('span', { 'class': 'n1-badge' }, '—');

		this.refs.modeCredsBtn = E('button', {
			'type': 'button',
			'class': 'n1-seg-btn is-active',
			'aria-pressed': 'true',
			'click': function() { self.setCfModeUI('credentials', true); }
		}, '本地凭据 config.yml');

		this.refs.modeTokenBtn = E('button', {
			'type': 'button',
			'class': 'n1-seg-btn',
			'aria-pressed': 'false',
			'click': function() { self.setCfModeUI('token', true); }
		}, 'Tunnel Token');

		this.refs.cfProtocol = E('select', {
			'id': ids.cfProto,
			'class': 'n1-select',
			'change': function() { self.syncCfDock(); }
		}, [
			E('option', { 'value': 'http2' }, 'http2（稳定推荐）'),
			E('option', { 'value': 'quic' }, 'quic（UDP 低延迟）'),
			E('option', { 'value': 'auto' }, 'auto（自动协商）')
		]);

		var cfBaseCard = E('section', { 'class': 'n1-card', 'aria-label': 'Cloudflare Tunnel 运行模式与协议' }, [
			E('div', { 'class': 'n1-card-head' }, [
				E('h3', { 'class': 'n1-card-title' }, [ api.icon('svc-cloud', 16), E('span', {}, 'Cloudflare Tunnel 运行模式') ]),
				E('div', { 'class': 'n1-inline-row' }, [
					this.refs.cfBadge,
					this.refs.cfCredsBadge,
					this.refs.cfTokBadge
				])
			]),
			E('div', { 'class': 'n1-card-body' }, [
				E('p', { 'class': 'n1-card-desc' }, '在本地凭据（config.yml）与 Tunnel Token 两种模式间切换；tunnel UUID 与密钥文件绝不回显给浏览器。'),
				E('div', { 'class': 'n1-form-grid-2' }, [
					api.formRow({
						label: '运行模式',
						control: E('div', { 'class': 'n1-pill-list', 'role': 'group', 'aria-label': 'Cloudflare Tunnel 运行模式' }, [
							this.refs.modeCredsBtn,
							this.refs.modeTokenBtn
						]),
						hint: '本地凭据模式在下方维护域名映射；Token 模式在 Cloudflare 控制台远程托管路由。'
					}),
					api.formRow({
						label: '传输协议（protocol）',
						forId: ids.cfProto,
						control: this.refs.cfProtocol,
						hint: '家庭宽带若 UDP 限速或丢包建议固定 http2。'
					})
				])
			])
		]);

		// Ingress 映射表卡片（仅 credentials 模式展示）
		this.refs.ingErrText = E('span', {}, '');
		this.refs.ingErrBanner = E('div', { 'class': 'n1-alert bad', 'style': 'display:none;margin-bottom:0', 'role': 'alert' }, [
			api.icon('error', 16),
			this.refs.ingErrText
		]);
		this.refs.ingTbody = E('tbody', {}, api.skeletonRows(3, 2));

		this.refs.cfIngressCard = E('section', { 'class': 'n1-card', 'aria-label': 'Ingress 域名映射规则' }, [
			E('div', { 'class': 'n1-card-head' }, [
				E('h3', { 'class': 'n1-card-title' }, [ api.icon('dns', 16), E('span', {}, 'Ingress 域名映射表') ]),
				E('button', {
					'type': 'button',
					'class': 'n1-btn is-sm',
					'click': function() {
						self.ingressRows.push({ hostname: '', service: 'http://127.0.0.1:' });
						self.renderIngressTable();
						self.syncCfDock();
					}
				}, [ api.icon('plus', 13), E('span', {}, '添加映射') ])
			]),
			E('div', { 'class': 'n1-card-body' }, [
				E('p', { 'class': 'n1-card-desc' }, '保存前会执行 cloudflared ingress validate 严格预检，完整保留顶层 metrics: 127.0.0.1:20241 与末尾 http_status:404 兜底。'),
				this.refs.ingErrBanner,
				E('div', { 'class': 'n1-table-wrap' }, [
					E('table', { 'class': 'n1-table is-card-mobile' }, [
						E('thead', {}, [
							E('tr', {}, [
								E('th', { 'style': 'width:44%' }, '公网域名（hostname）'),
								E('th', { 'style': 'width:44%' }, '目标服务（service）'),
								E('th', { 'style': 'width:12%' }, '操作')
							])
						]),
						this.refs.ingTbody
					])
				])
			])
		]);

		// 单一 secretInput 实例（内置 <form autocomplete="off">，消除 Chromium verbose 告警）
		this.refs.cfTokenWidget = api.secretInput({
			id: ids.cfTok,
			name: 'cf_tunnel_token',
			label: 'Tunnel Token',
			placeholder: '粘贴新 Tunnel Token（留空保持原值）'
		});
		this.refs.cfTokenErr = E('div', { 'class': 'n1-field-error', 'style': 'display:none' }, '');
		this.refs.cfTokenWidget.input.addEventListener('input', function() {
			self.refs.cfTokenWidget.input.removeAttribute('aria-invalid');
			self.refs.cfTokenErr.style.display = 'none';
			self.refs.cfTokenErr.textContent = '';
			self.syncCfDock();
		});

		this.refs.cfTokenSlotDetails = E('div', {});
		this.refs.cfTokenSlotPrimary = E('div', {});

		// credentials 模式下将 Token 收纳到折叠区
		this.refs.cfTokenDetails = E('details', { 'class': 'n1-details' }, [
			E('summary', {}, [
				E('span', { 'class': 'n1-inline-row' }, [
					api.icon('key', 15),
					E('span', {}, '备用凭据：Tunnel Token（当前为本地凭据模式，无需填写）')
				]),
				E('span', { 'class': 'n1-details-chevron', 'aria-hidden': 'true' }, [ api.icon('chevron-right', 15) ])
			]),
			E('div', { 'class': 'n1-details-body' }, [
				E('p', { 'class': 'n1-muted' }, '如需预先写入或更新 .tunnel-token（600 权限）以便日后切换至 Token 模式，可在此填入。'),
				this.refs.cfTokenSlotDetails
			])
		]);

		// token 模式下主展示 Token 卡片 + 远程托管提示
		this.refs.cfTokenPrimaryCard = E('section', { 'class': 'n1-card', 'hidden': '', 'aria-label': 'Tunnel Token 凭据' }, [
			E('div', { 'class': 'n1-card-head' }, [
				E('h3', { 'class': 'n1-card-title' }, [ api.icon('key', 16), E('span', {}, 'Tunnel Token 凭据（.tunnel-token）') ])
			]),
			E('div', { 'class': 'n1-card-body' }, [
				E('div', { 'class': 'n1-alert info', 'style': 'margin-bottom:0' }, [
					api.icon('info', 16),
					E('span', {}, 'Tunnel Token 模式下，所有公网域名与本地服务的 Ingress 路由均在 Cloudflare Zero Trust 控制台远程托管；本地 config.yml 不会被修改。')
				]),
				this.refs.cfTokenSlotPrimary
			])
		]);

		// 默认将 secretInput 放入折叠槽，并把错误提示挂在 widget 内（随 widget 一起移动）
		this.refs.cfTokenWidget.el.appendChild(this.refs.cfTokenErr);
		this.refs.cfTokenSlotDetails.appendChild(this.refs.cfTokenWidget.el);

		this.refs.cfDock = api.createActionDock({
			dirtyText: 'Cloudflare 配置已同步',
			visible: true,
			ariaLabel: 'Cloudflare Tunnel 保存栏',
			actions: [
				{
					id: 'reset',
					label: '复位修改',
					variant: 'default',
					icon: 'restart',
					onClick: function() { self.handleResetCf(); }
				},
				{
					id: 'save',
					label: '保存 Cloudflare 配置',
					variant: 'primary',
					icon: 'save',
					onClick: function() { self.handleSaveCf(); }
				}
			]
		});
		this.refs.cfDock.setDisabled('reset', true);

		var panelCf = E('div', {}, [
			cfBaseCard,
			this.refs.cfIngressCard,
			this.refs.cfTokenDetails,
			this.refs.cfTokenPrimaryCard,
			this.refs.cfDock.el
		]);

		// ===== Sub-tab 2: Tailscale 远程组网 (#tailscale) =====
		this.refs.tsBadge = E('span', { 'class': 'n1-badge' }, '—');
		this.refs.tsFwMode = E('select', {
			'id': ids.tsFw,
			'class': 'n1-select',
			'change': function() { self.syncTsDock(); }
		}, [
			E('option', { 'value': 'nftables' }, 'nftables（OpenWrt 25.12 推荐）'),
			E('option', { 'value': 'iptables' }, 'iptables')
		]);
		this.refs.tsPort = E('input', {
			'id': ids.tsPort,
			'type': 'number',
			'class': 'n1-input is-mono',
			'min': '1',
			'max': '65535',
			'placeholder': '41641'
		});
		this.refs.tsRoutes = E('input', {
			'id': ids.tsRoutes,
			'type': 'text',
			'class': 'n1-input is-mono',
			'placeholder': '192.168.5.0/24（多条用逗号分隔，留空不广播）',
			'spellcheck': 'false'
		});

		this.refs.tsExitSwitch = api.makePillSwitch({
			initial: false,
			kindClass: 'is-proxy',
			onLabel: '已广播',
			offLabel: '关闭',
			ariaLabel: '允许作为出口节点 Exit Node',
			onToggle: function(next, setState) { setState(next); self.syncTsDock(); }
		});
		this.refs.tsAccRoutesSwitch = api.makePillSwitch({
			initial: false,
			kindClass: 'is-proxy',
			onLabel: '已接受',
			offLabel: '关闭',
			ariaLabel: '接受对端广播路由 Accept Routes',
			onToggle: function(next, setState) { setState(next); self.syncTsDock(); }
		});
		this.refs.tsAccDnsSwitch = api.makePillSwitch({
			initial: false,
			kindClass: 'is-auto',
			onLabel: '已启用',
			offLabel: '关闭',
			ariaLabel: '启用 Tailscale MagicDNS',
			onToggle: function(next, setState) { setState(next); self.syncTsDock(); }
		});

		[ this.refs.tsPort, this.refs.tsRoutes ].forEach(function(inp) {
			inp.addEventListener('input', function() { self.syncTsDock(); });
		});

		var tsRoutesField = api.formRow({
			label: '广播内网子网（Advertise Routes）',
			forId: ids.tsRoutes,
			control: this.refs.tsRoutes,
			hint: '支持 IPv4/IPv6 CIDR（如 192.168.5.0/24），多条以逗号分隔，留空则不广播子网。'
		});
		tsRoutesField.style.gridColumn = '1 / -1';

		var tsSwitchesRow = api.formRow({
			label: '组网路由与 DNS 策略',
			control: E('div', { 'class': 'n1-grid-3' }, [
				E('div', { 'class': 'n1-subcard' }, [
					E('div', { 'class': 'n1-subcard-head' }, [
						E('span', { 'class': 'n1-subcard-title' }, 'Exit Node'),
						this.refs.tsExitSwitch.el
					]),
					E('span', { 'class': 'n1-muted' }, '允许其他设备通过 N1 旁路由出口上网')
				]),
				E('div', { 'class': 'n1-subcard' }, [
					E('div', { 'class': 'n1-subcard-head' }, [
						E('span', { 'class': 'n1-subcard-title' }, 'Accept Routes'),
						this.refs.tsAccRoutesSwitch.el
					]),
					E('span', { 'class': 'n1-muted' }, '接受其他 Tailscale 节点广播的远端子网')
				]),
				E('div', { 'class': 'n1-subcard' }, [
					E('div', { 'class': 'n1-subcard-head' }, [
						E('span', { 'class': 'n1-subcard-title' }, 'Accept DNS'),
						this.refs.tsAccDnsSwitch.el
					]),
					E('span', { 'class': 'n1-muted' }, '接管 MagicDNS（旁路由常驻 mosdns 建议关闭）')
				])
			])
		});
		tsSwitchesRow.style.gridColumn = '1 / -1';

		var tsConfigCard = E('section', { 'class': 'n1-card', 'aria-label': 'Tailscale 参数配置' }, [
			E('div', { 'class': 'n1-card-head' }, [
				E('h3', { 'class': 'n1-card-title' }, [ api.icon('svc-mesh', 16), E('span', {}, 'Tailscale 路由与 UCI 参数') ]),
				this.refs.tsBadge
			]),
			E('div', { 'class': 'n1-card-body' }, [
				E('p', { 'class': 'n1-card-desc' }, '配置防火墙后端、UDP 监听端口、子网广播、Exit Node 与 MagicDNS。'),
				E('div', { 'class': 'n1-form-grid-2' }, [
					api.formRow({
						label: '防火墙后端（fw_mode）',
						forId: ids.tsFw,
						control: this.refs.tsFwMode
					}),
					api.formRow({
						label: 'UDP 监听端口',
						forId: ids.tsPort,
						control: this.refs.tsPort,
						hint: '范围 1–65535，默认 41641。'
					}),
					tsRoutesField,
					tsSwitchesRow
				])
			])
		]);

		this.refs.tsValidator = api.createFieldValidator([
			{
				el: this.refs.tsPort,
				validate: function(v) {
					if (parseStrictPort(v) === null) return 'UDP 监听端口必须为 1–65535 之间的整数';
					return null;
				}
			},
			{
				el: this.refs.tsRoutes,
				validate: function(v) {
					if (!v) return null;
					var list = api.splitLines(v);
					for (var i = 0; i < list.length; i++) {
						if (!isValidCidr(list[i]))
							return '无效 CIDR 网段：' + list[i] + '（示例：192.168.5.0/24，八位组 0–255、掩码 0–32）';
					}
					return null;
				}
			}
		]);

		this.refs.tsDock = api.createActionDock({
			dirtyText: 'Tailscale 配置已同步',
			visible: false,
			ariaLabel: 'Tailscale 配置保存栏',
			actions: [
				{
					id: 'reset',
					label: '复位修改',
					variant: 'default',
					icon: 'restart',
					onClick: function() { self.handleResetTs(); }
				},
				{
					id: 'save',
					label: '保存 Tailscale 配置',
					variant: 'primary',
					icon: 'save',
					onClick: function() { self.handleSaveTs(); }
				}
			]
		});
		this.refs.tsDock.setDisabled('reset', true);

		// Peer 节点卡片（搜索 + 仅看在线筛选 + 移动端卡片化）
		this.refs.peerCountBadge = E('span', { 'class': 'n1-badge info' }, '检测中');
		this.refs.peerSearch = E('input', {
			'id': ids.peerSearch,
			'type': 'search',
			'class': 'n1-input',
			'placeholder': '按主机名、Tailscale IP 或系统搜索…',
			'aria-label': '搜索 Tailscale Peer 节点',
			'input': function(ev) {
				self.peerQuery = ev.target.value || '';
				self.renderPeers();
			}
		});
		this.refs.peerOnlineBtn = E('button', {
			'type': 'button',
			'class': 'n1-seg-btn',
			'aria-pressed': 'false',
			'click': function() {
				self.peerOnlyOnline = !self.peerOnlyOnline;
				self.refs.peerOnlineBtn.className = 'n1-seg-btn' + (self.peerOnlyOnline ? ' is-active' : '');
				self.refs.peerOnlineBtn.setAttribute('aria-pressed', self.peerOnlyOnline ? 'true' : 'false');
				self.renderPeers();
			}
		}, '仅看在线');

		this.refs.peersTbody = E('tbody', {}, api.skeletonRows(4, 3));

		var peersCard = E('section', { 'class': 'n1-card', 'aria-label': '同网段 Peer 节点' }, [
			E('div', { 'class': 'n1-card-head' }, [
				E('h3', { 'class': 'n1-card-title' }, [ api.icon('network', 16), E('span', {}, '同网段 Peer 节点') ]),
				E('div', { 'class': 'n1-inline-row' }, [
					E('span', { 'class': 'n1-muted' }, '已隐藏节点公钥与公网 Endpoint'),
					this.refs.peerCountBadge
				])
			]),
			E('div', { 'class': 'n1-card-body' }, [
				E('div', { 'class': 'n1-dev-toolbar' }, [
					E('div', { 'class': 'n1-dev-search' }, [
						api.icon('search', 15),
						this.refs.peerSearch
					]),
					E('div', { 'class': 'n1-pill-list' }, [ this.refs.peerOnlineBtn ])
				]),
				E('div', { 'class': 'n1-table-wrap' }, [
					E('table', { 'class': 'n1-table is-card-mobile' }, [
						E('thead', {}, [
							E('tr', {}, [
								E('th', {}, '主机名'),
								E('th', {}, 'Tailscale IP'),
								E('th', {}, '系统'),
								E('th', {}, '状态')
							])
						]),
						this.refs.peersTbody
					])
				])
			])
		]);

		var panelTs = E('div', {}, [ tsConfigCard, peersCard, this.refs.tsDock.el ]);

		// 5. 框线胶囊子标签
		this.refs.subTabs = api.createSubTabs([
			{ id: 'cloudflare', label: 'Cloudflare Tunnel', panel: panelCf },
			{ id: 'tailscale',  label: 'Tailscale 远程组网', panel: panelTs }
		], {
			initial: 'cloudflare',
			hashSync: true,
			ariaLabel: '隧道与组网子模块',
			onChange: function(tabId) {
				self.refs.cfDock.setVisible(tabId === 'cloudflare');
				self.refs.tsDock.setVisible(tabId === 'tailscale');
			}
		});

		var node = E('div', { 'class': 'cbi-map n1-shell has-action-dock' }, [
			api.ensureCss(),
			this.refs.shellHeader.el,
			E('div', { 'class': 'n1-container' }, [
				actionBar,
				svcStrips,
				kpiGrid,
				this.refs.subTabs.el,
				panelCf,
				panelTs
			])
		]);
		this.refs.root = node;

		var initTab = this.refs.subTabs.getActive();
		this.refs.cfDock.setVisible(initTab === 'cloudflare');
		this.refs.tsDock.setVisible(initTab === 'tailscale');

		// 30s 会话缓存瞬时回显 + 后台静默刷新
		var cached = api.cacheGet(CACHE_KEY, CACHE_TTL_MS);
		if (cached && cached.ok) {
			this.data = cached;
			this.populate(cached, true);
			this.reloadData(false);
		}
		else {
			this.reloadData(true);
		}

		return node;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
