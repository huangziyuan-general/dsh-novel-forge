// src/client/views/project-detail.js — 项目详情：六个标签（写作 / 资料 / 体检 / 提案 / 批量 / 章节）。
//
// 这个页面承担三件事，顺序就是版面顺序：
//   ① **看**：要素总览（档案/大纲/角色卡/设定/时间线）——书攒了什么（views/overview.js）
//   ② **查**：全书体检（GET /continuity，纯函数零 token）——哪儿对不上
//   ③ **改**：提案队列 + 本章编辑 + 润色/校对 + 批量起草
//
// 能力边界（0.13.2 起如实呈现，别再写「需要模型参与」糊过去）：
//   · 润色 / 校对 → 服务端有真端点（D1 旁路引擎），产物是**提案**，点应用才生效
//   · 批量起草 → 服务端有真端点（D2），并发生成、串行提交，每章仍过同一套门禁
//   · 写章 → 复用 D2 端点单章跑（from=当前章、count=1），同一条门禁链直接落盘
//   · 结构诊断 / 全书体检 → 服务端纯函数端点，零 token，面板直出结果
//   · 导入、带 continuity/voice/platform/censor 参数的 novel_audit → 仍在会话里调
import { h } from '../react.js';
import {
	color, space, font, weight, hintStyle, okStyle, errStyle, warnStyle,
	inputStyle, manuscriptStyle, stackStyle, tint, rowWrapStyle,
} from '../styles.js';
import { Card, Btn, Chip, StatTile, Fold, Mono, Feedback } from '../ui.js';
import { Ico } from '../icons.js';
import { phaseLabel } from '../../../lib/phases.js';
import { ChapterListView } from './chapters.js';
import { ProjectOverviewView } from './overview.js';
import { ProposalMergeView } from './proposal-merge.js';
import { ImpactReportView } from './impact.js';
import { ExtractionProposalView } from './extraction-proposals.js';
import { LedgerFields } from './ledger-fields.js';

/** 分段控件（替代并排两个描边按钮：当前项一眼看得出）。 */
function Segmented({ tab }) {
	// 1.10.0：emoji → 单色线性图标。图标 13px、标签 gap 3px，
	// 六栏在窄侧栏仍单行（实测 emoji 版同样宽度，SVG 更窄更稳）。
	const item = (value, label, icon) => {
		const active = tab === value;
		return h('button', {
			'data-action': 'detail-tab', 'data-tab': value,
			// 四态（常态 / 悬停 / 按下 / 选中）全部由 css.js 的 [data-nf-seg] 规则管：
			// 「选中」是状态不是伪类，用 data-active 表达，CSS 才能一次排好优先级
			//（底色若内联，选中项一悬停就会丢掉"选中"的样子）。
			'data-nf-seg': '1', 'data-active': active ? '1' : '0',
			style: {
				// 六个标签挤在窄侧栏：横向 padding 收到 6px，且强制不折行。
				// 折成「写 / 作」两行会让标签认不出来（实测 8px padding 必折）。
				flex: '1 1 0', padding: `${space.xs + 1}px ${space.sm}px`,
				whiteSpace: 'nowrap',
				border: 'none', borderRadius: '7px', cursor: 'pointer',
				fontFamily: 'inherit', fontSize: font.small,
				fontWeight: active ? weight.semibold : weight.normal,
				display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '3px',
			},
		}, Ico(icon, { size: 13 }), label);
	};
	return h('div', {
		style: {
			display: 'flex', gap: '2px', padding: '2px',
			borderRadius: '9px', background: color.inset,
		},
	},
		item('assets', '资料', 'book'),
		item('write', '写作', 'pen'),
		item('check', '体检', 'pulse'),
		item('proposals', '提案', 'checkCircle'),
		item('batch', '批量', 'bolt'),
		item('chapters', '章节', 'headphones'),
	);
}

/** 会话疲劳横幅（0.15.1）：服务端按当前会话聚合的首稿趋势——退化时提醒换会话。
 *  唯一按钮「创建新会话并交接」（用户钦定 2026-10-08）：单击即建新会话（服务端有归档
 *  能力就建+归档一起做），交接摘要自动进剪贴板、文本常驻横幅可手动复制。探测不到就不做假按钮。 */
function SessionFatigueBanner({ session, copied }) {
	if (!session?.warn) return null;
	// 分级（0.18.0 判据全 soft；体量护栏 1.0.5 起 hard）：hard = 继续写大概率整轮 400，
	// 用 danger 色和「体量判死」标题——它不是质量建议，不能再长得像一般提醒。
	const hard = session.level === 'hard';
	const est = session.contextEst;
	return h('div', {
		style: {
			border: `1px solid ${tint(hard ? color.danger : color.warn, 34)}`, borderRadius: '9px',
			padding: `${space.sm}px ${space.md}px`, background: tint(hard ? color.danger : color.warn, 10),
		},
	},
		h('div', { style: { display: 'flex', alignItems: 'baseline', gap: space.sm, flexWrap: 'wrap' } },
			h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '4px', fontWeight: weight.semibold, color: hard ? color.danger : color.warn } },
				Ico('warn', { size: 13 }), hard ? '上下文体量将满' : '会话疲劳'),
			h('span', { style: hintStyle },
				`本会话已写 ${session.chapters} 章 · 首稿均长 ${session.firstAvg} 字`
				// 口径必须写出来，但**按事实分流**（0.21.x）：0.18.0 的文案一律写
				// 「首稿＝门禁驳回前的初稿，非成稿」——可本章一次过时首稿**就是**成稿，
				// 那句话自相矛盾（真机实测：一次过的章，回执仍说首稿不是成稿）。
				// 现在看「本会话有几章的首稿被门禁驳回过」再落笔。
				+ ((session.rejectedFirstDrafts ?? 0) > 0
					? `（首稿＝门禁驳回前的初稿，非成稿（本会话 ${session.rejectedFirstDrafts} 章的首稿被驳回过）`
					: '（首稿＝该章第一次提交的稿；本会话各章均一次过，首稿即成稿')
				+ (session.bookFirstAvg > 0 ? ` · 其它会话首稿均值 ${session.bookFirstAvg} 字` : '')
				+ '）'),
		),
		// 体量估算（保守下限）常驻可见：先有数字再谈建议——和「自批占比」同一可见性思路
		est ? h('div', { style: { ...hintStyle, marginTop: space.xs } },
			`上下文体量预估 ${est.estTokens} tokens（${est.turns} 次写章 · 草稿 ${est.draftChars} 字，简报包等未全计）`
			+ ` ≈ ${est.pct}% / ${est.budgetTokens} 预算`) : null,
		// 会话归属兜底口径（1.0.5）：面板 id 与记账不同源时数字来自唯一会话，必须自报家门
		session.scopeNote ? h('div', { style: { ...hintStyle, marginTop: space.xs } }, `ℹ ${session.scopeNote}`) : null,
		h('div', { style: { ...hintStyle, marginTop: space.xs } },
			hard
				? '继续写大概率整轮 400（CONTEXT_WINDOW_EXCEEDED），报错发生在模型侧、工具救不回来。'
				: '对话历史堆积会稀释输出质量。'),
		h('div', { style: { ...hintStyle, marginTop: space.xs } },
			'书的状态全在盘上——换会话零损失。'),
		h('div', { style: { display: 'flex', alignItems: 'center', gap: space.sm, marginTop: space.sm } },
			// 唯一按钮（用户钦定 2026-10-08）：能建就建（服务端有归档能力就建+归档一起做）；
			// 交接摘要自动进剪贴板，摘要文本同时常驻下方——剪贴板失败也有手动路。
			session.canCreate ? Btn({ action: 'session-create', variant: 'secondary', size: 'sm' },
				copied ? '✓ 已创建——摘要已复制，可手动粘贴' : '创建新会话并交接') : null,
		),
		session.canCreate && session.handoff ? h('div', {
			style: {
				...hintStyle, marginTop: space.sm, whiteSpace: 'pre-wrap',
				maxHeight: '7em', overflowY: 'auto', userSelect: 'text',
			},
		}, session.handoff) : null,
	);
}

/** 体检结果里的一条问题。 */
function issueRow(issue, i, total) {
	const isErr = issue.severity === 'error';
	return h('div', {
		key: i,
		style: {
			display: 'flex', gap: space.sm, alignItems: 'flex-start',
			paddingTop: space.sm,
			marginTop: i === 0 ? 0 : space.sm,
			borderTop: i === 0 ? 'none' : `1px solid ${color.border1}`,
		},
	},
		h('span', { style: { flex: 'none', fontSize: font.small, color: isErr ? color.danger : color.warn } },
			isErr ? '✗' : '⚠'),
		h('div', { style: { flex: '1 1 auto', minWidth: 0 } },
			h('div', { style: { fontSize: font.small, lineHeight: 1.65 } }, issue.message ?? ''),
			h('div', { style: { marginTop: '2px', display: 'flex', gap: space.sm, flexWrap: 'wrap' } },
				Chip({ tone: isErr ? 'danger' : 'warn' }, issue.where ?? ''),
				Mono({}, issue.code ?? ''),
				total > 12 && i === 11 ? Chip({}, `…另有 ${total - 12} 条`) : null,			),
		),
	);
}

