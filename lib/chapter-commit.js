// lib/chapter-commit.js — 章节提交链（一次「把稿子变成正式章节」的全部硬约束）。
//
// 为什么单独一层：这条链现在有**三个入口**——
//   ① 模型/用户在聊天里调 novel_write_chapter（一次一章）；
//   ② D2 并发批量起草（并发生成裸稿 → **逐章串行提交**）；
//   ③ 面板「💾 保存」（REST POST /projects/:id/chapters/:no，stageGate:false）。
// 三者必须走**同一套内容级门禁**，否则批量起草/面板就成了绕过机审/内容门禁/账本冲突的后门。
// ③ 唯一多出来的豁免是**流程门禁**（该章细纲是否已批准）——那是管模型的，不该拦人改自己的稿子。
//
// 顺序是有讲究的（每一处移动都对应一个真 bug）：
//   阶段门禁 → 细纲存在性 → 熔断 → 机审(确定性指标) → 账本冲突 → **内容门禁(硬伤)**
//   → 细纲契约指标(写偏) → 版本落盘 → 索引/账本/审计
// 内容门禁必须**先于**契约指标：否则「隐藏人物泄露」永远轮不到触发（写偏的禁项先抛了）。
//
// 任何一环不过就是 throw；驳回路径一律先合入增量再抛——熔断计数只活在内存里就永远数不满。

import { createHash } from 'node:crypto';
import { chapterRecord, chapterRelPath } from './store.js';
import { nextVersion } from './versioning.js';
import { gateChapterWrite, advanceStage } from './gate.js';
import { matchWorldEntries, declaredCoverageTerms } from './contextpack.js';
import { bannedTermsOf, dashEndingNote } from './gate-metrics.js';
import { applyFactUpdates, assertLedgerChapter, validateFactEvidence, normEvidence } from './ledger.js';
import { canonLockConflicts, canonLocksStrict } from './canon-locks.js';
import { applyCognitionUpdates } from './cognition.js';
import { scanAiFlavor, scanNoaiPhrases } from './noai.js';
import { crossChapterFlavor } from './noai-cross.js';
import { sessionFatigue } from './health.js';
import {
    computeAudit, auditVerdict, paragraphCharProfile, chapterCharTarget,
    nonDraftFloorChars, nonDraftRejection,
} from './audit.js';
import { contentGate, detectLedgerSuspects } from './content-gate.js';
import { CONSISTENCY_SYSTEM, buildConsistencyPrompt, parseConsistencyLines } from './consistency-review.js';
import { recordConsistencyChapter } from './consistency-metrics.js';
import { parsePromiseTerms, promiseDebtItems, parseSignatureActions } from './promise-terms.js';
import { signatureActionDebtItems, xrayDebtItems } from './xray.js';
import { ledgerFlavorDebtItems } from './ledger-flavor.js';
import { dialogueStiffDebtItems } from './dialogue-texture.js';
import { writingRulesRiskDebtItems } from './writing-rules.js';
import { rewriteGuard } from './rewrite-guard.js';
import { diagnoseArcStall } from './arcs.js';
import { normalizeQuotes } from './punctuation.js';
import { contractFor } from './scene-contract.js';
import { povOf, povCoverageExempt } from './pov.js';
import { protagonistNameOf } from './voice.js';
import { computeGateMetrics } from './gate-metrics.js';
import { breakerState, recordRejection, recordSuccess } from './circuit-breaker.js';
import { rollbackAdvice, renderRollbackAdvice } from './rollback-advice.js';
import { writeCommitIntent, safeClearCommitIntent, recoverCommitJournal, releaseCommitIntent } from './commit-journal.js';
import { createBackup } from './backup-io.js';
import { audit, readBasisRecord } from './tools/common.js';
import { updateJson, isVersionConflict } from './fsio.js';
import { indexChapters, fireVecBackfill } from './index-store.js';
import { embedConfigFromSearch } from './engine-http.js';
import { autoAnnotateChapter } from './engine-tasks.js';
import { computeBasis, diffBasis, sameBasisDigest, SOURCE_LABELS, sha256 } from './basis.js';
import { analyzePacing } from './pacing.js';
import { makeDebt, worstLevelOf, accumulateDebt } from './quality-debt.js';
import { hardDebtGate } from './hard-debt-gate.js';
import {
    normalizeVoiceStored, isEmptyVoice, voiceConsistency, capIssueWarnings, missingVoiceCards,
} from './voice.js';
import { measureStyleMetrics, styleGateIssues, classifySceneBand } from './style.js';
import { oneSentenceParagraphProfile, ONE_SENTENCE_PARA_RATIO } from './noai.js';
import { chapterSourceRefs } from './impact-io.js';
import { detectOutlineOverlap } from './outline-overlap.js';
import { tryReanchorChapterAnnotations } from './annotation-io.js';
import { seedGuardrails } from './tools/guardrail.js';
import { GATE_PIPELINE, setStepRuns } from './gate-pipeline.js';
import { applyWaivers, waiversOf } from './waivers.js';
import { progressOf, unarchiveChapter, liveChapterKeys, liveChaptersOf } from './rollback-tx.js';
import { strategyGateDecision, beatStats, volumeAt, BEAT_TYPES } from './strategy.js';
import { loadStrategy } from './strategy-io.js';

/**
 * 提交路径的落盘收口（外部审计 高危③）。
 *
 * 为什么不用 saveBook：批量起草从计划到 N 章提交可达几十分钟，期间 novel.json 会被
 * 面板（改名/提案应用走 updateJson）与其它章的驳回计数并发更新——拿启动时快照整体
 * 回写会把那些更新**整份抹掉**（熔断计数清零、提案索引回退成幽灵提案）。
 * 这里改成 updateJson 版本重放：在**最新**文档上只合入本次提交的三类增量：
 *   · gateFailures 的本章两条键——**计数键走增量合入**（快照值 - prevCount = 本次
 *     递增，加到 latest 现值上），别章的计数与并发期间同章的递增都原样保留；
 *     `:last` 是纯信息键，按快照值覆盖即可；成功路径两键均删（recordSuccess 已从
 *     快照删键 → 走 delete 分支 → 计数归零语义不变）；
 *   · chapters[n]——仅当本次真的改写了该章记录（成功落盘）时合入；
 *   · stage——advanceStage「只前进」语义在最新文档上重放。
 * @param prevRecord 提交开始时的 chapters[n] 引用（身份比较判断本次是否改写了该章）
 * @param prevCount  提交开始时的本章熔断计数（增量合入的基线）
 */
async function saveBookMerged(io, p, novel, n, prevRecord, prevCount) {
    await updateJson(io, p.meta, (latest) => {
        if (latest === undefined) throw new GateRejectionError(`书目不存在（提交中途被删？）：${p.meta}`);
        const gf = { ...(latest.gateFailures ?? {}) };
        const countKey = String(n);
        const lastKey = `${n}:last`;
        const srcGf = novel.gateFailures;
        if (srcGf !== undefined && srcGf !== null && countKey in srcGf) {
            const delta = (Number(srcGf[countKey]) || 0) - prevCount;
            gf[countKey] = Math.max(0, (Number(gf[countKey]) || 0) + delta);
        } else {
            delete gf[countKey];
        }
        if (srcGf !== undefined && srcGf !== null && lastKey in srcGf) gf[lastKey] = srcGf[lastKey];
        else delete gf[lastKey];
        latest.gateFailures = gf;
        const cur = novel.chapters?.[String(n)];
        if (cur !== undefined && cur !== prevRecord) {
            latest.chapters = { ...(latest.chapters ?? {}), [String(n)]: cur };
            // 回退收敛（见 commitChapter 内 unarchiveChapter 注释）：在**最新**文档上再做一次——
            // 内存快照与落盘之间可能有并发改动，归档集以落盘版为准。
            unarchiveChapter(latest, n);
            // 阶段推进与落盘绑定：驳回路径绝不推 stage（E2 回归验证——被驳的章把
            // topic 推成了 writing）。advanceStage「只前进」，在最新文档上重放幂等。
            advanceStage(latest, 'writing');
        }
        // 跨章节奏状态（②）：按章号覆盖本章那一条（不可变记录，无计数算术）。
        // 驳回路径上 novel.pacing.chapters[n] 还没写（它只在成功落盘后写），所以这里
        // 不会把被驳的章算进冷却——被驳的稿不该消耗节奏额度。
        const paceRec = novel.pacing?.chapters?.[String(n)];
        if (paceRec !== undefined && paceRec !== null) {
            latest.pacing = { ...(latest.pacing ?? {}) };
            latest.pacing.chapters = { ...(latest.pacing?.chapters ?? {}), [String(n)]: paceRec };
        }
        // 质量债（⑦）：按章号覆盖本章那一条（不可变条目，无计数算术）。
        // 驳回路径上 novel.quality.debts[n] 还没写（它只在成功落盘后写），所以
        // 被驳的稿不欠债——它压根没进书。
        const debtItems = novel.quality?.debts?.[String(n)];
        if (Array.isArray(debtItems)) {
            latest.quality = { ...(latest.quality ?? {}), debts: accumulateDebt(latest.quality?.debts, n, debtItems) };
        }
        latest.updatedAt = new Date().toISOString();
        return { value: latest, result: latest };
    });
}

/**
 * 提交链上「门禁拒绝」类错误的识别（REST 面按它区分 409 与 500）。
 * 单一真相：门禁类 throw 一律用 GateRejectionError（带 code 标记），文案随便改——
 * 此前按**文案开头**识别（GATE_REJECT_RE），改文案就静默劣化成 500（面板把内容问题
 * 显示成服务故障）；体检轮把它改成显式标记，回归钉在 logic.test.mjs「门禁拒绝分类认 code」。
 * 正则只作历史兜底：兜住 1.0.3 前已构造好的错误对象与插件外的同名前缀抛点；
 * 确认无外部抛点后可整体删除（server-api.test.mjs 的 409 用例是删除前的护栏）。
 */
export class GateRejectionError extends Error {
    constructor(message) {
        super(message);
        this.name = 'GateRejectionError';
        this.code = 'GATE_REJECT';
    }
}
// 拒稿文案的单一事实源：本文件各 throw 点的 message 前缀都从这里来，
// 外部（batch-draft 的可修复性判断等）按它对账——改文案只改这里。
export const GATE_REJECT_RE = /^(阶段门禁未通过|书目不存在|第\d+章细纲文件缺失|熔断：|机审未通过|账本冲突|内容门禁未通过|canon 锁定冲突|细纲禁项被违反|硬债未结清)/;
export function isGateRejection(error) {
    return error?.code === 'GATE_REJECT' || GATE_REJECT_RE.test(String(error?.message ?? error ?? ''));
}

/**
 * E15「同回合重发锚定」的净增阈值（字）：上一次被驳稿与本次被驳稿的字数差低于它，
 * 判定为「同回合逐段修补已经不长个儿」，驳回文案追加换回合硬指引。
 * 标定（40 章监控日志）：第 27 章 8 发 1613→1906（累计仅 +293）、两发 1982 同文
 * （+0）、旧案十次才挪 1905 末次只 +20——停滞态的逐次净增都在百字内；而有效的推进
 * 例（1609→1840→2095，+230/+255）明显高于本阈值，不会被误报成锚定。
 */
export const E15_ANCHOR_MIN_DELTA = 100;

/**
 * force 放行指引（**按通道分岔**）。
 *
 * 为什么分岔：模型工具面**没有 force 入参**（闸门收紧 A：放行硬门禁是用户主权动作，
 * 走面板/REST「仍要保存」）。此前四处驳回文案一律写「确要强行写入用 force:true」——
 * 模型照着提示传参只会撞参数校验，拿不到那条出路（死指令），且模型面恒 force:false，
 * 文案承诺的路径在本通道根本不存在。
 * 现在按「本通道有没有放行权限」出文案：有（批量通道 force / 面板 REST force）保持原句；
 * 无（模型工具面）指回作者面板，并说清放行会留痕（审计 + hard 债）。
 *
 * @param forceAvailable 本通道是否有 force 权限（默认 true = 旧行为）
 * @param verb  动词（写入 / 保留 / 强写 / 跳过）
 * @param suffix 留痕说明
 */
export function forceHint(forceAvailable = true, verb = '写入', suffix = '将记入审计') {
    if (forceAvailable) return `确要强行${verb}用 force:true，${suffix}`;
    return `本通道无放行权限（模型面不放行硬门禁）——请改正文/细纲后重写；`
        + `确需放行由作者在锻炉面板「仍要保存」（放行${suffix}）`;
}

/**
 * 提交链的**判定段**（①→⑤.6）：阶段门禁 → 细纲存在性 → 熔断 → 机审(确定性指标)
 * → 账本冲突 → 内容门禁(硬伤) → 细纲契约指标(写偏)。任何一环不过就是「先合入驳回
 * 计数再抛」——熔断计数只活在内存里就永远数不满。
 *
 * 为什么单独导出：面板的人工保存（REST POST /chapters/:no）必须共用**同一套判定**。
 * 那条路自己负责版本落盘（版本号要在 updateJson 的冲突重放里算，两个面板同时存
 * 同一章不能撞车），但「什么算不合格」绝不允许有两份实现——按本项目的老规矩，
 * 抄出来的那份一定在保护条款上漂移。判定段只此一份。
 *
 * @param config     插件配置（minChapterChars / maxChapterChars / repetitionWindow）
 * @param stageGate  false = 跳过**流程**门禁（细纲必须已批准 + 细纲文件存在），
 *                   内容级判定（机审/账本/内容门禁/禁项/熔断）一条不让。
 *                   只给面板人工保存用——人改自己的稿子不该被「先写细纲」拦住；
 *                   模型面与批量起草恒为 true（默认值），旁路不向它们开放。
 * @returns 判定段的全部中间产物（content=引号规范化后的正文（落盘以此为准）/
 *   quoteConverted=直角引号转换数/gate/outline/terms/auditResult/verdict/facts/
 *   nextFacts/added/cgate/gmetrics/softWarnings/prevRecord/prevCount/pacing），
 *   交给写段消费。
 */
