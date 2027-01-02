// lib/strategy.js — 战略蓝图（长线战略层，纯函数，零 IO、零模型调用）。
//
// 补的是长线体系的结构性缺口：既有零件（进度阶梯 / 弧线账本 / 伏笔计划回收 /
// 承诺书密度）都是**记账**——登记自愿、逾期才点名。没有一份把卷结构、弧线终点、
// 节奏参数绑在一起的**战略决策**，也没有完整性判定逼这个决策在开写前发生。
// 本模块只做三件事（与全项目哲学同源）：
//   ① 把战略决策变成结构化数据（蓝图 JSON，作者/模型起草、人工批准）；
//   ② 完整性与覆盖判定（代码判结构不判好坏：卷章位是否连续覆盖全书、
//      阶梯是否排到尾部、弧线终点有没有卷归属）；
//   ③ 从蓝图派生前瞻义务与复盘对账（未来 N 章到期清单、计划 vs 实际）。
// 工具不替作者想战略——蓝图内容好不好是作者的事，蓝图存不存在、排没排满、
// 写偏了没有，是代码的事。
//
// 数据形状（大纲/战略蓝图.json，机器状态；大纲/战略蓝图.md 为渲染给人看的副本）：
//   { version:1, status:'draft'|'approved', approvedBy, approvedAt, updatedAt,
//     totalChapters, ending,
//     volumes:[{ name, from, to, goal, opponent, map, payoffType, climax,
//                protagonistFrom, protagonistTo }],
//     arcTargets:[{ character, dimension, from, to, volume }],
//     rhythm:{ climaxEvery, maxFlatRun },
//     lastReviewChapter, lastReview:{ at, chapter, lines[] } }

import { volumeRange } from './gate.js';
import { liveChapterKeys, progressOf } from './rollback-tx.js';

export const BEAT_TYPES = ['推进', '高潮', '过渡'];

const str = (v) => (typeof v === 'string' ? v.trim() : '');
const int = (v) => (Number.isInteger(v) ? v : null);

/** 原始对象 → 归一蓝图（类型不合式的字段归一为空值，由 validate 点名，不在这里抛）。 */
export function normalizeBlueprint(raw) {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const volumes = (Array.isArray(raw.volumes) ? raw.volumes : []).map((v) => ({
        name: str(v?.name), from: int(v?.from), to: int(v?.to),
        goal: str(v?.goal), opponent: str(v?.opponent), map: str(v?.map),
        payoffType: str(v?.payoffType), climax: str(v?.climax),
        protagonistFrom: str(v?.protagonistFrom), protagonistTo: str(v?.protagonistTo),
    }));
    const arcTargets = (Array.isArray(raw.arcTargets) ? raw.arcTargets : []).map((a) => ({
        character: str(a?.character), dimension: str(a?.dimension),
        from: str(a?.from), to: str(a?.to), volume: str(a?.volume),
    }));
    return {
        version: 1,
        status: raw.status === 'approved' ? 'approved' : 'draft',
        approvedBy: str(raw.approvedBy) || null,
        approvedAt: str(raw.approvedAt) || null,
        updatedAt: str(raw.updatedAt) || null,
        totalChapters: int(raw.totalChapters),
        ending: str(raw.ending),
        volumes,
        arcTargets,
        rhythm: {
            climaxEvery: int(raw.rhythm?.climaxEvery),
            maxFlatRun: int(raw.rhythm?.maxFlatRun),
            // 来源标记：模板套用的数值标 source='template'——作者据此分得清
            // 「我定的 2 章一高潮」与「番茄模板默认的 2」（不变量 9：模板数值
            // 必须标注启发式、非平台官方规则；标记只认这一个词，其余值忽略）。
            ...(raw.rhythm?.source === 'template' ? { source: 'template' } : {}),
        },
        milestones: (Array.isArray(raw.milestones) ? raw.milestones : [])
            .map((m) => ({
                chapter: int(m?.chapter), label: str(m?.label),
                ...(m?.source === 'template' ? { source: 'template' } : {}),
            }))
            .filter((m) => m.chapter !== null && m.chapter > 0 && m.label !== '')
            .sort((a, b) => a.chapter - b.chapter),
        lastReviewChapter: int(raw.lastReviewChapter) ?? 0,
        lastReview: (raw.lastReview !== null && typeof raw.lastReview === 'object')
            ? {
                at: str(raw.lastReview.at) || null,
                chapter: int(raw.lastReview.chapter),
                lines: (Array.isArray(raw.lastReview.lines) ? raw.lastReview.lines : []).map(str).filter(Boolean),
            }
            : null,
    };
}

