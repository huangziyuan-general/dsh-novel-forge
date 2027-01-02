// lib/briefing.js — 写前上下文包的组装（供给侧）。
//
// 从 novel_briefing 工具里抽出来，因为现在有**第二个消费者**：D2 并发批量起草。
// 批量起草的每一章都要一份上下文包，若各写一份，场景契约裁剪（B3）、语言基因卡（E3）、
// 悬念洗白这些保护就会在批量路径上悄悄失效 —— 那正是并发最危险的地方。
//
// 一句话：**上下文包的组装只有一个实现**。

import { pathsFor, chapterRelPath, effectiveCharConfig } from './store.js';
import { reviewForPlatform, PLATFORM_IDS } from './platform-review.js';
import { checkOutlineFactAttribution } from './outline-continuity.js';
import { HOST_COMPENSATION_SECTIONS } from './discipline.js';
import { buildContextPack, matchWorldEntries, renderPack, hardIntegrity } from './contextpack.js';
import { factsDigest, foreshadowDigest, overdueForeshadows, openForeshadows } from './ledger.js';
import { cognitionView, cognitionSection, cognitionWarnings } from './cognition.js';
import { termsDigest } from './glossary.js';
import { extractAnchors, styleFingerprintLine } from './style.js';
import { contractFor, resolveSceneCast, renderContractSection, contractDigest, scrubHiddenNames } from './scene-contract.js';
import { normalizeVoiceStored, renderVoiceCard, protagonistNameOf, narrativeWeights, rankVoiceNames } from './voice.js';
import { detectHookKind } from './hook.js';
import { chapterCharTarget, paragraphSpecRange, CHAR_MARGIN, PARAGRAPH_SPEC_MAX } from './audit.js';
import { firstDraftByChapter } from './health.js';
import { sceneCharBudget } from './gate-metrics.js';
import { computeBasis } from './basis.js';
import { pacingRecommendation } from './pacing.js';
import { pledgeBriefingSection } from './pledges.js';
import { renderSamplesSection } from './samples.js';
import { renderWritingRulesSection } from './writing-rules.js';
import { relatedChapters, renderRelatedChaptersSection } from './related-chapters.js';
import { emotionBeatFor, renderEmotionBeatSection } from './emotion-beat.js';
import { renderWorldRulesSection } from './world-rules.js';
import { renderLadderSection } from './ladders.js';
import { renderStrategySection } from './strategy.js';
import { loadStrategy } from './strategy-io.js';
import { parsePromiseTerms, renderPromiseTermSection } from './promise-terms.js';
import { parsePromiseClauses, promiseClauseStates, renderPromiseForInjection } from './promise-state.js';
import { parseSignatureActions } from './promise-terms.js';
import { xrayDrift, renderXraySection, signatureActionCurve } from './xray.js';
import { renderSignatureActionSection } from './xray.js';
// 索引新鲜度只读收口（create:false，简报绝不凭空造索引）
import { readIndexedChapters } from './index-store.js';
import { renderPreferences } from './preferences.js';
import { pendingHardDebts } from './hard-debt-gate.js';
import { pendingDebts } from './quality-debt.js';
import { progressOf, archivedChaptersOf, liveChaptersOf } from './rollback-tx.js';

/**
 * 组装第 n 章的写前上下文包。
 *
 * @param config.scanTopK / config.contextBudgetChars 生效
 * @param io     fsio
 * @param p      pathsFor(book)（缺省时按 book 现算）
 * @param novel  novel.json
 * @param n      章号
 * @param castNames 显式指定出场人物；缺省用工程 cast 前 8
 * @param audience 'session'（默认：会话里模型自己写章，带会话纪律段）|
 *                 'batch'（D2 旁路引擎单发起草：没有工具可调、不向用户汇报，不注入会话纪律段）
 * @returns {chapter, sections, totalChars, dropped, truncated, rendered, warnings, contract, hiddenCount, droppedCast, voiceCount, contractDigest, basis}
 */
