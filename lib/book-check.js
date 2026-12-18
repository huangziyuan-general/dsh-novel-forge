// lib/book-check.js — 全书静态体检（纯函数，零 io、零模型调用）。
//
// 借鉴 dsh-maoying 的 `maoying check`（零模型静态体检）：把散在各账本里的
// 「有明确对错的判据」汇成**一份报告**——不新造判据，全部复用现有纯函数：
//   · 台账脏行        → lib/health.js ledgerStructuralIssues（缺章号/非对象行）
//   · 伏笔超期/活跃   → lib/ledger.js overdueForeshadows / openForeshadows
//     （活跃上限借鉴 maoying 的 active>15 清理提醒：没回收的伏笔堆多了，
//      读者会忘、作者会漏——是清理/合并信号，不是错误）
//   · 契约超期未回应  → lib/pledges.js detectExpiredPledges（到期未兑现点名）
//   · 弧线停走        → lib/arcs.js diagnoseArcStall（结构债，只报不落债——
//     落债是写章链的职责，体检只读）
//   · 一致性 CED      → lib/consistency-metrics.js consistencyCed（reviewed 口径）
//   · noai 近期水位   → lib/quality-trend.js savedNoaiSeries（AI 味均值，参照系）
//
// 纪律（与 novel_project check 同档）：**只读不落债**——债在写章链/批界面落，
// 体检是「写完一章，先看有没有漏」的核对通道，报信号不修稿、不自动结清。

import { openForeshadows, overdueForeshadows, normEvidence } from './ledger.js';
import { detectExpiredPledges } from './pledges.js';
import { diagnoseArcStall } from './arcs.js';
import { ledgerStructuralIssues } from './health.js';
import { consistencyCed } from './consistency-metrics.js';
import { savedNoaiSeries } from './quality-trend.js';
import { tensionCurve, TENSION_FLAT, TENSION_FLAT_RUN_MIN } from './pacing.js';

/** 活跃伏笔清理提醒上限（借鉴 maoying active>15：只提醒不拦截，作者决定合并/回收/放弃）。 */
export const ACTIVE_FORESHADOW_LIMIT = 15;
/**
 * 无计划伏笔老化间距（借鉴 story-skills Chekhov 判据：setup 没等到 payoff 且隔了 N 章
 * 就点名——**不要求作者先声明 plan**）。plan 写了的走超期判据（overdue），这条接的是
 * 「没写 plan 的伏笔从此不被任何判据看见」的盲区：躺了三章以上的无计划伏笔，
 * 要么补 plan（改期通道）、要么收掉、要么承认弃置。
 */
export const AGING_FORESHADOW_GAP = 3;

/**
 * 别名漂移归一（③，纯函数）：核心名 = 先剥**尾部括注**（全角/半角括号、「」『』引号
 * 内的后缀说明，在原始串上剥——剥完再归一），再归一（去剩余标点/空白、拉丁小写）。
 * 「沈九(主角)」「沈九（主角）」→ 核心名「沈九」；「沈九主角」→「沈九主角」≠「沈九」
 * （缀字型变体是词义判断，判据不收——防误报优先）。而「陈」与「陈定山」核心名不同
 * （判据不含前缀/包含——cast 里不同实体互为前缀是常态，报了就误报）。
 */
export const normalizeEntityName = (s) =>
    String(s ?? '').replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();

/**
 * 去尾部括注：从**原始串**末尾剥括号/引号后缀说明。
 * 形态：`沈九(主角)` / `沈九（主角）` / `沈九「主角」` / `沈九"主角"` / `沈九 (主角)`（尾随空白）。
 * 只剥**成对**的（开→闭都有才算，孤立的半括号当普通字符留给归一剥掉）。
 * `$` 锚定尾部 + 反复剥到稳定（`沈九(主角)(二)` → `沈九`）。
 */
const tailSuffix = /\s*(?:[（「『]([^（）「」『』]*)[）」』]|[(]([^()]*)[\)])$/;
const coreName = (s) => {
    let t = String(s ?? '').trim();
    for (let guard = 0; guard < 8; guard += 1) {
        const m = t.match(tailSuffix);
        if (!m) return t;
        t = t.slice(0, t.length - m[0].length);
    }
    return t;
};

