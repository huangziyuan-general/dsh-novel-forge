// src/client/views/overview.js — 「基本信息」标签：把一本书的全部沉淀摊开看。
//
// 档案 → 大纲 → 角色卡 → 设定 → 时间线（账本）→ 伏笔。
// 数据来自 GET /projects/:id/elements 一次聚合；要素缺失是常态（书是 AI 在会话里
// 一点点写出来的），每个区块给**空态引导**而不是报错——空态文案本身就是使用说明。
//
// 版面取舍：这些内容天然是「长列表 + 大段文本」，所以一律用原生 <details> 折叠
// （点开才占视线、不吃 React 事件、不需要事件代理）。时间线改成**左侧竖轴**：
// 账本的价值在「按章推进」，平铺成一串灰字就看不出这件事了。
import { h } from '../react.js';
import { color, space, font, weight, hintStyle, tint, stackStyle, inputStyle } from '../styles.js';
import { Card, Chip, StatTile, Fold, Empty, Section, Mono, KV, Btn } from '../ui.js';
import { Ico } from '../icons.js';
import { genreLabel } from '../genre.js';

const preStyle = {
	margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-word',
	fontSize: font.small, lineHeight: 1.8,
};

/** 一条账本事实（竖轴右侧的一行）。 */
function factLine(f) {
	return h('div', {
		style: {
			display: 'flex', alignItems: 'baseline', gap: space.xs,
			fontSize: font.small, padding: '1px 0',
		},
	},
		h('span', { style: { color: color.text2, fontWeight: weight.medium } }, f.entity ?? '？'),
		h('span', { style: { color: color.textDim, fontSize: font.caption } }, f.key ?? '？'),
		h('span', { style: { color: color.textDim, fontSize: font.caption } }, '→'),
		h('span', { style: { flex: '1 1 auto', minWidth: 0, wordBreak: 'break-word' } }, f.value ?? '？'),
	);
}