export async function buildBriefing({ config, io, book, novel, n, castNames = null, audience = 'session', p = pathsFor(book), predecessor = null }) {
    if (!Number.isInteger(n) || n < 1) throw new Error('chapter 必须是正整数');
    if (audience !== 'session' && audience !== 'batch') throw new Error(`audience 只能是 'session' 或 'batch'（收到 ${String(audience)}）`);
    const warnings = [];

    const chapterOutline = (await io.readText(p.chapterOutline(n))) ?? '';
    if (chapterOutline === '') warnings.push(`第${n}章细纲不存在——写章会被门禁拦下，先 novel_outline save_chapter`);
    const bookOutline = (await io.readText(p.bookOutline)) ?? '';
    if (bookOutline === '') warnings.push('全书大纲不存在（novel_outline save_book）');

    // 场景契约（B3）：有契约时只注入出场人物、按白名单挑世界书条目。
    const contracts = (await io.readJson(p.sceneContracts)) ?? {};
    const contract = contractFor(contracts, n);
    const requestedCast = castNames !== null ? castNames : (novel.cast ?? []).slice(0, 8);
    const sceneCast = resolveSceneCast({ contract, cast: requestedCast });
    const names = sceneCast.inject;
    if (sceneCast.contradictions.length > 0) {
        warnings.push(`场景契约里「${sceneCast.contradictions.join('、')}」同时是出场与隐藏——按隐藏优先处理，本章不注入`);
    }
    if (contract !== null && sceneCast.dropped.length > 0) {
        warnings.push(`场景契约生效：只注入 ${names.length} 人的卡（未注入：${sceneCast.dropped.join('、')}）——需要谁出场就 novel_scene save 更新契约`);
    }
    if (names.length === 0) warnings.push('未指定出场人物且工程 cast 为空——人物卡不会被注入');
    const castCards = [];
    for (const name of names) {
        const card = await io.readText(p.character(name));
        if (card === null) warnings.push(`人物卡缺失：${name}（novel_character save）——该人物将以无卡状态写章`);
        else castCards.push({ name, card });
    }

    // 语言基因卡（E3）：防「千人一腔」的供给侧——有卡就结构化注入，没建的不强求。
    const voicesRaw = (await io.readJson(p.voices)) ?? {};
    const voiceCards = [];
    for (const name of names) {
        const card = renderVoiceCard(name, normalizeVoiceStored(voicesRaw[name]));
        if (card !== '') voiceCards.push({ name, card });
    }
    if (voiceCards.length === 0 && names.length >= 2) {
        warnings.push(`本章 ${names.length} 人同台，但没有语言基因卡——多角色对话容易「千人一腔」（novel_character voice 建卡）`);
    }

    const entries = (await io.readJson(p.worldbook)) ?? [];
    let worldEntries;
    if (contract !== null && contract.settings.length > 0) {
        // 契约白名单：只注入点名的条目（省预算、防无关设定干扰）
        const missing = contract.settings.filter((id) => !entries.some((e) => e.id === id));
        if (missing.length > 0) warnings.push(`契约世界书白名单里的 ${missing.join('、')} 不存在（novel_worldbook list 查 id）`);
        worldEntries = entries.filter((e) => contract.settings.includes(e.id));
    } else {
        worldEntries = matchWorldEntries(entries, [chapterOutline, names.join('、'), novel.logline ?? '']);
    }
    const facts = (await io.readJson(p.facts)) ?? [];
    for (const issue of checkOutlineFactAttribution({ chapter: n, outline: chapterOutline, facts, castNames: novel.cast ?? [] }).issues) {
        warnings.push(issue.message);
    }
    const cognitions = (await io.readJson(p.cognition)) ?? [];
    const glossaries = (await io.readJson(p.glossary)) ?? [];
    const foreshadows = (await io.readJson(p.foreshadows)) ?? [];
    // 关系/弧线台账：相关章节推荐（状态/关系两维）的数据源；缺失/损坏按空处理
    // （推荐是加分面，台账坏了不阻断简报——与上面各台账同一口径）。
    const relations = (await io.readJson(p.relations)) ?? [];
    const arcs = (await io.readJson(p.arcs)) ?? [];
    // 叙事契约与样稿库：v1.7.1 引入，但此前只有 novel_ledger 自己能看见——写章的简报
    // 不读就等于「登记了没人管」。两个账本缺失/损坏时按空处理（旧书完全兼容）。
    const pledges = (await io.readJson(p.pledges)) ?? [];
    const samples = (await io.readJson(p.samples)) ?? [];
    // 书级写法规则台账（作者定的「禁止/风险/鼓励」写法规矩）：缺失/损坏按空处理
    // （旧书完全兼容；登记入口是 novel_style rules_add）。
    const writingRules = (await io.readJson(p.writingRules)) ?? [];
    // 情感节拍卡（写前规划本章情感形状；登记入口是 novel_ledger beat_set）与
    // 世界规则台账（设定域 × 冲突优先级；登记入口是 novel_worldbook rules_add）。
    // 两者缺失/损坏按空处理——追加段是加分面，台账坏了不阻断简报（同上面各台账口径）。
    const emotionBeatCards = (await io.readJson(p.emotionBeats)) ?? {};
    const worldRules = (await io.readJson(p.worldRules)) ?? [];

    // 现行线口径：回退归档的旧线章、以及章号 ≥ n 的未来章，一律不进本章简报
    // （摘要/上章结尾/锚样本/体检/欠账）。此前多处只按章号取，回滚后重写时
    // 旧线摘要与结尾污染新线，重写早期章时未来章信号倒灌进上下文。
    const archivedSet = new Set(archivedChaptersOf(novel));
    const isLiveBefore = (k) => Number.isInteger(k) && k >= 1 && k < n && !archivedSet.has(k);

    const prev = archivedSet.has(n - 1) ? undefined : novel.chapters?.[String(n - 1)];
    let prevTail = '';
    let prevFull = null;
    if (prev?.path !== undefined) {
        // 路径收口（跟进项①同规）：prev.path 来自数据文件，手工改坏/导入污染时越书路径
        // 会直通 readText——与同函数其余读取点一样走 chapterRelPath，越书按缺章降级。
        const prevRel = chapterRelPath(prev, book);
        const prevText = prevRel === null ? null : await io.readText(prevRel);
        if (prevText !== null) {
            prevTail = prevText.trimEnd().slice(-600);
            prevFull = prevText;
        }
    } else if (n > 1 && predecessor?.chapter !== n - 1) {
        warnings.push(`第${n - 1}章尚未写——没有上一章结尾可衔接`);
    }
    // 批量滚动上下文：同批上一章刚生成、还没提交落盘时，盘上没有它的记录——
    // 调用方把草稿递进来当上一章（结尾衔接/锚样本/摘要），串行批量不再全批
    // 共用提交前的旧快照。草稿未过门禁，摘要行明确标注「同批草稿」。
    const predText = predecessor?.chapter === n - 1 && typeof predecessor.text === 'string' && predecessor.text.trim() !== ''
        ? predecessor.text : null;
    if (predText !== null && prevTail === '') {
        prevTail = predText.trimEnd().slice(-600);
        prevFull = predText;
    }

    // 锚包：从最近已写的 3 章里挑味道样本（对话段/叙述段各一），有基线再附指纹行。
    // recentTexts 提升到函数级：「连续 N 章无钩拖账」检测复用同一批正文（不重复读盘）。
    let anchors = [];
    let fingerprint = '';
    let recentTexts = [];
    if (n > 1) {
        if (predText !== null) recentTexts.push(predText);
        for (let k = n - 1; k >= Math.max(1, n - 12) && recentTexts.length < 3; k -= 1) {
            if (predText !== null && k === n - 1) continue; // 草稿已占上一章位，不读盘上旧版
            if (!isLiveBefore(k)) continue;
            // 路径收口（跟进项①）：锚段样本只从书内文件取，越书路径按缺章跳过。
            const rel = chapterRelPath(novel.chapters?.[String(k)], book);
            if (rel === null) continue;
            const t = await io.readText(rel);
            if (t !== null) recentTexts.push(t);
        }
        anchors = extractAnchors(recentTexts);
        const baselineRaw = await io.readJson(p.styleBaseline);
        if (baselineRaw?.baseline !== undefined) fingerprint = styleFingerprintLine(baselineRaw.baseline);
    }

    // 前文摘要（grounding 升级）：逐字 keyLines（写章链校验过是正文子串后留存的原文行）
    // **优先于**自由 summary——原句是机器验过的事实，summary 是模型自述。
    // 该章既无 keyLines 又无 summary → 只给标题（有记录但不空）。
    const summaries = Object.entries(novel.chapters ?? {})
        .filter(([k]) => isLiveBefore(Number(k)))
        .sort(([a], [b]) => Number(a) - Number(b))
        .map(([k, c]) => {
            const keyLines = Array.isArray(c.keyLines) ? c.keyLines.filter((s) => typeof s === 'string' && s.trim() !== '') : [];
            if (keyLines.length > 0) return `第${k}章《${c.title}》原句锚点（正文逐字，回忆前文优先按原句，勿改写）：${keyLines.join(' ／ ')}`;
            return `第${k}章《${c.title}》：${c.summary ?? ''}`;
        });
    if (predText !== null && !isLiveBefore(n - 1)) {
        summaries.push(`第${n - 1}章《${predecessor.title ?? ''}》（同批草稿，尚未提交）：${predecessor.summary ?? ''}`);
    }

    // 语言卡排序（0.20.x）：主角/视角独立配额，其余按叙事权重，不再按 cast 顺序均摊。
    // 主角判定：优先 novel.json 的 protagonist/pov/... 字段；没有就退回出场统计
  // （章节标题+摘要里的名字出现次数，两份书里分别是谁一眼可验：不写死名字）。
    let voiceLead = protagonistNameOf(novel);
    if (voiceLead !== null && !voiceCards.some((c) => c.name === voiceLead)) {
        // 声明的主角不在本章出场名单里：本章不强行给他配额（卡片都没注入）。
        voiceLead = null;
    }
    const voiceNames = voiceCards.map((c) => c.name);
    const voiceWeights = narrativeWeights({
        texts: [
            String(novel.title ?? ''),
            String(novel.logline ?? ''),
            ...Object.entries(novel.chapters ?? {})
                .filter(([k]) => isLiveBefore(Number(k)))
                .map(([, c]) => `${c?.title ?? ''} ${c?.summary ?? ''}`),
        ],
        names: voiceNames,
    });
    if (voiceLead === null && voiceNames.length > 0) {
        voiceLead = rankVoiceNames({ names: voiceNames, weights: voiceWeights })[0];
    }
    const rankedVoice = rankVoiceNames({ names: voiceNames, weights: voiceWeights, lead: voiceLead });
    voiceCards.sort((a, b) => rankedVoice.indexOf(a.name) - rankedVoice.indexOf(b.name));

    const overdue = overdueForeshadows(foreshadows, n);
    if (overdue.length > 0) {
        warnings.push(`伏笔超期未回收：${overdue.map((f) => `${f.id}（预计第${f.plan}章收，第${f.chapter}章埋）`).join('、')}——考虑本章或近期回收，别让读者忘了`);
    }

    // 0.19.0：上一章「开钩未登记」的跨轮可见——审校报告实证的漂移放大器：模型埋钩不
    // 登记（foreshadow_setup 是自愿调用），写前简报只认伏笔.json，新钩对后续所有章节
    // 不可见（开钩不登记、登场人物未进账时，后续简报对这些线索保持沉默）。
    // 这里对上一章重算：章末检出语义钩 + 台账无该章 setup → 在本章简报里点名。
    if (n > 1 && prevTail !== '') {
        const prevHook = detectHookKind(prevTail);
        if (prevHook !== null
            && !(foreshadows ?? []).some((f) => f && Number.isInteger(f.chapter) && f.chapter === n - 1)) {
            warnings.push(`第${n - 1}章章末是钩子（${prevHook}）但伏笔台账没有该章登记——若是新钩（新人物/新谜团），先 novel_ledger foreshadow_setup（chapter: ${n - 1}，带 plan 预计回收章）再写本章：未登记的钩子后续简报看不见，必忘。收束/呼应旧线的章末钩可忽略。`);
        }
    }

    // 上一章平台审稿未达标项带入本章简报：平台扣分项（章末无钩/对话占比超线/爽点节奏…）
    // 上一章回执里给过，但下一章动笔时没人再提——简报里点名一句，让模型这章避开同型问题。
    const platformId = String(novel.platform ?? '').trim().toLowerCase();
    if (n > 1 && prevFull !== null && prevFull.trim() !== '' && PLATFORM_IDS.includes(platformId)) {
        try {
            const { config: effConfig, source: effSource } = effectiveCharConfig(config ?? {}, novel);
            const review = reviewForPlatform({
                content: prevFull, chapter: n - 1, platform: platformId,
                charConfig: effConfig, charSource: effSource,
            });
            const failed = review.checks.filter((c) => !c.ok);
            if (!review.passed && failed.length > 0) {
                const items = failed.slice(0, 4).map((c) => `${c.label}${c.value ? `：${c.value}` : ''}`).join('；');
                warnings.push(`上一章（第${n - 1}章）平台审稿（${review.name} ${review.score}/100，需改）未达标项：${items}——本章逐项避开同型问题（逐条改法见 novel_audit platform 输出），别照抄上一章的结构`);
            }
        } catch { /* 平台审稿失败不阻断简报 */ }
    }

    // 连续 N 章无钩拖账（显性点名，不阻断）：欠账阻断只在「欠账未还 **且** 本章开新钩」
    // 触发（content-gate ②），无钩章只走 warning——「无钩章可绕过欠账阻断」是事实（那边
    // 代码注释自认）。本条不改阻断口径，只把「连续多章章末无钩 + 台账还有没回收的伏笔」
    // 变成显性信号：钩子断了读者没有追下去的理由，欠着的伏笔也没人接。判定确定性
    // （detectHookKind 词表，看末 160 字），所以进简报 warnings——每章写前都看得见，
    // 不靠模型自觉想起。窗口与锚包同款（最近 ≤3 章），故要求三章全无钩才点名：
    // 还账/过渡章连续两章无钩很常见，报太敏感这条信号会变成噪音。
    if (recentTexts.length >= 3) {
        let streak = 0;
        for (const t of recentTexts) {          // recentTexts 从近到远（第 n-1 章起）
            if (detectHookKind(t) !== null) break;
            streak += 1;
        }
        const open = openForeshadows(foreshadows);
        if (streak >= 3 && open.length > 0) {
            const shown = open.slice(0, 3).map((f) => `${f.id}（第${f.chapter}章埋${Number.isInteger(f.plan) ? `，预计第${f.plan}章收` : '，未定回收章'}）`);
            warnings.push(`连续 ${streak} 章章末未检出语义钩子（问句/悬念/省略/倒计时/预告/打断），台账还有 ${open.length} 条未回收伏笔：${shown.join('、')}${open.length > 3 ? ' 等' : ''}——钩子断了读者就没有追下去的理由，欠账也没人接：本章末段请用语义钩收尾，并安排一条伏笔回应（或 foreshadow_payoff 登记回收）`);
        }
    }

    const promiseRaw = (await io.readText(p.promise)) ?? '';
    // 承诺书状态机（0.21.x，lib/promise-state.js）：承诺书此前只有「整段硬注入」一种状态——
    // 故事收束了，承诺条目还每章硬注入，与新剧情互相矛盾（真机实测：第 3 章续写时
    // 「两章之内查清某件旧案真相」与新线打架）。现在三态：
    //   · 已兑现（作者标记 [x]）→ **撤出硬注入**（完成的承诺不约束新章）；
    //   · 逾期未兑现（带期限且期限已过、没标记）→ 点名：要么补标记，要么它就是欠账；
    //   · 待兑现 → 照旧硬注入。
    const promiseClauses = promiseClauseStates(parsePromiseClauses(promiseRaw), { chapter: n });
    const promiseInjected = renderPromiseForInjection(promiseRaw, promiseClauses);
    const promise = promiseInjected.withdrawn.length > 0
        ? `【承诺状态】已兑现、不再约束本章的条目：${promiseInjected.withdrawn.map((w) => String(w.text).slice(0, 30)).join('；')}\n\n${promiseInjected.text}`
        : promiseInjected.text;
    const overdueClauses = promiseClauses.filter((c) => c.status === 'overdue');
    if (overdueClauses.length > 0) {
        warnings.push(`**承诺逾期**：${overdueClauses.map((c) => `「${String(c.text).slice(0, 40)}」（期限第 ${c.deadline} 章）`).join('；')}——期限已过且没有兑现标记：要么去 novel_project promise 给它加 \`[x]\`（已兑现，会从硬注入里撤下），要么它就是欠账，本章必须回应。`);
    }
    const preferences = renderPreferences((await io.readJson(p.preferences)) ?? null);

    // ── 检索侧「能不能不整章读」的实况（建议#4 的另一半）────────────────────
    // 落盘后自动续建管住了新章；这条管的是老书 / 索引被删 / 换机器：索引一落后，
  // 「用摘录代替整章 read」就落空，模型只能退回捞正文（in_tok 13 万级的来源）。
    // 如实告警比让它自己猜「大概没建吧」靠谱。只读打开（create:false）——简报绝不凭空造索引。
    if (audience === 'session') {
        try {
            const written = Object.keys(novel.chapters ?? {}).map(Number).filter((k) => Number.isInteger(k) && k >= 1 && !archivedSet.has(k));
            if (written.length > 0) {
                const indexed = await readIndexedChapters(io, p);
                if (!indexed.ok) {
                    warnings.push('检索索引不可用/尚未建立——回溯前文先 novel_search build，别整章 read 正文（会挤爆本回合输出预算）');
                } else {
                    const missing = written.filter((k) => !indexed.chapters.includes(k));
                    if (missing.length > 0) {
                        warnings.push(`检索索引落后 ${missing.length} 章（第 ${missing.slice(0, 5).join('、')}${missing.length > 5 ? '…' : ''} 未入库）——先 novel_search build 再摘录`);
                    }
                }
            }
        } catch { /* 旁证缺失不阻断简报（索引是派生物） */ }
    }

    const pack = buildContextPack({
        chapter: n,
        chapterOutline,
        bookOutline,
        promise,
        preferences,
        sceneContract: renderContractSection(contract),
        castCards,
        voiceCards,
        voiceLead,
        worldEntries,
        // 契约白名单的世界书条目优先装、最后牺牲（lib/contextpack.js 的 contractSettings）。
        contractSettings: Array.isArray(contract?.settings) ? contract.settings : [],
        factsDigest: factsDigest(facts, names, 40, progressOf(novel)),
        glossaryDigest: termsDigest(glossaries, 40),
        foreshadowDigest: foreshadowDigest(foreshadows, 8, n),
        prevTail,
        anchors,
        fingerprint,
        summaries,
        budget: config.contextBudgetChars,
    });
    // 契约违约（0.21.x，fail-loud）：契约声明的世界书白名单被**预算**裁掉 → 契约要的
    // 设定本章根本看不见。真机实测：第 2 章回执写着「世界书白名单 2 条」，紧接着
    // 「因预算丢弃：世界书·W1」——硬承诺被弹性裁剪悄悄吃掉，模型也不会去补读。
    // 这里点名是哪几条、为什么、怎么救；不静默。
    const contractWorldIds = (Array.isArray(contract?.settings) ? contract.settings : [])
        .map((x) => String(x ?? '').trim())
        .filter((x) => x !== '');
    const droppedContractWorld = contractWorldIds.filter((id) => pack.dropped.includes(`世界书·${id}`));
    if (droppedContractWorld.length > 0) {
        warnings.push(`**契约违约**：本章契约声明的世界书白名单 ${droppedContractWorld.join('、')} 被简报预算裁掉了——这几条设定本章看不到（契约是硬承诺，不是弹性内容）。救法：调大 contextBudgetChars，或精简本章人物卡/术语表腾地方；也可以把该条目正文拆短`);
    }
    // 派生泄漏兜底：账本摘要/伏笔台账/前文摘要里也可能躺着隐藏人物的痕迹（实测踩过——
    // 契约的 notes 里写「X 的身份本章不揭」就等于把名字送进上下文）。
    const scrubbed = scrubHiddenNames(pack.sections, sceneCast.hidden);
    if (scrubbed.scrubbed > 0) {
        warnings.push(`悬念保护：已屏蔽 ${scrubbed.scrubbed} 行涉及未登场人物的上下文（档案/账本/摘要中的痕迹一并擦除）`);
    }
    // 衔接被预算挤掉时，buildContextPack 生成找回指令（丢弃 ≠ 缺席，更不许凭记忆续写）。
    // 走 warnings 而不是包区块：指令是元信息，不该吃上下文预算。
    for (const note of pack.recoveryNotes ?? []) warnings.push(note);
    // 硬约束完整性（口径：宁停报错，不静默丢弃）：细纲/承诺书/契约/节奏/
    // 账本/伏笔这些硬块，此前**部分截断完全无记录**（clip 静默裁短，模型不知道自己少看了
    // 一半设定）、整块挤掉也只躺在 dropped 数组里没有恢复路径。这里升级为当面告警 + 恢复
    // 指令——不改门禁放行口径，只消灭「静默」。
    const hardRecovery = (name) => {
        if (name.startsWith('本章细纲')) return `read 「大纲/细纲/第${n}章.md」拿全文`;
        if (name.startsWith('事实账本')) return '用 novel_ledger query 按实体补齐当前值';
        if (name.startsWith('未回收伏笔')) return '用 novel_ledger list 拿在册清单';
        if (name.startsWith('故事承诺书')) return 'read 「设定/故事承诺书.md」拿全文';
        if (name.startsWith('场景契约')) return 'read 「设定/场景契约.json」里本章条目';
        return 'read 对应来源文件拿全文';
    };
    const integrity = hardIntegrity({ dropped: pack.dropped, truncated: pack.truncated });
    for (const name of integrity.hardDropped) {
        warnings.push(`硬约束整块被预算挤掉：${name}——${hardRecovery(name)}，不许当它不存在。`);
    }
    for (const t of integrity.hardTruncated) {
        warnings.push(`硬约束被截断：${t.name}（${t.original} 字截成 ${t.kept} 字）——${hardRecovery(t.name)}，以原文为准，不要按截断版写。`);
    }
    const sections = scrubbed.sections;
    // ── 追加段预算（P3「两套账」修复）──────────────────────────────────────
    // 下面这二十来段推在 buildContextPack **之后**：不受包预算裁剪，也不计入任何预算——
    // 于是 `contextBudgetChars` 实际上只约束了核心包，模型收到的是「核心包 + 无上限追加段」
    // （实测常达 1.5–2 倍，作者调小旋钮压不住体量）。这里给追加段一条**自己的硬预算**：
    //   · 必需段（字数目标 / 全书方向 / 认知边界 / 待批提案）永远装，只计数不丢；
    //   · 其余段按 priority 从高到低装填（同级按推入顺序），超预算即不再装，
    //     名字进 dropped + 一条明确告警；
    //   · 实际用量（核心包 / 追加段 / 合计）随回执报给作者与模型（见下面 budget 字段），
    //     不再有"面板显示的字数比模型看到的少一截"。
    const appendBudget = Math.max(1200, Math.round((config.contextBudgetChars ?? 6000) / 2));
    const pendingAppends = [];
    const sectionCost = (sec) => sec.content.length + sec.name.length + 4;
    // 追加段装填优先级（数字大的先装；未指定按 50）。
    // 判据是**离"会阻断落盘的代码判定"有多近**，而不是推入顺序：
    // 承诺条款 / 细纲契约 / 写法规则（命中即拒稿）> 认知边界 / 节奏（写对的前提）
    // > 样稿 / 相关回读 / 弧线 > 体检 / 招牌动作（锦上添花）；补偿段垫底。
    const PRI = {
        promise: 80, contract: 75, rules: 70, openGate: 60, style: 55,
        pacing: 50, sample: 45, related: 40, beat: 35, world: 30,
        ladder: 25, xray: 20, signature: 15, legacy: 10,
    };
    // 按名字前缀映射（段名带后缀，如「承诺条款状态（题材承诺可机判）」——用前缀，改名不断链）
    const PRIORITY_BY_PREFIX = [
        ['待批提案', PRI.promise], ['承诺条款状态', PRI.promise],
        ['叙事契约', PRI.contract], ['写法规则', PRI.rules], ['未覆盖场景', PRI.openGate],
        ['标点规范', PRI.style], ['叙述规范', PRI.style], ['跨章节奏建议', PRI.pacing],
        ['写作样稿', PRI.sample], ['相关历史章节', PRI.related], ['情感弧线', PRI.beat],
        ['世界设定纪律', PRI.world], ['进度阶梯', PRI.ladder], ['战略位置', 65], ['横向体检', PRI.xray],
        ['招牌动作密度', PRI.signature], ['交付纪律', PRI.legacy], ['输出预算纪律', PRI.legacy],
    ];
    const priorityOf = (name) => PRIORITY_BY_PREFIX.find(([prefix]) => String(name).startsWith(prefix))?.[1] ?? 50;
    // 追加段先登记、后装填：按 priority 从高到低决定谁进谁出（同级保持推入顺序），
    // 但最终写回 sections 时仍按推入顺序——模型读到的排版与原来一致，变的只是"谁被挤掉"。
    // 没有这一步，预算紧张时被丢的会是"推得晚"的段（承诺条款/横向体检），而它们比
    // 排在前面的大段（写法规则/样稿）更贴近会阻断落盘的判据。
    const pushAppended = (section, { essential = false, priority = null, cost } = {}) => {
        pendingAppends.push({
            section, essential,
            priority: Number.isFinite(priority) ? priority : null,
            cost: Number.isFinite(cost) ? cost : sectionCost(section),
        });
    };
    let appendUsed = 0;
    const droppedAppend = [];

    // ── 会话纪律段（只对 audience==='session' 注入）────────────────────────
    // 这些段推在 buildContextPack **之后**（不进核心包的裁剪逻辑），但它们**不再白吃**：
    // 全部走 pushAppended 计账，受追加段硬预算约束（超了非必需段会被丢并点名）。
    // 必需段（待批提案/字数目标/全书方向/认知边界）不受该预算约束——它们错了会直接写错稿。
    // 这几段管的是「模型作为会话执笔人怎么发起调用、怎么收尾、怎么报数」。D2 批量起草的读者
    // 是旁路引擎的单次补全（draftSystem 第 1 条硬要求「只输出正文，不要任何解释/前言」）：
    // 它手上没有任何 novel_* 工具可调用，也不向用户汇报。把「每一步直接发起调用」拼进它的
    // 提示词，等于指挥它去调它调不到的工具（诱导假工具调用/自说自话），还每章白烧几百字输入。
    // 上下文包只有一个实现（这条不变），变的只是给谁看。
    if (audience === 'session') {
        // 提案队列实况（防「陈旧复述」）：模型在章末交付里爱复述「X 枚提案待审」，
        // 但那是它历史消息里的旧数字——提案被面板应用后它照样抄（第 45/48/49 章
        // 应用两天后，第 50–57 章交付仍写「三枚待审」）。把**当下**的 pending 数
        // 注进简报，模型报数时以这一行为准，抄来的旧数会与简报自相矛盾。
        const proposals = Array.isArray(novel.proposals) ? novel.proposals : [];
        const pending = proposals.filter((x) => x?.status === 'pending');
        pushAppended({
            name: '待批提案（唯一真相）',
            content: (pending.length === 0
                ? '当前待批提案：0 条 —— 没有任何提案在等审，不要在交付里声称有「N 枚提案待审」。'
                : `当前待批提案：${pending.length} 条 —— ${pending.map((x) => `${x.id}（第${x.chapter}章）`).join('、')}；由用户在面板点「应用／丢弃」处理。`)
                + '\n本行是提案队列的实时状态。历史章交付里出现过的「X 枚待审」可能已被应用或丢弃——一律以本行为准，不得照抄。',
        }, { essential: true });
        // 未覆盖场景（0.20.0，openGates）：历史章 gate.missedScenes 非空 = 细纲声明的
        // 必写场景正文没落实。以前它只是落盘时的 softWarning，模型不接就一直悬着
        // （第 4 章/ch8 两个真缺口悬了 20+ 章）。进简报后每次写章都被看见——
        // 要么在下一章顺手补上，要么明确告诉用户「走 novel_propose 补写」，不许再装没看见。
        const openGates = Object.entries(novel.chapters ?? {})
            .map(([k, rec]) => ({ n: Number(k), missed: rec?.gate?.missedScenes ?? [] }))
            .filter((x) => isLiveBefore(x.n) && x.missed.length > 0)
            .slice(0, 8);
        if (openGates.length > 0) {
            pushAppended({
                name: '未覆盖场景（历史章欠账）',
                content: `以下章节的细纲必写场景在正文中未落实（gate 漏写）：${openGates.map((x) => `第${x.n}章〔${x.missed.join('、')}〕`).join('；')}。`
                    + '处理规则：与本章剧情相关且能自然带入的，在本章写透（这是最优先的补法）；'
                    + '带不进去的，不要硬塞进本章——交付时明确建议用户走 novel_propose 单独补写。不要沉默跳过。',
            });
        }
        // 书根草稿残留（1.0.2 实证）：模型爱先用宿主 write 在书根写 `.draft-chN.md`
        // 再「搬」进 novel_write_chapter——那一步绕过了门禁、版本记录与账本联动，
        // 搬完还常常不删，书根越堆越乱（新书第 1 章的 .draft-ch1.md 至今还在）。
        // 每次简报扫一次，让「还有残留」这件事持续对模型可见，直到它不再这么干。
        // 只扫书根、只看 .draft 前缀，且目录列举失败一律当没有（旁证缺失不阻断简报）。
        // try/catch + ?? 覆盖三种形态：① io 没有 listNames（可选链把整条 `?.(book).catch`
        // 一起短路成 undefined，`await undefined` 安全，?? 兜成 []）；② listNames 是 async
        // 但列举 reject（沙箱/权限）；③ listNames 存在却**同步抛**（非 async 实现——
        // `.catch` 挂在同步异常上不生效）。原写法 `?.(book).catch(...)` 漏了第③种，
        // 且依赖「可选链短路 .catch」这条反直觉的语言特性；显式 try/catch 两条都兜住。
        let rootEntries = [];
        try {
            rootEntries = (await io.listNames?.(book)) ?? [];
        } catch { /* 列举失败/能力缺失/同步抛：当没有残留，绝不阻断简报 */ }
        const draftFiles = rootEntries.filter((nm) => String(nm).startsWith('.draft'));
        if (draftFiles.length > 0) {
            warnings.push(`书根还有 ${draftFiles.length} 个草稿残留（${draftFiles.slice(0, 2).join('、')}${draftFiles.length > 2 ? '…' : ''}）——`
                + '正文草稿直接用 novel_write_chapter 落盘（自带门禁/版本/账本），不要先用宿主 write 写到书根再搬。');
        }
        // 标点规范（引号硬约束的模型侧）：代码侧（punctuation.js）在所有正文入库口
        // 把直角引号转弯引号，但下笔就写对才不打断语感——每章简报注入一次。
        pushAppended({
            name: '标点规范（引号）',
            content: '正文引号一律用国标弯引号——一层“”，二层‘’（嵌套交替），禁用直角引号「」『』'
                + '（GB/T 15834—2011 横排文稿标准；RLHF 养成的直角引号偏好在这里不适用）。'
                + '写章/提案落盘时会自动转换并在 warnings 计数，但那是兜底，不要依赖。',
        });
        // 叙述规范（句首与感知）：与 preset 的「去 AI 味铁律」查重后确认无同义条目
        // （铁律管比喻限额/台词播报/排比/闲笔/总结腔，不管句首主语与感知动词链）。
        // batch 路径没有 preset persona，这一条另在 draftSystem 里注入，两条路径各付一次、
        // 不重复。措辞刻意不扩写：只给可执行的句式，不给「要有画面感」这类形容词。
        pushAppended({
            name: '叙述规范（句首与感知）',
            content: '叙述句优先用环境、动作或具体物件起头，不要每句都从主角的感受出发；'
                + '主角的反应可以写，但不要连续用「他看见／他听见／他感到」推进，也不要单独用一整段写内心感受。',
        });
        // 交付纪律 / 输出预算纪律：**补偿类**段（宿主 present 交付退化、单回合输出预算被
        // 前置说明吃掉）。原文与开关都收在 lib/discipline.js（单一来源），默认不下发——
        // 它们是工程债不是创作纪律；旧宿主仍撞形状时用 includeHostCompensation 打开。
        if (config.includeHostCompensation === true) {
            for (const sec of HOST_COMPENSATION_SECTIONS) pushAppended({ ...sec });
        }
    }
    // 章节字数标准（网文连载常规）：模型天然爱写短，目标必须明说——
    // 机审下限只是拒绝线，这段才是「照着写」的目标。放在预算统计之前，让 totalChars 如实。
    // 段落规格是给模型的可执行换算：它对「3000 字」无感，但对「这一段写 60–150 字」有操作性。
  // 根因：一句一段 + 空行，62 段平均 31 字（25 段不足 25 字、11 段不足 12 字），
    // 四个场景只有约 15 个拍 → 结构上限锁死在 1900 字，怎么"加厚"都过不了 2000。
    const charsTarget = chapterCharTarget(config);
  // 逐场景字数预算（0.18.0）：151 章样本实测「一次写够」只有 79%，失败的全是整章重写
    // 2–3 轮补字数。模型对「本章 3000 字」无感，对「这一场 ≈500 字、约 4 段」有操作性——
    // 预算由细纲声明的场景现算，与本章结构逐条对齐。
    const budget = sceneCharBudget({ outline: chapterOutline, target: charsTarget, minChars: config.minChapterChars });
  // E5 首稿实况锚定（40 章样本实证：首稿均长 1881±10、稳定低于下限 2000）：模型对
    // 中文字数系统性估短 30–40%，抽象的「目标 N 字」拦不住首稿贴线——把本书自己的
    // 审计实测注进字数目标段：「你这本书的首稿就是写不够」比通用目标有约束力，且数字
    // 随审计自更新。健康书（首稿均长 ≥ 下限+余量）或样本不足静默；读不到审计不阻断。
    let firstDraft = null;
    try {
        const auditText = await io.readText(p.audit);
        if (typeof auditText === 'string' && auditText !== '') {
            const vals = [...firstDraftByChapter(auditText).values()].map((v) => v.chars).filter((x) => Number.isFinite(x));
            if (vals.length >= 3) {
                const avg = Math.round(vals.reduce((a, b) => a + b, 0) / vals.length);
                if (avg < config.minChapterChars + CHAR_MARGIN) firstDraft = { avg, count: vals.length };
            }
        }
    } catch { /* 首稿实况是旁证：读不到审计不阻断简报 */ }
    pushAppended({
        name: '本章字数目标',
        content: charTargetSection({ config, charsTarget, budget, firstDraft }),
    }, { essential: true });
    // 全书方向（P4 雪花法第 1-2 层）：logline（一句话）+ synopsis（5 句摘要）。
    // synopsis 是 logline 的放大——主角/目标/阻碍/代价/结局各一句，进简报当「全书方向」段，
    // 让模型动笔前就看见「这本书讲什么、往哪走」。logline 为空且 synopsis 为空 → 整段省略（旧书零回归）。
    const synopsisText = String(novel.synopsis ?? '').trim();
    const loglineText = String(novel.logline ?? '').trim();
    if (loglineText !== '' || synopsisText !== '') {
        const dirLines = [];
        if (loglineText !== '') dirLines.push(`一句话立意：${loglineText}`);
        if (synopsisText !== '') dirLines.push(`五句摘要（主角→目标→阻碍→代价→结局）：${synopsisText.replace(/\n/g, '；')}`);
        pushAppended({ name: '全书方向（立意锚点）', content: dirLines.join('\n') }, { essential: true });
    }
    // 跨章节奏建议（②）：把「上一章刚用过哪类事件」「哪些类型还在冷却」写成
    // 人话摆在动笔之前。写前给推荐、写后做校验（lib/pacing.js + 写章提交链），
    // 两头都有代码管着——此前跨章约束只有一段纯文本，靠模型自觉。
    const pacingRec = pacingRecommendation({ pacing: novel.pacing, chapter: n });
    pushAppended({
        name: '跨章节奏建议',
        content: pacingSection({ recommendation: pacingRec }),
    });
    // 人物认知边界（谁知道什么 + 读者已知信息差）：
    // 事实账本记「世界是什么样」，管不了「人物以为世界是什么样」。按**本章出场人物**
    // 点名注入谁知道/不知道什么 + 读者已知——过预算裁剪和冲突裁决那套（pack 之外的
    // 独立段，与节奏建议同档），条目按条数封顶、整条呈现（截断否定句会反转语义）。
    // atChapter = n-1：本章自己的 cognition_updates 在写章时才落账，简报看的是「动笔前」
    // 的边界；重写本章时旧版落的第 n 章行也不掺进来（它属于上一版正文的世界线）。
    const cogView = cognitionView(cognitions, { subjects: names, atChapter: n - 1 });
    const cogBody = cognitionSection(cogView);
    if (cogBody !== null) {
        // 派生泄漏兜底：认知行也可能躺着隐藏人物的痕迹（「读者已知：X 是凶手」且 X 隐藏）。
        // 与 pack.sections 同一口径过一遍洗白，被擦的行数并入同一条告警的语义（另行告警）。
        const cogScrub = scrubHiddenNames([{ name: '人物认知边界（信息差）', content: cogBody }], sceneCast.hidden);
        pushAppended(cogScrub.sections[0], { essential: true });
        if (cogScrub.scrubbed > 0) {
            warnings.push(`悬念保护：认知账本里有 ${cogScrub.scrubbed} 行涉及未登场人物，已一并擦除`);
        }
    }
    // 警戒走 warnings（元信息不吃预算）：本章要出场的人带着「不知道」清单，逐人点名。
    for (const w of cognitionWarnings(cogView, names)) warnings.push(w);

    // 叙事契约到期提醒（v1.7.1 接线）：到期告警此前只在写完落盘前的 content-gate 与体检里
    // 出现——都是事后。写作前就把「本章欠着哪几条」摆出来，才有机会在本章还账。
    const pledgeBody = pledgeBriefingSection(pledges, n);
    if (pledgeBody !== '') {
        pushAppended({ name: '叙事契约（本章到期与在途）', content: pledgeBody });
    }

    // 硬债复核清单（三轮圆桌裁决：force 历史注入写前简报）：未结 hard 债是「本该拒稿、
    // 被人放行」的历史事实——下笔前必须看见，但只提示、不阻断（人工主权在作者手里）。
    // 走 warnings 而非 sections：元信息不吃正文预算，与其余警告同一呈现位。
    const hardRows = pendingHardDebts(novel);
    if (hardRows.length > 0) {
        warnings.push(`硬门禁放行未结清 ${hardRows.length} 处（第 ${[...new Set(hardRows.map((r) => r.chapter))].join('、')} 章）：`
            + hardRows.map((r) => `第${r.chapter}章 ${r.code}：${r.message}`).join('；')
            + '——不要把这些章当成合规先例；硬债只能由作者核对后在锻炉面板「已核对，结清」，请把清单转给作者（模型面 novel_quality settle 不结 hard 债）。');
    }

    // 未结 major 债（需重规划档）：这档的语义是「影响后续章节的结构，建议停下调整」，
    // 但它既不拦（只有 hard 拦）、又曾经**不进任何上下文**——模型写下一章时根本看不见
    // 「上一章欠了笔影响结构的账」，于是这档债实际停在 novel.json 里没人看（自觉档，
    // 与项目「代码强制 > 提示词自觉」的主线相悖）。
    // 现在与 hard 债同构：进简报的 warnings 位（元信息不吃正文预算），只提示不阻断——
    // 拦不拦是作者的决定，但**必须先看见**（看见 → 改 → 转给作者结清；模型面只可 settle minor）。
    const majorRows = pendingDebts(novel, 'major');
    if (majorRows.length > 0) {
        // 文案只列前 20 条：长书积了几十条时整份塞进简报既烧 token 也没法读，
        // 全量在 novel_quality view 里（提示条本身要给「怎么读」的抓手，不是清单）。
        const shownMajor = majorRows.slice(0, 20);
        warnings.push(`需重规划的质量债 ${majorRows.length} 处（第 ${[...new Set(majorRows.map((r) => r.chapter))].join('、')} 章）：`
            + shownMajor.map((r) => `第${r.chapter}章 ${r.code}：${r.message}`).join('；')
            + (majorRows.length > shownMajor.length ? `；…另有 ${majorRows.length - shownMajor.length} 处` : '')
            + '——这些是影响后续章节结构的问题（弧线停走/简报过期/漏账/批次漂移等）：'
            + '写本章前先看 novel_quality view 看账，改完把清单转给作者，由作者在面板核对结清（模型面 settle 只结 minor 债）；'
            + '确认可以先欠着再往下写也行，但别让它在账上躺着看不见。');
    }

    // 写作样稿（v1.7.1 接线）：作者认可的段落进入「表达校准」位，受边界纪律约束
    // （资料而非指令、不得串入样稿设定）。体量已封顶（2 段 × 220 字 + 边界说明），
    // 与人物卡/认知段同档（追加段不吃 pack 预算）——所以必须自己封顶，不再按 pack 是否
    // 裁过东西二次判断（弹性区块本来就常被裁，那样等于样稿永远进不来）。
    if (samples.length > 0) {
        // offset=n（章号）：样稿随章滚动（同池每章取不同两段，防全书焊死一个腔调）。
        // 同一章重跑简报仍取同一组（确定性），换章才换段。
        const sampleBody = renderSamplesSection(samples, { purpose: 'prose', scope: 'novel', offset: n });
        // 有样稿但都不在候选池（没 allow）→ sampleBody 为空，静默跳过。
        if (sampleBody !== '') pushAppended({ name: '写作样稿（表达校准）', content: sampleBody });
    }

    // 书级写法规则（本书纪律位）：作者登记的「禁止/风险/鼓励」规矩进写章简报，
    // 命中判据走确定性计数（noai 扫描 report-only），修正方向在这里进上下文当执行指令。
    // 追加段不吃 pack 预算（同样稿段先例）——渲染函数内部封顶（12 条 × 200 字）。
    const rulesBody = renderWritingRulesSection(Array.isArray(writingRules) ? writingRules : []);
    if (rulesBody !== '') pushAppended({ name: '写法规则（本书纪律）', content: rulesBody });

    // 相关历史章节（四维确定性推荐）：按伏笔/出场/状态/关系反查本章牵动的历史章，
    // 每条带推荐理由——300+ 章书里「该回头读哪几章」不再是模型自己现查（想不起来就写崩设定）。
    // 追加段不吃 pack 预算（同样稿段先例），渲染函数内部封顶；无推荐则整段省略。
    const related = relatedChapters({
        n,
        cast: names,
        foreshadows,
        facts,
        arcs,
        relations,
        contracts,
    });
    const relatedBody = renderRelatedChaptersSection(related);
    if (relatedBody !== '') pushAppended({ name: '相关历史章节（按需回读）', content: relatedBody });

    // 本章情感弧线（写前规划位）：novel_ledger beat_set 登记的本章节拍卡——细纲定「写什么」、
    // pacing 验「节奏快慢」，这一层定「读者该感受什么」。追加段不吃 pack 预算（同样稿段先例），
    // 渲染函数内部封顶（8 拍 × 30 字/格）；本章无卡则整段省略（旧书零回归）。
    const beatCard = emotionBeatFor(emotionBeatCards, n);
    const beatBody = renderEmotionBeatSection(beatCard);
    if (beatBody !== '') pushAppended({ name: '本章情感弧线', content: beatBody });

    // 世界设定纪律（设定域 × 冲突优先级）：架空/历史书里「哪边算数」的一等落点——
    // 注入口径写前预防，rules_check 确定性点名写后核对（report-only 不拦）。
    // 追加段不吃 pack 预算，渲染函数内部封顶（12 域 × 60 字/格）；空台账整段省略。
    const worldRulesBody = renderWorldRulesSection(Array.isArray(worldRules) ? worldRules : []);
    if (worldRulesBody !== '') pushAppended({ name: '世界设定纪律', content: worldRulesBody });

    // 进度阶梯（书级规划式台账：力量/爽点/支线等「随进度演进的线」）：arcs 是反应式
    // （写了才登记），阶梯是先排后验——逾期/停滞点名让「一条线断了 200 章」在写前就
    // 显形。追加段不吃 pack 预算（同样稿段先例），渲染函数内部封顶（8 线）；空台账整段省略。
    const ladders = (await io.readJson(p.ladders)) ?? [];
    const ladderBody = renderLadderSection(Array.isArray(ladders) ? ladders : [], n);
    if (ladderBody !== '') pushAppended({ name: '进度阶梯（该走没走）', content: ladderBody });

    // 战略位置（长线战略层）：当前卷目标/距收卷/未来 10 章到期义务/节奏参数。
    // 蓝图缺失且战略门禁未关时出提示段（新书 block 档写章会被拒，简报先把话说清）；
    // strategyGate=off 整段省略，旧书零回归。
    const strategyMode = ['block', 'warn', 'off'].includes(config.strategyGate) ? config.strategyGate : 'off';
    // strategyRaw 无条件读：basis 指纹四处同口径，门禁关了也不能让指纹对不上假报过期。
    const strategyRaw = (await io.readText(p.strategy).catch(() => null)) ?? '';
    if (strategyMode !== 'off') {
        const { bp: strategyBp, check: strategyCheck } = await loadStrategy(io, p, { ladders: Array.isArray(ladders) ? ladders : [] });
        if (strategyBp !== null) {
            const strategyBody = renderStrategySection(strategyBp, n, {
                ladders: Array.isArray(ladders) ? ladders : [],
                foreshadows: Array.isArray(foreshadows) ? foreshadows : [],
                chapters: liveChaptersOf(novel),
            });
            if (strategyBody !== '') pushAppended({ name: '战略位置（本卷目标与到期义务）', content: strategyBody });
            if (!strategyCheck.complete) {
                warnings.push(`战略蓝图不完整（${strategyCheck.problems.length} 处缺口：${strategyCheck.problems.slice(0, 2).join('；')}）——novel_outline strategy_check 看全量，补齐并批准后战略层才生效。`);
            }
        } else {
            pushAppended({
                name: '战略位置（蓝图缺失）',
                content: '本书还没有战略蓝图——长线只有记账没有战略：卷结构、弧线终点、节奏参数都没定，写偏了没人报。开写前先 novel_outline strategy_save 立蓝图并批准（新书默认门禁 block，无蓝图拒写正文；面板设置可改 warn/off）。',
            });
        }
    }

    // 承诺条款状态（题材承诺的可机判要素，喂进每次写前简报——会话接力盲区的治本件：
    // 第 26 个会话开简报也看得见「承诺书要什么、最近一章达标没有」，漂移不再靠自觉）。
    // 承诺书「## 可核验条款」段解析（单一实现在 promise-terms.js），对最近已写章做
    // 确定性词频核对；无条款（存量书承诺书没有结构化段）整段省略，旧书零回归。
    const promiseTerms = parsePromiseTerms(promise).terms;
    let promiseChapters = [];
    if (promiseTerms.length > 0) {
        const prevRec = archivedSet.has(n - 1) ? undefined : novel.chapters?.[String(n - 1)];
        if (prevRec?.path !== undefined) {
            const rel = chapterRelPath(prevRec, book);
            if (rel !== null) {
                const t = await io.readText(rel);
                if (t !== null) promiseChapters = [{ no: n - 1, content: t }];
            }
        }
    }
    const promiseTermBody = renderPromiseTermSection(promiseTerms, promiseChapters);
    if (promiseTermBody !== '') pushAppended({ name: '承诺条款状态（题材承诺可机判）', content: promiseTermBody });

    // 横向体检（xray）与招牌动作密度曲线（§2，20 章段量「越写越窄」）：
    // 纯函数零 token，无词表/无声明 → 空串（整段省略，旧书零回归）。
    // 只读最近已写章节正文（briefing 已有 chapterRelPath 读上章的 io，此处复用同一收口）。
    if (promiseTerms.length > 0 || parseSignatureActions(promise).actions.length > 0) {
        const allChapters = Object.keys(novel.chapters ?? {})
            .map(Number).filter((x) => isLiveBefore(x))
            .sort((a, b) => a - b)
            .slice(-60); // 段密度体检看最近 3 段足够；全书逐章读正文会让长书简报线性变慢
        const xrayRows = [];
        for (const no of allChapters) {
            const rel = chapterRelPath(novel.chapters[String(no)], book);
            if (rel === null) continue;
            const t = await io.readText(rel).catch(() => null);
            if (t !== null) xrayRows.push({ no, text: t });
        }
        const xrayKw = [...new Set(promiseTerms.flatMap((t2) => t2.keywords))];
        if (xrayKw.length > 0) {
            const xrayResult = xrayDrift(xrayRows, xrayKw);
            const xrayBody = renderXraySection(xrayResult);
            if (xrayBody !== '') pushAppended({ name: '横向体检（题材词密度段漂）', content: xrayBody });
        }
        const sigAction = parseSignatureActions(promise).actions[0] ?? null;
        if (sigAction !== null) {
            const sigCurve = signatureActionCurve(xrayRows, sigAction);
            const sigBody = renderSignatureActionSection(sigCurve, { actionName: sigAction.name });
            if (sigBody !== '') pushAppended({ name: `招牌动作密度（${sigAction.name}）`, content: sigBody });
        }
    }

    // 装填：必需段无条件进（只计成本），其余按 PRI 优先级贪心装，装不下就丢并记名。
    {
        const order = [...pendingAppends].sort((a, b) => (b.priority ?? priorityOf(b.section.name)) - (a.priority ?? priorityOf(a.section.name)));
        const admitted = new Set();
        for (const item of order) {
            if (item.essential || appendUsed + item.cost <= appendBudget) {
                admitted.add(item);
                appendUsed += item.cost;
            } else {
                droppedAppend.push(item.section.name);
            }
        }
        // 写回 sections 时保持推入顺序（排版稳定，模型读到的顺序与历史版本一致）
        for (const item of pendingAppends) {
            if (admitted.has(item)) sections.push(item.section);
        }
    }

    const totalChars = sections.reduce((acc, sec) => acc + sec.content.length + sec.name.length + 4, 0);
    // 追加段超预算的丢弃必须**点名可见**：作者以为的「我的写法规则每章都在」，实际上可能
    // 早就被挤掉了。丢弃 ≠ 缺席——内容仍在源文件，告警里给恢复路径。
    if (droppedAppend.length > 0) {
        warnings.push(`简报追加段超出预算（${appendUsed}/${appendBudget} 字）：已略去 ${droppedAppend.length} 段——${droppedAppend.join('、')}。`
            + '这些内容仍在源文件里（read 对应文件或按需用 novel_ledger / novel_style 查询），不是不存在，别当它没写过；'
            + '要它每章常驻请调大 contextBudgetChars。');
    }

    // 依据指纹（④）：对「本章的写作依据」取内容哈希——细纲 / 场景契约 / 世界书。
    // 写章提交时服务端重算同一组哈希并比对：简报生成后这三样被改过 → 落盘的是
    // 旧依据的产物 → 明确告警（见 lib/basis.js 与 lib/chapter-commit.js）。
    const basis = computeBasis({
        outline: chapterOutline,
        contract,
        worldbook: entries,
        facts,
        // 上游依据与写章提交端同一组（lib/chapter-commit.js basisNow）：全书大纲 /
        // 承诺书原文 / 写法规则 / 立意摘要改了，旧简报即过期。
        extra: {
            bookOutline,
            promise: promiseRaw,
            writingRules,
            logline: `${novel.logline ?? ''}\n${novel.synopsis ?? ''}`,
            strategy: strategyRaw,
        },
    });
    // 硬约束完整性随 basis 落盘：写章提交时据此记债——简报当面警告过还不够，
    // 模型按残缺依据写完的章要在债表里留痕，作者复核时看得见。
    basis.integrity = {
        hardDropped: integrity.hardDropped,
        hardTruncated: integrity.hardTruncated.map((t) => t.name),
    };

    // 冲突组裁决（⑤）：同一实体被多块各讲一遍时按权威性裁决。**必须让作者看见**
    // ——被裁掉的那块不是「预算不够」，是「有另一个说法」，作者不知道就永远不知道
    // 自己写了两套打架的设定。
    if (pack.conflicts.length > 0) {
        warnings.push(`设定冲突已裁决（${pack.conflicts.length} 处）：`
            + pack.conflicts.map((c) => `${c.loser} 与 ${c.winner} 讲法不同，留了后者`).join('；')
            + '——落选的那块没进上下文包。两处说法若都要成立，请把权威那处改成一致的。');
    }

    return {
        chapter: n,
        sections,
        totalChars,
        // 预算两本账合并成一本**可核对的账**：核心包（buildContextPack 按 contextBudgetChars
        // 裁剪）+ 追加段（按 appendBudget 装填）各自用量与上限都报出来，合计=totalChars。
        // 作者/模型/面板拿这一条就能判断「我改了旋钮有没有用」，不再靠猜。
        budget: {
            pack: pack.totalChars,
            packBudget: config.contextBudgetChars,
            append: appendUsed,
            appendBudget,
            total: totalChars,
        },
        dropped: [...pack.dropped, ...droppedAppend],
        truncated: pack.truncated,
        conflicts: pack.conflicts,
        rendered: renderPack({ sections }),
        warnings,
        chapterOutline,
        contract,
        hiddenCount: contract === null ? 0 : contract.hidden.length,
        contractDigest: contract === null ? null : contractDigest(contract),
        droppedCast: sceneCast.dropped,
        voiceCount: voiceCards.length,
        castNames: names,
        basis,
    };
}

