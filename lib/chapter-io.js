// lib/chapter-io.js — 书稿章节全文的只读收口。
//
// outline align 与创作驾驶舱都要回答“这些规划词是否已进正文”，但书稿读写必须走
// fsio，且 rec.path 是数据文件里的路径：这里集中处理越书路径拒读和缺文件跳过。

import { chapterRelPath } from './store.js';

/**
 * 读取已写章节的 {n, text}。beforeN 表示“只看当前章之前”，用于细纲生成前判断。
 * @param {object} io fsio 通道
 * @param {string} bookId 书目录名
 * @param {object} novel novel.json
 * @param {number|undefined} beforeN exclusive 上界；undefined 表示全部
 */
/**
 * 读取已写章节的**细纲** {n, text}（里程碑台账的第二语料）。
 *
 * 为什么要有它（0.21.x）：台账判「节点是否兑现」用的是**大纲的措辞**（概念词），
 * 拿去匹配**正文的措辞**——措辞一换就零命中，于是**照大纲写完的章**被报成欠账
 * （真机实测：第 1–2 章正是照大纲写的，7 个概念词在正文里一次都没出现）。
 * 细纲是**照着大纲写出来的**，它命中概念词 = 那一章排了这件事，只是正文换了说法。
 *
 * @param {object} io fsio 通道
 * @param {string} bookId 书目录名
 * @param {number|undefined} beforeN exclusive 上界；undefined 表示全部
 * @param {number} limit 最多读多少章（最近的优先——近处的措辞更贴近现在的写法）
 */
export async function readChapterOutlines(io, bookId, beforeN = undefined, limit = 24) {
    const out = [];
    const total = Number.isInteger(beforeN) ? beforeN - 1 : Number.MAX_SAFE_INTEGER;
    for (let n = total; n >= 1 && out.length < limit; n -= 1) {
        const rel = `${bookId}/大纲/细纲/第${n}章.md`;
        const text = await io.readText(rel);
        if (text !== null && text.trim() !== '') out.push({ n, text });
    }
    out.reverse();
    return out;
}

export async function readChapterTexts(io, bookId, novel, beforeN = undefined) {
    const out = [];
    const entries = Object.entries(novel?.chapters ?? {})
        .filter(([k]) => Number.isInteger(Number(k)) && Number(k) >= 1)
        .filter(([k]) => beforeN === undefined || Number(k) < beforeN)
        .sort(([a], [b]) => Number(a) - Number(b));
    for (const [k, rec] of entries) {
        const rel = chapterRelPath(rec, bookId);
        if (rel === null) continue;
        const text = await io.readText(rel);
        if (text !== null) out.push({ n: Number(k), text });
    }
    return out;
}