export function ProjectOverviewView({ state: s }) {
	const el = s.elements;
	if (s.elementsLoading) return h('div', { style: hintStyle }, '要素加载中…');
	if (!el) {
		return Empty({
			icon: Ico('book', { size: 22 }),
			title: '要素没读出来',
			hint: '可能这本书刚建、还没有任何沉淀文件。点上方「刷新」重试一次。',
		});
	}

	const meta = el.meta ?? {};
	const facts = Array.isArray(el.facts) ? el.facts : [];
	const foreshadows = Array.isArray(el.foreshadows) ? el.foreshadows : [];
	const relations = Array.isArray(el.relations) ? el.relations : [];
	const arcs = Array.isArray(el.arcs) ? el.arcs : [];
	const pledges = Array.isArray(el.pledges) ? el.pledges : [];
	const cognition = Array.isArray(el.cognition) ? el.cognition : [];
	const ladders = Array.isArray(el.ladders) ? el.ladders : [];
	const chars = Array.isArray(el.characters) ? el.characters : [];
	const castNames = (meta.cast ?? []).map((c) => (typeof c === 'string' ? c : c?.name)).filter(Boolean);
	const outlineCount = el.outline?.chapterOutlines?.length ?? 0;
	const writtenMax = (s.chapterList ?? []).reduce((m, c) => Math.max(m, c.no ?? 0), 0);

	// ── 档案 ──
	// 日期用 Intl 管道（toLocaleDateString 即 ECMA-402），不手切字符串——
	// 时区/位数交给标准库；解析失败（老数据脏值）回退 '—'，不往界面上漏 "Invalid Date"。
	const fmtDate = (iso) => {
		if (!iso) return '—';
		const d = new Date(iso);
		if (Number.isNaN(d.getTime())) return '—';
		return d.toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' });
	};
	const profile = Card({ tone: 'plain' },
		h('div', { style: { display: 'flex', alignItems: 'center', gap: space.sm, flexWrap: 'wrap' } },
			h('span', { style: { fontWeight: weight.semibold, fontSize: font.lead } }, meta.title || s.selected),
			meta.genre ? Chip({ tone: 'neutral' }, genreLabel(meta.genre)) : null,
			meta.stage ? Chip({ tone: 'accent' }, String(meta.stage)) : null,
		),
		h('div', { style: { ...stackStyle(space.xs), marginTop: space.md } },
			KV({ k: '创建' }, fmtDate(meta.createdAt)),
			KV({ k: '更新' }, fmtDate(meta.updatedAt)),
			KV({ k: '角色' }, castNames.length ? castNames.join('、') : '—'),
		),
		meta.logline
			? h('div', {
				style: {
					marginTop: space.md, padding: `${space.sm}px ${space.md}px`,
					borderLeft: `2px solid ${tint(color.accent, 55)}`, borderRadius: '0 6px 6px 0',
					background: tint(color.accent, 6),
					fontSize: font.small, color: color.text2, lineHeight: 1.7,
				},
			}, meta.logline)
			: null,
	);

	// ── 沉淀统计：一眼看清「这本书攒了什么」──
	const tiles = Card({ tone: 'inset', pad: space.md },
		h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: `${space.sm}px ${space.sm}px` } },
			StatTile({ icon: Ico('map', { size: 13 }), value: el.outline?.full ? '有' : '无', label: '大纲', tone: el.outline?.full ? 'ok' : 'warn', size: 'sm' }),
			StatTile({ icon: Ico('page', { size: 13 }), value: outlineCount, label: '细纲', size: 'sm' }),
			StatTile({ icon: Ico('users', { size: 13 }), value: chars.length, label: '角色卡', size: 'sm' }),
			StatTile({ icon: Ico('book', { size: 13 }), value: el.worldbookCount ?? 0, label: '世界书', size: 'sm' }),
			StatTile({ icon: Ico('layers', { size: 13 }), value: el.glossaryCount ?? 0, label: '术语', size: 'sm' }),
			StatTile({ icon: Ico('receipt', { size: 13 }), value: facts.length, label: '台账', size: 'sm' }),
			StatTile({ icon: Ico('thread', { size: 13 }), value: foreshadows.length, label: '伏笔', size: 'sm' }),
			StatTile({ icon: Ico('globe', { size: 13 }), value: relations.length, label: '关系', size: 'sm' }),
			StatTile({ icon: Ico('pulse', { size: 13 }), value: arcs.length, label: '弧线', size: 'sm' }),
			StatTile({ icon: Ico('pen', { size: 13 }), value: pledges.length, label: '契约', size: 'sm' }),
			StatTile({ icon: Ico('sparkle', { size: 13 }), value: cognition.length, label: '认知', size: 'sm' }),
			StatTile({ icon: Ico('layers', { size: 13 }), value: ladders.length, label: '阶梯', size: 'sm' }),
		),
	);

	// ── 大纲 ──
	const outlineBlock = el.outline?.full
		? Fold({ title: h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px' } }, Ico('book', { size: 13 }), '全书大纲'), open: false },
			h('div', { style: preStyle }, el.outline.full))
		: Empty({ icon: Ico('map', { size: 13 }), title: '还没有全书大纲', hint: '在会话里让 AI 调 novel_outline 生成，生成后这里会显示全文。' });

	// ── 角色卡 ──
	const castBlock = chars.length > 0
		? h('div', { style: stackStyle(space.xs) },
			...chars.map((c) => Fold({ title: h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px' } }, Ico('users', { size: 13 }), c.name) }, h('div', { style: preStyle }, c.text || '（空卡）'))))
		: Empty({
			icon: Ico('users', { size: 22 }), title: '还没有角色卡',
			hint: '在会话里让 AI 调 novel_cast 生成。'
				+ (castNames.length ? `已登记但无卡的角色：${castNames.join('、')}` : ''),
		});

	// ── 设定 ──
	// 顶部「沉淀统计」已含世界书/术语的计数，这里不再重复数字，改做**入口**：
	// 有沉淀就给一句状态 + 跳世界书的常驻按钮，无沉淀就给空态引导——避免中段显空、节奏匀称。
	const settingHas = (el.worldbookCount ?? 0) + (el.glossaryCount ?? 0) > 0;
	const settingBlock = settingHas
		? Card({ tone: 'inset', pad: space.md },
			h('div', { style: { display: 'flex', alignItems: 'center', gap: space.sm, flexWrap: 'wrap' } },
				h('span', { style: { ...hintStyle, fontSize: font.small, flex: '1 1 240px', minWidth: 0 } },
					`已沉淀 ${el.worldbookCount ?? 0} 条世界书 · ${el.glossaryCount ?? 0} 条术语。设定越细，写章越不容易崩人物与地名。`),
				Btn({ variant: 'ghost', size: 'sm', action: 'goto-lorebook', id: s.selected }, Ico('book', { size: 13 }), '去世界书'),
			))
		: Empty({ icon: Ico('globe', { size: 22 }), title: '设定还是空的', hint: '在会话里让 AI 调 novel_world 沉淀世界观；也可以在「世界书」里手动加。' });

	// ── 时间线（账本事实按章分组，竖轴样式）──
	const byChapter = new Map();
	for (const f of facts) {
		const no = f.chapter ?? 0;
		if (!byChapter.has(no)) byChapter.set(no, []);
		byChapter.get(no).push(f);
	}
	const chaptersSorted = [...byChapter.keys()].sort((a, b) => a - b);
	const timelineBlock = chaptersSorted.length > 0
		? Fold({ title: h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px' } }, Ico('clock', { size: 13 }), `事实时间线（${facts.length} 条 / ${chaptersSorted.length} 章）`), open: facts.length <= 24 },
			h('div', { style: stackStyle(0) },
				...chaptersSorted.map((no, gi) => h('div', {
					key: no,
					style: {
						display: 'flex', gap: space.md, minWidth: 0,
						// 时间线一开可能上百章的账；视口外的分组不渲染内容
						contentVisibility: 'auto', containIntrinsicSize: 'auto 96px',
					},
				},
					// 左：竖轴（圆点 + 连线；最后一节不画线）
					h('div', {
						style: {
							flex: 'none', width: '10px', display: 'flex', flexDirection: 'column',
							alignItems: 'center', paddingTop: '5px',
						},
					},
						h('span', {
							style: {
								width: '6px', height: '6px', borderRadius: '50%',
								background: no === 0 ? color.textDim : color.accent, flex: 'none',
							},
						}),
						gi < chaptersSorted.length - 1
							? h('span', { style: { flex: '1 1 auto', width: '1px', background: color.border2, minHeight: '8px' } })
							: null,
					),
					// 右：章标签 + 该章全部事实
					h('div', { style: { flex: '1 1 auto', minWidth: 0, paddingBottom: space.md } },
						h('div', { style: { fontSize: font.caption, color: color.text3, marginBottom: '2px' } },
							no > 0 ? `第 ${no} 章` : '未定章'),
						...(byChapter.get(no) ?? []).map((f, i) => h('div', { key: i }, factLine(f))),
					),
				)),
			))
		: Empty({
			icon: '⏳', title: '账本还是空的',
			hint: '开始写章后，novel_write_chapter 会自动把状态变化记进时间线（谁在哪章变成了什么）。',
		});

	// ── 伏笔 ──
	const foreshadowBlock = foreshadows.length > 0
		? Fold({ title: h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px' } }, Ico('thread', { size: 13 }), `伏笔（${foreshadows.length} 个）`) },
			h('div', { style: stackStyle(space.sm) },
				...foreshadows.map((f, i) => {
					const paid = Number.isInteger(f.payoffChapter);
					const overdue = !paid && Number.isInteger(f.plan) && writtenMax > f.plan;
					return h('div', {
						key: i,
						style: {
							display: 'flex', flexDirection: 'column', gap: '2px',
							paddingBottom: space.sm,
							borderBottom: i < foreshadows.length - 1 ? `1px solid ${color.border1}` : 'none',
						},
					},
						h('div', { style: { display: 'flex', alignItems: 'center', gap: space.sm, flexWrap: 'wrap' } },
							Mono({}, f.id ?? '？'),
							Chip({ tone: paid ? 'ok' : overdue ? 'warn' : 'neutral' },
								paid ? `已回收·第 ${f.payoffChapter} 章`
									: overdue ? `超期·计划第 ${f.plan} 章` : `未回收·计划第 ${f.plan ?? '？'} 章`),
							h('span', { style: { ...hintStyle, fontSize: font.caption } }, `第 ${f.chapter ?? '？'} 章埋`),
						),
						f.setup ? h('div', { style: { ...preStyle, fontSize: font.caption, color: color.text2 } }, f.setup) : null,
					);
				}),
			))
		: null;

	// ── 关系 / 弧线 / 契约 / 认知（工具链已支持的账本，面板此前看不见）──
	// 各账本独立成块、有数据才给（空账本不掺噪声，同伏笔块「length>0 才给区块」口径）。
	const ledgerSub = [];
	if (relations.length > 0) {
		ledgerSub.push(Fold({ title: h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px' } }, Ico('globe', { size: 13 }), `关系（${relations.length} 条）`) },
			h('div', { style: stackStyle(space.xs) },
				...relations.map((r, i) => h('div', { key: i, style: { display: 'flex', gap: space.sm, flexWrap: 'wrap', fontSize: font.small, alignItems: 'baseline' } },
					Chip({ tone: 'neutral' }, `${r.a ?? '？'}${r.relation ? '·' + r.relation : ''}·${r.b ?? '？'}`),
					(r.value ?? '') ? h('span', { style: { color: color.text2 } }, r.value) : null,
					h('span', { style: hintStyle }, `第 ${r.chapter ?? '？'} 章`))))));
	}
	if (arcs.length > 0) {
		ledgerSub.push(Fold({ title: h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px' } }, Ico('pulse', { size: 13 }), `弧线（${arcs.length} 条）`) },
			h('div', { style: stackStyle(space.xs) },
				...arcs.map((a, i) => h('div', { key: i, style: { display: 'flex', gap: space.sm, flexWrap: 'wrap', fontSize: font.small, alignItems: 'baseline' } },
					Chip({ tone: 'accent' }, a.character ?? '？'),
					h('span', { style: { color: color.text2 } }, `${a.dimension ?? ''} ${a.value ?? ''}`.trim()),
					a.trend ? h('span', { style: hintStyle }, a.trend) : null,
					h('span', { style: hintStyle }, `第 ${a.chapter ?? '？'} 章`))))));
	}
	if (pledges.length > 0) {
		ledgerSub.push(Fold({ title: h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px' } }, Ico('pen', { size: 13 }), `叙事契约（${pledges.length} 条）`) },
			h('div', { style: stackStyle(space.xs) },
				...pledges.map((pg, i) => {
					const st = pg.status ?? 'open';
					const tone = st === 'kept' || st === 'revealed' ? 'ok'
						: st === 'broken' ? 'danger' : st === 'expired' ? 'warn' : 'neutral';
					return h('div', { key: i, style: { display: 'flex', gap: space.sm, flexWrap: 'wrap', fontSize: font.small, alignItems: 'baseline' } },
						Chip({ tone }, st),
						h('span', null, pg.statement || pg.subject || pg.id || '？'),
						Number.isInteger(pg.deadlineChapter) ? h('span', { style: hintStyle }, `到期第 ${pg.deadlineChapter} 章`) : null,
					);
				}))));
	}
	if (cognition.length > 0) {
		ledgerSub.push(Fold({ title: h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px' } }, Ico('sparkle', { size: 13 }), `认知（${cognition.length} 条）`) },
			h('div', { style: stackStyle(space.xs) },
				...cognition.map((c, i) => h('div', { key: i, style: { fontSize: font.small, color: color.text2 } },
					`${c.subject ?? '？'} ${c.verb === 'doesNotKnow' ? '不知道' : '知道'}「${c.info ?? '？'}」${Number.isInteger(c.chapter) ? `（第 ${c.chapter} 章）` : ''}`)))));
	}
	const ledgerBlock = ledgerSub.length > 0 ? h('div', { style: stackStyle(space.md) }, ...ledgerSub) : null;

	// ── 进度阶梯（该走没走：每线各级的计划章 vs 实绩，与驾驶舱 ladders 读数同台账）──
	const ladderBlock = (ladders.length > 0)
		? h('div', { style: stackStyle(space.md) },
			...ladders.map((l) => h('div', { key: l.id ?? l.name, style: stackStyle(space.xs) },
				h('div', { style: { fontSize: font.small, fontWeight: weight.medium } }, l.name ?? '？'),
				...((l.rungs ?? [])
					.slice()
					.sort((a, b) => (a.chapter ?? 0) - (b.chapter ?? 0))
					.map((r, i) => {
						const done = Number.isInteger(r.reached);
						return h('div', { key: i, style: { display: 'flex', gap: space.sm, flexWrap: 'wrap', fontSize: font.small, alignItems: 'baseline' } },
							Chip({ tone: done ? 'ok' : 'neutral' }, done ? `✓ 第 ${r.reached} 章达标` : '未达标'),
							h('span', null, r.label || `第 ${r.chapter} 章级`),
							Number.isInteger(r.chapter) ? h('span', { style: hintStyle }, `第 ${r.chapter} 章前该到`) : null,
							r.check ? h('span', { style: hintStyle }, r.check) : null,
						);
					})),
			)))
		: null;


	// ── AI 写前简报（注入预览）：模型实际收到的上下文 + 预算报账 + token 粗估 ──
	// 口径与 novel_briefing 同一份组装（GET /injection）；只读回显，不写盘、不调模型。
	const inj = s.injection ?? null;
	const injDefaultNo = Number.isFinite(inj?.defaultChapter) ? inj.defaultChapter : (writtenMax + 1);
	const injChapterValue = s.injectionChapter !== undefined && s.injectionChapter !== null && String(s.injectionChapter) !== ''
		? String(s.injectionChapter) : String(injDefaultNo);
	const injectionBlock = h('div', { style: stackStyle(space.md) },
		Card({ tone: 'plain', pad: space.md },
			h('div', { style: { display: 'flex', alignItems: 'center', gap: space.sm, flexWrap: 'wrap' } },
				h('label', { style: { display: 'flex', alignItems: 'center', gap: space.xs, fontSize: font.small, color: color.text3 } },
					'章号',
					h('input', {
						'data-field': 'injection-chapter', type: 'number', min: 1,
						value: injChapterValue,
						style: { ...inputStyle, width: '72px' },
					})),
				Btn({ variant: 'primary', action: 'load-injection', disabled: s.injectionLoading === true },
					s.injectionLoading ? '读取中…' : '预览注入内容'),
				h('span', { style: { ...hintStyle, fontSize: font.caption } },
					'按 novel_briefing 同一实现组装；不写盘、不调模型。留空默认最新已写章 + 1。'),
			),
			s.injectionError
				? h('div', { style: { marginTop: space.sm, fontSize: font.small, color: color.danger, lineHeight: 1.7 } }, `注入预览读取失败：${s.injectionError}`)
				: null,
		),
		inj ? (() => {
			const budget = inj.budget ?? null;
			const total = Number.isFinite(inj.totalChars) ? inj.totalChars : 0;
			const cap = budget && Number.isFinite(budget.packBudget) && Number.isFinite(budget.appendBudget)
				? budget.packBudget + budget.appendBudget : null;
			const pct = cap && cap > 0 ? Math.min(100, Math.round((total / cap) * 100)) : null;
			return Card({ tone: 'plain', pad: space.md },
				h('div', { style: stackStyle(space.sm) },
					h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: space.xs, alignItems: 'center' } },
						Chip({ tone: 'accent' }, `第 ${inj.chapter} 章`),
						Chip({ tone: 'neutral' }, `合计 ${total} 字`),
						budget ? Chip({ tone: 'neutral' }, `核心包 ${budget.pack}/${budget.packBudget}`) : null,
						budget ? Chip({ tone: 'neutral' }, `追加段 ${budget.append}/${budget.appendBudget}`) : null,
						inj.tokens ? Chip({ tone: 'neutral' }, `约 ${inj.tokens.approx} tokens`) : null,
					),
					pct !== null
						? h('div', { style: { height: '6px', borderRadius: '3px', background: tint(color.text3, 18), overflow: 'hidden' } },
							h('div', { style: { width: `${pct}%`, height: '100%', background: pct >= 95 ? color.danger : color.accent } }))
						: null,
					inj.tokens?.note ? h('div', { style: { ...hintStyle, fontSize: font.caption } }, inj.tokens.note) : null,
					(inj.dropped ?? []).length > 0
						? h('div', { style: { fontSize: font.caption, color: color.warn, lineHeight: 1.7 } },
							`预算丢弃 ${inj.dropped.length} 块：${inj.dropped.join('、')}——这些块本次写作看不到（内容仍在源文件里）。`)
						: h('div', { style: { fontSize: font.caption, color: color.text3 } }, '预算：所有块都进了上下文，没有丢弃。'),
					(inj.truncated ?? []).length > 0
						? h('div', { style: { fontSize: font.caption, color: color.warn, lineHeight: 1.7 } },
							`被截断 ${inj.truncated.length} 块：${inj.truncated.map((t) => `${t.name}（${t.original}→${t.kept} 字）`).join('、')}`)
						: null,
					(inj.conflicts ?? []).length > 0
						? h('div', { style: { fontSize: font.caption, color: color.warn, lineHeight: 1.7 } },
							`设定冲突裁决 ${inj.conflicts.length} 处：${inj.conflicts.map((c) => `${c.loser} 与 ${c.winner}`).join('；')}`)
						: null,
					(inj.warnings ?? []).length > 0
						? h('div', { style: stackStyle(space.xs) },
							...inj.warnings.map((w, i) => h('div', { key: i, style: { fontSize: font.caption, color: color.warn, lineHeight: 1.7 } }, `⚠ ${w}`)))
						: null,
					(inj.sections ?? []).length > 0
						? Fold({ title: h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px' } }, Ico('layers', { size: 13 }), `分段（${inj.sections.length} 段）`) },
							h('div', { style: stackStyle(2) },
								...inj.sections.map((sec, i) => h('div', {
									key: i,
									style: { display: 'flex', justifyContent: 'space-between', gap: space.sm, fontSize: font.small, color: color.text2 },
								},
									h('span', { style: { minWidth: 0, wordBreak: 'break-word' } }, sec.name),
									h('span', { style: hintStyle }, `${sec.chars} 字`)))))
						: null,
					h('details', { style: { marginTop: space.xs } },
						h('summary', { style: { cursor: 'pointer', fontSize: font.small, color: color.accent } }, '查看注入全文（模型实际收到的文字）'),
						h('div', {
							style: {
								...preStyle, marginTop: space.sm, padding: space.sm, borderRadius: '6px',
								background: tint(color.text3, 6), maxHeight: '420px', overflow: 'auto',
							},
						}, inj.rendered || '（空）')),
				));
		})()
			: Empty({
				icon: Ico('layers', { size: 22 }),
				title: '还没预览过注入内容',
				hint: '点「预览注入内容」，看模型写这一章时实际收到的上下文包里有什么、用了多少预算。',
			}),
	);

	return h('div', { style: stackStyle(space.xl) },
		Section({ icon: Ico('book', { size: 13 }), title: '档案' }, profile, tiles),
		Section({ icon: Ico('map', { size: 13 }), title: '大纲' }, outlineBlock),
		Section({ icon: Ico('users', { size: 13 }), title: '角色卡' }, castBlock),
		Section({ icon: Ico('globe', { size: 13 }), title: '设定' }, settingBlock),
		Section({ icon: Ico('clock', { size: 13 }), title: '时间线 · 账本' }, timelineBlock, ledgerBlock),
		foreshadowBlock ? Section({ icon: Ico('thread', { size: 13 }), title: '伏笔' }, foreshadowBlock) : null,
		ladderBlock ? Section({ icon: Ico('layers', { size: 13 }), title: '进度阶梯' }, ladderBlock) : null,
		Section({ icon: Ico('layers', { size: 13 }), title: 'AI 写前简报（注入预览）' }, injectionBlock),
	);
}