/**
 * 写章依据快照（纯函数，零 io）：把简报里的 basis 指纹与预算裁剪/截断/冲突裁决
 * 翻成**作者可读**的一段话——原本这些字段只发给模型，作者不知道自己的设定
 * 被裁没进上下文、出问题无从归因（三轮圆桌的「信任黑箱」项）。
 *
 * 纪律：只陈述事实、不下判断——它是快照不是门禁，别拿它当校验用。
 *
 * @param brief buildBriefing 的返回值
 * @returns {{digest: string, lines: string[]}}
 */
export function briefingSnapshot(brief) {
    const b = brief ?? {};
    const digest = String(b.basis?.digest ?? '');
    const dropped = Array.isArray(b.dropped) ? b.dropped : [];
    const truncated = Array.isArray(b.truncated) ? b.truncated : [];
    const conflicts = Array.isArray(b.conflicts) ? b.conflicts : [];
    const lines = [];
    // 指纹给全串（16 位十六进制）：模型要把它原样带回写章提交，落盘时会与服务端重算的
    // 指纹比对——给短形式会让「带了指纹」这件事必然对不上（真机实测：报「简报已过期」，
    // 而设定压根没动过）。短形式只留在人类阅读的日志里。
    lines.push(`依据指纹 ${digest}（写章落盘时会复算比对；简报后设定若被改动会告警）`);
    lines.push(dropped.length === 0
        ? '预算：所有块都进了上下文，没有丢弃。'
        : `预算丢弃 ${dropped.length} 块：${dropped.join('、')}——这些块本次写作看不到。`);
    // 预算报账（P3）：以前只有「有没有丢弃」这一句话，作者无法知道实际注入了多少字、
    // contextBudgetChars 到底管住了什么。两段预算各自给「用量/上限」+ 合计。
    const budget = b.budget ?? null;
    if (budget !== null && Number.isFinite(budget.total)) {
        lines.push(`预算报账：核心包 ${budget.pack}/${budget.packBudget} 字 + 追加段 ${budget.append}/${budget.appendBudget} 字 = 合计 ${budget.total} 字`
            + '（contextBudgetChars 约束核心包；追加段另有 50%、下限 1200 字的硬预算）。');
    }
    if (truncated.length > 0) {
        lines.push(`被截断 ${truncated.length} 块：${truncated.map((t) => `${t.name}（${t.original}→${t.kept} 字）`).join('、')}——以原文为准。`);
    }
    if (conflicts.length > 0) {
        lines.push(`设定冲突裁决 ${conflicts.length} 处：${conflicts.map((c) => `${c.loser} 与 ${c.winner} 讲法不同，本次保留后者`).join('；')}。`);
    }
    return { digest, lines };
}

