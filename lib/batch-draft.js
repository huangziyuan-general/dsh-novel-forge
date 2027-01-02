// lib/batch-draft.js — D2 · 并发批量起草。
//
// 目标：一次把 N 章草稿推出来，但**不牺牲任何一条硬约束**。
//
// 四个硬约束（每一条都对应一类真实缺陷）：
//   ① **并发生成、串行提交**。章节文件按章号命名、互不覆盖，可以并行写；但账本
//      （facts/伏笔/novel.json）并发写同一章会互相覆盖 —— 所以生成阶段并发，提交阶段排队。
//   ② **上下文预算 ×N**。N 章并发 = N 份上下文包同时在场。默认并发 1（保守），上限 4，
//      且**只在场景契约（B3）裁过上下文的书上放开** —— 第三批的收益在这里兑现。
//   ③ **顺序依赖是真实的**。并发起草的第 2+ 章看不到前一章的正文（它还没写出来），
//      所以细纲必须自带衔接信息；「连环悬念」的章节不要并行。
//   ④ **失败不整批回滚**。N 章里 1 章挂了，其余照落盘 —— 整批回滚等于把好章节扔了重跑。
//
// 提交链复用 lib/chapter-commit.js（与单章写**同一条**），所以机审/内容门禁/账本冲突/
// 悬念保护在批量路径上一个都不会漏。

import { contractFor } from './scene-contract.js';
import { buildBriefing } from './briefing.js';
import { commitChapter, pendingAutoAnnotate, GateRejectionError, GATE_REJECT_RE } from './chapter-commit.js';
import { extractChapterText } from './engine-tasks.js';
import { chapterCharTarget, paragraphSpecRange } from './audit.js';
import { effectiveCharConfig, charConfigSourceLabel } from './store.js';
import { isVersionConflict } from './fsio.js';
import { recordBasis } from './tools/common.js';
import { createRecoveryRecorder, newRunId } from './recovery.js';
import { sha256 } from './basis.js';
import { isContextWindowExceeded, reducedContextBudget } from './context-adaptive.js';
import { truncatedDraft } from './content-gate.js';
import { stripEmphasis } from './hook.js';
import { splitParagraphs } from './paragraphs.js';
import { makeDebt } from './quality-debt.js';
import { rollbackAdvice } from './rollback-advice.js';
import { qualityTrend } from './quality-trend.js';
import { fireLedgerExtract } from './ledger-extract.js';

/** 可见字数（与机审同口径：先剥 markdown 强调标记，再去空白）。 */
function visibleChars(text) {
    return stripEmphasis(String(text ?? '')).replace(/\s/g, '').length;
}

