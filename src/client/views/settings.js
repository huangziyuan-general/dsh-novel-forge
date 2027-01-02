// src/client/views/settings.js — 设置视图（全局旋钮 + 面板能力说明）。
//
// 这里只回答一个问题：**哪些全局开关能调、现在是什么值、什么时候该动它**。
// 书级设置（每章字数 / 投放平台 / 作者偏好）不在这里——它们属于某一本书，
// 在书详情页或会话工具里改。2026-12 用户点破：把「每章字数」摆进全局设置页
// 既名不副实又挤占版面，全局页就该只放全局的东西。
//
// 数据来源：宿主读数来自 /panel-config（服务端从 lib/knobs.js 单一事实源算好下发）；
// 视图不重算优先级，也不抄第二份文案。宿主旋钮可改：写回 dsh profile patch 后
// HMR 自动重载插件（POST /host-config），不用重启 DSH、不丢会话。控件类型也来自
// knobs.js，不在这里另写一份类型表。
//
// 布局纪律（2026-12 用户点破「乱 / 难看 / 描述不清晰」）：
//   · 单列三行——名称+值 / 何时该动 / 在哪改。旧版左右两栏（右栏占 42% 宽）
//     把说明压成窄条、路径还折行，是「乱」的直接来源。
//   · 旋钮按 group 分节（闸门 / 检测 / 引擎），一屏能看到结构，不是一长串。
//   · 一句人话一件事；文案从 knobs.js 来，不在视图里重写第二遍。

import { h } from '../react.js';
import { color, space, radius, font, weight, footerStyle, stackStyle, inputStyle } from '../styles.js';
import { Card, Btn, Chip, Section, Fold, Feedback, Mono } from '../ui.js';
import { Ico } from '../icons.js';
import { RESTART_COMMAND } from '../restart-command.js';

/** 控件统一宽度：数字框与下拉框同宽，右缘对齐成一列（旧版 enum 132 / int 92 参差）。 */
const CONTROL_WIDTH = '100px';

/**
 * 宿主旋钮行：名称+控件一行 / 何时该动一行 / 写回位置一行。
 * 控件是非受控的（defaultValue/defaultChecked），靠面板的原生 input/change 代理
 * 写进 state.hostDraft——每键重渲染输入框会吞掉光标，所以绝不能做成受控值。
 */
function KnobRow({ knob, draft }) {
	const { key, label, type, options, min, max, hint, where, current, atDefault } = knob;
	const changed = draft !== undefined;
	const shown = changed ? draft : current;
	const controlStyle = { ...inputStyle, width: type === 'bool' ? 'auto' : CONTROL_WIDTH };
	let control;
	if (type === 'bool') {
		control = h('input', {
			type: 'checkbox', 'data-field': `host-${key}`,
			defaultChecked: shown === true,
			'aria-label': label,
			style: { ...controlStyle, width: '16px', height: '16px', cursor: 'pointer', accentColor: color.accent },
		});
	} else if (type === 'enum') {
		control = h('select', {
			'data-field': `host-${key}`, defaultValue: shown ?? '',
			'aria-label': label, style: controlStyle,
		}, ...(options ?? []).map((o) => h('option', { key: o, value: o }, o)));
	} else if (type === 'int') {
		control = h('input', {
			type: 'number', 'data-field': `host-${key}`,
			defaultValue: shown ?? '', min: min ?? 1, max: max ?? 100,
			'aria-label': label, style: controlStyle,
		});
	} else {
		control = h('span', { style: { fontSize: font.caption, color: color.text3 } }, String(shown ?? '—'));
	}
	return h('div', {
		style: {
			display: 'flex', flexDirection: 'column', gap: '3px',
			padding: `${space.sm}px 0`,
			borderTop: `1px solid ${color.border1}`,
		},
	},
		h('div', { style: { display: 'flex', alignItems: 'center', gap: space.sm } },
			h('span', { style: { flex: '1 1 auto', minWidth: 0, fontWeight: weight.medium, fontSize: font.small, color: color.text } }, label),
			control,
			changed ? Chip({ tone: 'accent' }, '待保存') : (atDefault === false ? Chip({}, '改过') : null),
		),
		h('span', { style: { fontSize: font.caption, color: color.text2, lineHeight: 1.6 } }, hint),
		where
			? h('span', { style: { fontSize: font.caption, color: color.textDim, fontFamily: color.mono, wordBreak: 'break-all' } }, where)
			: null,
	);
}

