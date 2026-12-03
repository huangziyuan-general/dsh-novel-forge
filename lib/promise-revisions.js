// lib/promise-revisions.js — 故事承诺书修订历史（纯函数，零 IO、零模型调用）。
//
// 为什么要有它：承诺书（设定/故事承诺书.md）是内容门禁 / 题材条款 / 简报注入的**参照物**，
// 却长期只有一个文件、原地覆写——20 本书 20 份承诺书，任何一次误改（手滑删掉整段「绝不做的事」、
// 把可核验条款改错口径）都**不可逆**，而正文、大纲、账本全都有版本链 / 台账可回。
// 这是「改错了能不能回到上一版」的标配，不是增强。
//
// 分工（与 lib/versioning.js 章节版本同一纪律，但载体不同）：
//   · 正文是「改稿永远新增版本、不覆盖」→ 文件名 vK；
//   · 承诺书是**机器状态**（修订历史本身进 JSON 台账，不变量 6）：每次覆写前把**旧全文**快照进
//     .novel/promise-revisions.json 的一行，live 文件仍是单一真相（简报 / 门禁照读它），
//     历史行只用来回退。restore 走**追加**语义（把旧版写回 live 也是新的覆写，再落一行）——
//     永远能回到任何一行，历史只增长不清删。
//
// 坏行容忍：台账是 JSON、人手可能改坏——消费面（restore/list）滤出畸形行不炸整本。

/** 一条修订记录是否有效（畸形行滤出，不炸消费面——同 validLadderRow 的纪律）。 */
export function validRevisionRow(r) {
    if (r === null || typeof r !== 'object') return false;
    if (!Number.isInteger(r.v) || r.v < 1) return false;
    if (typeof r.content !== 'string') return false;
    return true;
}

/** 台账里下一版本号（同 nextSuffixedId 的 gap 安全：取 max v + 1，手工删行后不撞号）。 */
export function nextRevisionV(revisions) {
    const rows = (Array.isArray(revisions) ? revisions : []).filter(validRevisionRow);
    return rows.reduce((m, r) => Math.max(m, r.v), 0) + 1;
}

/**
 * 覆写前把旧全文登记成一行（纯函数，不碰 io——调用方读 live 文件 → 这里追加 → 写台账）。
 * @param {object[]} revisions 现有台账（可空）
 * @param {string} content 旧全文（覆写前的 live 内容；空串＝原本没有承诺书）
 * @param {{ at: string, source?: string, note?: string }} meta at 必传（时间戳由调用方注入，
 *   本模块不取 now——保持零副作用，整模块可进 AGENTS 不变量 2 纯函数列表被体检扫描）
 * @returns {object[]} 新台账（不可变：不改动入参）
 */
export function appendRevision(revisions, content, meta = {}) {
    if (typeof meta.at !== 'string' || meta.at === '') {
        throw new Error('appendRevision 需要 meta.at（时间戳由调用方注入，保持纯函数可直测）');
    }
    const v = nextRevisionV(revisions);
    const row = {
        v,
        at: meta.at,
        chars: content.length,
        source: typeof meta.source === 'string' && meta.source !== '' ? meta.source : 'promise',
        note: typeof meta.note === 'string' ? meta.note : '',
        content,
    };
    return [...(Array.isArray(revisions) ? revisions : []).filter(validRevisionRow), row];
}

/** 按 v 取一行（v 不存在 / 台账无该行 → null，不炸）。 */
export function getRevision(revisions, v) {
    const rows = (Array.isArray(revisions) ? revisions : []).filter(validRevisionRow);
    return rows.find((r) => r.v === v) ?? null;
}

/** 紧凑视图（list 面：v / 时间 / 字数 / 来源 / 备注，不带全文——全文按需取，别灌上下文）。 */
export function revisionViews(revisions) {
    const rows = (Array.isArray(revisions) ? revisions : []).filter(validRevisionRow)
        .sort((a, b) => b.v - a.v);
    return rows.map((r) => ({ v: r.v, at: r.at, chars: r.chars, source: r.source, note: r.note }));
}
