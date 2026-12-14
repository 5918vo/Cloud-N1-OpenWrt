'use strict';
'require view';
'require n1-netstack.api as n1api';

/*
 * Tab 5: 内网穿透与远程组网（cloudflared & tailscale）
 * 严格脱敏：绝不回显 .tunnel-token、credentials 私钥或真实 tunnel UUID；
 * Ingress 保存前强制通过 cloudflared tunnel ingress validate 校验。
 */

return view.extend({
	data: null,
	ingressRows: [],
	refs: {},

	load: function() {
		return n1api.call('tunnel-info');
	},

	reloadData: function(showSpin) {
		var self = this;
		var iconEl = this.refs.refreshIcon;
		if (showSpin && iconEl) iconEl.classList.add('n1-spin');
		return n1api.call('tunnel-info').then(function(d) {
			if (iconEl) iconEl.classList.remove('n1-spin');
			self.data = d;
			self.populate();
			return d;
		});
	},

	populate: function() {
		var d = this.data || {};
		if (!d.ok) {
			n1api.toast('无法加载隧道与组网状态：' + (d.message || '请检查服务并重试'), 'danger');
			return;
		}

		var cf = d.cloudflared || {};
		var cfSvc = cf.service || {};
		this.refs.cfRunSw.setRunning(!!cfSvc.running);
		this.refs.cfBadge.textContent = cfSvc.running ? '在线' : '离线';
		this.refs.cfBadge.className = cfSvc.running ? 'n1-pill ok' : 'n1-pill bad';
		this.refs.cfMeta.textContent = '版本 ' + (cf.version || 'unknown')
			+ ' · PID ' + (cfSvc.pid || '—')
			+ ' · 内存 ' + (cfSvc.running ? n1api.fmtKb(cfSvc.rss_kb) : '—')
			+ ' · HA 连接 ' + (cf.ha_connections || 0)
			+ ' · 自启 ' + (cfSvc.enabled ? '开' : '关');
		this.refs.cfModeBadge.textContent = '模式：' + (cf.mode === 'token' ? 'Tunnel Token' : (cf.mode === 'credentials' ? '本地凭据 config.yml' : '未配置'));
		this.refs.cfModeBadge.className = 'n1-pill info';
		this.refs.cfCredsBadge.textContent = cf.credentials_configured ? '本地凭据已就绪' : '本地凭据未配置';
		this.refs.cfCredsBadge.className = cf.credentials_configured ? 'n1-pill ok' : 'n1-pill warn';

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
		this.refs.tsBadge.textContent = tsSvc.running ? ('在线 · ' + (tsSt.state || 'Running')) : '离线';
		this.refs.tsBadge.className = (tsSvc.running && tsSt.state === 'Running') ? 'n1-pill ok' : 'n1-pill warn';
		this.refs.tsMeta.textContent = '节点 ' + (tsSt.hostname || '—')
			+ ' · PID ' + (tsSvc.pid || '—')
			+ ' · 内存 ' + (tsSvc.running ? n1api.fmtKb(tsSvc.rss_kb) : '—')
			+ ' · 自启 ' + (tsSvc.enabled ? '开' : '关');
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
				E('td', { 'colspan': '3' }, [
					n1api.emptyState({
						icon: 'cloud',
						title: '暂无 Ingress 域名映射',
						desc: '添加公网域名与本地服务的映射关系；末尾的 http_status:404 兜底规则会自动保留。',
						action: E('button', {
							'type': 'button',
							'class': 'n1-btn has-icon',
							'click': function() {
								self.ingressRows.push({ hostname: '', service: 'http://127.0.0.1:' });
								self.renderIngressTable();
							}
						}, [ n1api.icon('plus', 14), '添加第一条映射' ])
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
				'placeholder': 'api.example.com',
				'value': row.hostname,
				'input': function(ev) { row.hostname = ev.target.value; }
			});
			var sInput = E('input', {
				'type': 'text',
				'class': 'n1-input is-mono',
				'aria-label': '第 ' + (idx + 1) + ' 条目标服务地址',
				'placeholder': 'http://127.0.0.1:3425',
				'value': row.service,
				'input': function(ev) { row.service = ev.target.value; }
			});
			self.refs.ingTbody.appendChild(E('tr', {}, [
				E('td', {}, hInput),
				E('td', {}, sInput),
				E('td', {}, E('button', {
					'type': 'button',
					'class': 'n1-btn n1-btn-sm n1-btn-danger-outline has-icon',
					'aria-label': '删除第 ' + (idx + 1) + ' 条映射',
					'click': function() {
						self.ingressRows.splice(idx, 1);
						self.renderIngressTable();
					}
				}, [ n1api.icon('trash', 13), '删除' ]))
			]));
		});
	},

	renderPeers: function(peers) {
		var self = this;
		this.refs.peersTbody.innerHTML = '';
		if (!peers.length) {
			this.refs.peersTbody.appendChild(E('tr', {}, [
				E('td', { 'colspan': '4' }, [
					n1api.emptyState({
						icon: 'network',
						title: '暂无同网段 Peer 节点',
						desc: '确认 Tailscale 已登录且处于 Running 状态后，点击顶部刷新状态即可显示对端节点。'
					})
				])
			]));
			return;
		}
		peers.forEach(function(p) {
			self.refs.peersTbody.appendChild(E('tr', {}, [
				E('td', { 'style': 'font-weight:600' }, p.host || '—'),
				E('td', { 'class': 'n1-mono' }, (p.ips || []).join(', ') || '—'),
				E('td', { 'class': 'n1-muted' }, p.os || '—'),
				E('td', {}, E('span', { 'class': p.online ? 'n1-pill ok' : 'n1-pill' }, p.online ? '在线' : '离线'))
			]));
		});
	},

	handleSaveCf: function(ev) {
		var self = this;
		var btn = ev.currentTarget;
		var cleanedIngress = this.ingressRows
			.map(function(r) { return { hostname: (r.hostname || '').trim(), service: (r.service || '').trim() }; })
			.filter(function(r) { return r.hostname || r.service; });

		var payload = {
			mode: this.refs.cfMode.value,
			protocol: this.refs.cfProtocol.value,
			tunnel_token: this.refs.cfTokenWidget.getValue(),
			ingress: cleanedIngress
		};

		n1api.confirm(
			'保存 Cloudflare Tunnel 配置？',
			'保存前会运行 cloudflared tunnel ingress validate 校验映射规则，通过后保留 .bak 备份并平滑重启；失败自动回滚。',
			'预检并保存',
			'primary',
			function() {
				btn.disabled = true;
				n1api.callJson('tunnel-save-cf', payload).then(function(res) {
					btn.disabled = false;
					self.refs.cfTokenWidget.clear();
					n1api.toast(res.message || (res.ok ? 'Cloudflare Tunnel 配置已生效' : '预检未通过，请检查域名与服务地址'), res.ok ? 'ok' : 'danger');
					if (res.ok) return self.reloadData(false);
				});
			}
		);
	},

	handleSaveTs: function(ev) {
		var self = this;
		var btn = ev.currentTarget;
		var payload = {
			fw_mode: this.refs.tsFwMode.value,
			port: parseInt(this.refs.tsPort.value, 10) || 41641,
			advertise_exit_node: !!this.refs.tsExitNode.checked,
			advertise_routes: n1api.splitLines(this.refs.tsRoutes.value),
			accept_routes: !!this.refs.tsAcceptRoutes.checked,
			accept_dns: !!this.refs.tsAcceptDns.checked
		};

		n1api.confirm(
			'保存 Tailscale 组网配置？',
			'修改 fw_mode 或监听端口会更新 UCI 并平滑重启 tailscale；其余路由、出口节点与 MagicDNS 选项将即时生效。',
			'校验并保存',
			'primary',
			function() {
				btn.disabled = true;
				n1api.callJson('tunnel-save-tailscale', payload).then(function(res) {
					btn.disabled = false;
					n1api.toast(res.message || (res.ok ? 'Tailscale 配置已生效' : '保存失败，请检查网段或端口格式'), res.ok ? 'ok' : 'danger');
					if (res.ok) return self.reloadData(false);
				});
			}
		);
	},

	render: function(initialData) {
		var self = this;
		this.data = initialData || {};
		this.refs = {};

		var ids = {
			cfMode: n1api.uid('tn-cfmode'),
			cfProto: n1api.uid('tn-cfproto'),
			cfTok: n1api.uid('tn-cftok'),
			tsFw: n1api.uid('tn-tsfw'),
			tsPort: n1api.uid('tn-tsport'),
			tsRoutes: n1api.uid('tn-tsroutes')
		};

		this.refs.refreshIcon = n1api.icon('refresh', 15);
		this.refs.cfRunSw = n1api.runningSwitch('cloudflared', {
			prefix: 'cloudflared',
			initial: false,
			onChanged: function() { self.reloadData(false); }
		});
		this.refs.tsRunSw = n1api.runningSwitch('tailscale', {
			prefix: 'tailscale',
			initial: false,
			onChanged: function() { self.reloadData(false); }
		});

		this.refs.cfBadge = E('span', { 'class': 'n1-pill' }, '—');
		this.refs.cfMeta = E('div', { 'class': 'n1-mono n1-text-secondary' }, '');
		this.refs.cfModeBadge = E('span', { 'class': 'n1-pill' }, '—');
		this.refs.cfCredsBadge = E('span', { 'class': 'n1-pill' }, '—');

		this.refs.cfMode = E('select', { 'id': ids.cfMode, 'class': 'n1-select n1-select-auto' }, [
			E('option', { 'value': 'credentials' }, '本地凭据模式（config.yml + credentials）'),
			E('option', { 'value': 'token' }, 'Tunnel Token 模式（.tunnel-token）')
		]);
		this.refs.cfProtocol = E('select', { 'id': ids.cfProto, 'class': 'n1-select n1-select-auto' }, [
			E('option', { 'value': 'http2' }, 'http2（稳定推荐）'),
			E('option', { 'value': 'quic' }, 'quic'),
			E('option', { 'value': 'auto' }, 'auto')
		]);
		this.refs.cfTokenWidget = n1api.secretInput({
			id: ids.cfTok,
			label: 'Tunnel Token',
			placeholder: '粘贴新 Tunnel Token（留空保持原值）'
		});
		this.refs.ingTbody = E('tbody', {});

		this.refs.tsBadge = E('span', { 'class': 'n1-pill' }, '—');
		this.refs.tsMeta = E('div', { 'class': 'n1-mono n1-text-secondary' }, '');
		this.refs.tsIps = E('div', { 'class': 'n1-muted n1-mono' }, '');
		this.refs.tsFwMode = E('select', { 'id': ids.tsFw, 'class': 'n1-select n1-select-auto' }, [
			E('option', { 'value': 'nftables' }, 'nftables（OpenWrt 25.12 推荐）'),
			E('option', { 'value': 'iptables' }, 'iptables')
		]);
		this.refs.tsPort = E('input', { 'id': ids.tsPort, 'type': 'number', 'class': 'n1-input is-mono n1-input-sm', 'min': '1024', 'max': '65535' });
		this.refs.tsExitNode = E('input', { 'type': 'checkbox' });
		this.refs.tsRoutes = E('input', {
			'id': ids.tsRoutes,
			'type': 'text',
			'class': 'n1-input is-mono',
			'placeholder': '192.168.5.0/24（多条用逗号分隔，留空不广播）'
		});
		this.refs.tsAcceptRoutes = E('input', { 'type': 'checkbox' });
		this.refs.tsAcceptDns = E('input', { 'type': 'checkbox' });
		this.refs.peersTbody = E('tbody', {});

		var node = E('div', { 'class': 'cbi-map n1-app' }, [
			n1api.dashboardCss(),
			n1api.pageHeader({
				icon: 'cloud',
				title: '内网穿透与远程组网（Cloudflare Tunnel & Tailscale）',
				subtitle: '维护公网域名 Ingress 穿透映射与 Tailscale 私有远程组网策略，所有凭据仅在路由器本地保留。',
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
					this.refs.cfRunSw.el,
					this.refs.tsRunSw.el
				]),
				E('div', { 'class': 'n1-mod-bar-right' }, [
					E('span', { 'class': 'n1-muted' }, 'tunnel UUID 与私钥仅本地使用，绝不回显至浏览器')
				])
			]),

			E('section', { 'class': 'n1-section', 'aria-label': 'Cloudflare Tunnel 配置' }, [
				E('div', { 'class': 'n1-section-header' }, [
					E('div', {}, [
						E('h3', {}, [ n1api.icon('cloud', 17), 'Cloudflare Tunnel（cloudflared）' ]),
						E('p', { 'class': 'n1-section-desc' }, '通过加密隧道暴露本地服务，Ingress 变更前自动执行 ingress validate 校验。')
					]),
					E('div', { 'class': 'n1-inline-row' }, [
						this.refs.cfBadge,
						this.refs.cfModeBadge,
						this.refs.cfCredsBadge
					])
				]),
				E('div', { 'class': 'n1-subcard' }, [
					this.refs.cfMeta
				]),
				E('div', { 'class': 'n1-form' }, [
					n1api.formRow({ label: '运行模式', forId: ids.cfMode, control: this.refs.cfMode }),
					n1api.formRow({ label: '传输协议', forId: ids.cfProto, control: this.refs.cfProtocol }),
					n1api.formRow({ label: 'Tunnel Token（可选）', forId: ids.cfTok, control: this.refs.cfTokenWidget.el })
				]),
				E('div', { 'class': 'n1-section-head', 'style': 'margin-top:8px;margin-bottom:0' }, [
					E('div', {}, [
						E('strong', { 'class': 'n1-subcard-title' }, 'Ingress 域名映射规则'),
						E('div', { 'class': 'n1-field-hint' }, '自动保留顶部隧道凭据与末尾 http_status:404 兜底条目。')
					]),
					E('button', {
						'type': 'button',
						'class': 'n1-btn n1-btn-sm has-icon',
						'click': function() {
							self.ingressRows.push({ hostname: '', service: 'http://127.0.0.1:' });
							self.renderIngressTable();
						}
					}, [ n1api.icon('plus', 13), '添加映射' ])
				]),
				E('div', { 'class': 'n1-table-wrap' }, [
					E('table', { 'class': 'n1-table' }, [
						E('thead', {}, [
							E('tr', {}, [
								E('th', { 'style': 'width:44%' }, '公网域名（hostname）'),
								E('th', { 'style': 'width:44%' }, '目标服务（service）'),
								E('th', { 'style': 'width:12%' }, '操作')
							])
						]),
						this.refs.ingTbody
					])
				]),
				E('div', { 'class': 'n1-actions' }, [
					E('button', {
						'type': 'button',
						'class': 'n1-btn n1-btn-primary has-icon',
						'click': function(ev) { self.handleSaveCf(ev); }
					}, [ n1api.icon('save', 15), '预检并保存隧道配置' ])
				])
			]),

			E('section', { 'class': 'n1-section', 'aria-label': 'Tailscale 远程组网' }, [
				E('div', { 'class': 'n1-section-header' }, [
					E('div', {}, [
						E('h3', {}, [ n1api.icon('network', 17), 'Tailscale 远程组网' ]),
						E('p', { 'class': 'n1-section-desc' }, '配置子网广播、出口节点与 MagicDNS，并查看同网段脱敏 Peer 状态。')
					]),
					this.refs.tsBadge
				]),
				E('div', { 'class': 'n1-subcard' }, [
					this.refs.tsMeta,
					this.refs.tsIps
				]),
				E('div', { 'class': 'n1-form' }, [
					n1api.formRow({ label: '防火墙后端（fw_mode）', forId: ids.tsFw, control: this.refs.tsFwMode }),
					n1api.formRow({ label: 'UDP 监听端口', forId: ids.tsPort, control: this.refs.tsPort }),
					n1api.formRow({ label: '广播内网网段', forId: ids.tsRoutes, control: this.refs.tsRoutes, hint: '对应 Advertise Routes，留空则不广播子网。' }),
					n1api.formRow({
						label: '路由与 DNS 选项',
						control: E('div', { 'class': 'n1-check-stack' }, [
							E('label', { 'class': 'n1-check-label' }, [ this.refs.tsExitNode, E('span', {}, '允许作为出口节点（Advertise Exit Node）') ]),
							E('label', { 'class': 'n1-check-label' }, [ this.refs.tsAcceptRoutes, E('span', {}, '接受其他节点广播的子网路由（Accept Routes）') ]),
							E('label', { 'class': 'n1-check-label' }, [ this.refs.tsAcceptDns, E('span', {}, '接受 Tailscale MagicDNS（Accept DNS）') ])
						])
					})
				]),
				E('div', { 'class': 'n1-actions' }, [
					E('button', {
						'type': 'button',
						'class': 'n1-btn n1-btn-primary has-icon',
						'click': function(ev) { self.handleSaveTs(ev); }
					}, [ n1api.icon('save', 15), '保存 Tailscale 配置' ])
				]),
				E('div', { 'class': 'n1-section-head', 'style': 'margin-top:8px;margin-bottom:0' }, [
					E('strong', { 'class': 'n1-subcard-title' }, '同网段 Peer 节点（已脱敏）')
				]),
				E('div', { 'class': 'n1-table-wrap' }, [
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
			])
		]);

		this.populate();
		return node;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
