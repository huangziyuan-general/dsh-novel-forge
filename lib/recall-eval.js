// lib/recall-eval.js — 召回质量评测（纯函数，零模型，零 sqlite 依赖）。
//
// 为什么需要它：检索这条线（bigram 切分、BM25 排序、minHitRatio 闸门、scanTopK 预算）
// 的调参此前只能靠手感——「第 12 章那个戴斗笠的人是谁」能不能找回来，没有数字。
// 治法照抄 Ornn8 第三方题库的判分口径（灵枢 docs/eval 同款）：
//   出题（问题 + 期望引文）→ 检索 → 归一化引文包含检查 → 出分。
// 判分零模型：不请模型判「答案对不对」，只判「期望引文是否出现在召回材料里」——
// 同一套题在改参前后各跑一遍，分数说话，可复跑、可回归。
//
// 三条红线：
//   ① **判分用块全文，不用 snippet**。snippet 是 120 字截断的展示摘录（makeSnippet），
//      用它判分会把「引文在块后半段」的题误判成失败——口径错误的评测比没有评测更害人。
//   ② **题集自检（validateSuite）先于判分**：每条期望引文归一化后必须能在期望章正文
//      里找到。引文凭印象写出来的假题永远 0 分，还会把调参方向带偏——先验题，再跑分。
//   ③ **归一化两侧同口径**：题集引文与召回正文过同一个 normalizeForGrade，
//      禁止判分侧单独加规则（与 validateFactEvidence 的 normEvidence 同一纪律）。
//
// 本模块只放纯函数；sqlite 侧（建索引 / 检索 / 取块全文）由 scripts/recall-eval.mjs
// 组装，不进本文件——纯函数名单纪律（AGENTS.md 不变量 2）。

import { finiteOr } from './json-numbers.js';

/** 引文有效长度（归一化后）：Ornn8 口径——至少 5 字符的完整引文才参与判分。 */
export const MIN_QUOTE_CHARS = 5;

/** 题目分桶白名单。category 只影响报告分组，不影响判分。 */
export const EVAL_CATEGORIES = ['entity', 'event', 'timeline', 'relation', 'pledge', 'cognition'];

/**
 * 判分归一化：去全部空白与标点/符号（Unicode \p{P} + \p{S}）。
 * Ornn8 口径的中文变体——中文无大小写可规范，标点差异（全半角、引号体例、
 * 顿号句号）是摘引文时最常见的「不是逐字」来源，两侧同删即可对齐。
 * 必须用码点安全的方式吗？\p{P} 对代理对无害：emoji 是 \p{S}，整字删除，
 * 不会切出孤半代理进比较串。
 */
export function normalizeForGrade(s) {
    return String(s ?? '').replace(/[\s\p{P}\p{S}]+/gu, '');
}

/**
 * 单条引文包含检查。
 * @returns {found}  归一化后 text 是否包含 quote
 * @returns {short}  quote 归一化后不足 MIN_QUOTE_CHARS——无效引文，不参与判分
 */
export function checkQuote(text, quote) {
    const q = normalizeForGrade(quote);
    if (q.length < MIN_QUOTE_CHARS) return { found: false, short: true };
    return { found: normalizeForGrade(text).includes(q), short: false };
}

/**
 * 单题判分。
 * @param opts.quotes         期望引文数组（题集 expectQuotes）
 * @param opts.expectChapter  期望答案所在章；null 表示不诊断章命中
 * @param opts.recalled       召回块数组 [{chapter, seq, text}]，**必须按检索排序、用块全文**
 * @returns pass 判据：无无效引文，且每条引文都在召回材料里找到（全中才算过）。
 *   chapterHit / bestRank 只是诊断：答案在语料里但没被召回（chapterHit=false）是
 *   「召回缺口」；找到了但 rank 靠后是「排序缺口」——两者对应的调参手段不同。
 */
export function gradeCase({ quotes, expectChapter = null, recalled = [] }) {
    const list = Array.isArray(quotes) ? quotes : [];
    const texts = recalled.map((c) => String(c?.text ?? ''));
    const normalized = texts.map((t) => normalizeForGrade(t));
    const perQuote = [];
    let quoteHits = 0;
    let invalid = false;
    let bestRank = null;
    for (const quote of list) {
        const q = normalizeForGrade(quote);
        if (q.length < MIN_QUOTE_CHARS) {
            invalid = true;
            perQuote.push({ quote, found: false, short: true, rank: null });
            continue;
        }
        let rank = null;
        for (let i = 0; i < normalized.length; i += 1) {
            if (normalized[i].includes(q)) { rank = i + 1; break; }
        }
        // 逐块判定（rank !== null）。不要用「所有块拼起来再 includes」：
        // 拼接会把相邻两个块的边界抹平，引文一半在块 A 尾、一半在块 B 头时会被判成
        // 命中——而那两半甚至可能来自不同章。判分口径必须是「某一块的全文里包含引文」。
        const found = rank !== null;
        if (found) quoteHits += 1;
        if (rank !== null && (bestRank === null || rank < bestRank)) bestRank = rank;
        perQuote.push({ quote, found, short: false, rank });
    }
    const quoteTotal = list.length;
    const chapterHit = expectChapter === null || expectChapter === undefined
        ? null
        : recalled.some((c) => Number(c?.chapter) === Number(expectChapter));
    return {
        perQuote,
        quoteHits,
        quoteTotal,
        pass: !invalid && quoteTotal > 0 && quoteHits === quoteTotal,
        invalid,
        chapterHit,
        bestRank,
    };
}

