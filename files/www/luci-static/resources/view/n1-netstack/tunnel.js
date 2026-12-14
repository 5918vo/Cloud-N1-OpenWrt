'use strict';
'require view';
'require n1-netstack.api as n1api';

/*
 * Tab 5: 隧道与组网（一期只读状态占位页，二期将补齐 Cloudflare Tunnel 与 Tailscale 全配置）
 * 严格脱敏：永不回显 .tunnel-token、credentials 私钥或 Tailscale 认证密钥。
 */

return view.extend({
	load: function() {
		return n1api.call('tunnel-status');
	},

	render: function(data) {
		data = data || {};
		var cf = data.cloudflared || {};
		var cfSvc = cf.service || {};
		var cfHosts = Array.isArray(cf.ingress_hosts) ? cf.ingress_hosts : [];

		var ts = data.tailscale || {};
		var tsSvc = ts.service || {};
		var tsSt = ts.status || {};
		var tsIps = Array.isArray(tsSt.ips) ? tsSt.ips : [];

		return E('div', { 'class': 'cbi-map' }, [
			n1api.baseStyle(),
			E('h2', {}, '隧道与组网（Cloudflare Tunnel & Tailscale）'),
			E('div', { 'class': 'alert-message notice' }, [
				E('strong', {}, '一期只读视图：'),
				'当前展示 cloudflared 与 tailscale 运行状态与基础网络概览；Ingress 规则编辑、Token 管理与 Tailscale 子网路由配置将在二期补齐。'
			]),
			E('div', { 'class': 'cbi-section' }, [
				E('div', { 'class': 'n1-grid-2' }, [
					E('div', { 'class': 'n1-card' }, [
						E('div', { 'class': 'n1-card-head' }, [
							E('span', { 'class': 'n1-title' }, 'Cloudflare Tunnel (cloudflared)'),
							E('span', { 'class': cfSvc.running ? 'label success' : 'label danger' }, cfSvc.running ? '在线' : '离线')
						]),
						E('div', { 'class': 'n1-mono', 'style': 'margin:6px 0' },
							'版本：' + (cf.version || 'unknown')
							+ ' · PID：' + (cfSvc.pid || '—')
							+ ' · 内存：' + (cfSvc.running ? n1api.fmtKb(cfSvc.rss_kb) : '—')),
						E('div', { 'class': 'n1-muted' }, '认证模式：' + (cf.mode || 'unconfigured')
							+ ' · 开机自启：' + (cfSvc.enabled ? '开' : '关')),
						E('div', { 'class': 'n1-mono', 'style': 'margin-top:8px' },
							'已暴露域名：' + (cfHosts.length ? cfHosts.join(', ') : '—')),
						E('div', { 'style': 'margin-top:8px' }, [
							E('span', { 'class': cf.token_configured ? 'label success' : 'label' },
								'.tunnel-token：' + (cf.token_configured ? '已配置' : '未启用'))
						])
					]),
					E('div', { 'class': 'n1-card' }, [
						E('div', { 'class': 'n1-card-head' }, [
							E('span', { 'class': 'n1-title' }, 'Tailscale 远程组网'),
							E('span', { 'class': tsSvc.running ? 'label success' : 'label danger' }, tsSvc.running ? '在线' : '离线')
						]),
						E('div', { 'class': 'n1-mono', 'style': 'margin:6px 0' },
							'状态：' + (tsSt.state || 'unknown')
							+ ' · PID：' + (tsSvc.pid || '—')
							+ ' · 内存：' + (tsSvc.running ? n1api.fmtKb(tsSvc.rss_kb) : '—')),
						E('div', { 'class': 'n1-mono' }, '节点名：' + (tsSt.hostname || '—') + ' · Peers：' + (tsSt.peer_count || 0)),
						E('div', { 'class': 'n1-mono n1-muted', 'style': 'margin-top:6px' },
							'Tailscale IP：' + (tsIps.length ? tsIps.join(', ') : '—')),
						E('div', { 'class': 'n1-muted', 'style': 'margin-top:4px' }, '开机自启：' + (tsSvc.enabled ? '开' : '关'))
					])
				])
			])
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