const VOLUME_FIELDS = [
    ['goal', '本卷目标'], ['opponent', '主要对手/阻力'], ['map', '地图'],
    ['payoffType', '爽点类型'], ['climax', '卷末高潮'],
    ['protagonistFrom', '主角卷初状态'], ['protagonistTo', '主角卷末状态'],
];

/**
 * 完整性与覆盖判定。problems = 结构缺口（门禁认它）；warnings = 排得薄但不拦。
 * ladders 可选传入做覆盖核对（阶梯最高一级是否排到全书尾部）——不传则跳过，
 * 不把「没读台账」误报成「没排阶梯」。
 */
export function validateBlueprint(bp, { ladders = null, template = null } = {}) {
    const problems = [];
    const warnings = [];
    if (bp === null) {
        return { complete: false, problems: ['战略蓝图不存在——先 novel_outline strategy_save 存一份（卷表/弧线终点/节奏参数），人工批准后才算数'], warnings };
    }
    if (!Number.isInteger(bp.totalChapters) || bp.totalChapters < 1) {
        problems.push('totalChapters（预计总章数）缺失或不是正整数——没有总盘子，卷表覆盖无从判定');
    }
    if (bp.ending === '') problems.push('ending（终局/主线问题）为空——全书最终要回答什么，必须先写下来');
    if (bp.volumes.length === 0) {
        problems.push('volumes（卷表）为空——至少排一卷：章位区间/本卷目标/主要对手/地图/爽点类型/卷末高潮/主角状态变化');
    }
    const volumeNames = new Set();
    bp.volumes.forEach((v, i) => {
        const tag = v.name !== '' ? `卷「${v.name}」` : `第 ${i + 1} 卷`;
        if (v.name === '') problems.push(`${tag}缺 name（卷名）`);
        else if (volumeNames.has(v.name)) problems.push(`卷名重复：「${v.name}」——弧线终点按卷名归属，重名会串账`);
        else volumeNames.add(v.name);
        if (!Number.isInteger(v.from) || !Number.isInteger(v.to) || v.from < 1 || v.to < v.from) {
            problems.push(`${tag}章位区间不合法（from=${v.from} to=${v.to}）`);
        } else if (v.to - v.from + 1 > 150) {
            warnings.push(`${tag}一卷 ${v.to - v.from + 1} 章过长——卷内没有阶段高潮锚点，中段容易塌；考虑拆卷`);
        }
        for (const [key, label] of VOLUME_FIELDS) {
            if (v[key] === '') problems.push(`${tag}缺 ${key}（${label}）`);
        }
        if (v.protagonistFrom !== '' && v.protagonistFrom === v.protagonistTo) {
            warnings.push(`${tag}主角卷初/卷末状态相同（「${v.protagonistFrom}」）——这一卷主角没有状态变化，卷目标可能只是换地图`);
        }
    });
    // 卷章位连续性与尾部覆盖：战略层最核心的判定——尾部没排 = 写到中段必然裸奔。
    const ranged = bp.volumes.filter((v) => Number.isInteger(v.from) && Number.isInteger(v.to) && v.to >= v.from)
        .sort((a, b) => a.from - b.from);
    if (ranged.length > 0) {
        if (ranged[0].from !== 1) problems.push(`卷表从第 ${ranged[0].from} 章起排，第 1–${ranged[0].from - 1} 章没有战略覆盖`);
        for (let i = 1; i < ranged.length; i += 1) {
            if (ranged[i].from !== ranged[i - 1].to + 1) {
                problems.push(`卷章位不连续：「${ranged[i - 1].name}」到第 ${ranged[i - 1].to} 章，「${ranged[i].name}」从第 ${ranged[i].from} 章起——${ranged[i].from > ranged[i - 1].to + 1 ? '中间有章无人认领' : '章位重叠'}`);
            }
        }
        const lastTo = ranged[ranged.length - 1].to;
        if (Number.isInteger(bp.totalChapters) && lastTo < bp.totalChapters) {
            problems.push(`卷表只排到第 ${lastTo} 章，预计总章数 ${bp.totalChapters}——尾部 ${bp.totalChapters - lastTo} 章没有战略覆盖（要么补卷，要么把 totalChapters 改成真实盘子）`);
        }
        if (Number.isInteger(bp.totalChapters) && lastTo > Math.ceil(bp.totalChapters * 1.2)) {
            warnings.push(`卷表排到第 ${lastTo} 章，超出预计总章数 ${bp.totalChapters} 的 20%——盘子口径不一致，复盘时对齐`);
        }
    }
    if (bp.arcTargets.length === 0) {
        problems.push('arcTargets（人物弧线终点）为空——至少给主角一条：谁、什么维度、从哪到哪、在哪卷达成。弧线账本只记推进，没有终点就判不出「走偏」');
    }
    for (const a of bp.arcTargets) {
        const tag = `弧线终点「${a.character || '?'}·${a.dimension || '?'}」`;
        if (a.character === '' || a.dimension === '' || a.from === '' || a.to === '') {
            problems.push(`${tag}字段不全（character/dimension/from/to 都要）`);
        }
        if (a.volume === '') problems.push(`${tag}缺 volume（在哪卷达成）`);
        else if (volumeNames.size > 0 && !volumeNames.has(a.volume)) {
            problems.push(`${tag}归属卷「${a.volume}」不在卷表里——悬空引用，复盘时对不上账`);
        }
    }
    const { climaxEvery, maxFlatRun } = bp.rhythm ?? {};
    if (!Number.isInteger(climaxEvery) || climaxEvery < 1 || climaxEvery > 50) {
        problems.push('rhythm.climaxEvery（每几章一个小高潮）缺失或不在 1–50——节奏没有参数，简报就没法报「距上次高潮多久」');
    }
    if (!Number.isInteger(maxFlatRun) || maxFlatRun < 1 || maxFlatRun > 50) {
        problems.push('rhythm.maxFlatRun（连续平淡章上限）缺失或不在 1–50——超限记 climax-gap 债的判据靠它');
    }
    if (Array.isArray(ladders) && Number.isInteger(bp.totalChapters)) {
        const rungChapters = ladders.flatMap((l) => (Array.isArray(l?.rungs) ? l.rungs : [])
            .map((r) => r?.chapter).filter(Number.isInteger));
        if (rungChapters.length === 0) {
            warnings.push('进度阶梯台账为空——力量/地图/势力等线没有先排后验的落点（novel_ledger ladder_add 登记）');
        } else if (Math.max(...rungChapters) < bp.totalChapters * 0.8) {
            warnings.push(`进度阶梯最高一级只排到第 ${Math.max(...rungChapters)} 章，不到预计总章数 ${bp.totalChapters} 的八成——尾部阶梯没排，长线后段无锚`);
        }
    }
    for (const m of bp.milestones ?? []) {
        if (Number.isInteger(bp.totalChapters) && m.chapter > bp.totalChapters) {
            warnings.push(`里程碑「${m.label}」排在第 ${m.chapter} 章，超出预计总章数 ${bp.totalChapters}`);
        }
    }
    if (template !== null) {
        const r = bp.rhythm ?? {};
        if (Number.isInteger(r.maxFlatRun) && r.maxFlatRun > template.rhythm.maxFlatRun + 2) {
            warnings.push(`节奏参数 maxFlatRun=${r.maxFlatRun} 明显宽于${template.platformLabel || template.genreLabel}模板（${template.rhythm.maxFlatRun}）——平台读者耐心有限，确认是有意慢热再保留`);
        }
        const [lo, hi] = template.volumeChapters;
        for (const v of bp.volumes) {
            if (Number.isInteger(v.from) && Number.isInteger(v.to) && v.to - v.from + 1 > hi * 1.5) {
                warnings.push(`卷「${v.name}」${v.to - v.from + 1} 章，远超${template.genreLabel}常见卷长（${lo}–${hi} 章）——考虑拆卷或确认单卷承载得住`);
            }
        }
    }
    return { complete: problems.length === 0, problems, warnings };
}

