'use strict';
'require view';
'require n1-netstack.api as n1api';

/*
 * Tab 4: Magpie 网关（一期只读状态占位页，二期将补齐供应商/密钥/路由组全配置）
 * 严格脱敏：永不回显 .web-key 或 .gateway-key，仅展示是否已配置。
 */

return view.extend({
	load: function() {
		return n1api.call('magpie-status');
	},

	render: function(data) {
		data = data || {};
		var svc = data.service || {};
		var ports = Array.isArray(svc.ports) ? svc.ports.join(', ') : '—';

		return E('div', { 'class': 'cbi-map' }, [
			n1api.baseStyle(),
			E('h2', {}, 'Magpie 模型网关'),
			E('div', { 'class': 'alert-message notice' }, [
				E('strong', {}, '一期只读视图：'),
				'当前展示 Magpie 基础运行状态与安全配置概览；供应商接入、模型路由、密钥轮换与插件管理将在二期补齐。'
			]),
			E('div', { 'class': 'cbi-section' }, [
				E('div', { 'class': 'n1-grid-2' }, [
					E('div', { 'class': 'n1-card' }, [
						E('div', { 'class': 'n1-card-head' }, [
							E('span', { 'class': 'n1-title' }, '服务运行状态'),
							E('span', { 'class': svc.running ? 'label success' : 'label danger' }, svc.running ? '在线' : '离线')
						]),
						E('div', { 'class': 'n1-mono', 'style': 'margin:6px 0' },
							'版本：' + (data.version || 'unknown')
							+ ' · PID：' + (svc.pid || '—')
							+ ' · 内存：' + (svc.running ? n1api.fmtKb(svc.rss_kb) : '—')),
						E('div', { 'class': 'n1-muted n1-mono' }, '监听端口：' + (ports || '—')),
						E('div', { 'class': 'n1-muted', 'style': 'margin-top:4px' }, '开机自启：' + (svc.enabled ? '已开启' : '已关闭'))
					]),
					E('div', { 'class': 'n1-card' }, [
						E('div', { 'class': 'n1-card-head' }, [
							E('span', { 'class': 'n1-title' }, '网关健康与凭据状态'),
							E('span', { 'class': data.gateway_ok ? 'label success' : 'label warning' },
								data.gateway_ok ? 'API 正常' : 'API 未就绪')
						]),
						E('div', { 'class': 'n1-mono', 'style': 'margin:6px 0' },
							'模型网关：' + (data.gateway_addr || '0.0.0.0:3425')
							+ '（可用模型 ' + (data.model_count || 0) + ' 个）'),
						E('div', { 'class': 'n1-mono n1-muted' }, 'Web 控制台：' + (data.web_addr || '0.0.0.0:3430')),
						E('div', { 'class': 'n1-badge-gap', 'style': 'margin-top:8px' }, [
							E('span', { 'class': data.web_key_configured ? 'label success' : 'label warning' },
								'.web-key：' + (data.web_key_configured ? '已配置' : '未配置')),
							E('span', { 'class': data.gateway_key_configured ? 'label success' : 'label warning' },
								'.gateway-key：' + (data.gateway_key_configured ? '已配置' : '未配置'))
						])
					])
				])
			])
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
