'use strict';
'require view';
'require ui';
'require n1-netstack.api as n1api';

/*
 * Tab 4: 模型网关（magpie）
 * 严格脱敏：绝不回显 .web-key、.gateway-key 或已有 Gateway Key 明文；
 * 新建 Key 仅在本次响应弹窗中展示一次供复制。
 */

function copyText(text) {
	if (!text) return;
	if (navigator.clipboard && navigator.clipboard.writeText) {
		navigator.clipboard.writeText(text).then(function() {
			n1api.toast('已复制到剪贴板', 'info');
		}).catch(function() {
			fallbackCopy(text);
		});
	}
	else {
		fallbackCopy(text);
	}
}

function fallbackCopy(text) {
	try {
		var ta = document.createElement('textarea');
		ta.value = text;
		ta.style.position = 'fixed';
		ta.style.opacity = '0';
		document.body.appendChild(ta);
		ta.focus();
		ta.select();
		document.execCommand('copy');
		document.body.removeChild(ta);
		n1api.toast('已复制到剪贴板', 'info');
	}
	catch (e) {
		n1api.toast('浏览器限制无法自动复制，请手动选择复制', 'warning');
	}
}

return view.extend({
	data: null,
	refs: {},

	load: function() {
		return n1api.call('magpie-info');
	},

	reloadData: function() {
		var self = this;
		return n1api.call('magpie-info').then(function(d) {
			self.data = d;
			self.populate();
			return d;
		});
	},

	populate: function() {
		var self = this;
		var d = this.data || {};
		if (!d.ok) {
			n1api.toast('读取 Magpie 信息失败：' + (d.message || '未知错误'), 'danger');
			return;
		}

		var svc = d.service || {};
		var bun = d.bun || {};
		var ep = d.endpoints || {};
		var cfg = d.config || {};

		this.refs.svcBadge.textContent = svc.running ? '在线' : '离线';
		this.refs.svcBadge.className = svc.running ? 'label success' : 'label danger';
		this.refs.svcMeta.textContent = '版本：' + (d.version || 'unknown')
			+ ' · PID：' + (svc.pid || '—')
			+ ' · 内存：' + (svc.running ? n1api.fmtKb(svc.rss_kb) : '—');
		this.refs.svcPorts.textContent = '监听端口：' + ((svc.ports && svc.ports.length) ? svc.ports.join(', ') : '—')
			+ ' · 开机自启：' + (svc.enabled ? '开' : '关');

		this.refs.gwBadge.textContent = d.gateway_ok ? ('3425 正常 (' + (d.model_count || 0) + ' 模型)') : '网关未就绪';
		this.refs.gwBadge.className = d.gateway_ok ? 'label success' : 'label warning';
		this.refs.webBadge.textContent = d.web_ok ? '控制台在线' : '控制台离线';
		this.refs.webBadge.className = d.web_ok ? 'label success' : 'label warning';
		this.refs.bunMeta.textContent = 'Bun 运行时：' + (bun.installed ? ('v' + bun.version) : '未安装')
			+ ' · 上一版备份 (magpie.prev)：' + (d.prev_exists ? ('可用' + (d.prev_version ? ' (' + d.prev_version + ')' : '')) : '无');

		this.refs.epLan.textContent = ep.lan || '—';
		this.refs.epPub.textContent = ep.public || '—';
		this.refs.epTs.textContent = ep.tailscale || '（Tailscale 未就绪）';
		this.refs.webConsoleBtn.onclick = function() {
			if (ep.web_console) window.open(ep.web_console, '_blank', 'noopener,noreferrer');
		};

		this.refs.gwPort.value = cfg.gateway_port || 3425;
		this.refs.webPort.value = cfg.web_port || 3430;
		this.refs.pubUrl.value = cfg.public_url || '';
		this.refs.proxyEnabled.checked = cfg.proxy_enabled !== false;
		this.refs.proxyUrl.value = cfg.proxy_url || 'http://127.0.0.1:7890';
		this.refs.noProxy.value = cfg.no_proxy || '';
		this.refs.useBun.checked = cfg.use_bun !== false;

		this.refs.rollbackBtn.disabled = !d.prev_exists;
		this.refs.updRunningBadge.style.display = d.update_running ? '' : 'none';

		this.renderKeys(d.keys || []);
	},

	renderKeys: function(keys) {
		var self = this;
		this.refs.keysTbody.innerHTML = '';
		if (!keys.length) {
			this.refs.keysTbody.appendChild(E('tr', {}, [
				E('td', { 'colspan': '7', 'class': 'n1-muted' }, '暂无 Gateway Key')
			]));
			return;
		}
		keys.forEach(function(k) {
			var isLast = (keys.length <= 1);
			self.refs.keysTbody.appendChild(E('tr', {}, [
				E('td', { 'style': 'font-weight:600' }, k.name || '—'),
				E('td', { 'class': 'n1-mono n1-muted' }, k.id || '—'),
				E('td', {}, E('span', { 'class': (k.state === 'enabled') ? 'label success' : 'label warning' }, k.state || '—')),
				E('td', { 'class': 'n1-mono' }, k.access || 'full'),
				E('td', { 'class': 'n1-mono' }, k.models || 'all'),
				E('td', { 'class': 'n1-mono' }, k.accounts || 'all'),
				E('td', {}, E('button', {
					'class': 'btn cbi-button cbi-button-reset',
					'style': 'padding:2px 8px;font-size:86%',
					'click': function() { self.handleRevokeKey(k, isLast); }
				}, '吊销'))
			]));
		});
	},

	handleSaveConfig: function(ev) {
		var self = this;
		var payload = {
			gateway_port: parseInt(this.refs.gwPort.value, 10) || 3425,
			web_port: parseInt(this.refs.webPort.value, 10) || 3430,
			public_url: (this.refs.pubUrl.value || '').trim(),
			proxy_enabled: !!this.refs.proxyEnabled.checked,
			proxy_url: (this.refs.proxyUrl.value || '').trim(),
			no_proxy: (this.refs.noProxy.value || '').trim(),
			use_bun: !!this.refs.useBun.checked
		};

		n1api.confirm('保存 Magpie 运行参数',
			'将校验参数合法性、写入持久化 env.conf（留 .bak 备份）并重启 Magpie 验证网关存活，失败自动回滚。确认保存？',
			'校验并生效', 'cbi-button-apply',
			function() {
				ev.target.disabled = true;
				n1api.callJson('magpie-save-config', payload).then(function(res) {
					ev.target.disabled = false;
					n1api.toast(res.message || (res.ok ? '已保存生效' : '失败'), res.ok ? 'info' : 'danger');
					if (res.ok) return self.reloadData();
				});
			});
	},

	handleAddKey: function(ev) {
		var self = this;
		var name = (this.refs.newKeyName.value || '').trim();
		var readOnly = !!this.refs.newKeyRo.checked;
		if (!name) {
			n1api.toast('请输入新 Gateway Key 名称（例如 laptop-codex）', 'warning');
			return;
		}
		ev.target.disabled = true;
		n1api.callJson('magpie-key-add', { name: name, read_only: readOnly }).then(function(res) {
			ev.target.disabled = false;
			if (!res.ok) {
				n1api.toast(res.message || '新建 Key 失败', 'danger');
				return;
			}
			self.refs.newKeyName.value = '';
			self.refs.newKeyRo.checked = false;
			self.reloadData();

			var onceKey = res.once_key || '';
			ui.showModal('Gateway Key 已创建（仅展示本次）', [
				E('div', { 'class': 'alert-message warning' },
					'请立即复制并妥善保存此密钥。关闭本窗口后，前端与后端均不再回显明文。'),
				E('p', {}, [ E('strong', {}, '名称：'), document.createTextNode(res.name || name) ]),
				E('pre', { 'class': 'n1-log', 'style': 'user-select:all;max-height:6em' }, onceKey || '（未解析到密钥文本）'),
				E('div', { 'class': 'right', 'style': 'margin-top:12px' }, [
					E('button', {
						'class': 'btn cbi-button cbi-button-action',
						'click': function() { copyText(onceKey); }
					}, '一键复制 Key'),
					' ',
					E('button', { 'class': 'btn cbi-button', 'click': ui.hideModal }, '我已保存，关闭')
				])
			]);
		});
	},

	handleRevokeKey: function(keyItem, isLast) {
		var self = this;
		var msg = '确认吊销 Gateway Key「' + keyItem.name + '」（ID: ' + keyItem.id + '）？吊销后使用该 Key 的客户端将立即收到 401。';
		n1api.confirm('吊销 Gateway Key', msg, '确认吊销', 'cbi-button-reset', function() {
			n1api.callJson('magpie-key-remove', { id: keyItem.id, force: false }).then(function(res) {
				if (res.require_force) {
					n1api.confirm('高危强确认：唯一 Gateway Key',
						[
							E('div', { 'class': 'alert-message danger' },
								'警告：「' + keyItem.name + '」是当前仅存的最后一个 Gateway Key！强行吊销将导致所有已配置客户端无法访问网关。'),
							E('p', {}, '若确认强制删除，请点击下方「强制吊销」。')
						],
						'强制吊销', 'cbi-button-reset',
						function() {
							n1api.callJson('magpie-key-remove', { id: keyItem.id, force: true }).then(function(r2) {
								n1api.toast(r2.message || (r2.ok ? '已吊销' : '失败'), r2.ok ? 'info' : 'danger');
								if (r2.ok) self.reloadData();
							});
						});
					return;
				}
				n1api.toast(res.message || (res.ok ? '已吊销' : '失败'), res.ok ? 'info' : 'danger');
				if (res.ok) self.reloadData();
			});
		});
	},

	handleCheckUpdate: function(ev) {
		var self = this;
		ev.target.disabled = true;
		this.refs.verCheckResult.textContent = '正在查询 GitHub Releases 最新版本…';
		n1api.call('magpie-check').then(function(res) {
			ev.target.disabled = false;
			if (!res.ok) {
				self.refs.verCheckResult.innerHTML = '';
				self.refs.verCheckResult.appendChild(E('span', { 'class': 'label danger' }, '检查失败'));
				self.refs.verCheckResult.appendChild(document.createTextNode(' ' + (res.message || '')));
				return;
			}
			self.refs.verCheckResult.innerHTML = '';
			if (res.update_available) {
				self.refs.verCheckResult.appendChild(E('span', { 'class': 'label warning' }, '有新版本'));
				self.refs.verCheckResult.appendChild(document.createTextNode(' 当前 ' + res.current_version + ' → 最新 ' + res.latest_version));
			}
			else {
				self.refs.verCheckResult.appendChild(E('span', { 'class': 'label success' }, '已是最新'));
				self.refs.verCheckResult.appendChild(document.createTextNode(' 当前版本 ' + res.current_version));
			}
		});
	},

	handleTriggerUpdate: function(ev) {
		var self = this;
		n1api.confirm('立即更新 Magpie',
			'将在后台异步执行 update-magpie.sh --now（校验 ELF 与版本号、备份 magpie.prev、原子切换，健康检查失败自动回滚）。更新日志可在「运维与日志」Tab 查看。确认继续？',
			'开始更新', 'cbi-button-apply',
			function() {
				ev.target.disabled = true;
				n1api.call('magpie-update').then(function(res) {
					ev.target.disabled = false;
					n1api.toast(res.message || '已触发更新', res.ok ? 'info' : 'warning');
					self.reloadData();
				});
			});
	},

	handleRollback: function(ev) {
		var self = this;
		n1api.confirm('回滚 Magpie 至上一版本',
			'将使用 /mnt/mmcblk2p4/model-gateway/bin/magpie.prev 替换当前二进制并重启验证 3425 网关健康。确认回滚？',
			'确认回滚', 'cbi-button-reset',
			function() {
				ev.target.disabled = true;
				n1api.call('magpie-rollback').then(function(res) {
					ev.target.disabled = false;
					n1api.toast(res.message || (res.ok ? '回滚成功' : '回滚失败'), res.ok ? 'info' : 'danger');
					if (res.ok) self.reloadData();
				});
			});
	},

	render: function(initialData) {
		var self = this;
		this.data = initialData || {};
		this.refs = {};

		this.refs.svcBadge = E('span', { 'class': 'label' }, '—');
		this.refs.svcMeta = E('div', { 'class': 'n1-mono', 'style': 'margin:6px 0' }, '');
		this.refs.svcPorts = E('div', { 'class': 'n1-muted n1-mono' }, '');
		this.refs.gwBadge = E('span', { 'class': 'label' }, '—');
		this.refs.webBadge = E('span', { 'class': 'label' }, '—');
		this.refs.bunMeta = E('div', { 'class': 'n1-muted n1-mono', 'style': 'margin-top:8px' }, '');

		this.refs.epLan = E('code', { 'class': 'n1-mono' }, '—');
		this.refs.epPub = E('code', { 'class': 'n1-mono' }, '—');
		this.refs.epTs = E('code', { 'class': 'n1-mono' }, '—');
		this.refs.webConsoleBtn = E('button', { 'class': 'btn cbi-button cbi-button-action' }, '打开 Magpie 原生控制台（3430）');

		this.refs.gwPort = E('input', { 'type': 'number', 'class': 'cbi-input-text', 'min': '1024', 'max': '65535' });
		this.refs.webPort = E('input', { 'type': 'number', 'class': 'cbi-input-text', 'min': '1024', 'max': '65535' });
		this.refs.pubUrl = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'placeholder': 'http://192.168.5.3:3425' });
		this.refs.proxyEnabled = E('input', { 'type': 'checkbox' });
		this.refs.proxyUrl = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'placeholder': 'http://127.0.0.1:7890' });
		this.refs.noProxy = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'style': 'width:100%' });
		this.refs.useBun = E('input', { 'type': 'checkbox' });

		this.refs.keysTbody = E('tbody', {});
		this.refs.newKeyName = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'placeholder': '新 Key 名称，如 home-codex' });
		this.refs.newKeyRo = E('input', { 'type': 'checkbox' });

		this.refs.verCheckResult = E('span', { 'class': 'n1-muted' }, '');
		this.refs.updRunningBadge = E('span', { 'class': 'label warning', 'style': 'display:none' }, '后台更新中');
		this.refs.rollbackBtn = E('button', {
			'class': 'btn cbi-button cbi-button-reset',
			'click': function(ev) { self.handleRollback(ev); }
		}, '一键回滚上一版');

		function endpointRow(label, codeEl) {
			return E('div', { 'class': 'n1-inline-row', 'style': 'justify-content:space-between;padding:4px 0;border-bottom:1px solid rgba(127,127,127,.15)' }, [
				E('span', {}, [ E('strong', {}, label + '：'), codeEl ]),
				E('button', {
					'type': 'button',
					'class': 'btn cbi-button',
					'style': 'padding:2px 8px;font-size:85%',
					'click': function() { copyText(codeEl.textContent); }
				}, '复制')
			]);
		}

		var node = E('div', { 'class': 'cbi-map' }, [
			n1api.baseStyle(),
			E('h2', {}, 'Magpie 模型网关'),

			E('div', { 'class': 'cbi-section' }, [
				E('div', { 'class': 'n1-grid-2' }, [
					E('div', { 'class': 'n1-card' }, [
						E('div', { 'class': 'n1-card-head' }, [
							E('span', { 'class': 'n1-title' }, '运行状态与运行时'),
							this.refs.svcBadge
						]),
						this.refs.svcMeta,
						this.refs.svcPorts,
						E('div', { 'class': 'n1-badge-gap', 'style': 'margin-top:8px' }, [
							this.refs.gwBadge,
							this.refs.webBadge
						]),
						this.refs.bunMeta
					]),
					E('div', { 'class': 'n1-card' }, [
						E('div', { 'class': 'n1-card-head' }, [
							E('span', { 'class': 'n1-title' }, 'API 接入端点'),
							E('button', { 'class': 'btn cbi-button', 'click': function() { self.reloadData(); } }, '刷新')
						]),
						endpointRow('内网 OpenAI 端点', this.refs.epLan),
						endpointRow('公网接入端点', this.refs.epPub),
						endpointRow('Tailscale 端点', this.refs.epTs),
						E('div', { 'class': 'n1-actions' }, [
							this.refs.webConsoleBtn,
							E('span', { 'class': 'n1-muted' }, '（不附带 .web-key，请按需在原生页登录）')
						])
					])
				])
			]),

			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, '运行参数自定义（持久化至 env.conf）'),
				E('div', { 'class': 'n1-form-row' }, [ E('label', {}, '网关监听端口'), this.refs.gwPort ]),
				E('div', { 'class': 'n1-form-row' }, [ E('label', {}, 'Web 控制台端口'), this.refs.webPort ]),
				E('div', { 'class': 'n1-form-row' }, [ E('label', {}, 'MAGPIE_PUBLIC_URL'), this.refs.pubUrl ]),
				E('div', { 'class': 'n1-form-row' }, [
					E('label', {}, '出网代理设置'),
					E('div', { 'class': 'n1-inline-row' }, [
						E('label', { 'class': 'n1-switch' }, [ this.refs.proxyEnabled, E('span', {}, '启用代理') ]),
						this.refs.proxyUrl
					])
				]),
				E('div', { 'class': 'n1-form-row' }, [ E('label', {}, 'NO_PROXY 列表'), this.refs.noProxy ]),
				E('div', { 'class': 'n1-form-row' }, [
					E('label', {}, 'Bun 宿主运行时'),
					E('label', { 'class': 'n1-switch' }, [ this.refs.useBun, E('span', {}, '启用预置 musl Bun 运行时（支持社区 Provider 插件）') ])
				]),
				E('div', { 'class': 'n1-actions' }, [
					E('button', {
						'class': 'btn cbi-button cbi-button-apply',
						'click': function(ev) { self.handleSaveConfig(ev); }
					}, '校验并保存运行参数')
				])
			]),

			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, 'Gateway Key 管理（旧 Key 永不回显明文）'),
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
				]),
				E('div', { 'class': 'n1-toolbar', 'style': 'margin-top:12px' }, [
					this.refs.newKeyName,
					E('label', { 'class': 'n1-switch' }, [ this.refs.newKeyRo, E('span', {}, '仅只读（配额/用量）') ]),
					E('button', {
						'class': 'btn cbi-button cbi-button-apply',
						'click': function(ev) { self.handleAddKey(ev); }
					}, '新建 Gateway Key')
				])
			]),

			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, '版本运维与安全回滚'),
				E('div', { 'class': 'n1-toolbar' }, [
					E('button', {
						'class': 'btn cbi-button cbi-button-action',
						'click': function(ev) { self.handleCheckUpdate(ev); }
					}, '检查更新'),
					E('button', {
						'class': 'btn cbi-button cbi-button-apply',
						'click': function(ev) { self.handleTriggerUpdate(ev); }
					}, '立即更新'),
					this.refs.rollbackBtn,
					this.refs.updRunningBadge
				]),
				E('div', { 'style': 'margin-top:6px' }, [ this.refs.verCheckResult ])
			])
		]);

		this.populate();
		return node;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