/**
 * 「跨章节奏建议」段（纯函数导出，直测口径；buildBriefing 调它）。
 *
 * 这一段是**写前推荐**——把冷却矩阵与档位配额的当前状态翻译成人话。
 * 它不是命令，但写章提交链会按同一套口径**校验**：本章写了还在冷却里的事件类型、
 * 或连着两章快档、或一章把格局/关系/秘密同时解决掉，都会在落盘时被抓出来。
 */
export function pacingSection({ recommendation }) {
    const rec = recommendation ?? { line: '', recommended: [], cooling: [], tempo: {} };
    const lines = [];
    lines.push(rec.line === '' ? '当前节奏状态干净：没有冷却中的事件类型，也没到档位配额。' : rec.line);
    if (rec.recommended.length > 0) {
        lines.push(`可写的事件类型：${rec.recommended.map((r) => `${r.name}（${r.why}）`).join('、')}。`);
    }
    lines.push('事件类型共 5 类：冲突爽点 / 人物羁绊 / 势力经营 / 风土人情 / 危机升级。'
        + '**动笔前在细纲里声明一行「节奏：类型名」**（写章时按声明算，不声明则按正文推断）。');
    lines.push('同类型连着写，读者会觉得「又是这一套」——冷却中的类型本章别用。');
    lines.push('反向刹车：本章别同时把主线格局、人物关系、秘密真相都解决掉——一章只推进一步，长线才有得写。');
    lines.push('节奏档位：快档（爽点章）每卷不超过 3 个、连着不超过 1 个；慢档（日常铺垫）连续 4 章内不超过 2 章。');
    return lines.join('\n');
}