/** 一节旋钮：图标 + 标题 + 说明 + 若干行。 */
function KnobGroup({ icon, title, sub }, ...children) {
	return Card({ tone: 'plain' },
		Section(
			{
				icon: icon ? Ico(icon, { size: 13 }) : null,
				title,
				right: sub ? h('span', { style: { fontSize: font.caption, color: color.text3 } }, sub) : null,
			},
			h('div', { style: stackStyle(0) }, ...children),
		),
	);
}

/** 宿主旋钮分组：闸门 / 检测 / 引擎——顺序即审阅顺序，不按 knobs.js 的原始顺序硬铺。 */
const HOST_GROUPS = [
	{ id: 'gates', icon: 'shield', title: '人工闸门', sub: '收紧模型的自作主张' },
	{ id: 'detection', icon: 'target', title: '检测口径', sub: '抓得住又不误伤' },
	{ id: 'engines', icon: 'bolt', title: '可选引擎', sub: '要额外花钱的开关' },
];

/**
 * 宿主级旋钮：读数来自 /panel-config（服务端从 knobs.js 算好下发），面板可改，
 * 保存写回 dsh profile patch，HMR 自动重载。按 group 分节；未知 group 归入「其他」。
 */
function HostKnobs({ hostKnobs, draft }) {
	if (!Array.isArray(hostKnobs) || hostKnobs.length === 0) {
		return Card({ tone: 'plain' },
			Section({ icon: Ico('bolt', { size: 13 }), title: '全局开关' },
				h('span', { style: { fontSize: font.small, color: color.text3, lineHeight: 1.7 } },
					'读不到宿主配置——服务可能没起或版本不匹配，刷新面板再试。'),
			),
		);
	}
	const shown = new Set();
	const sections = HOST_GROUPS.map((g) => {
		const rows = hostKnobs.filter((k) => k.group === g.id);
		rows.forEach((k) => shown.add(k.key));
		return rows.length > 0
			? KnobGroup({ icon: g.icon, title: g.title, sub: g.sub },
				...rows.map((k) => KnobRow({ knob: k, draft: draft?.[k.key] })))
			: null;
	}).filter(Boolean);
	const rest = hostKnobs.filter((k) => !shown.has(k.key));
	if (rest.length > 0) {
		sections.push(KnobGroup({ icon: 'layers', title: '其他', sub: `${rest.length} 项` },
			...rest.map((k) => KnobRow({ knob: k, draft: draft?.[k.key] }))));
	}
	return h('div', { style: stackStyle(space.md) }, ...sections);
}

/** 保存条：草稿数 + 保存/撤销 + HMR 提示（不套卡片，直接落在设置页底面上）。
 *  writable=false（MCP 独立模式 / 宿主未 provide profileContext）时整条隐藏——
 *  不显示可改的旋钮、点了才 400 的静默陷阱。 */
function HostSaveBar({ draftCount, saving, savedAt, error, notice, writable }) {
	if (writable === false) return null;
	const busy = saving === true;
	const recent = savedAt && Date.now() - savedAt < 12000;
	return h('div', { style: stackStyle(space.xs) },
		// 说明文字与按钮同一行：文字吃剩余宽度（窄了在行内折行），按钮贴右
		// flexWrap:'wrap' 是必须的：说明文字 minWidth:0 会被压成中文逐字竖排的细条
		//（flex 收缩到内容最小宽度），窄栏下这行会长成一列字。允许折行才对。
		h('div', { style: { display: 'flex', alignItems: 'center', gap: space.sm, flexWrap: 'wrap' } },
			h('span', { style: { flex: '1 1 auto', minWidth: 0, fontSize: font.caption, color: color.text3, lineHeight: 1.6 } },
				'保存后 dsh 自动重载插件（约 2 秒），面板会短暂刷新；会话和书稿不受影响。'),
			draftCount > 0
				? Chip({ tone: 'accent' }, `${draftCount} 项待保存`) : null,
			recent ? Chip({ tone: 'ok' }, '正在重载…') : null,
			draftCount > 0 && !busy
				? Btn({ variant: 'ghost', size: 'sm', action: 'reset-host-config' }, '撤销') : null,
			// 没改动也保持可点：点击由控制器回「没有要保存的改动」，不把按钮做成点不动的死键
			Btn({ variant: 'primary', size: 'sm', action: 'save-host-config', disabled: busy },
				busy ? '保存中…' : '保存并重载'),
		),
		error ? Feedback({ tone: 'err' }, error) : null,
		notice && !error ? Feedback({ tone: 'ok' }, notice) : null,
	);
}