/** 漂移组可点名的成员上限（防一条括注长尾把摘要撑爆）。 */
const ALIAS_GROUP_NAME_LIMIT = 6;
/** 点名的漂移组数上限。 */
const ALIAS_GROUP_REPORT_LIMIT = 8;

/**
 * 别名漂移检测（③，纯函数、report-only，零数据模型改动）。
 *
 * 判据：**核心名相等、原始写法 ≥2 种**。覆盖：大小写（john/JOHn）、全半角标点、
 * 括注后缀（「沈九(主角)」vs「沈九」）。不覆盖（故意的）：前缀/包含关系（cast 里
 * 不同的实体互为前缀是常态，报了就是误报）、繁简（无零依赖转换表，词义级异名
 * 「阿三」vs「张三」归 continuity entity-fragmented 的 cast 通道管）。
 * 与 continuity.detectEntityFragments 互补：那条扫 cast 内全名↔可推导派生称呼
 * （老陈/定山），本条扫任意实体线（含物线/组织/地名）的写法漂移。
 *
 * 纪律：只报不修（修 = 作者并线或 note 归一，同体检纪律）。
 *
 * @param {string[]} names 实体名全集（调用方并集：facts entity ∪ relations a/b
 *   ∪ cognition subject ∪ cast，可含重复——重复本身无意义，去重在组内）
 * @returns {{count: number, groups: Array<{name: string, aliases: string[]}>}}
 *   组键 = 核心名（点名的 name = 组内最短代表）；aliases = 组内原始写法去重
 *   （截断到上限）；groups 按代表名 localeCompare('zh') 升序。
 */
export function aliasDrift(names) {
    const uniq = [...new Set((Array.isArray(names) ? names : [])
        .filter((s) => typeof s === 'string' && s.trim() !== ''))];
    if (uniq.length < 2) return { count: 0, groups: [] };
    // 核心名（剥括注）→ 归一（去标点/空白 + 小写）作组键：john / JOHN / john·
    // 三写法同组。代表 = 组内最短原始写法（点名用）。
    const byCore = new Map();
    for (const s of uniq) {
        const c = normalizeEntityName(coreName(s));
        if (c === '') continue; // 纯符号/纯括注名不参与
        const g = byCore.get(c);
        if (g === undefined) byCore.set(c, { rep: s, set: new Set([s]) });
        else {
            g.set.add(s);
            if (s.length < g.rep.length) g.rep = s;
        }
    }
    const groups = [...byCore.values()]
        .filter((g) => g.set.size > 1) // 写法 ≥2 种才算漂移
        .map((g) => {
            const aliases = [...g.set].sort((a, b) => a.length - b.length || a.localeCompare(b, 'zh'));
            return { name: g.rep, aliases: aliases.slice(0, ALIAS_GROUP_NAME_LIMIT) };
        })
        .sort((a, b) => a.name.localeCompare(b.name, 'zh'));
    return { count: groups.length, groups: groups.slice(0, ALIAS_GROUP_REPORT_LIMIT) };
}

/**
 * 全书静态体检报告。
 * @param {object} args
 * @param {Array|null} args.facts / relations / arcs / pledges / cognition / foreshadows
 * @param {Array|null} args.consistencyMetrics  .novel/consistency-metrics.json 行日志
 * @param {string} args.auditText               .novel/audit.jsonl 全文（noai 序列用，可空）
 * @param {number} args.maxWritten               已写最大章号（超期判定基准）
 * @param {number} [args.activeLimit=15]         活跃伏笔上限
 * @returns {object} 报告（各段缺数据时带 available:false，不谎报通过）：
 *   {
 *     foreshadows: { open, overdue, overLimit, aging, overdueIds?, agingIds?, note? },
 *     pledges: { expired, expiredIds },
 *     arcs: { stalled, stalledLines },
 *     ledgerIssues: { count, sample },       // 脏行（缺章号/非对象）
 *     evidence: { available, checked, broken, brokenItems }?,  // 证据引文复核（②，传章节正文才出）
 *     aliases: { drifted, groups }?,       // 别名漂移（③，cast 传入才出）
 *     tension: { available, flatRuns }?,    // 张力塌陷（pacing 传入才出，report-only）
 *     consistency: { available, coveredChapters, weighted, topType }?,
 *     noai: { available, chapters, avg }?,
 *     summary: string[],                     // 人类可读的总判（无问题给一句「通过」）
 *   }
 */