/** 第 n 章所在的卷（章位区间命中；超出卷表返回 null）。 */
export function volumeAt(bp, n) {
    if (bp === null || !Number.isInteger(n)) return null;
    return bp.volumes.find((v) => Number.isInteger(v.from) && Number.isInteger(v.to) && n >= v.from && n <= v.to) ?? null;
}

/**
 * 前瞻义务清单：未来 window 章内到期的战略义务（阶梯级 / 伏笔回收窗 /
 * 卷末高潮 / 平台节点 / 弧线终点卷收尾）。反应式记账只报逾期；这里报「快到期」，
 * 让细纲在到期前就把义务排进去。只聚合排序不截断——展示侧的条数上限与
 * 「另有 N 项」尾注归 renderStrategySection（截断藏在这里的话，被挤掉的
 * 义务连「被挤掉了」都不可见）。
 */
export function upcomingObligations(bp, n, { ladders = [], foreshadows = [], window = 10 } = {}) {
    const out = [];
    const until = n + window;
    for (const l of Array.isArray(ladders) ? ladders : []) {
        for (const r of Array.isArray(l?.rungs) ? l.rungs : []) {
            if (Number.isInteger(r?.chapter) && r.chapter >= n && r.chapter <= until && r.reached == null) {
                out.push({ chapter: r.chapter, kind: 'ladder', label: `阶梯「${l.name}」第 ${r.chapter} 章前到「${r.label || '本级'}」` });
            }
        }
    }
    for (const f of Array.isArray(foreshadows) ? foreshadows : []) {
        if (Number.isInteger(f?.plan) && f.plan >= n && f.plan <= until && f.payoffChapter == null) {
            out.push({ chapter: f.plan, kind: 'foreshadow', label: `伏笔「${String(f.setup ?? f.id ?? '').slice(0, 24)}」计划第 ${f.plan} 章回收` });
        }
    }
    if (bp !== null) {
        for (const v of bp.volumes) {
            if (Number.isInteger(v.to) && v.to >= n && v.to <= until) {
                out.push({ chapter: v.to, kind: 'volume-climax', label: `卷「${v.name}」第 ${v.to} 章收卷，卷末高潮：${v.climax}` });
            }
        }
        for (const m of bp.milestones ?? []) {
            if (m.chapter >= n && m.chapter <= until) {
                // 模板套用的节点带「经验值·」前缀：它在简报里是**到期义务**位，
                // 不加限定模型会把它当平台硬规则/作者决策去执行——模板数值一旦
                // 冒充硬约束，就违反了不变量 9「偏离模板只警告不阻断」的 spirit。
                const prefix = m.source === 'template' ? '经验值·' : '';
                out.push({ chapter: m.chapter, kind: 'milestone', label: `${prefix}平台节点第 ${m.chapter} 章：${m.label}` });
            }
        }
        for (const a of bp.arcTargets) {
            const vol = bp.volumes.find((v) => v.name === a.volume);
            if (vol && Number.isInteger(vol.to) && vol.to >= n && vol.to <= until) {
                out.push({ chapter: vol.to, kind: 'arc-target', label: `弧线终点「${a.character}·${a.dimension}：${a.from}→${a.to}」须在卷「${a.volume}」收尾前达成` });
            }
        }
    }
    return out.sort((a, b) => a.chapter - b.chapter);
}

