// lib/debt-settle.js — 质量债结清的单一实现（io 收口；级别判据在 quality-debt.js）。
//
// 结清权分通道——它是 lib/hard-debt-gate.js「硬债结算关」的另一半：
//   · hard 档（本该拒稿、被 force 放行的历史事实）只能由**作者**核对后结清：面板
//     「已核对，结清」/ REST POST /projects/:id/quality/settle（actor=user）。
//     模型工具面 novel_quality settle 遇到未结 hard 债一律拒绝（HardDebtSettleDenied）——
//     机器通道被 hard 债拦下后，模型照拦截文案自己调一次 settle 就解锁，
//     「确定性 block」就退化成了「多一次工具调用」；
//   · major 档（需重规划：影响后续章节结构）同样只能由作者核对后结清
//     （MajorDebtSettleDenied）——「建议停下重规划」的账如果模型能自己结掉，
//     模型就会一边无视结构问题一边继续写，major 永远只是简报里一行字；
//   · 只有 minor（局部瑕疵，本来就不拦）模型面可结。
//
// 结清 = 把这章的债移出债表 + 记一笔结清记录（正文不动，账清）。增量合入走 updateJson
// （读时版本 + 冲突重放）：并发写同书时不拿启动时快照整体回写。

import { auditLine, updateJson } from './fsio.js';
import { DEBT_LEVELS, debtLevelOf } from './quality-debt.js';

/** 模型面试图结清 hard 债。code 供调用方分流（REST 不走这条，工具面直接冒给模型）。 */
export class HardDebtSettleDenied extends Error {
    constructor(message) {
        super(message);
        this.name = 'HardDebtSettleDenied';
        this.code = 'HARD_DEBT_SETTLE_DENIED';
    }
}

/** 模型面试图结清 major 债。 */
export class MajorDebtSettleDenied extends Error {
    constructor(message) {
        super(message);
        this.name = 'MajorDebtSettleDenied';
        this.code = 'MAJOR_DEBT_SETTLE_DENIED';
    }
}

/** 债目级别：条目自带 level 优先，旧条目回退到 DEBT_CODES 单一真相表（与 pendingDebts 同口径）。 */
export function levelOfItem(it) {
    if (it === null || typeof it !== 'object') return null;
    return DEBT_LEVELS[it.level] !== undefined ? it.level : debtLevelOf(it.code);
}

/** 某章当前未结的债目（原条目，含 level/message/code）。 */
export function chapterDebtItems(novel, chapter) {
    const debts = novel?.quality?.debts;
    if (debts === null || typeof debts !== 'object' || Array.isArray(debts)) return [];
    const items = debts[String(chapter)];
    return Array.isArray(items) ? items.filter((it) => it !== null && typeof it === 'object') : [];
}

/**
 * 结清某章的质量债。
 * @param io      fsio（宿主或 REST 通道）
 * @param p       pathsFor(book)
 * @param book    书目名（报错文案用）
 * @param chapter 章号（正整数）
 * @param opts.actor     审计归属（'user' = 面板/REST 人通道；'agent' = 模型工具面）
 * @param opts.allowHard false = 该章有未结 hard 债时拒绝（模型工具面恒 false）
 * @param opts.allowMajor false = 该章有未结 major 债时拒绝（模型工具面恒 false）
 * @returns {Promise<{novel, count, items}>} 结清后的书目、本次结清笔数与条目
 */
export async function settleChapterDebt(io, p, book, chapter, { actor = 'user', allowHard = true, allowMajor = true, at = new Date().toISOString() } = {}) {
    if (!Number.isInteger(chapter) || chapter < 1) throw new Error('settle 需要 chapter（正整数）');
    const novel = await io.readJson(p.meta);
    if (novel === null || typeof novel !== 'object') throw new Error(`书目不存在：「${book}」。先用 novel_project action=init 创建。`);
    // hard 判定必须在 updateJson 的 updater 里、与清债同一次「读-判-写」完成（TOCTOU）：
    // 此前先在快照上判 hard，再另起 updateJson 清债——两次读取之间并发新增的 hard 债会被
    // 直接清掉，模型面也能借这个窗口绕过硬债结算关。
    const hardRef = { count: 0 };
    const majorRef = { count: 0 };
    const { result } = await updateJson(io, p.meta, (latest) => {
        if (latest === undefined || latest === null || typeof latest !== 'object') throw new Error(`书目不存在（结清中途被删？）：${p.meta}`);
        const debts = { ...(latest.quality?.debts ?? {}) };
        const prev = Array.isArray(debts[String(chapter)]) ? debts[String(chapter)] : [];
        const hardNow = prev.filter((it) => it !== null && typeof it === 'object' && levelOfItem(it) === 'hard');
        if (!allowHard && hardNow.length > 0) {
            throw new HardDebtSettleDenied(
                `第${chapter}章有 ${hardNow.length} 笔未结的 hard 债（本该拒稿、被 force 放行的历史）——硬债只能由作者核对后结清：`
                + `锻炉面板「已核对，结清」，或 REST POST /projects/<书>/quality/settle。模型工具面不放行`
                + `（机器通道被硬债拦下后自己结清，硬债结算关就形同虚设）。请把复核清单转给作者。`,
            );
        }
        const majorNow = prev.filter((it) => it !== null && typeof it === 'object' && levelOfItem(it) === 'major');
        if (!allowMajor && majorNow.length > 0) {
            throw new MajorDebtSettleDenied(
                `第${chapter}章有 ${majorNow.length} 笔未结的 major 债（需重规划：影响后续章节结构的问题）`
                + '——major 债只能由作者核对后结清：锻炉面板质量债清单「已核对，结清」，或 REST '
                + 'POST /projects/<书>/quality/settle。模型工具面不放行（先按债目提示修稿/补账，再把清单转给作者；'
                + '模型面 settle 只结 minor 债）。',
            );
        }
        hardRef.count = hardNow.length;
        majorRef.count = majorNow.length;
        if (prev.length === 0) return undefined;
        debts[String(chapter)] = [];
        const settled = { ...(latest.quality?.settled ?? {}) };
        const log = Array.isArray(settled[String(chapter)]) ? settled[String(chapter)] : [];
        settled[String(chapter)] = [...log, { at, count: prev.length, by: actor }];
        latest.quality = { ...(latest.quality ?? {}), debts, settled };
        latest.updatedAt = at;
        return { value: latest, result: { count: prev.length, items: prev } };
    });
    if (result === undefined || result === null || result.count === 0) {
        const fresh0 = await io.readJson(p.meta);
        return { novel: fresh0 ?? novel, count: 0, items: [] };
    }
    try {
        await io.appendLine(p.audit, auditLine('quality/settled', { chapter, count: result.count, hard: hardRef.count, major: majorRef.count, by: actor }, actor));
    } catch { /* 审计是旁证，写不进不阻断结清 */ }
    const fresh = await io.readJson(p.meta);
    return { novel: fresh ?? novel, count: result.count, items: result.items };
}
