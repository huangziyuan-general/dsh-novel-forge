// lib/hard-debt-gate.js — 硬债分通道结算关（纯函数，零 IO、零模型调用）。
//
// 三轮圆桌收敛的裁决：hard 债记的是「本该拒稿、被 force 放行」的**历史事实**，
// 不是「当前正文仍违规」。拿它拦作者的下一章是对同一个决定二次惩罚；但机器通道
// 反复 force 又等于让「代码强制」形同虚设。所以闸只砍机器通道的「无成本惯性」：
//   · agent / 批量通道（committedBy !== 'user'）：有未结 hard 债 → deterministic block；
//   · 人工通道（committedBy === 'user'）：只提示——复核清单置顶 + force 历史进回执，
//     force 永不锁死（作者越闸是成本化的主权动作，留痕即可）。
//
// 债码级别只认 quality-debt.js 的单一真相表，本文件不抄第二份判据。
// 不读 io、不取钟、不写盘（AGENTS.md 不变量 2）。

import { DEBT_LEVELS, debtLevelOf } from './quality-debt.js';

/** 硬债拒稿文案前缀（GATE_REJECT_RE 的单一事实源在 chapter-commit.js，这里提供同串）。 */
export const HARD_DEBT_REJECT_PREFIX = '硬债未结清，未保存：';

/** 未结 hard 债清单：novel.quality.debts 里 level=hard 的条目，按章号升序。 */
export function pendingHardDebts(novel) {
    const debts = novel?.quality?.debts;
    const rows = [];
    if (debts === null || typeof debts !== 'object' || Array.isArray(debts)) return rows;
    for (const [key, items] of Object.entries(debts)) {
        const chapter = Number(key);
        if (!Number.isInteger(chapter) || chapter <= 0) continue;
        for (const it of (Array.isArray(items) ? items : [])) {
            if (it === null || typeof it !== 'object') continue;
            const level = DEBT_LEVELS[it.level] !== undefined ? it.level : debtLevelOf(it.code);
            if (level !== 'hard') continue;
            rows.push({ chapter, code: String(it.code ?? ''), message: String(it.message ?? '') });
        }
    }
    rows.sort((a, b) => a.chapter - b.chapter || a.code.localeCompare(b.code));
    return rows;
}

/**
 * 结算关判定。
 * @param novel       当前 novel.json（读 quality.debts）
 * @param committedBy 'user' = 人工保存通道；其余（'agent'/缺省）= 机器/批量通道
 * @returns {{count, chapters, rows, machine, blocked, reviewLine, reason}}
 */
export function hardDebtGate({ novel = null, committedBy = 'agent' } = {}) {
    const rows = pendingHardDebts(novel);
    const machine = committedBy !== 'user';
    const count = rows.length;
    const chapters = [...new Set(rows.map((r) => r.chapter))];
    const reviewLine = count === 0 ? ''
        : `硬门禁放行未结清 ${count} 处（第 ${chapters.join('、')} 章，force 放行历史）：`
            + rows.map((r) => `第${r.chapter}章 ${r.code}：${r.message}`).join('；')
            + '——这不是瑕疵，是人为越过硬约束；用 novel_quality view 看账、settle 结清。';
    const blocked = machine && count > 0;
    return {
        count, chapters, rows, machine, blocked, reviewLine,
        reason: blocked ? `${HARD_DEBT_REJECT_PREFIX}${reviewLine}机器起草通道已暂停：请作者先核对上述章节并结清硬债，再继续起草；人工保存通道不受影响。` : '',
    };
}