/** 简报「到期义务」一行最多列几条（超出给「另有 N 项」尾注，不静默丢）。 */
export const OBLIGATION_CAP = 12;

/** beat 申报统计：截至第 n 章（含本章申报）的连续非高潮章数与距上次高潮。 */
export function beatStats(chapters, n, currentBeat = null) {
    const beatOf = (k) => (k === n && currentBeat !== null ? currentBeat : chapters?.[String(k)]?.beat ?? null);
    let flatRun = 0;
    let sinceClimax = null;
    let declared = 0;
    for (let k = n; k >= 1; k -= 1) {
        const beat = beatOf(k);
        if (beat === null || beat === undefined) {
            if (chapters?.[String(k)] === undefined && k !== n) break;
            continue; // 未申报的章不计入也不打断（没证据不当反证）
        }
        declared += 1;
        if (beat === '高潮') { sinceClimax = n - k; break; }
        flatRun += 1;
    }
    if (sinceClimax === null && declared > 0) sinceClimax = flatRun;
    return { flatRun, sinceClimax, declared };
}

/**
 * 写章战略门禁判定（纯函数，chapter-commit 消费）。
 * mode: 'block' | 'warn' | 'off'（config.strategyGate；undefined 由调用方归一）。
 * block 只拦**还没写过正文的新书**——存量书中途升级不卡死，降级 warn+记债；
 * force 放行单独标 forced（调用方记 hard 债）。
 */
