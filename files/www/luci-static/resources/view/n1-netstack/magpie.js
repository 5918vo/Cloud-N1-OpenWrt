'use strict';
'require view';
'require n1-netstack.api as api';

/*
 * Tab 4: Magpie 模型网关（V4 Dark-First Graphite + Acid Lime）
 * 结构：共享顶栏（单一刷新入口）+ 单条服务控制条 + 4 列紧凑 KPI 骨架卡 + 3 个框线胶囊子标签：
 *   #access  接入端点与密钥（左右对称三入口 + 精简 Web Key 管理 + 移动端卡片化 Gateway Key 表）
 *   #config  运行参数（2 列栅格 + 内联校验器 + 底部悬浮保存栏）
 *   #version 版本与回滚（版本对比 + Toast/角标即时反馈 + 独立危险回滚区）
 */

var CACHE_KEY = 'magpie';
var CACHE_TTL_MS = 30000;
var UNSAFE_URL_RE = /[\s"'\\$;`&|<>(){}]/;
var HTTP_URL_RE = /^https?:\/\/[A-Za-z0-9._:@/%+~#[\]-]+$/;
var PROXY_URL_RE = /^(https?|socks5):\/\/[A-Za-z0-9._:@/%+~#[\]-]+$/;
var NO_PROXY_RE = /^[A-Za-z0-9.,:/_-]*$/;
var KEY_NAME_RE = /^[A-Za-z0-9._-]{1,40}$/;
var CUSTOM_WEBKEY_RE = /^[A-Za-z0-9_-]{16,128}$/;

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

function formatVersion(v) {
	if (!v || v === 'unknown') return 'unknown';
	var s = String(v).trim();
	return s.charAt(0) === 'v' ? s : ('v' + s);
}

return view.extend({
	data: null,
	refs: {},
	guard: null,
	savedConfig: null,
	revokingIds: null,
	configSaving: false,
	checkingUpdate: false,
	updatingMagpie: false,
	rollingBack: false,
	lastCheck: null,

	load: function() {
		return Promise.resolve(null);
	},

	reloadData: function(showSpin) {
		var self = this;
		var seq = this.guard.next();
		if (showSpin && this.refs.shellHeader)
			this.refs.shellHeader.setRefreshing(true);

		return api.call('magpie-info').then(function(d) {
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
			this.refs.kpiVer.setLoading(false);
			this.refs.kpiVer.setValue('—');
			this.refs.kpiVer.setBadge('读取失败', 'bad');
			this.refs.kpiGw.setLoading(false);
			this.refs.kpiGw.setValue('—');
			this.refs.kpiGw.setBadge('未知', 'bad');
			this.refs.kpiWeb.setLoading(false);
			this.refs.kpiWeb.setValue('—');
			this.refs.kpiWeb.setBadge('未知', 'bad');
			this.refs.kpiKey.setLoading(false);
			this.refs.kpiKey.setValue('—');
			this.refs.kpiKey.setBadge('未知', 'bad');
		}
		api.toast('无法加载 Magpie 状态：' + ((d && d.message) || '请检查服务运行状态并重试'), 'danger');
	},

	normalizeConfig: function(cfg) {
		cfg = cfg || {};
		return {
			gateway_port: String(cfg.gateway_port || 3425),
			web_port: String(cfg.web_port || 3430),
			public_url: String(cfg.public_url || ''),
			proxy_enabled: cfg.proxy_enabled !== false,
			proxy_url: String(cfg.proxy_url || ''),
			no_proxy: String(cfg.no_proxy || ''),
			use_bun: cfg.use_bun !== false
		};
	},

	readConfigForm: function() {
		return {
			gateway_port: (this.refs.gwPort.value || '').trim(),
			web_port: (this.refs.webPort.value || '').trim(),
			public_url: (this.refs.pubUrl.value || '').trim(),
			proxy_enabled: this.refs.proxySwitch.isChecked(),
			proxy_url: (this.refs.proxyUrl.value || '').trim(),
			no_proxy: (this.refs.noProxy.value || '').trim(),
			use_bun: this.refs.bunSwitch.isChecked()
		};
	},

	isConfigDirty: function() {
		if (!this.savedConfig) return false;
		var cur = this.readConfigForm();
		var s = this.savedConfig;
		return cur.gateway_port !== s.gateway_port
			|| cur.web_port !== s.web_port
			|| cur.public_url !== s.public_url
			|| cur.proxy_enabled !== s.proxy_enabled
			|| cur.proxy_url !== s.proxy_url
			|| cur.no_proxy !== s.no_proxy
			|| cur.use_bun !== s.use_bun;
	},

	syncConfigDock: function() {
		var dirty = this.isConfigDirty();
		if (this.refs.configDock) {
			this.refs.configDock.setDirty(dirty, dirty ? '有未保存的运行参数修改' : '参数已与 env.conf 同步');
			this.refs.configDock.setDisabled('reset', !dirty || this.configSaving);
		}
	},

	applyConfigToForm: function(cfg) {
		var norm = this.normalizeConfig(cfg);
		this.savedConfig = norm;
		this.refs.gwPort.value = norm.gateway_port;
		this.refs.webPort.value = norm.web_port;
		this.refs.pubUrl.value = norm.public_url;
		this.refs.proxySwitch.setChecked(norm.proxy_enabled);
		this.refs.proxyUrl.value = norm.proxy_url;
		this.refs.noProxy.value = norm.no_proxy;
		this.refs.bunSwitch.setChecked(norm.use_bun);
		if (this.refs.configValidator)
			this.refs.configValidator.clearAll();
		this.syncConfigDock();
	},

	populate: function(d, fromCache) {
		if (!d || !d.ok) return;

		var svc = d.service || {};
		var bun = d.bun || {};
		var ep = d.endpoints || {};
		var cfg = d.config || {};
		var keys = Array.isArray(d.keys) ? d.keys : [];
		var isUp = !!svc.running;
		var verStr = formatVersion(d.version);
		var gwPort = cfg.gateway_port || 3425;
		var webPort = cfg.web_port || 3430;

		if (this.refs.shellHeader) {
			this.refs.shellHeader.setStatus(
				isUp ? (d.gateway_ok ? 'ok' : 'warn') : 'bad',
				isUp ? (d.gateway_ok ? '网关在线' : '探活中') : '网关离线'
			);
			this.refs.shellHeader.setMetaPill('Magpie ' + verStr + (fromCache ? ' · 缓存' : ''));
		}

		if (this.refs.svcStateBadge) {
			this.refs.svcStateBadge.className = 'n1-badge ' + (isUp ? (d.gateway_ok ? 'ok' : 'warn') : 'bad');
			this.refs.svcStateBadge.textContent = isUp
				? (d.gateway_ok ? 'API 与控制台正常' : ('服务在线 · :' + gwPort + ' 未就绪'))
				: 'magpie 已停止';
		}

		if (this.refs.topUpdBadge)
			this.refs.topUpdBadge.style.display = d.update_running ? '' : 'none';

		if (this.refs.svcStrip) {
			this.refs.svcStrip.update(svc, '版本 ' + verStr
				+ ' · Bun ' + (bun.installed ? ('v' + bun.version) : '未安装')
				+ ' · 回滚备份 ' + (d.prev_exists ? (d.prev_version ? formatVersion(d.prev_version) : '可用') : '无'));
		}

		// KPI 1: 网关版本 & Bun
		this.refs.kpiVer.setLoading(false);
		this.refs.kpiVer.setValue(verStr);
		this.refs.kpiVer.setBadge(bun.installed ? ('Bun v' + bun.version) : '无 Bun', bun.installed ? 'ok' : 'warn');
		this.refs.kpiVer.setMeta(
			'兼容 OpenAI / Anthropic / Gemini 协议',
			'上一版备份：' + (d.prev_exists ? ('magpie.prev (' + (d.prev_version ? formatVersion(d.prev_version) : '可回滚') + ')') : '暂无')
		);

		// KPI 2: API 网关
		this.refs.kpiGw.setLoading(false);
		this.refs.kpiGw.setValue((d.model_count || 0) + ' 模型');
		this.refs.kpiGw.setBadge(d.gateway_ok ? (':' + gwPort + ' 就绪') : (':' + gwPort + ' 未就绪'), d.gateway_ok ? 'ok' : 'warn');
		this.refs.kpiGw.setMeta(
			'出网代理：' + (cfg.proxy_enabled !== false ? (cfg.proxy_url || '未配置') : '直连（未启用代理）'),
			'LAN / Cloudflare / Tailscale 三入口'
		);

		// KPI 3: Web 控制台
		this.refs.kpiWeb.setLoading(false);
		this.refs.kpiWeb.setValue(d.web_key_configured ? 'Web Key 就绪' : '未配置 Key');
		this.refs.kpiWeb.setBadge(d.web_ok ? (':' + webPort + ' 在线') : (':' + webPort + ' 离线'), d.web_ok ? 'ok' : 'warn');
		this.refs.kpiWeb.setMeta(
			(d.web_key_configured && d.web_key_updated_at) ? ('更新于 ' + d.web_key_updated_at) : '默认隐藏明文，按需签发',
			'公网无密钥访问一律返回 401'
		);

		// KPI 4: Gateway Keys
		var enabledKeys = keys.filter(function(k) { return k.state === 'enabled'; }).length;
		this.refs.kpiKey.setLoading(false);
		this.refs.kpiKey.setValue(keys.length + ' 个密钥');
		this.refs.kpiKey.setBadge('脱敏托管', 'info');
		this.refs.kpiKey.setMeta(
			'已启用 ' + enabledKeys + ' 个 · 历史明文永不回显',
			'新建密钥仅在确认弹窗展示一次'
		);

		// 子标签角标
		if (this.refs.subTabs) {
			this.refs.subTabs.setBadge('access', String(keys.length) + ' Key', keys.length ? 'info' : 'warn');
		}

		// 对称端点：左右严格统一 LAN -> Cloudflare -> Tailscale
		this.refs.apiPortBadge.textContent = ':' + gwPort + ' · OpenAI / Claude / Gemini';
		this.refs.webPortBadge.textContent = ':' + webPort + ' · 需 Web Key';

		this.refs.epLan.textContent = ep.lan || '—';
		this.refs.epPub.textContent = ep.public || '—';
		this.refs.epTs.textContent = ep.tailscale || '—';

		this.refs.webEpLan.textContent = ep.web_console_lan || '—';
		this.refs.webEpPub.textContent = ep.web_console_public || '—';
		this.refs.webEpTs.textContent = ep.web_console_tailscale || '—';

		// Web Key 状态
		this.refs.webKeyBadge.className = d.web_key_configured ? 'n1-badge ok' : 'n1-badge warn';
		this.refs.webKeyBadge.textContent = d.web_key_configured ? '已配置（默认隐藏）' : '未配置';
		this.refs.webKeyUpdated.textContent = (d.web_key_configured && d.web_key_updated_at)
			? ('更新于 ' + d.web_key_updated_at)
			: '';

		// 运行参数：未处于脏编辑态时回填最新干净值
		if (!this.savedConfig || !this.isConfigDirty()) {
			this.applyConfigToForm(cfg);
		}

		// 版本与回滚面板
		this.refs.curVerVal.textContent = verStr;
		this.refs.bunVerVal.textContent = bun.installed ? ('v' + bun.version) : '未安装';
		this.refs.updRunningBadge.style.display = d.update_running ? '' : 'none';
		this.refs.triggerUpdBtn.disabled = !!d.update_running || this.updatingMagpie;

		this.refs.prevStatusBadge.className = d.prev_exists ? 'n1-badge ok' : 'n1-badge';
		this.refs.prevStatusBadge.textContent = d.prev_exists ? '备份可用' : '暂无备份';
		this.refs.prevVerVal.textContent = d.prev_exists
			? (d.prev_version ? formatVersion(d.prev_version) : 'magpie.prev（版本未知）')
			: '升级一次后自动生成 magpie.prev';
		this.refs.rollbackBtn.disabled = !d.prev_exists || this.rollingBack;

		// Gateway Keys 表格
		this.renderKeys(keys);
	},

	showWebKeyModal: function(title, notice, res) {
		var wk = res.web_key || '';
		var lanLogin = res.lan_login_url || '';
		var pubLogin = res.public_login_url || '';
		var tsLogin = res.tailscale_login_url || '';
		var primaryOpen = pubLogin || lanLogin || tsLogin;

		var rows = [
			E('div', { 'class': 'n1-alert warn' }, [ api.icon('alert', 16), E('span', {}, notice) ]),
			E('div', {}, [
				E('div', { 'class': 'n1-endpoint-label' }, 'Web Key'),
				E('pre', { 'class': 'n1-log', 'style': 'max-height:4.5rem;margin-top:4px' }, wk)
			])
		];

		if (lanLogin) {
			rows.push(E('div', {}, [
				E('div', { 'class': 'n1-endpoint-label' }, '内网 LAN 登录链接'),
				E('pre', { 'class': 'n1-log', 'style': 'max-height:4.5rem;margin-top:4px' }, lanLogin)
			]));
		}
		if (pubLogin) {
			rows.push(E('div', {}, [
				E('div', { 'class': 'n1-endpoint-label' }, '公网 Cloudflare 登录链接（远程推荐）'),
				E('pre', { 'class': 'n1-log', 'style': 'max-height:4.5rem;margin-top:4px' }, pubLogin)
			]));
		}
		if (tsLogin) {
			rows.push(E('div', {}, [
				E('div', { 'class': 'n1-endpoint-label' }, 'Tailscale 登录链接'),
				E('pre', { 'class': 'n1-log', 'style': 'max-height:4.5rem;margin-top:4px' }, tsLogin)
			]));
		}

		var actions = [
			api.copyButton(wk, { label: '复制密钥', toastMsg: '已复制 Web Key' })
		];
		if (pubLogin) {
			actions.push(api.copyButton(pubLogin, { label: '复制公网链接', toastMsg: '已复制公网登录链接' }));
		}
		if (lanLogin) {
			actions.push(api.copyButton(lanLogin, { label: '复制内网链接', toastMsg: '已复制内网登录链接' }));
		}
		if (primaryOpen) {
			actions.push(E('button', {
				'type': 'button',
				'class': 'n1-btn is-primary is-sm',
				'click': function() { window.open(primaryOpen, '_blank', 'noopener,noreferrer'); }
			}, [ api.icon('external', 14), E('span', {}, '打开控制台') ]));
		}
		actions.push(E('button', {
			'type': 'button',
			'class': 'n1-btn is-sm',
			'click': function() { api.hideModal(); }
		}, '关闭'));

		api.showModal({
			title: title,
			body: rows,
			actions: actions
		});
	},

	openRotateWebKeyModal: function() {
		var self = this;
		var mode = 'random';
		var submitting = false;

		var keyId = api.uid('mg-rot-key');
		var errId = api.uid('mg-rot-err');
		var customInput = E('input', {
			'id': keyId,
			'name': 'custom_web_key',
			'type': 'password',
			'class': 'n1-input is-mono',
			'placeholder': '请输入 16–128 位字母、数字、_ 或 -',
			'autocomplete': 'new-password',
			'spellcheck': 'false',
			'aria-describedby': errId
		});
		var errEl = E('div', { 'id': errId, 'class': 'n1-field-error', 'style': 'display:none' }, '');

		var eyeIconWrap = E('span', { 'class': 'n1-icon', 'aria-hidden': 'true' }, [ api.icon('eye', 15) ]);
		var eyeLabel = E('span', {}, '显示');
		var toggleEyeBtn = E('button', {
			'type': 'button',
			'class': 'n1-btn',
			'aria-pressed': 'false',
			'aria-label': '显示输入的自定义 Web Key',
			'click': function() {
				var show = (customInput.type === 'password');
				customInput.type = show ? 'text' : 'password';
				toggleEyeBtn.setAttribute('aria-pressed', show ? 'true' : 'false');
				toggleEyeBtn.setAttribute('aria-label', show ? '隐藏输入的自定义 Web Key' : '显示输入的自定义 Web Key');
				clearNode(eyeIconWrap);
				eyeIconWrap.appendChild(api.icon(show ? 'eye-off' : 'eye', 15));
				eyeLabel.textContent = show ? '隐藏' : '显示';
			}
		}, [ eyeIconWrap, eyeLabel ]);

		var randomDesc = E('div', { 'class': 'n1-subcard' }, [
			E('div', { 'class': 'n1-subcard-title' }, '随机生成 32 位高强度密钥'),
			E('p', { 'class': 'n1-muted' }, '从路由器 /dev/urandom 生成 32 位十六进制密钥，以 600 权限原子写入 .web-key 并重启 Magpie；成功后立即删除旧密钥备份。')
		]);

		var customBox = E('div', { 'class': 'n1-field', 'style': 'display:none' }, [
			E('label', { 'class': 'n1-field-label', 'for': keyId }, '自定义 Web Key'),
			E('div', { 'class': 'n1-inline-row' }, [ customInput, toggleEyeBtn ]),
			errEl,
			E('div', { 'class': 'n1-field-hint' }, '长度 16–128 位，仅允许字母、数字、下划线（_）与短横线（-）。')
		]);

		customInput.addEventListener('input', function() {
			if (customInput.getAttribute('aria-invalid') === 'true') {
				customInput.removeAttribute('aria-invalid');
				errEl.style.display = 'none';
				errEl.textContent = '';
			}
		});

		var btnRandom = E('button', {
			'type': 'button',
			'class': 'n1-seg-btn is-active',
			'aria-pressed': 'true',
			'click': function() { setMode('random'); }
		}, '随机生成 32 位');
		var btnCustom = E('button', {
			'type': 'button',
			'class': 'n1-seg-btn',
			'aria-pressed': 'false',
			'click': function() { setMode('custom'); }
		}, '自定义 16–128 位');

		var confirmBtnLabel = E('span', {}, '确认更换并重启');
		var confirmBtn = E('button', {
			'type': 'button',
			'class': 'n1-btn is-danger',
			'click': function() { doSubmit(); }
		}, [ api.icon('key', 14), confirmBtnLabel ]);
		var cancelBtn = E('button', {
			'type': 'button',
			'class': 'n1-btn',
			'click': function() { api.hideModal(); }
		}, '取消');

		function setMode(next) {
			mode = next;
			var isRand = (mode === 'random');
			btnRandom.className = 'n1-seg-btn' + (isRand ? ' is-active' : '');
			btnRandom.setAttribute('aria-pressed', isRand ? 'true' : 'false');
			btnCustom.className = 'n1-seg-btn' + (!isRand ? ' is-active' : '');
			btnCustom.setAttribute('aria-pressed', !isRand ? 'true' : 'false');
			randomDesc.style.display = isRand ? '' : 'none';
			customBox.style.display = isRand ? 'none' : '';
			if (!isRand) customInput.focus();
		}

		function doSubmit() {
			if (submitting) return;
			var req;
			if (mode === 'custom') {
				var val = (customInput.value || '').trim();
				if (val.length < 16 || val.length > 128) {
					customInput.setAttribute('aria-invalid', 'true');
					errEl.textContent = '请输入 16–128 位长度的自定义 Web Key';
					errEl.style.display = '';
					customInput.focus();
					return;
				}
				if (!CUSTOM_WEBKEY_RE.test(val)) {
					customInput.setAttribute('aria-invalid', 'true');
					errEl.textContent = '仅支持字母、数字、下划线（_）和短横线（-）';
					errEl.style.display = '';
					customInput.focus();
					return;
				}
				req = function() { return api.callJson('magpie-webkey-rotate', { key: val }); };
			}
			else {
				req = function() { return api.call('magpie-webkey-rotate'); };
			}

			submitting = true;
			confirmBtn.disabled = true;
			cancelBtn.disabled = true;
			confirmBtnLabel.textContent = '正在更换并探活…';

			req().then(function(res) {
				submitting = false;
				confirmBtn.disabled = false;
				cancelBtn.disabled = false;
				confirmBtnLabel.textContent = '确认更换并重启';

				if (!res || !res.ok) {
					api.toast((res && res.message) || '更换 Web Key 失败，请查看日志', 'danger');
					return;
				}
				customInput.value = '';
				customInput.type = 'password';
				self.reloadData(false);
				self.showWebKeyModal(
					mode === 'custom' ? '自定义 Web Key 已生效' : 'Web Key 已随机更换',
					'新密钥已原子写入 .web-key 并重启生效（后端不留日志，旧备份已清除）。关闭弹窗后页面不再保留明文，请立即复制保存。',
					res
				);
			}).catch(function() {
				submitting = false;
				confirmBtn.disabled = false;
				cancelBtn.disabled = false;
				confirmBtnLabel.textContent = '确认更换并重启';
				api.toast('更换 Web Key 请求异常，请重试', 'danger');
			});
		}

		var formEl = E('form', {
			'class': 'n1-form',
			'autocomplete': 'off',
			'submit': function(ev) {
				ev.preventDefault();
				doSubmit();
			}
		}, [
			E('input', {
				'type': 'text',
				'name': 'username',
				'autocomplete': 'username',
				'tabindex': '-1',
				'aria-hidden': 'true',
				'hidden': ''
			}),
			E('div', { 'class': 'n1-alert warn', 'style': 'margin-bottom:0' }, [
				api.icon('alert', 16),
				E('span', {}, '更换 Web Key 后会平滑重启 Magpie，所有已有浏览器控制台登录链接与会话将立即失效。')
			]),
			E('div', { 'class': 'n1-pill-list', 'role': 'group', 'aria-label': '更换方式' }, [ btnRandom, btnCustom ]),
			randomDesc,
			customBox
		]);

		api.showModal({
			title: '更换 Web 控制台密钥（Web Key）',
			body: [ formEl ],
			actions: [ cancelBtn, confirmBtn ],
			initialFocus: cancelBtn
		});
	},

	handleCopyPublicLogin: function(btn) {
		var self = this;
		btn.disabled = true;
		api.call('magpie-webkey-reveal').then(function(res) {
			btn.disabled = false;
			if (!res || !res.ok) {
				api.toast((res && res.message) || '无法读取 Web Key，请检查磁盘权限', 'danger');
				return;
			}
			var pubUrl = res.public_login_url || '';
			if (!pubUrl) {
				api.toast('未检测到公网控制台域名，已打开弹窗展示内网/Tailscale 登录链接', 'warning');
				self.showWebKeyModal('控制台登录信息', '含 ?k= 参数的登录链接等同于管理凭据，请勿外泄。', res);
				return;
			}
			api.copyText(pubUrl, '已复制公网控制台登录链接').then(function(ok) {
				if (!ok) {
					self.showWebKeyModal('控制台登录信息', '浏览器限制自动复制，请在下方手动复制登录链接。', res);
				}
			});
		}).catch(function() {
			btn.disabled = false;
			api.toast('获取控制台登录链接请求异常', 'danger');
		});
	},

	handleRevealWebKeyModal: function(btn) {
		var self = this;
		btn.disabled = true;
		api.call('magpie-webkey-reveal').then(function(res) {
			btn.disabled = false;
			if (!res || !res.ok) {
				api.toast((res && res.message) || '无法读取 Web Key，请稍后重试', 'danger');
				return;
			}
			self.showWebKeyModal('控制台登录信息', '仅在本次主动点击时按需读取 .web-key，关闭弹窗后页面不再保留明文。', res);
		}).catch(function() {
			btn.disabled = false;
			api.toast('获取 Web Key 请求异常', 'danger');
		});
	},

	openAddKeyModal: function() {
		var self = this;
		var submitting = false;
		var nameId = api.uid('mg-newkey-name');
		var errId = api.uid('mg-newkey-err');

		var nameInput = E('input', {
			'id': nameId,
			'name': 'gateway_key_name',
			'type': 'text',
			'class': 'n1-input',
			'placeholder': '例如 home-codex、macbook-claude',
			'autocomplete': 'off',
			'spellcheck': 'false',
			'aria-describedby': errId
		});
		var errEl = E('div', { 'id': errId, 'class': 'n1-field-error', 'style': 'display:none' }, '');
		var roCheck = E('input', { 'type': 'checkbox' });

		nameInput.addEventListener('input', function() {
			if (nameInput.getAttribute('aria-invalid') === 'true') {
				nameInput.removeAttribute('aria-invalid');
				errEl.style.display = 'none';
				errEl.textContent = '';
			}
		});

		var submitLabel = E('span', {}, '创建密钥');
		var submitBtn = E('button', {
			'type': 'button',
			'class': 'n1-btn is-primary',
			'click': function() { doCreate(); }
		}, [ api.icon('plus', 14), submitLabel ]);
		var cancelBtn = E('button', {
			'type': 'button',
			'class': 'n1-btn',
			'click': function() { api.hideModal(); }
		}, '取消');

		function doCreate() {
			if (submitting) return;
			var name = (nameInput.value || '').trim();
			if (!name || !KEY_NAME_RE.test(name)) {
				nameInput.setAttribute('aria-invalid', 'true');
				errEl.textContent = '请输入 1–40 位密钥名称（仅允许字母、数字、点、短横线或下划线）';
				errEl.style.display = '';
				nameInput.focus();
				return;
			}
			submitting = true;
			submitBtn.disabled = true;
			cancelBtn.disabled = true;
			submitLabel.textContent = '正在创建…';

			api.callJson('magpie-key-add', { name: name, read_only: !!roCheck.checked }).then(function(res) {
				submitting = false;
				submitBtn.disabled = false;
				cancelBtn.disabled = false;
				submitLabel.textContent = '创建密钥';

				if (!res || !res.ok) {
					api.toast((res && res.message) || '新建密钥失败，请检查名称是否重复', 'danger');
					return;
				}
				self.reloadData(false);
				var onceKey = res.once_key || '';
				api.showModal({
					title: 'Gateway Key 已创建（仅展示本次）',
					body: [
						E('div', { 'class': 'n1-alert warn', 'style': 'margin-bottom:0' }, [
							api.icon('alert', 16),
							E('span', {}, '请立即复制并保存此密钥。关闭弹窗后，前端与后端均不再回显明文。')
						]),
						E('p', {}, [ E('strong', {}, '密钥名称：'), document.createTextNode(res.name || name) ]),
						E('pre', { 'class': 'n1-log', 'style': 'max-height:6rem' }, onceKey || '（未解析到密钥文本）')
					],
					actions: [
						api.copyButton(onceKey, { label: '复制密钥', toastMsg: '已复制新 Gateway Key', variant: 'primary' }),
						E('button', {
							'type': 'button',
							'class': 'n1-btn is-sm',
							'click': function() { api.hideModal(); }
						}, '我已保存')
					]
				});
			}).catch(function() {
				submitting = false;
				submitBtn.disabled = false;
				cancelBtn.disabled = false;
				submitLabel.textContent = '创建密钥';
				api.toast('新建密钥请求异常，请重试', 'danger');
			});
		}

		var formEl = E('form', {
			'class': 'n1-form',
			'autocomplete': 'off',
			'submit': function(ev) {
				ev.preventDefault();
				doCreate();
			}
		}, [
			api.formRow({
				label: '密钥名称',
				forId: nameId,
				control: [ nameInput, errEl ],
				hint: '仅允许 1–40 位字母、数字、点(.)、横线(-)或下划线(_)。'
			}),
			api.formRow({
				label: '访问权限',
				control: E('label', { 'class': 'n1-check-label' }, [
					roCheck,
					E('span', {}, '仅只读权限（仅查看配额与用量，不允许调用模型）')
				])
			})
		]);

		api.showModal({
			title: '新建 Gateway Key',
			body: [ formEl ],
			actions: [ cancelBtn, submitBtn ],
			initialFocus: nameInput
		});
	},

	renderKeys: function(keys) {
		var self = this;
		clearNode(this.refs.keysTbody);
		if (!keys.length) {
			this.refs.keysTbody.appendChild(E('tr', {}, [
				E('td', { 'colspan': '7' }, [
					api.emptyState({
						icon: 'key',
						title: '暂无 Gateway Key',
						desc: '点击右上角「新建密钥」创建凭据，供 Codex、Claude Code 或其他客户端接入 3425 网关。',
						action: E('button', {
							'type': 'button',
							'class': 'n1-btn is-primary is-sm',
							'click': function() { self.openAddKeyModal(); }
						}, [ api.icon('plus', 14), E('span', {}, '创建第一个密钥') ])
					})
				])
			]));
			return;
		}

		keys.forEach(function(k) {
			var kid = k.id || '';
			var busy = self.revokingIds.has(kid);
			var revokeBtn = E('button', {
				'type': 'button',
				'class': 'n1-btn is-sm is-danger-outline',
				'disabled': busy ? '' : null,
				'aria-label': '吊销密钥 ' + (k.name || kid),
				'click': function(ev) { self.handleRevokeKey(k, ev.currentTarget); }
			}, [ api.icon('trash', 13), E('span', {}, busy ? '吊销中…' : '吊销') ]);

			self.refs.keysTbody.appendChild(E('tr', {}, [
				E('td', { 'data-label': '名称', 'style': 'font-weight:600' }, k.name || '—'),
				E('td', { 'data-label': 'ID', 'class': 'n1-mono n1-muted' }, kid || '—'),
				E('td', { 'data-label': '状态' }, E('span', {
					'class': (k.state === 'enabled') ? 'n1-badge ok' : 'n1-badge warn'
				}, k.state || '—')),
				E('td', { 'data-label': '权限', 'class': 'n1-mono' }, k.access || 'full'),
				E('td', { 'data-label': '模型范围', 'class': 'n1-mono' }, k.models || 'all'),
				E('td', { 'data-label': '账号范围', 'class': 'n1-mono' }, k.accounts || 'all'),
				E('td', { 'data-label': '操作' }, revokeBtn)
			]));
		});
	},

	handleRevokeKey: function(keyItem, btn) {
		var self = this;
		var kid = keyItem.id || '';
		if (!kid || this.revokingIds.has(kid)) return;

		function executeRemove(force) {
			self.revokingIds.add(kid);
			if (btn) btn.disabled = true;
			api.callJson('magpie-key-remove', { id: kid, force: !!force }).then(function(res) {
				self.revokingIds.delete(kid);
				if (btn) btn.disabled = false;

				if (res && res.require_force && !force) {
					api.confirm({
						title: '强制吊销唯一密钥「' + (keyItem.name || kid) + '」？',
						body: [
							E('div', { 'class': 'n1-alert bad', 'style': 'margin-bottom:0' }, [
								api.icon('error', 16),
								E('span', {}, '「' + (keyItem.name || kid) + '」是当前唯一的 Gateway Key。强制吊销后所有已配置客户端都将无法访问网关。')
							]),
							E('p', {}, '若确认继续，请点击下方「强制吊销」。')
						],
						confirmLabel: '强制吊销',
						variant: 'danger',
						onConfirm: function() { executeRemove(true); }
					});
					return;
				}

				api.toast((res && res.message) || ((res && res.ok) ? '密钥已吊销' : '吊销失败'), (res && res.ok) ? 'ok' : 'danger');
				if (res && res.ok) self.reloadData(false);
			}).catch(function() {
				self.revokingIds.delete(kid);
				if (btn) btn.disabled = false;
				api.toast('吊销密钥请求异常，请重试', 'danger');
			});
		}

		api.confirm({
			title: '吊销密钥「' + (keyItem.name || kid) + '」？',
			body: '吊销「' + (keyItem.name || kid) + '」（ID：' + kid + '）后无法恢复，正在使用该密钥的客户端将立即收到 401。',
			confirmLabel: '吊销密钥',
			variant: 'danger',
			onConfirm: function() { executeRemove(false); }
		});
	},

	handleSaveConfig: function() {
		var self = this;
		if (this.configSaving) return;
		if (!this.refs.configValidator.validateAll()) return;

		var gwPort = parseStrictPort(this.refs.gwPort.value);
		var webPort = parseStrictPort(this.refs.webPort.value);
		if (gwPort === webPort) {
			this.refs.configValidator.setError(this.refs.webPort, '控制台端口不能与网关端口相同');
			return;
		}

		var payload = {
			gateway_port: gwPort,
			web_port: webPort,
			public_url: (this.refs.pubUrl.value || '').trim(),
			proxy_enabled: this.refs.proxySwitch.isChecked(),
			proxy_url: (this.refs.proxyUrl.value || '').trim(),
			no_proxy: (this.refs.noProxy.value || '').trim(),
			use_bun: this.refs.bunSwitch.isChecked()
		};

		api.confirm({
			title: '保存并应用 Magpie 运行参数？',
			body: '参数将以单引号安全格式写入持久化 env.conf（保留 .bak 备份），随后重启 Magpie 并探测网关存活，失败自动回滚。',
			confirmLabel: '保存并应用',
			variant: 'primary',
			onConfirm: function() {
				self.configSaving = true;
				self.refs.configDock.setBusy('save', true, '正在保存并探活…');
				self.refs.configDock.setDisabled('reset', true);

				api.callJson('magpie-save-config', payload).then(function(res) {
					self.configSaving = false;
					self.refs.configDock.setBusy('save', false);
					api.toast(
						(res && res.message) || ((res && res.ok) ? 'Magpie 运行参数已生效' : '保存失败，请检查端口与 URL 格式'),
						(res && res.ok) ? 'ok' : 'danger'
					);
					if (res && res.ok) {
						self.savedConfig = self.normalizeConfig(payload);
						self.syncConfigDock();
						return self.reloadData(false);
					}
					self.syncConfigDock();
				}).catch(function() {
					self.configSaving = false;
					self.refs.configDock.setBusy('save', false);
					self.syncConfigDock();
					api.toast('保存运行参数请求异常，请重试', 'danger');
				});
			}
		});
	},

	handleResetConfig: function() {
		if (!this.savedConfig) return;
		this.applyConfigToForm(this.savedConfig);
		api.toast('已复位未保存的运行参数修改', 'info');
	},

	handleCheckUpdate: function(btn) {
		var self = this;
		if (this.checkingUpdate) return;
		this.checkingUpdate = true;
		if (btn) btn.disabled = true;

		clearNode(this.refs.verCheckResult);
		this.refs.verCheckResult.appendChild(E('span', { 'class': 'n1-badge info' }, '检查中…'));
		this.refs.verCheckResult.appendChild(document.createTextNode(' 正在查询 GitHub Releases 最新版本…'));

		api.call('magpie-check').then(function(res) {
			self.checkingUpdate = false;
			if (btn) btn.disabled = false;
			self.lastCheck = res;
			clearNode(self.refs.verCheckResult);

			if (!res || !res.ok) {
				var errMsg = (res && res.message) || '请确认代理出网正常后重试';
				self.refs.latestVerVal.textContent = '检测失败';
				self.refs.latestVerBadge.className = 'n1-badge bad';
				self.refs.latestVerBadge.textContent = '连接异常';
				self.refs.verCheckResult.appendChild(E('span', { 'class': 'n1-badge bad' }, '检查失败'));
				self.refs.verCheckResult.appendChild(document.createTextNode(' ' + errMsg));
				api.toast('检查 Magpie 新版本失败：' + errMsg, 'danger');
				return;
			}

			if (res.update_available) {
				var lat = String(res.latest_version || '').replace(/^v/, '');
				var cur = String(res.current_version || '').replace(/^v/, '');
				self.refs.latestVerVal.textContent = formatVersion(lat);
				self.refs.latestVerBadge.className = 'n1-badge accent';
				self.refs.latestVerBadge.textContent = '有新版本';
				self.refs.verCheckResult.appendChild(E('span', { 'class': 'n1-badge accent' }, '发现新版本'));
				self.refs.verCheckResult.appendChild(document.createTextNode(' 当前 ' + cur + ' → 最新 ' + lat));
				if (self.refs.subTabs)
					self.refs.subTabs.setBadge('version', '新版 ' + lat, 'accent');
				api.toast('发现 Magpie 新版本：' + cur + ' → ' + lat, 'warning');
			}
			else {
				var curVer = String(res.current_version || '').replace(/^v/, '');
				self.refs.latestVerVal.textContent = formatVersion(curVer);
				self.refs.latestVerBadge.className = 'n1-badge ok';
				self.refs.latestVerBadge.textContent = '已是最新';
				self.refs.verCheckResult.appendChild(E('span', { 'class': 'n1-badge ok' }, '已是最新'));
				self.refs.verCheckResult.appendChild(document.createTextNode(' 当前版本 ' + curVer));
				if (self.refs.subTabs)
					self.refs.subTabs.setBadge('version', '最新', 'ok');
				api.toast('Magpie 当前已是最新版本（' + curVer + '）', 'ok');
			}
		}).catch(function() {
			self.checkingUpdate = false;
			if (btn) btn.disabled = false;
			clearNode(self.refs.verCheckResult);
			self.refs.verCheckResult.appendChild(E('span', { 'class': 'n1-badge bad' }, '检查异常'));
			api.toast('检查新版本请求异常，请重试', 'danger');
		});
	},

	handleTriggerUpdate: function(btn) {
		var self = this;
		if (this.updatingMagpie) return;
		api.confirm({
			title: '立即更新 Magpie？',
			body: '将在后台执行 update-magpie.sh --now：校验二进制与版本号、备份 magpie.prev 并原子切换；健康检查失败自动回滚。进度日志可在「运维与日志」查看。',
			confirmLabel: '开始后台更新',
			variant: 'danger',
			onConfirm: function() {
				self.updatingMagpie = true;
				if (btn) btn.disabled = true;
				api.call('magpie-update').then(function(res) {
					self.updatingMagpie = false;
					if (btn) btn.disabled = false;
					api.toast((res && res.message) || '已触发后台更新', (res && res.ok) ? 'ok' : 'warning');
					self.reloadData(false);
				}).catch(function() {
					self.updatingMagpie = false;
					if (btn) btn.disabled = false;
					api.toast('触发更新请求异常，请重试', 'danger');
				});
			}
		});
	},

	handleRollback: function(btn) {
		var self = this;
		if (this.rollingBack) return;
		api.confirm({
			title: '回滚 Magpie 至上一版本？',
			body: '将使用 /mnt/mmcblk2p4/model-gateway/bin/magpie.prev 替换当前程序并重启探测网关健康，若回滚版本不健康则自动恢复原程序。',
			confirmLabel: '确认回滚',
			variant: 'danger',
			onConfirm: function() {
				self.rollingBack = true;
				if (btn) btn.disabled = true;
				api.call('magpie-rollback').then(function(res) {
					self.rollingBack = false;
					if (btn) btn.disabled = false;
					api.toast(
						(res && res.message) || ((res && res.ok) ? '已回滚至上一版本' : '回滚失败，请查看日志'),
						(res && res.ok) ? 'ok' : 'danger'
					);
					if (res && res.ok) self.reloadData(false);
				}).catch(function() {
					self.rollingBack = false;
					if (btn) btn.disabled = false;
					api.toast('回滚请求异常，请重试', 'danger');
				});
			}
		});
	},

	render: function() {
		var self = this;
		this.data = null;
		this.refs = {};
		this.guard = api.createRequestGuard();
		this.savedConfig = null;
		this.revokingIds = new Set();
		this.configSaving = false;
		this.checkingUpdate = false;
		this.updatingMagpie = false;
		this.rollingBack = false;

		var ids = {
			gwPort: api.uid('mg-gwp'),
			webPort: api.uid('mg-wp'),
			pubUrl: api.uid('mg-pub'),
			proxyUrl: api.uid('mg-pxy'),
			noProxy: api.uid('mg-noproxy')
		};

		// 1. 统一顶栏（单一刷新入口 + 主题切换 + 移动端底部 6 图标栏）
		this.refs.shellHeader = api.renderShellHeader('magpie', {
			statusLevel: 'ok',
			statusText: '检测中',
			metaPillText: 'Magpie :3425',
			refreshText: '刷新',
			refreshLabel: '刷新 Magpie 网关状态',
			onRefresh: function() { self.reloadData(true); }
		});

		// 2. 紧凑副标题栏（零重复按钮）
		this.refs.svcStateBadge = E('span', { 'class': 'n1-badge' }, '检测中…');
		this.refs.topUpdBadge = E('span', { 'class': 'n1-badge warn', 'style': 'display:none' }, '后台更新中');

		var actionBar = E('div', { 'class': 'n1-actionbar' }, [
			E('div', { 'class': 'n1-subtitle-wrap' }, [
				E('p', { 'class': 'n1-subtitle' }, '管理多协议模型 API 网关、Web 控制台按需密钥、Gateway Keys 与版本安全运维'),
				this.refs.svcStateBadge,
				this.refs.topUpdBadge
			])
		]);

		// 3. 单条服务控制条（防竞态双药丸开关 + 重启 + 过滤后核心端口）
		this.refs.svcStrip = api.createServiceStrip('magpie', {
			single: true,
			onChanged: function() { self.reloadData(false); }
		});

		// 4. 4 列紧凑 KPI 卡片（初始骨架态，绝不闪绿/闪红）
		this.refs.kpiVer = api.createKpiCard({ title: '网关版本 & Bun', icon: 'svc-magpie', compact: true, loading: true });
		this.refs.kpiGw = api.createKpiCard({ title: 'API 网关 (3425)', icon: 'sparkles', compact: true, loading: true });
		this.refs.kpiWeb = api.createKpiCard({ title: 'Web 控制台 (3430)', icon: 'monitor', compact: true, loading: true });
		this.refs.kpiKey = api.createKpiCard({ title: 'Gateway Keys', icon: 'key', compact: true, loading: true });

		var kpiGrid = E('section', { 'class': 'n1-kpi-grid cols-4', 'aria-label': 'Magpie 网关核心指标' }, [
			this.refs.kpiVer.el,
			this.refs.kpiGw.el,
			this.refs.kpiWeb.el,
			this.refs.kpiKey.el
		]);

		// ===== Sub-tab 1: 接入端点与密钥 (#access) =====
		this.refs.apiPortBadge = E('span', { 'class': 'n1-badge info' }, ':3425 · OpenAI / Claude / Gemini');
		this.refs.webPortBadge = E('span', { 'class': 'n1-badge ok' }, ':3430 · 需 Web Key');

		this.refs.epLan = E('span', { 'class': 'n1-endpoint-val' }, '—');
		this.refs.epPub = E('span', { 'class': 'n1-endpoint-val' }, '—');
		this.refs.epTs = E('span', { 'class': 'n1-endpoint-val' }, '—');

		this.refs.webEpLan = E('span', { 'class': 'n1-endpoint-val' }, '—');
		this.refs.webEpPub = E('span', { 'class': 'n1-endpoint-val' }, '—');
		this.refs.webEpTs = E('span', { 'class': 'n1-endpoint-val' }, '—');

		function makeEndpointRow(title, scenario, valEl) {
			return E('div', { 'class': 'n1-endpoint-row' }, [
				E('div', { 'class': 'n1-endpoint-info' }, [
					E('div', { 'class': 'n1-inline-row', 'style': 'gap:6px' }, [
						E('span', { 'class': 'n1-endpoint-label' }, title),
						E('span', { 'class': 'n1-muted', 'style': 'font-size:11px' }, '· ' + scenario)
					]),
					valEl
				]),
				api.copyButton(function() { return valEl.textContent; }, {
					ariaLabel: '复制' + title,
					toastMsg: '已复制' + title
				})
			]);
		}

		var endpointsCard = E('section', { 'class': 'n1-card', 'aria-label': 'API 与 Web 控制台接入端点' }, [
			E('div', { 'class': 'n1-card-head' }, [
				E('h3', { 'class': 'n1-card-title' }, [ api.icon('sparkles', 16), E('span', {}, '三入口接入地址（对称排序 · 无明文密钥）') ])
			]),
			E('div', { 'class': 'n1-card-body' }, [
				E('p', { 'class': 'n1-card-desc' }, '左右两侧均按「内网 LAN → 公网 Cloudflare → Tailscale」统一排序，一键复制接入地址。'),
				E('div', { 'class': 'n1-grid-2' }, [
					E('div', { 'class': 'n1-subcard' }, [
						E('div', { 'class': 'n1-subcard-head' }, [
							E('span', { 'class': 'n1-subcard-title' }, 'API 网关 (3425)'),
							this.refs.apiPortBadge
						]),
						E('div', { 'class': 'n1-endpoint-list' }, [
							makeEndpointRow('内网 LAN', '局域网直连最低延迟', this.refs.epLan),
							makeEndpointRow('公网 Cloudflare', '外出远程调用推荐', this.refs.epPub),
							makeEndpointRow('Tailscale', '私有组网加密直连', this.refs.epTs)
						])
					]),
					E('div', { 'class': 'n1-subcard' }, [
						E('div', { 'class': 'n1-subcard-head' }, [
							E('span', { 'class': 'n1-subcard-title' }, 'Web 控制台 (3430)'),
							this.refs.webPortBadge
						]),
						E('div', { 'class': 'n1-endpoint-list' }, [
							makeEndpointRow('内网 LAN', '局域网直接管理', this.refs.webEpLan),
							makeEndpointRow('公网 Cloudflare', '远程免 VPN 访问', this.refs.webEpPub),
							makeEndpointRow('Tailscale', '私有组网直接访问', this.refs.webEpTs)
						])
					])
				])
			])
		]);

		// 精简 Web Key 管理卡（零常驻密码框）
		this.refs.webKeyBadge = E('span', { 'class': 'n1-badge' }, '检测中');
		this.refs.webKeyUpdated = E('span', { 'class': 'n1-muted n1-num' }, '');

		var webKeyCard = E('section', { 'class': 'n1-card', 'aria-label': 'Web Key 管理' }, [
			E('div', { 'class': 'n1-card-head' }, [
				E('h3', { 'class': 'n1-card-title' }, [ api.icon('key', 16), E('span', {}, 'Web 控制台密钥（Web Key）') ]),
				E('div', { 'class': 'n1-inline-row' }, [
					this.refs.webKeyBadge,
					this.refs.webKeyUpdated
				])
			]),
			E('div', { 'class': 'n1-card-body' }, [
				E('p', { 'class': 'n1-card-desc' }, '常规刷新绝不传输 .web-key 明文；点击高频安全按钮可按需签发登录链接，公网无 Key 访问一律返回 401。'),
				E('div', { 'class': 'n1-actions' }, [
					E('button', {
						'type': 'button',
						'class': 'n1-btn is-primary',
						'click': function(ev) { self.handleCopyPublicLogin(ev.currentTarget); }
					}, [ api.icon('copy', 14), E('span', {}, '复制公网登录链接') ]),
					E('button', {
						'type': 'button',
						'class': 'n1-btn',
						'click': function(ev) { self.handleRevealWebKeyModal(ev.currentTarget); }
					}, [ api.icon('external', 14), E('span', {}, '查看 / 打开控制台') ]),
					E('button', {
						'type': 'button',
						'class': 'n1-btn is-danger-outline',
						'click': function() { self.openRotateWebKeyModal(); }
					}, [ api.icon('key', 14), E('span', {}, '更换 Web Key') ])
				])
			])
		]);

		// Gateway Key 列表卡（移动端卡片化）
		this.refs.keysTbody = E('tbody', {}, api.skeletonRows(7, 2));

		var keysCard = E('section', { 'class': 'n1-card', 'aria-label': 'Gateway Key 管理' }, [
			E('div', { 'class': 'n1-card-head' }, [
				E('h3', { 'class': 'n1-card-title' }, [ api.icon('shield', 16), E('span', {}, 'Gateway Key 列表') ]),
				E('button', {
					'type': 'button',
					'class': 'n1-btn is-primary is-sm',
					'click': function() { self.openAddKeyModal(); }
				}, [ api.icon('plus', 14), E('span', {}, '新建密钥') ])
			]),
			E('div', { 'class': 'n1-card-body' }, [
				E('p', { 'class': 'n1-card-desc' }, '已有密钥永不回显明文；新创建的密钥仅在一次性确认弹窗中展示，删除最后一把密钥需二次强确认。'),
				E('div', { 'class': 'n1-table-wrap' }, [
					E('table', { 'class': 'n1-table is-card-mobile' }, [
						E('thead', {}, [
							E('tr', {}, [
								E('th', {}, '名称'),
								E('th', {}, 'ID'),
								E('th', {}, '状态'),
								E('th', {}, '权限'),
								E('th', {}, '模型范围'),
								E('th', {}, '账号范围'),
								E('th', {}, '操作')
							])
						]),
						this.refs.keysTbody
					])
				])
			])
		]);

		var panelAccess = E('div', {}, [ endpointsCard, webKeyCard, keysCard ]);

		// ===== Sub-tab 2: 运行参数 (#config) =====
		this.refs.gwPort = E('input', {
			'id': ids.gwPort,
			'type': 'number',
			'class': 'n1-input is-mono',
			'min': '1',
			'max': '65535',
			'placeholder': '3425'
		});
		this.refs.webPort = E('input', {
			'id': ids.webPort,
			'type': 'number',
			'class': 'n1-input is-mono',
			'min': '1',
			'max': '65535',
			'placeholder': '3430'
		});
		this.refs.pubUrl = E('input', {
			'id': ids.pubUrl,
			'type': 'text',
			'class': 'n1-input is-mono',
			'placeholder': 'https://api.example.com 或 http://LAN_IP:3425',
			'spellcheck': 'false'
		});
		this.refs.proxyUrl = E('input', {
			'id': ids.proxyUrl,
			'type': 'text',
			'class': 'n1-input is-mono',
			'placeholder': 'http://127.0.0.1:7890',
			'spellcheck': 'false'
		});
		this.refs.noProxy = E('input', {
			'id': ids.noProxy,
			'type': 'text',
			'class': 'n1-input is-mono',
			'placeholder': '127.0.0.1,localhost,192.168.5.0/24',
			'spellcheck': 'false'
		});

		this.refs.proxySwitch = api.makePillSwitch({
			initial: true,
			kindClass: 'is-proxy',
			onLabel: '已启用',
			offLabel: '直连',
			ariaLabel: '启用出网代理',
			onToggle: function(next, setState) {
				setState(next);
				self.refs.configValidator.validateField(self.refs.proxyUrl);
				self.syncConfigDock();
			}
		});

		this.refs.bunSwitch = api.makePillSwitch({
			initial: true,
			kindClass: 'is-auto',
			onLabel: '已启用',
			offLabel: '已关闭',
			ariaLabel: '启用 Bun 运行时',
			onToggle: function(next, setState) {
				setState(next);
				self.syncConfigDock();
			}
		});

		[ this.refs.gwPort, this.refs.webPort, this.refs.pubUrl, this.refs.proxyUrl, this.refs.noProxy ].forEach(function(inp) {
			inp.addEventListener('input', function() { self.syncConfigDock(); });
		});

		var pubField = api.formRow({
			label: 'MAGPIE_PUBLIC_URL',
			forId: ids.pubUrl,
			control: this.refs.pubUrl,
			hint: '用于客户端 OAuth 回调与公开端点宣告，须以 http:// 或 https:// 开头。'
		});
		pubField.style.gridColumn = '1 / -1';

		var noProxyField = api.formRow({
			label: 'NO_PROXY 直连例外列表',
			forId: ids.noProxy,
			control: this.refs.noProxy,
			hint: '逗号分隔主机名、IP、CIDR 或域后缀（仅允许字母、数字、. , : / _ -）。'
		});
		noProxyField.style.gridColumn = '1 / -1';

		var configCard = E('section', { 'class': 'n1-card', 'aria-label': 'Magpie 运行参数配置' }, [
			E('div', { 'class': 'n1-card-head' }, [
				E('h3', { 'class': 'n1-card-title' }, [ api.icon('settings', 16), E('span', {}, '运行参数配置（env.conf）') ]),
				E('span', { 'class': 'n1-badge info' }, '单引号安全转义 · 失败自动回滚')
			]),
			E('div', { 'class': 'n1-card-body' }, [
				E('p', { 'class': 'n1-card-desc' }, '配置纯只读解析并原子落盘至 env.conf，保存后平滑重启并探测网关存活。'),
				E('div', { 'class': 'n1-form-grid-2' }, [
					api.formRow({
						label: 'API 网关监听端口',
						forId: ids.gwPort,
						control: this.refs.gwPort,
						hint: '范围 1–65535，默认 3425。'
					}),
					api.formRow({
						label: 'Web 控制台监听端口',
						forId: ids.webPort,
						control: this.refs.webPort,
						hint: '范围 1–65535，不能与网关端口冲突，默认 3430。'
					}),
					pubField,
					api.formRow({
						label: '出网代理开关',
						control: E('div', { 'class': 'n1-inline-row' }, [
							this.refs.proxySwitch.el,
							E('span', { 'class': 'n1-muted' }, '控制上游模型 API 请求是否走本机代理')
						])
					}),
					api.formRow({
						label: '出网代理地址（HTTP / SOCKS5）',
						forId: ids.proxyUrl,
						control: this.refs.proxyUrl,
						hint: '支持 http://、https:// 或 socks5://，非空时均执行安全白名单校验。'
					}),
					noProxyField,
					api.formRow({
						label: 'Bun 运行时支持',
						control: E('div', { 'class': 'n1-inline-row' }, [
							this.refs.bunSwitch.el,
							E('span', { 'class': 'n1-muted' }, '启用预置 musl Bun 运行时（用于社区 Provider 插件）')
						])
					})
				])
			])
		]);

		this.refs.configValidator = api.createFieldValidator([
			{
				el: this.refs.gwPort,
				validate: function(v) {
					var p = parseStrictPort(v);
					if (p === null) return '请输入 1–65535 之间的整数端口';
					var wp = parseStrictPort(self.refs.webPort.value);
					if (wp !== null && p === wp) return '网关端口不能与控制台端口相同';
					return null;
				}
			},
			{
				el: this.refs.webPort,
				validate: function(v) {
					var p = parseStrictPort(v);
					if (p === null) return '请输入 1–65535 之间的整数端口';
					var gp = parseStrictPort(self.refs.gwPort.value);
					if (gp !== null && p === gp) return '控制台端口不能与网关端口相同';
					return null;
				}
			},
			{
				el: this.refs.pubUrl,
				validate: function(v) {
					if (!v) return 'MAGPIE_PUBLIC_URL 不能为空';
					if (UNSAFE_URL_RE.test(v) || !HTTP_URL_RE.test(v))
						return '须为合法的 http:// 或 https:// URL 且不能含空格或特殊注入字符';
					return null;
				}
			},
			{
				el: this.refs.proxyUrl,
				validate: function(v) {
					if (self.refs.proxySwitch.isChecked() && !v)
						return '启用出网代理时必须填写代理地址';
					if (v && (UNSAFE_URL_RE.test(v) || !PROXY_URL_RE.test(v)))
						return '代理地址须以 http://、https:// 或 socks5:// 开头且不含非法字符';
					return null;
				}
			},
			{
				el: this.refs.noProxy,
				validate: function(v) {
					if (v && !NO_PROXY_RE.test(v))
						return 'NO_PROXY 仅允许字母、数字、点(.)、逗号(,)、冒号(:)、斜杠(/)、下划线(_)与横线(-)';
					return null;
				}
			}
		]);

		this.refs.configDock = api.createActionDock({
			dirtyText: '参数已与 env.conf 同步',
			visible: false,
			ariaLabel: 'Magpie 运行参数保存栏',
			actions: [
				{
					id: 'reset',
					label: '复位修改',
					variant: 'default',
					icon: 'restart',
					onClick: function() { self.handleResetConfig(); }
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
		this.refs.configDock.setDisabled('reset', true);

		var panelConfig = E('div', {}, [ configCard, this.refs.configDock.el ]);

		// ===== Sub-tab 3: 版本与回滚 (#version) =====
		this.refs.curVerVal = E('div', { 'class': 'n1-kpi-hero', 'style': 'font-size:20px' }, '—');
		this.refs.bunVerVal = E('span', { 'class': 'n1-mono n1-muted' }, '—');
		this.refs.latestVerVal = E('div', { 'class': 'n1-kpi-hero', 'style': 'font-size:20px' }, '待检测');
		this.refs.latestVerBadge = E('span', { 'class': 'n1-badge' }, '未查询');
		this.refs.updRunningBadge = E('span', { 'class': 'n1-badge warn', 'style': 'display:none' }, '后台更新中');
		this.refs.verCheckResult = E('div', { 'class': 'n1-muted n1-inline-row', 'aria-live': 'polite' }, '点击「检查新版本」查询 GitHub Releases 最新发行版。');

		this.refs.checkUpdBtn = E('button', {
			'type': 'button',
			'class': 'n1-btn',
			'click': function(ev) { self.handleCheckUpdate(ev.currentTarget); }
		}, [ api.icon('search', 14), E('span', {}, '检查新版本') ]);

		this.refs.triggerUpdBtn = E('button', {
			'type': 'button',
			'class': 'n1-btn is-danger-outline',
			'click': function(ev) { self.handleTriggerUpdate(ev.currentTarget); }
		}, [ api.icon('download', 14), E('span', {}, '立即更新') ]);

		var versionCard = E('section', { 'class': 'n1-card', 'aria-label': '版本对比与升级' }, [
			E('div', { 'class': 'n1-card-head' }, [
				E('h3', { 'class': 'n1-card-title' }, [ api.icon('download', 16), E('span', {}, '版本对比与在线升级') ]),
				this.refs.updRunningBadge
			]),
			E('div', { 'class': 'n1-card-body' }, [
				E('p', { 'class': 'n1-card-desc' }, '更新脚本会校验下载包与 ELF 格式、备份 magpie.prev 并原子切换；重启健康检查不通过会自动回滚。'),
				E('div', { 'class': 'n1-grid-2' }, [
					E('div', { 'class': 'n1-subcard' }, [
						E('div', { 'class': 'n1-subcard-head' }, [
							E('span', { 'class': 'n1-subcard-title' }, '当前运行版本'),
							E('span', { 'class': 'n1-badge info' }, '本机')
						]),
						this.refs.curVerVal,
						E('div', { 'class': 'n1-muted' }, [ 'Bun 运行时：', this.refs.bunVerVal ])
					]),
					E('div', { 'class': 'n1-subcard' }, [
						E('div', { 'class': 'n1-subcard-head' }, [
							E('span', { 'class': 'n1-subcard-title' }, 'GitHub 最新版本'),
							this.refs.latestVerBadge
						]),
						this.refs.latestVerVal,
						E('div', { 'class': 'n1-muted' }, '点击下方按钮即时探测并弹出提示')
					])
				]),
				E('div', { 'class': 'n1-actions' }, [
					this.refs.checkUpdBtn,
					this.refs.triggerUpdBtn
				]),
				this.refs.verCheckResult
			])
		]);

		this.refs.prevStatusBadge = E('span', { 'class': 'n1-badge' }, '检测中');
		this.refs.prevVerVal = E('div', { 'class': 'n1-mono', 'style': 'font-size:14px;font-weight:600' }, '—');
		this.refs.rollbackBtn = E('button', {
			'type': 'button',
			'class': 'n1-btn is-danger-outline',
			'disabled': '',
			'click': function(ev) { self.handleRollback(ev.currentTarget); }
		}, [ api.icon('restart', 14), E('span', {}, '安全回滚至上一版本') ]);

		var rollbackCard = E('section', { 'class': 'n1-card', 'aria-label': '危险区：安全回滚' }, [
			E('div', { 'class': 'n1-card-head' }, [
				E('h3', { 'class': 'n1-card-title' }, [ api.icon('alert', 16), E('span', {}, '危险区 · 安全回滚 (magpie.prev)') ]),
				this.refs.prevStatusBadge
			]),
			E('div', { 'class': 'n1-card-body' }, [
				E('div', { 'class': 'n1-alert warn', 'style': 'margin-bottom:0' }, [
					api.icon('alert', 16),
					E('span', {}, '仅在新版本出现兼容问题时使用。回滚会交换 magpie 与 magpie.prev 并验证 3425 网关存活，不通过会自动恢复。')
				]),
				E('div', { 'class': 'n1-subcard' }, [
					E('div', { 'class': 'n1-endpoint-label' }, '可回滚备份版本'),
					this.refs.prevVerVal
				]),
				E('div', { 'class': 'n1-actions' }, [ this.refs.rollbackBtn ])
			])
		]);

		var panelVersion = E('div', { 'class': 'n1-grid-2' }, [ versionCard, rollbackCard ]);

		// 5. 框线胶囊子标签
		this.refs.subTabs = api.createSubTabs([
			{ id: 'access',  label: '接入端点与密钥', panel: panelAccess },
			{ id: 'config',  label: '运行参数',       panel: panelConfig },
			{ id: 'version', label: '版本与回滚',     panel: panelVersion }
		], {
			initial: 'access',
			hashSync: true,
			ariaLabel: 'Magpie 网关子模块',
			onChange: function(tabId) {
				var showDock = (tabId === 'config');
				self.refs.configDock.setVisible(showDock);
				if (self.refs.root)
					self.refs.root.classList.toggle('has-action-dock', showDock);
			}
		});

		var node = E('div', { 'class': 'cbi-map n1-shell' }, [
			api.ensureCss(),
			this.refs.shellHeader.el,
			E('div', { 'class': 'n1-container' }, [
				actionBar,
				this.refs.svcStrip.el,
				kpiGrid,
				this.refs.subTabs.el,
				panelAccess,
				panelConfig,
				panelVersion
			])
		]);
		this.refs.root = node;

		// 同步初始 Action Dock 状态（兼容直接以 #config 哈希进入）
		var initTab = this.refs.subTabs.getActive();
		var initDock = (initTab === 'config');
		this.refs.configDock.setVisible(initDock);
		node.classList.toggle('has-action-dock', initDock);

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
