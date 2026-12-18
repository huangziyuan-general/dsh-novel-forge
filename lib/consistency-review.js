// lib/consistency-review.js — 人设一致性复核（engine 语义级，report-only）。
//
// 与 lib/voice.js 的 voiceConsistency（词表级）分工——两条判据查的不是一件事：
//   · voiceConsistency 判「说没说错词」：口头禅缺席 / 禁忌词命中，includes 就能判；
//   · 本模块判「行为/决策与设定卡矛盾」：行为规则（「不与人争辩第二句」「谨慎多疑」）
//     是语义约束，词表永远命中不了，只能语义判定——这正是 engine 该干的活。
//
// 纪律（照 noai：机审阻断必须确定性，engine 判定只进 warning/债）：
//   · 结果只走 checkNotes → warn()（warning + character-inconsistency major 债），
//     **永不进 problems**——不阻断、不参与熔断；
//   · engine 不可用 / 调用失败 / 输出解析不出 → 静默跳过（不降级成阻断、不伪造矛盾）；
//   · 开关 consistencyReview.enabled **默认关**——默认用户零模型成本、零回归。
//
// 纯函数（system / prompt / parse）与 io 编排（chapter-commit 判定段）分离。

import { VOICE_FIELDS } from './voice.js';
import { CONSISTENCY_ERROR_TYPES, normalizeConsistencyType } from './consistency-metrics.js';

/**
 * 复核系统提示（纯函数）。只出矛盾行，不要解释。
 *
 * 「只报三类」是刻意收窄：报「剧情走向不好」「文笔欠佳」这类无设定依据的意见，模型
 * 会每章稳定产出一堆无法执行的评论——report-only 的信噪比一旦烂掉，这条通道就没人看了。
 * 「没写=允许」同理：设定卡是白名单，卡外行为不判（否则等于要求模型替作者补人设）。
 */
export const CONSISTENCY_SYSTEM = [
    '你是网文人设一致性的审校员。给你若干人物设定卡与一章正文，找出正文里人物的**行为、决策、说话与设定卡矛盾**的地方。',
    '只报这三类矛盾：',
    '1. 违反行为规则：设定卡「行为规则」写明了约束，正文里该人物却违反了；',
    '2. 说了绝不说的词：「绝不说」列表里的词被该人物说出口了（必须确实是他说的，叙述引用别人的话不算）；',
    '3. 性格反转：设定卡写明的性格（如「谨慎多疑」）在正文里被反着写，且有正文依据。',
    '不报：文笔好坏、剧情走向、设定卡没写的行为（没写=允许）、与设定无冲突的互动细节。',
    '硬要求：',
    '1. 每行格式：人物|类别|矛盾描述|证据原句——类别段取 rule-violation / taboo-word / personality-flip 之一（对应上面 1/2/3 类），竖线分隔；证据原句必须**逐字摘自本章正文**（可忽略首尾空格），摘不出就不写这行；',
    '2. 矛盾描述一句话说清「设定要求什么、正文做了什么」；',
    '3. 最多 5 行；没有矛盾就只输出「无矛盾」四个字，不要解释、不要 Markdown、不要序号。',
].join('\n');

/**
 * 复核提示词（纯函数）：设定卡按 VOICE_FIELDS 的中文标签呈现（模型读中文标签比读
 * 内部英文 key 顺），正文原样给。
 *
 * @param content 本章正文
 * @param voices  [{ name, voice }]（与 voiceConsistency 同形状，调用方已剔除空卡）
 */
