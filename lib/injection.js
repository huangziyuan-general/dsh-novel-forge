// lib/injection.js — 「模型收到的写前简报」注入预览（纯函数，零 IO，零 token）。
//
// 作者此前只看到面板里的素材，看不到 novel_briefing 真正塞给模型的是哪几段、多少字、
// 被预算裁掉了什么。这里把 buildBriefing 的返回值翻成面板可直接渲染的结构
// （REST GET /projects/:id/injection 用），关门一件事：字节数给得出来、被丢的块点得出名。
//
// 纪律：这是**只读回显**，不是门禁也不是估算器——token 数按字符比例粗估，明确标注口径。

/** 粗估口径：中文为主按每字约 0.6 token（中英混排/标点有误差，只用于量级判断）。 */
export const INJECTION_TOKEN_RATIO = 0.6;

/**
 * 估算 token 数（纯函数）。
 * @param {number} chars 字符数
 * @returns {number} 向上取整的非负整数
 */
export function estimateTokens(chars) {
    const n = Number.isFinite(chars) ? Math.max(0, chars) : 0;
    return Math.ceil(n * INJECTION_TOKEN_RATIO);
}

/**
 * 把 buildBriefing 的返回翻成注入预览载荷（纯函数）。
 * @param {object} brief buildBriefing 的返回值
 * @returns {object} {chapter,totalChars,rendered,sections,budget,dropped,truncated,conflicts,warnings,tokens}
 */
export function injectionView(brief) {
    const b = brief ?? {};
    const rawSections = Array.isArray(b.sections) ? b.sections : [];
    const sections = rawSections.map((s) => ({
        name: String(s?.name ?? ''),
        chars: String(s?.content ?? '').length,
    }));
    const fallbackChars = sections.reduce((acc, s) => acc + s.chars + s.name.length + 4, 0);
    const totalChars = Number.isFinite(b.totalChars) ? b.totalChars : fallbackChars;
    const budget = b.budget && typeof b.budget === 'object' ? {
        pack: Number(b.budget.pack ?? 0),
        packBudget: Number(b.budget.packBudget ?? 0),
        append: Number(b.budget.append ?? 0),
        appendBudget: Number(b.budget.appendBudget ?? 0),
        total: Number.isFinite(b.budget.total) ? b.budget.total : totalChars,
    } : null;
    const list = (value) => (Array.isArray(value) ? [...value] : []);
    return {
        chapter: b.chapter,
        totalChars,
        rendered: String(b.rendered ?? ''),
        sections,
        budget,
        dropped: list(b.dropped),
        truncated: list(b.truncated),
        conflicts: list(b.conflicts),
        warnings: list(b.warnings),
        tokens: {
            approx: estimateTokens(totalChars),
            ratio: INJECTION_TOKEN_RATIO,
            note: '按约 0.6 token/字粗估（中英混排有误差），仅用于量级判断；真实用量以模型回执为准。',
        },
    };
}
