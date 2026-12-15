'use strict';
'require view';
'require n1-netstack.api as n1api';

/*
 * Tab 5: 内网穿透与远程组网（cloudflared & tailscale）
 * 统一浅色监控台风格：共享顶栏 + 副标题操作栏 + 双服务控制卡 + 4 列紧凑指标卡 +
 * Cloudflare Tunnel 模式/协议/Ingress 映射表 + Tailscale 路由与 Peer 节点表。
 * 严格脱敏：绝不回显 .tunnel-token、credentials 私钥或真实 tunnel UUID；
 * Ingress 保存前强制通过 cloudflared tunnel ingress validate 校验。
 */

return view.extend({
	data: null,
	ingressRows: [],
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
		return n1api.call('tunnel-info').then(function(d) {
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
			n1api.toast('无法加载隧道与组网状态：' + (d.message || '请检查服务并重试'), 'danger');
			return;
		}

		var cf = d.cloudflared || {};
		var cfSvc = cf.service || {};
		var ts = d.tailscale || {};
		var tsSvc = ts.service || {};
		var tsSt = ts.status || {};
		var tsUci = ts.uci || {};
		var tsPrefs = ts.prefs || {};

		var bothUp = !!(cfSvc.running && tsSvc.running);
		var anyUp = !!(cfSvc.running || tsSvc.running);
		if (this.refs.shellHeader) {
			this.refs.shellHeader.setStatus(bothUp ? 'ok' : (anyUp ? 'warn' : 'bad'), bothUp ? '在线' : (anyUp ? '部分离线' : '服务离线'));
			this.refs.shellHeader.setMetaPill((cf.ha_connections || 0) + '/4 HA · ' + (tsSt.state || 'Tailscale'));
		}
		if (this.refs.svcStateBadge) {
			this.refs.svcStateBadge.className = 'n1-ov-badge ' + (bothUp ? 'ok' : (anyUp ? 'warn' : 'bad'));
			this.refs.svcStateBadge.textContent = bothUp ? '穿透与组网在线' : (anyUp ? '部分服务离线' : '穿透与组网离线');
		}

		this.refs.cfStrip.update(cfSvc, 'v' + String(cf.version || 'unknown').replace(/^v/, '') + ' · ' + (cf.ha_connections || 0) + '/4 HA · ' + (cf.protocol || 'http2'));
		this.refs.tsStrip.update(tsSvc, (tsSt.hostname || '—') + ' · ' + ((tsSt.ips && tsSt.ips.length) ? tsSt.ips[0] : '未分配 IP'));

		// KPI 1: Cloudflare HA
		var ha = parseInt(cf.ha_connections, 10) || 0;
		this.refs.kpiCfBadge.textContent = cfSvc.running ? (ha >= 4 ? '全高可用' : '部分连接') : '已停止';
		this.refs.kpiCfBadge.className = 'n1-ov-badge ' + (cfSvc.running ? (ha >= 4 ? 'ok' : 'warn') : 'bad');
		this.refs.kpiCfHero.textContent = ha + ' / 4 HA';
		this.refs.kpiCfMeta1.textContent = 'cloudflared ' + (cf.version || 'unknown') + ' · 协议 ' + (cf.protocol || 'http2');
		this.refs.kpiCfMeta2.textContent = cf.config_updated_at ? ('配置更新 ' + cf.config_updated_at) : '隧道私钥仅本机保留';

		// KPI 2: Ingress Routes
		var ingList = Array.isArray(cf.ingress) ? cf.ingress : [];
		this.refs.kpiIngBadge.textContent = (cf.mode === 'token') ? 'Token 模式' : '本地凭据';
		this.refs.kpiIngBadge.className = 'n1-ov-badge info';
		this.refs.kpiIngHero.textContent = ingList.length + ' 条域名';
		this.refs.kpiIngMeta1.textContent = cf.credentials_configured ? '本地凭据已就绪' : '本地凭据未配置';
		this.refs.kpiIngMeta2.textContent = '末尾自动保留 http_status:404 兜底';

		// KPI 3: Tailscale Peers
		var peers = Array.isArray(tsSt.peers) ? tsSt.peers : [];
		var onlinePeers = peers.filter(function(p) { return !!p.online; }).length;
		this.refs.kpiTsBadge.textContent = tsSvc.running ? (tsSt.state || 'Running') : '已停止';
		this.refs.kpiTsBadge.className = 'n1-ov-badge ' + (tsSvc.running && tsSt.state === 'Running' ? 'ok' : 'warn');
		this.refs.kpiTsHero.textContent = peers.length + ' 个节点';
		this.refs.kpiTsMeta1.textContent = '在线 ' + onlinePeers + ' 台 · 本机 ' + (tsSt.hostname || '—');
		this.refs.kpiTsMeta2.textContent = 'IP ' + ((tsSt.ips && tsSt.ips.length) ? tsSt.ips.join(', ') : '—');

		// KPI 4: Tailscale Firewall & Routes
		var advRoutes = Array.isArray(tsPrefs.advertise_routes) ? tsPrefs.advertise_routes : [];
		this.refs.kpiRtBadge.textContent = tsUci.fw_mode || 'nftables';
		this.refs.kpiRtBadge.className = 'n1-ov-badge info';
		this.refs.kpiRtHero.textContent = 'UDP :' + (tsUci.port || 41641);
		this.refs.kpiRtMeta1.textContent = 'Exit Node：' + (tsPrefs.advertise_exit_node ? '已广播' : '未开启')
			+ ' · MagicDNS：' + (tsPrefs.accept_dns ? '开' : '关');
		this.refs.kpiRtMeta2.textContent = advRoutes.length ? ('子网广播：' + advRoutes.join(', ')) : '未广播内网子网';

		this.refs.cfBadge.textContent = cfSvc.running ? '在线' : '离线';
		this.refs.cfBadge.className = cfSvc.running ? 'n1-ov-badge ok' : 'n1-ov-badge bad';
		this.refs.cfModeBadge.textContent = '模式：' + (cf.mode === 'token' ? 'Tunnel Token' : (cf.mode === 'credentials' ? '本地凭据 config.yml' : '未配置'));
		this.refs.cfModeBadge.className = 'n1-ov-badge info';
		this.refs.cfCredsBadge.textContent = cf.credentials_configured ? '本地凭据已就绪' : '本地凭据未配置';
		this.refs.cfCredsBadge.className = cf.credentials_configured ? 'n1-ov-badge ok' : 'n1-ov-badge warn';

		this.refs.cfMode.value = (cf.mode === 'token') ? 'token' : 'credentials';
		this.refs.cfProtocol.value = cf.protocol || 'http2';
		this.refs.cfTokenWidget.setStatus(!!cf.token_configured, cf.token_updated_at || '');

		this.ingressRows = ingList.map(function(item) {
			return { hostname: item.hostname || '', service: item.service || '' };
		});
		this.renderIngressTable();

		this.refs.tsBadge.textContent = tsSvc.running ? ('在线 · ' + (tsSt.state || 'Running')) : '离线';
		this.refs.tsBadge.className = (tsSvc.running && tsSt.state === 'Running') ? 'n1-ov-badge ok' : 'n1-ov-badge warn';

		this.refs.tsFwMode.value = tsUci.fw_mode || 'nftables';
		this.refs.tsPort.value = tsUci.port || 41641;
		this.refs.tsExitNode.checked = !!tsPrefs.advertise_exit_node;
		this.refs.tsRoutes.value = advRoutes.join(', ');
		this.refs.tsAcceptRoutes.checked = !!tsPrefs.accept_routes;
		this.refs.tsAcceptDns.checked = !!tsPrefs.accept_dns;

		this.renderPeers(peers);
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
				E('td', {}, E('span', { 'class': p.online ? 'n1-ov-badge ok' : 'n1-ov-badge' }, p.online ? '在线' : '离线'))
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

		this.refs.shellHeader = n1api.renderShellHeader('tunnel', {
			statusLevel: 'ok',
			statusText: '在线',
			refreshText: '刷新状态',
			metaPillText: 'Tunnel & Mesh',
			onRefresh: function() { self.reloadData(true); }
		});

		this.refs.svcStateBadge = E('span', { 'class': 'n1-ov-badge ok' }, '穿透与组网在线');
		this.refs.refreshIcon = n1api.icon('refresh', 14);

		var actionBar = E('div', { 'class': 'n1-ov-actionbar' }, [
			E('div', { 'class': 'n1-ov-subtitle-wrap' }, [
				E('p', { 'class': 'n1-ov-subtitle' }, '维护 Cloudflare Tunnel 公网域名 Ingress 映射与 Tailscale 私有远程组网策略，所有凭据仅在路由器本地保留'),
				this.refs.svcStateBadge
			]),
			E('div', { 'class': 'n1-ov-actions' }, [
				E('button', {
					'type': 'button',
					'class': 'n1-ov-btn',
					'click': function() { self.reloadData(true); }
				}, [ this.refs.refreshIcon, '刷新状态' ]),
				E('button', {
					'type': 'button',
					'class': 'n1-ov-btn n1-ov-btn-primary',
					'click': function(ev) { self.handleSaveCf(ev); }
				}, [ n1api.icon('save', 14), '预检并保存隧道' ])
			])
		]);

		this.refs.cfStrip = n1api.makeServiceStrip('cloudflared', {
			onChanged: function() { self.reloadData(false); }
		});
		this.refs.tsStrip = n1api.makeServiceStrip('tailscale', {
			onChanged: function() { self.reloadData(false); }
		});
		var svcStrips = E('div', { 'class': 'n1-ov-svc-strip-grid' }, [
			this.refs.cfStrip.el,
			this.refs.tsStrip.el
		]);

		// 4-Column Compact KPI Strip
		this.refs.kpiCfBadge = E('span', { 'class': 'n1-ov-badge ok' }, 'HA');
		this.refs.kpiCfHero = E('div', { 'class': 'n1-ov-kpi-hero' }, '— / 4 HA');
		this.refs.kpiCfMeta1 = E('div', {}, 'cloudflared —');
		this.refs.kpiCfMeta2 = E('div', {}, '私钥仅本机保留');

		this.refs.kpiIngBadge = E('span', { 'class': 'n1-ov-badge info' }, '模式');
		this.refs.kpiIngHero = E('div', { 'class': 'n1-ov-kpi-hero' }, '— 条域名');
		this.refs.kpiIngMeta1 = E('div', {}, '本地凭据 —');
		this.refs.kpiIngMeta2 = E('div', {}, '末尾自动保留 404 兜底');

		this.refs.kpiTsBadge = E('span', { 'class': 'n1-ov-badge ok' }, 'Running');
		this.refs.kpiTsHero = E('div', { 'class': 'n1-ov-kpi-hero' }, '— 个节点');
		this.refs.kpiTsMeta1 = E('div', {}, '在线 —');
		this.refs.kpiTsMeta2 = E('div', {}, 'IP —');

		this.refs.kpiRtBadge = E('span', { 'class': 'n1-ov-badge info' }, 'nftables');
		this.refs.kpiRtHero = E('div', { 'class': 'n1-ov-kpi-hero' }, 'UDP :41641');
		this.refs.kpiRtMeta1 = E('div', {}, 'Exit Node —');
		this.refs.kpiRtMeta2 = E('div', {}, '子网广播 —');

		var kpiGrid = E('section', { 'class': 'n1-ov-kpi-grid-4', 'aria-label': '隧道与组网核心指标' }, [
			E('div', { 'class': 'n1-ov-kpi-card is-compact' }, [
				E('div', { 'class': 'n1-ov-kpi-head' }, [
					E('span', { 'class': 'n1-ov-kpi-title' }, [ n1api.ovIcon('svc-cloud', 15), 'Cloudflare HA' ]),
					this.refs.kpiCfBadge
				]),
				this.refs.kpiCfHero,
				E('div', { 'class': 'n1-ov-kpi-meta' }, [ this.refs.kpiCfMeta1, this.refs.kpiCfMeta2 ])
			]),
			E('div', { 'class': 'n1-ov-kpi-card is-compact' }, [
				E('div', { 'class': 'n1-ov-kpi-head' }, [
					E('span', { 'class': 'n1-ov-kpi-title' }, [ n1api.icon('dns', 15), 'Ingress 穿透' ]),
					this.refs.kpiIngBadge
				]),
				this.refs.kpiIngHero,
				E('div', { 'class': 'n1-ov-kpi-meta' }, [ this.refs.kpiIngMeta1, this.refs.kpiIngMeta2 ])
			]),
			E('div', { 'class': 'n1-ov-kpi-card is-compact' }, [
				E('div', { 'class': 'n1-ov-kpi-head' }, [
					E('span', { 'class': 'n1-ov-kpi-title' }, [ n1api.ovIcon('svc-mesh', 15), 'Tailscale 节点' ]),
					this.refs.kpiTsBadge
				]),
				this.refs.kpiTsHero,
				E('div', { 'class': 'n1-ov-kpi-meta' }, [ this.refs.kpiTsMeta1, this.refs.kpiTsMeta2 ])
			]),
			E('div', { 'class': 'n1-ov-kpi-card is-compact' }, [
				E('div', { 'class': 'n1-ov-kpi-head' }, [
					E('span', { 'class': 'n1-ov-kpi-title' }, [ n1api.icon('shield', 15), '组网路由策略' ]),
					this.refs.kpiRtBadge
				]),
				this.refs.kpiRtHero,
				E('div', { 'class': 'n1-ov-kpi-meta' }, [ this.refs.kpiRtMeta1, this.refs.kpiRtMeta2 ])
			])
		]);

		this.refs.cfBadge = E('span', { 'class': 'n1-ov-badge' }, '—');
		this.refs.cfModeBadge = E('span', { 'class': 'n1-ov-badge' }, '—');
		this.refs.cfCredsBadge = E('span', { 'class': 'n1-ov-badge' }, '—');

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

		this.refs.tsBadge = E('span', { 'class': 'n1-ov-badge' }, '—');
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

		var node = E('div', { 'class': 'cbi-map n1-app n1-ov-app' }, [
			n1api.dashboardCss(),
			this.refs.shellHeader.el,
			E('div', { 'class': 'n1-ov-body' }, [
				actionBar,
				svcStrips,
				kpiGrid,

				E('section', { 'class': 'n1-section', 'aria-label': 'Cloudflare Tunnel 配置' }, [
					E('div', { 'class': 'n1-section-header' }, [
						E('div', {}, [
							E('h3', {}, [ n1api.ovIcon('svc-cloud', 17), 'Cloudflare Tunnel（cloudflared）' ]),
							E('p', { 'class': 'n1-section-desc' }, '通过加密隧道暴露本地服务，Ingress 变更前自动执行 ingress validate 校验；tunnel UUID 与私钥绝不回显。')
						]),
						E('div', { 'class': 'n1-inline-row' }, [
							this.refs.cfBadge,
							this.refs.cfModeBadge,
							this.refs.cfCredsBadge
						])
					]),
					E('div', { 'class': 'n1-form' }, [
						n1api.formRow({ label: '运行模式', forId: ids.cfMode, control: this.refs.cfMode }),
						n1api.formRow({ label: '传输协议', forId: ids.cfProto, control: this.refs.cfProtocol }),
						n1api.formRow({ label: 'Tunnel Token（可选）', forId: ids.cfTok, control: this.refs.cfTokenWidget.el })
					]),
					E('div', { 'class': 'n1-section-head', 'style': 'margin-top:6px;margin-bottom:0' }, [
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
						}, [ n1api.icon('save', 14), '预检并保存隧道配置' ])
					])
				]),

				E('section', { 'class': 'n1-section', 'aria-label': 'Tailscale 远程组网' }, [
					E('div', { 'class': 'n1-section-header' }, [
						E('div', {}, [
							E('h3', {}, [ n1api.ovIcon('svc-mesh', 17), 'Tailscale 远程组网' ]),
							E('p', { 'class': 'n1-section-desc' }, '配置子网广播、出口节点与 MagicDNS，并查看同网段脱敏 Peer 状态。')
						]),
						this.refs.tsBadge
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
						}, [ n1api.icon('save', 14), '保存 Tailscale 配置' ])
					]),
					E('div', { 'class': 'n1-section-head', 'style': 'margin-top:6px;margin-bottom:0' }, [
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
			])
		]);

		if (this.data && this.data.ok) {
			this.populate();
		}
		else {
			this.refs.svcStateBadge.className = 'n1-ov-badge info';
			this.refs.svcStateBadge.textContent = '载入状态中…';
			this.refs.ingTbody.appendChild(E('tr', {}, [
				E('td', { 'colspan': '3', 'class': 'n1-muted', 'style': 'padding:16px;text-align:center' }, '正在加载 Cloudflare Tunnel 映射…')
			]));
			this.refs.peersTbody.appendChild(E('tr', {}, [
				E('td', { 'colspan': '4', 'class': 'n1-muted', 'style': 'padding:16px;text-align:center' }, '正在加载 Tailscale 节点状态…')
			]));
			this.reloadData(true);
		}
		return node;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