function normalizeContinuationText(text) {
    return stripEmphasis(String(text ?? '')).replace(/[\s“”‘’「」『』"]/g, '');
}

/** 最长公共子序列长度（滚动两行，时间 O(n·m)，空间 O(min(n,m))）。 */
function lcsLength(a, b) {
    if (a.length === 0 || b.length === 0) return 0;
    const [short, long] = a.length <= b.length ? [a, b] : [b, a];
    let prev = new Uint16Array(short.length + 1);
    let curr = new Uint16Array(short.length + 1);
    for (let i = 1; i <= long.length; i += 1) {
        const code = long.charCodeAt(i - 1);
        for (let j = 1; j <= short.length; j += 1) {
            curr[j] = code === short.charCodeAt(j - 1)
                ? prev[j - 1] + 1
                : Math.max(prev[j], curr[j - 1]);
        }
        const swap = prev; prev = curr; curr = swap;
    }
    return prev[short.length];
}

// 近似重合判据：只拦「几乎原样复述」——改几个标点/个别同义词不算新内容。
// 阈值刻意取高（公共序列 ≥12 字、占比 ≥0.8），正常从末段承接、只重述半句衔接语
// （公共部分通常 6–10 字、占比远低于 0.8）必须放行。全书通用的 detectVerbatimRepeat
// 是另一条判据（跨章逐句），不要拿这里去放宽它。
const NEAR_REPEAT_MIN_LENGTH = 12;
const NEAR_REPEAT_RATIO = 0.8;

function nearlyRepeats(a, b) {
    const maxLen = Math.max(a.length, b.length);
    if (maxLen === 0) return false;
    const overlap = lcsLength(a, b);
    return overlap >= NEAR_REPEAT_MIN_LENGTH && overlap / maxLen >= NEAR_REPEAT_RATIO;
}

export function findContinuationRepeat(draft, continuation) {
    const source = normalizeContinuationText(draft);
    const addition = normalizeContinuationText(continuation);
    if (source.length >= 8 && addition.includes(source)) return '整份初稿';
    const sourceParagraphs = splitParagraphs(String(draft ?? ''))
        .map(normalizeContinuationText)
        .filter((paragraph) => paragraph.length >= 8);
    const sourceSet = new Set(sourceParagraphs);
    const continuationParagraphs = splitParagraphs(String(continuation ?? ''))
        .map(normalizeContinuationText)
        .filter((paragraph) => paragraph.length >= 8);
    for (const normalized of continuationParagraphs) {
        if (sourceSet.has(normalized)) return '初稿段落';
    }
    for (const normalized of continuationParagraphs) {
        for (const original of sourceParagraphs) {
            if (nearlyRepeats(normalized, original)) return '初稿段落（近似）';
        }
    }
    return null;
}

/**
 * 短稿续写提示（纯函数）。
 *
 * 只补一次、只补差额：预算 = 上限 − 初稿字数；模型超写会导致合并后越界，
 * 此时**不裁剪**（裁掉的可能是剧情），整章按生成失败处理。
 * 给最后一段原文作为衔接锚点——不给全文，既省上下文，也降低「照着复述一遍」的概率。
 */
export function buildContinuationPrompt({ prompt, draft, minChars, maxChars }) {
    const current = visibleChars(draft);
    const budget = Math.max(0, maxChars - current);
    const need = Math.max(0, minChars - current);
    const paras = splitParagraphs(String(draft ?? ''));
    const lastPara = paras.length === 0 ? '' : paras[paras.length - 1].trim();
    return `${prompt}

【续写指令（本次只补写差额，不要重写全章）】
初稿目前 ${current} 字，低于本章下限 ${minChars} 字。请从初稿最后一段的结尾自然接着写，补足约 ${Math.min(need, budget)} 字（最多不超过 ${budget} 字）。
硬要求：
1. 不要重复初稿里已有的句子、段落、对话或动作，也不要重写章节标题；
2. 只输出续写部分，不要复述初稿、不要任何解释/总结/致谢；
3. 保持同一场景、同一人物、同一语气；初稿若停在半句，先把那句写完再往下写。
初稿最后一段（仅供衔接，不要原样输出）：
${lastPara}`;
}

/** 并发上限。再高收益递减、上下文成本线性上升、限流概率陡增。 */
export const MAX_CONCURRENCY = 4;

// ── 有界修复回环（draftRepair，默认关）─────────────────────────────────────
// 提交被门禁拒时，把驳回原因喂回 draft 通道**整章重写**再交门禁，最多 N 轮；
// 仍拒则该章落 needs-attention 终态（修复预算一次性，不无限烧 token）。

/** 正文级拒稿前缀（重写正文能救的）；其余拒稿（阶段门禁/细纲缺失/熔断/账本类）
 *  是结构级——该改细纲或场景契约或补账本，整章重写救不了。
 *  前缀是 chapter-commit GATE_REJECT_RE（拒稿文案单一事实源）的**子集**；
 *  模块加载即对账，文案在那边改了而这边没跟 → import 时响亮失败，不静默漂移。 */
const REPAIRABLE_REJECT_PREFIXES = ['机审未通过', '内容门禁未通过', '细纲禁项被违反'];
for (const prefix of REPAIRABLE_REJECT_PREFIXES) {
    if (!GATE_REJECT_RE.test(prefix)) {
        throw new Error(`批量修复回环的正文级拒稿前缀「${prefix}」已不在 chapter-commit GATE_REJECT_RE 里——两处拒稿口径漂移，请同步`);
    }
}

/**
 * 该拒稿是否「重写整章」可修复（纯函数，直测口径）。
 * 只认真实拒稿链（GateRejectionError）；普通异常（引擎炸了/文件系统错）不在回环里修。
 */
export function isRepairableRejection(error) {
    if (!(error instanceof GateRejectionError)) return false;
    const msg = String(error?.message ?? '');
    return REPAIRABLE_REJECT_PREFIXES.some((prefix) => msg.startsWith(prefix));
}

/**
 * 修复提示（纯函数）：把上一版原稿 + 驳回原因喂回，要求**整章重写**（不是打补丁）——
 * 局部补丁式修门禁（E15 锚定检测的真机教训）逐次净增只有百字内，整章重写才长个儿。
 */
export function buildRepairPrompt({ prompt, draft, rejection, minChars, maxChars }) {
    const current = visibleChars(draft);
    return `${prompt}

【修复指令（整章重写，不要只改被点名的段落）】
上一版被门禁驳回：
${rejection}

请基于上一版原稿**整章重写**：逐条针对上面的驳回原因修改，其余信息量与节奏尽量保留。
硬要求：
1. 重新输出完整章节正文（与初稿相同的格式），不要只输出修改部分，不要输出解释/总结；
2. 字数落在 ${minChars}–${maxChars} 字（上一版 ${current} 字）；
3. 驳回原因必须逐条对着改，不许换个说法把同一问题再交一遍。
上一版原稿（仅供对照，不要原样输出）：
${draft}`;
}

/** 起草系统提示（纯函数）。注意第 5 条——并发场景下模型看不到前一章正文，衔接只能靠细纲。
 *  字数目标此处**现算**（chapterCharTarget），不再写死「2000–4000 / 3000」：
 *  写死的数字一旦与配置漂移，批量路径就成了唯一说错话的地方。 */
export function draftSystem(config) {
    const target = chapterCharTarget(config);
    // 段落规格的算式只有一份（lib/audit.js）——简报、驳回文案、起草系统提示词共用，
    // 抄第二份就一定会在某次改口径时只改一处。
    const spec = paragraphSpecRange(config);
    return [
        '你是中文长篇小说的写手。按给定的写前简报与细纲，写出这一章的完整正文。',
        '硬要求：',
        '1. 只输出本章正文，不要任何解释、前言、结语、Markdown 代码围栏；',
        '2. 首行是章节标题（与细纲给的一致）；',
        '3. **严格按细纲的场景与顺序写**，细纲里的必写场景一个都不能少；',
        '4. 细纲「本章禁止偏离项」里禁止的内容绝对不许出现（尤其**隐藏人物不许露面、不许被提及**）；',
        '5. 本章可能与相邻章并行写作，你**看不到前后章正文**——衔接信息只以细纲与简报为准，不要臆造上一章结尾的细节；',
        '6. 对话要符合人物的语言基因卡（口头禅/绝不说的话/小动作），不要千人一腔；',
        '7. 情绪用动作/环境/留白暗示，不直写结论句；避免「不禁」「仿佛」「嘴角勾起一抹弧度」这类AI腔；叙述句优先用环境、动作或具体物件起头，不要每句都从主角的感受出发，不要连续用「他看见／他听见／他感到」推进，也不要单独用一整段写内心感受；',
        '8. 长短句交错；章末留钩子，但不要用新悬念去掩盖旧欠账；',
        `9. **单章正文 ${config.minChapterChars}–${config.maxChapterChars} 字、目标 ${target} 字左右**（正常网文连载单章篇幅）：不足就把细纲场景写细写透，不要注水凑字；快到 ${config.maxChapterChars} 字就收在钩子处收章——低于下限的稿子会被机审直接退掉。`,
        `10. **不要一句一段**：单段写足 ${Math.max(1, spec.min)}–${spec.max} 字（约 3–8 句），全章约 ${Math.round(target / spec.max)}–${Math.round(target / (spec.max / 2))} 段。短句单独成段 + 每句后空行，会让全章字数天然停在 1000 出头、怎么改都过不了下限。`,
    ].join('\n');
}

/** 起草提示词（纯函数）。 */
export function buildDraftPrompt({ chapter, briefing, chapterOutline }) {
    return [
        `【第 ${chapter} 章 · 写前简报】`,
        String(briefing ?? ''),
        '',
        '【本章细纲】',
        String(chapterOutline ?? ''),
        '',
        '请写出这一章的完整正文。',
    ].join('\n');
}

/**
 * 从细纲里推标题与梗概（草稿提交需要，模型不负责起名）。
 * 标题优先取细纲里的 `# 第N章 XXX` / `第N章 XXX`；梗概取第一段正文内容。
 */
export function deriveTitleSummary(outlineText, chapter) {
    const lines = String(outlineText ?? '').split('\n').map((l) => l.trim());
    let title = `第 ${chapter} 章`;
    let summary = '';
    for (const line of lines) {
        if (line === '') continue;
        const heading = line.match(/^#{1,6}\s*(.+)$/);
        const plain = heading !== null ? heading[1].trim() : line;
        if (/^第\s*[0-9一二三四五六七八九十百零]+\s*[章回]/.test(plain)) {
            title = plain.replace(/^#+\s*/, '').slice(0, 40);
            continue;
        }
        if (summary === '') summary = plain.replace(/^[-*+]\s*/, '').slice(0, 60);
    }
    if (summary === '') summary = `${title}（细纲未提供梗概）`;
    return { title, summary };
}

/**
 * 计划一次批量起草（纯函数，可单测）：哪些章能写、哪些被拦、为什么。
 *
 * @param novel             novel.json
 * @param from              起始章号
 * @param count             章数
 * @param availableOutlines 有细纲文件的章号
 * @param approvedOutlines  已在 novel.json 里被批准的章号（缺省 force 时为空）
 * @param force             显式放行未批准细纲（熔断由解除通道清零，不由此放行）
 */
export function planDraftBatch({ novel, from, count, availableOutlines = [], approvedOutlines = [], force = false, coverageDrop = false }) {
    const items = [];
    const warnings = [];
    const approved = new Set(approvedOutlines);
    const available = new Set(availableOutlines);
    const failures = novel.gateFailures ?? {};

    // 细纲覆盖率连续低（coverage-drop：近 3 章 gate.coverage 均 <80，见 quality-trend.js）
    // 只停**批量起草**这一条机器通道：覆盖率是「宁松勿漏」的启发式，不满足确定性 block
    // 的门槛，单章 scene-not-covered 恒为 warn、人工保存恒开。不引入新阈值——旗标来自
    // 既有 quality-trend 口径，由调用方（REST 批量入口）算好传进来。
    if (coverageDrop) {
        warnings.push('细纲覆盖率连续 3 章低于 80%（coverage-drop）——批量起草已暂停：先按驾驶舱点名的漏写场景补细纲或重规划；单章人工保存仍可用。');
    }

    for (let n = from; n < from + count; n += 1) {
        const written = novel.chapters?.[String(n)]?.path !== undefined;
        const tripped = (failures[String(n)] ?? 0) >= 3;
        let reason = null;
        if (coverageDrop) reason = '细纲覆盖率连续 3 章低于 80%（coverage-drop）——批量起草暂停，先补细纲；单章人工保存不受影响';
        else if (written) reason = `第${n}章已有正文——修订请走提案（novel_propose），批量起草只写新章`;
        else if (!available.has(n)) reason = `第${n}章细纲不存在——先 novel_outline save_chapter`;
        else if (!force && !approved.has(n)) reason = `第${n}章细纲未批准——先 novel_outline approve（确要跳过用 force）`;
        else if (tripped) reason = `第${n}章熔断中（连续驳回 ${failures[String(n)]} 次）——先改细纲或场景契约（novel_outline approve / novel_scene save），改完计数自动清零`;
        items.push(reason === null
            ? { chapter: n, blocked: false, reason: null }
            : { chapter: n, blocked: true, reason });
    }

    // 章号连续性：中间缺一章，后面那章的上下文（上一章结尾）就是错的
    const ready = items.filter((i) => !i.blocked).map((i) => i.chapter);
    for (let i = 1; i < ready.length; i += 1) {
        if (ready[i] !== ready[i - 1] + 1) {
            warnings.push(`可写章号不连续（${ready[i - 1]} → ${ready[i]}）：跳过的那章没有正文，后一章的「上一章结尾」会是空的，衔接只能靠细纲`);
        }
    }
    if (items.every((i) => i.blocked) && items.length > 0) {
        warnings.push('没有任何一章可以起草——看下面每章的拦截原因');
    }
    return { items, ready, blocked: items.filter((i) => i.blocked), warnings };
}

/**
 * 并发映射，**保序返回**。错误不中断整批：fn 抛错（含同步抛）由本函数捕获，以 Error 实例
 * 占位收进 results——不 reject、不吞项。旧实现裸 await fn，靠调用方自带 try/catch 兜底；
 * 这是导出函数，未来别处裸调一个同步抛错的 fn 就炸整批（审计结论）。
 * @param limit 并发上限（>=1）
 */
export async function mapWithConcurrency(items, limit, fn, { signal = null } = {}) {
    const size = Math.max(1, Math.min(limit, items.length === 0 ? 1 : items.length));
    const results = new Array(items.length);
    let cursor = 0;
    const worker = async () => {
        for (;;) {
            if (signal?.aborted === true) return;
            const index = cursor;
            cursor += 1;
            if (index >= items.length) return;
            try {
                results[index] = await fn(items[index], index);
            } catch (err) {
                results[index] = err instanceof Error ? err : new Error(String(err));
            }
        }
    };
    await Promise.all(Array.from({ length: size }, worker));
    return results;
}

function engineCallMetrics(result, startedAt) {
    const out = { durationMs: Math.max(0, Date.now() - startedAt) };
    if (Number.isInteger(result?.attempts) && result.attempts >= 0) out.attempts = result.attempts;
    if (result?.route !== null && typeof result?.route === 'object' && !Array.isArray(result.route)) out.route = result.route;
    if (result?.usage !== null && typeof result?.usage === 'object' && !Array.isArray(result.usage)) out.usage = result.usage;
    return out;
}

function mergeUsage(first, second) {
    const firstValid = first !== null && typeof first === 'object' && !Array.isArray(first);
    const secondValid = second !== null && typeof second === 'object' && !Array.isArray(second);
    if (!firstValid && !secondValid) return null;
    if (!firstValid) return { ...second };
    if (!secondValid) return { ...first };
    const merged = { ...first };
    for (const [key, value] of Object.entries(second)) {
        merged[key] = typeof value === 'number' && typeof first[key] === 'number'
            ? first[key] + value
            : value;
    }
    return merged;
}

function continuationMetrics(first, second, startedAt, attempts) {
    const metrics = { ...engineCallMetrics(first, startedAt), attempts };
    const usage = mergeUsage(first?.usage, second?.usage);
    if (usage !== null) metrics.usage = usage;
    return metrics;
}

function persistedMetrics(draft) {
    const out = {};
    for (const key of ['durationMs', 'attempts', 'route', 'usage']) {
        if (draft[key] !== undefined) out[key] = draft[key];
    }
    return out;
}

function upsertChapterRecord(checkpoint, record) {
    const index = checkpoint.records.findIndex((row) => row.chapter === record.chapter);
    const next = { ...(index >= 0 ? checkpoint.records[index] : {}), ...record, updatedAt: new Date().toISOString() };
    if (index >= 0) checkpoint.records[index] = next;
    else checkpoint.records.push(next);
}

/**
 * 跑一次批量起草：计划 → 并发生成 → 串行提交。
 *
 * 生成失败或提交被门禁拦下都只影响那一章（`ok:false` + 原因），其余照落。
 * @returns {{items, results, concurrency, warnings, stats}}
 */
export async function runDraftBatch({
    engine, config, io, p, book, novel, from, count,
    concurrency = 1, force = false, onEvent = null, signal = null, sessionId, sessionCandidates,
}) {
    const warnings = [];
    const runId = newRunId();
    // 字数口径按本书档位现算（自定义 > 平台 > 插件默认）——批量起草与工具面写章、写前简报
  // 必须同一份 config，否则 D2 落盘的章会绕过用户给这本书设的区间（「先写后删」的
    // 批量版：D2 按默认 4000 上限放行，回头 novel_audit 按本书口径判超长）。
    const { config: bookConfig, source: charSource } = effectiveCharConfig(config, novel);
    if (charSource !== 'config') {
        warnings.push(`本章字数区间 ${bookConfig.minChapterChars}–${bookConfig.maxChapterChars}（出处：${charConfigSourceLabel(charSource, novel)}）`);
    }
    // 账本自动抽取（ledgerExtract.enabled，**默认开**）：开了每章 +1 次 ledger 通道小调用，
    // 成功把 batch-no-ledger major 债换成 ledger-pending minor；显式 enabled:false 才关
    // （关了只记 batch-no-ledger 债）。默认翻过来是 P3 的结论：默认关等于「加速器一开，
    // 记忆链就断」——批量写 20 章就是 20 章的记忆空白，代价比每章一次短调用大得多。
    // 两个量只依赖 config，提到函数级，供提交循环与批次收尾警示共用同一判定。
    const ledgerExtractOn = config?.ledgerExtract?.enabled !== false;
    const ledgerMaxLines = Number.isInteger(config?.ledgerExtract?.maxLines) && config.ledgerExtract.maxLines >= 1
        ? config.ledgerExtract.maxLines : 8;
    // 有界修复回环（draftRepair.enabled，默认关）：提交被正文级门禁拒时喂回 draft 通道
    // 整章重写再交门禁，最多 rounds 轮；预算耗尽仍拒 → 该章 needs-attention 终态（不再自动重试）。
    // 与熔断（同章连续驳回 3 次）天然互锁：rounds=2 时预算耗尽的第 3 次驳回正好触发熔断，
    // resume 时 planDraftBatch 的熔断闸自动挡下该章并指引改细纲/场景契约——回环永不无界。
    const draftRepairOn = config?.draftRepair?.enabled === true;
    const repairRounds = Number.isInteger(config?.draftRepair?.rounds) && config.draftRepair.rounds >= 1
        ? Math.min(config.draftRepair.rounds, 3) : 2;
    const availableOutlines = [];
    for (let n = from; n < from + count; n += 1) {
        if ((await io.readText(p.chapterOutline(n))) !== null) availableOutlines.push(n);
    }
    const approvedOutlines = Object.keys(novel.approvals?.outline ?? {}).map(Number);
    // coverage-drop（近 3 章 gate.coverage 均 <80）只拦批量这一条机器通道：旗标算法复用
    // quality-trend 的既有口径（不抄第二份阈值），单章 scene-not-covered 仍恒为 warn。
    // 审计/索引读不到时按「无旗标」降级，绝不把体检不可用变成起草全停。
    let coverageDrop = false;
    try {
        const auditText = await io.readText(p.audit);
        coverageDrop = qualityTrend(auditText, novel).riskFlags.includes('coverage-drop');
    } catch { /* 旗标是护栏旁证，读不到不阻断起草 */ }
    const plan = planDraftBatch({ novel, from, count, availableOutlines, approvedOutlines, force, coverageDrop });
    warnings.push(...plan.warnings);

    // 约束②：上下文预算 ×N —— 没有场景契约就退回串行
    const contracts = (await io.readJson(p.sceneContracts)) ?? {};
    const covered = plan.ready.filter((n) => contractFor(contracts, n) !== null).length;
    let limit = Math.max(1, Math.min(Number.isInteger(concurrency) && concurrency >= 1 ? concurrency : 1, MAX_CONCURRENCY));
    if (limit > 1 && covered === 0) {
        warnings.push(`这 ${plan.ready.length} 章都没有场景契约（上下文未裁剪）——已把并发降到 1（novel_scene save 建契约后可提速）`);
        limit = 1;
    } else if (limit > 1 && covered < plan.ready.length) {
        warnings.push(`只有 ${covered}/${plan.ready.length} 章有场景契约，未裁剪的章上下文更重，注意额度`);
    }
    if (limit > 1 && plan.ready.length > 1) {
        warnings.push('并发生成：第 2 章起未必看得到前面章节的正文（并发下还没写出来），衔接主要依赖细纲——连环悬念章建议并发 1 串行写（串行时同批上一章草稿会滚动进下一章简报）');
    }

    // 并发>1 时父锚定**只解析一次**：多章并发各自 agents.resume 同一持久化会话
    // 有撞宿主持久化写锁的风险。解析结果经 run({ parent }) 传给
    // 每一章。解析失败→并发降 1，让单章路径自己锚定、给出完整的人话诊断。
    // （typeof 守卫：测试替身引擎可能只实现 run。）
    let sharedParent;
    if (limit > 1 && typeof engine.anchor === 'function') {
        const a = await engine.anchor({ channel: 'draft', sessionId, sessionIds: sessionCandidates, signal });
        if (a.ok) {
            sharedParent = a.parent;
        } else {
            limit = 1;
            warnings.push('父会话锚定失败——已把并发降为 1 逐章重试（' + String(a.error?.message ?? a.error).slice(0, 120) + '）');
        }
    }

    const emit = (event) => { if (typeof onEvent === 'function') onEvent(event); };
    const todo = plan.items.filter((i) => !i.blocked);

    // ── 断点检查点（.novel/batch-checkpoint.json，机器状态）──────────────────
    // 每章提交/被拦后更新；REST `resume:true` 从这里恢复参数。检查点写失败不阻断
    // 批量（它是便利设施，正确性靠 planDraftBatch 对已落盘章的自动拦截——重跑同
    // 范围天然跳过已完成的章）。
    const checkpoint = {
        book, runId, from, count, concurrency: limit, force: force === true,
        status: 'running', startedAt: new Date().toISOString(),
        completed: [], failed: [], records: [],
    };
    // 并发写守卫（审查 L1）：两个 runDraftBatch 并发时，旧实现的 'auto' 整体覆盖会让
    // 后启动者把 startedAt 刷成自己的 now——resume 侧的 10 分钟防重入窗口被反复重置，
    // 面板「续跑」在批次正常结束前一直 409。现在每轮先读盘：盘上是**别人**的运行中
    // 检查点（startedAt 不同且未过期，与 insights.js resume 侧同一窗口/漂移语义）就让路，
    // 不动它的文件；自己的写走读时版本 + writeJsonAtVersion 守卫，抢写冲突重读重判一次。
    const CK_RUNNING_WINDOW_MS = 10 * 60_000;
    const saveCk = async () => {
        for (let attempt = 0; attempt < 2; attempt += 1) {
            try {
                const { value: cur, version } = await io.readJsonWithVersion(p.batchCheckpoint);
                if (cur && cur.status === 'running' && cur.startedAt !== checkpoint.startedAt) {
                    const age = Date.now() - Date.parse(cur.startedAt);
                    if (Number.isFinite(age) && age >= -60_000 && age < CK_RUNNING_WINDOW_MS) return;
                }
                await io.writeJsonAtVersion(p.batchCheckpoint, checkpoint, version);
                return;
            } catch (error) {
                if (!isVersionConflict(error)) return; /* 检查点失败不阻断 */
                // 冲突：读后写前被人抢先——重读盘上现况再判一次
            }
        }
    };
    await saveCk();

    // ── 阶段一：并发生成草稿 ────────────────────────────────────────────────
    // 滚动上下文：同批已生成的上一章草稿递给下一章简报（串行时恒成立；并发时
    // 谁先生成完谁被看见，不保证）。此前全批简报都基于提交前同一快照，第 N+1 章
    // 看不见第 N 章正文/摘要，衔接只能靠细纲硬撑。
    const generatedPredecessors = new Map();
    const drafts = (
        await mapWithConcurrency(todo, limit, async (item) => {
        const n = item.chapter;
        let recorder = null;
        // 提到 try 外：外层 catch（引擎解析前即败等）的留痕记录也要带调用指标——
        // boot 宿主这类无引擎环境里，失败章的 records 同样应有 attempts/durationMs。
        let callStartedAt = null;
        let totalAttempts = 0;
        try {
            emit({ type: 'draft-start', chapter: n });
            // audience:'batch' —— 上下文包只有一个实现，但会话纪律段（待批提案/交付/输出预算）
            // 对单次补全的起草引擎没有读者：它没有工具可调、不向用户汇报。
            const brief = await buildBriefing({ config: bookConfig, io, book, novel, n, audience: 'batch', predecessor: generatedPredecessors.get(n - 1) ?? null });
            // 落一份依据指纹（与 novel_briefing 同一份记录）：批量是先给所有章建简报、
            // 再逐章提交，若期间有人改了细纲/契约，提交时就会报「简报已过期」。
            await recordBasis(io, p, n, brief.basis);
            callStartedAt = Date.now();
            const system = draftSystem(bookConfig);
            const sourceHash = sha256(`${brief.basis?.digest ?? ''}:${novel.chapters?.[String(n - 1)]?.latest ?? 0}`);
            recorder = createRecoveryRecorder({ io, p, book, runId, chapter: n, sourceHash });
            await recorder.start();
            let activeBrief = brief;
            let activePrompt = buildDraftPrompt({ chapter: n, briefing: activeBrief.rendered, chapterOutline: activeBrief.chapterOutline });
            let r = null;
            const adaptiveWarnings = [];
            for (let contextRound = 0; contextRound < 2; contextRound += 1) {
                r = await engine.run('draft', {
                    system,
                    prompt: activePrompt,
                    signal,
                    sessionId,
                    sessionIds: sessionCandidates,
                    onDelta: recorder.onDelta,
                    ...(sharedParent !== undefined ? { parent: sharedParent } : {}),
                });
                totalAttempts += Number.isInteger(r.attempts) ? r.attempts : 0;
                if (r.ok || !isContextWindowExceeded(r.error) || contextRound === 1) break;
                const nextBudget = reducedContextBudget(bookConfig.contextBudgetChars);
                if (nextBudget === null || nextBudget >= bookConfig.contextBudgetChars) break;
                activeBrief = await buildBriefing({
                    config: { ...bookConfig, contextBudgetChars: nextBudget }, io, book, novel, n, audience: 'batch',
                    predecessor: generatedPredecessors.get(n - 1) ?? null,
                });
                const nextPrompt = buildDraftPrompt({ chapter: n, briefing: activeBrief.rendered, chapterOutline: activeBrief.chapterOutline });
                if (nextPrompt === activePrompt) {
                    adaptiveWarnings.push('模型上下文超限，但必需材料已无法继续裁剪——未原样重试');
                    break;
                }
                activePrompt = nextPrompt;
                await recordBasis(io, p, n, activeBrief.basis);
                await recorder.resetForContextRetry(contextRound + 1);
                adaptiveWarnings.push(`模型上下文超限：已把可选简报预算按字符从 ${bookConfig.contextBudgetChars} 缩到 ${nextBudget}，保留细纲与硬约束后重建一次`);
            }
            let metrics = { ...engineCallMetrics(r, callStartedAt), attempts: totalAttempts };
            if (!r.ok) {
                emit({ type: 'draft-failed', chapter: n, code: r.error.code });
                const recovery = await recorder.finish(r);
                return { chapter: n, ok: false, stage: 'generate', reason: `${r.error.message}（${r.error.advice}）`, error: r.error, recoveryId: recovery.id, briefWarnings: adaptiveWarnings, ...metrics };
            }
            let content = extractChapterText(r.text);
            if (content === '') {
                const error = { code: 'EMPTY_CHAPTER', message: '模型输出里没有可用正文（可能只回了说明）' };
                const recovery = await recorder.finish(r, { status: 'failed', content: r.text, error });
                return { chapter: n, ok: false, stage: 'generate', code: error.code, reason: error.message, recoveryId: recovery.id, briefWarnings: adaptiveWarnings, ...metrics };
            }
            // ── 短稿有界续写（1.6.x，仅批量路径）──────────────────────────────
            // 单次补全没有「继续」的动作：模型常在没写完下限时收尾。给**一次**续写机会，
            // 从最后一段接着写、明确不许重复；合并后仍走完整 chapter-commit 门禁。
            // 截断稿不续（半句接半句更容易重复，交给截断门禁驳回后重写）。
            // 超上限**绝不裁剪**：按生成失败处理，省得裁掉剧情。
            let continuationNote = null;
            const draftChars = visibleChars(content);
            const trunc = truncatedDraft(content);
            if (draftChars < bookConfig.minChapterChars && !trunc.truncated) {
                try {
                    const contPrompt = buildContinuationPrompt({
                        prompt: activePrompt, draft: content,
                        minChars: bookConfig.minChapterChars, maxChars: bookConfig.maxChapterChars,
                    });
                    await recorder.beginContinuation(content);
                    const r2 = await engine.run('draft', {
                        system, prompt: contPrompt, signal, sessionId, sessionIds: sessionCandidates,
                        onDelta: recorder.onDelta,
                        ...(sharedParent !== undefined ? { parent: sharedParent } : {}),
                    });
                    totalAttempts += Number.isInteger(r2.attempts) ? r2.attempts : 0;
                    metrics = continuationMetrics(r, r2, callStartedAt, totalAttempts);
                    const more = r2.ok ? extractChapterText(r2.text).trim() : '';
                    if (more === '') {
                        continuationNote = r2.ok
                            ? `短稿续写没有产出可用正文（初稿 ${draftChars} 字 < 下限 ${bookConfig.minChapterChars}）`
                            : `短稿续写失败（${r2.error.code}：${r2.error.message}），保留初稿`;
                    } else {
                        const merged = `${content.replace(/\s+$/, '')}\n\n${more}`;
                        const repeated = findContinuationRepeat(content, more);
                        if (repeated !== null) {
                            const error = {
                                code: 'CONTINUATION_REPEAT',
                                message: `续写重复了${repeated}——未合并，整章不落盘；请只生成初稿之后的新内容`,
                            };
                            emit({ type: 'draft-failed', chapter: n, code: error.code });
                            const recovery = await recorder.finish(null, { status: 'failed', content: merged, error });
                            return { chapter: n, ok: false, stage: 'generate', code: error.code, reason: error.message, recoveryId: recovery.id, briefWarnings: adaptiveWarnings, ...metrics };
                        }
                        const mergedChars = visibleChars(merged);
                        if (mergedChars > bookConfig.maxChapterChars) {
                            const error = {
                                code: 'CONTINUATION_OVERFLOW',
                                message: `续写后 ${mergedChars} 字超出本章上限 ${bookConfig.maxChapterChars} 字——按约定不裁剪，整章不落盘；请缩短续写或改用 novel_write_chapter 单章重写`,
                            };
                            emit({ type: 'draft-failed', chapter: n, code: error.code });
                            const recovery = await recorder.finish(null, { status: 'failed', error });
                            return { chapter: n, ok: false, stage: 'generate', code: error.code, reason: error.message, recoveryId: recovery.id, briefWarnings: [...adaptiveWarnings, continuationNote ?? ''].filter(Boolean), ...metrics };
                        }
                        content = merged;
                        continuationNote = `短稿续写：初稿 ${draftChars} 字，补写 ${mergedChars - draftChars} 字，合并 ${mergedChars} 字（门禁照常）`;
                    }
                } catch (error) {
                    // 续写是加分项：它失败不该把已经生成的初稿一起扔掉；初稿继续走门禁。
                    metrics = { ...engineCallMetrics(r, callStartedAt), attempts: totalAttempts };
                    continuationNote = `短稿续写异常（${error?.message ?? error}），保留初稿`;
                }
            }
            emit({ type: 'draft-done', chapter: n, chars: content.length });
            const predMeta = deriveTitleSummary(activeBrief.chapterOutline ?? '', n);
            generatedPredecessors.set(n, { chapter: n, text: content, title: predMeta.title, summary: predMeta.summary });
            const recovery = await recorder.finish({ ...r, attempts: totalAttempts }, { status: 'generated', content });
            return {
                chapter: n, ok: true, content, chars: content.length, briefingChars: activeBrief.totalChars,
                briefWarnings: [...brief.warnings, ...adaptiveWarnings, ...(continuationNote === null ? [] : [continuationNote])],
                recoveryId: recovery.id, recoveryRecorder: recorder, ...metrics,
                // 有界修复回环（draftRepair.enabled）用：提交被拒时整章重写所需的
                // 提示与系统面（同一份 activePrompt/system，不重取简报）。
                draftPrompt: activePrompt, draftSystem: system,
            };
        } catch (error) {
            const recovery = recorder === null ? null : await recorder.finish(null, { status: 'failed', error });
            const caughtMetrics = callStartedAt === null ? {} : { durationMs: Math.max(0, Date.now() - callStartedAt) };
            return { chapter: n, ok: false, stage: 'generate', code: error?.code ?? 'DRAFT_EXCEPTION', reason: String(error?.message ?? error), attempts: totalAttempts, ...caughtMetrics, ...(recovery === null ? {} : { recoveryId: recovery.id }) };
        }
    }, { signal })
    ).map((r, i) => (r instanceof Error
        ? { chapter: todo[i]?.chapter, ok: false, stage: 'generate', reason: `生成器异常：${r.message}` }
        : r));

    // ── 阶段二：逐章串行提交（同一条硬约束链）──────────────────────────────
    // L6 修复：abort 信号会让 mapWithConcurrency 在 results 里留下 undefined 空洞
    // ——此前空洞走进 !d.ok 被当成失败章，产出没有章号的幽灵结果行。
    const cancelled = drafts.filter((d) => d === undefined).length;
    if (cancelled > 0) warnings.push(`有 ${cancelled} 章因取消信号未生成（批次已被中断）`);
    drafts.forEach((draft, index) => {
        if (draft !== undefined) return;
        upsertChapterRecord(checkpoint, {
            chapter: todo[index]?.chapter, status: 'cancelled', stage: 'generate',
            code: 'ABORTED', reason: '批次被取消，本章未生成',
        });
    });
    const results = [];
    for (const d of drafts) {
        if (d === undefined) continue;
        if (!d.ok) {
            checkpoint.failed.push(d.chapter);
            upsertChapterRecord(checkpoint, {
                chapter: d.chapter, status: 'failed', stage: d.stage ?? 'generate',
                code: d.error?.code ?? d.code ?? 'DRAFT_FAILED', reason: d.reason,
                ...(d.recoveryId === undefined ? {} : { recoveryId: d.recoveryId }),
                ...persistedMetrics(d),
            });
            await saveCk();
            results.push({ ...d, committed: false });
            continue;
        }
        const n = d.chapter;
        const outlineText = (await io.readText(p.chapterOutline(n))) ?? '';
        const { title, summary } = deriveTitleSummary(outlineText, n);
        // 批量提交传 castNames:[] / updates:[]——本章没有事实/伏笔/认知落账通道，正文里的
        // 状态变化与开钩不会进账本（后续章节的内容门禁看不见）。每章落一条 batch-no-ledger
        // major 债使缺口可见：novel_ledger 补录后由作者结清（模型面 settle 只结 minor）。只在成功落盘时记
        // （被门禁拦下的章没进书，不欠债）。开了 ledgerExtract 时，抽取成功会把本债换成
        // ledger-pending minor；失败/未开则保留。
        const batchLedgerDebt = makeDebt({
            code: 'batch-no-ledger',
            message: `第${n}章经批量起草落盘，但批量路径没有账本通道（无 facts_updates / 无伏笔登记）——`
                + '正文里的人物状态变化与新开的钩子没进事实/伏笔账本，后续章节的内容门禁看不见它们。'
                + '回头用 novel_ledger update / foreshadow_setup 补录本章变化，再请作者在面板核对结清本条债（模型面 settle 只结 minor）',
            chapter: n,
            ts: new Date().toISOString(),
        });
        try {
            emit({ type: 'commit-start', chapter: n });
            // 首次提交 + 有界修复回环（draftRepair.enabled）：正文级门禁拒时喂回 draft 通道
            // 整章重写再交门禁，最多 repairRounds 轮；仍拒/不可修复/关环则走原拒稿处理。
            const maxRepair = draftRepairOn ? repairRounds : 0;
            let activeContent = d.content;   // 最终提交采用的正文（未修＝初稿 d.content）
            let repairRoundsUsed = 0;
            let committed = null;
            let rejectError = null;
            for (let round = 0; round <= maxRepair; round += 1) {
                try {
                    committed = await commitChapter({
                        config: bookConfig, io, p, book, novel, n,
                        title, content: activeContent, summary,
                        castNames: [], updates: [], force: force === true,
                        committedBy: 'agent',
                        engine,
                        extraDebts: [batchLedgerDebt],
                    });
                    rejectError = null;
                    break; // 提交成功
                } catch (error) {
                    rejectError = error;
                    // 触发重写的全部前置（缺一即落到拒稿处理，不无界烧调用）：
                    //  ① 环开着；② 正文级拒稿（机审/内容门禁/细纲禁项——结构级拒稿重写救不了）；
                    //  ③ 有修复材料（生成阶段带下来的 draftPrompt/draftSystem）；④ 引擎可用；
                    //  ⑤ 还有预算（round < maxRepair）
                    if (!isRepairableRejection(error)
                        || round >= maxRepair
                        || typeof d.draftPrompt !== 'string' || typeof engine?.run !== 'function') {
                        break;
                    }
                    const r = await engine.run('draft', {
                        system: d.draftSystem,
                        prompt: buildRepairPrompt({
                            prompt: d.draftPrompt, draft: activeContent,
                            rejection: String(error?.message ?? error),
                            minChars: bookConfig.minChapterChars, maxChars: bookConfig.maxChapterChars,
                        }),
                        signal, sessionId, sessionIds: sessionCandidates,
                        ...(sharedParent !== undefined ? { parent: sharedParent } : {}),
                    });
                    // 不挂 onDelta：恢复候选保持初稿（候选语义是「第一次生成的正文」，修复稿不覆盖）。
                    const repaired = r.ok ? extractChapterText(r.text).trim() : '';
                    if (repaired === '') {
                        warnings.push(`第${n}章修复重写失败（${r.error?.code ?? r.error?.message ?? 'unknown'}）——保留上一版进拒稿处理`);
                        break; // 修复引擎本身失败：不再烧，落到拒稿
                    }
                    activeContent = repaired;
                    repairRoundsUsed += 1;
                    emit({ type: 'commit-repair', chapter: n, round: repairRoundsUsed });
                }
            }

            if (rejectError === null) {
                emit({ type: 'commit-done', chapter: n, version: committed.version });
                checkpoint.completed.push(n);
                await d.recoveryRecorder?.committed(committed);
                upsertChapterRecord(checkpoint, {
                    chapter: n, status: 'completed', stage: 'commit',
                    title, chars: committed.chars, version: committed.version,
                    contentGate: committed.contentGate.ok ? 'pass' : 'forced', noai: committed.noai.score,
                    ...(repairRoundsUsed > 0 ? { repairRounds: repairRoundsUsed } : {}),
                    ...persistedMetrics(d),
                });
                await saveCk();
                results.push({
                    chapter: n, ok: true, committed: true, title, chars: committed.chars,
                    version: committed.version, path: committed.path,
                    contentGate: committed.contentGate.ok ? 'pass' : 'forced',
                    noai: committed.noai.score,
                    warnings: [...(d.briefWarnings ?? []), ...committed.warnings],
                });
                // 在飞自动打标落定再继续/返回：批量循环里如果进程级退出或下一章紧接着
                // 提交，后台任务会被丢或与下一章抢索引句柄；等它本身不改变成稿结果。
                const pendingAnnotate = pendingAutoAnnotate(book);
                if (pendingAnnotate !== null) await pendingAnnotate;
                // 提交成功后 fire-and-forget 抽账本行（ledgerExtract.enabled 时）。
                // 用 activeContent（最终提交的生成原文）抽——证据原句逐字校验对生成文本做，
                // 落盘规范化文的引号改写会让校验整批失败（见 ledger-extract 模块头）。
                // 按书串行排队、不阻塞本循环、异常由 fireLedgerExtract 内部兜底。
                if (ledgerExtractOn) {
                    // 等本章抽取落账再提交下一章：下一章内容门禁要读 facts，
                    // 抽取还在后台队列里 = 门禁看不见本章状态变化（盲区）。
                    // 代价是批次总时长多串行 N 次小调用，换账本链不断。
                    await fireLedgerExtract({ io, p, book, chapter: n, content: activeContent, engine, maxLines: ledgerMaxLines });
                }
            } else {
                // 门禁拦下（或修复预算耗尽仍拦）：这一章不落盘，其余照旧（不整批回滚）
                emit({ type: 'commit-rejected', chapter: n });
                checkpoint.failed.push(n);
                // needs-attention：环开着且真的烧过修复轮仍被拒（修复救不了，需人工）；
                // 默认行为（环关）或结构级拒稿保持 failed（原语义，断点续跑照旧）。
                const needsAttention = draftRepairOn && repairRoundsUsed > 0;
                // 定向回退：修复轮烧完仍被拒 = 正文层面救不了。把拒因分类落到
                // 「改哪份文档、哪一段、影响哪几章」，别让人对着笼统提示再试一轮。
                const advice = rollbackAdvice({ novel, chapter: n, chapterOutline: outlineText });
                upsertChapterRecord(checkpoint, {
                    chapter: n,
                    status: needsAttention ? 'needs-attention' : 'failed', stage: 'commit',
                    code: rejectError?.code ?? 'COMMIT_FAILED',
                    reason: String(rejectError?.message ?? rejectError),
                    ...(needsAttention
                        ? { note: `已自动修复 ${repairRoundsUsed} 轮仍被门禁拒——正文层面修不动了，多半是细纲/场景契约问题：改细纲并重新 approve（或改 novel_scene）后 resume 重试。定向回退：${advice.summary}；先改：${advice.target}。${advice.steps[0]}` }
                        : {}),
                    ...(repairRoundsUsed > 0 ? { repairRounds: repairRoundsUsed } : {}),
                    ...(d.recoveryId === undefined ? {} : { recoveryId: d.recoveryId }),
                    ...persistedMetrics(d),
                });
                await saveCk();
                results.push({
                    chapter: n, ok: false, committed: false, stage: 'commit',
                    ...(needsAttention ? { needsAttention: true } : {}),
                    ...(repairRoundsUsed > 0 ? { repairRounds: repairRoundsUsed } : {}),
                    ...(d.recoveryId === undefined ? {} : { recoveryId: d.recoveryId }),
                    reason: String(rejectError?.message ?? rejectError),
                });
                await d.recoveryRecorder?.finish(null, { status: 'rejected', content: activeContent, error: rejectError });
            }
        } catch (error) {
            // 意外异常（io/recorder/检查点写失败，非门禁拒稿）：与重构前同一语义——
            // 本章不落盘，其余章照旧。门禁拒稿已在上面的回环里内部分流，不会走到这里。
            emit({ type: 'commit-rejected', chapter: n });
            if (!checkpoint.failed.includes(n)) checkpoint.failed.push(n);
            upsertChapterRecord(checkpoint, {
                chapter: n, status: 'failed', stage: 'commit',
                code: error?.code ?? 'COMMIT_FAILED', reason: String(error?.message ?? error),
                ...(d.recoveryId === undefined ? {} : { recoveryId: d.recoveryId }),
                ...persistedMetrics(d),
            });
            await saveCk();
            results.push({
                chapter: n, ok: false, committed: false, stage: 'commit',
                ...(d.recoveryId === undefined ? {} : { recoveryId: d.recoveryId }),
                reason: String(error?.message ?? error),
            });
            await d.recoveryRecorder?.finish(null, { status: 'rejected', content: d.content, error });
        }
    }

    const committedCount = results.filter((r) => r.committed).length;
    // 全部尝试章都落盘才算 done；有被拦/取消/未生成 → partial（可 resume 重试）。
    checkpoint.status = (todo.length === 0 || (results.length === todo.length && results.every((r) => r.ok))) ? 'done' : 'partial';
    checkpoint.finishedAt = new Date().toISOString();
    await saveCk();
    // 批次收尾警示：落盘章没有账本通道，每章已记 batch-no-ledger 债，这里给一次总账。
    if (committedCount > 0) {
        if (ledgerExtractOn) {
            warnings.push(`本批 ${committedCount} 章落盘，账本自动抽取已逐章完成（ledgerExtract）——成功章的 batch-no-ledger 债已换成 ledger-pending（待你复核 pending 行）；`
                + '抽取失败/部分落账的章保留 batch-no-ledger major 债，回头用 novel_ledger 补录。以 novel_quality 的债表为准');
        } else {
            warnings.push(`本批 ${committedCount} 章落盘，但批量路径没有账本通道：这些章的人物状态变化/新开钩子没进事实/伏笔账本`
                + '（每章已记 batch-no-ledger 债，major 级）。继续往下写前，先回头 novel_ledger update / foreshadow_setup 补录，'
                + '再请作者在面板核对结清（模型面 settle 只结 minor）');
        }
    }
    const needsAttentionChapters = results.filter((r) => r.needsAttention === true).map((r) => r.chapter);
    if (needsAttentionChapters.length > 0) {
        warnings.push(`本批 ${needsAttentionChapters.length} 章修复预算耗尽仍被门禁拒（${needsAttentionChapters.join('、')} 章，draftRepair）——正文层面已修到不动，`
            + '问题多半在细纲/场景契约：改细纲并重新 approve（或改 novel_scene）后 resume 重试；该章连续驳回满 3 次将熔断，改前先看 records 里各章的驳回原因');
    }
    const stats = {
        planned: count,
        attempted: todo.length,
        blockedAtPlan: plan.blocked.length,
        committed: committedCount,
        failed: results.length - committedCount,
        needsAttention: needsAttentionChapters.length,
    };
    return { items: plan.items, results, concurrency: limit, warnings, stats, checkpoint };
}
