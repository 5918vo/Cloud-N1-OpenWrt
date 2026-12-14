'use strict';
'require baseclass';
'require fs';
'require ui';

/*
 * N1 旁路由前端共享库（luci-app-n1-netstack）
 * 统一封装 rpcd file exec 调用、Toast 提示、二次确认模态框、脱敏只写输入框与公共样式。
 */

var CTL = '/usr/libexec/n1-netstack-ctl';

return baseclass.extend({
	CTL: CTL,

	call: function(cmd, args) {
		var argv = [ cmd ].concat(args || []);
		return fs.exec(CTL, argv).then(function(res) {
			var stdout = (res && res.stdout) ? res.stdout.trim() : '';
			var stderr = (res && res.stderr) ? res.stderr.trim() : '';
			var data = null;

			if (stdout) {
				try {
					data = JSON.parse(stdout);
				}
				catch (e) {
					data = { ok: false, message: '返回数据解析失败: ' + e.message, raw: stdout };
				}
			}
			else {
				data = {
					ok: (res && res.code === 0),
					message: stderr || ('命令执行失败 (exit ' + ((res && res.code) || -1) + ')')
				};
			}

			if (res && typeof res.code === 'number')
				data._exit_code = res.code;

			return data;
		}).catch(function(err) {
			return {
				ok: false,
				message: (err && err.message) ? err.message : '无法调用 n1-netstack-ctl'
			};
		});
	},

	callJson: function(cmd, payload) {
		return this.call(cmd, [ JSON.stringify(payload || {}) ]);
	},

	SVC_META: {
		mosdns: {
			title: 'mosdns',
			subtitle: 'DNS 分流与双缓存',
			stopWarn: '停止 mosdns 将导致全屋局域网设备的 DNS 解析中断！确认立即停止？'
		},
		mihomo: {
			title: 'mihomo',
			subtitle: '代理内核与策略组',
			stopWarn: '停止 mihomo 将中断 7890 代理与 7893 透明转发境外流量。确认立即停止？'
		},
		'n1-tproxy': {
			title: 'n1-tproxy',
			subtitle: 'nftables 透明转发',
			stopWarn: '停止 n1-tproxy 将卸载 nftables 透明代理规则，局域网设备境外流量将不再透明转发。确认立即停止？'
		},
		magpie: {
			title: 'magpie',
			subtitle: '本机 AI 模型网关',
			stopWarn: '停止 magpie 将中断 3425 模型网关 API 与 3430 Web 控制台（含公网入口）。确认立即停止？'
		},
		cloudflared: {
			title: 'cloudflared',
			subtitle: 'Cloudflare 隧道',
			stopWarn: '停止 cloudflared 将断开公网域名穿透（magpie-api / magpie.5918vo.cloud）。确认立即停止？'
		},
		tailscale: {
			title: 'tailscale',
			subtitle: 'Tailscale 远程组网',
			stopWarn: '停止 tailscale 将断开本机 Tailscale 组网连接（100.x 内网访问中断）。确认立即停止？'
		}
	},

	dashboardCss: function() {
		var href = (typeof L !== 'undefined' && typeof L.resource === 'function')
			? L.resource('n1-netstack/dashboard.css')
			: '/luci-static/resources/n1-netstack/dashboard.css';
		return E('link', { 'rel': 'stylesheet', 'href': href });
	},

	copyText: function(text, okMsg) {
		var self = this;
		if (!text) return Promise.resolve(false);
		var msg = okMsg || '已复制到剪贴板';
		if (navigator.clipboard && navigator.clipboard.writeText) {
			return navigator.clipboard.writeText(text).then(function() {
				self.toast(msg, 'info');
				return true;
			}).catch(function() {
				return self._fallbackCopy(text, msg);
			});
		}
		return Promise.resolve(this._fallbackCopy(text, msg));
	},

	_fallbackCopy: function(text, msg) {
		try {
			var ta = document.createElement('textarea');
			ta.value = text;
			ta.style.position = 'fixed';
			ta.style.opacity = '0';
			document.body.appendChild(ta);
			ta.focus();
			ta.select();
			var ok = document.execCommand('copy');
			document.body.removeChild(ta);
			if (ok) {
				this.toast(msg || '已复制到剪贴板', 'info');
				return true;
			}
		}
		catch (e) {}
		this.toast('浏览器限制无法自动复制，请在弹窗中手动复制', 'warning');
		return false;
	},

	/*
	 * 统一「运行中」勾选开关组件（与「开机自启」清晰区分）：
	 *   - 取消勾选 → 弹出服务级影响提示确认 → 调用 svc-stop → 刷新
	 *   - 勾选     → 调用 svc-start → 刷新
	 */
	runningSwitch: function(svcId, opts) {
		var self = this;
		opts = opts || {};
		var meta = this.SVC_META[svcId] || { title: svcId, stopWarn: '确认立即停止 ' + svcId + '？' };
		var chk = E('input', { 'type': 'checkbox' });
		var txt = E('span', {}, opts.label || '运行中');
		var wrap = E('label', { 'class': 'n1-run-toggle is-off', 'title': '切换服务运行状态（立即启动/停止）' }, [ chk, txt ]);

		var setRunning = function(running) {
			chk.checked = !!running;
			wrap.className = 'n1-run-toggle ' + (running ? 'is-on' : 'is-off');
			txt.textContent = (opts.prefix ? (opts.prefix + ' ') : '') + (running ? '运行中' : '已停止');
		};

		chk.addEventListener('change', function() {
			var wantStart = !!chk.checked;
			if (wantStart) {
				chk.disabled = true;
				self.call('svc-start', [ svcId ]).then(function(res) {
					chk.disabled = false;
					if (!res.ok) {
						setRunning(false);
						self.toast(meta.title + ' 启动失败：' + (res.message || '未知错误'), 'danger');
					}
					else {
						setRunning(true);
						self.toast(meta.title + ' 已启动', 'info');
					}
					if (typeof opts.onChanged === 'function')
						window.setTimeout(opts.onChanged, 1200);
				});
			}
			else {
				// 先保持勾选视觉，确认后再真正停止
				setRunning(true);
				self.confirm('停止 ' + meta.title,
					meta.stopWarn,
					'确认停止', 'cbi-button-reset',
					function() {
						chk.disabled = true;
						self.call('svc-stop', [ svcId ]).then(function(res) {
							chk.disabled = false;
							if (!res.ok) {
								setRunning(true);
								self.toast(meta.title + ' 停止失败：' + (res.message || '未知错误'), 'danger');
							}
							else {
								setRunning(false);
								self.toast(meta.title + ' 已停止', 'warning');
							}
							if (typeof opts.onChanged === 'function')
								window.setTimeout(opts.onChanged, 1200);
						});
					});
			}
		});

		setRunning(!!opts.initial);

		return {
			el: wrap,
			checkbox: chk,
			setRunning: setRunning
		};
	},

	toast: function(msg, type) {
		var level = type || 'info';
		ui.addNotification(null, E('p', {}, String(msg || '')), level);
	},

	confirm: function(title, body, confirmLabel, btnClass, onConfirm) {
		var content = Array.isArray(body) ? body : [ E('p', {}, String(body || '')) ];
		var okBtn = E('button', {
			'class': 'btn cbi-button ' + (btnClass || 'cbi-button-apply'),
			'click': function() {
				okBtn.disabled = true;
				ui.hideModal();
				if (typeof onConfirm === 'function')
					onConfirm();
			}
		}, confirmLabel || '确认');

		ui.showModal(title || '确认操作', content.concat([
			E('div', { 'class': 'right', 'style': 'margin-top:12px' }, [
				E('button', { 'class': 'btn cbi-button', 'click': ui.hideModal }, '取消'),
				' ',
				okBtn
			])
		]));
	},

	/*
	 * 只写不回显的密钥/订阅输入框组件：
	 * 永不预填真实值，仅显示已配置/未配置状态与更新时间戳。
	 */
	secretInput: function(opts) {
		opts = opts || {};
		var input = E('input', {
			'type': 'password',
			'class': 'cbi-input-text n1-secret-input',
			'placeholder': opts.placeholder || '输入新值以更新（留空不修改，保存后不回显）',
			'autocomplete': 'new-password',
			'spellcheck': 'false'
		});
		var toggleBtn = E('button', {
			'type': 'button',
			'class': 'btn cbi-button',
			'click': function() {
				if (input.type === 'password') {
					input.type = 'text';
					toggleBtn.textContent = '隐藏';
				}
				else {
					input.type = 'password';
					toggleBtn.textContent = '显示输入';
				}
			}
		}, '显示输入');

		var badge = E('span', {
			'class': opts.configured ? 'label success' : 'label warning'
		}, opts.configured ? '已配置' : '未配置');

		var meta = E('span', { 'class': 'n1-muted', 'style': 'margin-left:8px' },
			opts.updatedAt ? ('最近更新：' + opts.updatedAt) : '');

		var wrap = E('div', { 'class': 'n1-secret-box' }, [
			E('div', { 'class': 'n1-secret-status' }, [
				E('span', {}, (opts.label || '凭据状态') + '：'),
				badge,
				meta
			]),
			E('div', { 'class': 'n1-inline-row' }, [
				input,
				toggleBtn
			])
		]);

		return {
			el: wrap,
			input: input,
			badge: badge,
			meta: meta,
			getValue: function() { return (input.value || '').trim(); },
			clear: function() { input.value = ''; input.type = 'password'; toggleBtn.textContent = '显示输入'; },
			setStatus: function(configured, updatedAt) {
				badge.className = configured ? 'label success' : 'label warning';
				badge.textContent = configured ? '已配置' : '未配置';
				meta.textContent = updatedAt ? ('最近更新：' + updatedAt) : '';
			}
		};
	},

	fmtKb: function(kb) {
		kb = parseInt(kb, 10) || 0;
		if (kb >= 1048576) return (kb / 1048576).toFixed(2) + ' GB';
		if (kb >= 1024) return (kb / 1024).toFixed(1) + ' MB';
		return kb + ' KB';
	},

	fmtBytes: function(bytes) {
		bytes = parseInt(bytes, 10) || 0;
		if (bytes >= 1048576) return (bytes / 1048576).toFixed(2) + ' MB';
		if (bytes >= 1024) return (bytes / 1024).toFixed(1) + ' KB';
		return bytes + ' B';
	},

	fmtAge: function(sec) {
		sec = parseInt(sec, 10);
		if (isNaN(sec) || sec < 0) return '未知';
		if (sec < 60) return sec + ' 秒前';
		if (sec < 3600) return Math.floor(sec / 60) + ' 分钟前';
		if (sec < 86400) return Math.floor(sec / 3600) + ' 小时前';
		return Math.floor(sec / 86400) + ' 天前';
	},

	fmtUptime: function(sec) {
		sec = parseInt(sec, 10) || 0;
		var d = Math.floor(sec / 86400);
		var h = Math.floor((sec % 86400) / 3600);
		var m = Math.floor((sec % 3600) / 60);
		var parts = [];
		if (d > 0) parts.push(d + ' 天');
		if (h > 0 || d > 0) parts.push(h + ' 小时');
		parts.push(m + ' 分钟');
		return parts.join(' ');
	},

	splitLines: function(text) {
		return String(text || '')
			.split(/[\r\n,]+/)
			.map(function(s) { return s.trim(); })
			.filter(function(s) { return s.length > 0 && s.charAt(0) !== '#'; });
	},

	baseStyle: function() {
		return E('style', {}, [
			'.n1-toolbar{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:10px 0}',
			'.n1-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:12px;margin:12px 0}',
			'.n1-grid-2{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:14px;margin:12px 0}',
			'.n1-grid-3{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px;margin:12px 0}',
			'.n1-card{border:1px solid rgba(127,127,127,.28);border-radius:8px;padding:12px 14px;background:rgba(127,127,127,.03)}',
			'.n1-card-head{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px}',
			'.n1-title{font-size:105%;font-weight:600}',
			'.n1-muted{opacity:.72;font-size:90%}',
			'.n1-mono{font-family:monospace;font-size:90%}',
			'.n1-actions{display:flex;flex-wrap:wrap;gap:6px;margin-top:10px;align-items:center}',
			'.n1-bar-track{height:8px;border-radius:4px;background:rgba(127,127,127,.2);overflow:hidden;margin:6px 0}',
			'.n1-bar-fill{height:100%;background:#2b7de9;transition:width .25s ease}',
			'.n1-bar-fill.warn{background:#e69b00}',
			'.n1-bar-fill.danger{background:#d93025}',
			'.n1-form-row{display:grid;grid-template-columns:180px 1fr;gap:8px 14px;align-items:start;margin:8px 0}',
			'@media(max-width:720px){.n1-form-row{grid-template-columns:1fr}}',
			'.n1-inline-row{display:flex;flex-wrap:wrap;gap:8px;align-items:center}',
			'.n1-secret-box{display:flex;flex-direction:column;gap:8px}',
			'.n1-secret-status{display:flex;flex-wrap:wrap;align-items:center;gap:6px}',
			'.n1-secret-input{flex:1;min-width:240px}',
			'.n1-textarea{width:100%;min-height:110px;font-family:monospace;font-size:90%;padding:8px;box-sizing:border-box}',
			'.n1-textarea-lg{width:100%;min-height:280px;font-family:monospace;font-size:88%;padding:8px;box-sizing:border-box}',
			'.n1-log{max-height:28em;overflow:auto;white-space:pre-wrap;word-break:break-all;font-family:monospace;font-size:88%;padding:10px;border:1px solid rgba(127,127,127,.28);border-radius:6px;background:rgba(127,127,127,.04)}',
			'.n1-table{width:100%;border-collapse:collapse;font-size:92%}',
			'.n1-table th,.n1-table td{padding:6px 8px;border-bottom:1px solid rgba(127,127,127,.2);text-align:left}',
			'.n1-pill-list{display:flex;flex-wrap:wrap;gap:6px;margin:8px 0}',
			'.n1-node-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:8px;margin-top:10px}',
			'.n1-node-card{border:1px solid rgba(127,127,127,.28);border-radius:6px;padding:8px 10px;cursor:pointer;display:flex;flex-direction:column;gap:4px}',
			'.n1-node-card.active{border-color:#2b7de9;box-shadow:0 0 0 1px #2b7de9;background:rgba(43,125,233,.08)}',
			'.n1-delay-ok{color:#188038;font-weight:600}',
			'.n1-delay-mid{color:#b06000;font-weight:600}',
			'.n1-delay-bad{color:#c5221f;font-weight:600}',
			'.n1-switch{display:inline-flex;align-items:center;gap:6px;cursor:pointer;user-select:none}',
			'.n1-details{border:1px solid rgba(127,127,127,.28);border-radius:6px;padding:10px 12px;margin:10px 0}',
			'.n1-details summary{cursor:pointer;font-weight:600}',
			'.n1-badge-gap{display:inline-flex;flex-wrap:wrap;gap:4px;align-items:center}'
		].join(''));
	}
});