/**
 * 「本章字数目标」段（纯函数导出，直测口径说明；buildBriefing 调它）。
 * 机审与自查两种口径同稿可差 45–76 字（自查脚本自己剥标题/估字），
 * 「过下限但差目标」的判断随口径漂移。口径写死：
 * 含标题全文、剥 markdown 强调标记后按非空白字符计数（标点计入）。
 */
export function charTargetSection({ config, charsTarget, budget = null, firstDraft = null }) {
    // 段落规格只有一份算式（lib/audit.js）：简报与机审驳回文案必须报同一个区间，
    // 各处再抄一遍 `round(min/30/10)*10–150` 就是第四张漂移的副本。
    // 「全章约 X–Y 段」的 Y 分母＝spec.max/2（按半段长算段数上限），同样从这里派生——
    // 别把 75 抄成字面量，PARAGRAPH_SPEC_MAX 一改它就是第五张漂移的副本。
    const spec = paragraphSpecRange({ minChapterChars: config.minChapterChars });
    // E5 首稿实况（buildBriefing 从本书审计现算；健康书/样本不足/读不到审计为 null 静默）：
  // 把「模型估字系统性偏短」从体感变成本书数字，配方给到段数与单段量级——与
    // 验证过的写作纪律（按段硬铺、写完数段落再提交）同款，只是从 persona 自觉前移到简报。
    const fd = firstDraft === null
        ? ''
        : `\n首稿实况（本书审计 ${firstDraft.count} 章实测，均长 ${firstDraft.avg} 字）：比「下限+余量 ${config.minChapterChars + CHAR_MARGIN} 字」还差 ${config.minChapterChars + CHAR_MARGIN - firstDraft.avg} 字——照这个历史规律，首稿照常写必被机审退稿。动笔就把段数堆够：至少 ${Math.ceil((config.minChapterChars + CHAR_MARGIN) / PARAGRAPH_SPEC_MAX)} 段、每段写到 ${PARAGRAPH_SPEC_MAX} 字量级；写完按机审口径数一遍，≥${config.minChapterChars + CHAR_MARGIN} 字再提交，不要「先交一版再补」。`;
    return `单章 ${config.minChapterChars}–${config.maxChapterChars} 字，目标 ${charsTarget} 字左右（正常网络小说连载单章的篇幅）。不足下限会被机审直接退稿；字数不够就把细纲里的场景写细写透（动作、环境、对话拉满），不要注水凑字；超过上限主动收在章末钩子处。`
        + `【不足目标 85%（约 ${Math.floor(charsTarget * 0.85)} 字）不许收尾】——过下限即停，贴线稿普遍靠润色提案补齐：机审下限只是拒绝线，写到目标才算完稿。`
        + `\n机审字数口径（1.0.1）：含标题全文、剥 markdown 强调标记（** 等）后按非空白字符计数（标点计入；省略号「……」与破折号「——」各按 2 字符计）——提交前自查请按同口径数，不要自己剥标题、不要估字。`
        + `\n段落规格（照这个写才写得够）：单段 ${Math.max(1, spec.min)}–${spec.max} 字（约 3–8 句），全章约 ${Math.round(charsTarget / spec.max)}–${Math.round(charsTarget / (spec.max / 2))} 段。`
        + `**不要一句一段**、不要每句后面空行——短句单独成段会让全章字数天然停在 1000 出头；一个场景用 3–5 个自然段展开，段内把动作、环境、对话写具体。`
        + fd
        + ((!budget || budget.length === 0) ? '' : `\n本章逐场景字数预算（按细纲「必写场景」顺序，写到每个场景的建议字数就够）：`
            + `${budget.map((b) => `${b.no}「${b.title}」≈${b.suggested} 字`).join('；')}。`
            + `合计 ≈${budget.reduce((a, b) => a + b.suggested, 0)} 字。哪个场景写薄了，细纲覆盖率指标会算出来。`);
}