export function strategyGateDecision({ mode, writtenCount, bp, check, force = false }) {
    if (mode === 'off') return { action: 'pass', reasons: [] };
    const reasons = [];
    if (bp === null) reasons.push('战略蓝图不存在');
    else {
        if (!check.complete) reasons.push(`战略蓝图不完整（${check.problems.length} 处缺口：${check.problems.slice(0, 3).join('；')}）`);
        if (bp.status !== 'approved') reasons.push('战略蓝图未批准（草稿不算数——人工批准后才生效）');
    }
    if (reasons.length === 0) return { action: 'pass', reasons };
    if (mode === 'block' && writtenCount === 0) {
        return { action: force ? 'forced' : 'block', reasons };
    }
    return { action: 'warn', reasons };
}

/** 简报「战略位置」段渲染。蓝图缺失时由调用方决定是否出提示段。 */
export function renderStrategySection(bp, n, { ladders = [], foreshadows = [], chapters = {}, window = 10 } = {}) {
    if (bp === null) return '';
    const lines = [];
    const vol = volumeAt(bp, n);
    if (vol !== null) {
        lines.push(`本章在卷「${vol.name}」（第 ${vol.from}–${vol.to} 章，距收卷 ${vol.to - n} 章）：本卷目标「${vol.goal}」，主要对手「${vol.opponent}」，地图「${vol.map}」，爽点类型「${vol.payoffType}」。`);
        lines.push(`主角状态线：${vol.protagonistFrom} → ${vol.protagonistTo}；卷末高潮锚点：${vol.climax}。细纲的「对齐」行要能挂到本卷目标上，挂不上就是漂移。`);
    } else if (Number.isInteger(bp.totalChapters) && n > bp.totalChapters) {
        lines.push(`本章已超出预计总章数 ${bp.totalChapters}——盘子变了就走复盘改蓝图，别让战略层和实际脱钩。`);
    }
    const obligations = upcomingObligations(bp, n, { ladders, foreshadows, window });
    if (obligations.length > 0) {
        const shown = obligations.slice(0, OBLIGATION_CAP);
        const hidden = obligations.length - shown.length;
        lines.push(`未来 ${window} 章到期义务：${shown.map((o) => o.label).join('；')}`
            + `${hidden > 0 ? `；另有 ${hidden} 项（更远的窗口前移会再报）` : ''}。`);
    }
    const stats = beatStats(chapters, n - 1);
    if (stats.declared > 0 && Number.isInteger(bp.rhythm?.climaxEvery)) {
        lines.push(`节奏：距上次申报「高潮」章 ${stats.sinceClimax} 章（参数：每 ${bp.rhythm.climaxEvery} 章一小高潮，连续平淡上限 ${bp.rhythm.maxFlatRun} 章）。写章时用 beat 参数申报本章类型（推进/高潮/过渡）。`);
    }
    if (bp.status !== 'approved') lines.push('注意：战略蓝图还是草稿未批准——以上位置仅供参考，批准后才进门禁。');
    return lines.join('\n');
}