/** 硬重启命令：单独成框，左边命令原文、右边复制按钮；点击只在按钮上方弹「复制成功」
 *  （不用绿色 Feedback 条——那是异步结果的提示位，复制成功是瞬时动作反馈）。 */
function RestartCommandCard({ copied }) {
	return Card({ tone: 'plain' },
		Section({ icon: Ico('bolt', { size: 13 }), title: '硬重启命令' },
			h('div', { style: { display: 'flex', alignItems: 'center', gap: space.sm } },
				h('code', {
					style: {
						flex: '1 1 auto', minWidth: 0, fontFamily: color.mono, fontSize: font.caption,
						color: color.text2, background: color.inset, border: `1px solid ${color.border1}`,
						borderRadius: radius.sm, padding: `6px ${space.sm}px`, lineHeight: 1.5,
						wordBreak: 'break-all',
					},
				}, RESTART_COMMAND),
				h('span', { style: { position: 'relative', flex: 'none' } },
					Btn({ variant: 'secondary', size: 'sm', action: 'copy-restart-cmd', title: '复制命令后到终端执行' }, '复制'),
					copied
						? h('span', {
							role: 'status',
							style: {
								position: 'absolute', right: 0, bottom: 'calc(100% + 6px)',
								padding: '3px 8px', borderRadius: radius.sm,
								// 主题语义色，不写死深色（浅色主题下写死的深底 + 白字是全项目唯一的孤例，
							// 且不随主题翻转）。外描边用 border2 保证与卡片有边界。
							background: color.surface3, color: color.text,
							border: `1px solid ${color.border2}`,
								fontSize: font.caption, lineHeight: 1.5, whiteSpace: 'nowrap',
								pointerEvents: 'none', zIndex: 2, boxShadow: '0 2px 8px rgba(0,0,0,.25)',
							},
						}, '复制成功') : null,
				),
			),
		),
	);
}

/** 版本与更新：当前版本 + 按需检测（只读 npm registry，只展示升级命令，不自动安装）。 */
function VersionCard({ state: s }) {
	const current = s.version || (typeof window !== 'undefined' ? window.__NOVEL_FORGE_VERSION__ : '') || '';
	const info = s.updateInfo ?? null;
	const busy = s.updateChecking === true;
	return Card({ tone: 'plain' },
		Section({
			icon: Ico('bolt', { size: 13 }),
			title: '版本与更新',
			right: h('span', { style: { display: 'flex', alignItems: 'center', gap: space.xs } },
				Chip({}, 'v' + (current || '?')),
				Btn({ variant: 'secondary', size: 'sm', action: 'check-update', disabled: busy },
					busy ? '检测中…' : '检测更新'),
			),
		},
		h('span', { style: { fontSize: font.caption, color: color.text3, lineHeight: 1.7 } },
			'检测只读 npm registry 的最新版本号，不自动安装；升级命令自己在终端执行。'),
		s.updateError
			? h('div', { style: { marginTop: space.sm } }, Feedback({ tone: 'err' }, s.updateError))
			: null,
		info
			? h('div', { style: { marginTop: space.sm, display: 'flex', flexDirection: 'column', gap: space.xs } },
				h('div', { style: { display: 'flex', alignItems: 'center', gap: space.xs, flexWrap: 'wrap' } },
					Chip({ tone: info.available ? 'warn' : info.relation === 'current' ? 'ok' : 'neutral' },
						info.available ? `有新版本 v${info.latest}` : info.relation === 'current' ? '已是最新' : `registry v${info.latest}`),
					h('span', { style: { fontSize: font.caption, color: color.text2, lineHeight: 1.7 } }, info.message || ''),
				),
				info.available
					? h('div', { style: { display: 'flex', alignItems: 'center', gap: space.xs, flexWrap: 'wrap' } },
						h('span', { style: { fontSize: font.caption, color: color.text3 } }, '升级命令：'),
						Mono({}, info.command || 'npm install -g dsh-novel-forge@latest'))
					: null,
				info.checkedAt
					? h('span', { style: { fontSize: font.caption, color: color.textDim } }, `检测时间 ${info.checkedAt}`)
					: null,
			)
			: null,
	));
}