/**
 * 题集自检：先验题，再跑分。
 * @param suite        {book?, cases: [{id, q, expectChapter, expectQuotes, category?, upto?}]}
 * @param corpusTexts  Map<chapter, text> 或 {chapter: text}——**章正文全文**
 * @returns {ok, errors[]} 引文是假题 / 太短 / 缺字段，全部在跑分前报出来
 */
export function validateSuite(suite, corpusTexts) {
    const errors = [];
    const cases = Array.isArray(suite?.cases) ? suite.cases : [];
    if (cases.length === 0) errors.push('题集为空（suite.cases）');
    const textOf = (ch) => {
        const t = corpusTexts instanceof Map ? corpusTexts.get(Number(ch)) : corpusTexts?.[Number(ch)];
        return typeof t === 'string' ? t : null;
    };
    const seen = new Set();
    for (const c of cases) {
        const id = c?.id ?? '(无 id)';
        if (typeof id === 'string' && id !== '(无 id)') {
            if (seen.has(id)) errors.push(`${id}: 题号重复`);
            seen.add(id);
        }
        if (typeof c?.q !== 'string' || c.q.trim() === '') errors.push(`${id}: 缺查询 q`);
        if (c?.category !== undefined && c?.category !== null && !EVAL_CATEGORIES.includes(c.category)) {
            errors.push(`${id}: 未知 category「${c.category}」（白名单：${EVAL_CATEGORIES.join('/')}）`);
        }
        const ch = Number(c?.expectChapter);
        if (!Number.isFinite(ch) || ch < 1) { errors.push(`${id}: expectChapter 非法`); continue; }
        const quotes = Array.isArray(c?.expectQuotes) ? c.expectQuotes : [];
        if (quotes.length === 0) { errors.push(`${id}: expectQuotes 为空`); continue; }
        const corpus = textOf(ch);
        if (corpus === null) { errors.push(`${id}: 语料里没有第 ${ch} 章，自检无法进行`); continue; }
        const hay = normalizeForGrade(corpus);
        for (const quote of quotes) {
            const q = normalizeForGrade(quote);
            if (q.length < MIN_QUOTE_CHARS) {
                errors.push(`${id}: 引文归一化后不足 ${MIN_QUOTE_CHARS} 字：「${quote}」`);
                continue;
            }
            if (!hay.includes(q)) {
                errors.push(`${id}: 引文不在第 ${ch} 章正文里（疑似假题）：「${quote}」`);
            }
        }
    }
    return { ok: errors.length === 0, errors };
}

/**
 * 全量汇总。@param graded [{item: {id, category?, upto?}, grade: gradeCase 的产物}]
 * quoteHitRate 是逐引文口径（比逐题 pass 率更细腻：差一条引文的题不该和全空的题同权）。
 * chapterMisses 列出「引文全中但期望章不在召回集合」的题——正常应为空；
 * 非空说明该引文在别的章也出现了（跨章复现），题集出题时要意识到这一点。
 */
export function scoreSuite(graded) {
    const items = Array.isArray(graded) ? graded : [];
    const newBucket = () => ({ total: 0, passed: 0, quoteHits: 0, quoteTotal: 0 });
    const total = newBucket();
    const byCategory = {};
    const chapterMisses = [];
    for (const { item, grade } of items) {
        const cat = String(item?.category ?? 'uncategorized');
        const b = byCategory[cat] ?? (byCategory[cat] = newBucket());
        for (const t of [total, b]) {
            t.total += 1;
            if (grade?.pass) t.passed += 1;
            t.quoteHits += finiteOr(grade?.quoteHits, 0);
            t.quoteTotal += finiteOr(grade?.quoteTotal, 0);
        }
        if (grade?.pass && grade?.chapterHit === false) chapterMisses.push(item?.id);
    }
    const rate = (b) => (b.total === 0 ? null : b.passed / b.total);
    const quoteRate = (b) => (b.quoteTotal === 0 ? null : b.quoteHits / b.quoteTotal);
    return {
        total: total.total,
        passed: total.passed,
        passRate: rate(total),
        quoteHits: total.quoteHits,
        quoteTotal: total.quoteTotal,
        quoteHitRate: quoteRate(total),
        byCategory: Object.fromEntries(Object.entries(byCategory).map(([k, b]) => [k, {
            total: b.total, passed: b.passed, passRate: rate(b),
            quoteHitRate: quoteRate(b),
        }])),
        chapterMisses,
    };
}
