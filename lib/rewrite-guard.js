// lib/rewrite-guard.js — 无效重写守卫（纯函数，零 IO、零模型调用）。
//
// 存在理由（一批 31 章「重写」全量零增量的实测）：
//  重写时**输入没变**（细纲/场景契约/世界书/账本全没动）+ 指令空 + 门禁只查字数
//  → 模型在同一条件分布上重新采样，必然落回同解附近。实测 31 章里 30 章前后版本
//  **逐字一致**（相似度 1.0000、字数 +0），只有第 5 章差 1 句——买回的是 31 个新文件号，
//  不是「修过了」。这次全量重写的真实代价不是算力，是「让人以为已经处理过」。
//
// 本模块把「无效重写」变成**落盘时就可见**的信号：新写的一版 vs 它替换掉的旧版做实质句差，
// 若几乎没变（归一化后相似度 ≥ 阈值 且 增删句 = 0）→ 标「疑似无效重写」进回执/审计。
// 不动任何既有判据、不拦应用（重写是用户主权，报信号不判死刑——与全书纪律一致）。
//
// 归一化口径（与真书验证脚本同源）：只保留 CJK 汉字与字母数字，其余（空白、中英标点、
// 括注）一律剥掉，再按「。；！？」切句、比句集合。
// 用「保留集」负类实现（[^一-鿿A-Za-z0-9]）——比「枚举要删的字符」稳：枚举里一个 `]` 没转义
// 就会让字符类提前闭合炸掉整个正则（本次踩到），保留集没有这个坑。

/** 归一化：只留汉字（一-鿿）与字母数字，其余全剥（空白/中英标点/括注）。 */
const KEEP_RE = /[^一-鿿A-Za-z0-9]+/g;
export function normalizeText(t) {
    return String(t ?? '').replace(KEEP_RE, '');
}

/** 句子集合：先按句子边界（。！？；等，含换行）切成句，再把每句归一化（剥空白标点）当
 *  规范 token 去重——「他走进屋。」和「他走进屋  。」归一成同一 token。短于 4 字碎句滤掉
 *  （标点粘连/单字句不进比较，避免噪声）。 */
const SENTENCE_SPLIT = /[。！？!?；;…\n\r]+/;
export function sentenceSet(t) {
    const text = String(t ?? '');
    if (text.trim() === '') return new Set();
    const seen = new Set();
    for (const piece of text.split(SENTENCE_SPLIT)) {
        const c = normalizeText(piece);
        if (c.length >= 4) seen.add(c);
    }
    return seen;
}

/** 两个句子集合的重叠度（Jaccard）：1.0 = 完全相同，0 = 全不同。 */
export function sentenceOverlap(a, b) {
    if (a.size === 0 && b.size === 0) return 1;
    const union = new Set([...a, ...b]);
    if (union.size === 0) return 1;
    let inter = 0;
    for (const x of a) if (b.has(x)) inter += 1;
    return inter / union.size;
}

/**
 * 判定一次「改稿」是否疑似无效重写（纯函数）。
 * @param {{ prev?: string, next?: string, threshold?: number }} o
 *   prev = 被替换的旧版正文，next = 新写的一版正文。threshold = 句重叠 ≥ 该值即判无效（缺省 0.98）。
 * @returns {{
 *   ineffective: boolean,           // 疑似无效重写（true = 新旧几乎没变，重写大概率复现同稿）
 *   addedSentences: number,         // 新增句数（next 有、prev 无）
 *   removedSentences: number,       // 删除句数（prev 有、next 无）
 *   overlap: number,                // 句集合重叠度（0–1）
 *   charDelta: number,              // 归一化后字数变化（next - prev）
 *   message: string,                // 给人/模型看的一句话（ineffective=true 时是警示，false 时是『正常改稿』）
 * }}
 * 纪律：仅当**增删句都为 0 且 重叠 ≥ threshold** 才判 ineffective——加了 30 个字但没换任何句子
 * （实测那 30 章就是这种）是无效；换了实质句子（哪怕字差很小）不算无效。缺任一侧 → ineffective=false。
 */
export function rewriteGuard({ prev = '', next = '', threshold = 0.98 } = {}) {
    const hasBoth = typeof prev === 'string' && typeof next === 'string' && prev !== '' && next !== '';
    if (!hasBoth) {
        return { ineffective: false, addedSentences: 0, removedSentences: 0, overlap: 1, charDelta: 0,
            message: '无旧版可比（首写或缺基线）——不判无效重写' };
    }
    const prevSet = sentenceSet(prev);
    const nextSet = sentenceSet(next);
    let added = 0;
    for (const s of nextSet) if (!prevSet.has(s)) added += 1;
    let removed = 0;
    for (const s of prevSet) if (!nextSet.has(s)) removed += 1;
    const overlap = sentenceOverlap(prevSet, nextSet);
    const charDelta = normalizeText(next).length - normalizeText(prev).length;
    const ineffective = added === 0 && removed === 0 && overlap >= threshold;
    const message = ineffective
        ? `疑似无效重写：本版与旧版实质句子零增零删（句重叠 ${overlap.toFixed(2)}、字数 ${charDelta >= 0 ? '+' : ''}${charDelta}）——「换版本号但没换稿」，大概率复现同一问题；确要改请至少改 细纲/场景契约/世界书 之一（改输入，不是重写采样）。`
        : `正常改稿：新增 ${added} 句 / 删 ${removed} 句（句重叠 ${overlap.toFixed(2)}、字数 ${charDelta >= 0 ? '+' : ''}${charDelta}）。`;
    return { ineffective, addedSentences: added, removedSentences: removed, overlap, charDelta, message };
}
