'use strict';
'require view';
'require n1-netstack.api as n1api';

/*
 * Tab 4: Magpie 模型网关
 * 统一浅色监控台风格：共享顶栏 + 副标题操作栏 + 双药丸服务控制卡 + 4 列紧凑指标卡 +
 * 3 入口 API & 控制台端点 + Web Key 按需管理 + Gateway Key 表格 + 运行参数 + 升级回滚。
 * 严格脱敏：常规 magpie-info 绝不回显 .web-key、.gateway-key 或已有 Gateway Key 明文；
 * Web Key 仅在管理员主动点击「复制登录链接」或「更换 Web Key」时按需返回并在可访问弹窗中一键复制。
 */

function copyText(text, msg) {
	return n1api.copyText(text, msg);
}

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
		return n1api.call('magpie-info').then(function(d) {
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
			n1api.toast('无法加载 Magpie 状态：' + (d.message || '请检查服务运行状态并重试'), 'danger');
			return;
		}

		var svc = d.service || {};
		var bun = d.bun || {};
		var ep = d.endpoints || {};
		var cfg = d.config || {};
		var keys = Array.isArray(d.keys) ? d.keys : [];
		var isUp = !!svc.running;
		var verStr = d.version ? ('v' + String(d.version).replace(/^v/, '')) : 'unknown';

		if (this.refs.shellHeader) {
			this.refs.shellHeader.setStatus(isUp ? 'ok' : 'bad', isUp ? '在线' : '网关离线');
			this.refs.shellHeader.setMetaPill('Magpie ' + verStr);
		}
		if (this.refs.svcStateBadge) {
			this.refs.svcStateBadge.className = 'n1-ov-badge ' + (isUp ? (d.gateway_ok ? 'ok' : 'warn') : 'bad');
			this.refs.svcStateBadge.textContent = isUp ? (d.gateway_ok ? '网关与控制台正常' : '服务在线 · 3425 探测中') : 'magpie 已停止';
		}

		this.refs.svcStrip.update(svc, '版本 ' + verStr
			+ ' · Bun ' + (bun.installed ? ('v' + bun.version) : '未安装')
			+ ' · 备份 ' + (d.prev_exists ? ('可用' + (d.prev_version ? (' ' + d.prev_version) : '')) : '无'));

		// KPI 1: Version & Runtime
		this.refs.kpiVerBadge.textContent = bun.installed ? ('Bun v' + bun.version) : '无 Bun';
		this.refs.kpiVerBadge.className = 'n1-ov-badge ' + (bun.installed ? 'ok' : 'warn');
		this.refs.kpiVerHero.textContent = verStr;
		this.refs.kpiVerMeta1.textContent = '支持 OpenAI / Anthropic / Gemini 协议';
		this.refs.kpiVerMeta2.textContent = '上一版备份：' + (d.prev_exists ? ('magpie.prev 可回滚' + (d.prev_version ? (' (' + d.prev_version + ')') : '')) : '暂无');

		// KPI 2: 3425 API Gateway
		this.refs.kpiGwBadge.textContent = d.gateway_ok ? ((cfg.gateway_port || 3425) + ' 就绪') : ((cfg.gateway_port || 3425) + ' 未就绪');
		this.refs.kpiGwBadge.className = 'n1-ov-badge ' + (d.gateway_ok ? 'ok' : 'warn');
		this.refs.kpiGwHero.textContent = (d.model_count || 0) + ' 模型';
		this.refs.kpiGwMeta1.textContent = '出网代理：' + (cfg.proxy_enabled !== false ? (cfg.proxy_url || '127.0.0.1:7890') : '直连');
		this.refs.kpiGwMeta2.textContent = '内网 / 公网 / Tailscale 三入口可达';

		// KPI 3: 3430 Web Console & Web Key
		this.refs.kpiWebBadge.textContent = d.web_ok ? ((cfg.web_port || 3430) + ' 在线') : ((cfg.web_port || 3430) + ' 离线');
		this.refs.kpiWebBadge.className = 'n1-ov-badge ' + (d.web_ok ? 'ok' : 'warn');
		this.refs.kpiWebHero.textContent = d.web_key_configured ? 'Web Key 就绪' : '未配置 Key';
		this.refs.kpiWebMeta1.textContent = d.web_key_updated_at ? ('更新于 ' + d.web_key_updated_at) : '默认隐藏明文，按需签发';
		this.refs.kpiWebMeta2.textContent = '公网无密钥访问一律返回 401';

		// KPI 4: Gateway Keys
		var enabledKeys = keys.filter(function(k) { return k.state === 'enabled'; }).length;
		this.refs.kpiKeyBadge.textContent = '脱敏托管';
		this.refs.kpiKeyBadge.className = 'n1-ov-badge info';
		this.refs.kpiKeyHero.textContent = keys.length + ' 个密钥';
		this.refs.kpiKeyMeta1.textContent = '启用 ' + enabledKeys + ' 个 · 已有明文永不回显';
		this.refs.kpiKeyMeta2.textContent = '新建密钥仅在确认弹窗展示一次';

		this.refs.epLan.textContent = ep.lan || '—';
		this.refs.epPub.textContent = ep.public || '—';
		this.refs.epTs.textContent = ep.tailscale || '—';

		this.refs.webEpPub.textContent = ep.web_console_public || '—';
		this.refs.webEpLan.textContent = ep.web_console_lan || 'http://192.168.5.3:3430';
		this.refs.webEpTs.textContent = ep.web_console_tailscale || '—';

		this.refs.webKeyBadge.textContent = d.web_key_configured ? '已配置（默认隐藏）' : '未配置';
		this.refs.webKeyBadge.className = d.web_key_configured ? 'n1-ov-badge ok' : 'n1-ov-badge warn';
		this.refs.webKeyUpdated.textContent = d.web_key_updated_at ? ('更新于 ' + d.web_key_updated_at) : '';

		this.refs.gwPort.value = cfg.gateway_port || 3425;
		this.refs.webPort.value = cfg.web_port || 3430;
		this.refs.pubUrl.value = cfg.public_url || '';
		this.refs.proxyEnabled.checked = cfg.proxy_enabled !== false;
		this.refs.proxyUrl.value = cfg.proxy_url || 'http://127.0.0.1:7890';
		this.refs.noProxy.value = cfg.no_proxy || '';
		this.refs.useBun.checked = cfg.use_bun !== false;

		this.refs.rollbackBtn.disabled = !d.prev_exists;
		this.refs.updRunningBadge.style.display = d.update_running ? '' : 'none';
		if (this.refs.topUpdBadge)
			this.refs.topUpdBadge.style.display = d.update_running ? '' : 'none';

		this.renderKeys(keys);
	},

	showWebKeyModal: function(title, notice, res) {
		var wk = res.web_key || '';
		var pubLogin = res.public_login_url || '';
		var lanLogin = res.lan_login_url || '';
		var tsLogin = res.tailscale_login_url || '';
		var primaryOpen = pubLogin || lanLogin;

		var rows = [
			E('div', { 'class': 'n1-alert warn' }, [ n1api.icon('alert', 16), E('span', {}, notice) ]),
			E('div', {}, [
				E('div', { 'class': 'n1-endpoint-label' }, 'Web Key'),
				E('pre', { 'class': 'n1-log', 'style': 'max-height:4.5rem;margin-top:4px' }, wk)
			])
		];

		if (pubLogin) {
			rows.push(E('div', {}, [
				E('div', { 'class': 'n1-endpoint-label' }, '公网登录链接（推荐）'),
				E('pre', { 'class': 'n1-log', 'style': 'max-height:4.5rem;margin-top:4px' }, pubLogin)
			]));
		}
		if (lanLogin) {
			rows.push(E('div', {}, [
				E('div', { 'class': 'n1-endpoint-label' }, '内网登录链接'),
				E('pre', { 'class': 'n1-log', 'style': 'max-height:4.5rem;margin-top:4px' }, lanLogin)
			]));
		}
		if (tsLogin) {
			rows.push(E('div', {}, [
				E('div', { 'class': 'n1-endpoint-label' }, 'Tailscale 登录链接'),
				E('pre', { 'class': 'n1-log', 'style': 'max-height:4.5rem;margin-top:4px' }, tsLogin)
			]));
		}

		var actions = [
			n1api.copyButton(wk, { label: '复制密钥', toastMsg: '已复制 Web Key' })
		];

		if (pubLogin) {
			actions.push(n1api.copyButton(pubLogin, { label: '复制公网链接', toastMsg: '已复制公网登录链接' }));
		}
		if (lanLogin) {
			actions.push(n1api.copyButton(lanLogin, { label: '复制内网链接', toastMsg: '已复制内网登录链接' }));
		}
		if (primaryOpen) {
			actions.push(E('button', {
				'type': 'button',
				'class': 'n1-btn n1-btn-primary has-icon',
				'click': function() { window.open(primaryOpen, '_blank', 'noopener,noreferrer'); }
			}, [ n1api.icon('external', 14), '打开控制台' ]));
		}
		actions.push(E('button', {
			'type': 'button',
			'class': 'n1-btn',
			'click': function() { n1api.hideModal(); }
		}, '关闭'));

		n1api.showModal({
			title: title,
			body: rows,
			actions: actions
		});
	},

	handleRotateWebKeyRandom: function(ev) {
		var self = this;
		var btn = ev.currentTarget;
		n1api.confirm(
			'随机更换 Web Key？',
			'将生成 32 位高强度十六进制密钥并写入 .web-key（600 权限），随后平滑重启 Magpie。已有浏览器登录态将失效。',
			'更换 Web Key',
			'primary',
			function() {
				btn.disabled = true;
				n1api.call('magpie-webkey-rotate').then(function(res) {
					btn.disabled = false;
					if (!res.ok) {
						n1api.toast(res.message || '更换 Web Key 失败，请查看日志', 'danger');
						return;
					}
					self.reloadData(false);
					self.showWebKeyModal(
						'Web Key 已随机更换',
						'新密钥已写入磁盘并重启生效（后端不留日志）。关闭弹窗后页面不再保留明文，请立即复制保存。',
						res
					);
				});
			}
		);
	},

	handleRotateWebKeyCustom: function(ev) {
		var self = this;
		var btn = ev.currentTarget;
		var val = (this.refs.customWebKey.value || '').trim();
		if (val.length < 16 || val.length > 128) {
			this.refs.customWebKey.setAttribute('aria-invalid', 'true');
			this.refs.customKeyErr.textContent = '请输入 16–128 位长度的自定义 Web Key';
			this.refs.customKeyErr.style.display = '';
			this.refs.customWebKey.focus();
			return;
		}
		if (!/^[A-Za-z0-9_-]{16,128}$/.test(val)) {
			this.refs.customWebKey.setAttribute('aria-invalid', 'true');
			this.refs.customKeyErr.textContent = '仅支持字母、数字、下划线（_）和短横线（-）';
			this.refs.customKeyErr.style.display = '';
			this.refs.customWebKey.focus();
			return;
		}
		this.refs.customWebKey.removeAttribute('aria-invalid');
		this.refs.customKeyErr.style.display = 'none';

		n1api.confirm(
			'应用自定义 Web Key？',
			'将把自定义密钥写入 .web-key（600 权限）并平滑重启 Magpie，旧登录链接会立即失效。',
			'应用自定义密钥',
			'primary',
			function() {
				btn.disabled = true;
				n1api.callJson('magpie-webkey-rotate', { key: val }).then(function(res) {
					btn.disabled = false;
					if (!res.ok) {
						n1api.toast(res.message || '更换 Web Key 失败，请稍后重试', 'danger');
						return;
					}
					self.refs.customWebKey.value = '';
					self.refs.customWebKey.type = 'password';
					self.reloadData(false);
					self.showWebKeyModal(
						'自定义 Web Key 已生效',
						'新密钥已写入并重启生效（后端不留日志）。可直接复制登录链接或打开控制台。',
						res
					);
				});
			}
		);
	},

	handleRevealLoginLink: function(target, ev) {
		var self = this;
		var btn = ev.currentTarget;
		btn.disabled = true;
		n1api.call('magpie-webkey-reveal').then(function(res) {
			btn.disabled = false;
			if (!res.ok) {
				n1api.toast(res.message || '无法读取 Web Key，请检查磁盘权限', 'danger');
				return;
			}
			var url = '';
			var label = '';
			if (target === 'public') {
				url = res.public_login_url || '';
				label = '公网登录链接';
			}
			else if (target === 'tailscale') {
				url = res.tailscale_login_url || '';
				label = 'Tailscale 登录链接';
			}
			else {
				url = res.lan_login_url || '';
				label = '内网登录链接';
			}

			if (!url) {
				n1api.toast('未检测到可用的' + label + '，已打开弹窗展示其他入口', 'warning');
				self.showWebKeyModal('当前控制台登录信息', '含 ?k= 参数的登录链接等同于管理凭据，请勿外泄。', res);
				return;
			}

			copyText(url, '已复制' + label).then(function(ok) {
				if (!ok || target === 'modal') {
					self.showWebKeyModal('当前控制台登录信息', '含 ?k= 参数的登录链接等同于管理凭据，关闭弹窗后不再保留明文。', res);
				}
			});
		});
	},

	handleOpenWithKey: function(ev) {
		var self = this;
		var btn = ev.currentTarget;
		btn.disabled = true;
		n1api.call('magpie-webkey-reveal').then(function(res) {
			btn.disabled = false;
			if (!res.ok) {
				n1api.toast(res.message || '无法读取 Web Key，请稍后重试', 'danger');
				return;
			}
			self.showWebKeyModal('控制台登录信息', '仅在本次主动点击时按需读取 .web-key，关闭弹窗后页面不再保留明文。', res);
		});
	},

	renderKeys: function(keys) {
		var self = this;
		this.refs.keysTbody.innerHTML = '';
		if (!keys.length) {
			this.refs.keysTbody.appendChild(E('tr', {}, [
				E('td', { 'colspan': '7' }, [
					n1api.emptyState({
						icon: 'key',
						title: '暂无 Gateway Key',
						desc: '在下方输入名称并创建密钥，供 Codex、Claude Code 或其他客户端接入 3425 网关。',
						action: E('button', {
							'type': 'button',
							'class': 'n1-btn has-icon',
							'click': function() { self.refs.newKeyName.focus(); }
						}, [ n1api.icon('plus', 14), '创建第一个密钥' ])
					})
				])
			]));
			return;
		}
		keys.forEach(function(k) {
			var isLast = (keys.length <= 1);
			self.refs.keysTbody.appendChild(E('tr', {}, [
				E('td', { 'style': 'font-weight:600' }, k.name || '—'),
				E('td', { 'class': 'n1-mono n1-muted' }, k.id || '—'),
				E('td', {}, E('span', { 'class': (k.state === 'enabled') ? 'n1-ov-badge ok' : 'n1-ov-badge warn' }, k.state || '—')),
				E('td', { 'class': 'n1-mono' }, k.access || 'full'),
				E('td', { 'class': 'n1-mono' }, k.models || 'all'),
				E('td', { 'class': 'n1-mono' }, k.accounts || 'all'),
				E('td', {}, E('button', {
					'type': 'button',
					'class': 'n1-btn n1-btn-sm n1-btn-danger-outline has-icon',
					'aria-label': '吊销密钥 ' + (k.name || k.id),
					'click': function() { self.handleRevokeKey(k, isLast); }
				}, [ n1api.icon('trash', 13), '吊销' ]))
			]));
		});
	},

	handleSaveConfig: function(ev) {
		var self = this;
		var btn = ev.currentTarget;
		var payload = {
			gateway_port: parseInt(this.refs.gwPort.value, 10) || 3425,
			web_port: parseInt(this.refs.webPort.value, 10) || 3430,
			public_url: (this.refs.pubUrl.value || '').trim(),
			proxy_enabled: !!this.refs.proxyEnabled.checked,
			proxy_url: (this.refs.proxyUrl.value || '').trim(),
			no_proxy: (this.refs.noProxy.value || '').trim(),
			use_bun: !!this.refs.useBun.checked
		};

		n1api.confirm(
			'保存 Magpie 运行参数？',
			'参数将写入持久化 env.conf（保留 .bak 备份），随后重启 Magpie 并校验 3425 网关存活，失败自动回滚。',
			'校验并保存',
			'primary',
			function() {
				btn.disabled = true;
				n1api.callJson('magpie-save-config', payload).then(function(res) {
					btn.disabled = false;
					n1api.toast(res.message || (res.ok ? '运行参数已生效' : '保存失败，请检查端口与 URL 格式'), res.ok ? 'ok' : 'danger');
					if (res.ok) return self.reloadData(false);
				});
			}
		);
	},

	handleAddKey: function(ev) {
		var self = this;
		var btn = ev.currentTarget;
		var name = (this.refs.newKeyName.value || '').trim();
		var readOnly = !!this.refs.newKeyRo.checked;
		if (!name) {
			this.refs.newKeyName.setAttribute('aria-invalid', 'true');
			this.refs.newKeyErr.textContent = '请输入新密钥名称，例如 home-codex';
			this.refs.newKeyErr.style.display = '';
			this.refs.newKeyName.focus();
			return;
		}
		this.refs.newKeyName.removeAttribute('aria-invalid');
		this.refs.newKeyErr.style.display = 'none';

		btn.disabled = true;
		n1api.callJson('magpie-key-add', { name: name, read_only: readOnly }).then(function(res) {
			btn.disabled = false;
			if (!res.ok) {
				n1api.toast(res.message || '新建密钥失败，请检查名称是否重复', 'danger');
				return;
			}
			self.refs.newKeyName.value = '';
			self.refs.newKeyRo.checked = false;
			self.reloadData(false);

			var onceKey = res.once_key || '';
			n1api.showModal({
				title: 'Gateway Key 已创建（仅展示本次）',
				body: [
					E('div', { 'class': 'n1-alert warn' }, [
						n1api.icon('alert', 16),
						E('span', {}, '请立即复制并保存此密钥。关闭弹窗后，前端与后端均不再回显明文。')
					]),
					E('p', {}, [ E('strong', {}, '名称：'), document.createTextNode(res.name || name) ]),
					E('pre', { 'class': 'n1-log', 'style': 'max-height:6rem' }, onceKey || '（未解析到密钥文本）')
				],
				actions: [
					n1api.copyButton(onceKey, { label: '复制密钥', toastMsg: '已复制新 Gateway Key', variant: 'n1-btn-primary' }),
					E('button', {
						'type': 'button',
						'class': 'n1-btn',
						'click': function() { n1api.hideModal(); }
					}, '我已保存')
				]
			});
		});
	},

	handleRevokeKey: function(keyItem, isLast) {
		var self = this;
		var msg = '吊销「' + keyItem.name + '」（ID：' + keyItem.id + '）后无法恢复，正在使用该密钥的客户端将立即收到 401。';
		n1api.confirm('吊销密钥「' + keyItem.name + '」？', msg, '吊销密钥', 'danger', function() {
			n1api.callJson('magpie-key-remove', { id: keyItem.id, force: false }).then(function(res) {
				if (res.require_force) {
					n1api.confirm(
						'强制吊销唯一密钥「' + keyItem.name + '」？',
						[
							E('div', { 'class': 'n1-alert bad' }, [
								n1api.icon('error', 16),
								E('span', {}, '「' + keyItem.name + '」是当前唯一的 Gateway Key。强制吊销后所有已配置客户端都将无法访问网关。')
							]),
							E('p', {}, '若确认继续，请点击下方「强制吊销」。')
						],
						'强制吊销',
						'danger',
						function() {
							n1api.callJson('magpie-key-remove', { id: keyItem.id, force: true }).then(function(r2) {
								n1api.toast(r2.message || (r2.ok ? '密钥已吊销' : '吊销失败'), r2.ok ? 'ok' : 'danger');
								if (r2.ok) self.reloadData(false);
							});
						}
					);
					return;
				}
				n1api.toast(res.message || (res.ok ? '密钥已吊销' : '吊销失败'), res.ok ? 'ok' : 'danger');
				if (res.ok) self.reloadData(false);
			});
		});
	},

	handleCheckUpdate: function(ev) {
		var self = this;
		var btn = ev.currentTarget;
		btn.disabled = true;
		this.refs.verCheckResult.textContent = '正在查询 GitHub Releases 最新版本…';
		n1api.call('magpie-check').then(function(res) {
			btn.disabled = false;
			self.refs.verCheckResult.innerHTML = '';
			if (!res.ok) {
				self.refs.verCheckResult.appendChild(E('span', { 'class': 'n1-ov-badge bad' }, '检查失败'));
				self.refs.verCheckResult.appendChild(document.createTextNode(' ' + (res.message || '请确认代理出网正常后重试')));
				return;
			}
			if (res.update_available) {
				self.refs.verCheckResult.appendChild(E('span', { 'class': 'n1-ov-badge warn' }, '发现新版本'));
				self.refs.verCheckResult.appendChild(document.createTextNode(' 当前 ' + res.current_version + ' → 最新 ' + res.latest_version));
			}
			else {
				self.refs.verCheckResult.appendChild(E('span', { 'class': 'n1-ov-badge ok' }, '已是最新'));
				self.refs.verCheckResult.appendChild(document.createTextNode(' 当前版本 ' + res.current_version));
			}
		});
	},

	handleTriggerUpdate: function(ev) {
		var self = this;
		var btn = ev.currentTarget;
		n1api.confirm(
			'立即更新 Magpie？',
			'将在后台执行 update-magpie.sh --now：校验二进制与版本号、备份 magpie.prev 并原子切换；健康检查失败自动回滚。日志可在「运维与日志」查看。',
			'开始更新',
			'primary',
			function() {
				btn.disabled = true;
				n1api.call('magpie-update').then(function(res) {
					btn.disabled = false;
					n1api.toast(res.message || '已触发后台更新', res.ok ? 'ok' : 'warning');
					self.reloadData(false);
				});
			}
		);
	},

	handleRollback: function(ev) {
		var self = this;
		var btn = ev.currentTarget;
		n1api.confirm(
			'回滚 Magpie 至上一版本？',
			'将使用 /mnt/mmcblk2p4/model-gateway/bin/magpie.prev 替换当前程序并重启校验 3425 网关健康。',
			'回滚上一版本',
			'danger',
			function() {
				btn.disabled = true;
				n1api.call('magpie-rollback').then(function(res) {
					btn.disabled = false;
					n1api.toast(res.message || (res.ok ? '已回滚至上一版本' : '回滚失败，请查看日志'), res.ok ? 'ok' : 'danger');
					if (res.ok) self.reloadData(false);
				});
			}
		);
	},

	render: function(initialData) {
		var self = this;
		this.data = initialData || {};
		this.refs = {};

		var ids = {
			customWk: n1api.uid('mg-cwk'),
			customWkErr: n1api.uid('mg-cwk-err'),
			gwPort: n1api.uid('mg-gwp'),
			webPort: n1api.uid('mg-wp'),
			pubUrl: n1api.uid('mg-pub'),
			proxyUrl: n1api.uid('mg-pxy'),
			noProxy: n1api.uid('mg-noproxy'),
			newKey: n1api.uid('mg-newkey'),
			newKeyErr: n1api.uid('mg-newkey-err')
		};

		this.refs.shellHeader = n1api.renderShellHeader('magpie', {
			statusLevel: 'ok',
			statusText: '在线',
			refreshText: '刷新状态',
			metaPillText: 'Magpie :3425',
			onRefresh: function() { self.reloadData(true); }
		});

		this.refs.svcStateBadge = E('span', { 'class': 'n1-ov-badge ok' }, '网关运行中');
		this.refs.topUpdBadge = E('span', { 'class': 'n1-ov-badge warn', 'style': 'display:none' }, '后台更新中');
		this.refs.refreshIcon = n1api.icon('refresh', 14);

		var actionBar = E('div', { 'class': 'n1-ov-actionbar' }, [
			E('div', { 'class': 'n1-ov-subtitle-wrap' }, [
				E('p', { 'class': 'n1-ov-subtitle' }, '管理 3425 统一模型 API 端点、3430 Web 控制台访问密钥、Gateway Key 与版本升级回滚'),
				this.refs.svcStateBadge,
				this.refs.topUpdBadge
			]),
			E('div', { 'class': 'n1-ov-actions' }, [
				E('button', {
					'type': 'button',
					'class': 'n1-ov-btn',
					'click': function() { self.reloadData(true); }
				}, [ this.refs.refreshIcon, '刷新状态' ]),
				E('button', {
					'type': 'button',
					'class': 'n1-ov-btn',
					'click': function(ev) { self.handleCheckUpdate(ev); }
				}, [ n1api.icon('search', 14), '检查新版本' ]),
				E('button', {
					'type': 'button',
					'class': 'n1-ov-btn n1-ov-btn-primary',
					'click': function(ev) { self.handleTriggerUpdate(ev); }
				}, [ n1api.icon('download', 14), '立即更新' ])
			])
		]);

		this.refs.svcStrip = n1api.makeServiceStrip('magpie', {
			onChanged: function() { self.reloadData(false); }
		});
		this.refs.svcStrip.el.classList.add('is-single');

		// 4-Column Compact KPI Strip
		this.refs.kpiVerBadge = E('span', { 'class': 'n1-ov-badge ok' }, 'Bun —');
		this.refs.kpiVerHero = E('div', { 'class': 'n1-ov-kpi-hero' }, '—');
		this.refs.kpiVerMeta1 = E('div', {}, '多协议模型网关');
		this.refs.kpiVerMeta2 = E('div', {}, '备份 —');

		this.refs.kpiGwBadge = E('span', { 'class': 'n1-ov-badge ok' }, '3425 就绪');
		this.refs.kpiGwHero = E('div', { 'class': 'n1-ov-kpi-hero' }, '— 模型');
		this.refs.kpiGwMeta1 = E('div', {}, '出网代理 —');
		this.refs.kpiGwMeta2 = E('div', {}, '三入口可达');

		this.refs.kpiWebBadge = E('span', { 'class': 'n1-ov-badge ok' }, '3430 在线');
		this.refs.kpiWebHero = E('div', { 'class': 'n1-ov-kpi-hero' }, '—');
		this.refs.kpiWebMeta1 = E('div', {}, '更新于 —');
		this.refs.kpiWebMeta2 = E('div', {}, '无密钥返回 401');

		this.refs.kpiKeyBadge = E('span', { 'class': 'n1-ov-badge info' }, '脱敏托管');
		this.refs.kpiKeyHero = E('div', { 'class': 'n1-ov-kpi-hero' }, '— 个密钥');
		this.refs.kpiKeyMeta1 = E('div', {}, '启用 —');
		this.refs.kpiKeyMeta2 = E('div', {}, '仅创建时展示一次');

		var kpiGrid = E('section', { 'class': 'n1-ov-kpi-grid-4', 'aria-label': 'Magpie 网关核心指标' }, [
			E('div', { 'class': 'n1-ov-kpi-card is-compact' }, [
				E('div', { 'class': 'n1-ov-kpi-head' }, [
					E('span', { 'class': 'n1-ov-kpi-title' }, [ n1api.ovIcon('svc-magpie', 15), '网关版本' ]),
					this.refs.kpiVerBadge
				]),
				this.refs.kpiVerHero,
				E('div', { 'class': 'n1-ov-kpi-meta' }, [ this.refs.kpiVerMeta1, this.refs.kpiVerMeta2 ])
			]),
			E('div', { 'class': 'n1-ov-kpi-card is-compact' }, [
				E('div', { 'class': 'n1-ov-kpi-head' }, [
					E('span', { 'class': 'n1-ov-kpi-title' }, [ n1api.icon('sparkles', 15), 'API 网关' ]),
					this.refs.kpiGwBadge
				]),
				this.refs.kpiGwHero,
				E('div', { 'class': 'n1-ov-kpi-meta' }, [ this.refs.kpiGwMeta1, this.refs.kpiGwMeta2 ])
			]),
			E('div', { 'class': 'n1-ov-kpi-card is-compact' }, [
				E('div', { 'class': 'n1-ov-kpi-head' }, [
					E('span', { 'class': 'n1-ov-kpi-title' }, [ n1api.ovIcon('monitor', 15), 'Web 控制台' ]),
					this.refs.kpiWebBadge
				]),
				this.refs.kpiWebHero,
				E('div', { 'class': 'n1-ov-kpi-meta' }, [ this.refs.kpiWebMeta1, this.refs.kpiWebMeta2 ])
			]),
			E('div', { 'class': 'n1-ov-kpi-card is-compact' }, [
				E('div', { 'class': 'n1-ov-kpi-head' }, [
					E('span', { 'class': 'n1-ov-kpi-title' }, [ n1api.icon('key', 15), 'Gateway Keys' ]),
					this.refs.kpiKeyBadge
				]),
				this.refs.kpiKeyHero,
				E('div', { 'class': 'n1-ov-kpi-meta' }, [ this.refs.kpiKeyMeta1, this.refs.kpiKeyMeta2 ])
			])
		]);

		this.refs.epLan = E('span', { 'class': 'n1-endpoint-val' }, '—');
		this.refs.epPub = E('span', { 'class': 'n1-endpoint-val' }, '—');
		this.refs.epTs = E('span', { 'class': 'n1-endpoint-val' }, '—');

		this.refs.webEpPub = E('span', { 'class': 'n1-endpoint-val' }, '—');
		this.refs.webEpLan = E('span', { 'class': 'n1-endpoint-val' }, '—');
		this.refs.webEpTs = E('span', { 'class': 'n1-endpoint-val' }, '—');
		this.refs.webKeyBadge = E('span', { 'class': 'n1-ov-badge' }, '—');
		this.refs.webKeyUpdated = E('span', { 'class': 'n1-muted n1-num' }, '');

		this.refs.customKeyErr = E('div', { 'id': ids.customWkErr, 'class': 'n1-field-error', 'style': 'display:none' }, '');
		this.refs.customWebKey = E('input', {
			'id': ids.customWk,
			'type': 'password',
			'class': 'n1-input is-mono',
			'placeholder': '至少 16 位，允许字母、数字、_、-',
			'autocomplete': 'new-password',
			'spellcheck': 'false',
			'aria-describedby': ids.customWkErr
		});
		var customEyeIcon = E('span', { 'class': 'n1-icon', 'aria-hidden': 'true' }, [ n1api.icon('eye', 15) ]);
		var customEyeTxt = E('span', {}, '显示');
		var customToggleBtn = E('button', {
			'type': 'button',
			'class': 'n1-btn has-icon',
			'aria-pressed': 'false',
			'aria-label': '显示输入的自定义 Web Key',
			'click': function() {
				var show = (self.refs.customWebKey.type === 'password');
				self.refs.customWebKey.type = show ? 'text' : 'password';
				customToggleBtn.setAttribute('aria-pressed', show ? 'true' : 'false');
				customToggleBtn.setAttribute('aria-label', show ? '隐藏输入的自定义 Web Key' : '显示输入的自定义 Web Key');
				customEyeIcon.innerHTML = '';
				customEyeIcon.appendChild(n1api.icon(show ? 'eye-off' : 'eye', 15));
				customEyeTxt.textContent = show ? '隐藏' : '显示';
			}
		}, [ customEyeIcon, customEyeTxt ]);

		this.refs.gwPort = E('input', { 'id': ids.gwPort, 'type': 'number', 'class': 'n1-input is-mono n1-input-sm', 'min': '1024', 'max': '65535' });
		this.refs.webPort = E('input', { 'id': ids.webPort, 'type': 'number', 'class': 'n1-input is-mono n1-input-sm', 'min': '1024', 'max': '65535' });
		this.refs.pubUrl = E('input', { 'id': ids.pubUrl, 'type': 'text', 'class': 'n1-input is-mono', 'placeholder': 'http://192.168.5.3:3425' });
		this.refs.proxyEnabled = E('input', { 'type': 'checkbox' });
		this.refs.proxyUrl = E('input', {
			'id': ids.proxyUrl,
			'type': 'text',
			'class': 'n1-input is-mono',
			'aria-label': '出网代理地址',
			'placeholder': 'http://127.0.0.1:7890'
		});
		this.refs.noProxy = E('input', { 'id': ids.noProxy, 'type': 'text', 'class': 'n1-input is-mono' });
		this.refs.useBun = E('input', { 'type': 'checkbox' });

		this.refs.keysTbody = E('tbody', {});
		this.refs.newKeyErr = E('div', { 'id': ids.newKeyErr, 'class': 'n1-field-error', 'style': 'display:none' }, '');
		this.refs.newKeyName = E('input', {
			'id': ids.newKey,
			'type': 'text',
			'class': 'n1-input',
			'placeholder': 'home-codex',
			'aria-describedby': ids.newKeyErr
		});
		this.refs.newKeyRo = E('input', { 'type': 'checkbox' });

		this.refs.verCheckResult = E('div', { 'class': 'n1-muted n1-inline-row', 'aria-live': 'polite' }, '');
		this.refs.updRunningBadge = E('span', { 'class': 'n1-ov-badge warn', 'style': 'display:none' }, '后台更新中');
		this.refs.rollbackBtn = E('button', {
			'type': 'button',
			'class': 'n1-btn n1-btn-danger-outline has-icon',
			'click': function(ev) { self.handleRollback(ev); }
		}, [ n1api.icon('restart', 14), '回滚上一版本' ]);

		function endpointRow(label, valEl) {
			return E('div', { 'class': 'n1-endpoint-row' }, [
				E('div', { 'class': 'n1-endpoint-info' }, [
					E('span', { 'class': 'n1-endpoint-label' }, label),
					valEl
				]),
				n1api.copyButton(function() { return valEl.textContent; }, {
					ariaLabel: '复制' + label,
					toastMsg: '已复制' + label
				})
			]);
		}

		var node = E('div', { 'class': 'cbi-map n1-app n1-ov-app' }, [
			n1api.dashboardCss(),
			this.refs.shellHeader.el,
			E('div', { 'class': 'n1-ov-body' }, [
				actionBar,
				this.refs.svcStrip.el,
				kpiGrid,

				E('section', { 'class': 'n1-section', 'aria-label': 'API 与 Web 控制台接入端点' }, [
					E('div', { 'class': 'n1-section-header' }, [
						E('div', {}, [
							E('h3', {}, [ n1api.icon('sparkles', 16), '三入口接入地址（3425 API & 3430 控制台）' ]),
							E('p', { 'class': 'n1-section-desc' }, '一键复制内网 LAN、公网 Cloudflare Tunnel 或 Tailscale 接入地址。')
						])
					]),
					E('div', { 'class': 'n1-grid-2' }, [
						E('div', { 'class': 'n1-subcard' }, [
							E('div', { 'class': 'n1-subcard-head' }, [
								E('span', { 'class': 'n1-subcard-title' }, 'API 接入端点（3425）'),
								E('span', { 'class': 'n1-ov-badge info' }, 'OpenAI / Claude / Gemini')
							]),
							E('div', { 'class': 'n1-endpoint-list' }, [
								endpointRow('内网 OpenAI 端点', this.refs.epLan),
								endpointRow('公网接入端点', this.refs.epPub),
								endpointRow('Tailscale 端点', this.refs.epTs)
							])
						]),
						E('div', { 'class': 'n1-subcard' }, [
							E('div', { 'class': 'n1-subcard-head' }, [
								E('span', { 'class': 'n1-subcard-title' }, 'Web 控制台入口（3430）'),
								E('span', { 'class': 'n1-ov-badge ok' }, '需 Web Key')
							]),
							E('div', { 'class': 'n1-endpoint-list' }, [
								endpointRow('公网控制台（Cloudflare）', this.refs.webEpPub),
								endpointRow('内网控制台（LAN）', this.refs.webEpLan),
								endpointRow('Tailscale 控制台', this.refs.webEpTs)
							])
						])
					])
				]),

				E('section', { 'class': 'n1-section', 'aria-label': 'Web Key 管理' }, [
					E('div', { 'class': 'n1-section-header' }, [
						E('div', {}, [
							E('h3', {}, [ n1api.icon('key', 16), 'Web 控制台密钥管理（Web Key）' ]),
							E('p', { 'class': 'n1-section-desc' },
								'常规刷新不传输 .web-key 明文；仅在主动点击复制链接或更换密钥时按需签发，公网无 Key 访问一律返回 401。')
						]),
						E('div', { 'class': 'n1-inline-row' }, [
							this.refs.webKeyBadge,
							this.refs.webKeyUpdated
						])
					]),
					E('div', { 'class': 'n1-actions', 'style': 'padding-block-start:0' }, [
						E('button', {
							'type': 'button',
							'class': 'n1-btn n1-btn-primary has-icon',
							'click': function(ev) { self.handleRotateWebKeyRandom(ev); }
						}, [ n1api.icon('key', 14), '随机更换 Web Key' ]),
						E('button', {
							'type': 'button',
							'class': 'n1-btn has-icon',
							'click': function(ev) { self.handleRevealLoginLink('public', ev); }
						}, [ n1api.icon('copy', 14), '复制公网登录链接' ]),
						E('button', {
							'type': 'button',
							'class': 'n1-btn has-icon',
							'click': function(ev) { self.handleRevealLoginLink('lan', ev); }
						}, [ n1api.icon('copy', 14), '复制内网登录链接' ]),
						E('button', {
							'type': 'button',
							'class': 'n1-btn has-icon',
							'click': function(ev) { self.handleOpenWithKey(ev); }
						}, [ n1api.icon('external', 14), '弹窗查看 / 打开' ])
					]),
					n1api.formRow({
						label: '自定义更换 Web Key',
						forId: ids.customWk,
						control: [
							E('div', { 'class': 'n1-inline-row' }, [
								this.refs.customWebKey,
								customToggleBtn,
								E('button', {
									'type': 'button',
									'class': 'n1-btn has-icon',
									'click': function(ev) { self.handleRotateWebKeyCustom(ev); }
								}, [ n1api.icon('save', 14), '应用自定义密钥' ])
							]),
							this.refs.customKeyErr
						],
						hint: '长度 16–128 位，支持字母、数字、下划线（_）与短横线（-）。'
					})
				]),

				E('section', { 'class': 'n1-section', 'aria-label': 'Gateway Key 管理' }, [
					E('div', { 'class': 'n1-section-header' }, [
						E('div', {}, [
							E('h3', {}, [ n1api.icon('shield', 16), 'Gateway Key 管理' ]),
							E('p', { 'class': 'n1-section-desc' }, '已有密钥永不回显明文；新创建的密钥仅在弹窗中显示一次。')
						])
					]),
					E('div', { 'class': 'n1-table-wrap' }, [
						E('table', { 'class': 'n1-table' }, [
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
					]),
					n1api.formRow({
						label: '新建 Gateway Key',
						forId: ids.newKey,
						control: [
							E('div', { 'class': 'n1-inline-row' }, [
								this.refs.newKeyName,
								E('label', { 'class': 'n1-check-label' }, [ this.refs.newKeyRo, E('span', {}, '仅只读权限（配额与用量）') ]),
								E('button', {
									'type': 'button',
									'class': 'n1-btn n1-btn-primary has-icon',
									'click': function(ev) { self.handleAddKey(ev); }
								}, [ n1api.icon('plus', 14), '新建密钥' ])
							]),
							this.refs.newKeyErr
						]
					})
				]),

				E('section', { 'class': 'n1-section', 'aria-label': '运行参数配置' }, [
					E('div', { 'class': 'n1-section-header' }, [
						E('div', {}, [
							E('h3', {}, [ n1api.icon('settings', 16), '运行参数配置' ]),
							E('p', { 'class': 'n1-section-desc' }, '配置持久化至 env.conf，保存后自动校验并重启验证网关端口。')
						])
					]),
					E('div', { 'class': 'n1-form' }, [
						n1api.formRow({ label: '网关监听端口', forId: ids.gwPort, control: this.refs.gwPort }),
						n1api.formRow({ label: 'Web 控制台端口', forId: ids.webPort, control: this.refs.webPort }),
						n1api.formRow({ label: 'MAGPIE_PUBLIC_URL', forId: ids.pubUrl, control: this.refs.pubUrl }),
						n1api.formRow({
							label: '出网代理设置',
							forId: ids.proxyUrl,
							control: E('div', { 'class': 'n1-inline-row' }, [
								E('label', { 'class': 'n1-check-label' }, [ this.refs.proxyEnabled, E('span', {}, '启用出网代理') ]),
								this.refs.proxyUrl
							])
						}),
						n1api.formRow({ label: 'NO_PROXY 列表', forId: ids.noProxy, control: this.refs.noProxy }),
						n1api.formRow({
							label: 'Bun 运行时',
							control: E('label', { 'class': 'n1-check-label' }, [
								this.refs.useBun,
								E('span', {}, '启用预置 musl Bun 运行时（支持社区 Provider 插件）')
							])
						})
					]),
					E('div', { 'class': 'n1-actions' }, [
						E('button', {
							'type': 'button',
							'class': 'n1-btn n1-btn-primary has-icon',
							'click': function(ev) { self.handleSaveConfig(ev); }
						}, [ n1api.icon('save', 14), '校验并保存参数' ])
					])
				]),

				E('section', { 'class': 'n1-section', 'aria-label': '版本运维与安全回滚' }, [
					E('div', { 'class': 'n1-section-header' }, [
						E('div', {}, [
							E('h3', {}, [ n1api.icon('download', 16), '版本升级与安全回滚' ]),
							E('p', { 'class': 'n1-section-desc' }, '升级前自动保留上一版备份 magpie.prev，异常时支持一键回滚。')
						]),
						this.refs.updRunningBadge
					]),
					E('div', { 'class': 'n1-actions', 'style': 'padding-block-start:0' }, [
						E('button', {
							'type': 'button',
							'class': 'n1-btn n1-btn-primary has-icon',
							'click': function(ev) { self.handleTriggerUpdate(ev); }
						}, [ n1api.icon('download', 14), '立即更新' ]),
						E('button', {
							'type': 'button',
							'class': 'n1-btn has-icon',
							'click': function(ev) { self.handleCheckUpdate(ev); }
						}, [ n1api.icon('search', 14), '检查新版本' ]),
						this.refs.rollbackBtn
					]),
					this.refs.verCheckResult
				])
			])
		]);

		if (this.data && this.data.ok) {
			this.populate();
		}
		else {
			this.refs.svcStateBadge.className = 'n1-ov-badge info';
			this.refs.svcStateBadge.textContent = '载入状态中…';
			this.refs.keysTbody.appendChild(E('tr', {}, [
				E('td', { 'colspan': '7', 'class': 'n1-muted', 'style': 'padding:16px;text-align:center' }, '正在加载 Gateway Keys 与网关状态…')
			]));
			this.reloadData(true);
		}
		return node;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