/** 蓝图 Markdown 渲染（人读副本，单一真相仍是 JSON）。 */
export function renderBlueprintMarkdown(bp, check) {
    if (bp === null) return '# 战略蓝图\n\n（不存在）\n';
    const lines = [
        '# 战略蓝图',
        '',
        `- 状态：${bp.status === 'approved' ? `已批准（${bp.approvedBy ?? '?'} · ${bp.approvedAt ?? '?'}）` : '草稿（未批准，不进门禁）'}`,
        `- 预计总章数：${bp.totalChapters ?? '未填'}`,
        `- 终局/主线问题：${bp.ending || '未填'}`,
        `- 节奏参数：每 ${bp.rhythm.climaxEvery ?? '?'} 章一小高潮，连续平淡上限 ${bp.rhythm.maxFlatRun ?? '?'} 章`
            + (bp.rhythm?.source === 'template' ? '（模板经验值，非平台官方规则，可改）' : ''),
        `- 上次复盘：第 ${bp.lastReviewChapter} 章`,
        '',
        '## 卷表',
        '',
    ];
    for (const v of bp.volumes) {
        lines.push(`### ${v.name || '（未命名卷）'}（第 ${v.from ?? '?'}–${v.to ?? '?'} 章）`, '');
        lines.push(`- 本卷目标：${v.goal}`, `- 主要对手：${v.opponent}`, `- 地图：${v.map}`,
            `- 爽点类型：${v.payoffType}`, `- 卷末高潮：${v.climax}`,
            `- 主角状态：${v.protagonistFrom} → ${v.protagonistTo}`, '');
    }
    if ((bp.milestones ?? []).length > 0) {
        lines.push('## 平台节点', '');
        for (const m of bp.milestones) {
            lines.push(`- 第 ${m.chapter} 章：${m.label}`
                + (m.source === 'template' ? '（模板经验值，可删改）' : ''));
        }
        lines.push('');
    }
    lines.push('## 人物弧线终点', '');
    for (const a of bp.arcTargets) {
        lines.push(`- ${a.character} · ${a.dimension}：${a.from} → ${a.to}（卷「${a.volume}」达成）`);
    }
    if (check && (check.problems.length > 0 || check.warnings.length > 0)) {
        lines.push('', '## 完整性判定', '');
        for (const p of check.problems) lines.push(`- ❌ ${p}`);
        for (const w of check.warnings) lines.push(`- ⚠️ ${w}`);
    }
    return `${lines.join('\n')}\n`;
}

/**
 * 复盘对账（计划 vs 实际）：卷进度 / 阶梯 / 伏笔 / beat 分布 / 弧线终点卷。
 * 只报可代码判定的偏差，不判「写得好不好」。
 */
export function reviewReport(bp, { novel = {}, ladders = [], foreshadows = [] } = {}) {
    const maxWritten = progressOf(novel);
    const chapterKeys = liveChapterKeys(novel).filter((k) => k <= maxWritten);
    const lines = [];
    if (bp === null) {
        return { maxWritten, lines: ['战略蓝图不存在——无计划可对账。先 strategy_save 立蓝图，复盘才有意义。'], stats: {} };
    }
    lines.push(`进度：第 ${maxWritten} 章 / 预计 ${bp.totalChapters ?? '?'} 章（${Number.isInteger(bp.totalChapters) && bp.totalChapters > 0 ? Math.round((maxWritten / bp.totalChapters) * 100) : '?'}%）`);
    const vol = volumeAt(bp, Math.max(1, maxWritten));
    if (vol !== null) {
        const volWritten = chapterKeys.filter((k) => k >= vol.from && k <= vol.to).length;
        lines.push(`当前卷「${vol.name}」（第 ${vol.from}–${vol.to} 章）：已写 ${volWritten}/${vol.to - vol.from + 1} 章，卷末高潮锚点「${vol.climax}」${maxWritten >= vol.to ? '已到收卷章位——核对高潮是否兑现' : `还有 ${vol.to - maxWritten} 章`}`);
    } else if (Number.isInteger(bp.totalChapters) && maxWritten > bp.totalChapters) {
        lines.push(`已超预计总章数 ${maxWritten - bp.totalChapters} 章——要么收尾，要么改蓝图扩盘并补卷表尾部覆盖`);
    }
    const rungs = (Array.isArray(ladders) ? ladders : []).flatMap((l) => (Array.isArray(l?.rungs) ? l.rungs : [])
        .map((r) => ({ line: l.name, ...r })));
    const overdueRungs = rungs.filter((r) => Number.isInteger(r.chapter) && r.chapter <= maxWritten && r.reached == null);
    lines.push(`进度阶梯：共 ${rungs.length} 级，已达 ${rungs.filter((r) => Number.isInteger(r.reached)).length} 级，逾期未达 ${overdueRungs.length} 级${overdueRungs.length > 0 ? `（${overdueRungs.slice(0, 3).map((r) => `「${r.line}」第 ${r.chapter} 章级`).join('、')}）` : ''}`);
    const open = (Array.isArray(foreshadows) ? foreshadows : []).filter((f) => f?.payoffChapter == null);
    const overdueFs = open.filter((f) => Number.isInteger(f.plan) && f.plan <= maxWritten);
    lines.push(`伏笔：未回收 ${open.length} 条，其中超计划回收章 ${overdueFs.length} 条`);
    const beats = chapterKeys.map((k) => novel.chapters[String(k)]?.beat).filter((b) => BEAT_TYPES.includes(b));
    if (beats.length > 0) {
        const climaxCount = beats.filter((b) => b === '高潮').length;
        const expected = Number.isInteger(bp.rhythm?.climaxEvery) && bp.rhythm.climaxEvery > 0
            ? Math.floor(beats.length / bp.rhythm.climaxEvery) : null;
        lines.push(`节奏申报：已申报 ${beats.length} 章，高潮章 ${climaxCount} 章${expected !== null ? `（按每 ${bp.rhythm.climaxEvery} 章一小高潮预期约 ${expected} 章）` : ''}`);
    } else {
        lines.push('节奏申报：无 beat 记录——写章时带 beat 参数（推进/高潮/过渡），节奏对账才有数据');
    }
    for (const a of bp.arcTargets) {
        const targetVol = bp.volumes.find((v) => v.name === a.volume);
        if (targetVol && maxWritten >= targetVol.to) {
            lines.push(`弧线终点「${a.character}·${a.dimension}：${a.from}→${a.to}」的达成卷「${a.volume}」已收卷——核对终点是否兑现，未兑现就改蓝图顺延并记理由`);
        }
    }
    return {
        maxWritten,
        lines,
        stats: {
            maxWritten,
            totalChapters: bp.totalChapters,
            overdueRungs: overdueRungs.length,
            openForeshadows: open.length,
            overdueForeshadows: overdueFs.length,
            beatDeclared: beats.length,
            climaxChapters: beats.filter((b) => b === '高潮').length,
        },
    };
}

