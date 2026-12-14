'use strict';
'require view';
'require ui';
'require n1-netstack.api as n1api';

/*
 * Tab 4: 模型网关（magpie）
 * 严格脱敏：常规 magpie-info 绝不回显 .web-key、.gateway-key 或已有 Gateway Key 明文；
 * Web Key 仅在管理员主动点击「复制当前登录链接」或「更换 Web Key」时按需返回并在前端临时弹窗提供一键复制。
 */

function copyText(text, msg) {
	return n1api.copyText(text, msg);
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
		var d = this.data || {};
		if (!d.ok) {
			n1api.toast('读取 Magpie 信息失败：' + (d.message || '未知错误'), 'danger');
			return;
		}

		var svc = d.service || {};
		var bun = d.bun || {};
		var ep = d.endpoints || {};
		var cfg = d.config || {};

		this.refs.runSw.setRunning(!!svc.running);
		this.refs.modAutoText.textContent = '开机自启：' + (svc.enabled ? '开' : '关');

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

		this.refs.webEpPub.textContent = ep.web_console_public || '（未在 cloudflared 配置公网控制台域名）';
		this.refs.webEpLan.textContent = ep.web_console_lan || 'http://192.168.5.3:3430';
		this.refs.webEpTs.textContent = ep.web_console_tailscale || '（Tailscale 未就绪）';

		this.refs.webKeyBadge.textContent = d.web_key_configured ? '已配置（默认隐藏）' : '未配置';
		this.refs.webKeyBadge.className = d.web_key_configured ? 'label success' : 'label warning';
		this.refs.webKeyUpdated.textContent = d.web_key_updated_at ? ('最近更新：' + d.web_key_updated_at) : '';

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

	showWebKeyModal: function(title, notice, res) {
		var wk = res.web_key || '';
		var pubLogin = res.public_login_url || '';
		var lanLogin = res.lan_login_url || '';
		var tsLogin = res.tailscale_login_url || '';
		var primaryOpen = pubLogin || lanLogin;

		var rows = [
			E('div', { 'class': 'alert-message warning' }, notice),
			E('p', { 'style': 'margin:6px 0 4px' }, [ E('strong', {}, 'Web Key：') ]),
			E('pre', { 'class': 'n1-log', 'style': 'user-select:all;max-height:4.5em;margin:0 0 8px' }, wk)
		];

		if (pubLogin) {
			rows.push(E('p', { 'style': 'margin:6px 0 4px' }, [ E('strong', {}, '公网登录链接（推荐）：') ]));
			rows.push(E('pre', { 'class': 'n1-log', 'style': 'user-select:all;max-height:4.5em;margin:0 0 8px' }, pubLogin));
		}
		if (lanLogin) {
			rows.push(E('p', { 'style': 'margin:6px 0 4px' }, [ E('strong', {}, '内网登录链接：') ]));
			rows.push(E('pre', { 'class': 'n1-log', 'style': 'user-select:all;max-height:4.5em;margin:0 0 8px' }, lanLogin));
		}
		if (tsLogin) {
			rows.push(E('p', { 'style': 'margin:6px 0 4px' }, [ E('strong', {}, 'Tailscale 登录链接：') ]));
			rows.push(E('pre', { 'class': 'n1-log', 'style': 'user-select:all;max-height:4.5em;margin:0 0 8px' }, tsLogin));
		}

		var btns = [
			E('button', {
				'type': 'button',
				'class': 'btn cbi-button',
				'click': function() { copyText(wk, '已复制 Web Key'); }
			}, '复制新 Key')
		];

		if (pubLogin) {
			btns.push(' ');
			btns.push(E('button', {
				'type': 'button',
				'class': 'btn cbi-button cbi-button-action',
				'click': function() { copyText(pubLogin, '已复制公网登录链接'); }
			}, '复制公网登录链接'));
		}
		if (lanLogin) {
			btns.push(' ');
			btns.push(E('button', {
				'type': 'button',
				'class': 'btn cbi-button',
				'click': function() { copyText(lanLogin, '已复制内网登录链接'); }
			}, '复制内网登录链接'));
		}
		if (primaryOpen) {
			btns.push(' ');
			btns.push(E('button', {
				'type': 'button',
				'class': 'btn cbi-button cbi-button-apply',
				'click': function() { window.open(primaryOpen, '_blank', 'noopener,noreferrer'); }
			}, '直接打开'));
		}
		btns.push(' ');
		btns.push(E('button', { 'type': 'button', 'class': 'btn cbi-button', 'click': ui.hideModal }, '关闭'));

		rows.push(E('div', { 'class': 'right', 'style': 'margin-top:12px;display:flex;flex-wrap:wrap;justify-content:flex-end;gap:6px' }, btns));
		ui.showModal(title, rows);
	},

	handleRotateWebKeyRandom: function(ev) {
		var self = this;
		n1api.confirm('一键随机更换 Web Key',
			'将随机生成 32 位强十六进制新 Web Key，原子写入 .web-key（chmod 600）并平滑重启 Magpie。旧浏览器登录态将失效。确认更换？',
			'确认更换', 'cbi-button-apply',
			function() {
				ev.target.disabled = true;
				n1api.call('magpie-webkey-rotate').then(function(res) {
					ev.target.disabled = false;
					if (!res.ok) {
						n1api.toast(res.message || '更换 Web Key 失败', 'danger');
						return;
					}
					self.reloadData();
					self.showWebKeyModal(
						'Web Key 已随机更换并生效',
						'新 Web Key 已原子落盘并重启生效（后端不记录日志）。请立即复制保存或直接打开登录。',
						res
					);
				});
			});
	},

	handleRotateWebKeyCustom: function(ev) {
		var self = this;
		var val = (this.refs.customWebKey.value || '').trim();
		if (val.length < 16 || val.length > 128) {
			n1api.toast('自定义 Web Key 长度须在 16 ~ 128 位之间', 'warning');
			return;
		}
		if (!/^[A-Za-z0-9_-]{16,128}$/.test(val)) {
			n1api.toast('自定义 Web Key 仅允许字母、数字、下划线(_)与短横线(-)', 'warning');
			return;
		}

		n1api.confirm('应用自定义 Web Key',
			'将原子写入自定义 Web Key（chmod 600）并平滑重启 Magpie。确认继续？',
			'确认更换', 'cbi-button-apply',
			function() {
				ev.target.disabled = true;
				n1api.callJson('magpie-webkey-rotate', { key: val }).then(function(res) {
					ev.target.disabled = false;
					if (!res.ok) {
						n1api.toast(res.message || '更换 Web Key 失败', 'danger');
						return;
					}
					self.refs.customWebKey.value = '';
					self.refs.customWebKey.type = 'password';
					self.reloadData();
					self.showWebKeyModal(
						'自定义 Web Key 已生效',
						'新 Web Key 已原子写入并重启生效（后端不写日志）。可一键复制登录链接或直接打开控制台。',
						res
					);
				});
			});
	},

	handleRevealLoginLink: function(target, ev) {
		var self = this;
		ev.target.disabled = true;
		n1api.call('magpie-webkey-reveal').then(function(res) {
			ev.target.disabled = false;
			if (!res.ok) {
				n1api.toast(res.message || '读取 Web Key 失败', 'danger');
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
				n1api.toast('当前未检测到可用的' + label + '，请在弹窗中查看其他入口', 'warning');
				self.showWebKeyModal('当前控制台登录信息', '请妥善保管含 ?k= 的登录链接，切勿外泄。', res);
				return;
			}

			copyText(url, '已复制当前' + label).then(function(ok) {
				if (!ok || target === 'modal') {
					self.showWebKeyModal('当前控制台登录信息', '请妥善保管含 ?k= 的登录链接，关闭后页面不再保留明文。', res);
				}
			});
		});
	},

	handleOpenWithKey: function(ev) {
		var self = this;
		ev.target.disabled = true;
		n1api.call('magpie-webkey-reveal').then(function(res) {
			ev.target.disabled = false;
			if (!res.ok) {
				n1api.toast(res.message || '读取 Web Key 失败', 'danger');
				return;
			}
			self.showWebKeyModal('当前控制台登录信息', '仅本次点击按需读取 .web-key，关闭弹窗后页面不再保留明文。', res);
		});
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

		this.refs.runSw = n1api.runningSwitch('magpie', {
			prefix: 'magpie',
			initial: false,
			onChanged: function() { self.reloadData(); }
		});
		this.refs.modAutoText = E('span', { 'class': 'n1-muted' }, '');

		this.refs.svcBadge = E('span', { 'class': 'label' }, '—');
		this.refs.svcMeta = E('div', { 'class': 'n1-mono', 'style': 'margin:6px 0' }, '');
		this.refs.svcPorts = E('div', { 'class': 'n1-muted n1-mono' }, '');
		this.refs.gwBadge = E('span', { 'class': 'label' }, '—');
		this.refs.webBadge = E('span', { 'class': 'label' }, '—');
		this.refs.bunMeta = E('div', { 'class': 'n1-muted n1-mono', 'style': 'margin-top:8px' }, '');

		this.refs.epLan = E('code', { 'class': 'n1-mono' }, '—');
		this.refs.epPub = E('code', { 'class': 'n1-mono' }, '—');
		this.refs.epTs = E('code', { 'class': 'n1-mono' }, '—');

		this.refs.webEpPub = E('code', { 'class': 'n1-mono' }, '—');
		this.refs.webEpLan = E('code', { 'class': 'n1-mono' }, '—');
		this.refs.webEpTs = E('code', { 'class': 'n1-mono' }, '—');
		this.refs.webKeyBadge = E('span', { 'class': 'label' }, '—');
		this.refs.webKeyUpdated = E('span', { 'class': 'n1-muted', 'style': 'margin-left:6px' }, '');
		this.refs.customWebKey = E('input', {
			'type': 'password',
			'class': 'cbi-input-text',
			'style': 'min-width:240px;flex:1',
			'placeholder': '输入自定义 Web Key（≥16 位，仅字母/数字/_/-）',
			'autocomplete': 'new-password',
			'spellcheck': 'false'
		});
		var customToggleBtn = E('button', {
			'type': 'button',
			'class': 'btn cbi-button',
			'click': function() {
				if (self.refs.customWebKey.type === 'password') {
					self.refs.customWebKey.type = 'text';
					customToggleBtn.textContent = '隐藏';
				}
				else {
					self.refs.customWebKey.type = 'password';
					customToggleBtn.textContent = '显示';
				}
			}
		}, '显示');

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
					'class': 'btn cbi-button n1-btn-sm',
					'click': function() { copyText(codeEl.textContent); }
				}, '复制')
			]);
		}

		var node = E('div', { 'class': 'cbi-map' }, [
			n1api.baseStyle(),
			n1api.dashboardCss(),
			E('h2', {}, 'Magpie 模型网关'),

			E('div', { 'class': 'n1-mod-bar' }, [
				E('div', { 'class': 'n1-mod-bar-item' }, [
					this.refs.runSw.el,
					this.refs.modAutoText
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
							E('span', { 'class': 'n1-title' }, 'API 接入端点（3425）')
						]),
						endpointRow('内网 OpenAI 端点', this.refs.epLan),
						endpointRow('公网接入端点', this.refs.epPub),
						endpointRow('Tailscale 端点', this.refs.epTs)
					])
				])
			]),

			E('div', { 'class': 'cbi-section' }, [
				E('div', { 'class': 'n1-card-head' }, [
					E('h3', { 'style': 'margin:0' }, 'Web 控制台入口与 Web Key 管理（3430）'),
					E('div', { 'class': 'n1-badge-gap' }, [
						this.refs.webKeyBadge,
						this.refs.webKeyUpdated
					])
				]),
				E('p', { 'class': 'n1-muted', 'style': 'margin:4px 0 8px' },
					'常规刷新绝不传输 .web-key 明文；仅在点击下方「复制登录链接」或「更换 Web Key」时按需在 LuCI 管理员会话内签发，公网无 Key 访问一律返回 401。'),
				E('div', { 'class': 'n1-card', 'style': 'margin-bottom:10px' }, [
					endpointRow('公网控制台（Cloudflare）', this.refs.webEpPub),
					endpointRow('内网控制台（LAN）', this.refs.webEpLan),
					endpointRow('Tailscale 控制台', this.refs.webEpTs),
					E('div', { 'class': 'n1-actions' }, [
						E('button', {
							'type': 'button',
							'class': 'btn cbi-button cbi-button-action',
							'click': function(ev) { self.handleRevealLoginLink('public', ev); }
						}, '复制当前公网登录链接'),
						E('button', {
							'type': 'button',
							'class': 'btn cbi-button',
							'click': function(ev) { self.handleRevealLoginLink('lan', ev); }
						}, '复制当前内网登录链接'),
						E('button', {
							'type': 'button',
							'class': 'btn cbi-button',
							'click': function(ev) { self.handleOpenWithKey(ev); }
						}, '弹窗查看 / 一键打开'),
						E('button', {
							'type': 'button',
							'class': 'btn cbi-button cbi-button-apply',
							'click': function(ev) { self.handleRotateWebKeyRandom(ev); }
						}, '一键随机更换 Web Key')
					])
				]),
				E('div', { 'class': 'n1-form-row' }, [
					E('label', {}, '自定义更换 Web Key'),
					E('div', { 'class': 'n1-inline-row' }, [
						this.refs.customWebKey,
						customToggleBtn,
						E('button', {
							'type': 'button',
							'class': 'btn cbi-button cbi-button-apply',
							'click': function(ev) { self.handleRotateWebKeyCustom(ev); }
						}, '自定义更换 Web Key')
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