/** 批量起草的每条结果。 */
function batchRow(r, i) {
	const ok = r.ok === true;
	const usage = r.usage ?? {};
	const inputTokens = Number(usage.inputTokens ?? usage.inputTokenCount ?? 0);
	const outputTokens = Number(usage.outputTokens ?? usage.outputTokenCount ?? 0);
	const totalTokens = Number(usage.totalTokens ?? usage.totalTokenCount ?? (inputTokens + outputTokens));
	const metrics = [
		r.stage ? (r.stage === 'commit' ? '提交阶段' : '生成阶段') : '',
		r.route?.provider && r.route?.model ? `${r.route.provider}/${r.route.model}` : '',
		Number.isInteger(r.attempts) && r.attempts > 0 ? `调用 ${r.attempts} 次` : '',
		Number.isFinite(r.durationMs) ? `模型 ${(r.durationMs / 1000).toFixed(1)}s` : '',
		Number.isFinite(totalTokens) && totalTokens > 0 ? `${totalTokens} tokens` : '',
	].filter(Boolean).join(' · ');
	return h('div', {
		key: i,
		style: { display: 'flex', alignItems: 'flex-start', gap: space.sm, fontSize: font.small, padding: '2px 0' },
	},
		h('span', { style: { flex: 'none', color: ok ? color.ok : color.danger } }, ok ? '✓' : '✗'),
		h('span', { style: { flex: 'none', color: color.text3, minWidth: '52px' } }, `第 ${r.chapter} 章`),
		h('div', { style: { flex: '1 1 auto', minWidth: 0, wordBreak: 'break-word', color: ok ? color.text2 : color.danger } },
			h('div', null, ok
				? `${r.title ?? ''} ${r.chars ? `${r.chars} 字` : ''} v${r.version ?? 1}${r.noai?.level ? ` · 去AI味 ${r.noai.level}` : ''}`
				: (r.reason ?? r.contentGate?.reason ?? '未通过门禁')),
			// needs-attention 等记录的 resume 指引（改细纲/场景契约后重试）——
			// 只在 checkpoint JSON 里看不见等于没写，面板就地亮出来。
			!ok && r.note ? h('div', { style: { ...hintStyle, fontSize: font.caption, marginTop: '1px' } }, r.note) : null,
			metrics ? h('div', { style: { ...hintStyle, fontSize: font.caption, marginTop: '1px' } }, metrics) : null,
		),
	);
}

/** 持久化批量记录：不依赖本次请求还在内存里的 batchResult，重开面板也能排障。 */
export function BatchRecordsView({ checkpoint }) {
	const records = Array.isArray(checkpoint?.records)
		? [...checkpoint.records].filter((r) => Number.isInteger(r?.chapter)).sort((a, b) => a.chapter - b.chapter)
		: [];
	if (records.length === 0) return null;
	return h('div', { style: { marginTop: space.md } },
		h('div', { style: { ...hintStyle, fontSize: font.caption, marginBottom: space.xs } },
			`逐章任务记录（已写入断点，重开面板仍可看） · 批次 ${checkpoint.status ?? 'unknown'}`),
		...records.map((record) => batchRow({
			...record, ok: record.status === 'completed',
		}, record.chapter)),
	);
}

export function RecoveryCandidatesView({ candidates }) {
	const rows = Array.isArray(candidates) ? candidates : [];
	if (rows.length === 0) return null;
	return Card({ pad: space.md },
		h('div', {
			style: {
				fontWeight: weight.semibold, fontSize: font.small, color: color.text,
				borderLeft: `3px solid ${tint(color.accent, 45)}`,
				paddingLeft: space.sm, lineHeight: 1.4, marginBottom: space.md,
			},
		}, `失败正文恢复（${rows.length}）`),
		h('div', { style: { ...hintStyle, fontSize: font.caption, marginBottom: space.sm } },
			'候选只来自失败或被驳回的生成；载入编辑器后仍需人工检查与保存，绝不会自动成为正文。'),
		...rows.map((candidate) => h('div', { key: candidate.id, style: { marginBottom: space.sm } },
			h('div', { style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: space.xs } },
				Chip({ tone: candidate.stale ? 'warn' : 'accent' }, `第 ${candidate.chapter} 章 · ${candidate.chars} 字`),
				h('span', { style: { ...hintStyle, fontSize: font.caption } }, `${candidate.status} · ${candidate.error?.code ?? '候选'}`),
				Btn({ size: 'sm', variant: 'secondary', action: 'recovery-load', id: candidate.id }, '载入编辑器'),
			),
			candidate.preview ? h('div', { style: { ...hintStyle, fontSize: font.caption, marginTop: space.xs } }, candidate.preview) : null,
			candidate.stale ? h('div', { style: { ...warnStyle, fontSize: font.caption } }, '该章已有更新正文；恢复稿是旧候选，保存时会另存新版本。') : null,
		)),
	);
}

