// lib/outline-approve.js — 细纲批准的**单一实现**（闸门收紧 B）。
//
// 归属说明：这是 io 编排层（读细纲 + 一致性预检 + updateJson 落 approvals），不是纯函数
// 也不是工具面。放中立模块（同 lib/extraction-io.js / lib/ledger-extract.js 先例）是因为
// **三条通道共用这一份**：
//   · 模型工具面（lib/tools/outline-tool.js 的 novel_outline approve，via:'tool'）；
//   · REST 人通道（lib/server-routes/chapters.js 的 POST /projects/:id/chapters/:no/approve，
//     via:'panel'）；
//   · MCP 独立通道（mcp-standalone.js 动态装配同一 outline 工具，经工具面进这里）。
// 若放在工具面，数据面（server-routes）与 MCP 面 import 它会拉进 define-tool.js 的宿主包
// 动态 import——非宿主通道必须零宿主依赖（AGENTS 不变量 1 的 mcp-standalone 例外语义）。
//
// 为什么值得做成「人通道真存在」：批准通道没有人的闸，是大纲漂移无人拦截的第一道缺口
// （真机实证某连载本曾 168/168 全自批）。B 版把「人工批准」落成工具层事实——
// config.requireHumanApprove 开着时模型面 approve / novel_import backfill approve 被拒，
// 面板/REST 是唯一合法入口；没开时人通道同样可用（outlineVia 记 'panel'，看板区分人批/自批）。
// 指纹/熔断清零/对齐/一致性预检/审计全在此一处——抄第二份必在「越书路径/熔断清零口径」上漂移。

import { createHash } from 'node:crypto';
import { updateJson } from './fsio.js';
import { clearBreaker, breakerState } from './circuit-breaker.js';
import { volumeSection, outlineDivergence } from './gate.js';
import { alignCheck } from './outline-align.js';
import { checkOutlineContinuity } from './outline-continuity.js';
import { audit } from './tools/common.js';
import { loglineOutlineCheck, renderLoglineNote } from './logline-align.js';
import { appendOutlineLog } from './outline-log.js';
import { outlineContractCheck, outlineSelfConflicts } from './gate-metrics.js';

/**
 * 批准第 N 章细纲（单一实现，三条通道共用）。
 *
 * @param {object} args
 * @param {object} args.io        fsio（宿主 createFsio / 非宿主 createServerFsio，同语义）
 * @param {object} args.p         pathsFor(book)
 * @param {string} args.book      书目名（进回执/审计）
 * @param {object} args.novel     novel.json 对象（会被就地补 approvals 结构；落盘走 updateJson）
 * @param {number} args.chapter   章号
 * @param {'tool'|'panel'} args.via  批准通道归属——'tool'=模型工具链自批，'panel'=面板/REST 人工。
 *   进 novel.json.approvals.outlineVia，看板「自批占比」按它统计；审计行 outline/approve 同带 via。
 * @returns {object} 回执 { book, action:'approve', chapter, approved:true, via, note? }
 *   （note = 熔断未解除提示 / 大纲漂移警告 / 一致性预检 / 对齐行缺失，可多段拼接；无则省略——
 *    与工具 output.schema 逐字段一致，additionalProperties:false 纪律。）
 */