/** 书级设置去向：一句话说清去哪改，不在此展示当前值（全局页不摆书的数据）。 */
function BookSettingHint() {
	return h('div', {
		style: {
			display: 'flex', gap: space.sm, alignItems: 'flex-start',
			fontSize: font.caption, color: color.text3, lineHeight: 1.7,
			padding: `0 ${space.xs}px`,
		},
	},
		Ico('book', { size: 12 }),
		h('span', null,
			'每章字数、投放平台、本书偏好属于单本书：打开书 → 详情页改，或在会话里让模型改。'),
	);
}

/** 能力清单：收进折叠区——设置页先给「能调什么」，再看「面板能做什么」。 */
function CapabilityFold() {
	const cap = (can, text) => h('div', { style: { display: 'flex', gap: space.sm, alignItems: 'flex-start', fontSize: font.small } },
		h('span', { style: { flex: 'none', color: can ? color.ok : color.textDim, width: '12px' } }, can ? '✓' : '·'),
		h('span', { style: { flex: '1 1 auto', minWidth: 0, color: can ? color.text2 : color.text3, lineHeight: 1.6 } }, text),
	);
	return Fold({ title: '面板能做什么 / 必须回会话里做什么' },
		Section({ icon: Ico('layers', { size: 13 }), title: '装配了什么' },
			h('div', { style: stackStyle(space.xs) },
				cap(true, '全部 novel_* 工具；宿主工具面 + MCP 双通道'),
				cap(true, '硬约束（账本 / 门禁 / 机审 / 提案制）——判定权在代码'),
				cap(true, '润色 / 校对 / 打标 / 起草旁路引擎 + 本地检索（sqlite FTS5）'),
			),
		),
		h('div', { style: { marginTop: space.md } },
			Section({ icon: Ico('target', { size: 13 }), title: '这个面板能直接做' },
				h('div', { style: stackStyle(space.xs) },
					cap(true, '读章 / 改稿 / 存稿 / 导出 / 删除 / 改名 / 认领旧书 / 克隆模板'),
					cap(true, '一键润色校对（产物是提案，点「应用」才生效）'),
					cap(true, '批量起草（并发生成、串行提交，每章照过门禁）'),
					cap(true, '全书体检（死人复活 / 账本矛盾 / 伏笔超期 / 章号断档，零 token）'),
					cap(true, '世界书、朗读连播、批准或丢弃模型提案'),
				),
			),
			h('div', { style: { marginTop: space.md } },
				Section({ icon: Ico('book', { size: 13 }), title: '只能回会话里做' },
					h('div', { style: stackStyle(space.xs) },
						cap(false, '生成大纲 / 角色卡 / 细纲 / 设定（novel_outline / cast / world）'),
						cap(false, '去AI味评级 / 平台审稿 / 润色分析'),
						cap(false, '导入既有文稿（novel_import）；书库对比（novel_library）'),
					),
				),
			),
		),
	);
}

// 签名与调用点对齐：panel.js 渲染的是 h(SettingsView, { state: s })——props 解构必须是
// { state }，写成 state 直收会把整包 props 当成 state，panelConfig 恒 undefined、
// 整页只渲染「读不到宿主配置」（与其余视图 { state: s } 同形）。
export function SettingsView({ state: s }) {
	const pc = s.panelConfig ?? null;
	const draft = s.hostDraft ?? {};
	const draftCount = Object.keys(draft).length;
	return h('div', { style: stackStyle(space.lg) },
		h('div', { style: { display: 'flex', alignItems: 'center', gap: space.sm } },
			Btn({ variant: 'ghost', size: 'sm', action: 'back-from-settings' }, '← 返回'),
			h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', fontWeight: weight.semibold, fontSize: font.lead } }, Ico('settings', { size: 16 }), '设置'),
			h('span', { style: { flex: '1 1 auto' } }),
			Chip({}, 'v' + (window.__NOVEL_FORGE_VERSION__ || '?')),
		),

		h('p', { style: { margin: 0, fontSize: font.small, color: color.text2, lineHeight: 1.7 } },
			'全局开关对每本书都生效：改完点保存，dsh 会自动重载插件，不用重启。'),

		HostKnobs({ hostKnobs: pc?.hostKnobs, draft }),
		HostSaveBar({
			draftCount, saving: s.hostSaving, savedAt: s.hostSavedAt,
			error: s.error, notice: s.notice,
			writable: pc === null ? true : pc.hostConfigWritable !== false,
		}),
		RestartCommandCard({ copied: s.restartCopied === true }),
		VersionCard({ state: s }),
		BookSettingHint(),
		CapabilityFold(),

		h('p', { style: footerStyle },
			'凡需模型参与的动作，都会在审计里留 actor 记录。'),
	);
}