export function ProjectDetailView({ state: s }) {
	const chapters = s.chapterList ?? [];
	const maxWritten = chapters.reduce((m, c) => Math.max(m, c.no ?? 0), 0);
	const nextNo = maxWritten + 1;
	// 陈旧提案（superseded）也要列出来：apply 被陈旧守卫拒下时，错误文案让用户
	// 「请丢弃后基于最新版重提」，而面板此前只渲染 pending——用户在界面上根本看不到
	// 这条提案，丢弃按钮也就不存在，提示指向一个不存在的动作（流程死锁）。
	// 陈旧提案只给「丢弃」，不给「应用」（它已不可能生效，点了只会再撞一次守卫）。
	const pendingProposals = (s.proposals || []).filter((p) => p.status === 'pending' || p.status === 'superseded');
	const pendingCount = pendingProposals.filter((p) => p.status === 'pending').length;
	const revising = s.revising ?? null;

	// ── 战略蓝图（长线战略层）：状态来自详情 strategyView（服务端判定），
	// 批准按钮是人工通道——requireHumanProject 开着时模型面批不了，这里批。
	const strat = s.detail?.strategyView ?? null;
	const strategyBlock = strat === null ? null : Card({ tone: strat.status === 'approved' ? 'plain' : 'warn' },
		h('div', { style: { display: 'flex', alignItems: 'center', gap: space.sm, flexWrap: 'wrap' } },
			h('span', { style: { display: 'inline-flex', color: color.accent } }, Ico('target', { size: 14 })),
			h('span', { style: { fontWeight: weight.semibold, fontSize: font.small, letterSpacing: '.5px' } }, '战略蓝图'),
			Chip({ tone: strat.status === 'approved' ? 'ok' : strat.status === 'missing' ? 'danger' : 'warn' },
				strat.status === 'approved' ? '已批准' : strat.status === 'missing' ? '不存在' : '草稿未批准'),
			strat.complete ? Chip({ tone: 'ok' }, '完整') : Chip({ tone: 'warn' }, `缺口 ${strat.problems?.length ?? 0} 处`),
			h('span', { style: { flex: '1 1 auto' } }),
			strat.status === 'missing'
				? Btn({ size: 'sm', variant: 'primary', action: 'backfill-strategy' }, '生成蓝图骨架')
				: strat.status !== 'approved' && strat.complete
					? Btn({ size: 'sm', variant: 'primary', action: 'approve-strategy' }, '批准战略蓝图')
					: null,
		),
		h('div', { style: { ...hintStyle, fontSize: font.caption, marginTop: space.sm, lineHeight: 1.7 } },
			strat.status === 'missing'
				? '还没有战略蓝图——长线只有记账没有战略。点「生成蓝图骨架」从全书大纲卷头抽卷表骨架，或在会话里让模型 novel_outline strategy_save 立蓝图；填齐完整后在这里批准。新书默认无蓝图拒写正文（设置页「战略蓝图门禁」可改）。'
				: `预计 ${strat.totalChapters ?? '?'} 章 · ${strat.volumes ?? 0} 卷 · 上次复盘第 ${strat.lastReviewChapter ?? 0} 章。`
				+ (strat.complete ? '' : `缺口：${(strat.problems ?? []).slice(0, 3).join('；')}`)),
	);

	// ── 创作驾驶舱（GET /dashboard · 只读聚合，零 token）──
	const dash = s.dashboard;
	const review = dash?.platformReview;
	const readinessMeta = {
		blocked: { label: '受阻', tone: 'danger', card: 'danger' },
		attention: { label: '需处理', tone: 'warn', card: 'warn' },
		ready: { label: '可推进', tone: 'ok', card: 'plain' },
	}[dash?.readiness ?? 'ready'];
	const dashboardBlock = Card({ tone: readinessMeta.card },
		h('div', { style: { display: 'flex', alignItems: 'center', gap: space.sm, flexWrap: 'wrap' } },
			h('span', { style: { display: 'inline-flex', color: color.accent } }, Ico('target', { size: 14 })),
			h('span', { style: { fontWeight: weight.semibold, fontSize: font.small, letterSpacing: '.5px' } }, '创作驾驶舱'),
			dash ? Chip({ tone: readinessMeta.tone }, readinessMeta.label) : null,
			h('span', { style: { flex: '1 1 auto' } }),
			Btn({
				size: 'sm', variant: dash ? 'ghost' : 'secondary', action: 'refresh-dashboard',
				disabled: s.dashboardLoading,
			}, s.dashboardLoading ? '汇总中…' : dash ? '↻ 刷新' : '汇总'),
		),
		s.dashboardLoading && !dash
			? h('div', { style: { ...hintStyle, marginTop: space.sm } }, '正在聚合进度、体检、大纲、提案与平台口径……')
			: s.dashboardError
				? h('div', { style: { ...errStyle, fontSize: font.small, marginTop: space.sm, lineHeight: 1.7 } },
					`⚠️ 驾驶舱加载失败：${s.dashboardError}——先点重试；它失败不影响保存和写作。`)
				: !dash
					? h('div', { style: { ...hintStyle, fontSize: font.caption, marginTop: space.sm, lineHeight: 1.7 } },
						'把已有信号折叠成一个判断：现在该继续写、改体检、收大纲欠账，还是处理提案。')
					: h('div', { style: { marginTop: space.md } },
						h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: space.sm, marginBottom: space.sm } },
							// 字段级可选链：驾驶舱是只读聚合，服务端偶发缺字段时不能让整页白屏。
							StatTile({ value: dash.progress?.chapterCount ?? 0, label: '已写章' }),
							StatTile({ value: dash.progress?.nextChapter ?? '?', label: '下一章', tone: 'accent' }),
							StatTile({ value: dash.quality?.errors ?? 0, label: '硬伤', tone: (dash.quality?.errors ?? 0) > 0 ? 'danger' : 'ok' }),
							StatTile({ value: dash.quality?.warnings ?? 0, label: '警告', tone: (dash.quality?.warnings ?? 0) > 0 ? 'warn' : 'neutral' }),
							StatTile({ value: dash.outline?.overdue ?? 0, label: '欠账候选', tone: (dash.outline?.overdue ?? 0) > 0 ? 'warn' : 'neutral' }),
							StatTile({ value: dash.proposals?.pending ?? 0, label: '待批提案', tone: (dash.proposals?.pending ?? 0) > 0 ? 'warn' : 'neutral' }),
						),
						h('div', { style: { display: 'flex', flexDirection: 'column', gap: space.xs } },
							...(dash.actions ?? []).map((a, i) => h('div', {
								key: i,
								style: {
									display: 'flex', gap: space.sm, alignItems: 'flex-start',
									padding: `${space.xs}px 0`, borderTop: i === 0 ? 'none' : `1px solid ${color.border1}`,
								},
							},
								h('span', {
									style: {
										flex: 'none', fontSize: font.small,
										color: a.level === 'danger' ? color.danger : a.level === 'warn' ? color.warn : a.level === 'ok' ? color.ok : color.text3,
									},
								}, a.level === 'danger' ? '✗' : a.level === 'warn' ? '⚠' : a.level === 'ok' ? '✓' : '·'),
								h('span', { style: { flex: '1 1 auto', fontSize: font.small, lineHeight: 1.7 } }, a.text),
							))),
						// 质量债清单（novel.json.quality.debts 的面板落点）：硬债复核清单必须被作者
						// 看见——模型工具面 settle 不结 hard 债（结清权收归作者），「已核对，结清」
						// 是作者的主权动作（POST /projects/:id/quality/settle，actor='user'）。
						(dash.debts?.chapters?.length ?? 0) > 0
							? h('div', { style: { marginTop: space.sm, paddingTop: space.sm, borderTop: `1px solid ${color.border1}` } },
								h('div', { style: { fontWeight: weight.semibold, fontSize: font.small, marginBottom: space.xs } },
									`质量债 ${dash.debts.total} 笔（硬债 ${dash.debts.byLevel?.hard ?? 0} / 需重规划 ${dash.debts.byLevel?.major ?? 0} / 局部瑕疵 ${dash.debts.byLevel?.minor ?? 0}）`),
								h('div', { style: stackStyle(space.xs) },
									...dash.debts.chapters.map((c) => h('div', {
										key: c.chapter,
										style: { display: 'flex', gap: space.sm, alignItems: 'flex-start' },
									},
										h('div', { style: { flex: '1 1 auto', minWidth: 0 } },
											h('div', { style: { fontSize: font.small, fontWeight: weight.medium } },
												`第 ${c.chapter} 章 · ${c.level === 'hard' ? '硬债（force 放行历史）' : c.level === 'major' ? '需重规划' : '局部瑕疵'}`),
											...c.items.map((it, j) => h('div', {
												key: j, style: { ...hintStyle, fontSize: font.caption, lineHeight: 1.6 },
											}, `· ${it.message}`)),
										),
										Btn({
											size: 'sm', variant: 'ghost', action: 'settle-debt', id: c.chapter,
											disabled: Boolean(s.settling?.[c.chapter]),
										}, s.settling?.[c.chapter] ? '结清中…' : '已核对，结清'),
									))),
								h('div', { style: { ...hintStyle, fontSize: font.caption, marginTop: space.xs, lineHeight: 1.6 } },
									dash.debts.actionable))
							: null,
						h('div', { style: { ...hintStyle, fontSize: font.caption, marginTop: space.sm } },
							`平台口径：${dash.platform?.charMin ?? '?'}–${dash.platform?.charMax ?? '?'} 字（${dash.charSourceLabel ?? '默认'}）`),
						dash.ladders?.present && dash.ladders.flagged.length > 0
							? h('div', { style: { marginTop: space.sm, paddingTop: space.sm, borderTop: `1px solid ${color.border1}` } },
								h('div', { style: { fontWeight: weight.semibold, fontSize: font.small, marginBottom: space.xs } },
									`进度阶梯（第 ${dash.progress?.maxChapter ?? '?'} 章时点：${dash.ladders.overdue} 线逾期 · ${dash.ladders.stalled} 线停滞）`),
								h('div', { style: stackStyle(space.xs) },
									...dash.ladders.flagged.map((f, i) => h('div', { key: i, style: stackStyle(space.xs) },
										h('div', { style: { fontSize: font.small, fontWeight: weight.medium } }, f.name),
										...f.issues.map((msg, j) => h('div', { key: j, style: { ...hintStyle, fontSize: font.caption, color: color.warn } }, `⚠ ${msg}`))))))
							: null),

		review?.available
			? h('div', { style: { marginTop: space.sm, paddingTop: space.sm, borderTop: `1px solid ${color.border1}` } },
				h('div', { style: { display: 'flex', gap: space.sm, flexWrap: 'wrap', alignItems: 'baseline' } },
					h('span', { style: { fontWeight: weight.semibold, fontSize: font.small } }, '平台审稿抽样'),
					h('span', { style: { ...hintStyle, fontSize: font.caption } },
						`${review.name} · 前 3 + 最近 12 · ${review.scanned} 章 · 平均分 ${review.avgScore} · 硬伤 ${review.errors} · 警告 ${review.warnings}`)),
				review.topIssues?.length > 0
					? h('div', { style: { display: 'flex', flexDirection: 'column', gap: space.xs, marginTop: space.sm } },
						review.topIssues.map((item, i) => h('div', {
							key: `${item.chapter}-${item.key}-${i}`,
							style: {
								paddingLeft: space.sm,
								borderLeft: `2px solid ${item.level === 'error' ? color.danger : color.warn}`,
								fontSize: font.caption, lineHeight: 1.7,
							},
						},
							h('div', { style: { color: item.level === 'error' ? color.danger : color.warn } },
								`第 ${item.chapter} 章 · ${item.label}：${item.value}${item.target ? `（目标 ${item.target}）` : ''}`),
							item.advice ? h('div', { style: { color: color.text3 } }, item.advice) : null,
							Number.isInteger(item.chapter) && item.chapter > 0
								? h('div', { style: { marginTop: space.xs } },
									Btn({
										size: 'sm', variant: 'ghost', action: 'review-open-chapter', id: item.chapter,
										title: `打开第 ${item.chapter} 章编辑`,
										ariaLabel: `打开第 ${item.chapter} 章编辑`,
									}, `打开第 ${item.chapter} 章`),
								)
								: null,
						)))
					: h('div', { style: { ...hintStyle, fontSize: font.caption, marginTop: space.xs } }, '抽样没有命中平台硬伤或警告。'))
			: null,
	);

	// ── 面包屑 ──
	const crumb = h('div', { style: { display: 'flex', alignItems: 'center', gap: space.sm, minWidth: 0 } },
		Btn({ variant: 'ghost', size: 'sm', action: 'back' }, '← 返回'),
		h('span', {
			style: {
				fontWeight: weight.semibold, fontSize: font.lead, minWidth: 0,
				overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
			},
		}, s.detail?.title || s.selected || ''),
		s.detail?.stage ? Chip({ tone: 'accent' }, phaseLabel(s.detail.stage)) : null,
	);

	// ── 全书体检（GET /continuity · 服务端纯函数，零 token）──
	const cont = s.continuity;
	const continuityBlock = Card({ tone: cont && cont.ok === false ? 'danger' : 'plain' },
		h('div', { style: { display: 'flex', alignItems: 'center', gap: space.sm } },
			h('span', { style: { display: 'inline-flex', color: color.accent } }, Ico('pulse', { size: 14 })),
			h('span', { style: { fontWeight: weight.semibold, fontSize: font.small, letterSpacing: '.5px' } }, '全书体检'),
			cont
				? Chip({ tone: cont.ok ? 'ok' : 'danger' },
					cont.ok ? '未发现硬伤' : `${cont.stats?.errors ?? 0} 处硬伤`)
				: null,
			h('span', { style: { flex: '1 1 auto' } }),
			Btn({
				size: 'sm', variant: cont ? 'ghost' : 'secondary', action: 'continuity',
				disabled: s.continuityLoading,
			}, s.continuityLoading ? '体检中…' : cont ? '↻ 重跑' : '开始体检'),
		),

		s.continuityLoading
			? h('div', { style: { ...hintStyle, marginTop: space.sm } }, '正在核对账本、伏笔、时间线与文件……')
			: !cont
				? h('div', { style: { ...hintStyle, fontSize: font.caption, marginTop: space.sm, lineHeight: 1.7 } },
					'查的是「死人复活 / 账本前后矛盾 / 伏笔超期未收 / 章号断档 / 人物卡缺失」这类机器判得出来的硬伤 —— 全部是纯本地计算，不花 token。')
				: h('div', { style: { marginTop: space.md } },
					h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: space.sm, marginBottom: cont.issues?.length ? space.sm : 0 } },
						StatTile({ value: cont.stats?.chapters ?? 0, label: '章节', tone: 'accent' }),
						StatTile({ value: cont.stats?.facts ?? 0, label: '台账' }),
						StatTile({ value: cont.stats?.foreshadows ?? 0, label: '伏笔' }),
						StatTile({ value: cont.stats?.deaths ?? 0, label: '死亡实体' }),
						StatTile({ value: cont.stats?.errors ?? 0, label: '硬伤', tone: (cont.stats?.errors ?? 0) > 0 ? 'danger' : 'ok' }),
						StatTile({ value: cont.stats?.warnings ?? 0, label: '警告', tone: (cont.stats?.warnings ?? 0) > 0 ? 'warn' : 'neutral' }),
					),
					cont.issues?.length > 0
						? h('div', null,
							...cont.issues.slice(0, 12).map((it, i) => issueRow(it, i, cont.issues.length)),
							// 截断的其余条目可展开：只给计数不给出口，等于让人干瞪眼
							cont.issues.length > 12
								? Fold({ title: `展开其余 ${cont.issues.length - 12} 条` },
									...cont.issues.slice(12).map((it, i) => issueRow(it, i + 12, cont.issues.length)))
								: null,
						)
						: h('div', { style: { ...okStyle, fontSize: font.small } },
							'账本、伏笔、时间线、文件都对得上。'),
				),

		s.continuityError
			? Feedback({ tone: 'err' }, s.continuityError)
			: null,
	);

	// ── 黄金三章诊断（GET /diagnose · 与 novel_diagnose 同一纯函数，零 token）──
	const diag = s.diagnosis;
	const diagnosisBlock = Card({ tone: 'plain' },
		h('div', { style: { display: 'flex', alignItems: 'center', gap: space.sm } },
			h('span', { style: { display: 'inline-flex', color: color.accent } }, Ico('pulse', { size: 14 })),
			h('span', { style: { fontWeight: weight.semibold, fontSize: font.small, letterSpacing: '.5px' } }, '黄金三章诊断'),
			h('span', { style: { flex: '1 1 auto' } }),
			Btn({
				size: 'sm', variant: diag ? 'ghost' : 'secondary', action: 'diagnose',
				disabled: s.diagnosisLoading,
			}, s.diagnosisLoading ? '诊断中…' : diag ? '↻ 重跑' : '开始诊断'),
		),
		s.diagnosisLoading
			? h('div', { style: { ...hintStyle, marginTop: space.sm } }, '正在按词表给前三章打分……')
			: !diag
				? h('div', { style: { ...hintStyle, fontSize: font.caption, marginTop: space.sm, lineHeight: 1.7 } },
					'对前三章做确定性打分：钩子强度 / 开场质量 / 冲突密度 / 信息灌输度（0-100）。纯词表算法，零 token —— 与会话里调 novel_diagnose 是同一个函数。')
				: h('div', { style: { marginTop: space.md } },
					h('div', { style: { ...okStyle, fontSize: font.small, marginBottom: space.sm } }, diag.overall),
					h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: `${space.xs}px ${space.lg}px`, marginBottom: space.sm } },
						...(diag.perChapter ?? []).map((c) => h('div', {
							key: c.chapter,
							style: { fontSize: font.caption, color: color.text3, lineHeight: 1.9 },
						}, `第 ${c.chapter} 章《${c.title}》`,
						h('div', { style: { fontFamily: color.mono, fontSize: font.caption } },
							`钩子 ${c.hook} · 开场 ${c.opening} · 冲突 ${c.conflict} · 灌输 ${c.infodump}`)))),
					(diag.issues ?? []).length > 0
						? h('div', { style: { display: 'flex', flexDirection: 'column', gap: `${space.xs}px` } },
							...(diag.issues ?? []).slice(0, 8).map((it, i) => h('div', {
								key: i, style: { ...hintStyle, fontSize: font.caption },
							}, `· ${it}`)))
						: null,
				),
		s.diagnosisError
			? Feedback({ tone: 'err' }, s.diagnosisError)
			: null,
	);

	// ── 提案队列（用户主权动作：工具面刻意没有 apply）──
	const proposalsBlock = Card({ tone: pendingCount > 0 ? 'warn' : 'plain' },
		h('div', { style: { display: 'flex', alignItems: 'center', gap: space.sm } },
			h('span', { style: { display: 'inline-flex', color: color.accent } }, Ico('checkCircle', { size: 14 })),
			h('span', { style: { fontWeight: weight.semibold, fontSize: font.small, letterSpacing: '.5px' } }, '待批准提案'),
			pendingCount > 0 ? Chip({ tone: 'warn' }, String(pendingCount)) : null,
h('span', { style: { flex: '1 1 auto' } }),
			// 常驻刷新：队列只在开书/应用动作时加载——写作会话新建提案后，挂着面板的
			// 用户需要明示入口（焦点自动重拉是兜底）；加载中/动作中不显示避免歧义
			!s.proposalsLoading && !s.proposalBusy
				? Btn({ variant: 'secondary', size: 'sm', action: 'reload-proposals', title: '重拉提案队列' }, '刷新')
				: null,
			s.proposalBusy ? h('span', { style: { ...hintStyle, fontSize: font.caption } }, '处理中…') : null,
		),
		s.proposalsLoading
			? h('div', { style: { ...hintStyle, fontSize: font.caption, marginTop: space.sm } }, '加载中…')
			: s.proposalsError
				? h('div', { style: { display: 'flex', flexDirection: 'column', gap: space.xs, marginTop: space.sm } },
					h('div', { style: { ...hintStyle, fontSize: font.caption, color: color.danger, lineHeight: 1.7 } },
						`⚠️ 提案队列加载失败：${s.proposalsError}——这**不是**「没有待批」，点重试再拉一次。`),
					Btn({ variant: 'secondary', action: 'reload-proposals' }, '重试'))
				: pendingProposals.length === 0
				? h('div', { style: { ...hintStyle, fontSize: font.caption, marginTop: space.sm, lineHeight: 1.7 } },
					'没有待批的修订。模型改稿（含面板上的润色/校对）都先落到这里，由你点「应用」才生成新版本。')
				: h('div', { style: stackStyle(space.xs) },
					...pendingProposals.map((p) => {
						const busy = s.proposalBusy === p.id;
						const open = s.proposalDetail?.id === p.id;
						const stale = p.status === 'superseded';
						const when = p.createdAt ? String(p.createdAt).slice(5, 16).replace('T', ' ') : '';
						// 「是什么」一句话：模型附的 reason 最能说明白改了什么；
						// 没写 reason 就给正文摘要；文件丢了要明说（建议丢弃）。
						const what = p.missing
							? '⚠️ 提案文件缺失（索引还在、文件被删）——建议直接丢弃'
							: stale
								? '⏳ 已陈旧：它基于的正文版本已被后来的写章/润色顶掉了，应用会把正文改回旧版——丢弃后请让模型基于最新版重提'
								: (p.reason || p.preview || '（模型未附说明——点「查看」读全文再决定）');
						const detail = s.proposalDetail;
						return h('div', {
							key: p.id,
							style: {
								display: 'flex', flexDirection: 'column', gap: space.xs,
								padding: `${space.sm}px ${space.md}px`,
								borderRadius: '8px', background: color.surface2,
							},
						},
							// 行 1：哪一章 + 章标题 + 何时提的 + 三个动作
							h('div', { style: { display: 'flex', alignItems: 'center', gap: space.sm, flexWrap: 'wrap' } },
								h('span', { style: { flex: '1 1 auto', minWidth: 0, fontSize: font.small, fontWeight: weight.semibold } },
									`第 ${p.chapter} 章${p.title ? ' · ' + p.title : ''}`,
									h('span', { style: { ...hintStyle, fontSize: font.caption, marginLeft: space.sm, fontWeight: weight.normal } },
										`${p.id}${when ? ' · ' + when : ''}`)),
								Btn({ size: 'sm', action: 'proposal-view', id: p.id }, Ico('eye', { size: 13 }), open ? '收起' : '查看'),
								// 陈旧提案没有「应用」：点了只会再撞一次陈旧守卫（且把索引又写一遍）
								stale
									? Chip({ tone: 'warn' }, '已陈旧')
									: Btn({ size: 'sm', variant: 'primary', action: 'proposal-apply', id: p.id, disabled: busy },
										busy ? '…' : '应用'),
								Btn({ size: 'sm', variant: 'danger', action: 'proposal-discard', id: p.id, disabled: busy }, '丢弃'),
							),
							// 行 2：提案要干嘛（一句话说明 / 摘要）
							h('div', { style: { ...hintStyle, fontSize: font.caption, lineHeight: 1.7 } }, what),
							// 账本变更（可选）：与「应用 / 应用合并稿」**同一次提交**。
							// 按提案 id 分桶——给第 3 章提案敲的行不能粘到第 5 章；留空则不提交，
							// 服务端沿用后台抽取（ledgerExtract），与加这个入口之前完全一致。
							// 只给「还能应用」的提案显示：陈旧/文件缺失的卡片没有提交入口，
							// 摆一个按不下去的输入框等于骗人。
							!stale && !p.missing ? LedgerFields({
								open: s.proposalLedgerOpen?.[p.id] === true,
								fields: {
									toggle: 'proposal-ledger-open',
									facts: 'proposal-ledger-facts',
									evidence: 'proposal-ledger-evidence',
									cognition: 'proposal-ledger-cognition',
								},
								values: s.proposalLedger?.[p.id] ?? {},
								result: s.proposalLedgerResult?.[p.id] ?? null,
								pid: p.id,
								resetKey: s.proposalLedgerEpoch?.[p.id] ?? 0,
								ariaPrefix: '提案账本',
							}) : null,
							// 行 3：展开的全文（应用前可通读修订稿）
							open && (detail.loading
								? h('div', { style: { ...hintStyle, fontSize: font.caption } }, '加载全文中…')
								: detail.error
									? h('div', { style: { ...errStyle, fontSize: font.caption } }, detail.error)
									: h('div', null,
										h('div', {
										style: {
											maxHeight: '260px', overflowY: 'auto', whiteSpace: 'pre-wrap',
											fontSize: font.caption, lineHeight: 1.8, color: color.text2,
											padding: space.sm, borderRadius: '6px', background: color.surface1,
										},
										}, detail.data?.content ?? '（提案内容为空）'),
										ProposalMergeView({ state: s, proposal: p }),
									)),
						);
					}),
				),
	);

	// ── 本章编辑 ──
	const chapterOptions = Array.from({ length: Math.max(1, (s.detail?.chapters ? Object.keys(s.detail.chapters).length : 0) + 1) }, (_, i) => i + 1);
	const editBlock = Card({ tone: 'plain' },
		// 头部：章节切换 + 写章 + 保存（原「✍️ 本章」常驻条并入，随稿纸一起放在待批准提案下方）
		h('div', { style: { display: 'flex', alignItems: 'center', gap: space.sm, flexWrap: 'wrap' } },
			h('span', { style: { display: 'inline-flex', color: color.accent } }, Ico('pen', { size: 14 })),
			h('span', { style: { fontWeight: weight.semibold, fontSize: font.small, letterSpacing: '.5px' } }, '本章'),
			h('select', {
				'data-field': 'chapterNo', value: String(s.chapterNo),
				'aria-label': '切换到第几章',
				style: { ...inputStyle, width: 'auto', padding: '3px 6px' },
			}, chapterOptions.map((no) => h('option', { key: no, value: String(no) }, `第 ${no} 章`))),
			Btn({ size: 'sm', variant: 'ghost', action: 'write', disabled: s.batchBusy },
				Ico('pen', { size: 13 }), s.batchBusy ? '写作中…' : '写章'),
			// 闸门收紧 B 的人通道：人工批准本章细纲（REST /approve，via:'panel'）。
			// requireHumanApprove 开着时这是唯一批准入口；没开时也可用（自批占比看板会区分）。
			Btn({ size: 'sm', variant: 'ghost', action: 'approve-outline' },
				Ico('checkCircle', { size: 13 }), '批准细纲'),
			h('span', { style: { flex: '1 1 auto' } }),
			Btn({ size: 'sm', variant: 'primary', action: 'save' }, Ico('checkCircle', { size: 13 }), '保存'),
		),
		h('div', { style: { ...hintStyle, fontSize: font.caption, marginTop: space.xs, lineHeight: 1.6 } },
			s.chapterNo > maxWritten ? '这一章还没落盘 —— 点「写章」直接过门禁链落盘' : '写章 = 生成新版本（旧稿保留）；润色 / 校对产物是提案'),

		// 保存被门禁拦下：原文必须摆出来（判定逐条可执行），并给一次显式放行。
		// 面板保存与 novel_write_chapter 共用同一套判定，这里不是新规则，是那条规则的可见面。
		s.saveBlocked ? h('div', { style: { marginTop: space.sm } },
			Feedback({ tone: 'err' }, s.saveBlocked),
			h('div', { style: { ...rowWrapStyle(space.xs), marginTop: space.xs } },
				Btn({ size: 'sm', variant: 'secondary', action: 'save-force' }, '仍要保存（跳过内容门禁·记审计）'),
				h('span', { style: { ...hintStyle, fontSize: font.caption } },
					'字数不足、账本冲突这类硬判定，「仍要保存」也顶不开'),
			),
		) : null,

		// 账本变更（可选）：与正文**同一次保存**提交。三段格式与写章链 / REST 入参完全同形，
		// 服务端按同一套校验（证据逐字、同章改值冲突拒绝、坏格式 400）；留空则沿用后台抽取。
		// 组件实现在 views/ledger-fields.js（提案面板共用同一份，避免两处措辞/字段名漂移）。
		LedgerFields({
			open: s.ledgerOpen === true,
			fields: { toggle: 'ledger-open', facts: 'ledger-facts', evidence: 'ledger-evidence', cognition: 'ledger-cognition' },
			values: { facts: s.ledgerFacts, evidence: s.ledgerEvidence, cognition: s.ledgerCognition },
			result: s.ledgerResult ?? null,
			resetKey: s.ledgerEpoch ?? 0,
		}),

		// 润色 / 校对走真端点，产物是提案（点「应用」才生效）
		h('div', { style: { ...rowWrapStyle(space.xs), marginTop: space.md } },
				Btn({ size: 'sm', variant: 'secondary', action: 'review-options', disabled: s.chapterNo > maxWritten },
					Ico('checkCircle', { size: 13 }), s.reviewVisible ? '收起审稿项' : '审稿项'),
			Btn({ size: 'sm', variant: 'accent', action: 'polish', disabled: revising !== null || s.chapterNo > maxWritten },
				Ico('sparkle', { size: 13 }), revising === 'polish' ? '润色中…' : '润色'),
			Btn({ size: 'sm', variant: 'secondary', action: 'proofread', disabled: revising !== null || s.chapterNo > maxWritten },
				Ico('eye', { size: 13 }), revising === 'proofread' ? '校对中…' : '校对'),
			h('span', { style: { ...hintStyle, fontSize: font.caption } },
				'产物是提案（在「待批准提案」里点「应用」才生成新版本）'),
				Btn({ size: 'sm', variant: 'ghost', action: 'impact', disabled: s.impactLoading || s.chapterNo > maxWritten },
					s.impactLoading ? '核对中…' : '↗ 前章影响'),
		),

			s.reviewVisible ? h('div', { style: { marginTop: space.sm, padding: space.sm, borderRadius: '8px', background: color.surface2 } },
				s.reviewLoading ? h('div', { style: hintStyle }, '正在生成审稿项（零 token）…') : null,
				s.reviewError ? Feedback({ tone: 'err' }, s.reviewError) : null,
				!s.reviewLoading && !s.reviewError ? h('div', null,
					h('div', { style: { ...rowWrapStyle(space.xs), marginBottom: space.xs } },
						h('span', { style: hintStyle }, `已选 ${s.reviewSelectedIssueIds.length}/${s.reviewIssues.length} 条；未选意见不会进入提示词`),
						Btn({ size: 'sm', variant: 'ghost', action: 'review-select-all' }, '全选'),
						Btn({ size: 'sm', variant: 'ghost', action: 'review-select-none' }, '全不选'),
					),
					...s.reviewIssues.map((issue) => h('div', {
						key: issue.id, style: { display: 'flex', alignItems: 'flex-start', gap: space.xs, marginBottom: space.xs, fontSize: font.caption, color: color.text2 },
					},
						h('input', {
							type: 'checkbox', 'data-field': 'review-issue', 'data-id': issue.id,
							checked: s.reviewSelectedIssueIds.includes(issue.id),
							disabled: issue.status === 'resolved' || issue.status === 'stale',
						}),
						h('div', { style: { flex: 1 } },
							h('div', null,
								issue.status === 'resolved' ? Chip({ tone: 'ok' }, '已解决') : issue.status === 'stale' ? Chip({ tone: 'warn' }, '锚点失效') : Chip({ tone: 'accent' }, '待处理'),
								` ¶${issue.paragraph ?? '全章'}：${(issue.issues ?? []).join('；')}`,
							),
							issue.quote ? h('div', { style: { ...hintStyle, marginTop: '2px' } }, `引文：${String(issue.quote).slice(0, 90)}${String(issue.quote).length > 90 ? '…' : ''}`) : null,
						),
						issue.status === 'open' || issue.status === undefined
							? Btn({ size: 'sm', variant: 'ghost', action: 'annotation-status', id: issue.id, choice: 'resolved' }, '解决')
							: Btn({ size: 'sm', variant: 'ghost', action: 'annotation-status', id: issue.id, choice: 'open', disabled: issue.status === 'stale' }, '重开'),
					)),
					s.reviewIssues.length === 0 ? h('div', { style: hintStyle }, '没有自动病灶项；可只填作者指导进行定向润色。') : null,
					h('textarea', {
						'data-field': 'review-guidance', defaultValue: s.reviewGuidance, rows: 3,
						placeholder: '作者指导（可选）：只改哪段、保留什么、不要动什么…',
						'aria-label': '润色作者指导', style: { ...inputStyle, marginTop: space.xs },
					}),
				) : null,
			) : null,

			ImpactReportView({ state: s }),

		s.error ? Feedback({ tone: 'err' }, s.error) : null,
		s.notice ? Feedback({ tone: 'ok' }, s.notice) : null,

		// 应用提案后的门禁提示：服务端已把这版正文过了一遍内容门禁（lib/proposals.js），
		// 应用是用户主权（不拦），但「改出了死人复活 / 隐藏人物泄底」必须当场看见。
		s.gateNotice ? h('div', {
			role: 'alert',
			style: { ...stackStyle(space.xs), marginTop: space.sm, gap: space.xs },
		},
			h('div', { style: warnStyle },
				`⚠ 刚应用的第 ${s.gateNotice.chapter} 章 v${s.gateNotice.version} 有门禁提示：`),
			...(s.gateNotice.blocking ?? []).map((m, i) =>
				h('div', { key: `gb${i}`, style: errStyle }, `✗ ${m}`)),
			...(s.gateNotice.warnings ?? []).map((m, i) =>
				h('div', { key: `gw${i}`, style: warnStyle }, `· ${m}`)),
		) : null,

		// 未保存离开确认：返回 / 换章前有改动时，先问一句
		s.discardPending
			? h('div', {
				style: {
					display: 'flex', alignItems: 'center', gap: space.sm,
					marginTop: space.md, padding: `${space.sm}px ${space.md}px`,
					borderRadius: '8px', background: tint(color.warn, 12),
					border: `1px solid ${tint(color.warn, 30)}`,
				},
			},
				h('span', { style: { flex: '1 1 auto', fontSize: font.small, color: color.warn } }, '本章有未保存的改动'),
				Btn({ size: 'sm', variant: 'danger', action: 'discard-confirm' }, '丢弃改动'),
				Btn({ size: 'sm', action: 'discard-cancel' }, '取消'),
			)
			: null,

		// 稿纸区（key 带版本号，刷新章节时强制重建以吸收新的 defaultValue）
		h('textarea', {
			'data-field': 'draft', key: `draft-${s.draftVersion}`,
			defaultValue: s.draft, placeholder: '本章正文…',
			'aria-label': '本章正文', rows: 9,
			style: { ...manuscriptStyle, marginTop: space.md, display: 'block' },
		}),

		h('div', { style: { display: 'flex', alignItems: 'center', gap: space.xs, marginTop: space.sm, flexWrap: 'wrap' } },
			Btn({ size: 'sm', variant: 'ghost', action: 'refresh' }, Ico('refresh', { size: 13 }), '刷新'),
			// 导出：格式与 novel_export 同口径（md/txt/docx/epub），可勾「按卷拆分」（卷区间读全书大纲）。
			h('select', {
				'data-field': 'export-format', value: s.exportFormat ?? 'txt',
				'aria-label': '导出格式', title: '导出格式',
				style: { ...inputStyle, width: 'auto', padding: '3px 6px' },
			}, [['txt', 'TXT'], ['md', 'Markdown'], ['docx', 'Word'], ['epub', 'EPUB']].map(([v, label]) =>
				h('option', { key: v, value: v }, label))),
			Btn({ size: 'sm', variant: 'ghost', action: 'export', disabled: s.exporting },
				Ico('download', { size: 13 }), s.exporting ? '导出中…' : '导出'),
			h('label', {
				style: { display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: font.caption, color: color.text2, cursor: 'pointer' },
				title: '按全书大纲的卷区间一卷一个文件（与 novel_export split_volumes 同口径）',
			},
				h('input', { type: 'checkbox', 'data-field': 'export-split', checked: s.exportSplit === true }),
				'按卷拆分'),
			Btn({ size: 'sm', variant: 'ghost', action: 'goto-lorebook', id: s.selected }, Ico('book', { size: 13 }), '世界书'),
			h('span', { style: { flex: '1 1 auto' } }),
			s.deleteState === 'confirm'
				? Btn({ size: 'sm', action: 'delete-cancel' }, '取消删除')
				: null,
			// 'busy'（请求在途）也必须有自己的样子：只判 'confirm' 会让按钮在 await
			// 窗口里退回「删除」，看着像确认被吞掉。控制器已忽略重复点击，这里补视觉。
			Btn({ size: 'sm', variant: 'danger', action: 'delete', disabled: s.deleteState === 'busy' },
				s.deleteState === 'busy' ? '删除中…' : s.deleteState === 'confirm' ? '确认删除这本书？' : '删除'),
		),

		// 能力边界（0.13.2 起如实呈现）：写章/诊断/体检面板直做；导入与全量审计仍在会话
		h('div', { style: { ...hintStyle, fontSize: font.caption, marginTop: space.md, lineHeight: 1.7 } },
			'写章（走门禁链落盘）、黄金三章诊断、全书体检都已在面板直做。仍需会话的：',
			h('code', {
				style: {
					fontFamily: color.mono,
					background: color.surface2, borderRadius: '4px', padding: '0 4px',
				},
			}, 'novel_import'),
			'（导书）、带一致性/平台审稿/敏感自查参数的 ',
			h('code', {
				style: {
					fontFamily: color.mono,
					background: color.surface2, borderRadius: '4px', padding: '0 4px',
				},
			}, 'novel_audit'),
			'（结果进审计流，面板的机审子集已在「全书体检」覆盖）。'),
	);

	// ── 批量起草（D2：并发生成、串行提交，每章仍过同一套门禁）──
	const batch = s.batchResult;
	const batchCheckpoint = s.batchResult?.checkpoint ?? s.detail?.batchCheckpoint;
	// 批量起草已独占一个 tab，不再折叠：标题 + 内容直接平铺，省掉「展开」这一步。
	const batchBlock = Card({ pad: space.md },
		h('div', { style: { display: 'flex', alignItems: 'center', gap: space.sm, marginBottom: space.md } },
			h('span', { style: { display: 'inline-flex', color: color.accent } }, Ico('bolt', { size: 14 })),
			h('span', {
				style: {
					fontWeight: weight.semibold, fontSize: font.small, color: color.text,
					letterSpacing: '.5px', lineHeight: 1.4,
				},
			}, `批量起草（从第 ${s.batchFrom ?? nextNo} 章起 ${s.batchCount ?? 3} 章）`),
		),
		h('div', { style: { ...hintStyle, fontSize: font.caption, lineHeight: 1.7, marginBottom: space.md } },
			'并发生成、串行提交：每一章照样过机审、内容门禁、账本、契约指标，',
			'单章被拦下不影响其它章。没有细纲或细纲未批准的章会直接被挡（可勾选强制）。'),
		h('div', { style: { display: 'flex', alignItems: 'center', gap: space.sm, flexWrap: 'wrap' } },
			// label 包住控件：点文字即聚焦输入框，读屏也能念出字段名
			h('label', { style: { display: 'flex', alignItems: 'center', gap: space.xs, fontSize: font.small, color: color.text3 } },
				'起始章',
				h('input', {
					'data-field': 'batch-from', type: 'number', min: 1,
					value: String(s.batchFrom ?? nextNo),
					style: { ...inputStyle, width: '64px' },
				})),
			h('label', { style: { display: 'flex', alignItems: 'center', gap: space.xs, fontSize: font.small, color: color.text3 } },
				'数量',
				h('input', {
					'data-field': 'batch-count', type: 'number', min: 1, max: 20,
					value: String(s.batchCount ?? 3),
					style: { ...inputStyle, width: '64px' },
				})),
			h('label', { style: { display: 'flex', alignItems: 'center', gap: space.xs, fontSize: font.small, color: color.text3 } },
				'并发',
				h('select', {
					'data-field': 'batch-concurrency', value: String(s.batchConcurrency ?? 1),
					style: { ...inputStyle, width: 'auto', padding: '3px 6px' },
				}, [1, 2, 3, 4].map((n) => h('option', { key: n, value: String(n) }, String(n))))),
		),
		h('label', { style: { display: 'flex', alignItems: 'center', gap: space.xs, fontSize: font.caption, color: color.text3, marginTop: space.sm } },
			h('input', {
				'data-field': 'batch-force', type: 'checkbox',
				defaultChecked: s.batchForce === true,
			}),
			'强制：跳过「细纲未批准 / 熔断计数」两道（内容门禁不跳）'),
		h('div', { style: { marginTop: space.md, display: 'flex', gap: space.sm, flexWrap: 'wrap', alignItems: 'center' } },
			Btn({ variant: 'primary', action: 'draft-batch', disabled: s.batchBusy },
				s.batchBusy ? '起草中…（可能几分钟）' : '开始批量起草'),
			(() => {
				const ck = s.detail?.batchCheckpoint;
				if (!ck || ck.status === 'done' || s.batchBusy) return null;
				return Btn({ variant: 'ghost', action: 'draft-batch-resume' },
					`继续上次批量（第${ck.from}–${Number(ck.from) + Number(ck.count) - 1} 章，已落 ${Array.isArray(ck.completed) ? ck.completed.length : 0}）`);
			})(),
		),

		batch
			? h('div', { style: { marginTop: space.lg } },
				h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: space.sm, marginBottom: space.sm } },
					StatTile({ value: batch.stats?.committed ?? 0, label: '落盘', tone: 'ok' }),
					StatTile({ value: batch.stats?.failed ?? 0, label: '被拦', tone: (batch.stats?.failed ?? 0) > 0 ? 'danger' : 'neutral' }),
					StatTile({ value: batch.concurrency ?? 1, label: '并发' }),
				),
				...(batch.warnings ?? []).map((w, i) => h('div', { key: i, style: { ...hintStyle, fontSize: font.caption } }, `· ${w}`)),
				batchCheckpoint?.records?.length > 0
					? null
					: h('div', { style: { marginTop: space.sm } }, ...(batch.results ?? []).map(batchRow)),
			)
			: null,
		h(BatchRecordsView, { checkpoint: batchCheckpoint }),
			h(RecoveryCandidatesView, { candidates: s.detail?.recoveryCandidates }),
	);

	// ── 每章字数（用户 2026-10-20 要求面板能设）──
	// 显示的是服务端算好的 charView（生效区间 + 出处）：优先级「本书自定义 > 平台口径 >
	// 插件默认」只有一份实现在 lib/store.js，面板不重算——两处算出不同数字就是本轮的病。
	const charView = s.detail?.charView ?? null;
	const customChars = charView?.charLimits ?? '';
	const charsBusy = s.charsSaving === true;
	const charLimitsBlock = Card({ tone: s.charsError ? 'danger' : 'plain' },
		h('div', { style: { display: 'flex', alignItems: 'center', gap: space.sm, flexWrap: 'wrap' } },
			h('span', { style: { display: 'inline-flex', color: color.accent } }, Ico('pen', { size: 14 })),
			h('span', { style: { fontWeight: weight.semibold, fontSize: font.small, letterSpacing: '.5px' } }, '每章字数'),
			charView
				? Chip({ tone: charView.charSource === 'custom' ? 'ok' : 'accent' },
					`${charView.charMin}–${charView.charMax} 字`)
				: null,
			charView
				? h('span', { style: { ...hintStyle, fontSize: font.caption } },
					`出处：${charView.charSource === 'custom' ? '本书自定义'
						: charView.charSource === 'platform' ? '投放平台口径' : '插件默认'}`)
				: null,
		),
		h('div', { style: { display: 'flex', alignItems: 'center', gap: space.sm, marginTop: space.sm } },
			h('input', {
				// key 带当前值与书名：换书/保存成功后重挂，输入框照实回显盘上的值
				key: `chars-${s.selected ?? ''}-${customChars}`,
				'data-field': 'chars-value', defaultValue: customChars,
				placeholder: '如 2500-3500；留空＝跟随平台/默认',
				'aria-label': '本书每章字数区间',
				style: { ...inputStyle, flex: '1 1 auto', maxWidth: '220px' },
			}),
			Btn({ variant: 'primary', size: 'sm', action: 'save-chars', disabled: charsBusy }, charsBusy ? '保存中…' : '保存'),
			customChars !== ''
				? Btn({ variant: 'ghost', size: 'sm', action: 'clear-chars', disabled: charsBusy }, '清除自定义')
				: null,
		),
		h('div', { style: { ...hintStyle, fontSize: font.caption, marginTop: space.xs } },
			'设了它，写章门禁、写前简报、细纲容量、提案与润色的上下限、novel_audit 全按这个区间判——只改一处，六条链一起变。'),
		s.charsError ? h('div', { style: { ...errStyle, fontSize: font.small, marginTop: space.xs } }, s.charsError) : null,
	);

	// ── 维护操作（破坏性/还原类动作的作者通道）────────────────────────────
	// 模型面这族动作在人工闸开着时被锁住（lib/project-gates.js 的
	// assertDestructiveAllowed）——这里是作者能点的唯一入口：REST
	// /projects/:id/<动作>（actor='user' 恒可用）。闸门若没有配套出口，这族动作
	// 在宿主通道就是彻底不可达（模型面被拒、面板没入口、REST 没路由）。
	// 两段确认：点一下只上膛（按钮变「确认执行？」），再点一下才真发请求——
	// 破坏性动作不许单击即生效（与书删除同一纪律）。
	const maint = s.maintenance;
	const backups = maint?.backups ?? [];
	const trashItems = maint?.trash ?? [];
	const maintPending = s.maintPending;
	const maintBusy = s.maintBusy === true;
	// state 可能整个缺这块（部分构造的 state / 老快照）——用 ?? 兜住，别让视图直接崩。
	const pendingState = maintPending ?? null;
	const isArmed = (kind, id) => pendingState !== null && pendingState.kind === kind
		&& (id === undefined || String(pendingState.payload?.backupId ?? pendingState.payload?.v ?? '') === String(id));
	const maintenanceBlock = Card({ tone: 'plain' },
		h('div', { style: { display: 'flex', alignItems: 'center', gap: space.sm, flexWrap: 'wrap' } },
			h('span', { style: { display: 'inline-flex', color: color.warn } }, Ico('warning', { size: 14 })),
			h('span', { style: { fontWeight: weight.semibold, fontSize: font.small, letterSpacing: '.5px' } }, '维护操作'),
			Chip({ tone: 'neutral' }, `快照 ${backups.length}`),
			Chip({ tone: 'neutral' }, `回收站 ${trashItems.length}`),
			maint?.rollbackPoint ? Chip({ tone: 'warn' }, `回退点 第${maint.rollbackPoint}章`) : null,
			h('span', { style: { flex: '1 1 auto' } }),
			Btn({ size: 'sm', variant: 'ghost', action: 'maintenance-load', disabled: s.maintenanceLoading === true },
				s.maintenanceLoading === true ? '读取中…' : '刷新'),
		),
		h('div', { style: { ...hintStyle, fontSize: font.caption, marginTop: space.sm, lineHeight: 1.7 } },
			'破坏性动作在模型面已上锁（人工闸默认开）——这里是作者通道。点一次上膛，再点一次才执行。回退只归档旧线章，'
			+ '正文版本文件与账本行全保留不删。'),
		s.maintenanceError ? Feedback({ tone: 'err' }, s.maintenanceError) : null,
		maintPending
			? h('div', { style: { display: 'flex', alignItems: 'center', gap: space.sm, marginTop: space.sm, flexWrap: 'wrap' } },
				h('span', { style: { ...warnStyle, flex: '1 1 auto', minWidth: 0 } }, `确认执行：${maintPending.label}`),
				Btn({ size: 'sm', variant: 'danger', action: 'maint-confirm', disabled: maintBusy }, maintBusy ? '执行中…' : '确认执行'),
				Btn({ size: 'sm', variant: 'ghost', action: 'maint-cancel' }, '取消'))
			: null,
		// 快照恢复
		h('div', { style: { marginTop: space.md, fontSize: font.caption, color: color.text2, fontWeight: weight.semibold } }, '书稿快照'),
		backups.length === 0
			? h('div', { style: { ...hintStyle, fontSize: font.caption, marginTop: space.xs } }, '还没有快照（写章 / 提案应用 / 面板保存会自动拍一份）。')
			: h('div', { style: { ...stackStyle(space.xs), marginTop: space.xs } },
				...backups.slice(0, 5).map((b) => h('div', { style: { display: 'flex', alignItems: 'center', gap: space.sm } },
					h('span', { style: { flex: '1 1 auto', minWidth: 0, fontSize: font.caption, color: color.text3, wordBreak: 'break-all' } },
						`${b.at ?? b.id} · ${b.reason ?? ''} · ${b.fileCount ?? 0} 文件`),
					Btn({
						size: 'sm', variant: isArmed('restore_backup', b.id) ? 'danger' : 'ghost',
						action: 'maint-arm', 'data-kind': 'restore_backup', id: b.id,
						'data-label': `从快照 ${b.id} 恢复`, disabled: maintBusy,
					}, isArmed('restore_backup', b.id) ? '确认恢复？' : '恢复')))),
		// 回退
		h('div', { style: { marginTop: space.md, fontSize: font.caption, color: color.text2, fontWeight: weight.semibold } }, '回退旧线'),
		h('div', { style: { display: 'flex', alignItems: 'center', gap: space.sm, marginTop: space.xs, flexWrap: 'wrap' } },
			h('input', {
				...inputStyle, type: 'number', min: 1, 'data-field': 'maint-to',
				defaultValue: s.maintTo ?? '', placeholder: '回退到第 N 章',
			}),
			Btn({
				size: 'sm', variant: isArmed('rollback') ? 'danger' : 'ghost', action: 'maint-arm',
				'data-kind': 'rollback', 'data-label': '执行回退（归档旧线章）', disabled: maintBusy,
			}, isArmed('rollback') ? '确认回退？' : '执行回退'),
			Btn({
				size: 'sm', variant: isArmed('rollback_cancel') ? 'danger' : 'ghost', action: 'maint-arm',
				'data-kind': 'rollback_cancel', 'data-label': '撤销最近一次回退', disabled: maintBusy,
			}, isArmed('rollback_cancel') ? '确认撤销？' : '撤销回退')),
		// 承诺书回退
		h('div', { style: { marginTop: space.md, fontSize: font.caption, color: color.text2, fontWeight: weight.semibold } }, '承诺书修订'),
		h('div', { style: { display: 'flex', alignItems: 'center', gap: space.sm, marginTop: space.xs, flexWrap: 'wrap' } },
			h('input', {
				...inputStyle, type: 'number', min: 1, 'data-field': 'maint-promise-v',
				defaultValue: s.maintPromiseV ?? '', placeholder: '回退到第 v 版',
			}),
			Btn({
				size: 'sm', variant: isArmed('promise_restore') ? 'danger' : 'ghost', action: 'maint-arm',
				'data-kind': 'promise_restore', 'data-label': '承诺书回退旧版', disabled: maintBusy,
			}, isArmed('promise_restore') ? '确认回退？' : '回退承诺书'),
			h('span', { style: { ...hintStyle, fontSize: font.caption } },
				`共 ${(maint?.promiseRevisions ?? []).length} 个历史版本`)),
		// 回收站
		h('div', { style: { marginTop: space.md, fontSize: font.caption, color: color.text2, fontWeight: weight.semibold } }, '回收站'),
		h('div', { style: { display: 'flex', alignItems: 'center', gap: space.sm, marginTop: space.xs, flexWrap: 'wrap' } },
			h('span', { style: { flex: '1 1 auto', minWidth: 0, fontSize: font.caption, color: color.text3 } },
				trashItems.length === 0 ? '回收站是空的。' : `回收站里有 ${trashItems.length} 条，清空后不可恢复。`),
			Btn({
				size: 'sm', variant: isArmed('purge_trash') ? 'danger' : 'ghost', action: 'maint-arm',
				'data-kind': 'purge_trash', 'data-label': '清空回收站（不可恢复）', disabled: maintBusy || trashItems.length === 0,
			}, isArmed('purge_trash') ? '确认清空？' : '清空回收站')),
	);

	// ── 六个标签按工作流拆开 ──
	// 旧版把 9 张卡片平铺在一个「基本信息」里：驾驶舱/体检/诊断/提案/编辑/批量
	// 全挤成一列，写章编辑排第 8 位，用户得滚过半屏才够得到正文（截图实证）。
	// 现在按「资料 → 写 → 查 → 批 → 批量 → 读」分栏，每栏 1–4 张卡，首屏即资料。
	// 「资料」与「体检」分开：大纲/角色卡是查阅物，体检是核对结果，混在一起名不副实。
	// 注意别在卡片外套 Section 标题：卡片自己已经带标题了，套一层会得到
	// 「✍️ 本章 / ✍️ 本章编辑」这种双标题。
	let tabView;
	switch (s.detailTab) {
		case 'assets':
			// 档案 / 大纲 / 角色卡 / 设定 / 账本时间线 / 伏笔 —— 是写作时查阅的**资料**，
			// 不是质量检查结果；放进「体检」会让标签名和内容对不上。
			tabView = ProjectOverviewView({ state: s });
			break;
		case 'check':
			// 只留「判断与核对」：驾驶舱给结论，体检/诊断给证据。
			tabView = h('div', { style: stackStyle(space.lg) },
				strategyBlock, dashboardBlock, continuityBlock, diagnosisBlock, maintenanceBlock);
			break;
		case 'proposals':
			tabView = h('div', { style: stackStyle(space.lg) },
				proposalsBlock, ExtractionProposalView({ state: s }));
			break;
		case 'batch':
			tabView = batchBlock;
			break;
		case 'chapters':
			tabView = ChapterListView({ state: s });
			break;
		case 'write':
		default:
			// 最高频的两张卡放最前：本章编辑（写章/保存/润色/审稿/稿纸）与字数区间。
			tabView = h('div', { style: stackStyle(space.lg) }, editBlock, charLimitsBlock);
	}

	// 面包屑 + 标签栏吸顶：滚到批量起草底部时仍能一键切回写作台/返回列表。
	// 背景用 color.base（宿主 bg-base token），否则下方卡片会从透明处透上来。
	const pinned = h('div', {
		style: {
			position: 'sticky', top: 0, zIndex: 3,
			background: color.base,
			display: 'flex', flexDirection: 'column', gap: space.sm,
			padding: `2px 0 ${space.sm}px`,
		},
	}, crumb, Segmented({ tab: s.detailTab }));

	return h('div', { style: stackStyle(space.lg) },
		pinned,
		SessionFatigueBanner({ session: s.detail?.session, copied: s.copiedHandoff === true, rotatePending: s.rotatePending === true }),
		tabView,
	);
}