export function bookCheckReport(args) {
    const {
        facts = [], relations = [], arcs = [], pledges = [], cognition = [],
        foreshadows = [], consistencyMetrics = null, auditText = '',
        maxWritten = 0, activeLimit = ACTIVE_FORESHADOW_LIMIT,
        chapterTexts = null, cast = null, pacing = null,
    } = args ?? {};
    const summary = [];

    // ① 伏笔：超期（plan < 已写最大章 且未回收）+ 活跃上限 + 无计划老化
    const open = openForeshadows(foreshadows);
    const overdue = overdueForeshadows(foreshadows, maxWritten);
    // 无计划老化（①）：plan 没写（null/undefined）+ 未回收 + 埋设章距已写最大章 ≥ AGING_FORESHADOW_GAP。
    // 有 plan 的不算老化——要么已进 overdue、要么 plan 还在未来（作者已排期，躺着是故意的）。
    const aging = open.filter((f) => (f.plan === null || f.plan === undefined)
        && Number.isInteger(f.chapter) && maxWritten - f.chapter >= AGING_FORESHADOW_GAP)
        .sort((a, b) => a.chapter - b.chapter);
    const overLimit = open.length > activeLimit;
    const fSection = { open: open.length, overdue: overdue.length, overLimit, aging: aging.length };
    if (overdue.length > 0) {
        fSection.overdueIds = overdue.slice(0, 10).map((f) => f.id);
        summary.push(`伏笔 ${overdue.length} 条超期未回收（预计章号早于第${maxWritten}章）：${fSection.overdueIds.join('、')}${overdue.length > 10 ? '…' : ''}——近期回收或改期，别让读者忘了`);
    }
    if (aging.length > 0) {
        fSection.agingIds = aging.slice(0, 10).map((f) => f.id);
        summary.push(`伏笔 ${aging.length} 条无计划且已躺 ${AGING_FORESHADOW_GAP} 章以上（第${aging[0].chapter}章起埋）：${fSection.agingIds.join('、')}${aging.length > 10 ? '…' : ''}——要么补预计回收章（改期通道）、要么收掉、要么承认弃置，别让它静默烂尾`);
    }
    if (overLimit) {
        fSection.note = `活跃伏笔 ${open.length} 条超过 ${activeLimit} 条——台账太厚读者跟不住：合并近义伏笔或安排批量回收`;
        summary.push(fSection.note);
    }

    // ② 叙事契约：到期未兑现（detectExpiredPledges 只报不写——体检是只读通道）
    const { expiredIds } = detectExpiredPledges(pledges, maxWritten);
    const pSection = { expired: expiredIds.length };
    if (expiredIds.length > 0) {
        pSection.expiredIds = expiredIds.slice(0, 10);
        summary.push(`叙事契约 ${expiredIds.length} 条到期未登记终态：${pSection.expiredIds.join('、')}${expiredIds.length > 10 ? '…' : ''}——兑现了 pledge_resolve kept，没兑现 broken，别让它悬着`);
    }

    // ③ 弧线停走（diagnoseArcStall 内部有最小章数门槛，不足不判——旧书零误报）
    const stalled = diagnoseArcStall(arcs, maxWritten);
    const aSection = { stalled: stalled.length, stalledLines: stalled.slice(0, 5).map((s) => `${s.character}·${s.dimension}（停 ${s.gap} 章）`) };
    if (stalled.length > 0) {
        summary.push(`弧线停走 ${stalled.length} 条：${aSection.stalledLines.join('、')}${stalled.length > 5 ? '…' : ''}——推进一格或收掉，别让弧光烂尾`);
    }

    // ④ 台账脏行（缺章号/非对象——被时间线守卫静默排除的行）
    const issues = ledgerStructuralIssues({ facts, relations, arcs, pledges, cognition });
    const lSection = { count: issues.length, sample: issues.slice(0, 5).map((i) => i.where) };
    if (issues.length > 0) {
        summary.push(`${issues.length} 行台账缺章号/不是对象（被静默排除、不参与推演）：${lSection.sample.join('、')}${issues.length > 5 ? '…' : ''}——补章号或删除`);
    }

    // ⑤ 证据引文复核（②）：带 evidence 字段的账本行，其引文必须仍是**该章最新正文**的
    // 逐字子串（空白归一，与 validateFactEvidence 同一份 normEvidence）。章节出新版
    // （重写/润色/提案应用）后，已登记证据会被静默作废——这条把它变成机器可见。
    // 只报不修（修 = 作者补新证据或删行）；没传章节正文 = 不出该段（available:false 省略）。
    let evidenceSection;
    if (chapterTexts !== null) {
        const ev = evidenceChainCheck(facts, { chapterTexts });
        if (ev !== null) {
            evidenceSection = { available: true, checked: ev.checked, broken: ev.broken.length, brokenItems: ev.broken.slice(0, 10) };
            if (ev.broken.length > 0) {
                summary.push(`${ev.broken.length} 条账本证据引文在该章最新正文里已找不到（章节后来重写过）：${ev.broken.slice(0, 5).map((b) => `${b.entity}·${b.key}（第${b.chapter}章）`).join('、')}${ev.broken.length > 5 ? '…' : ''}——补录新证据或删行，别拿断链的证据当账本依据`);
            }
        }
    }

    // ③ 别名漂移（名字池 = cast ∪ facts entity ∪ relations a/b ∪ cognition subject；
    // 池 ≥2 名才算，有漂移才出该段——零数据零回归）。报信号不修：并线/归一是作者的账。
    let aliasSection;
    {
        const nameSet = new Set([
            ...((Array.isArray(cast) ? cast : []).filter((s) => typeof s === 'string' && s.trim() !== '')),
            ...facts.filter((r) => r && typeof r === 'object' && typeof r.entity === 'string').map((r) => r.entity),
            ...relations.filter((r) => r && typeof r === 'object').flatMap((r) => [r.a, r.b])
                .filter((s) => typeof s === 'string' && s.trim() !== ''),
            ...cognition.filter((r) => r && typeof r === 'object' && typeof r.subject === 'string').map((r) => r.subject),
        ]);
        if (nameSet.size >= 2) {
            const drift = aliasDrift([...nameSet]);
            if (drift.count > 0) {
                aliasSection = { drifted: drift.count, groups: drift.groups };
                summary.push(`别名漂移 ${drift.count} 组（同实体多写法各占一条账本线）：`
                    + drift.groups.map((g) => `「${g.name}」≈ ${g.aliases.join(' / ')}`).join('；')
                    + (drift.count > drift.groups.length ? ' …' : '')
                    + '——按名匹配的判据会漏掉非规范写法那半条线，合并到规范名（note 记派生写法）');
            }
        }
    }

    // ③ 张力塌陷（pacing 传入才出该段，report-only）：连续 ≥3 章 ≤2 分 = 中段塌陷，
    // 点名「该炸一下」。旧记录缺 tension 分自动断链（tensionCurve 口径），不误报。
    let tensionSection;
    if (pacing !== null && pacing !== undefined) {
        const tc = tensionCurve(pacing);
        if (tc.flatRuns.length > 0) {
            tensionSection = { available: true, flatRuns: tc.flatRuns.slice(0, 10) };
            summary.push(`张力塌陷 ${tc.flatRuns.length} 段（连续 ${TENSION_FLAT_RUN_MIN} 章以上 ≤${TENSION_FLAT} 分）：`
                + tensionSection.flatRuns.map((r) => `第${r.from}–${r.to}章`).join('、')
                + '——读者会觉得一直在铺垫，挑最该爆的明显加码');
        }
    }

    // 全项干净的兜底行（两路 return 共用一份文案，防口径漂移）：
    const passLine = `静态体检通过：${open.length} 条活跃伏笔在限内、契约无超期、弧线无停走、台账无脏行（零模型，只读不修）`;

    // ⑤ 一致性 CED（reviewed 口径：没真审过的章不计 0）
    if (Array.isArray(consistencyMetrics) && consistencyMetrics.length > 0) {
        const ced = consistencyCed(consistencyMetrics);
        const cSection = {
            available: true,
            coveredChapters: ced.coveredChapters,
            weighted: ced.weighted,
            topType: ced.topType || undefined,
        };
        if (ced.errors > 0) {
            summary.push(`人设一致性复核累计 ${ced.errors} 处错误（加权 ${ced.weighted}/万字，覆盖 ${ced.coveredChapters} 章）` + (cSection.topType ? `，最高频：${cSection.topType}` : ''));
        }
        // 一致性段不吞兜底文案：全项干净时 summary 也要有那行「静态体检通过」（与尾部同源）
        if (summary.length === 0) summary.push(passLine);
        return { foreshadows: fSection, pledges: pSection, arcs: aSection, ledgerIssues: lSection, ...(evidenceSection ? { evidence: evidenceSection } : {}), ...(aliasSection ? { aliases: aliasSection } : {}), ...(tensionSection ? { tension: tensionSection } : {}), consistency: cSection, noai: noaiSection(auditText), summary };
    }

    // ⑥ noai 近期水位（参照系，不判死刑）
    const report = { foreshadows: fSection, pledges: pSection, arcs: aSection, ledgerIssues: lSection, ...(evidenceSection ? { evidence: evidenceSection } : {}), ...(aliasSection ? { aliases: aliasSection } : {}), ...(tensionSection ? { tension: tensionSection } : {}), noai: noaiSection(auditText), summary };
    if (report.summary.length === 0) report.summary.push(passLine);
    return report;
}

