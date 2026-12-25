// lib/tools/guardrail.js — 护栏自动派生的 io 编排（工具面，非纯函数）。
//
// 派生逻辑全在 lib/guardrail-seed.js（纯函数可直测）；本文件只做两件事：
//   ① 读源（大纲 / 世界书 / 人物卡 / 现有台账，全走 ctx.fs 收口）；
//   ② 按「只补不覆盖」合并落盘（阶梯 / 弧线 / 承诺书条款段）+ 审计留痕。
//
// 两个消费面（共享本函数，单一实现）：
//   · 首次写章自动挂载（lib/chapter-commit.js）：写第 1 章时若护栏全缺，静默派生——
//     源文件此刻已齐（init 只写 novel.json，大纲/世界书/人物卡在九阶段里先落），
//     作者删改派生结果、不手排；
//   · 显式重跑（novel_project guardrail_seed）：补登 / 源更新后重派生（仍只补不覆盖）。
//
// 幂等语义：已有同线名阶梯 / 同 (人物,维度) 弧线 / 同条款行 → 不重写；派生结果全被作者
// 删光了也尊重删除（notes 说明「已删，不重补」由调用方决定，这里不重补——只补空缺）。

import {
    seedLadderFromOutline, seedLadderFromWorldbook, seedPromiseTermLines,
    seedArcBaselines, seedNonNumericLadder, mergeSeedLadders, mergeSeedArcRows, mergeSeedTermLines,
} from '../guardrail-seed.js';
import { nextSuffixedId } from '../versioning.js';
import { audit } from './common.js';

/**
 * 读源 + 派生 + 合并落盘（缺源静默跳过、坏源按空）。
 * @returns {{ seeded:{ladders:boolean, arcs:boolean, terms:boolean}, notes:string[], added:{ladders:string[], arcs:string[], terms:string[]} }}
 */
export async function seedGuardrails({ io, p, novel }) {
    const notes = [];
    const ts = new Date().toISOString();

    // ── 源读取（读不到＝没建，按空；读坏＝静默跳过，派生面不阻断）──
    const outline = await io.readText(p.bookOutline).catch(() => null);
    const worldbook = await io.readJson(p.worldbook).catch(() => null);
    const cast = Array.isArray(novel?.cast) ? novel.cast : [];
    const cards = {};
    for (const name of cast) {
        const text = await io.readText(p.character(name)).catch(() => null);
        if (text !== null) cards[name] = text;
    }

    // ── 阶梯（大纲卷节点 + 世界书章号兑现点 + **非数值主弧** → 规划线；只补缺失线名）──
    let seededLadders = false;
    let addedLadders = [];
    if (outline !== null || worldbook !== null) {
        const fromOutline = seedLadderFromOutline(outline ?? '');
        const fromWb = seedLadderFromWorldbook(worldbook);
        // #2 非数值主弧：大纲自报的「从X到Y」关系/立场/认知线——数值阶梯反例的直接补救面
        // （数值阶梯装得最全的那本塌得也最深，因为它没有一条非数值的钟）。
        const fromNonNum = seedNonNumericLadder(outline ?? '');
        notes.push(...fromOutline.notes, ...fromWb.notes, ...fromNonNum.notes);
        const existing = await io.readJson(p.ladders).catch(() => []) ?? [];
        const seedLines = [...fromOutline.lines, ...fromWb.lines, ...fromNonNum.lines];
        if (seedLines.length > 0) {
            const merged = mergeSeedLadders(existing, seedLines);
            if (merged.added.length > 0) {
                // 线 id 走 nextSuffixedId（同 ladder_add 单一入口，gap 安全）；旧行 id 不动。
                // 顺序填充（不能用 map）：map 里 nextSuffixedId 读的是**原数组**，新行此刻
                // 还没填 id，于是每条都算出同一个 L4（真实台账 L4×5 实证）。改成逐条写回、
                // 前一条的 id 对后一条可见，才真正递增。
                const prevIds = existing.map((l) => l?.id).filter((x) => typeof x === 'string');
                const known = [...prevIds];
                for (let i = existing.length; i < merged.lines.length; i += 1) {
                    const id = nextSuffixedId(known, 'L');
                    merged.lines[i] = { ...merged.lines[i], id };
                    known.push(id);
                }
                await io.writeJson(p.ladders, merged.lines);
                await audit(io, p, 'guardrail/seed_ladders', { added: merged.added, kept: merged.kept });
                seededLadders = true;
                addedLadders = merged.added;
            } else if (seedLines.length > 0) {
                notes.push(`阶梯线已存在（${merged.kept.length} 条）——不重补：${merged.kept.slice(0, 4).join('、')}${merged.kept.length > 4 ? '…' : ''}`);
            }
        }
    } else {
        notes.push('大纲与世界书都还没有——阶梯待源齐后自动派生（写下一章时重试）');
    }

    // ── 弧线基线（人物卡实力行 → 开书基准读数；只补缺失 (人物,维度)）──
    let seededArcs = false;
    let addedArcs = [];
    if (Object.keys(cards).length > 0) {
        const { rows, notes: arcNotes } = seedArcBaselines(cast, cards, 1, ts);
        notes.push(...arcNotes);
        if (rows.length > 0) {
            const existing = await io.readJson(p.arcs).catch(() => []) ?? [];
            const merged = mergeSeedArcRows(existing, rows);
            if (merged.added.length > 0) {
                await io.writeJson(p.arcs, merged.rows);
                await audit(io, p, 'guardrail/seed_arcs', { added: merged.added });
                seededArcs = true;
                addedArcs = merged.added;
            } else {
                notes.push('弧线基线已存在——不重补');
            }
        }
    }

    // ── 可核验条款（世界书常驻设定词 → 承诺书条款段；只补段内缺失行）──
    // 承诺书 live 文件是 contentGate ⑩ 与承诺债的判据源——不变量 6 要求读时版本守卫
    //（readTextWithVersion + writeTextAtVersion），不许 auto（stat 完立刻写，守卫窗口
    // 毫秒级）：并发写承诺书时，这里的合并稿会把别人的改动静默覆盖。
    let seededTerms = false;
    let addedTerms = [];
    if (worldbook !== null) {
        const { lines: termLines, notes: termNotes } = seedPromiseTermLines(worldbook);
        notes.push(...termNotes);
        if (termLines.length > 0) {
            const currentMd = await io.readTextWithVersion(p.promise).catch(() => null);
            const merged = mergeSeedTermLines(currentMd?.text ?? '', termLines);
            if (merged.added.length > 0) {
                await io.writeTextAtVersion(p.promise, merged.md, currentMd?.version);
                await audit(io, p, 'guardrail/seed_terms', { added: merged.added, sectionExisted: merged.sectionExisted });
                seededTerms = true;
                addedTerms = merged.added;
            } else {
                notes.push('可核验条款段已含派生词——不重补');
            }
        }
    }

    return {
        seeded: { ladders: seededLadders, arcs: seededArcs, terms: seededTerms },
        added: { ladders: addedLadders, arcs: addedArcs, terms: addedTerms },
        notes,
    };
}