export async function runChapterGates({
    config, io, p, book, novel, n, content,
    castNames = [], updates = [], evidences = [], cognitions = [], force = false, committedBy = 'agent', stageGate = true,
    skipBreaker = false, basisDigest = null, engine = null, beat = null,
    // 本通道有没有放行权限（只影响**驳回文案**指不指得着一条真出路；闸门判定不看它）：
    // 模型工具面恒 false（那边没有 force 入参），批量/面板通道默认 true。
    forceAvailable = true,
}) {
    // ── 前置装配（非判据，不进管道）──────────────────────────────────────────────
    // ⓪ 引号规范（GB/T 15834—2011，代码强制）：直角引号「」『』落盘前一律转成
    // 国标弯引号“”‘’——三个入口（写章工具/批量起草/面板人工保存）都过这里，判定
    // 与落盘从此只见弯引号。转换幂等、零信息损失，杜绝而不熔断；计数进 softWarnings
    // 与返回值（quoteConverted），转换不许静默。真实入参不改写，只改本地绑定。
    const quoteNorm = normalizeQuotes(content);
    content = quoteNorm.text;

    // ① 阶段门禁（代码强制）
    const gate = stageGate
        ? gateChapterWrite(novel, n, { force, forceAvailable })
        : { ok: true, forced: force === true, reason: '人工保存：跳过流程门禁（细纲批准），内容级门禁照跑', rules: [] };
    if (!gate.ok) throw new GateRejectionError(gate.reason);

    // ② 细纲存在性（批准了但文件被删也算异常；人工保存没有细纲这一说）
    const outline = await io.readText(p.chapterOutline(n));
    if (outline === null && !gate.forced && stageGate) {
        throw new GateRejectionError(`第${n}章细纲文件缺失（novel.json 标记已批准但文件不在）——请重新 save_chapter`);
    }

    // ②.5 细纲内容指纹（批准挂内容，不挂章号）：approvals.outline[n] 是个按章号存的布尔——
    // 人批了 A 纲之后模型 save_chapter 换成 B 纲，旧实现照样放行（批准标记指向的已经不是
    // 盘上这份细纲）。批准时写入的 outlinePrints[n]（sha1）在这里与**当前细纲文件**比对，
    // 不符 = 未批准，须重批。没有指纹记录的旧批准（outlinePrints 引入前的存量书）不追溯
    // 作废——但 save_chapter 落入不同文本时会清掉批准位，换纲路径从此关死。
    if (stageGate && gate.ok && !gate.forced && outline !== null) {
        const printTable = novel.approvals?.outlinePrints;
        const approvedPrint = printTable?.[String(n)];
        if (typeof approvedPrint !== 'string' && printTable && typeof printTable === 'object') {
            // 本书已经启用内容指纹（approve 写过任意一章的 print），这一章却只有批准位没有指纹：
            // 旧批准无从证明「批的是当前盘上这份细纲」——fail-closed，要求重新批准。
            throw new GateRejectionError(
                `阶段门禁未通过：第${n}章的批准没有内容指纹（旧版批准记录）——无法确认批准的就是当前细纲。`
                + `请重新批准：${forceAvailable
                    ? 'novel_outline approve（模型面缺省可自批，requireHumanApprove 开着时走面板/REST 人工通道）。'
                    : '由作者在锻炉面板「批准细纲」（或 REST POST /projects/<书>/chapters/<章>/approve）。'}`,
            );
        }
        if (typeof approvedPrint === 'string') {
            const currentPrint = createHash('sha1').update(outline, 'utf8').digest('hex');
            if (currentPrint !== approvedPrint) {
                throw new GateRejectionError(
                    `阶段门禁未通过：第${n}章批准的是另一份细纲（批准指纹与当前细纲文件不符）——细纲在批准后被改过（save_chapter 换纲或文件被直接改动）。`
                    + `重新 save_chapter 确认当前细纲无误后再批准：${forceAvailable
                        ? 'novel_outline approve（模型面缺省可自批，requireHumanApprove 开着时走面板/REST 人工通道）。'
                        : '由作者在锻炉面板「批准细纲」（或 REST POST /projects/<书>/chapters/<章>/approve）。'}`,
                );
            }
        }
    }

    // ①.5 熔断（E2）：同一章连续被驳回 ≥3 次，说明问题多半不在文字而在设定——
    // 此时拒绝再写，逼回去改细纲/场景契约，而不是硬压着改写。
    // 熔断独立于 force：force 只 override 内容判定（细纲门禁/内容门禁/细纲禁项），
    // 不放开熔断——否则「连续驳回→硬压改写」的死循环会在 force 下一模一样重演。
    // 解锁通道只有两条，且已在各自工具里调 clearBreaker 清零：
    //   · novel_outline save_chapter 后 approve（细纲重批）
    //   · novel_scene save（场景契约更新）
    // skipBreaker（人工保存通道，rest/chapter_save 面板路径专用）：熔断是给**模型执笔
    // 流程**的闸——防「无意识循环硬压」，而面板保存是人有意识的编辑行为；其解锁条件
    // （聊天里 approve 细纲）对人工编辑不可达也无意义（面板本就不要求细纲批准），
    // force 又顶不开熔断——不豁免的话连点 3 次保存就被锁死且无自救路径。豁免面：
    // 不推进计数（四处 recordRejection：机审 / 账本冲突 / 内容门禁 / 细纲禁项）、不受 tripped 拦截；
    // 模型/批量路径默认 false 行为一字不变；审计行照记（write_chapter/rejected by:user，痕迹不丢）。
    const br = skipBreaker ? { tripped: false, count: 0, reason: '' } : breakerState(novel, n);
    if (br.tripped) {
        // 定向回退：拒因码/detail 已在 gateFailures[n:last]，把「改哪条、影响哪几章」
        // 拼进回执。异常路径才读这两份文档，正常写章链零额外 IO。
        let adviceText = '';
        try {
            const [bookOutline, chapterOutline] = await Promise.all([
                io.readText(p.bookOutline), io.readText(p.chapterOutline(n)),
            ]);
            adviceText = '\n\n' + renderRollbackAdvice(rollbackAdvice({
                novel, chapter: n, bookOutline: bookOutline ?? '', chapterOutline: chapterOutline ?? '',
            }));
        } catch { /* 建议是增强项，读不到就退回原提示，不阻断熔断 */ }
        await audit(io, p, 'write_chapter/breaker_tripped', { chapter: n, count: br.count });
        throw new GateRejectionError(br.reason + adviceText);
    }

    // ①.8 硬债分通道结算关（三轮圆桌裁决）：机器/批量通道有未结 hard 债 → deterministic block；
    // 人工保存通道只提示（复核清单 + force 历史进回执），作者 force 永不锁死。
    // 闸只认 novel.quality.debts 的**存量**硬债——不看本次 force（那是即将记下的债），
    // 否则第一次 force 就会把自己拦死，违背「block 必须可复核可恢复」。
    const hardGate = hardDebtGate({ novel, committedBy });
    if (hardGate.blocked) {
        await audit(io, p, 'write_chapter/hard_debt_blocked', { chapter: n, count: hardGate.count, chapters: hardGate.chapters, by: committedBy });
        throw new GateRejectionError(hardGate.reason);
    }

    // ①.9 战略蓝图门禁（长线战略层）：新书开写前须有完整已批准蓝图。
    // mode 由 config.strategyGate 决定（宿主默认 block；直传配置 undefined 按 off，
    // 与 requireHuman* 同处置——测试/MCP 不误伤，MCP 经环境变量 opt-in）。
    // block 只拦还没写过正文的新书，
    // 存量书降级 warn+major 债；面板人工保存（stageGate=false）整段豁免。
    // 判定单一实现在 lib/strategy.js，这里只做 io 装配与文案。
    const strategyMode = ['block', 'warn', 'off'].includes(config.strategyGate) ? config.strategyGate : 'off';
    const strategyNotes = [];
    let strategyBp = null;
    if (stageGate && strategyMode !== 'off') {
        const laddersForStrategy = (await io.readJson(p.ladders).catch(() => [])) ?? [];
        const loaded = await loadStrategy(io, p, { ladders: laddersForStrategy });
        strategyBp = loaded.bp;
        // 回退后的归档章是旧线：统计/节奏/复习检查只认现行线（liveChapterKeys/progressOf 口径）
        const liveChapters = liveChaptersOf(novel);
        const writtenCount = Object.keys(liveChapters).length;
        const decision = strategyGateDecision({
            mode: strategyMode, writtenCount, bp: loaded.bp, check: loaded.check, force,
        });
        if (decision.action === 'block') {
            await audit(io, p, 'write_chapter/strategy_blocked', { chapter: n, reasons: decision.reasons });
            throw new GateRejectionError(
                `战略蓝图门禁未通过，未保存：${decision.reasons.join('；')}。`
                + '先 novel_outline strategy_save 存蓝图（卷表从第1章连续排到预计总章数、弧线终点、节奏参数），'
                + 'strategy_check 查缺口，批准后（requireHumanProject 开着时作者在面板批准）再写正文。'
                + '确要快速开书：面板设置「战略蓝图门禁」改 warn/off。');
        }
        if (decision.action === 'forced') {
            strategyNotes.push({
                code: 'strategy-forced',
                message: `无完整已批准战略蓝图被 force 放行（${decision.reasons.join('；')}）——战略层被人为绕过，回头补蓝图并批准`,
            });
        } else if (decision.action === 'warn') {
            strategyNotes.push({
                code: 'strategy-gap',
                message: `战略蓝图缺口：${decision.reasons.join('；')}——长线没有战略锚，写偏了没人报。novel_outline strategy_save/check 补齐并批准`,
            });
        }
        // 节奏/卷超支/复盘超期债（蓝图已批准才判——草稿参数不算数，不拿未生效的尺子量人）
        if (strategyBp?.status === 'approved') {
            if (beat !== null && BEAT_TYPES.includes(beat)) {
                const stats = beatStats(liveChapters, n, beat);
                if (Number.isInteger(strategyBp.rhythm?.maxFlatRun) && stats.flatRun > strategyBp.rhythm.maxFlatRun) {
                    strategyNotes.push({
                        code: 'climax-gap',
                        message: `连续 ${stats.flatRun} 章未申报「高潮」，超蓝图节奏上限 ${strategyBp.rhythm.maxFlatRun} 章——节奏在塌，本章或下一章安排小高潮（beat 申报要如实）`,
                    });
                }
            }
            if (Number.isInteger(strategyBp.totalChapters) && n > strategyBp.totalChapters) {
                strategyNotes.push({
                    code: 'volume-overrun',
                    message: `第${n}章已超预计总章数 ${strategyBp.totalChapters}——盘子与实际脱钩，strategy_review 复盘后改蓝图扩盘或收尾`,
                });
            } else {
                const vol = volumeAt(strategyBp, n);
                const prevVol = strategyBp.volumes.filter((v) => Number.isInteger(v.to) && v.to < n)
                    .sort((a, b) => b.to - a.to)[0];
                if (vol !== null && prevVol && n === vol.from) {
                    const climaxNearEnd = [prevVol.to - 2, prevVol.to - 1, prevVol.to]
                        .some((k) => liveChapters[String(k)]?.beat === '高潮');
                    const declaredNearEnd = [prevVol.to - 2, prevVol.to - 1, prevVol.to]
                        .some((k) => BEAT_TYPES.includes(liveChapters[String(k)]?.beat));
                    if (declaredNearEnd && !climaxNearEnd) {
                        strategyNotes.push({
                            code: 'volume-overrun',
                            message: `卷「${prevVol.name}」已收卷，但卷末三章无「高潮」申报——卷末高潮锚点「${prevVol.climax}」可能未兑现，复盘核对`,
                        });
                    }
                }
            }
            const maxWritten = progressOf(novel);
            if (maxWritten - (strategyBp.lastReviewChapter ?? 0) > 30 && liveChapters[String(n)] === undefined) {
                strategyNotes.push({
                    code: 'strategy-review-overdue',
                    message: `距上次战略复盘已 ${maxWritten - (strategyBp.lastReviewChapter ?? 0)} 章（上限 30）——novel_outline strategy_review 做计划 vs 实际对账，偏差别滚到下一卷`,
                });
            }
        }
    }

    const prevRecord = novel.chapters?.[String(n)];
    const prevCount = Number(novel.gateFailures?.[String(n)] ?? 0) || 0; // 增量合入基线（跟进项③）

    // ③ 覆盖率要素与重复检测基线
    const entries = (await io.readJson(p.worldbook)) ?? [];
    const worldEntries = matchWorldEntries(entries, [outline ?? '', castNames.join('、')]);
    // 覆盖率要素收敛：只算细纲真正声明的（cast + 细纲里出现过的世界书关键词），
    // 否则一条世界书的几十个泛词会全变成「未出现」噪声。
    // （E2）：契约禁项不进要素表（禁项禁止出现 vs 要素表要求出现，契约优先）；
    // （E4）：cast 全名传给机审——人物名缺失判定放宽为全名或去姓短称。
    // 要素表本体挪到契约读完之后算——它要按**本章视角**豁免（见下面 ④ 之前的视角豁免）。

    const window = Number.isInteger(config.repetitionWindow) && config.repetitionWindow >= 1 ? config.repetitionWindow : 10;
    // 跨章频次判据（⑥）要看更长的一段历史：noai 的八维全是「本章内」判据，
    // 「同一动作全书 ≤8 次」「重复桥段全书 ≤2 次」这类**跨章**病它一条都看不见。
    // 这里多读一段历史（默认 20 章）喂给跨章判据；**机审的重复检测口径不变**
    // （仍只看最近 window 章）——别把两条判据的口径混成一条。
    const crossWindow = Number.isInteger(config.noaiCrossWindow) && config.noaiCrossWindow >= 1 ? config.noaiCrossWindow : 20;
    const readWindow = Math.max(window, crossWindow);
    const chapterKeys = liveChapterKeys(novel).filter((k) => k < n).sort((a, b) => b - a).slice(0, readWindow);
    const history = [];
    for (const k of chapterKeys) {
        // 路径收口（跟进项①）：越书路径按缺章跳过，不把污染路径交给 readText。
        const rel = chapterRelPath(novel.chapters[String(k)], book);
        if (rel === null) continue;
        const text = await io.readText(rel);
        if (text !== null) history.push({ chapter: k, content: text });
    }
    // 机审口径一字不变：只看**最近 window 章**（按章号取前 window 个，与旧实现同序同集）。
    const auditKeys = new Set(chapterKeys.slice(0, window));
    const previous = history.filter((h) => auditKeys.has(h.chapter));

    // ③.5 已知称谓证据（T4a）：覆盖率判定里，「全名不在正文」的人可能是被刻意不用全名
    // 称呼的（人物卡标题写「陈定山（老陈）」、语言基因卡写「从不叫别人全名」，正文通篇
    // 只有「老陈」）。证据取自人物卡正文 + 语言基因卡，只在**该名字确实没出现在正文里**
    // 时才去读（命中全名的章一次 io 都不多花）；读不到一律降级为空证据，绝不阻断提交链。
    const aliasProbe = castNames.filter((nm) => typeof nm === 'string' && nm !== '' && !content.includes(nm));
    const castAliasSources = {};
    if (aliasProbe.length > 0) {
        for (const nm of aliasProbe) {
            try {
                const card = await io.readText(p.character(nm));
                if (card !== null && card !== undefined) castAliasSources[nm] = [card];
            } catch { /* 卡读不到：不并入证据，判定回落到旧口径 */ }
        }
        try {
            const voices = (await io.readJson(p.voices)) ?? {};
            for (const nm of aliasProbe) {
                const voice = voices[nm];
                if (voice === undefined || voice === null) continue;
                castAliasSources[nm] = [...(castAliasSources[nm] ?? []), JSON.stringify(voice)];
            }
        } catch { /* 语言基因卡读不到：同上 */ }
    }

    // 前置 shared io 读取（判据项只读 shared 不碰 io，集中读一次）：
    // 账本/认知/伏笔/契约/关系/弧线/pledge/承诺书/世界规则——与旧实现同一段 io，读坏降级口径不变。
    const facts = (await io.readJson(p.facts)) ?? [];
    const cogRows = (await io.readJson(p.cognition)) ?? [];
    const foreshadows = (await io.readJson(p.foreshadows)) ?? [];
    const contracts = (await io.readJson(p.sceneContracts)) ?? {};
    const relations = (await io.readJson(p.relations)) ?? [];
    const arcs = (await io.readJson(p.arcs)) ?? [];
    const pledges = (await io.readJson(p.pledges)) ?? [];
    const promiseText = (await io.readText(p.promise).catch(() => null)) ?? '';
    const worldRules = (await io.readJson(p.worldRules).catch(() => [])) ?? [];
    const writingRules = (await io.readJson(p.writingRules).catch(() => [])) ?? [];
    const voicesRaw = (await io.readJson(p.voices)) ?? {};
    // canon 锁定（作者钉死的设定，写章提交链做确定性比对）：
    // 读路径用 strict 口径——锁是作者的硬约束，文件读坏/结构坏了写入中止（fail-loud），
    // 不给「锁读不出来 = 没锁」的静默口子（canon-locks.js 纪律 ③）。
    // 不带 .catch：readJson 对「不存在」返回 null（= 无锁，正常），对「存在但坏」抛错
    //（含路径与原因）——吞掉后者就等于损坏即失守（2026-12-18 实证过的坑）。
    const canonLocks = canonLocksStrict(await io.readJson(p.canonLocks));

    // 覆盖率要素表 + **视角豁免**（0.21.x）：第一人称稿里**叙述者本名**不该被要求
    // 逐字出现——第一人称写的是「我」，把本名塞进正文反而破坏视角。真机实测：
    // 第 3 章正文里「主角名」0 次，门禁却报「细纲声明的要素字面未逐字出现：主角名」——
    // 按这条告警去补名，等于把第一人称稿改成第三人称。豁免只对**视角人物**一个
    // 名字生效（本视角由契约 pov / 契约 notes 的人称声明 / novel.json 主角字段 /
    // 正文推断四级取），其余要素照旧。
    const pov = povOf({
        content,
        contract: contractFor(contracts, n),
        castNames,
        protagonist: protagonistNameOf(novel),
    });
    const termsAll = declaredCoverageTerms({ outline: outline ?? '', castNames, worldEntries, forbidden: bannedTermsOf(outline ?? '') });
    const povExempt = povCoverageExempt({ terms: termsAll, pov });
    const terms = povExempt.terms;

    // ④ 机审判定（确定性指标，不是模型口味）
    const auditResult = computeAudit({ content, previous, terms, castNames, castAliasSources });

    // ④.1 非成稿判定（T1/T3）：字数低于机审下限的四分之一 = 不是没写够，是根本没写
    // （工具语义探针 / 半成品）。这一类**照旧驳回**（判定与文案规则不变），但不计入熔断，
    // 驳回文案也换成「这不是一章」并把机审已解析到的元信息回显出来。
    const nonDraftFloor = nonDraftFloorChars(config);
    const nonDraft = nonDraftFloor > 0 && auditResult.chars < nonDraftFloor;
    const verdict = auditVerdict(auditResult, config, { paragraphChars: paragraphCharProfile(content) });

    // 同一个时间戳贯穿本次提交：账本落账与质量债记账用同一刻，取两次钟会让
    // 「本章什么时候写的」出现两个答案。
    const now = new Date().toISOString();

    const softWarnings = [];
    const debts = [];
    const warn = (code, message) => {
        softWarnings.push(message);
        debts.push(makeDebt({ code, message, chapter: n, ts: now }));
    };
    // 人工通道的硬债复核清单置顶（不记新债——存量 hard 债已在各自章的债表里；
    // 这里只把 force 放行历史送进本次回执，让作者每次保存都看见未结的账）。
    if (!hardGate.machine && hardGate.reviewLine !== '') softWarnings.unshift(hardGate.reviewLine);
    if (quoteNorm.converted > 0) {
        warn('quote-normalized', `直角引号 ${quoteNorm.converted} 处已自动转为弯引号（GB/T 15834—2011 横排文稿标准；下笔请直接用“”‘’，转换只是兜底）`);
    }
    // 细纲未批准被 force 放行 = 与 content/canon/banned/pacing 同档的 hard 债。
    // 此前唯独这条 force 不记债：批量 force 越过细纲批准后 hard-debt gate 看不见，
    // 机器通道不会暂停复核。人工保存通道（stageGate=false）不算——那条路本就不
    // 要求细纲批准，作者编辑自己的稿子不欠这笔账。
    if (stageGate && gate.forced) {
        warn('stage-gate-forced', `第${n}章细纲未批准被 force 放行——本该拒稿的章进了正文，回头补批准或核对细纲`);
    }
    // 章号缺口硬阻断：模型面跳章写远期章默认拒写——缺口会让摘要窗口/伏笔逾期/
    // 导出对「现行线」的理解不一致，进度推进还会把缺口掩盖掉；先写高潮章是合法
    // 创作动作，但那是作者的决定：force 放行记 hard 债 chapter-gap-forced。
    // 重写已有章、回退后重写归档章、人工保存通道（stageGate=false）不算缺口。
    // 跳章 force 放行的事实标记：不变量 8 要求「审计 + hard 债」双留痕——债进 novel.json
    // （会被重写清零），审计行才是永久痕迹；saved 审计的 forced 也要看它，否则事后按
    // forced 过滤审计流会漏掉这次放行。
    let gapForced = false;
    if (stageGate && n > 1 && novel.chapters?.[String(n)] === undefined) {
        const archived = new Set(Array.isArray(novel.archivedChapters) ? novel.archivedChapters : []);
        if (!archived.has(n)) {
            const missing = [];
            for (let k = 1; k < n; k += 1) {
                if (novel.chapters?.[String(k)] === undefined && !archived.has(k)) missing.push(k);
            }
            if (missing.length > 0) {
                if (!force) {
                    throw new GateRejectionError(
                        `章序门禁未通过：第${n}章之前有 ${missing.length} 章未写（第${missing.slice(0, 5).join('、')}${missing.length > 5 ? '…' : ''}章）——先补写缺口章再写本章；`
                        + (forceAvailable
                            ? '确为有意跳章（先写高潮/番外）用 force 放行，将记 hard 债。'
                            : '确为有意跳章请作者在面板保存本章，或由作者确认后走批量 force 通道。'),
                    );
                }
                gapForced = true;
                warn('chapter-gap-forced', `第${n}章跳章被 force 放行（缺口：第${missing.slice(0, 5).join('、')}${missing.length > 5 ? '…' : ''}章）——补写缺口章后随重写清零，或作者核对后结清`);
                // 专属审计行（对齐 content_gate_forced 等同族 force 的形态）：
                // 记下缺口章号，事后从 audit.jsonl 能查到这次放行是谁、跳了哪些章。
                await audit(io, p, 'write_chapter/chapter_gap_forced', { chapter: n, missing }, committedBy ?? 'agent');
            }
        }
    }

    for (const note of strategyNotes) warn(note.code, note.message);

    // 契约（内容门禁⑤.5 的隐藏人物泄底维度读它；cast-not-in-contract 也读它）
    const contract = contractFor(contracts, n);
    if (contract !== null && contract.participants.length > 0) {
        const extra = castNames.filter((nm) => !contract.participants.includes(nm) && !contract.hidden.includes(nm));
        if (extra.length > 0) {
            warn('cast-not-in-contract', `本章 cast 里有契约未声明的人物：${extra.join('、')}——要么 novel_scene save 更新契约，要么从 cast 去掉`);
        }
    }
    await audit(io, p, 'write_chapter/scene_contract', { chapter: n, has: contract !== null, hidden: contract === null ? [] : contract.hidden });
    // 弧线/契约的「已写进度」走 progressOf（回退点口径）：回退后旧线章不算已推进，
    // 新线写回第 to+1..M 章时进度跟着前移（重写即移出归档）。
    const maxWrittenForArcs = progressOf(novel);
    const cgate = contentGate({
        content,
        chapter: n,
        facts,
        foreshadows,
        cast: castNames,
        actorNames: [...(novel.cast ?? []), ...facts.map((f) => f.entity)],
        contract,
        // 细纲传给闪回豁免（①a）：细纲声明了回忆/梦境 → 死者再现降级 warning——
        // 与体检（outline-continuity/continuity）同一判据，不再「体检放过、门禁拦死」。
        outline: outline ?? '',
        relations,
        arcs,
        pledges,
        maxWritten: maxWrittenForArcs,
        promiseTerms: parsePromiseTerms(promiseText).terms,
        worldRules,
        writingRules,
    });

    // 门禁豁免（lib/waivers.js）：作者显式登记的「这条 warning 我知道、别再报」。
    // 只过滤 **warnings**（blocking 永不进此通道——拦项放行走既有 force + 审计留痕）；
    // 被豁免的条数进回执（可见不静默，不变量 17），命中口径在 applyWaivers 按 code 分档。
    const waivers = waiversOf((await io.readJson(p.waivers).catch(() => null)) ?? null).waivers;
    const waived = applyWaivers(cgate.warnings, waivers, { facts });
    cgate.warnings = waived.warnings;
    cgate.waivedCount = waived.waived;
    cgate.waivedItems = waived.waivedItems;

    // 细纲契约指标（gmetrics：禁项命中 blocking + 必写场景覆盖率 warning 同源同算式）
    const gmetrics = computeGateMetrics({
        content,
        outline: outline ?? '',
        target: chapterCharTarget({ minChapterChars: config.minChapterChars, maxChapterChars: config.maxChapterChars }),
    });

    // ⑤.3 认知账本（人物认知边界 + 读者已知信息差维）：
    // 事实账本记「世界是什么样」，记不了「人物以为世界是什么样」——身份保密、伏笔
    // 未揭这类桥段的崩法是「不该知道的人知道了」。模型在 facts_updates 之外自愿声明
    // cognition_updates（谁|知道|信息 / 谁|不知道|信息 / 读者|知道|信息），追加进
    // append-only 行日志；后续简报按出场人物注入边界 + 警戒。倒退（对已知重申不知道）
    // 不拦——失忆/装傻是合法桥段，但 regressions 会显形进 warnings，不许静默。
    const cognitionResult = cognitions.length > 0
        ? applyCognitionUpdates(cogRows, cognitions, { chapter: n, now })
        : null;

    // ⑤.2/⑤ 账本证据 + 同章改值冲突（evidenceViolations/nextFacts/added/conflicts 在管道前算好，
    // 管道项 ledger-evidence/ledger-conflict 只负责「处置 + 记审计 + throw」）
    const evidenceViolations = validateFactEvidence(updates, evidences, content);
    const evidenceOf = new Map((evidences ?? []).map((e) => [`${e.entity}\u0000${e.key}`, e.evidence]));
    const groundedUpdates = updates.map((u) => {
        const ev = evidenceOf.get(`${u?.entity}\u0000${u?.key}`);
        return ev !== undefined ? { ...u, evidence: ev } : u;
    });
    if (updates.length > 0) {
        const maxWritten = progressOf(novel);
        assertLedgerChapter(n, maxWritten);
    }
    const { facts: nextFacts, added, conflicts } = applyFactUpdates(facts, groundedUpdates, { chapter: n, now });

    // canon 锁定冲突（确定性比对）：本章 facts_updates 里凡命中作者钉死的 (subject,field)
    // 且新值 ≠ 锁定值 → 列出来。空锁文件/无更新时恒为空，管道项静默跳过。
    const canonConflicts = canonLockConflicts(canonLocks, groundedUpdates);

    // ⑤.7 跨章节奏体检（②）：反向刹车 / 事件冷却 / 节奏档位
    // 放在内容门禁**之后**——死人复活、占位符那种硬伤比「节奏不对」更该先报；
    // 也放在所有门禁**之后**——被驳的稿不必再花这份算力。
    const pacingCfg = config.pacing ?? {};
    const pacingOn = pacingCfg.enabled !== false;
    const pacingOpts = {};
    if (Number.isInteger(pacingCfg.brakeGroups)) pacingOpts.brakeGroups = pacingCfg.brakeGroups;
    if (Number.isInteger(pacingCfg.maxConsecutiveFast)) pacingOpts.maxConsecutiveFast = pacingCfg.maxConsecutiveFast;
    if (Number.isInteger(pacingCfg.maxFastPerVolume)) pacingOpts.maxFastPerVolume = pacingCfg.maxFastPerVolume;
    if (Number.isInteger(pacingCfg.volumeChapters)) pacingOpts.volumeChapters = pacingCfg.volumeChapters;
    if (Number.isInteger(pacingCfg.slowWindow)) pacingOpts.slowWindow = pacingCfg.slowWindow;
    if (Number.isInteger(pacingCfg.maxSlowPerWindow)) pacingOpts.maxSlowPerWindow = pacingCfg.maxSlowPerWindow;
    const pacing = pacingOn
        ? analyzePacing({
            content,
            chapter: n,
            outline: outline ?? '',
            pacing: novel.pacing,
            options: pacingOpts,
        })
        : { issues: [], metrics: {}, record: null, brake: { triggered: false, words: [], groups: [], message: '' } };

    // ④.7 简报陈旧检测（basis 指纹）：服务端重算同一组哈希并比对，两条来源互为交叉。
    // 服务端记录漂移 = 按旧依据写的稿，模型面直接拒（重新 briefing 后重交即可，
    // 正文不必重写）；force 通道放行记 hard 债。面板人工保存（stageGate=false）
    // 不跑这条——那条路没有简报，作者编辑自己的稿子不欠这笔账。
    const basisNow = computeBasis({
        outline: outline ?? '',
        contract,
        worldbook: entries,
        facts,
        extra: {
            bookOutline: (await io.readText(p.bookOutline).catch(() => null)) ?? '',
            promise: promiseText,
            writingRules,
            logline: `${novel.logline ?? ''}\n${novel.synopsis ?? ''}`,
            strategy: (await io.readText(p.strategy).catch(() => null)) ?? '',
        },
    });

    // ⑥ 跨章节奏体检的跨章 AI 味频次判据（cross）：放在所有门禁**之后**——被驳的稿不必再花算力。
    const cross = crossChapterFlavor({
        content,
        chapter: n,
        history,
        // 人物名不是意象（0.21.x）：单一意象判据要排除本章出场人物，否则
        // 「叙述段里人名出现 5 次」被报成「换一个意象」——人名该出现几次就出现几次。
        castNames,
        options: { totalChapters: Object.keys(novel.chapters ?? {}).length },
    });

    // 管道执行（声明序 = 依赖序，见 lib/gate-pipeline.js 头注释；顺序断言在模块加载时已跑）：
    // block 项 throw 即中止（被驳的稿不进 warn/debt），warn 项进 softWarnings，debt 项进 debts。
    const pipelineCtx = {
        config, io, p, book, novel, n, content, outline,
        castNames, updates, evidences, cognitions, force, committedBy, stageGate, skipBreaker,
        basisDigest, engine, forceAvailable,
        shared: {
            quoteNorm, gate, br, prevRecord, prevCount, entries, worldEntries, terms, window,
            crossWindow, readWindow, chapterKeys, history, auditKeys, previous, aliasProbe, castAliasSources,
            facts, cogRows, foreshadows, contracts, relations, arcs, pledges, promiseText, worldRules, writingRules, voicesRaw,
            canonLocks, canonConflicts,
            auditResult, nonDraftFloor, nonDraft, verdict, now, warn, debts, softWarnings, contract, cgate,
            gmetrics, cognitionResult, evidenceViolations, nextFacts, added, conflicts, pacing, basisNow, cross,
            maxWrittenForArcs,
        },
    };
    // 判据项 run 实现（薄编排：调已算好的 shared + 决定处置 + 记审计；判据逻辑在 lib/*.js 纯函数里，不抄第二份）
    const gateSteps = {
    // ④ 机审（blocking）：verdict 不过 → 先合入驳回计数再抛（E15 同回合重发锚定在文案里）
    audit: async (ctx) => {
            const { shared: sh } = ctx;
            const { nonDraft, nonDraftFloor, verdict, auditResult } = sh;
            if (!verdict.ok) {
                const reason = nonDraft ? nonDraftRejection(auditResult, { floor: nonDraftFloor }) : verdict.problems.join('；');
                if (!ctx.skipBreaker && !nonDraft) {
                    let anchorNote = '';
                    const prevLast = ctx.novel.gateFailures?.[`${ctx.n}:last`];
                    const prevChars = typeof prevLast?.chars === 'number' ? prevLast.chars : null;
                    const delta = prevChars === null ? null : auditResult.chars - prevChars;
                    if (prevLast?.code === 'audit'
                        && delta !== null
                        && auditResult.chars < ctx.config.minChapterChars
                        && delta < E15_ANCHOR_MIN_DELTA) {
                        anchorNote = `\n⚠ 同回合重发锚定：本稿 ${auditResult.chars} 字，${delta >= 0 ? `比上次驳回稿（${prevChars} 字）只多 ${delta}` : `比上次驳回稿（${prevChars} 字）反而少了 ${-delta}`} 字`
                            + '——同一回合里逐段修补已经不长个儿（逐段修补多轮后增量趋零）。停止在本回合继续修补：'
                            + '**换一个新回合，把整章当全新文本一次写足**；或先 novel_outline save_chapter 真实改动细纲、approve 重批后再写。';
                    }
                    recordRejection(ctx.novel, ctx.n, { code: 'audit', detail: verdict.problems.join('；'), chars: auditResult.chars });
                    await saveBookMerged(ctx.io, ctx.p, ctx.novel, ctx.n, sh.prevRecord, sh.prevCount);
                    await audit(ctx.io, ctx.p, 'write_chapter/rejected', {  chapter: ctx.n, kind: 'audit', reason, chars: auditResult.chars, breaker: ctx.novel.gateFailures?.[String(ctx.n)] ?? 0, by: ctx.committedBy, ...(anchorNote !== '' ? { anchorStalled: true } : {}) }, ctx.committedBy ?? 'agent')
                    throw new GateRejectionError(`机审未通过，未保存：${reason}${anchorNote}`);
                }
                await audit(ctx.io, ctx.p, 'write_chapter/rejected', {  chapter: ctx.n, kind: 'audit', reason, chars: auditResult.chars, breaker: ctx.novel.gateFailures?.[String(ctx.n)] ?? 0, ...(nonDraft ? { nonDraft: true, nonDraftFloor } : {}), by: ctx.committedBy }, ctx.committedBy ?? 'agent')
                throw new GateRejectionError(`机审未通过，未保存：${reason}`);
            }
        },

    // ⑤.2 账本证据（blocking）
    'ledger-evidence': async (ctx) => {
            const { shared: sh } = ctx;
            if (sh.evidenceViolations.length > 0) {
                const reason = sh.evidenceViolations.map((v) => `${v.entity}|${v.key}：${v.reason}`).join('；');
                if (!ctx.skipBreaker) {
                    recordRejection(ctx.novel, ctx.n, { code: 'ledger-evidence', detail: reason, chars: sh.auditResult.chars });
                    await saveBookMerged(ctx.io, ctx.p, ctx.novel, ctx.n, sh.prevRecord, sh.prevCount);
                }
                await audit(ctx.io, ctx.p, 'write_chapter/rejected', {  chapter: ctx.n, kind: 'ledger-evidence', reason, breaker: ctx.novel.gateFailures?.[String(ctx.n)] ?? 0, by: ctx.committedBy }, ctx.committedBy ?? 'agent')
                throw new GateRejectionError(`账本证据不符，未保存：${reason}`);
            }
        },

    // ⑤ 账本冲突（blocking）
    'ledger-conflict': async (ctx) => {
            const { shared: sh } = ctx;
            if (sh.conflicts.length > 0) {
                const reason = sh.conflicts.map((c) => c.reason).join('；');
                if (!ctx.skipBreaker) {
                    recordRejection(ctx.novel, ctx.n, { code: 'ledger-conflict', detail: reason, chars: sh.auditResult.chars });
                    await saveBookMerged(ctx.io, ctx.p, ctx.novel, ctx.n, sh.prevRecord, sh.prevCount);
                }
                await audit(ctx.io, ctx.p, 'write_chapter/rejected', {  chapter: ctx.n, kind: 'ledger-conflict', reason, breaker: ctx.novel.gateFailures?.[String(ctx.n)] ?? 0, by: ctx.committedBy }, ctx.committedBy ?? 'agent')
                throw new GateRejectionError(`账本冲突，未保存：${reason}`);
            }
        },

    // ⑤.5 内容门禁（blocking）
    'content-gate': async (ctx) => {
            const { shared: sh } = ctx;
            const cgate = sh.cgate;
            if (!cgate.ok && !ctx.force) {
                const reason = cgate.blocking.map((b) => b.message).join('；');
                if (!ctx.skipBreaker) {
                    recordRejection(ctx.novel, ctx.n, { code: cgate.blocking.map((b) => b.code).join(','), detail: reason, chars: sh.auditResult.chars });
                    await saveBookMerged(ctx.io, ctx.p, ctx.novel, ctx.n, sh.prevRecord, sh.prevCount);
                }
                await audit(ctx.io, ctx.p, 'write_chapter/rejected', {  chapter: ctx.n, kind: 'content-gate', reason, breaker: ctx.novel.gateFailures?.[String(ctx.n)] ?? 0, by: ctx.committedBy }, ctx.committedBy ?? 'agent')
                throw new GateRejectionError(
                    `内容门禁未通过，未保存：\n${cgate.blocking.map((b) => `- ${b.message}`).join('\n')}`
                    + `\n（${forceHint(ctx.forceAvailable)}）`,
                );
            }
            if (!cgate.ok && ctx.force) {
                await audit(ctx.io, ctx.p, 'write_chapter/content_gate_forced', {  chapter: ctx.n, blocked: cgate.blocking.map((b) => b.code) }, ctx.committedBy ?? 'agent')
                sh.debts.push(makeDebt({
                    code: 'content-gate-forced',
                    message: `内容门禁被 force 放行：${cgate.blocking.map((b) => b.message).join('；')}`,
                    chapter: ctx.n, ts: sh.now,
                }));
                // ⑭ 写法规则 forbidden 被越过的专门留痕（哪条规则被越过，回头要核对的那笔）
                for (const b of cgate.blocking.filter((x) => x.code === 'write-rule-forbidden')) {
                    sh.debts.push(makeDebt({
                        code: 'write-rule-forced',
                        message: `写法规则「${b.message}」被 force 放行——本该拒稿的词面错误进了正文，回头核对`,
                        chapter: ctx.n, ts: sh.now,
                    }));
                }
            }
        },

    // canon 锁定（blocking，force 可放行）：facts_updates 试图改掉作者钉死的设定。
    // 冲突判定在管道前算好（canonLockConflicts 纯函数）——这里只做处置：
    // 无冲突整项静默（空锁文件/无更新时零开销）；有冲突且未 force → 拒稿（同账本冲突口径，
    // 记驳回 + 审计 + 抛）；force 放行 → 审计留痕 + hard 债 canon-lock-forced（回头核对那笔账）。
    'canon-lock': async (ctx) => {
            const { shared: sh } = ctx;
            const hits = sh.canonConflicts;
            if (hits.length === 0) return;
            const lines = hits.map((h) =>
                `- 「${h.subject}.${h.field}」被锁定为「${h.locked}」，本章要改成「${h.attempted}」——设定主权冲突`);
            if (!ctx.force) {
                const reason = lines.join('\n');
                if (!ctx.skipBreaker) {
                    recordRejection(ctx.novel, ctx.n, { code: 'canon-lock', detail: reason, chars: sh.auditResult.chars });
                    await saveBookMerged(ctx.io, ctx.p, ctx.novel, ctx.n, sh.prevRecord, sh.prevCount);
                }
                await audit(ctx.io, ctx.p, 'write_chapter/rejected', { chapter: ctx.n, kind: 'canon-lock', reason, breaker: ctx.novel.gateFailures?.[String(ctx.n)] ?? 0, by: ctx.committedBy }, ctx.committedBy ?? 'agent');
                throw new GateRejectionError(
                    `canon 锁定冲突，未保存：\n${reason}`
                    + '\n（这些设定被作者用 novel_ledger canon_lock 钉死了。确要推翻先 canon_unlock 再写；'
                    + '只是模型误断言就改用正确值或把该键从 facts_updates 去掉；'
                    + `${forceHint(ctx.forceAvailable, '写入', '将记入审计与 hard 债')}）`,
                );
            }
            await audit(ctx.io, ctx.p, 'write_chapter/canon_lock_forced', { chapter: ctx.n, conflicts: hits.map((h) => `${h.subject}.${h.field}`) }, ctx.committedBy ?? 'agent');
            sh.debts.push(makeDebt({
                code: 'canon-lock-forced',
                message: `canon 锁定被 force 放行：${hits.map((h) => `「${h.subject}.${h.field}」锁定「${h.locked}」→「${h.attempted}」`).join('；')}——本该拒稿的设定改动进了正文，回头核对`,
                chapter: ctx.n, ts: sh.now,
            }));
        },

    // ⑤.6 细纲禁项（blocking，force 可放行）
    'outline-banned': async (ctx) => {
            const { shared: sh } = ctx;
            if (sh.gmetrics.available === true && sh.gmetrics.bannedHits.length > 0) {
                if (!ctx.force) {
                    const reason = `命中细纲禁项：${sh.gmetrics.bannedHits.join('、')}`;
                    if (!ctx.skipBreaker) {
                        recordRejection(ctx.novel, ctx.n, { code: 'outline-banned', detail: sh.gmetrics.bannedHits.join('、'), chars: sh.auditResult.chars });
                        await saveBookMerged(ctx.io, ctx.p, ctx.novel, ctx.n, sh.prevRecord, sh.prevCount);
                    }
                    await audit(ctx.io, ctx.p, 'write_chapter/rejected', {  chapter: ctx.n, kind: 'outline-banned', reason, breaker: ctx.novel.gateFailures?.[String(ctx.n)] ?? 0, by: ctx.committedBy }, ctx.committedBy ?? 'agent')
                    throw new GateRejectionError(
                        `细纲禁项被违反，未保存：\n`
                        + sh.gmetrics.bannedHitsDetail.map((d) => {
                            const decl = d.declared !== null ? `——细纲声明：「${d.declared.slice(0, 60)}${d.declared.length > 60 ? '…' : ''}」` : '';
                            const loc = d.lineNo !== null ? `；正文第 ${d.lineNo} 行「${d.excerpt}」` : '';
                            return `- 禁项「${d.term}」${decl}${loc}`;
                        }).join('\n')
                        + `\n（禁项出自细纲「本章禁止偏离项」段；${forceHint(ctx.forceAvailable, '保留')}）`,
                    );
                }
                await audit(ctx.io, ctx.p, 'write_chapter/gate_forced', {  chapter: ctx.n, bannedHits: sh.gmetrics.bannedHits }, ctx.committedBy ?? 'agent')
                sh.warn('outline-banned-forced', `已 force 放行细纲禁项：${sh.gmetrics.bannedHits.join('、')}`);
            }
        },

    // ⑤.7 反向刹车（blocking，force 可放行）
    'pacing-brake': async (ctx) => {
            const { shared: sh } = ctx;
            const pacing = sh.pacing;
            const brakeMode = ctx.config.pacing?.brake ?? 'blocking';
            if (pacing.brake.triggered && brakeMode === 'blocking' && !ctx.force) {
                const reason = pacing.brake.message;
                if (!ctx.skipBreaker) {
                    recordRejection(ctx.novel, ctx.n, { code: 'pacing-brake', detail: reason, chars: sh.auditResult.chars });
                    await saveBookMerged(ctx.io, ctx.p, ctx.novel, ctx.n, sh.prevRecord, sh.prevCount);
                }
                await audit(ctx.io, ctx.p, 'write_chapter/rejected', {  chapter: ctx.n, kind: 'pacing-brake', reason, breaker: ctx.novel.gateFailures?.[String(ctx.n)] ?? 0, by: ctx.committedBy }, ctx.committedBy ?? 'agent')
                throw new GateRejectionError(
                    `节奏刹车未通过，未保存：\n- ${reason}\n`
                    + '修法：把「解决」拆到后面几章——本章只推进一步，格局/关系/秘密里挑一样动。'
                    + '若这条线确实该在本书后段收，先改细纲把它挪到后面几章再 approve 重批；'
                    + `${forceHint(ctx.forceAvailable, '强写')}。`,
                );
            }
            if (pacing.brake.triggered && brakeMode === 'blocking' && ctx.force) {
                try {
                    await audit(ctx.io, ctx.p, 'write_chapter/pacing_forced', {  chapter: ctx.n, groups: pacing.brake.groups.map((g) => g.id) }, ctx.committedBy ?? 'agent')
                } catch { /* 审计是旁证，写不进不阻断落盘 */ }
                sh.warn('pacing-brake-forced', `已 force 放行反向刹车：${pacing.brake.message}`);
            } else if (pacing.brake.triggered && brakeMode === 'warning') {
                sh.warn('pacing-brake-warn', `节奏刹车（只提示）：${pacing.brake.message}`);
            }
        },

    // ② 节奏冷却/档位（warn）
    'pacing-cool': async (ctx) => {
            const { shared: sh } = ctx;
            for (const x of sh.pacing.issues) sh.warn('pacing-check', `节奏体检：${x}`);
        },

    // ④.7 简报陈旧（服务端记录漂移 = blocking；带回指纹对不上 = warn 交叉核对）
    'basis-stale': async (ctx) => {
            const { shared: sh } = ctx;
            const basisIssues = [];
            let basisMissing = false;
            if (ctx.stageGate) {
                const recorded = await readBasisRecord(ctx.io, ctx.p, ctx.n);
                // 简报时细纲还不存在（探索性简报）→ 那份记录不是写作依据，
                // 后来补了细纲不算「依据被改」，按无简报处理，不阻断。
                const recordedOutlineHash = (recorded?.sources ?? []).find((x) => x.type === 'outline')?.hash;
                const recordedUsable = recorded !== null && typeof recorded.digest === 'string'
                    && recordedOutlineHash !== sha256('');
                if (recordedUsable) {
                    const drift = diffBasis(recorded, sh.basisNow);
                    if (drift.stale.length > 0) {
                        basisIssues.push(
                            `简报已过期：${drift.stale.map((t) => SOURCE_LABELS[t] ?? t).join('、')}在简报生成之后被改动过`
                            + '——本章是按**旧依据**写的，正文可能与当前设定对不上。',
                        );
                    }
                    const ledgerChanged = [...drift.facts.modified, ...drift.facts.removed];
                    if (ledgerChanged.length > 0) {
                        basisIssues.push(
                            `账本在简报之后被改写（${ledgerChanged.slice(0, 5).join('、')}）——本章用的是改写前的账本快照。`,
                        );
                    }
                    // 简报硬约束完整性记债：细纲整块被挤掉 = 模型没看见细纲就写了（hard）；
                    // 其余硬块截断/挤掉 = 按残缺依据写（major）。不拒写——细纲超上限的书
                    // 拒写等于砖死；记债让作者复核，并提示调大 contextBudgetChars。
                    const integ = recorded.integrity;
                    if (integ && typeof integ === 'object') {
                        const dropped = Array.isArray(integ.hardDropped) ? integ.hardDropped : [];
                        const truncated = Array.isArray(integ.hardTruncated) ? integ.hardTruncated : [];
                        if (dropped.some((x) => String(x).startsWith('本章细纲'))) {
                            sh.warn('briefing-outline-dropped', `第${ctx.n}章简报里细纲整块被预算挤掉——本章是没看见细纲写的，请作者核对正文与细纲是否对得上，并调大 contextBudgetChars 后重跑简报`);
                        } else if (dropped.length > 0 || truncated.length > 0) {
                            sh.warn('briefing-hard-truncated', `第${ctx.n}章简报硬约束不完整（挤掉：${dropped.join('、') || '无'}；截断：${truncated.join('、') || '无'}）——本章按残缺依据写的，建议调大 contextBudgetChars`);
                        }
                    }
                } else if (ctx.basisDigest === null) {
                    // 从没跑过简报就写章：不拦、不记债（存量书/模型自带上下文，
                    // 记债会污染「重写干净清零」语义），但回执警告让它可见——
                    // 此前这条路径全程静默。
                    basisMissing = true;
                }
            }
            if (basisMissing) {
                sh.softWarnings.push(`第${ctx.n}章写章前没有简报记录（未跑 novel_briefing）——本章没吃到上下文包（细纲/契约/账本/承诺书注入），设定一致性靠模型自觉。下次先 novel_briefing 再写`);
            }
            // 前缀相容（sameBasisDigest）：简报回执给的是**全串**指纹（briefing 的渲染
            // 已改给全串），但模型带回时可能只带前 12 位（手抄/截断）——全串等值会把
            //「带了短形式」判成「简报已过期」，那是一条必然误报的代码强制（设定压根没动过）。
            // 带回指纹对不上只警告不拦：可能是手抄错误，服务端记录才是权威判据。
            const digestMismatch = ctx.basisDigest !== null && !sameBasisDigest(ctx.basisDigest, sh.basisNow.digest);
            if (digestMismatch && basisIssues.length === 0) {
                sh.warn('basis-stale', '本次提交的简报指纹与当前设定对不上——你用的那份简报可能已经过期（或指纹抄错）。建议重新 novel_briefing 核对后再写本章。');
            }
            if (basisIssues.length > 0) {
                try {
                    await audit(ctx.io, ctx.p, 'write_chapter/basis_drift', {  chapter: ctx.n, digest: sh.basisNow.digest, issues: basisIssues.length, forced: ctx.force === true }, ctx.committedBy ?? 'agent')
                } catch { /* 审计是旁证，写不进不阻断判定 */ }
                if (!ctx.force) {
                    // 不计熔断：这不是正文的错，重新简报即可解锁，逼改细纲没有意义。
                    throw new GateRejectionError(
                        `简报已过期，未保存：\n${basisIssues.map((x) => `- ${x}`).join('\n')}`
                        + `\n先重新 novel_briefing 第${ctx.n}章（依据记录刷新后，正文与新依据对得上就原样重交，不必重写）；`
                        + `确要按旧依据落盘，${forceHint(ctx.forceAvailable, '写入', '将记入审计与 hard 债')}。`,
                    );
                }
                for (const x of basisIssues) sh.warn('basis-stale-forced', `${x}（force 放行，按旧依据落盘——回头核对本章与新依据是否冲突）`);
            }
        },

    // ⑥ 跨章体检（warn，在 basis 之后）
    'cross-check': async (ctx) => {
            const { shared: sh } = ctx;
            for (const x of sh.cross.issues) sh.warn('cross-check', `跨章体检：${x}`);
        },

    // ⑤.8/⑤.9/⑤.10 语言基因 + 文风基线 + 碎句（warn，噪音预算 ≤3，在 cross 之后）
    'voice-style': async (ctx) => {
            const { shared: sh } = ctx;
            const { config, io, p, novel, n } = ctx;
            const checkNotes = [];
            {
                const voiceCast = sh.contract !== null
                    ? sh.contract.participants.filter((nm) => !sh.contract.hidden.includes(nm))
                    : ctx.castNames;
                const voiced = voiceCast
                    .map((nm) => ({ name: nm, voice: normalizeVoiceStored(sh.voicesRaw[nm]) }))
                    .filter((e) => !isEmptyVoice(e.voice));
                if (voiceCast.length > 0) {
                    const vc = voiceConsistency({ content: ctx.content, voices: voiced, castNames: ctx.castNames ?? [] });
                    const missing = missingVoiceCards({ content: ctx.content, names: voiceCast, voiced: voiced.map((e) => e.name) });
                    const issues = missing.length > 0
                        ? [...vc.issues, {
                            severity: 'warning',
                            code: 'voice-no-card',
                            message: `本章有台词但没有语言基因卡：${missing.join('、')}——多角色同台时这几位最容易与别人同腔；novel_character voice 给他们建卡（动作/语域可写成短句短语）`,
                        }]
                        : vc.issues;
                    for (const issue of issues) {
                        checkNotes.push({ code: issue.code ?? 'voice-check', message: `语言基因体检：${issue.message}` });
                    }
                    if (issues.length > 0) {
                        try {
                            await audit(io, p, 'write_chapter/voice_check', {  chapter: n, checked: vc.checked, issues: issues.length, errors: vc.stats.errors, warnings: vc.stats.warnings + (missing.length > 0 ? 1 : 0), missing: missing.length }, ctx.committedBy ?? 'agent')
                        } catch { /* 审计是旁证，写不进不能阻断写作 */ }
                    }
                    // ⑤.9 人设一致性复核（engine 语义级，report-only，**开关默认关**）
                    if (config.consistencyReview?.enabled === true
                        && ctx.engine !== null && ctx.engine.isAvailable?.() !== false && voiced.length > 0) {
                        try {
                            const r = await ctx.engine.run('consistency', {
                                system: CONSISTENCY_SYSTEM,
                                prompt: buildConsistencyPrompt({ content: ctx.content, voices: voiced }),
                            });
                            const hits = r?.ok === true ? parseConsistencyLines(r.text ?? '') : [];
                            for (const hit of hits) {
                                checkNotes.push({
                                    code: 'character-inconsistency',
                                    message: `人设一致性复核：「${hit.name}」${hit.issue}（证据：${hit.evidence}）`
                                        + '——核对人物卡与本章行为：正文错了改正文，卡写错了 novel_character 修卡',
                                });
                            }
                            // CED 机器记录面（reviewed 口径）：只有复核**真正跑完且 ok** 才落行——
                            // engine 失败 / 解析不出 / 开关关的章都没有行（不把「没审」记成「0 错误」，
                            // 密度判据才不会整体失真）。append-only + 同章重审覆盖（recordConsistencyChapter）。
                            if (r?.ok === true) {
                                try {
                                    const byType = { 'rule-violation': 0, 'taboo-word': 0, 'personality-flip': 0, unknown: 0 };
                                    for (const hit of hits) byType[hit.type ?? 'unknown'] = (byType[hit.type ?? 'unknown'] ?? 0) + 1;
                                    await updateJson(io, p.consistencyMetrics, (cur) => {
                                        const { rows } = recordConsistencyChapter(cur, {
                                            chapter: n,
                                            chars: sh.auditResult?.chars ?? ctx.content.replace(/\s/g, '').length,
                                            errors: hits.length,
                                            byType,
                                            ts: sh.now,
                                        });
                                        return { value: rows, result: rows };
                                    });
                                } catch { /* CED 记录是旁证，写不进不能阻断写作 */ }
                            }
                            if (hits.length > 0) {
                                try {
                                    await audit(io, p, 'write_chapter/consistency_review', {  chapter: n, ok: r?.ok === true, issues: hits.length }, ctx.committedBy ?? 'agent')
                                } catch { /* 审计是旁证 */ }
                            }
                        } catch { /* engine 异常不阻断落盘 */ }
                    }
                }
            }
            {
                // 文风基线（⑤.9）：派生文件读坏/没建都不该拦稿
                let styleRaw = null;
                try { styleRaw = await io.readJson(p.styleBaseline); } catch { styleRaw = null; }
                const savedChapters = Object.keys(novel.chapters ?? {})
                    .filter((k) => novel.chapters[k]?.path !== undefined).length;
                const hasBaseline = styleRaw !== null && typeof styleRaw === 'object' && styleRaw.baseline !== undefined;
                const styleGate = styleGateIssues({
                    metrics: hasBaseline ? measureStyleMetrics(ctx.content) : null,
                    baselineRaw: styleRaw,
                    savedChapters,
                    band: classifySceneBand(ctx.content),
                });
                if (styleGate.reason !== null) {
                    sh.softWarnings.push(`文风体检：${styleGate.reason}`);
                }
                if (styleGate.gateNote !== null && styleGate.issues.length > 0) {
                    sh.softWarnings.push(`文风体检口径：${styleGate.gateNote}`);
                }
                for (const issue of styleGate.issues) {
                    checkNotes.push({ code: issue.code, message: `文风体检：${issue.message}` });
                }
                if (styleGate.status === 'ok' && styleGate.issues.length > 0) {
                    try {
                        await audit(io, p, 'write_chapter/style_check', {  chapter: n, chapters: styleGate.chapters, issues: styleGate.issues.length }, ctx.committedBy ?? 'agent')
                    } catch { /* 审计是旁证 */ }
                }
            }
            {
                // ⑤.10 碎句（只 warn 不驳回；样本 <15 段跳过）
                const shortPara = oneSentenceParagraphProfile(ctx.content);
                if (shortPara.status === 'ok' && shortPara.ratio >= ONE_SENTENCE_PARA_RATIO) {
                    checkNotes.push({
                        code: 'short-paragraph',
                        message: `碎句体检：${shortPara.hits}/${shortPara.paragraphs} 段是一句一段（占 ${Math.round(shortPara.ratio * 100)}%，阈值 ${Math.round(ONE_SENTENCE_PARA_RATIO * 100)}%）——把相邻短段并成 3–8 句的自然段，长短交错；整章碎句会把节奏和字数一起压平`,
                    });
                }
            }
            // 体检提示封顶（max:3）只针对 minor 提示——major 债（character-inconsistency，
            // ⑤.9 人设一致性复核）若被截断，既不进回执也不落质量债，等于静默丢债。
            // 先摘出 major 级逐条落，再对剩余 minor 提示封顶。
            const majorNotes = checkNotes.filter((nt) => nt.code === 'character-inconsistency');
            const minorNotes = checkNotes.filter((nt) => nt.code !== 'character-inconsistency');
            for (const note of majorNotes) sh.warn(note.code, note.message);
            for (const note of capIssueWarnings(minorNotes, {
                max: 3,
                overflow: (n) => `另有 ${n} 项体检提示未展开（novel_audit voice:true / novel_style check 查看全部）`,
            })) {
                sh.warn(note.code, note.message);
            }
        },

    // ⑤.6 必写场景漏写（warn，optional：细纲缺失整项跳过）
    'scene-gap': async (ctx) => {
            const { shared: sh } = ctx;
            if (sh.gmetrics.available === true && sh.gmetrics.missedScenes.length > 0) {
                // B1（2026-12-21）：未命中场景带抽词/命中明细——此前只报标题，模型只能
                // 反复试（同段正文改细纲措辞，coverage 三连试的实测教训）。
                const missed = Array.isArray(sh.gmetrics.missedScenesDetail) ? sh.gmetrics.missedScenesDetail : [];
                const detail = missed.length > 0
                    ? missed.map((m) => `「${m.title}」（抽词：${m.keywords.slice(0, 6).join('/') || '无'}；命中：${m.hits.join('/') || '无'}；${m.via}）`).join('；')
                    : sh.gmetrics.missedScenes.join('、');
                sh.warn('scene-not-covered', `细纲必写场景未覆盖：${detail}（覆盖率 ${sh.gmetrics.coverage}%）`
                    + '——判据口径：场景**标题/别名**逐字出现在正文即命中；否则看描述（冒号后）抽出的 ≥3 字词：≥4 字词跨标点命中任一即算，或 ≥2 个短词互证。'
                    + '补写未覆盖的场景（让标题或描述关键词落进正文），或确认不写后从细纲删掉该条目');
            }
            const outlineOverlap = detectOutlineOverlap({ content: ctx.content, outline: ctx.outline ?? '' });
            if (outlineOverlap.hit) {
                const evidence = outlineOverlap.hits.map((hit) => `「${hit.excerpt}」（${hit.hanChars} 字）`).join('；');
                sh.warn('outline-overlap', `正文与同章细纲存在长段逐字重合，请人工复核是否把细纲直接搬进正文：${evidence}`
                    + `。必写场景摘要与「允许逐字引用」段登记的原话已豁免${outlineOverlap.exempted > 0 ? `（本次豁免 ${outlineOverlap.exempted} 段）` : ''}；只提示，不阻断。`);
            }
        },

    // ⑤.7 漏账嫌疑（debt，report-only）
    'no-ledger': async (ctx) => {
            const { shared: sh } = ctx;
            if (ctx.updates.length === 0) {
                for (const h of detectLedgerSuspects({ content: ctx.content, facts: sh.facts, chapter: ctx.n })) {
                    sh.warn('no-ledger-suspect', `正文断言「${h.entity}·${h.key}」是「${h.value}」`
                        + `（账本当前值「${h.current}」，第${h.since}章起），但本章没有 facts_updates——`
                        + '这个新值没落账，后续章节的内容门禁看不见它：若确是本章发生的状态变化，'
                        + '用 novel_ledger update 落账；若只是误断言，改写正文');
                }
            }
        },

    // 弧线停走 + 批次债（debt）
    'arc-promise': async (ctx) => {
            const { shared: sh } = ctx;
            for (const a of diagnoseArcStall(sh.arcs, sh.maxWrittenForArcs)) {
                if (a.kind === 'stalled') {
                    sh.debts.push(makeDebt({
                        code: 'arc-stalled',
                        message: a.message,
                        chapter: ctx.n, ts: sh.now,
                    }));
                }
            }
            for (const item of promiseDebtItems({
                content: ctx.content, chapter: ctx.n,
                history: sh.history.map((h) => ({ no: h.chapter, content: h.content })),
                terms: parsePromiseTerms(sh.promiseText).terms,
            })) {
                sh.debts.push(makeDebt({ code: item.code, message: item.message, chapter: ctx.n, ts: sh.now }));
            }
            for (const item of ledgerFlavorDebtItems({
                content: ctx.content, chapter: ctx.n,
                history: sh.history.map((h) => ({ no: h.chapter, content: h.content })),
            })) {
                sh.debts.push(makeDebt({ code: item.code, message: item.message, chapter: ctx.n, ts: sh.now }));
            }
            for (const item of dialogueStiffDebtItems({
                content: ctx.content, chapter: ctx.n,
                history: sh.history.map((h) => ({ no: h.chapter, content: h.content })),
            })) {
                sh.debts.push(makeDebt({ code: item.code, message: item.message, chapter: ctx.n, ts: sh.now }));
            }
            for (const item of writingRulesRiskDebtItems({
                content: ctx.content, chapter: ctx.n,
                history: sh.history.map((h) => ({ no: h.chapter, content: h.content })),
                rules: sh.writingRules,
            })) {
                sh.debts.push(makeDebt({ code: item.code, message: item.message, chapter: ctx.n, ts: sh.now }));
            }
            const sigAction = parseSignatureActions(sh.promiseText).actions[0] ?? null;
            for (const item of signatureActionDebtItems({
                chapter: ctx.n,
                history: sh.history.map((h) => ({ no: h.chapter, text: h.content })),
                action: sigAction,
            })) {
                sh.debts.push(makeDebt({ code: item.code, message: item.message, chapter: ctx.n, ts: sh.now }));
            }
            for (const item of xrayDebtItems({
                chapter: ctx.n,
                history: sh.history.map((h) => ({ no: h.chapter, text: h.content })),
                keywords: parsePromiseTerms(sh.promiseText).terms.flatMap((t) => t.keywords),
            })) {
                sh.debts.push(makeDebt({ code: item.code, message: item.message, chapter: ctx.n, ts: sh.now }));
            }
        },

};

    setStepRuns(gateSteps);
    for (const step of GATE_PIPELINE) {
        if (step.optional && step.code === 'scene-gap' && (outline === null || outline === '')) continue; // 细纲缺失整项跳过（与旧实现一致）
        if (typeof step.run === 'function') await step.run(pipelineCtx);
    }

    // P2 无效重写观察（写章面，与提案面 rewriteGuard 同一份判据）：本版 vs 同章当前最新版
    // ——实质句子零增零删 + 高重叠 = 「换版本号但没换稿」（31 章事故形态）。同提案面纪律：
    // 报信号不拦（重写是主权动作），但落盘时就可见（softWarning + minor 债 + 审计行）——
    // 别让作者以为「处理过了」。首写（无旧版）静默；下一章正常改稿（有实质句差）时
    // 本条债随 accumulateDebt 按章覆盖自然清掉。
    if (Array.isArray(prevRecord?.files) && prevRecord.files.length > 0) {
        const byDesc = [...prevRecord.files].sort((a, b) => b.version - a.version);
        const prevRel = byDesc[0].file;
        const prevText = (await io.readText(prevRel).catch(() => null)) ?? '';
        const rg = rewriteGuard({ prev: prevText, next: content });
        if (rg.ineffective === true) {
            warn('rewrite-ineffective', rg.message);
            await audit(io, p, 'write_chapter/ineffective_rewrite', {
                chapter: n, overlap: rg.overlap, charDelta: rg.charDelta, by: committedBy,
            }, committedBy ?? 'agent');
        }
    }

    return { content, quoteConverted: quoteNorm.converted, gate, gapForced, outline, terms, auditResult, verdict, facts, nextFacts, added, cgate, gmetrics, softWarnings, debts, prevRecord, prevCount, foreshadows, basis: basisNow, cross, pacing, cognitionResult, groundedUpdates, now };
}