function noaiSection(auditText) {
    const series = savedNoaiSeries(String(auditText ?? ''));
    if (series.length === 0) return { available: false };
    // 近 5 章均值（参照系）：低于 80 = 近几章 AI 味偏高（八维分越低越 AI 味）
    const recent = series.slice(-5);
    const avg = Math.round(recent.reduce((s, r) => s + r.noaiScore, 0) / recent.length);
    return { available: true, chapters: series.length, avg };
}

/**
 * 证据引文复核（②，纯函数）：带 evidence 字段的 facts 行，其引文（空白归一后）必须是
 * 该章**最新正文**的逐字子串。判定口径与 validateFactEvidence 共用 lib/ledger.js 的
 * normEvidence（单一归一实现，不抄第二份）。
 *
 * 为什么这是独立于写章链的复核面：validateFactEvidence 只在**提交当下**对「本章证据 vs
 * 本章正文」做一次校验；章节后来出新版（重写/润色/提案应用）时，已登记的证据引文被静默
 * 作废，此后每一章都还在把这条断链证据当「有据落账」用。本函数把「引文还能不能在
 * 该章现在的正文里定位」变成可批查的事实——报信号不修（补证据/删行是作者的账）。
 *
 * @param {Array|null} facts       facts 账本行（带 evidence 字段的行才参与）
 * @param {object} opts
 * @param {Map|object} [opts.chapterTexts] 章号(字符串或数字键) → 该章**最新**正文全文
 * @returns {object|null} facts 为空 / 没有任何带 evidence 的行 → null（无检查对象）；
 *   否则 { checked, broken: [{id?, entity, key, chapter, quote}], ok }
 *   该章正文缺失（chapterTexts 没有该章键）→ 该行**不判**（缺数据不谎报，计入 skipped）。
 */
export function evidenceChainCheck(facts, { chapterTexts = null } = {}) {
    const rows = (Array.isArray(facts) ? facts : []).filter((f) =>
        f !== null && typeof f === 'object'
        && typeof f.evidence === 'string' && f.evidence.trim() !== ''
        && Number.isInteger(f.chapter) && f.chapter >= 1);
    if (rows.length === 0) return null;
    const broken = [];
    let skipped = 0;
    for (const r of rows) {
        const text = chapterTexts === null ? undefined : (chapterTexts[r.chapter] ?? chapterTexts[String(r.chapter)]);
        if (typeof text !== 'string') { skipped += 1; continue; } // 该章正文缺失 → 不判
        if (!normEvidence(text).includes(normEvidence(r.evidence))) {
            broken.push({ entity: r.entity, key: r.key, chapter: r.chapter, quote: r.evidence.slice(0, 40) });
        }
    }
    return { checked: rows.length - skipped, skipped, broken, ok: broken.length === 0 };
}