/**
 * 旧书蓝图骨架（确定性抽取，零模型调用）：从全书大纲卷头抽卷名/章位，
 * 从弧线账本抽已登记的 (人物,维度)，节奏参数给默认值占位。
 * 抽不到的一律留空——完整性判定逐项点名，模型/作者只填空、不从零编结构。
 * 绝不编造 goal/opponent/ending 这类战略决策内容：骨架是脚手架，不是决策。
 *
 * @param bookOutline 全书大纲原文
 * @param novel novel.json（取已写章数封顶开区间）
 * @param arcs 弧线账本行 [{character,dimension,value,chapter}]
 * @returns {{ blueprint: object, sources: string[], notes: string[] }}
 */
export function blueprintSkeleton({ bookOutline = '', novel = {}, arcs = [], template = null } = {}) {
    const sources = [];
    const notes = [];
    const maxWritten = progressOf(novel);

    // 卷头扫描：形状与 gate.volumeSection / phase-io.detectVolumePlan 对齐
    // （ATX 标题 + volumeRange 区间，或含卷/幕/部/篇序数的标题）。
    const heads = [];
    for (const line of String(bookOutline ?? '').split('\n')) {
        if (!/^\s*#{1,6}(?:$|\s|[^#])/.test(line)) continue;
        const text = line.replace(/^\s*#{1,6}\s*/, '').trim();
        if (text === '') continue;
        const range = volumeRange(text);
        const isVolumeHead = range !== null
            || /第\s*[0-9一二三四五六七八九十百]+\s*[卷幕部篇]/.test(text)
            || /[卷幕部篇]\s*[0-9一二三四五六七八九十百]+/.test(text);
        if (!isVolumeHead) continue;
        const name = text
            .replace(/[（(]\s*\d{1,4}\s*[-–—~]\s*\d{1,4}\s*(?:章)?\s*[)）]/g, '')
            .replace(/\d{1,4}\s*[-–—~]\s*\d{1,4}\s*章/g, '')
            .replace(/第\s*\d{1,4}\s*章\s*(?:起|开始|往后)[\s。．.，,、)）]*$/, '')
            .replace(/\s*第\s*$/, '')
            .replace(/[：:·\-—\s]+$/, '')
            .trim();
        heads.push({
            name: name === '' ? `第${heads.length + 1}卷` : name,
            from: range?.from ?? null,
            to: range !== null && Number.isFinite(range.to) ? range.to : null,
            openEnded: range !== null && !Number.isFinite(range.to),
        });
    }
    // 同 from 的重复卷头 = 大纲修订痕迹，后写的说了算（与 volumeSection 同口径）。
    const byFrom = new Map();
    const noFrom = [];
    for (const h of heads) {
        if (h.from === null) noFrom.push(h);
        else byFrom.set(h.from, h);
    }
    const ranged = [...byFrom.values()].sort((a, b) => a.from - b.from);
    const ordered = [...ranged, ...noFrom];
    if (ordered.length > 0) sources.push(`全书大纲卷头 ${ordered.length} 卷`);

    // 章位推断：缺 from 的按上一卷 to+1 续排；缺 to 的按下一卷 from-1 封顶，
    // 最后一卷开区间/缺 to 按已写章数封顶（预计总章数需作者确认，notes 点名）。
    const volumes = ordered.map((h, i) => {
        const prev = ordered[i - 1];
        const next = ordered[i + 1];
        let from = h.from;
        if (from === null) from = prev !== undefined && Number.isInteger(prev.to) ? prev.to + 1 : (i === 0 ? 1 : null);
        let to = h.to;
        if (to === null && next !== undefined && Number.isInteger(next.from)) to = next.from - 1;
        if (to === null && i === ordered.length - 1 && maxWritten > 0) {
            to = Math.max(maxWritten, from ?? maxWritten);
            const cappedNote = to > maxWritten
                ? `起章第 ${from} 章已超过已写进度（第 ${maxWritten} 章），暂按第 ${to} 章封顶`
                : `暂按已写第 ${maxWritten} 章封顶`;
            notes.push(`末卷「${h.name}」${h.openEnded ? '是开区间' : '无章位上限'}，${cappedNote}——预计总章数请作者确认后改 totalChapters 与末卷 to`);
        }
        return {
            name: h.name, from, to,
            goal: '', opponent: '', map: '', payoffType: '', climax: '',
            protagonistFrom: '', protagonistTo: '',
        };
    });
    const lastTo = volumes.length > 0 ? volumes[volumes.length - 1].to : null;
    const totalChapters = Number.isInteger(lastTo)
        ? Math.max(lastTo, maxWritten)
        : (maxWritten > 0 ? maxWritten : null);
    if (volumes.length === 0) {
        notes.push('全书大纲里没抽到卷头（认「## 第一卷《卷名》第 1–30 章」这类标题）——卷表留空，strategy_check 会逐项点名；先给大纲补卷头再 backfill，或直接 strategy_save 手排');
    }

    // 弧线终点骨架：账本里登记过的 (人物,维度) 各一行，from 取最早登记值，
    // to 留空（终点是战略决策，不编造），volume 暂挂末卷待作者改。
    const arcByKey = new Map();
    for (const row of Array.isArray(arcs) ? arcs : []) {
        if (typeof row?.character !== 'string' || typeof row?.dimension !== 'string') continue;
        const key = `${row.character}\u0000${row.dimension}`;
        if (!arcByKey.has(key)) {
            arcByKey.set(key, {
                character: row.character, dimension: row.dimension,
                from: typeof row.value === 'string' ? row.value : '',
                to: '',
                volume: volumes.length > 0 ? volumes[volumes.length - 1].name : '',
            });
        }
    }
    const arcTargets = [...arcByKey.values()];
    if (arcTargets.length > 0) sources.push(`弧线账本 ${arcTargets.length} 条已登记维度`);

    if (template !== null) {
        sources.push(`${template.genreLabel}${template.platformLabel ? `/${template.platformLabel}` : ''}模板`);
        notes.push(`节奏参数套用${template.rhythmSource === 'platform' ? '平台' : '题材'}模板（每 ${template.rhythm.climaxEvery} 章一小高潮、连续平淡上限 ${template.rhythm.maxFlatRun} 章），经验值可改；爽点类型参考：${template.payoffTypes.join('、')}`);
    } else {
        notes.push('节奏参数为默认值占位（每 5 章一小高潮、连续平淡上限 6 章），按本书题材确认后改');
    }
    notes.push('ending（终局/主线问题）与各卷 goal/opponent/map/payoffType/climax/主角状态变化留空待填——这是战略决策，骨架不编造');
    return {
        blueprint: {
            totalChapters,
            ending: '',
            volumes,
            arcTargets,
            // 模板套用的数值带 source='template'：作者在蓝图里分得清「模板默认」
            // 与「自己的决策」——这是不变量 9「必须标注启发式」在数据面的落点。
            rhythm: template !== null
                ? { ...template.rhythm, source: 'template' }
                : { climaxEvery: 5, maxFlatRun: 6 },
            milestones: template !== null
                ? template.milestones.map((m) => ({ ...m, source: 'template' }))
                : [],
        },
        sources,
        notes,
    };
}
