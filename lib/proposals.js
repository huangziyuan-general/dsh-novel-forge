// lib/proposals.js — 提案（修订稿）的共享实现。
//
// 为什么单独一层：本插件的「修订已存章节」走提案制——先落提案文件、不改正文，
// 用户确认后 apply 才生成新版本（旧版永远保留）。
//
// 关键设计（对齐 @ethanyoq/dsh-ai-novel-writer 的门禁思路）：
//   · **工具面只暴露 propose / list** —— 模型能做的就这些；
//   · **apply / discard / prune 不进工具面**，只从 REST 端点（面板按钮）进入。
//   → 「批准钥匙」因此是**工具层保证**的，不依赖 persona 自觉，模型无法自己批自己。
//
// 为什么不给工具面加 discard（T5，写在这里免得后人再想加）：模型「清掉自己提的旧提案」
// 这个需求已经由**代码**满足了——apply 先比基线（提案登记时的 baseVersion，存量提案退回
// 时间戳兜底），陈旧的当场被标 superseded 并抛出可执行错误，模型不必也不能靠 discard 收尾；
// 反过来真开了 discard，等于让模型能抹掉待批记录，「批准钥匙归用户」的门禁就漏了一角。
// （test/smoke.test.mjs 有一条 deepEqual(actions, ['propose','list']) 锁着这条不变式。）
//
// 一份逻辑两层共用：工具（lib/tools/propose-tools.js）与 REST（lib/server-api.js）
// 都调这里的函数，避免"两边各写一遍 apply"漂移。

import { pathsFor, chapterRecord, chapterRelPath, containedBookPath, effectiveCharConfig } from './store.js';
import { canonLockConflicts, canonLocksStrict } from './canon-locks.js';
import { nextVersion } from './versioning.js';
import { tryReanchorChapterAnnotations } from './annotation-io.js';
import { advanceStage } from './gate.js';
import { computeAudit, auditVerdict, chapterCharTarget } from './audit.js';
import { contentGate } from './content-gate.js';
import { contractFor } from './scene-contract.js';
import { computeGateMetrics } from './gate-metrics.js';
import { normalizeQuotes } from './punctuation.js';
import { auditLine, updateJson, isVersionConflict } from './fsio.js';
import { indexChapters, fireVecBackfill } from './index-store.js';
import { unarchiveChapter } from './rollback-tx.js';
import { chapterImpactReport, chapterSourceRefs } from './impact-io.js';
import { applyFactUpdates, validateFactEvidence } from './ledger.js';
import { applyCognitionUpdates } from './cognition.js';
import { sha256, computeBasis } from './basis.js';
import { rewriteGuard } from './rewrite-guard.js';
import { createBackup } from './backup-io.js';
import { writeCommitIntent, safeClearCommitIntent, recoverCommitJournal, releaseCommitIntent } from './commit-journal.js';
import { buildThreeWayMerge, mergedText } from './paragraph-merge.js';
import { applyTextPatches, PATCH_SEMANTIC_NOTE } from './polish.js';

/** 写一条审计（actor 由调用方给：工具=agent，REST=user）。 */
async function writeAudit(io, p, action, detail, actor) {
    await io.appendLine(p.audit, auditLine(action, detail, actor));
}

/** 提案 id 收口（外部审计 ）：id 直接拼进读路径 `${book}/.novel/proposals/${id}.json`，
 *  而 novel.json.proposals[] 是数据文件——被污染的 id（../ 等）可越出提案目录读任意 JSON。
 *  生成侧形状固定（P{章}-{base36}-{4位}），白名单收紧到 alnum/_- 且限长。 */
const PROPOSAL_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
export function validProposalId(id) {
    return typeof id === 'string' && PROPOSAL_ID_RE.test(id);
}

/** 读书；不存在则抛出可读错误。 */
async function mustReadBook(io, book) {
    const p = pathsFor(book);
    const novel = await io.readJson(p.meta);
    if (novel === null) throw new Error(`书目不存在：「${book}」。先用 novel_project action=init 创建。`);
    novel.proposals = novel.proposals ?? [];
    return { p, novel };
}

/** 提案的对外投影（去掉 content，列表不该把整章正文塞进响应）。 */
function proposalView(x) {
    return { id: x.id, chapter: x.chapter, status: x.status, createdAt: x.createdAt };
}

/**
 * 落一份修订提案（三个调用方共用：propose 工具 / polish 工具 / 旁路引擎的润色与校对）。
 *
 * 为什么要抽出来：提案落盘是「写提案文件 + 登记索引 + 存书 + 审计」四步，
 * 少一步就会出现「面板看不到的幽灵提案」或「索引里有、文件不在」的坏状态。
 * 一处实现，三处调用。
 *
 * @returns {{id, chapter, status:'pending', createdAt}}
 */