export function buildConsistencyPrompt({ content, voices = [] } = {}) {
    const cards = (voices ?? [])
        .filter((v) => v !== null && typeof v === 'object' && String(v.name ?? '').trim() !== '')
        .map((v) => {
            const fields = VOICE_FIELDS
                .filter((f) => v.voice?.[f.key] !== undefined && v.voice[f.key] !== null)
                .map((f) => {
                    const val = v.voice[f.key];
                    return `  - ${f.label}：${Array.isArray(val) ? val.join('；') : String(val)}`;
                });
            return { name: String(v.name).trim(), fields };
        })
        // 空卡不呈现（没内容可判）：调用方（chapter-commit）已按 isEmptyVoice 过滤，
        // 这里再挡一道——判定依据为空的卡进 prompt 只会让模型凭空猜人设。
        .filter((c) => c.fields.length > 0)
        .map((c) => `【${c.name}】\n${c.fields.join('\n')}`);
    return `人物设定卡：\n${cards.join('\n')}`
        + `\n\n本章正文：\n${String(content ?? '')}`
        + '\n\n找出与设定卡矛盾的行为/决策/说话，按「人物|类别|矛盾描述|证据原句」逐行输出'
        + '（类别取 rule-violation / taboo-word / personality-flip 之一）；没有就只输出「无矛盾」。';
}

/**
 * 解析模型输出的矛盾行（纯函数）。
 *
 * 行格式（4 段，当前提示词）：`人物|类别|矛盾描述|证据原句`；
 * 兼容（3 段，旧提示词/模型漏类别段）：`人物|矛盾描述|证据原句`——此时 type 落 unknown。
 * 确定性判型（不猜语义）：第 2 段归一化后命中已知类别 → 4 段；否则 → 3 段。
 * 例外：竖线 ≥4 且第 2 段是纯 ASCII 类别样式 token（rule_violation / RULE-VIOLATION）
 * 却归一不到已知类——这是拼写错的类别段，整行拒收（不能退化成 3 段把类别词吞进
 * issue、把 issue+evidence 拼成一条「伪证据」）。
 * 证据段之后不再切（证据原句可含竖线，与 parseLedgerExtract 同口径）。任一段为空
 * 或竖线不足 → 整行丢弃——「无矛盾」、模型的解释文字、Markdown 序号行都因形状
 * 不符被自然滤掉。
 *
 * @param raw      模型原始输出
 * @param maxLines 行数封顶（超过的整行不收——与 ledger 抽取同款防灌爆）
 * @returns {Array<{name: string, type: string, issue: string, evidence: string}>}
 *   type ∈ CONSISTENCY_ERROR_TYPES（含 'unknown'）
 */
export function parseConsistencyLines(raw, { maxLines = 5 } = {}) {
    const lines = String(raw ?? '').split('\n').map((l) => l.trim()).filter((l) => l !== '');
    const rows = [];
    for (const line of lines) {
        if (rows.length >= maxLines) break;
        const parts = line.split('|');
        if (parts.length < 3) continue;
        const name = parts[0].trim();
        const second = parts[1].trim();
        // 第 2 段归一化后命中**非 unknown** 的已知类别 → 4 段格式（类别段在场）；
        // 归一成 unknown（老 3 段的描述段 / 模型乱填）→ 按 3 段老格式解析。
        const normSecond = normalizeConsistencyType(second);
        const hasType = normSecond !== 'unknown' && CONSISTENCY_ERROR_TYPES.includes(normSecond);
        // 4 段却归一不到类别：第 2 段是 ASCII 类别样式的拼写错位（下划线/大写变体），
        // 整行丢弃；纯中文第 2 段仍按 3 段老格式处理（证据原句本身可含竖线）。
        const typeToken = /^[A-Za-z][A-Za-z]*(?:[_-][A-Za-z]+)+$/.test(second) || /^[A-Z]{2,}$/.test(second);
        if (!hasType && parts.length >= 4 && typeToken) continue;
        const issue = hasType ? parts[2].trim() : second;
        const evidence = hasType ? parts.slice(3).join('|').trim() : parts.slice(2).join('|').trim();
        if (name === '' || issue === '' || evidence === '') continue;
        rows.push({
            name,
            type: hasType ? normSecond : 'unknown',
            issue,
            evidence,
        });
    }
    return rows;
}