/**
 * 提交一章正文（判定段 + 版本落盘 + 索引/账本/审计/进度卡）——模型面与批量起草走这条。
 *
 * @param novel   novel.json 对象（会被就地修改并落盘）
 * @param extraDebts 可选：调用方追加的**本章**质量债（随 `debts` 走同一份 accumulateDebt
 *   落盘，与门禁产生的债同章同表）。批量起草用它记 batch-no-ledger（无账本通道）——
 *   提交链本身不造这条债，由调用方如实登记。
 * @returns 工具输出体（path/version/chars/audit/noai/contentGate/gate/warnings/reminders/addedFacts/forced）
 */
export async function commitChapter({
    config, io, p, book, novel, n, title, content, summary,
    castNames = [], updates = [], evidences = [], cognitions = [], force = false, committedBy = 'agent',
    engine = null, basisDigest = null, extraDebts = [], keyLines = [], beat = null,
    // 放行权限（只用于驳回文案分岔，见 forceHint）：模型工具面传 false，其余默认 true。
    forceAvailable = true,
}) {
    // 提交事务日志恢复：上次提交若崩溃在 novel.json 之后、账本之前，账本增量
    // 在这里幂等重放（见 lib/commit-journal.js）；恢复说明进回执 warnings。
    const journalNotes = await recoverCommitJournal({ io, p, book });
    const {
        content: normContent, quoteConverted,
        gate, gapForced, outline, auditResult, verdict, nextFacts, added, cgate, gmetrics,
        softWarnings, debts, prevRecord, prevCount, facts, foreshadows, cross, pacing, cognitionResult, basis,
        groundedUpdates, now,
    } = await runChapterGates({
        config, io, p, book, novel, n, content, castNames, updates, evidences, cognitions, force, committedBy, basisDigest, engine, beat,
        forceAvailable,
    });
    // 调用方追加的债并入本章债表（debts 在判定段恒为数组）：同章同表、同一次落盘、
    // 同一份 worstLevelOf 回执——不另开第二条写 novel.json 的路径（并发风险面不放大）。
    if (journalNotes.length > 0) softWarnings.push(...journalNotes);
    const allDebts = (Array.isArray(extraDebts) && extraDebts.length > 0)
        ? [...debts, ...extraDebts.filter((d) => d !== null && typeof d === 'object')]
        : debts;

    // ⑥⑦ 版本化落盘 + 章节索引 / 驳回计数增量 / 节奏 / 质量债 / 阶段推进 / 熔断清零 /
    // 回退收敛——**同一份 updateJson 重放**（与面板保存 server-routes/chapters.js 同构）。
    // 此前版本号从判定段快照推导、正文在重放外落盘：并发窗口里别的写入者占住同名 vN 时
    // 整章白失败并留下孤儿文件，失败重试又从同一快照算出同一个 vN 再撞；账本冲突在正文
    // 落盘后抛「未保存」也是假话（文件其实已在盘上）。现在：版本号在重放内从**最新** files
    // 推导，正文落盘进重放（撞上自己上一轮重放写的同一份逐字稿 → 认领，别人的版本绝不
    // 覆盖）；账本挪到 novel.json 之后落盘，并发冲突降级为显形警告（见下方 ledgerFailureNotes）。
    const gateRecord = gmetrics.available === true
        ? {
            at: new Date().toISOString(),
            coverage: gmetrics.coverage,
            drift: gmetrics.drift,
            missedScenes: gmetrics.missedScenes,
            bannedHits: gmetrics.bannedHits,
            requirements: gmetrics.requirements,
            conditional: gmetrics.conditional,
            passed: gmetrics.passed,
            // 0.20.0：目标字数达成率留痕（非阻断）——「长期贴下限」有数字可查
            chars: gmetrics.chars,
            targetRatio: gmetrics.targetRatio,
        }
        : null;
    // 逐字关键行（grounding，可选输入）：每条必须是本章**归一后正文**的逐字子串——
    // 与 facts_evidence 同一份 normEvidence、同一口径（空白归一）。判不过**不拦章**
    // （关键行是模型自报的回忆锚点，拦章等于让一条选填项否决成稿——越权）：kept 随
    // 章节索引留存（后续简报按原句回忆本章，比自由 summary 可靠），broken 进 warnings
    // 显形（抄记错了或正文改过，修是模型的账）。
    const normText = normEvidence(normContent);
    const keptKeyLines = [];
    const brokenKeyLines = [];
    for (const raw of Array.isArray(keyLines) ? keyLines : []) {
        const line = String(raw ?? '').trim();
        if (line === '') continue;
        (normText.includes(normEvidence(line)) ? keptKeyLines : brokenKeyLines).push(line);
    }
    const keyLineNotes = brokenKeyLines.length > 0
        ? brokenKeyLines.map((b) => `逐字关键行定位不到（非本章正文子串）：「${b.slice(0, 40)}${b.length > 40 ? '…' : ''}」——抄记错位或正文改过，该条未留存`)
        : [];
    const sourceRefs = await chapterSourceRefs(io, p, book, novel, n, normContent, { basis, facts, foreshadows });
    recordSuccess(novel, n); // 本章已落盘 → 内存对象的熔断计数清零（下面的 gf 增量合入以此为基线）
    let version = null;
    let rel = null;
    let orphanVersionSkipped = false;
    let savedRecord = null;
    let evictedDelta = 0;
    // 写前自动快照：可变状态文件（novel.json/大纲/人物/设定/账本）改错之前留一份可还原点。
    // 正文本身版本化永不覆盖，不进快照；失败不阻断写作（旁路），但要在 warnings 里可见。
    try {
        await createBackup(io, p, { reason: `auto:chapter:${n}`, tag: 'auto' });
    } catch (error) {
        softWarnings.push(`自动快照失败（写章继续，可用 novel_project action=backup 手动补）：${String(error?.message ?? error)}`);
    }
    // 提交意图前置：账本增量先落事务日志，novel.json 之后崩溃也能恢复（见 commit-journal）。
    // minVersion = 本章落盘后的最低版本号：重写已有章时，若本次 meta 没写成就崩溃
    // （落盘前被拒/中途异常），旧记录 latest 仍小于它 → 恢复时作废意图，不把被拒
    // 那版的账本增量重放到旧稿世界上。
    const intentMinVersion = (Number.isInteger(prevRecord?.latest) ? prevRecord.latest : 0) + 1;
    const intentWritten = await writeCommitIntent(io, p, {
        book,
        chapter: n, groundedUpdates, cognitions: cognitionResult?.added ?? [], now,
        minVersion: intentMinVersion,
    });
    try {
        await updateJson(io, p.meta, async (latest) => {
            if (latest === undefined || latest === null || typeof latest !== 'object') {
                throw new GateRejectionError(`书目不存在（提交中途被删？）：${p.meta}`);
            }
            // TOCTOU 复验：判定段到落盘之间，批准指纹若被换纲/撤销（并发 save_chapter），
            // 本次提交依据的批准已失效——在重放里用最新 approvals 对快照指纹，漂移即拒。
            const snapshotPrint = novel.approvals?.outlinePrints?.[String(n)];
            if (typeof snapshotPrint === 'string' && !force) {
                const latestPrint = latest.approvals?.outlinePrints?.[String(n)];
                if (latestPrint !== snapshotPrint || latest.approvals?.outline?.[String(n)] !== true) {
                    throw new GateRejectionError(`第${n}章细纲批准在提交窗口内被变更（换纲或撤销）——本次提交依据已失效，请重新 briefing 后再写`);
                }
            }
            const latestPrev = latest.chapters?.[String(n)];
            const names = (latestPrev?.files ?? []).map((f) => f.file.split('/').pop() ?? '');
            version = nextVersion(names, n);
            const body = `${normContent.trimEnd()}\n`;
            for (let attempt = 0; ; attempt += 1) {
                rel = p.chapterFile(n, title, version);
                try {
                    await io.writeText(rel, body, 'create');    // 永不覆盖已有版本
                    break;
                } catch (error) {
                    if (!isVersionConflict(error)) throw error;
                    const existing = await io.readText(rel);
                    // 撞上自己上一轮重放写的那一份（逐字相同）→ 认领，不另开版本
                    if (existing === body) break;
                    if (existing === null || attempt >= 50) throw error;
                    // 孤儿版本文件：上一轮崩溃在正文落盘后、novel.json 落盘前，索引里
                    // 没有它，nextVersion 每次都算出同一号——不跳号这一章会被永久卡住
                    // （create 恒冲突）。跳到下一号落盘；孤儿文件保留不删（永不覆盖
                    // 纪律不变），回执里显形，作者可自行核对清理。
                    version += 1;
                    orphanVersionSkipped = true;
                }
            }
            const record = chapterRecord(latestPrev, {
                title: title.trim(), version, file: rel, chars: auditResult.chars, summary: summary.trim(),
                gate: gateRecord,
                beat: BEAT_TYPES.includes(beat) ? beat : undefined,
                keyLines: keptKeyLines.length > 0 ? keptKeyLines : undefined,
                sourceRefs,
            });
            if (!latest.chapters || typeof latest.chapters !== 'object') latest.chapters = {};
            latest.chapters[String(n)] = record;
            // 回退收敛：本章若是回退归档的旧线章，这次重写让它回到现行线——移出归档集；
            // 归档集清空 = 回退事务自然结束（rollbackPoint 一并撤掉）。
            unarchiveChapter(latest, n);
            // 成功落盘 = 本章熔断计数归零（既有语义，测试钉死：即使写入窗口里并发通道把
            // 同章计数抬到 5 也一并清零，见 test/batch5.test.mjs「成功合入」用例）。
            // recordSuccess 已清内存快照；这里按章键无条件删，别章键与其它并发字段不动。
            const gf = { ...(latest.gateFailures ?? {}) };
            delete gf[String(n)];
            delete gf[`${n}:last`];
            latest.gateFailures = gf;
            // 阶段推进与落盘绑定：驳回路径绝不推 stage（E2 回归验证——被驳的章把
            // topic 推成了 writing）。advanceStage「只前进」，重放幂等。
            advanceStage(latest, 'writing');
            // 跨章节奏状态（②）：按章号覆盖本章那一条（不可变记录，无计数算术）。
            if (pacing?.record !== null && pacing?.record !== undefined) {
                latest.pacing = { ...(latest.pacing ?? {}) };
                latest.pacing.chapters = { ...(latest.pacing?.chapters ?? {}), [String(n)]: pacing.record };
            }
            // 质量债（⑦）：本章欠的账落进 novel.json.quality.debts，按章号覆盖（空债也覆盖：
            // 重写干净了，旧账必须清零）。allDebts = 门禁产生的债 + 调用方追加的债。
            // ⚠️ noai 扣分**不进债表**：noai 是落盘之后扫的（提前扫会把「扫描抛错」从假阴性
            // 变成整章不落盘），且没有累积语义。
            latest.quality = { ...(latest.quality ?? {}), debts: accumulateDebt(latest.quality?.debts, n, allDebts) };
            latest.updatedAt = new Date().toISOString();
            // 内存对象同步（落盘后的护栏派生 / 索引续建 / 回执进度卡都读它）
            novel.chapters[String(n)] = record;
            unarchiveChapter(novel, n);
            // pruned 台账溢出逐出不是静默事件：单章修订超 files(100)+pruned(200) 版才会发生，
            // 逐出的条目文件名从此无法对账——审计留痕（重放外），repair 面的 evictedHistory 才有源头。
            evictedDelta = (record.prunedEvicted ?? 0) - (latestPrev?.prunedEvicted ?? 0);
            savedRecord = record;
            return { value: latest, result: latest };
        });
    } catch (error) {
        // 本次落盘在 meta 写成功前就被拒/失败：意图作废（不能让下次提交把它当
        // 未完成提交去重放账本——正文与索引都没进 novel.json）。
        if (intentWritten) {
            // 清除失败不掩盖主错误：残留意图下次提交会被幂等重放并清掉。
            await safeClearCommitIntent(io, p, { book, chapter: n });
        }
        throw error;
    }
    if (orphanVersionSkipped) {
        softWarnings.push(`第${n}章发现未入索引的孤儿版本文件（多半是上次写章中途崩溃留下的），本次已跳号落到 v${version}，孤儿文件保留未删——可核对正文目录后自行清理`);
        await audit(io, p, 'chapter/orphan-version-skipped', { chapter: n, version });
    }
    if (evictedDelta > 0) {
        await audit(io, p, 'chapter/pruned-evicted', { chapter: n, evicted: evictedDelta, total: savedRecord?.prunedEvicted ?? 0 });
    }

    // 批注重定位（正文版本定下来才能重锚）：内部自带降级（console.warn + 返回错误明细，
    // 永不抛——注是加分面，正文与索引已落盘才是真相）。
    await tryReanchorChapterAnnotations(io, p, { chapter: n, version, content: normContent });

    // ⑦b 账本持久化（facts/认知）——挪到 novel.json **之后**并降级显形：判定段到落盘
    // 之间的并发窗口里（novel_ledger update / 面板）别人追加了同章同键的新值时，此前在
    // 正文已落盘后抛「账本冲突，未保存」——假话（正文与章节索引其实已落盘），失败重试
    // 还会从同一快照算出同一个 vN 撞 create。现在与面板保存同款：正文已保存 + 显形警告
    // + 审计留痕，下一章内容门禁会按缺失的账本行拦出矛盾，作者用 novel_ledger update 对齐。
    // 判定段的**事前**账本冲突闸（⑤.2 ledger-conflict，throw 在正文落盘之前）语义不变。
    const ledgerFailureNotes = [];
    if (nextFacts.length > 0) {
        try {
            // facts 读→改→写收口 updateJson：在**最新**账本上重放 applyFactUpdates——
            // 同值幂等跳过（版本冲突重放不产生重复行）；无新增行返回 undefined 不写盘。
            await updateJson(io, p.facts, (cur) => {
                const re = applyFactUpdates(Array.isArray(cur) ? cur : [], groundedUpdates, { chapter: n, now });
                if (re.conflicts.length > 0) {
                    throw new Error(re.conflicts.map((c) => c.reason).join('；'));
                }
                return re.added.length > 0 ? { value: re.facts } : undefined;
            });
        } catch (error) {
            ledgerFailureNotes.push(`账本未回写：${String(error?.message ?? error)}——第${n}章正文已保存，请用 novel_ledger update 手工对齐`);
            try { await audit(io, p, 'write_chapter/ledger_degraded', { chapter: n, by: committedBy }); } catch { /* 旁证 */ }
        }
    }
    // 认知账本持久化：与事实账本同档（有新增才写盘）。收口 updateJson：在**最新**账本上
    // append + 按完整行键去重（subject|verb|info|chapter，不含 ts）。重放幂等。
    if (cognitionResult !== null && cognitionResult.added.length > 0) {
        try {
            await updateJson(io, p.cognition, (cur) => {
                const base = Array.isArray(cur) ? cur : [];
                const seen = new Set(base.map((r) => [r?.subject, r?.verb, r?.info, r?.chapter].join('\u0000')));
                const fresh = cognitionResult.added.filter((r) => {
                    const k = [r.subject, r.verb, r.info, r.chapter].join('\u0000');
                    if (seen.has(k)) return false;
                    seen.add(k);
                    return true;
                });
                return fresh.length > 0 ? { value: [...base, ...fresh] } : undefined;
            });
        } catch (error) {
            ledgerFailureNotes.push(`认知账本未回写：${String(error?.message ?? error)}——第${n}章正文已保存`);
        }
    }

    // 账本全部落盘才清提交意图；有失败笔记则保留日志，下次提交自动重试恢复。
    // 清失败**不许把「正文/账本都已落盘」的成功报成失败**——降级成可见 warning：
    // 残留意图会在下次提交时被幂等重放并清掉（同值跳过、认知按行键去重）。
    if (intentWritten && ledgerFailureNotes.length === 0) {
        const cleared = await safeClearCommitIntent(io, p, { book, chapter: n });
        if (!cleared) {
            softWarnings.push(`第${n}章的提交事务日志未能清除（正文与账本都已落盘）——残留意图会在下次提交时被幂等重放并清掉，不影响本章内容`);
        }
    }
    // 本次提交结束：在飞登记摘掉（意图若仍留在盘上——账本写失败——下次提交会重放它）。
    releaseCommitIntent(book);
    // ── 护栏自动派生（#1，2026-12 数据驱动）──────────────────────────────────
    // 埋点统计：规划式护栏（阶梯/可核验条款/弧线基线）默认全关、多数书没装、
    // 150 章长书里全零护栏的也不少见，而漂移恰好随长度放大。根因是护栏要人从零手排——本挂载把它
    // 降成派生行为：写第 1–3 章时（此时大纲/世界书/人物卡按九阶段已落）若护栏全缺，从源
    // 文件自动派生**可删改**默认值（只补缺不覆盖，作者删改即权威）。与索引续建同档：
    // 派生失败**绝不**把成稿报成失败（派生面是加分项，正文/账本已落盘才是真相）。
    // 只在前 3 章跑：幂等（seed 面只补缺失），跑过即成，不每章重复读源。
    let guardrailNote = '';
    if (n <= 3) {
        try {
            const seed = await seedGuardrails({ io, p, novel });
            if (seed.seeded.ladders || seed.seeded.arcs || seed.seeded.terms) {
                const parts = [
                    seed.seeded.ladders ? `阶梯 ${seed.added.ladders.length} 线` : '',
                    seed.seeded.arcs ? `弧线基线 ${seed.added.arcs.length} 条` : '',
                    seed.seeded.terms ? `可核验条款 ${seed.added.terms.length} 条` : '',
                ].filter((x) => x !== '');
                guardrailNote = `护栏已自动派生（可删改）：${parts.join('；')}——删掉某条即停用，后续写章简报/内容门禁随台账生效；novel_project guardrail_seed 可在源更新后重跑。`;
            }
        } catch (error) {
            console.warn(`[novel-forge] 第 ${n} 章护栏自动派生降级（不影响成稿）：${error?.message ?? error}`);
        }
    }

    // 去 AI 味只扫一次，审计日志与返回值复用同一结果
    // 本书文风白名单（作者登记的「别拦这些写法」字面串）：八维与句式判据扫描前掩码，
    // 读不到/读坏按空——掩码是加分项，坏了不阻断成稿（同 styleBaseline 同档）。
    let styleWhitelist = [];
    try { styleWhitelist = (await io.readJson(p.styleWhitelist)) ?? []; } catch { styleWhitelist = []; }
    if (!Array.isArray(styleWhitelist)) styleWhitelist = [];
    const noai = scanAiFlavor(normContent, { topK: config.scanTopK, whitelist: styleWhitelist });
    // 跨章判据的结论并进 topIssues（模型读回执时与八维问题一处看，不另开一条通道）。
    // 分数不动：跨章频次不进八维加权（WEIGHTS 恒为 1 是被测试钉死的红线）。
    if (cross?.issues?.length > 0) {
        noai.topIssues = [...noai.topIssues, ...cross.issues.map((x) => `跨章：${x}`)];
    }
    // 句式腔调判据（report-only）：并进 topIssues 让模型在回执里看得见，同 cross 一档；
    // 不进八维加权（红线）、不落质量债（判据未经语料校准，同 styleGate.reason 档位）。
    const phrases = scanNoaiPhrases(normContent, { whitelist: styleWhitelist });
    if (phrases.issues.length > 0) {
        noai.topIssues = [...noai.topIssues, ...phrases.issues.map((x) => `句式：${x}`)];
    }
    // ⚠️ 到这里**正文、账本、索引都已成功落盘**：这条审计行写失败（并发 appendLine
    // 版本冲突等）不能把整章报成失败——那会让调用方（含批量起草）重试出重复版本。
    // 宁可少一条审计，也不能假阴性。与 rememberSession 同一条静默降级语义。
    try {
        await audit(io, p, 'write_chapter/saved', {
            chapter: n, version, file: rel, chars: auditResult.chars,
            // forced 反映「本次是否 force 放行过任何门禁」：细纲已批准时 gateChapterWrite
            // 恒 false，跳章 force 从 gapForced 进来——否则审计流按 forced 过滤是假阴性。
            forced: gate.forced || gapForced === true,
            // dialogueRatio 随 saved 行落审计（与 noaiScore 同一行、同一次解析）：趋势面要判
            // 「对话占比区间内持续下滑」，此前它只在工具回执里一次性出现、没进任何序列。
            noaiScore: noai.score, quoteConverted, by: committedBy,
            dialogueRatio: auditResult.dialogueRatio,
        });
    } catch (error) {
        console.warn(`[novel-forge] 第 ${n} 章已落盘但 saved 审计写入失败（不影响成稿）：${error?.message ?? error}`);
    }

    // ── 检索索引自动续建（把「回溯用摘录」的前提变成代码强制）────────────────
    // 纪律说「回溯前文用 novel_search 摘录，别整章 read」，但这句话只在**索引跟得上**时成立：
  // 索引缺本章 → 召不回 → 模型退回整章读（in_tok 13 万级的来源就是整章捞正文）。
    // 所以落盘后立刻把这一章增量收进索引，让"先记得 build"这个自觉环节从链上消失。
    // 与 saved 审计同一档：索引是派生物，写失败**绝不**把成稿报成失败（假阴性会诱导
    // 调用方重试，批量路径尤其危险——重试出的是重复版本）。
    let indexNote;
    try {
        // 检索向量层（search.embedding）：**同步路径只建词法索引**——
        // 嵌入是网络调用（一批 16 段、60s 超时、最多重试 2 次 → 最坏一轮 180s），
        // 放在同步路径上等于让成稿为一个「派生缓存」等三分钟（M4 修复）。
        // 向量回填改后台旁路（fireVecBackfill，与 fireLedgerExtract 同款纪律）：
        // kNN 通道落后一两个版本只影响「新章的语义召回」，不影响召回正确性。
        // 索引续建与 build 共用 indexChapters 单一实现，向量层不能只在手动 build 里跟上，
        // 否则每写一章 kNN 通道就落后一章。失败/未配置都只是「没嵌入」，绝不影响成稿。
        const idx = await indexChapters({
            io, p, book, novel, only: [n],
            embed: null, // 显式不带向量：同步只建词法索引（见上）
        });
        indexNote = idx.ok
            ? `检索索引已续建：第${n}章 ${idx.added + idx.updated} 块（全库 ${idx.indexedChapters} 章 / ${idx.chunks} 块）`
            : `检索索引未更新（${idx.reason}）——回溯前文请先 novel_search build，不要整章 read`;
        if (!idx.ok) console.warn(`[novel-forge] 第 ${n} 章索引续建降级（不影响成稿）：${idx.reason}`);
        if (idx.ok) {
            // 后台回填向量：串行排队、吞异常、不阻塞成稿（派生物，失败下次 build 重试）
            if (embedConfigFromSearch(config) !== null) {
                // 回执里说清「语义召回稍后跟上」——不谎报「已就绪」，也不让作者以为没生效
                indexNote += '；向量回填在后台进行（语义召回稍后跟上）';
            }
            fireVecBackfill({ io, p, book, chapters: [n], config })
                .then((r) => {
                    if (r?.embed?.note) console.warn(`[novel-forge] 第 ${n} 章向量回填未完全生效：${r.embed.note}`);
                })
                .catch(() => {});
        }
    } catch (error) {
        indexNote = '检索索引未更新（建索引异常）——需要时手动 novel_search build';
        console.warn(`[novel-forge] 第 ${n} 章索引续建抛错（不影响成稿）：${error?.message ?? error}`);
    }

    // ── 自动打标（G1 语义层收尾）────────────────────────────────────────────
  // 索引续建只收正文块，语义标签仍要模型来贴——annotate 是纯手动动作，上大多
    // 数块永远没标签，标签增强检索就形同虚设。落盘后对**本章**新块后台补标（封顶
    // 4 块、连续失败即停，config.search.autoAnnotate=false 可整体关）。
    // fire-and-forget：绝不阻塞成稿返回，也绝不把失败抛回提交链（引擎不可用、
    // sqlite 缺席都只是「没打上标」，与索引续建同一降级档）。
    let autoAnnotate = null;
    // isAvailable 是**调用时**探测（装配期不可信，见 engine.js 注释）——提交发生在运行时，
    // 这里探测是准的；MCP 独立模式（无模型服务）由此静默跳过，indexNote 不谎报「已排队」。
    if (engine !== null && engine.isAvailable?.() !== false && config?.search?.autoAnnotate !== false) {
        autoAnnotate = fireAutoAnnotate({ io, p, book, chapter: n, engine });
        if (autoAnnotate !== null) indexNote += '；新块的语义标签正在后台补标（自动打标已排队）';
    }

    // 进度卡（方向1：汇报走代码强制）——总章数 / 账本条数 / 在册伏笔数 / 待批提案数 /
    // 下一章依据，全部由工具在**落盘后**现算。模型章末交付爱「自数自抄」，历史消息里的
  // 旧数字（如已被应用的提案）会一路抄下去（第 45/48/49 章应用两天后第 50–57 章
    // 仍报「三枚待审」）。这些事实由本工具产出，模型只转述，不再自己数。
    const nextChapter = n + 1;
    const nextOutlineText = await io.readText(p.chapterOutline(nextChapter));
    const progress = {
        chapters: Object.keys(novel.chapters ?? {}).length,
        facts: nextFacts.length,
        openForeshadows: foreshadows.filter((f) => f.payoffChapter === null).length,
        pendingProposals: (novel.proposals ?? []).filter((x) => x?.status === 'pending').length,
        nextChapter,
        nextOutlineReady: novel.approvals?.outline?.[String(nextChapter)] === true && nextOutlineText !== null,
    };

    // 会话疲劳（0.18.0 重写判据）：只测**同口径**的首稿信号——会话内逐章变短（主判据）
    // 与本会话首稿 vs 其它会话首稿（水平判据），外加连写章数兜底。旧版拿首稿均值除成稿
  // 基线，门禁越起作用比值越低，183 章样本实测第 1 章落盘就误报（详见 lib/health.js）。
    // 体检是旁证：读不到审计/无会话 id 一律跳过，绝不阻断写作。
    if (io.sessionId) {
        try {
            // 简报包体量传真实配置值（体量估算的第二大项；缺省与 config 默认一致）
            const fatigue = sessionFatigue(await io.readText(p.audit), io.sessionId, {
                briefingChars: config.contextBudgetChars,
            });
            if (fatigue.sessionFirstAvg !== null) {
                progress.session = {
                    chapters: fatigue.sessionChapters,
                    firstAvg: fatigue.sessionFirstAvg,
                    firstSeries: fatigue.sessionFirstSeries,
                    bookFirstAvg: fatigue.bookFirstAvg ?? 0,
                    referenceChapters: fatigue.referenceChapters,
                    // 首稿被门禁驳回过的章数（0.21.x）：>0 才配说「首稿≠成稿」——
                    // 本章一次过时首稿就是成稿，说「不是成稿」是自相矛盾。
                    rejectedFirstDrafts: fatigue.rejectedFirstDrafts ?? 0,
                    ...(fatigue.warn ? { warn: fatigue.warn, level: fatigue.level } : {}),
                    ...(fatigue.contextEst ? { contextEst: fatigue.contextEst } : {}),
                };
            }
        } catch { /* 旁证缺失不阻断 */ }
    }

    // 细纲的格式硬要求（末段断在破折号上）没进任何机审判定——这里补一条纯文本提醒。
    const dashNote = dashEndingNote(outline ?? '', content);

    return {
        path: rel, version, chars: auditResult.chars, forced: gate.forced || gapForced === true,
        progress,
        indexNote,
        // 引号规范实况（GB/T 15834—2011）：quoteConverted = 本次落盘前自动转换的直角
        // 引号数；audit.cornerQuotes = 机审文本上的残留数（入口已转换 → 恒 0，保留字段
        // 兼容 0.19.2 的机审判定配置 quoteStyle——它只在文本绕过入口直进机审时才可能非零）。
        quoteConverted,
        addedFacts: added.map((f) => ({ entity: f.entity, key: f.key, value: f.value, chapter: f.chapter, status: f.status ?? 'confirmed', note: f.note ?? '', ...(f.evidence !== undefined ? { evidence: f.evidence } : {}) })),
        // 认知账本（⑤.3）：本次追加的行 + 倒退显形。addedCognition 恒给（空数组也占位），
        // schema 与返回值逐字段一致。
        addedCognition: (cognitionResult?.added ?? []).map((r) => ({ subject: r.subject, verb: r.verb, info: r.info, chapter: r.chapter })),
        cognitionRegressions: cognitionResult?.regressions ?? [],
        audit: {
            chars: auditResult.chars, paragraphCount: auditResult.paragraphCount,
            avgParagraphChars: auditResult.avgParagraphChars, sentenceCount: auditResult.sentenceCount,
            dialogueRatio: auditResult.dialogueRatio,
            endingHook: { ...auditResult.endingHook },
            repetition: { ...auditResult.repetition },
            coverage: { terms: auditResult.coverage.terms, missing: auditResult.coverage.missing },
            latinRuns: auditResult.latinRuns ?? [],
            cornerQuotes: auditResult.cornerQuotes ?? 0,
        },
        noai: { score: noai.score, level: noai.level, topIssues: noai.topIssues },
        // 质量债（⑦）：本章欠的账——有级别、有来源代码。level 是本章最重的一档
        // （none/minor/major/hard），一眼能懂；items 是明细。
        // 回执里的 warnings 仍是**逐条人话**（模型读那个），这里是**可核算的状态**
        // （工具与书级视图读那个）——两者同源，不各记一份。
        qualityDebt: {
            level: worstLevelOf(allDebts),
            items: allDebts.map((d) => ({ code: d.code, level: d.level, message: d.message })),
        },
        contentGate: {
            ok: cgate.ok,
            blocking: cgate.blocking.map((b) => b.message),
            warnings: cgate.warnings.map((w) => w.message),
            // 豁免留痕（不变量 17：被豁免的信号必须可见，不能静默消失）
            ...(cgate.waivedCount > 0
                ? { waived: cgate.waivedCount, waivedItems: cgate.waivedItems.map((w) => `${w.code}:${w.fingerprint}`) }
                : {}),
        },
        ...(gmetrics.available === true ? {
            gate: {
                coverage: gmetrics.coverage,
                ...(gmetrics.drift === null ? {} : { drift: gmetrics.drift }),
                missedScenes: gmetrics.missedScenes,
                bannedHits: gmetrics.bannedHits,
                passed: gmetrics.passed,
            },
        } : {}),
        warnings: [
            ...verdict.warnings,
            ...(dashNote === null ? [] : [dashNote]),
            ...cgate.warnings.map((w) => w.message),
            ...softWarnings,
            ...ledgerFailureNotes,
            ...(cognitionResult?.regressions ?? []),
            ...keyLineNotes,
            ...(cgate.ok ? [] : cgate.blocking.map((b) => `已 force 放行内容门禁：${b.message}`)),
        ],
        // 逐字关键行实况（可选输入才出；kept 随章节索引留存，broken 是告警面）：
        // 全部定位成功 = kept 非空 broken 空；一条都没给 = 无本键（工具面 schema 同档可选）。
        ...(keptKeyLines.length > 0 || brokenKeyLines.length > 0
            ? { keyLines: { kept: keptKeyLines, broken: brokenKeyLines } }
            : {}),
        reminders: [
            '章末修订走 novel_propose（提案制，不直接覆盖已存版本）',
            '新设定及时 novel_worldbook add 固化',
            ...((guardrailNote !== '') ? [guardrailNote] : []),
            `下一章从 novel_outline save_chapter（第${n + 1}章）开始`,
        ],
    };
}