export async function submitRevisionProposal(io, book, { chapter, content, reason = '', actor = 'agent', type = 'content', patches = null, expectedBaseVersion = undefined }) {
    const p = pathsFor(book);
    // 提案 id 带随机后缀：纯毫秒时间戳（base36）在同一毫秒内提交两份提案会撞 id
    const id = `P${chapter}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const createdAt = new Date().toISOString();
    // 引号规范（GB/T 15834—2011）：提案内容就是将来 apply 的正文——入库前先规范，
    // 应用侧（applyProposal 写盘）再兜一道幂等转换，旧提案也一并覆盖。
    const norm = normalizeQuotes(String(content));
    // T2 同章去重：同章已有待批提案时**拒绝**，不让两条互相矛盾的 pending 一起摆在面板上
  // 。
    // 判定分两段，各司其职：
    //   · 入口快照 = 「提交那一刻」的判定（与 proposeRevision 的字数上下限同层语义）；
    //   · 登记时复核 = 用户在这中间把它应用/丢弃了，本次提交不该被一条已终态的陈旧记录卡死。
    // 本次调用窗口内**由别的通道**并发登记的同章提案不拦：那是幽灵提案防线守的另一类竞态
    // （见 test/batch5.test.mjs 的并发登记用例），它也不会让「两条都基于旧版」的语义成立。
    const preexisting = new Set(
        ((await io.readJson(p.meta))?.proposals ?? [])
            .filter((x) => x?.chapter === chapter && x?.status === 'pending')
            .map((x) => x.id),
    );
    // H2 修复（根因版）：novel.json 的读-改-写走**读时捕获版本 + 冲突重放**。
    // 0.13.6 那版靠 writeJson 默认的 'auto'（stat 完立刻写）自称全链路守卫，实际拦不住
    // 并发登记：两头都从同一份索引出发，后写的把先写的提案条目整体抹掉 → 幽灵提案
    // （提案文件在、索引没了，面板再也看不到它）。
    const { result } = await updateJson(io, p.meta, async (novel) => {
        if (novel === undefined) throw new Error(`书目不存在：「${book}」。先用 novel_project action=init 创建。`);
        const rec = novel.chapters?.[String(chapter)];
        if (rec === undefined) throw new Error(`第${chapter}章尚未保存——初稿直接走 novel_write_chapter，无需提案`);
        if (expectedBaseVersion !== undefined && rec.latest !== expectedBaseVersion) {
            const current = Number.isInteger(rec.latest) ? `v${rec.latest}` : '未知版本';
            throw new Error(`提案基于 v${expectedBaseVersion}，本章当前已是 ${current}——请重新读取正文后再提交`);
        }
        const blocker = (novel.proposals ?? []).find((x) => preexisting.has(x?.id) && x.status === 'pending');
        if (blocker !== undefined) {
            const based = Number.isInteger(blocker.baseVersion) ? `基于 v${blocker.baseVersion}` : '基线未知（旧提案）';
            throw new Error(`第${chapter}章已有待处理提案 ${blocker.id}（${based}）——请先在面板应用或丢弃，再提新的`);
        }
        // T1 层1 · 预留基线：记下本提案依据的正文版本（章记录的 latest），**文件与索引两处都写**。
        // 取的是这一次读到的 novel.json，与索引同一次写回——基线不会与被登记的条目错位。
        // 没有 latest（异常记录）时落 null：apply 侧退回时间戳兜底判定。
        const baseVersion = Number.isInteger(rec.latest) ? rec.latest : null;
        const proposal = {
            id, book, chapter, reason, status: 'pending', createdAt, baseVersion,
            content: norm.text.trimEnd(),
            quoteConverted: norm.converted,
            // 1.6.x：patch 类型提案保留补丁清单与语义检查边界（content 仍是**应用后的完整文本**，
            // 因此预览/三路合并/apply 通道完全不变；patches 只作审计与事后核对）。
            ...(type === 'patch' ? { type: 'patch', patches, semanticCheck: 'unverified', semanticNote: PATCH_SEMANTIC_NOTE } : {}),
        };
        // 提案文件先落（固定 id → 重放时是同内容幂等覆盖，不会产生第二份）
        await io.writeJson(p.proposal(id), proposal);
        novel.proposals = novel.proposals ?? [];
        novel.proposals.push({ id, chapter, status: 'pending', createdAt, baseVersion });
        novel.updatedAt = createdAt;
        return { value: novel, result: { id, chapter, status: 'pending', createdAt, baseVersion } };
    });
    await writeAudit(io, p, 'propose/create', { id, chapter, reason }, actor);
    return result;
}

/**
 * 提交修订提案（模型可用）。只写提案文件，**不动正文**。
 * @returns {{book, action:'propose', id, chapter, status:'pending'}}
 */
export async function proposeRevision(io, book, args, config) {
    const { novel } = await mustReadBook(io, book);

    if (!Number.isInteger(args.chapter)) throw new Error('propose 需要正整数 chapter');
    const rec = novel.chapters?.[String(args.chapter)];
    if (rec === undefined) throw new Error(`第${args.chapter}章尚未保存——初稿直接走 novel_write_chapter，无需提案`);
    // 乐观锁（content / patch 通用）：模型读到正文 → 提交提案之间可能隔着很长一段时间，
    // 期间用户可能已经应用了别处的修订。先按「这一次读到的 latest」快拒，省掉补丁应用与
    // 门禁的无效计算；登记时 submitRevisionProposal 的 expectedBaseVersion 再做一次 CAS 复核，
    // 覆盖「快拒通过 → 登记落盘」这段窗口。
    if (Number.isInteger(args.base_version) && args.base_version !== rec.latest) {
        const current = Number.isInteger(rec.latest) ? `v${rec.latest}` : '未知版本';
        throw new Error(`提案基于 v${args.base_version}，本章当前已是 ${current}——请重新读取正文后再提交`);
    }
    const patches = Array.isArray(args.patches) ? args.patches : null;
    const hasContent = typeof args.content === 'string' && args.content.trim() !== '';
    if (patches !== null && hasContent) {
        throw new Error('content 与 patches 只能二选一：整章修订用 content，局部修补用 patches');
    }
    if (!hasContent && patches === null) {
        throw new Error('propose 需要 content（修订后的整章正文）或 patches（补丁列表 { find, replace }）');
    }
    // patch 类型（1.6.x）：补丁在**提交时**就对基线稿应用成完整文本，应用通道因此
    // 完全复用（content 预览/三路合并/apply/staleness 全不变）。任何一条补丁定位失败、
    // 区间重叠或修改比例超限都抛错 → 整份提案不落盘（原子，无半成品）。
    let patchInfo = null;
    let nextContent = args.content;
    if (patches !== null) {
        const rel = chapterRelPath(rec, book);
        if (rel === null) throw new Error(`第${args.chapter}章正文路径越出书目录，补丁无法定位（先 novel_project repair 对账）`);
        const baseText = await io.readText(rel);
        if (baseText === null) throw new Error(`第${args.chapter}章正文文件缺失：${rel}`);
        const applied = applyTextPatches(baseText, patches);
        nextContent = applied.text;
        patchInfo = {
            patches: applied.patches,
            count: applied.patches.length,
            touchedChars: applied.touchedChars,
            touchedRatio: applied.touchedRatio,
        };
    }
    // 引号规范先行（0.20.0）：机审跑在规范化后的文本上，否则带直角引号的修订稿
    // 在 quoteStyle:block 下被拒——与写章/润色/面板保存同一道前置闸。
    args = { ...args, content: normalizeQuotes(nextContent).text };

    const a = computeAudit({ content: args.content, previous: [], terms: [] });
    // 提案的字数上下限必须与写章门禁同一口径（自定义区间 > 平台 > 插件默认）：
    // 否则修订稿按默认 4000 收进来，落盘后 novel_audit 按本书口径判超长——
    // 「改一版就把书改坏」正是提案制最不该出现的形状。
    const { config: bookConfig } = effectiveCharConfig(config, novel);
    if (a.chars < bookConfig.minChapterChars || a.chars > bookConfig.maxChapterChars) {
        throw new Error(`修订稿 ${a.chars} 字超出上下限（${bookConfig.minChapterChars}-${bookConfig.maxChapterChars}），未生成提案`);
    }

    const created = await submitRevisionProposal(io, book, {
        chapter: args.chapter,
        content: args.content,
        reason: patchInfo === null ? (args.reason ?? '') : `${args.reason ?? '补丁修订'}（${PATCH_SEMANTIC_NOTE}）`,
        actor: 'agent',
        ...(patchInfo === null ? {} : { type: 'patch', patches: patchInfo.patches }),
        // content 与 patch 都要 CAS：登记瞬间章节已被别处推进时，整份提案都是基于旧稿的。
        expectedBaseVersion: rec.latest,
    });

    return {
        book, action: 'propose', id: created.id, chapter: created.chapter, status: created.status,
        // baseVersion 只在有值时携带：schema 声明 integer，null 会撞宿主严格校验（S1 缺陷）
        ...(Number.isInteger(created.baseVersion) ? { baseVersion: created.baseVersion } : {}),
        ...(patchInfo === null ? {} : {
            patch: {
                count: patchInfo.count,
                touchedChars: patchInfo.touchedChars,
                touchedRatio: Math.round(patchInfo.touchedRatio * 1000) / 1000,
                semanticCheck: 'unverified',
            },
        }),
    };
}

/** 列出提案（模型可用）。每条附 reason / 内容摘要 / 章标题——
 *  0.13.1 之前只回 id+章号，面板上「第 1 章」三个字让人完全看不出提案要干嘛。 */
export async function listProposals(io, book) {
    const { p, novel } = await mustReadBook(io, book);
    const out = [];
    for (const x of novel.proposals) {
        const v = proposalView(x);
        const rec = novel.chapters?.[String(x.chapter)];
        // title 只在有值时携带——schema 声明 string，null 会撞宿主严格校验（S1 修复）
        const t = rec?.title;
        if (t != null) v.title = t;
        // T1 层3 · 基线曝光：面板与模型自己看得出这条提案基于哪一版、本章现在到哪一版。
        // 同上，null/undefined 不进响应（schema 是 integer，宿主严格校验会拒整次调用）。
        if (Number.isInteger(x.baseVersion)) v.baseVersion = x.baseVersion;
        if (Number.isInteger(rec?.latest)) v.latestVersion = rec.latest;
        // 内容在提案文件里，索引只有指针；丢文件不算致命，标 missing 让 UI 有话可说。
        // id 不合式（索引被污染）同样按 missing 处理，不把坏 id 拼进读路径。
        const pf = validProposalId(x.id) ? await io.readJson(p.proposal(x.id)).catch(() => null) : null;
        if (pf === null) {
            v.missing = true; v.reason = ''; v.preview = '';
        } else {
            v.reason = String(pf.reason ?? '').trim();
            v.preview = String(pf.content ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
        }
        out.push(v);
    }
    return { book, action: 'list', proposals: out };
}

/** 读单条提案全文（**仅面板**——应用前让人看清楚到底改了什么）。 */
export async function readProposal(io, book, proposalId) {
    const { p, novel } = await mustReadBook(io, book);
    if (!validProposalId(proposalId)) throw new Error('提案 id 不合式：' + String(proposalId).slice(0, 64));
    const entry = novel.proposals.find((x) => x.id === proposalId);
    if (entry === undefined) throw new Error('提案不存在：' + proposalId);
    const pf = await io.readJson(p.proposal(entry.id));
    if (pf === null) throw new Error('提案文件缺失：' + entry.id + '（提案索引还在，文件被删了？）');
    const rec = novel.chapters?.[String(entry.chapter)];
    const baseVersion = Number.isInteger(pf.baseVersion) ? pf.baseVersion
        : (Number.isInteger(entry.baseVersion) ? entry.baseVersion : null);
    const currentRel = chapterRelPath(rec, book);
    const currentContent = currentRel === null ? null : await io.readText(currentRel).catch(() => null);
    const baseFile = baseVersion === null ? null : (rec?.files ?? []).find((f) => f?.version === baseVersion)?.file ?? null;
    const baseRel = baseFile === null ? null : chapterRelPath({ path: baseFile }, book);
    const baseContent = baseRel === null ? null : await io.readText(baseRel).catch(() => null);
    return {
        ...proposalView(entry),
        title: rec?.title ?? null,
        // T1 层3 · 面板详情同样带基线（**仅面板通道**，不进工具 schema，因此可以为 null）
        baseVersion,
        latestVersion: Number.isInteger(rec?.latest) ? rec.latest : null,
        reason: String(pf.reason ?? '').trim(),
        content: String(pf.content ?? '').trimEnd(),
        baseContent: baseContent === null ? null : baseContent.trimEnd(),
        currentContent: currentContent === null ? null : currentContent.trimEnd(),
        currentHash: currentContent === null ? null : sha256(currentContent),
    };
}

/**
 * 应用提案（**仅用户**）：把提案变成新版本，旧版保留。
 * @param actor 触发方（REST → 'user'；测试/内部调用可覆盖）
 */
/**
 * 对「即将应用为新版本的正文」重算契约指标（0.20.0）。返回与写章链 gateRecord
 * 同形状的对象；细纲缺失/无契约段/解析不出 → null（chapterRecord 的 gate 兜底语义）。
 *
 * target（与写章门禁/审计同口径）由调用方算出再传入——这样函数签名变更面最小，
 * 保持纯函数（输入输出皆数据），便于直测。漏传时退回 computeGateMetrics 的默认
 * 3000，与写章链口径分家——就这么把 targetRatio 留痕数字写进 novel.json 落盘，
 * 修订后再读就是一条错的达成率（本次修根）。
 */
async function recomputeGateFor(io, p, n, content, { target } = {}) {
    const outline = await io.readText(p.chapterOutline(n));
    if (outline === null) return null;
    const m = computeGateMetrics({ content, outline, target });
    if (m.available !== true) return null;
    return {
        at: new Date().toISOString(),
        coverage: m.coverage,
        drift: m.drift,
        missedScenes: m.missedScenes,
        bannedHits: m.bannedHits,
        requirements: m.requirements,
        conditional: m.conditional,
        passed: m.passed,
        chars: m.chars,
        targetRatio: m.targetRatio,
    };
}

/**
 * 提案是否已被当前正文超越（**纯函数**，T1 层2）。
 *
 * 两种判定，缺一不可：
 *   · 新提案有 baseVersion（登记时章记录的 latest）→ 与当前 latest 直接比；
 *   · **存量提案没有 baseVersion（兼容分支，必须做）**→ 用「提案 createdAt 早于章记录
 *     updatedAt」兜底：章记录每次落盘都会刷新 updatedAt，「提案是在本章最后一次落盘之前
 *     提的」就是陈旧。少了这一支，盘上那些老 pending 一条都拦不住，等于没修。
 * 两个时间戳缺任一（老数据/测试替身）→ 判为不陈旧：无从证明就不拦，避免把存量提案全卡死。
 *
 * @returns null（不陈旧）| { base, latest, message }（陈旧，message 是给用户看的可执行中文错误）
 */
function stalenessOf(entry, proposal, rec) {
    const id = entry?.id ?? proposal?.id ?? '(未知提案)';
    const latest = Number.isInteger(rec?.latest) ? rec.latest : null;
    const base = Number.isInteger(proposal?.baseVersion) ? proposal.baseVersion
        : (Number.isInteger(entry?.baseVersion) ? entry.baseVersion : null);
    if (base !== null) {
        if (latest === null || base === latest) return null;
        return {
            base, latest,
            message: `提案 ${id} 基于 v${base}，本章当前已是 v${latest}——应用会把正文回退；请丢弃后基于最新版重提`,
        };
    }
    const createdAt = typeof proposal?.createdAt === 'string' ? proposal.createdAt
        : (typeof entry?.createdAt === 'string' ? entry.createdAt : null);
    const updatedAt = typeof rec?.updatedAt === 'string' ? rec.updatedAt : null;
    if (createdAt === null || updatedAt === null || createdAt >= updatedAt) return null;
    return {
        base: null, latest,
        message: `提案 ${id} 基于旧版正文（登记于 ${createdAt}，本章最后落盘于 ${updatedAt}${latest === null ? '' : `，当前 v${latest}`}）——应用会把正文回退；请丢弃后基于最新版重提`,
    };
}

/**
 * 三路保守合并（④ 不相交修改自动合并，纯编排 + 调 lib/paragraph-merge 纯函数）。
 *
 * base = 提案基线版正文（baseVersion 对应的版本文件；缺 baseVersion 用 createdAt 前最近一版，
 * 都取不到就空串——首版无 base，退化成 proposal vs current 两段并集）。
 * proposal = 提案稿；current = 最新版正文。
 *
 * 判定（与 buildThreeWayMerge 的 status 语义对齐）：
 *   · 0 个 conflict 段（所有改动段都是 single-change 或 agreement）→ ok:true，合并稿直接当新版本；
 *   · 有 conflict 段（双方改了同一段且改得不一样）→ ok:false，回落 superseded（重叠冲突交作者
 *     在 UI 三路合并面板裁决——那是它的本职，自动合并只吃「干净不相交」）。
 * 任一方读不到 → 保守回落（ok:false），宁可 superseded 不造出半吊子合并稿。
 *
 * @returns {Promise<{ok:boolean, content?:string, conflicts?:number, reason?:string}>}
 */
export async function attemptAutoMerge(io, p, rec, proposal, book, n) {
    try {
        const currentRel = chapterRelPath(rec, book);
        const currentText = currentRel === null ? null : await io.readText(currentRel).catch(() => null);
        if (currentText === null) return { ok: false, reason: '当前版正文读不到，无法合并' };
        // base：baseVersion 对应的版本文件（rec.files 里 version 匹配的那条）；取不到用空串
        // （首版无 base → base/proposal/current 退化成「空/提案/当前」，并集语义仍成立：
        // 提案段落与当前段落互不相交时就并进来，相交就冲突）。
        // rec 上没有 baseVersion 字段（章记录的当前版叫 latest）——旧回退分支是死代码，删。
        // 路径收口：baseRel 来自数据文件（files[].file 可被手工改坏/污染），进 readText
        // 前必须过 containedBookPath（与 auditChapterKeys / review-tools 同规）。
        const baseVersion = Number.isInteger(proposal?.baseVersion) ? proposal.baseVersion : null;
        const baseRel0 = baseVersion === null
            ? null
            : (rec.files ?? []).find((f) => f.version === baseVersion)?.file ?? null;
        const baseRel = baseRel0 === null ? null : containedBookPath(book, baseRel0);
        const baseText = baseRel === null ? '' : ((await io.readText(baseRel).catch(() => null)) ?? '');
        const proposalText = String(proposal.content ?? '');
        const { rows, conflicts } = buildThreeWayMerge(baseText, proposalText, currentText);
        if (conflicts > 0) {
            return { ok: false, conflicts, reason: `三方存在 ${conflicts} 处重叠冲突段（提案与当前正文改了同一段且改得不一样）——自动合并不敢代决，已标 superseded，请在 UI 三路合并面板逐段裁决` };
        }
        return { ok: true, content: mergedText(rows) };
    } catch (error) {
        return { ok: false, reason: `自动合并失败：${String(error?.message ?? error)}` };
    }
}

export async function applyProposal(io, book, proposalId, config, actor = 'user', options = {}) {
    const p = pathsFor(book);
    if (!validProposalId(proposalId)) throw new Error('提案 id 不合式：' + String(proposalId).slice(0, 64));
    const merging = typeof options?.mergedContent === 'string';
    if (merging && (options.mergedContent.trim() === '' || !Number.isInteger(options.expectedVersion)
        || typeof options.expectedHash !== 'string' || !/^[a-f0-9]{16}$/.test(options.expectedHash))) {
        throw new Error('合并稿、当前版本与当前正文哈希必须完整提供');
    }
    // canon 锁定（提案应用路径，与写章提交链同一份确定性比对——CHANGELOG「四条路径」之二）：
    // 冲突在**任何写盘之前**拦下：正文、账本、提案状态全都不动（拒稿语义与写章链一致）。
    // 读路径 fail-loud（同 chapter-commit）：锁文件读坏就中止，不给「锁读不出来 = 没锁」的静默口子。
    const canonLocks = canonLocksStrict(await io.readJson(p.canonLocks));
    const canonConflicts = canonLockConflicts(canonLocks, options?.ledger?.updates ?? []);
    if (canonConflicts.length > 0) {
        const reason = canonConflicts.map((h) =>
            `- 「${h.subject}.${h.field}」被锁定为「${h.locked}」，本次要改成「${h.attempted}」——设定主权冲突`).join('\n');
        await writeAudit(io, p, 'proposal/rejected', { proposalId, kind: 'canon-lock', reason }, actor);
        throw new Error(
            `canon 锁定冲突，未应用：\n${reason}`
            + '\n（这些设定被作者用 novel_ledger canon_lock 钉死了。确要推翻先 canon_unlock 再应用；'
            + '只是提案内容误断言就改掉该条账本更新，或把提案改对后重试）',
        );
    }
    // 上次提交（写章 / 上一次提案应用）若崩溃在半途，先恢复 pending 意图再应用本次提案——
    // 否则本次写新意图会把旧意图覆盖掉（未落盘的账本增量静默丢失）。恢复冲突会抛出拦下应用。
    // 恢复内部自己重读盘上 novel.json 判章是否入索引（不信这里的快照）。
    const recoveryNotes = await recoverCommitJournal({ io, p, book });
    // H2 修复（根因版）：整段「读 novel.json → 改 → 写回」放进 updateJson ——
    // 基线版本来自**读取那一刻**，撞上并发改动就重读最新状态重放，而不是用陈旧对象
    // 把别人的更新整体覆盖掉。
    // （0.13.6 那句「'auto' 已是版本守卫」的注释记错了功劳：'auto' 是写前一刻才 stat，
    // 版本永远匹配，拦不住陈旧覆盖；当时真正挡住「连点两次应用」的是版本文件的 'create'。）
    // 声明在 updateJson 外：账本回写段（函数末尾）要据此决定是否清掉意图。
    let intentWritten = false;
    // 证据校验结果与**已 ground 的行**（带 evidence）：在写意图**之前**算好——
    // 意图里存的必须是过了证据闸的行，否则崩溃后恢复重放会把「正文里没有原句」
    // 的事实写进账本，证据闸就被这个机制自己绕过去了。
    let ledgerEvidenceViolations = null;
    let ledgerGrounded = [];
    const { result } = await updateJson(io, p.meta, async (novel) => {
        if (novel === undefined) throw new Error(`书目不存在：「${book}」。先用 novel_project action=init 创建。`);
        const entry = (novel.proposals ?? []).find((x) => x.id === proposalId);
        if (entry === undefined) throw new Error(`提案不存在：${proposalId}（novel_propose list 查看）`);
        if (entry.status !== 'pending') throw new Error(`提案 ${entry.id} 状态为 ${entry.status}，不可再次应用`);

        const proposal = await io.readJson(p.proposal(entry.id));
        if (proposal === null) throw new Error(`提案文件缺失：${p.proposal(entry.id)}`);

        const n = proposal.chapter;
        const rec = novel.chapters?.[String(n)];
        if (rec === undefined) throw new Error(`第${n}章记录缺失，提案失效`);

    // T1 层2 · 陈旧守卫（那个「点应用把正文改回旧版」就在这里被拦下）：
        // 「status 还是 pending」只说明它没被处理过，「nextVersion = latest + 1」只保证版本号 +1——
        // 两者都不防**语义回退**：提案基于 v1、正文已由写章链路走到 v2，apply 会拿旧稿生成
        // v3 把正文改回去。基线与现状不符即拒，并把该提案标为终态 superseded。
        if (merging) {
            const currentRel = chapterRelPath(rec, book);
            const current = currentRel === null ? null : await io.readText(currentRel);
            if (rec.latest !== options.expectedVersion || current === null || sha256(current) !== options.expectedHash) {
                const error = new Error(`当前正文已变化（界面基于 v${options.expectedVersion}）——请重新打开提案并合并，未写入任何版本`);
                error.code = 'MERGE_CONFLICT';
                throw error;
            }
        }
        const stale = merging ? null : stalenessOf(entry, proposal, rec);
        // ④ 不相交修改自动合并（借鉴催更姬的三路保守合并）：陈旧提案先试
        // 「base（提案基线版）/ proposal / current（最新版）」三路逐段合并——
        // 双方改动互不相交（0 冲突段）→ 自动合并成新版本继续走应用流程；
        // 有重叠冲突段 → 回落原 superseded 行为（冲突交作者，UI 三路合并面板就是干这个的）。
        // options.autoMerge === false 显式关闭（回到纯 superseded 老行为）。
        let autoMerged = null;
        if (stale !== null && !merging && options.autoMerge !== false) {
            autoMerged = await attemptAutoMerge(io, p, rec, proposal, book, n);
        }
        if (stale !== null && (autoMerged === null || autoMerged.ok === false)) {
            entry.status = 'superseded';
            entry.supersededAt = new Date().toISOString();
            novel.updatedAt = entry.supersededAt;
            return {
                value: novel,
                result: {
                    superseded: {
                        ...stale, id: entry.id, chapter: n,
                        ...(autoMerged?.ok === false ? { mergeAttempt: { conflicts: autoMerged.conflicts ?? null, reason: autoMerged.reason } } : {}),
                    },
                },
            };
        }

        // 写前状态快照（旁路：失败不阻断应用——改错前的可变状态文件仍可还原）
        try {
            await createBackup(io, p, { reason: `auto:proposal:${entry.id}`, tag: 'auto' });
        } catch { /* 快照失败不阻断提案应用 */ }

        const names = (rec.files ?? []).map((f) => f.file.split('/').pop() ?? '');
        const version = nextVersion(names, n);
        const rel = p.chapterFile(n, rec.title, version);
        // 引号规范兜底（幂等）：旧版登记的旧提案可能带直角引号，应用写盘时一并转换。
        // 自动合并成功的陈旧提案用合并稿（base/proposal/current 三路逐段并合的产物），
        // 否则用原提案稿 / 界面传入的合并稿。
        const appliedContent = merging
            ? options.mergedContent
            : (autoMerged?.ok === true ? autoMerged.content : proposal.content);
        const normalized = normalizeQuotes(appliedContent).text;
        const intended = `${normalized.trimEnd()}\n`;

        // 无效重写守卫（一批「重写」全量零增量的实测教训）：重写时输入没变（细纲/契约/
        // 世界书/账本全没动）+ 门禁只查字数 → 模型在同条件分布上重新采样，必然落回同解附近。
        // 实测 31 章里 30 章逐字一致——买回 31 个新文件号而非「修过了」。这里在写盘前把
        // 「新稿 vs 它替换的旧稿」做实质句差，疑似无效就挂 audit 行 + 回执警示（report-only，
        // 不拦——重写是用户主权，但「换版本号但没换稿」必须当场可见，不能让作者以为处理过了）。
        // 旧稿取**被本版本替换的那一版**（rec 的当前 latest 对应文件），读不到按空（首版无旧稿可比）。
        let rewriteGuardResult = null;
        let basisUnchanged = false;
        try {
            const curRel = chapterRelPath(rec, book);
            const prevText = curRel === null ? null : await io.readText(curRel).catch(() => null);
            const rg = rewriteGuard({ prev: prevText ?? '', next: normalized });
            if (rg.ineffective === true) {
                rewriteGuardResult = rg;
                await writeAudit(io, p, 'propose/ineffective-rewrite', {
                    id: entry.id, chapter: n, version,
                    overlap: rg.overlap, charDelta: rg.charDelta,
                }, actor);
            }
            // basis 指纹事前预警（「输入没变就改也没用」的机器位）：
            // 提案正文要变、但本章的**写作依据**（细纲/契约/世界书）指纹没动 → 重写大概率
            // 复现同一稿。这是**输入指纹**信号，与 rewriteGuard（**输出句差**）是两条独立判据：
            //   · 输出句差没动（rewriteGuard.ineffective）= 这版白改了；
            //   · 输入依据没动（basisUnchanged）= 即便这次改了，同条件分布重采样下一版还会塌回来。
            // 事前算（写盘前），作者点「应用」那一刻就知道这次改有没有信息增量。
            // 只报不拦（重写是用户主权）——依据没动时挂回执 + 审计，让「改了也没用」当场可见。
            const recorded = rec.sourceRefs?.basis ?? null;
            if (recorded !== null && typeof recorded === 'object' && typeof recorded.digest === 'string') {
                let curBasis = null;
                try {
                    const cbOutline = (await io.readText(p.chapterOutline(n)).catch(() => null)) ?? '';
                    const cbWorldbook = (await io.readJson(p.worldbook).catch(() => [])) ?? [];
                    const cbContracts = (await io.readJson(p.sceneContracts).catch(() => {})) ?? {};
                    curBasis = computeBasis({
                        outline: cbOutline,
                        contract: contractFor(cbContracts, n),
                        worldbook: cbWorldbook,
                        facts: (await io.readJson(p.facts).catch(() => [])) ?? [],
                        extra: {
                            bookOutline: (await io.readText(p.bookOutline).catch(() => null)) ?? '',
                            promise: (await io.readText(p.promise).catch(() => null)) ?? '',
                            writingRules: (await io.readJson(p.writingRules).catch(() => [])) ?? [],
                            logline: `${novel.logline ?? ''}\n${novel.synopsis ?? ''}`,
                            strategy: (await io.readText(p.strategy).catch(() => null)) ?? '',
                        },
                    });
                } catch { curBasis = null; }
                if (curBasis !== null && recorded.digest === curBasis.digest) {
                    basisUnchanged = true;
                    await writeAudit(io, p, 'propose/basis-unchanged', {
                        id: entry.id, chapter: n, version, digest: recorded.digest,
                    }, actor);
                }
            }
        } catch { /* 旁证失败不阻断应用（旧稿/依据读取异常 ≠ 应用失败） */ }

        // 证据闸**先跑**：证据校验以**实际写盘的文本**为准（auto-merge / 三路合并时
        // 正文已不是 proposal.content）。校验不过 = 有意不回写 → 意图里也不带这些行
        // （否则崩溃后恢复会把被证据闸拒绝的行写进账本）。
        const ledgerInPre = options?.ledger ?? {};
        ledgerEvidenceViolations = null;
        ledgerGrounded = [];
        if (Array.isArray(ledgerInPre.updates) && ledgerInPre.updates.length > 0) {
            const violations = validateFactEvidence(ledgerInPre.updates, ledgerInPre.evidences ?? [], normalized);
            if (violations.length > 0) {
                ledgerEvidenceViolations = violations;
            } else {
                // 证据随行落账（与写章链同形）：账本行带着正文原句，事后能回溯「凭什么这么记」。
                const evidenceOf = new Map((ledgerInPre.evidences ?? []).map((e) => [`${e.entity}\u0000${e.key}`, e.evidence]));
                ledgerGrounded = ledgerInPre.updates.map((u) => {
                    const evidence = evidenceOf.get(`${u.entity}\u0000${u.key}`);
                    return evidence === undefined ? u : { ...u, evidence };
                });
            }
        }
        // 提交意图前置（与写章链同一事务日志）：账本回写在 novel.json 之后，
        // 崩溃窗口靠 minVersion 恢复——新版本没落索引则意图作废，账本不先行。
        intentWritten = await writeCommitIntent(io, p, {
            book,
            chapter: n,
            // 只带**过了证据闸**的行（校验不过时意图里不带这些行——恢复不许绕过证据闸）。
            groundedUpdates: ledgerEvidenceViolations === null ? ledgerGrounded : [],
            cognitions: options?.ledger?.cognitions ?? [],
            now: new Date().toISOString(),
            minVersion: version,
        });
        try {
            await io.writeText(rel, intended, 'create');   // 旧版永远保留：存在即失败
        } catch (error) {
            // 重放时可能撞上**上一轮我们自己写的那一份**：内容逐字相同才认领；
            // 不同则说明是别人写的版本文件，原样抛错，绝不覆盖（意图同样作废，
            // 免得下次提交重放这份没落盘的账本增量）。
            if (!isVersionConflict(error) || (await io.readText(rel)) !== intended) {
                if (intentWritten) {
                    await safeClearCommitIntent(io, p, { book, chapter: n });
                    intentWritten = false;
                }
                throw error;
            }
        }
        await tryReanchorChapterAnnotations(io, p, { chapter: n, version, content: normalized });

        // T4：prev 传**当前章记录的完整对象**（此前是三字段浅字面量，丢了 gate）。
        // store.chapterRecord 只在 prev.gate 存在时才保留 gate，而重算在「细纲文件缺失 /
        // 契约段解析不出」时返回 null（降级不阻断应用）——于是新版本记录的 gate 字段直接消失，
        // 契约指标趋势断档。传整条记录后，重算返 null 时自动回落到上一版的 gate。
        novel.chapters[String(n)] = chapterRecord(
            rec,
            {
                title: rec.title, version, file: rel, chars: normalized.replace(/\s/g, '').length, summary: rec.summary,
                // 0.20.0：应用后**立即对新版本重算契约指标**——此前 gate 记录停在旧版，
                // ch1 v2 修订后 passed=None 的断档就是这么来的。细纲读不到/解析不出时
                // gate 置 null（与写章链 available=false 同义），失败降级不阻断应用。
                // target 与写章门禁/审计同口径（effectiveCharConfig 统一取书的自定义/平台/插件档）：
                // 旧实现漏传，targetRatio 落盘默认 3000，修订后读就是一条错的达成率留痕。
                gate: await recomputeGateFor(io, p, n, normalized, {
                    target: chapterCharTarget(effectiveCharConfig(config, novel).config),
                }).catch(() => null),
                sourceRefs: await chapterSourceRefs(io, p, book, novel, n, normalized),
            }
        );
        // 回退收敛（与 commitChapter 同语义）：提案应用 = 作者对第 n 章的改写，
        // 若该章还在回退归档里，这次应用让它回到现行线。
        unarchiveChapter(novel, n);
        entry.status = 'applied';
        entry.appliedAt = new Date().toISOString();
        if (merging) entry.appliedVia = 'three-way-merge';
        else if (autoMerged?.ok === true) entry.appliedVia = 'auto-merge';
        advanceStage(novel, 'revising');
        novel.updatedAt = new Date().toISOString();
        return {
            value: novel,
            result: {
                n, rel, version, entryId: entry.id, proposal: { ...proposal, content: appliedContent }, novel, merging, normalized,
                rewriteGuard: rewriteGuardResult, basisUnchanged,
                ...(autoMerged?.ok === true ? { autoMerged: true } : {}),
            },
        };
    });
    if (result.superseded !== undefined) {
        const s = result.superseded;
        // 终态双写（照抄下面 applied 的手法）：索引已写 superseded，文件里的 status 也必须同步，
        // 否则「文件说 pending、索引说 superseded」的双源分裂会把读文件的诊断带偏。
        try {
            const pf = await io.readJson(p.proposal(s.id));
            if (pf !== null && pf.status !== 'superseded') {
                await io.writeJson(p.proposal(s.id), { ...pf, status: 'superseded', supersededAt: new Date().toISOString() });
            }
        } catch (error) {
            console.warn(`[novel-forge] 陈旧提案状态回写失败（索引已为准，不影响拒绝结果）: ${error?.message ?? error}`);
        }
        await writeAudit(io, p, 'propose/superseded', { id: s.id, chapter: s.chapter, base: s.base, latest: s.latest }, actor);
        throw new Error(s.message);
    }
    const { n, rel, version, entryId, proposal, novel, merging: merged, rewriteGuard: rg, basisUnchanged, normalized } = result;
    const autoMerged = result.autoMerged === true;

    // ── 检索索引续建（M4 收口）────────────────────────────────────────────────
    // 应用 = 第 n 章多了一个新版本，索引里的旧块还是修订前的正文——不续建就一直
    // 召回被否掉的稿。与写章链同一入口（index-store.indexChapters 单一实现）；
    // 失败降级为回执提示（索引是派生物，不阻断应用）。
    let indexNote = null;
    try {
        const idx = await indexChapters({ io, p, book, novel, only: [n], embed: null });
        if (idx.ok === false) indexNote = `检索索引未更新：${idx.reason}`;
        // 向量回填（后台）：提案应用同样要让 kNN 通道跟上——否则语义召回一直停在
        // 被否掉的旧稿上（M3 修复）。后台串行、不阻塞应用响应。
        if (idx.ok === true) {
            fireVecBackfill({ io, p, book, chapters: [n], config }).catch(() => {});
        }
    } catch (error) {
        indexNote = `检索索引更新失败（不影响应用）：${String(error?.message ?? error)}`;
    }

    // ── 账本回写（P3「三条写入路径同步账本」修复）────────────────────────────
    // 改稿最危险的副作用不是文笔，是**世界线被改写后账本没跟上**：把「某人死了」改成「没死」，
    // 账本仍是死的，下一章内容门禁按旧世界线拦人，而没有任何机制让它自愈。此前 apply 只跑
    // 门禁看 notice，正文落盘、账本不动——「修订把记忆改坏」就这么静默发生。
    //
    // 入参与写章链同形（updates / evidences / cognitions，均为**已解析**的数组——解析在
    // 调用方，保证 REST 与工具用同一份 parseFactLines/parseCognitionLines）；
    // 证据校验与落账复用同一份纯函数，不抄第二套判据。
    // 失败一律降级为 warning + 审计：应用已经成功，账本回写失败不该让调用方以为这次白改。
    const ledgerIn = options?.ledger ?? {};
    // 证据校验必须以**实际写盘的文本**为准：auto-merge / 界面三路合并时
    // 正文已不是 proposal.content，用旧稿校验会误判「证据找不到/已改掉」。
    const appliedText = normalized;
    const ledger = { facts: 0, cognition: 0 };
    const ledgerWarnings = [];
    let ledgerWriteFailed = false;   // 只有真正写盘失败才保留意图；证据校验不过=有意不回写，必须清日志
    if (Array.isArray(ledgerIn.updates) && ledgerIn.updates.length > 0) {
        try {
            if (ledgerEvidenceViolations !== null) {
                // 证据闸没过 = 有意不回写（不是失败）：账本保持原样，提示作者核对。
                ledgerWarnings.push(`账本未回写（证据校验未过）：${ledgerEvidenceViolations.map((v) => v.reason).join('；')}`);
            } else {
                // 落盘只看到「已 ground 的行」（证据在写意图之前就合并进来了——
                // 恢复重放拿到的也是带证据的行，不会绕过证据闸）。
                await updateJson(io, p.facts, (cur) => {
                    const re = applyFactUpdates(Array.isArray(cur) ? cur : [], ledgerGrounded, { chapter: n, now: new Date().toISOString() });
                    if (re.conflicts.length > 0) throw new Error(re.conflicts.map((c) => c.reason).join('；'));
                    ledger.facts = re.added.length;
                    return re.added.length > 0 ? { value: re.facts } : undefined;
                });
            }
        } catch (error) {
            ledgerWriteFailed = true;
            ledgerWarnings.push(`账本未回写：${String(error?.message ?? error)}——正文已应用，请用 novel_ledger update 手工对齐`);
        }
    } else {
        ledgerWarnings.push('本次应用未带账本更新（facts_updates）：若这版正文改了人物状态，账本仍停在旧世界线——'
            + '用 novel_ledger update 补，或开 ledgerExtract 让后台抽取。');
    }
    if (Array.isArray(ledgerIn.cognitions) && ledgerIn.cognitions.length > 0) {
        try {
            await updateJson(io, p.cognition, (cur) => {
                const base = Array.isArray(cur) ? cur : [];
                const res = applyCognitionUpdates(base, ledgerIn.cognitions, { chapter: n, now: new Date().toISOString() });
                ledger.cognition = res.added.length;
                return res.added.length > 0 ? { value: res.rows } : undefined;
            });
        } catch (error) {
            ledgerWriteFailed = true;
            ledgerWarnings.push(`认知账本未回写：${String(error?.message ?? error)}`);
        }
    }

    // 账本写盘失败才留意图（下次提交恢复重放）；证据校验不过是有意不回写，必须清掉——
    // 否则下次恢复会绕过证据校验把被拒的更新重放进账本。
    // 清失败不许把「提案已应用」报成失败——降级成可见 warning（残留意图下次恢复会幂等清掉）。
    if (intentWritten && !ledgerWriteFailed) {
        const cleared = await safeClearCommitIntent(io, p, { book, chapter: n });
        if (!cleared) {
            ledgerWarnings.push('提交事务日志未能清除（提案已应用、账本已落盘）——残留意图会在下次提交时被幂等重放并清掉');
        }
    }
    await writeAudit(io, p, 'propose/apply', {
        id: entryId, chapter: n, version, file: rel, merged: merged === true,
        ...(ledger.facts > 0 || ledger.cognition > 0 ? { ledgerFacts: ledger.facts, ledgerCognition: ledger.cognition } : {}),
        ...(rg !== null ? { ineffectiveRewrite: true, overlap: rg.overlap, charDelta: rg.charDelta } : {}),
        ...(basisUnchanged === true ? { basisUnchanged: true } : {}),
    }, actor);

  // 状态回写（排障）：apply 此前只更新 novel.json 索引，盘上提案文件永远停在
    // 创建时的 pending——任何读文件的诊断都会被撒谎的字段带偏（索引是唯一真相，文件是内容快照，
    // 但留着会过期的 status 字段就是双源不一致）。best-effort 回写，失败降级不阻断（应用已成功）。
    try {
        const pf = await io.readJson(p.proposal(entryId));
        if (pf !== null && pf.status !== 'applied') {
            await io.writeJson(p.proposal(entryId), { ...pf, status: 'applied', appliedAt: new Date().toISOString() });
        }
    } catch (error) {
        console.warn(`[novel-forge] 提案文件状态回写失败（索引已为准，不影响应用结果）: ${error?.message ?? error}`);
    }

    // 应用后跑一次机审，给 warnings 不拦截（修订通常针对具体问题）。
    // 口径同样按本书档位取——回执里的「还差 N 字」必须与写章门禁说的是同一件事。
    const { config: bookConfig } = effectiveCharConfig(config, novel);
    const window = Number.isInteger(config.repetitionWindow) && config.repetitionWindow >= 1 ? config.repetitionWindow : 10;
    const auditChapterKeys = Object.keys(novel.chapters ?? {}).map(Number).filter((k) => k < n).sort((a, b) => b - a).slice(0, window);
    const auditPrevious = [];
    for (const k of auditChapterKeys) {
        const prevRec = novel.chapters[String(k)];
        if (prevRec?.path === undefined) continue;
        // 路径收口（跟进项①同规）：novel.json 是数据文件，rec.path 可能被手工改坏——
        // 越书路径按缺章跳过，不把审计的读取面开放成「工作区内任意读」。
        const rel = chapterRelPath(prevRec, book);
        if (rel === null) continue;
        const text = await io.readText(rel);
        if (text !== null) auditPrevious.push({ chapter: k, content: text });
    }
    const a = computeAudit({ content: normalized, previous: auditPrevious, terms: [] });
    const verdict = auditVerdict(a, bookConfig);

    // M6 修复：应用也过一遍内容门禁，结果**只作 notice 附在返回值里**（应用是用户
    // 主权，不拦）——但这版改出了死人复活/泄底/欠账倒挂必须当场有话可说，不能等
    // 下一次写章的机审才在别的章节冒出来。门禁所需输入读不到就跳过（不阻断应用）。
    let gateNotice = null;
    try {
        const facts = (await io.readJson(p.facts)) ?? [];
        const foreshadows = (await io.readJson(p.foreshadows)) ?? [];
        const contracts = (await io.readJson(p.sceneContracts)) ?? {};
        // 与写章门禁同一套输入（v1.7.1 补）：提案应用若只传 facts/foreshadows，
        // 关系倒挂（死人开口）、弧线停走、契约欠账这三类问题会在「应用」这条路上静默通过。
        const relations = (await io.readJson(p.relations)) ?? [];
        const arcs = (await io.readJson(p.arcs)) ?? [];
        const pledges = (await io.readJson(p.pledges)) ?? [];
        // ⑭ 写法规则同源（2026-12-04 补）：应用回执也要对 forbidden 命中有话可说——
        // 此前没传 writingRules，⑭ 信号在「应用」这条路上静默。读不到/坏台账按空台账
        // 降级（notice 路径不因台账异常整个丢掉，同 chapter-commit 的 catch 口径）。
        const writingRules = (await io.readJson(p.writingRules).catch(() => [])) ?? [];
        const cg = contentGate({
            content: normalized,
            chapter: n,
            facts,
            foreshadows,
            cast: novel.cast ?? [],
            actorNames: [...(novel.cast ?? []), ...facts.map((f) => f.entity)],
            contract: contractFor(contracts, n),
            // 闪回豁免与写章门禁同判据：细纲有回忆/梦境标记 → 死者再现不进 blocking notice
            outline: (await io.readText(p.chapterOutline(n))) ?? '',
            relations,
            arcs,
            pledges,
            writingRules,
            maxWritten: n - 1, // 应用到第 n 章时，该章尚未落库；门禁内部按 max(maxWritten, chapter) 判到期
        });
        gateNotice = {
            ok: cg.ok,
            blocking: cg.blocking.map((b) => b.message),
            warnings: cg.warnings.map((w) => w.message),
        };
    } catch { gateNotice = null; }

    let impact = null;
    try { impact = await chapterImpactReport(io, p, book, novel, n); } catch { /* 正文已应用，旁证失败不阻断 */ }
    return {
        book, action: 'apply', id: entryId, chapter: n, status: 'applied',
        path: rel, version, chars: a.chars,
        warnings: [...verdict.warnings, ...recoveryNotes, ...ledgerWarnings], gate: gateNotice, impact,
        ...(indexNote !== null ? { indexNote } : {}),
        // 账本回写结果（0 = 没动账本；>0 = 本次改稿同步了几行事实/认知）——作者据此判断
        // 「这版修订有没有让世界线跟着动」，也便于面板显示。
        ledger: { facts: ledger.facts, cognition: ledger.cognition, provided: Array.isArray(ledgerIn.updates) && ledgerIn.updates.length > 0 },
        merged: merged === true,
        // ④ 不相交自动合并：陈旧提案经三路保守合并（0 重叠冲突）后继续应用。
        // 与 merged（界面手传合并稿）是两条路：autoMerged=机器并合，merged=人并合。
        ...(autoMerged ? { autoMerged: true, autoMergedNote: '提案基线陈旧但双方改动不相交——已自动三路并合成新版本；重叠冲突段不会自动裁决（那需要 UI 三路合并面板）' } : {}),
        // 无效重写警示（事后句差，report-only）：疑似无效才带，正常改稿不带该键。
        ...(rg !== null ? {
            rewriteGuard: { ineffective: true, overlap: rg.overlap, charDelta: rg.charDelta, message: rg.message },
        } : {}),
        // #3 依据指纹事前预警（独立信号）：正文要改、但细纲/契约/世界书没动 → 标 basisUnchanged。
        // 与 rewriteGuard（输出句差）分开——输入没动是「改了也没用」的根因，句差没动是结果，
        // 两条都亮时作者才知道这次全量重写等于没做（那批 31 章零增量的形态）。
        ...(basisUnchanged === true
            ? { basisUnchanged: true, basisUnchangedNote: '写作依据（细纲/场景契约/世界书）自本章落盘后没动过——本次改稿大概率复现同稿；确要改请至少改 细纲/场景契约/世界书 之一（改输入才有信息增量）' }
            : {}),
    };
}

/** 丢弃提案（**仅用户**）：标记为 discarded，正文不动（提案文件保留为冷归档）。 */
export async function discardProposal(io, book, proposalId, actor = 'user') {
    const p = pathsFor(book);
    // id 形状守卫（T3）：readProposal / applyProposal 都有，只有这里漏了——而这里同样把 id
    // 拼进**写路径**（下面回写提案文件的 p.proposal(...)），索引被污染的 id（../ 等）
    // 能越出提案目录写文件。读路径已收口，写路径同样必须收。
    if (!validProposalId(proposalId)) throw new Error('提案 id 不合式：' + String(proposalId).slice(0, 64));
    // 同 submit/apply：读-改-写必须走**读时版本 + 冲突重放**，否则与并发的登记互踩
    const { result } = await updateJson(io, p.meta, (novel) => {
        if (novel === undefined) throw new Error(`书目不存在：「${book}」。先用 novel_project action=init 创建。`);
        const entry = (novel.proposals ?? []).find((x) => x.id === proposalId);
        if (entry === undefined) throw new Error(`提案不存在：${proposalId}`);
        // superseded 也必须能丢：陈旧守卫拒下 apply 的文案就是「请丢弃后基于最新版
        // 重提」，而这里此前只收 pending——照提示操作必撞 400，面板之外的通道又
        // 不提供清理，流程就死锁在那条提案上（它永远不会再变成 pending）。
        // superseded 已是终态（永不参与 apply），丢弃它不会丢掉任何还能生效的东西。
        if (entry.status !== 'pending' && entry.status !== 'superseded') {
            throw new Error(`提案 ${entry.id} 状态为 ${entry.status}，不可丢弃（只有待处理/已陈旧的提案需要清理）`);
        }
        entry.status = 'discarded';
        entry.discardedAt = new Date().toISOString();
        novel.updatedAt = new Date().toISOString();
        return { value: novel, result: { id: entry.id, chapter: entry.chapter } };
    });
    await writeAudit(io, p, 'propose/discard', result, actor);

    // 同 apply：文件里的 status 字段同步终态，防「文件说 pending、索引说 discarded」的双源分裂
    try {
        const pf = await io.readJson(p.proposal(result.id));
        if (pf !== null && pf.status !== 'discarded') {
            await io.writeJson(p.proposal(result.id), { ...pf, status: 'discarded', discardedAt: new Date().toISOString() });
        }
    } catch (error) {
        console.warn(`[novel-forge] 提案文件状态回写失败（索引已为准，不影响丢弃结果）: ${error?.message ?? error}`);
    }

    return { book, action: 'discard', id: result.id, status: 'discarded' };
}

/**
 * 清理已终态（非 pending）提案的索引引用。
 *
 * 这是**有意的软删除**（冷归档），不是能力限制：宿主有 deleteFile（带版本守卫与
 * 沙箱围栏、只删普通文件），但这里刻意不物理删——只把 `.novel/proposals/*.json`
 * 从 novel.json.proposals 摘掉，必要时还能人工找回。
 */
export async function pruneProposals(io, book, actor = 'user') {
    const p = pathsFor(book);
    let summary = { removed: 0, proposals: [] };
    const { written } = await updateJson(io, p.meta, (novel) => {
        if (novel === undefined) throw new Error(`书目不存在：「${book}」。先用 novel_project action=init 创建。`);
        const all = novel.proposals ?? [];
        const keep = all.filter((x) => x.status === 'pending');
        // 每轮用**最新**内容重算，重放不会少报/多报
        summary = { removed: all.length - keep.length, proposals: keep.map(proposalView) };
        if (summary.removed === 0) return undefined;    // 无可清理 → 不动版本、不落审计
        novel.proposals = keep;
        novel.updatedAt = new Date().toISOString();
        return { value: novel };
    });
    if (written) await writeAudit(io, p, 'propose/prune', { removed: summary.removed }, actor);
    return { book, action: 'prune', removed: summary.removed, proposals: summary.proposals };
}
