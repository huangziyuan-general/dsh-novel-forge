// lib/consistency-metrics.js — 一致性错误分类与密度（CED，纯函数，零 io）。
//
// 借鉴 webnovel-writer-opencode 的「错误分类法 + CED」思路，口径为本插件自己的：
// 总量会被「轻微问题多」稀释——按**类型**分桶才能定位「该补哪类设定」。
// 本插件的一致性复核（lib/consistency-review.js，engine 语义级、report-only）
// 报三类矛盾：行为规则违反 / 禁忌词出口 / 性格反转。每章审完落一行机器状态
// （.novel/consistency-metrics.json，append-only），按「每万字」算密度。
//
// 三条纪律（与账本/门禁同源）：
//   ① **reviewed 口径**：只统计「真正跑过复核」的章。engine 关 / 调用失败 /
//      输出解析不出 → 该行不存在（不是 0 条错误）——把「没审」记成「0 错误」
//      是伪造事实，密度判据会整体失真（AGENTS.md 工程底线：判据先于对象）。
//   ② 分类只对模型输出的**可选第 4 段**做确定性归一：命中已知类才归位，
//      其余（含没给类别的旧格式三段落）一律 unknown——不猜语义。
//   ③ 只报数不贴标签：density 是密度，「要不要管」留给模型/人。

/** 一致性错误分类（与 CONSISTENCY_SYSTEM 报的三类一一对应 + unknown 兜底）。 */
export const CONSISTENCY_ERROR_TYPES = ['rule-violation', 'taboo-word', 'personality-flip', 'unknown'];

/** 类别中文名（回执/面板展示）。 */
export const CONSISTENCY_TYPE_LABELS = {
    'rule-violation': '行为规则',
    'taboo-word': '禁忌词',
    'personality-flip': '性格反转',
    'unknown': '未分类',
};

/**
 * 类别归一（纯函数）：模型给的类别段 → 已知类 key；空/未知 → 'unknown'。
 * 接受英文 key 与中文标签两种写法（模型可能照着提示词回中文）。
 */
export function normalizeConsistencyType(raw) {
    const s = String(raw ?? '').trim().toLowerCase();
    if (s === '') return 'unknown';
    for (const t of CONSISTENCY_ERROR_TYPES) if (t === s) return t;
    for (const [t, label] of Object.entries(CONSISTENCY_TYPE_LABELS)) {
        if (s === label.toLowerCase()) return t;
    }
    return 'unknown';
}

/**
 * 追加一章复核记录（append-only；同章重审覆盖该章旧行——重审是修订不是叠加）。
 * 行形状：{ chapter, chars, errors, byType, ts }
 * @param existing 现有行数组（io 读出的原文）
 * @param record   { chapter, chars, errors, byType, ts }（byType 缺省 {}）
 * @returns { rows, changed }
 */
export function recordConsistencyChapter(existing, record) {
    const rows = Array.isArray(existing) ? existing.filter((r) => r && typeof r === 'object' && Number.isInteger(r.chapter)) : [];
    const row = {
        chapter: record.chapter,
        chars: Number.isFinite(record.chars) ? record.chars : 0,
        errors: Number.isFinite(record.errors) ? record.errors : 0,
        byType: record.byType && typeof record.byType === 'object' && !Array.isArray(record.byType) ? record.byType : {},
        ts: typeof record.ts === 'string' ? record.ts : '',
    };
    const before = rows.find((r) => r.chapter === record.chapter);
    const kept = rows.filter((r) => r.chapter !== record.chapter);
    kept.push(row);
    kept.sort((a, b) => a.chapter - b.chapter);
    // changed = 本章行「从无到有」或「内容真的变了」；只比章号永远 false（同章重审替换后
    // 行数不变），别让调用方拿它当「有没有新复核结果」的判据。
    const changed = before === undefined
        || JSON.stringify(before) !== JSON.stringify(row);
    return { rows: kept, changed };
}

/**
 * CED 密度视图（纯函数）：最近 N 章（缺省全部已审章）的每万字一致性错误密度。
 *
 * 两个口径（对齐 opencode「原始/加权」两档，本插件不加第三档阻断——一致性复核
 * 本身 report-only，没有「阻断」这一层）：
 *   · raw      总错误数 / 总万字
 *   · weighted 加权错误数 / 总万字（性格反转 ×2——反转最伤设定连贯、最难事后修；
 *     其余 ×1）。权重是**固定常数表**，不是模型打分，可解释。
 * coveredChapters / reviewed 让「有多少章真审过」可见（reviewed 口径的落点）。
 *
 * @param rows 一致性记录数组
 * @param opts { window?: number（只看最近 N 章）， now?: number（截断章号，缺省=最大章） }
 * @returns { coveredChapters, chapters, chars, errors, raw, weighted, byType, topType }
 */
export function consistencyCed(rows, { window = 0, now = null } = {}) {
    const all = Array.isArray(rows) ? rows.filter((r) => r && typeof r === 'object' && Number.isInteger(r.chapter)) : [];
    const capped = now !== null ? all.filter((r) => r.chapter <= now) : all;
    const sorted = capped.slice().sort((a, b) => b.chapter - a.chapter);
    const picked = Number.isInteger(window) && window > 0 ? sorted.slice(0, window) : sorted;
    const chars = picked.reduce((acc, r) => acc + (Number(r.chars) || 0), 0);
    const errors = picked.reduce((acc, r) => acc + (Number(r.errors) || 0), 0);
    const byType = {};
    let weighted = 0;
    for (const r of picked) {
        for (const [t, c] of Object.entries(r.byType ?? {})) {
            const n = Number(c) || 0;
            byType[t] = (byType[t] ?? 0) + n;
            weighted += n * (t === 'personality-flip' ? 2 : 1);
        }
    }
    const per10k = (n) => (chars > 0 ? Math.round((n / (chars / 10000)) * 1000) / 1000 : 0);
    const topType = Object.entries(byType).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? '';
    return {
        coveredChapters: picked.length,
        chapters: picked.length > 0 ? [Math.min(...picked.map((r) => r.chapter)), Math.max(...picked.map((r) => r.chapter))] : [0, 0],
        chars,
        errors,
        raw: per10k(errors),
        weighted: per10k(weighted),
        byType,
        topType,
    };
}
