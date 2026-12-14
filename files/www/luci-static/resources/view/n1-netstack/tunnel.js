'use strict';
'require view';
'require n1-netstack.api as n1api';

/*
 * Tab 5: 内网穿透与远程组网（cloudflared & tailscale）
 * 严格脱敏：绝不回显 .tunnel-token、credentials 私钥或真实 tunnel UUID；
 * Ingress 保存前强制通过 cloudflared tunnel --config /tmp/cf-test.yml ingress validate 校验。
 */

return view.extend({
	data: null,
	ingressRows: [],
	refs: {},

	load: function() {
		return n1api.call('tunnel-info');
	},

	reloadData: function() {
		var self = this;
		return n1api.call('tunnel-info').then(function(d) {
			self.data = d;
			self.populate();
			return d;
		});
	},

	populate: function() {
		var d = this.data || {};
		if (!d.ok) {
			n1api.toast('读取隧道与组网信息失败：' + (d.message || '未知错误'), 'danger');
			return;
		}

		var cf = d.cloudflared || {};
		var cfSvc = cf.service || {};
		this.refs.cfRunSw.setRunning(!!cfSvc.running);
		this.refs.cfBadge.textContent = cfSvc.running ? '在线' : '离线';
		this.refs.cfBadge.className = cfSvc.running ? 'label success' : 'label danger';
		this.refs.cfMeta.textContent = '版本：' + (cf.version || 'unknown')
			+ ' · PID：' + (cfSvc.pid || '—')
			+ ' · 内存：' + (cfSvc.running ? n1api.fmtKb(cfSvc.rss_kb) : '—')
			+ ' · HA 连接数：' + (cf.ha_connections || 0)
			+ ' · 开机自启：' + (cfSvc.enabled ? '开' : '关');
		this.refs.cfModeBadge.textContent = '模式：' + (cf.mode === 'token' ? 'Tunnel Token' : (cf.mode === 'credentials' ? '本地凭据 config.yml' : '未配置'));
		this.refs.cfCredsBadge.textContent = cf.credentials_configured ? '本地 credentials：已就绪' : '本地 credentials：未配置';
		this.refs.cfCredsBadge.className = cf.credentials_configured ? 'label success' : 'label warning';

		this.refs.cfMode.value = (cf.mode === 'token') ? 'token' : 'credentials';
		this.refs.cfProtocol.value = cf.protocol || 'http2';
		this.refs.cfTokenWidget.setStatus(!!cf.token_configured, cf.token_updated_at || '');

		this.ingressRows = (cf.ingress || []).map(function(item) {
			return { hostname: item.hostname || '', service: item.service || '' };
		});
		this.renderIngressTable();

		var ts = d.tailscale || {};
		var tsSvc = ts.service || {};
		var tsSt = ts.status || {};
		var tsUci = ts.uci || {};
		var tsPrefs = ts.prefs || {};

		this.refs.tsRunSw.setRunning(!!tsSvc.running);
		this.refs.tsBadge.textContent = tsSvc.running ? ('在线 (' + (tsSt.state || 'Running') + ')') : '离线';
		this.refs.tsBadge.className = (tsSvc.running && tsSt.state === 'Running') ? 'label success' : 'label warning';
		this.refs.tsMeta.textContent = '节点名：' + (tsSt.hostname || '—')
			+ ' · PID：' + (tsSvc.pid || '—')
			+ ' · 内存：' + (tsSvc.running ? n1api.fmtKb(tsSvc.rss_kb) : '—')
			+ ' · 开机自启：' + (tsSvc.enabled ? '开' : '关');
		this.refs.tsIps.textContent = 'Tailscale IP：' + ((tsSt.ips && tsSt.ips.length) ? tsSt.ips.join(', ') : '—')
			+ ' · fw_mode：' + (tsUci.fw_mode || 'nftables')
			+ ' · 端口：' + (tsUci.port || 41641);

		this.refs.tsFwMode.value = tsUci.fw_mode || 'nftables';
		this.refs.tsPort.value = tsUci.port || 41641;
		this.refs.tsExitNode.checked = !!tsPrefs.advertise_exit_node;
		this.refs.tsRoutes.value = (tsPrefs.advertise_routes || []).join(', ');
		this.refs.tsAcceptRoutes.checked = !!tsPrefs.accept_routes;
		this.refs.tsAcceptDns.checked = !!tsPrefs.accept_dns;

		this.renderPeers(tsSt.peers || []);
	},

	renderIngressTable: function() {
		var self = this;
		this.refs.ingTbody.innerHTML = '';

		if (!this.ingressRows.length) {
			this.refs.ingTbody.appendChild(E('tr', {}, [
				E('td', { 'colspan': '3', 'class': 'n1-muted' }, '当前无域名映射规则（点击「添加映射条目」新增，末尾 http_status:404 兜底会自动保留）')
			]));
			return;
		}

		this.ingressRows.forEach(function(row, idx) {
			var hInput = E('input', {
				'type': 'text',
				'class': 'cbi-input-text',
				'style': 'width:100%',
				'placeholder': '如 api.example.com',
				'value': row.hostname,
				'input': function(ev) { row.hostname = ev.target.value; }
			});
			var sInput = E('input', {
				'type': 'text',
				'class': 'cbi-input-text',
				'style': 'width:100%',
				'placeholder': '如 http://127.0.0.1:3425',
				'value': row.service,
				'input': function(ev) { row.service = ev.target.value; }
			});
			self.refs.ingTbody.appendChild(E('tr', {}, [
				E('td', {}, hInput),
				E('td', {}, sInput),
				E('td', {}, E('button', {
					'type': 'button',
					'class': 'btn cbi-button cbi-button-reset',
					'style': 'padding:2px 8px;font-size:85%',
					'click': function() {
						self.ingressRows.splice(idx, 1);
						self.renderIngressTable();
					}
				}, '删除'))
			]));
		});
	},

	renderPeers: function(peers) {
		var self = this;
		this.refs.peersTbody.innerHTML = '';
		if (!peers.length) {
			this.refs.peersTbody.appendChild(E('tr', {}, [
				E('td', { 'colspan': '4', 'class': 'n1-muted' }, '暂无 Peer 节点信息')
			]));
			return;
		}
		peers.forEach(function(p) {
			self.refs.peersTbody.appendChild(E('tr', {}, [
				E('td', { 'style': 'font-weight:600' }, p.host || '—'),
				E('td', { 'class': 'n1-mono' }, (p.ips || []).join(', ') || '—'),
				E('td', { 'class': 'n1-muted' }, p.os || '—'),
				E('td', {}, E('span', { 'class': p.online ? 'label success' : 'label' }, p.online ? '在线' : '离线'))
			]));
		});
	},

	handleSaveCf: function(ev) {
		var self = this;
		var cleanedIngress = this.ingressRows
			.map(function(r) { return { hostname: (r.hostname || '').trim(), service: (r.service || '').trim() }; })
			.filter(function(r) { return r.hostname || r.service; });

		var payload = {
			mode: this.refs.cfMode.value,
			protocol: this.refs.cfProtocol.value,
			tunnel_token: this.refs.cfTokenWidget.getValue(),
			ingress: cleanedIngress
		};

		n1api.confirm('保存 Cloudflare Tunnel 配置',
			'将按 4 步事务先写临时配置并执行 cloudflared tunnel ingress validate 严格校验，通过后留存 .bak 备份并平滑重启 cloudflared（失败自动回滚）。确认继续？',
			'预检并生效', 'cbi-button-apply',
			function() {
				ev.target.disabled = true;
				n1api.callJson('tunnel-save-cf', payload).then(function(res) {
					ev.target.disabled = false;
					self.refs.cfTokenWidget.clear();
					n1api.toast(res.message || (res.ok ? '已生效' : '失败'), res.ok ? 'info' : 'danger');
					if (res.ok) return self.reloadData();
				});
			});
	},

	handleSaveTs: function(ev) {
		var self = this;
		var payload = {
			fw_mode: this.refs.tsFwMode.value,
			port: parseInt(this.refs.tsPort.value, 10) || 41641,
			advertise_exit_node: !!this.refs.tsExitNode.checked,
			advertise_routes: n1api.splitLines(this.refs.tsRoutes.value),
			accept_routes: !!this.refs.tsAcceptRoutes.checked,
			accept_dns: !!this.refs.tsAcceptDns.checked
		};

		n1api.confirm('保存 Tailscale 组网配置',
			'若修改了 fw_mode 或端口将更新 UCI 并平滑重启 tailscale；其余路由/Exit Node/DNS 选项将通过 tailscale set 即时应用。确认保存？',
			'校验并保存', 'cbi-button-apply',
			function() {
				ev.target.disabled = true;
				n1api.callJson('tunnel-save-tailscale', payload).then(function(res) {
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

		this.refs.cfRunSw = n1api.runningSwitch('cloudflared', {
			prefix: 'cloudflared',
			initial: false,
			onChanged: function() { self.reloadData(); }
		});
		this.refs.tsRunSw = n1api.runningSwitch('tailscale', {
			prefix: 'tailscale',
			initial: false,
			onChanged: function() { self.reloadData(); }
		});

		this.refs.cfBadge = E('span', { 'class': 'label' }, '—');
		this.refs.cfMeta = E('div', { 'class': 'n1-mono', 'style': 'margin:6px 0' }, '');
		this.refs.cfModeBadge = E('span', { 'class': 'label' }, '—');
		this.refs.cfCredsBadge = E('span', { 'class': 'label' }, '—');

		this.refs.cfMode = E('select', { 'class': 'cbi-input-select' }, [
			E('option', { 'value': 'credentials' }, '本地凭据模式（config.yml + credentials）'),
			E('option', { 'value': 'token' }, 'Tunnel Token 模式（.tunnel-token）')
		]);
		this.refs.cfProtocol = E('select', { 'class': 'cbi-input-select' }, [
			E('option', { 'value': 'http2' }, 'http2（稳定推荐）'),
			E('option', { 'value': 'quic' }, 'quic'),
			E('option', { 'value': 'auto' }, 'auto')
		]);
		this.refs.cfTokenWidget = n1api.secretInput({
			label: 'Tunnel Token',
			placeholder: '输入新 Tunnel Token（留空保持原值，只写不回显）'
		});
		this.refs.ingTbody = E('tbody', {});

		this.refs.tsBadge = E('span', { 'class': 'label' }, '—');
		this.refs.tsMeta = E('div', { 'class': 'n1-mono', 'style': 'margin:6px 0' }, '');
		this.refs.tsIps = E('div', { 'class': 'n1-muted n1-mono' }, '');
		this.refs.tsFwMode = E('select', { 'class': 'cbi-input-select' }, [
			E('option', { 'value': 'nftables' }, 'nftables（OpenWrt 25.12 推荐）'),
			E('option', { 'value': 'iptables' }, 'iptables')
		]);
		this.refs.tsPort = E('input', { 'type': 'number', 'class': 'cbi-input-text', 'min': '1024', 'max': '65535' });
		this.refs.tsExitNode = E('input', { 'type': 'checkbox' });
		this.refs.tsRoutes = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'style': 'width:100%', 'placeholder': '例如 192.168.5.0/24（多条用逗号分隔，留空不广播）' });
		this.refs.tsAcceptRoutes = E('input', { 'type': 'checkbox' });
		this.refs.tsAcceptDns = E('input', { 'type': 'checkbox' });
		this.refs.peersTbody = E('tbody', {});

		var node = E('div', { 'class': 'cbi-map' }, [
			n1api.baseStyle(),
			n1api.dashboardCss(),
			E('h2', {}, '内网穿透与远程组网（Cloudflare Tunnel & Tailscale）'),

			E('div', { 'class': 'cbi-section' }, [
				E('div', { 'class': 'n1-card' }, [
					E('div', { 'class': 'n1-card-head' }, [
						E('span', { 'class': 'n1-title' }, 'Cloudflare Tunnel (cloudflared)'),
						E('div', { 'class': 'n1-badge-gap' }, [
							this.refs.cfRunSw.el,
							this.refs.cfBadge,
							E('button', { 'class': 'btn cbi-button n1-btn-sm', 'click': function() { self.reloadData(); } }, '刷新')
						])
					]),
					this.refs.cfMeta,
					E('div', { 'class': 'n1-badge-gap', 'style': 'margin-top:6px' }, [
						this.refs.cfModeBadge,
						this.refs.cfCredsBadge
					])
				]),

				E('h3', { 'style': 'margin-top:14px' }, '模式、协议与 Token 设置'),
				E('div', { 'class': 'n1-form-row' }, [ E('label', {}, '运行模式'), this.refs.cfMode ]),
				E('div', { 'class': 'n1-form-row' }, [ E('label', {}, '传输协议'), this.refs.cfProtocol ]),
				E('div', { 'class': 'n1-form-row' }, [ E('label', {}, 'Tunnel Token（可选）'), this.refs.cfTokenWidget.el ]),

				E('div', { 'class': 'n1-card-head', 'style': 'margin-top:14px' }, [
					E('h3', { 'style': 'margin:0' }, 'Ingress 域名映射规则（自动保留顶部凭据与末尾 404 兜底）'),
					E('button', {
						'type': 'button',
						'class': 'btn cbi-button',
						'click': function() {
							self.ingressRows.push({ hostname: '', service: 'http://127.0.0.1:' });
							self.renderIngressTable();
						}
					}, '+ 添加映射条目')
				]),
				E('p', { 'class': 'n1-muted' }, '注：真实 tunnel UUID 与 credentials-file 仅在路由器本地保留，绝不回显到浏览器。'),
				E('table', { 'class': 'n1-table' }, [
					E('thead', {}, [
						E('tr', {}, [
							E('th', { 'style': 'width:44%' }, '公网域名 (hostname)'),
							E('th', { 'style': 'width:44%' }, '目标服务 (service)'),
							E('th', { 'style': 'width:12%' }, '操作')
						])
					]),
					this.refs.ingTbody
				]),
				E('div', { 'class': 'n1-actions' }, [
					E('button', {
						'class': 'btn cbi-button cbi-button-apply',
						'click': function(ev) { self.handleSaveCf(ev); }
					}, '预检 (ingress validate) 并保存生效')
				])
			]),

			E('div', { 'class': 'cbi-section' }, [
				E('div', { 'class': 'n1-card' }, [
					E('div', { 'class': 'n1-card-head' }, [
						E('span', { 'class': 'n1-title' }, 'Tailscale 远程组网'),
						E('div', { 'class': 'n1-badge-gap' }, [
							this.refs.tsRunSw.el,
							this.refs.tsBadge
						])
					]),
					this.refs.tsMeta,
					this.refs.tsIps
				]),

				E('h3', { 'style': 'margin-top:14px' }, 'Tailscale 自定义配置'),
				E('div', { 'class': 'n1-form-row' }, [ E('label', {}, '防火墙后端 (fw_mode)'), this.refs.tsFwMode ]),
				E('div', { 'class': 'n1-form-row' }, [ E('label', {}, 'UDP 监听端口'), this.refs.tsPort ]),
				E('div', { 'class': 'n1-form-row' }, [
					E('label', {}, 'Advertise Routes（广播内网网段）'),
					this.refs.tsRoutes
				]),
				E('div', { 'class': 'n1-form-row' }, [
					E('label', {}, '路由与 DNS 开关'),
					E('div', { 'style': 'display:flex;flex-direction:column;gap:6px' }, [
						E('label', { 'class': 'n1-switch' }, [ this.refs.tsExitNode, E('span', {}, 'Advertise Exit Node（允许作为出口节点）') ]),
						E('label', { 'class': 'n1-switch' }, [ this.refs.tsAcceptRoutes, E('span', {}, 'Accept Routes（接受其他节点广播的路由）') ]),
						E('label', { 'class': 'n1-switch' }, [ this.refs.tsAcceptDns, E('span', {}, 'Accept DNS（接受 Tailscale MagicDNS）') ])
					])
				]),
				E('div', { 'class': 'n1-actions' }, [
					E('button', {
						'class': 'btn cbi-button cbi-button-apply',
						'click': function(ev) { self.handleSaveTs(ev); }
					}, '校验并保存 Tailscale 配置')
				]),

				E('h3', { 'style': 'margin-top:16px' }, '同网段 Peer 节点列表（已脱敏，无密钥）'),
				E('table', { 'class': 'n1-table' }, [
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
		]);

		this.populate();
		return node;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