// ── 自动打标的 fire-and-forget 封装 ──────────────────────────────────────────
//
// 每本书同时只跑一个任务：批量起草多章串行提交会连续触发，上一轮没跑完时本轮
// 直接跳过（返回 null，indexNote 也就不加「已排队」），剩余未标块等下一次落盘再补。
// promise 挂在模块级 Map 上，测试经 pendingAutoAnnotate(book) 等它落定；任务自身
// 吞掉一切异常（console.warn 留痕）——**裸 rejection 在宿主进程是 fatal**
//（engine.js「裸 rejection 是 unhandled」同一条纪律），这里绝不让它飞出去。

const autoAnnotateInFlight = new Map();

function fireAutoAnnotate({ io, p, book, chapter, engine }) {
    if (autoAnnotateInFlight.has(book)) return null; // 上一轮还在跑：本轮跳过
    const task = (async () => {
        try {
            let r;
            try {
                r = await autoAnnotateChapter({ io, p, book, chapter, engine });
            } catch (error) {
                console.warn(`[novel-forge] 第 ${chapter} 章自动打标失败（不影响成稿）：${error?.message ?? error}`);
                r = { ok: false, annotated: 0, reused: 0, calls: 0, deduped: 0, remaining: null, reason: String(error?.message ?? error) };
            }
            // 失败也必须落审计：落盘回执已经说过「自动打标已排队」，只 warn 不留痕的话，
            // 作者/模型视角是「排队了 → 没了」，检索停在纯词法档却无线索（静默失效不许可）。
            const failedList = Array.isArray(r.failures) ? r.failures : [];
            // 部分失败也算失败：只要本次有块没打上（哪怕另几块成功/缓存命中），
            // 审计行就必须带失败明细，不能只记一句成功让丢块悄悄消失。
            const failed = !r.ok || failedList.length > 0 || (r.calls > 0 && r.annotated === 0);
            if (r.annotated > 0 || failed) {
                try {
                    await audit(io, p, 'search/auto-annotate', {
                        chapter, annotated: r.annotated, remaining: r.remaining,
                        ...(failed ? { ok: false, reason: r.reason
                            ?? (failedList.length > 0
                                ? `${failedList.length} 块打标失败：${failedList[0]}`
                                : `打标 ${r.calls} 次全部失败`) } : {}),
                        ...(failedList.length > 0 ? { failures: failedList } : {}),
                    });
                } catch { /* 审计失败不影响打标成果 */ }
            }
            return r;
        } finally {
            autoAnnotateInFlight.delete(book);
        }
    })();
    autoAnnotateInFlight.set(book, task);
    return task;
}

/** 测试/诊断：本书自动打标任务的在飞 promise（没有则 null）。 */
export function pendingAutoAnnotate(book) {
    return autoAnnotateInFlight.get(book) ?? null;
}