export async function approveOutline({ io, p, book, novel, chapter, via }) {
    if (via !== 'tool' && via !== 'panel') throw new Error(`approveOutline via 非法：${String(via)}`);
    const rel = p.chapterOutline(chapter);
    const outlineText = await io.readText(rel);
    if (outlineText === null) throw new Error(`第${chapter}章细纲文件不存在：先 save_chapter 再 approve`);
    // 细纲质量门禁复验（approve 关口）：save_chapter 拦过的契约段/自相矛盾，
    // 细纲在 save 之后被手改、或导入 backfill 粗纲直达 approve 时此前无人再验——
    // 批准的是盘上这份文本，判定就必须对这份文本重跑。口径与 save_chapter 同源：
    // strict 缺段/无条目拒批，warn 留痕进 note；必写场景含禁项（自相矛盾）恒拒。
    // 放在 approvals 内存变更之前：拒批不许在调用方对象上留下「已批准」假象。
    let contractNote;
    {
        const contract = outlineContractCheck(outlineText);
        const contractMode = novel.outlineContract === 'strict' ? 'strict' : 'warn';
        if (!contract.present || contract.sceneCount === 0) {
            const reason = !contract.present ? 'no_section' : 'unparsed';
            if (contractMode === 'strict') {
                await audit(io, p, 'outline/rejected_contract', { chapter, reason, at: 'approve' });
                throw new Error(!contract.present
                    ? `本书 outlineContract=strict：细纲必须带「## 本章必写场景」段——每行一条「- 标题：描述」，每场景给足 3–5 个拍。没有这段，容量门禁与场景覆盖率/禁项指标对本章全部失效。补上后重新 save_chapter 再 approve。`
                    : `本书 outlineContract=strict：「本章必写场景」段存在但解析不出条目——每行要写成「- 标题：描述」的列表项，整段散文不算。修好格式后重新 save_chapter 再 approve。`);
            }
            await audit(io, p, 'outline/no_contract_section', { chapter, at: 'approve' });
            contractNote = !contract.present
                ? '细纲没有「## 本章必写场景」段（本书 outlineContract=warn，不拒批但留痕）：容量门禁与场景覆盖率/禁项指标对本章不生效。'
                : '「本章必写场景」段存在但解析不出条目（本书 outlineContract=warn，不拒批但留痕）：每行要「- 标题：描述」列表项，契约指标才生效。';
        }
        const selfConflicts = outlineSelfConflicts(outlineText);
        if (selfConflicts.length > 0) {
            await audit(io, p, 'outline/rejected_selfconflict', {
                chapter, terms: [...new Set(selfConflicts.map((c) => c.term))], at: 'approve',
            });
            throw new Error(
                `第${chapter}章细纲自相矛盾，未批准：必写场景条目里出现了本章禁项——\n`
                + selfConflicts.map((c) => `- 禁项「${c.term}」出现在第${c.sceneNo}个场景「${c.sceneTitle}」的${c.where}：「${c.excerpt}」`).join('\n')
                + '\n改写场景条目绕开禁词，或改「本章禁止偏离项」段，重新 save_chapter 后再 approve。',
            );
        }
    }
    // 防御：旧版 clone 产物或手工编辑过的 novel.json 可能缺 approvals.outline
    novel.approvals = novel.approvals ?? { outline: {} };
    novel.approvals.outline = novel.approvals.outline ?? {};
    novel.approvals.outline[String(chapter)] = true;
    // 熔断解除通道之一：细纲重批＝重新校准设定。⚠️ 校准必须是**真的改了细纲**：
    // 「真的改了」＝与上次 approve 的内容指纹不同（微调几个字的 outline + approve +
    // scene/save 三连，每 3 次驳回刷一次续命，第 91 章 12 驳 6 轮）。没有上次批准记录
    // （首次批准）**同样不算重新校准**——否则「存一版细纲 → 熔断后补一次 approve」就
    // 是一次免费解锁。
    const print = createHash('sha1').update(outlineText, 'utf8').digest('hex');
    novel.approvals.outlinePrints = novel.approvals.outlinePrints ?? {};
    // 批准通道归属——工具链批准 'tool' / 面板人工 'panel'。看板按它统计「自批占比」。
    novel.approvals.outlineVia = novel.approvals.outlineVia ?? {};
    novel.approvals.outlineVia[String(chapter)] = via;
    const prevPrint = novel.approvals.outlinePrints[String(chapter)] ?? null;
    const changed = prevPrint !== null && prevPrint !== print;
    const wasTripped = breakerState(novel, chapter).tripped;
    let note;
    // 0.19.0 大纲一致性：approve 是细纲拿到合法身份的最后关口——同样的重合度警告
    // 在这里再给一次（save_chapter 时模型可能没理会，approve 后就进写章门禁了）。
    let divergenceNote;
    try {
        const bookOutline = await io.readText(p.bookOutline);
        if (bookOutline !== null) {
            const vol = volumeSection(bookOutline, chapter);
            if (vol !== null) {
                const { jaccard, termHitRate } = outlineDivergence(vol, outlineText);
                if (jaccard < 0.15 && termHitRate < 0.02) {
                    await audit(io, p, 'outline/divergence_warned', { chapter, jaccard, termHitRate, at: 'approve' });
                    divergenceNote = `⚠️ 第${chapter}章细纲与全书大纲本卷规划的重合度只有 ${jaccard}（词命中率 ${termHitRate}）——若是有意拐线，请同步 novel_outline save_book 更新大纲；若无意拐线，重写细纲后再批准。`;
                }
            }
        }
    } catch { /* 尽力而为的提醒 */ }
    // 细纲一致性预检（零 token，approve 关口前移）：死亡名册 + 关系线时点推演反查细纲。
    // 命中只报 warning 不拦——细纲是规划不是成稿，拦截语义留给写章内容门禁
    // （同 divergence 警告的口径：关口提醒，改不改是作者的事）。
    let continuityNote;
    try {
        const facts = (await io.readJson(p.facts)) ?? [];
        const relations = (await io.readJson(p.relations)) ?? [];
        const { issues } = checkOutlineContinuity({
            chapter, outline: outlineText, facts, relations,
        });
        if (issues.length > 0) {
            await audit(io, p, 'outline/continuity_warned', { chapter, codes: issues.map((i) => i.code) });
            continuityNote = issues.map((i) => i.message).join('\n');
        }
    } catch { /* 台账读不到不阻断批准（预检是提醒不是门禁） */ }
    // 对齐行强制（approve 关口）：save_chapter 已拦过一道，这里再验一次——
    // 细纲可能在 save 之后被手工改过，approve 是细纲拿合法身份的最后关口。
    let alignNote;
    {
        const alignMode = novel.outlineContract === 'strict' ? 'strict' : 'warn';
        const bookOutline = await io.readText(p.bookOutline);
        const align = alignCheck({ bookOutline, chapter, outline: outlineText });
        if (align.applicable && !align.ok) {
            if (alignMode === 'strict') {
                await audit(io, p, 'outline/rejected_align', { chapter, volume: align.volumeNo, at: 'approve' });
                throw new Error(
                    `本书 outlineContract=strict：细纲缺可用的「对齐」行，未批准——${align.message}`,
                );
            }
            await audit(io, p, 'outline/align_missing', { chapter, volume: align.volumeNo, at: 'approve' });
            alignNote = `⚠️ 对齐行缺失或没对齐到本章所在卷（本书 outlineContract=warn，不拒稿但留痕）：${align.message}`;
        }
    }
    // logline 放大校验（advisory）：一句话立意的锚点在本章细纲里一个字面落点都没有 →
    // 提醒复核是立意变了还是细纲漂移。只报不拦——语义级判定误报高，advisory 的价值
    // 是「提醒人看一眼」，不是替人下结论。
    let loglineNote = '';
    try {
        const lc = loglineOutlineCheck({ logline: novel.logline ?? '', outline: outlineText, synopsis: String(novel.synopsis ?? '') });
        if (lc.applicable && !lc.ok) {
            await audit(io, p, 'outline/logline_drift', { chapter, missing: lc.missing, at: 'approve' });
        }
        loglineNote = renderLoglineNote(lc);
    } catch { /* 提醒是增强项，不阻断批准 */ }
    // 指纹无论如何都更新为本次批准的基线：tripped 下首次 approve 不解锁，
    // 但从这次起「与上次批准是否相同」就有据可查了。
    novel.approvals.outlinePrints[String(chapter)] = print;
    if (changed) {
        if (wasTripped) await audit(io, p, 'breaker/released_via_outline_approve', { chapter });
        clearBreaker(novel, chapter);
    } else if (wasTripped) {
        note = prevPrint === null
            ? `首次批准不构成重新校准——熔断未解除（第${chapter}章仍被拒写）。解除要真的改细纲：save_chapter 提交修改稿后再 approve。`
            : `细纲与上次 approve 时完全相同——熔断未解除（第${chapter}章仍被拒写）。解除要真的改细纲：save_chapter 提交修改稿后再 approve。`;
        await audit(io, p, 'breaker/unchanged_approve', { chapter });
    }
    // novel.json 批准/熔断读→改→写收口 updateJson（不拿快照整份回写）
    await updateJson(io, p.meta, (latest) => {
        if (latest === undefined || latest === null || typeof latest !== 'object') throw new Error(`书目不存在（批准中途被删？）：${p.meta}`);
        latest.approvals = latest.approvals ?? { outline: {} };
        latest.approvals.outline = latest.approvals.outline ?? {};
        latest.approvals.outline[String(chapter)] = true;
        latest.approvals.outlinePrints = latest.approvals.outlinePrints ?? {};
        latest.approvals.outlinePrints[String(chapter)] = print;
        latest.approvals.outlineVia = latest.approvals.outlineVia ?? {};
        latest.approvals.outlineVia[String(chapter)] = via;
        if (changed) clearBreaker(latest, chapter);
        latest.updatedAt = new Date().toISOString();
        return { value: latest };
    });
    // 细纲留痕（lib/outline-log.js 单一纯函数）：批准是事实事件，必落 approve 行。
    // drift 核对对的是该章**最近一条台账基线**（save 行留的旧全文）——save 之后
    // 手改过文件（不经工具的那段）在这里变成机器可见的行级 diff（drift=true + 具体行）。
    // 三通道（工具/REST/MCP）经本单一实现同记。落盘失败降级可见（同 save_chapter 口径）：
    // 批准已生效（approvals 已落盘），台账缺口进 note，不阻断。
    let logNote;
    {
        // ⚠️ 对向**不能**传当前文件（那样 diff 恒空、drift 恒 false，手改留痕全瞎）——
        // 走台账基线（该章最近一条 save 行留的全文）：批准文本 vs 上次留痕不一致
        // =「save 之后被手改过」，这正是这条痕要接住的那段。
        const logEntry = {
            chapter, at: new Date().toISOString(), via,
            kind: 'approve', text: outlineText,
        };
        const logPre = appendOutlineLog((await io.readJson(p.outlineLog).catch(() => null)) ?? null, logEntry);
        try {
            await updateJson(io, p.outlineLog, (cur) => {
                const next = appendOutlineLog(cur ?? null, logEntry);
                return next.recorded ? { value: next.log, result: next.log } : undefined;
            });
        } catch {
            logNote = `⚠️ 细纲留痕写入失败（账本/outline-log.json）：批准已生效，本次只有审计行——台账缺口不影响写作。`;
        }
        const logRow = logPre.log[logPre.log.length - 1];
        if (logRow?.noBaseline === true) {
            logNote = `${logNote ?? ''} 第${chapter}章细纲没有留痕基线（存量书首次批准 / 台账无该章 save 记录）——本次批准事实已落台账，但 approve 行不存全文；要启用「手改对照」，先 save_chapter 重新留一次痕（save 行才存基线全文），之后 approve 才有据可比。`.trim();
        } else if (logRow?.drift === true) {
            const added = (logRow.addedLines ?? []).length;
            const removed = (logRow.removedLines ?? []).length;
            const sample = [
                ...logRow.removedLines.map((l) => `- 删：${l}`),
                ...logRow.addedLines.map((l) => `+ 增：${l}`),
            ].slice(0, 6).join('\n');
            logNote = `${logNote ?? ''} 第${chapter}章细纲在「上次留痕」与「本次批准」之间有手改（增 ${logRow.addedTotal ?? added} 行 / 删 ${logRow.removedTotal ?? removed} 行${(logRow.truncated === true) ? '（清单截断）' : ''}）——批准的是**改后文本**，门禁按它生效；如需回看改前样子：novel_outline outline_log 第${chapter}章的上一行带旧全文。${sample ? `\n${sample}` : ''}`.trim();
        }
    }
    await audit(io, p, 'outline/approve', { chapter, changed, via });
    // alignNote 一并进回执（原内联实现只算了没用上——warn 档对齐缺失用户根本看不见）
    const merged = [note, contractNote, divergenceNote, continuityNote, alignNote, loglineNote, logNote].filter((s) => typeof s === 'string' && s !== '').join('\n') || undefined;
    return { book, action: 'approve', chapter, approved: true, via, ...(merged !== undefined ? { note: merged } : {}) };
}
