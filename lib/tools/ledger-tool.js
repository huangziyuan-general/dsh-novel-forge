// lib/tools/ledger-tool.js — novel_ledger（事实账本与伏笔台账）。
// 从 quality-tools.js 按工具拆出；schema 与描述原样保留。

import { defineTool } from './define-tool.js';
import { pathsFor, chapterRelPath } from '../store.js';
import { assertBookName, createFsio, sessionCwd, updateJson } from '../fsio.js';
import { applyFactUpdates, queryFacts, assertLedgerChapter, factsAt, statusTimeline, foreshadowSetup, foreshadowPayoffVerified, openForeshadows, overdueForeshadows } from '../ledger.js';
import { progressOf } from '../rollback-tx.js';
import { payoffForeshadowForced } from '../project-gates.js';
import { PLEDGE_KINDS, PLEDGE_STATUS, pledgeSetup, pledgeReplan, pledgeResolve, pledgeAudit } from '../pledges.js';
import { sampleAdd, sampleAllow, sampleRevoke, sampleRemove, samplePool, SAMPLE_LIMITS, SAMPLE_SCENE_TYPES, SAMPLE_SOURCE_KINDS, SAMPLE_SCOPES, renderSamplesPrompt } from '../samples.js';

function pledgeView(p) {
    return {
        id: p.id, kind: p.kind, subject: p.subject ?? '', statement: p.statement ?? '',
        chapter: p.chapter, deadlineChapter: p.deadlineChapter ?? null,
        status: p.status, note: p.note ?? '',
    };
}
import { parseCognitionLines, applyCognitionUpdates, cognitionView, cognitionFlatRows } from '../cognition.js';
import { parseEmotionBeatsText, setEmotionBeatCard, emotionBeatFor, validBeatRow } from '../emotion-beat.js';
import { parseLadderLines, reconcileLadders, removeLadders, markReached, ladderStatusAt } from '../ladders.js';
import { foreshadowPlanCheck } from '../milestone.js';
import { reconcileCanonLocks, canonLocksOf } from '../canon-locks.js';
import { reconcileWaivers, waiversOf } from '../waivers.js';
import { audit, requireBook, parseList, parseFactLines, textBlock, foreshadowView } from './common.js';

export function defineLedgerTool(ctx, config) {
    return defineTool({
        name: 'novel_ledger',
        description: '事实账本与伏笔台账与**叙事契约**与**写作样稿库**：query 查某实体/键的**当前值**；status_at 查**第 n 章时**的值（时点推演——写新章要回溯旧状态、核对「第 40 章断腿第 50 章还能跑」时用它，不能拿最新值糊）；timeline 看某实体的状态演化线（对账「这个值是哪一章改的」）；update 追加状态变化（**必填 chapter=变化发生章号（正在写第几章就传几）**；多行「实体|键|值[|备注][|状态]」，同章改值=冲突拒绝；状态三态 confirmed/unknown/pending——**设定还没定的写 unknown 并写明原因**，正文不会去补它）；**foreshadow_setup 埋伏笔（必填 chapter=埋设章号（正在写第几章就传几，正整数≥1）、setup=伏笔描述；可选 plan=预计回收章号）**；foreshadow_payoff 收伏笔（**必填 chapter=回收章号（正整数≥1）**；回收证据硬校验：回收章**必须是已写章节**，正文须出现该伏笔≥3 字关键词（或≥2 个不同 2 字关键词），证据不足拒绝，force 可豁免并记审计）；list 列出全部伏笔（id/埋设章/预计回收章/是否已收）——payoff 前拿 id 用；cognition 认知账本（不带 updates = 视图：谁知道/不知道什么、读者已知；带 updates = 追加，多行「谁|知道|信息」——写章时随 novel_write_chapter 的 cognition_updates 声明，本动作用于补录与订正；带 updates 时必填 chapter=发生章号）；**pledge_setup 登记叙事契约**（**必填 chapter=登记章号（正整数≥1）**；pledge/deadline/secret 三类：承诺/截止/秘密，带到期章号——到期未兑现每次写章被点名，内容门禁第⑨维据此告警）；pledge_replan 改期；pledge_resolve 登记终态（kept/broken/revealed——**是否兑现由你判断，登记是留痕**）；pledge_list 列出全部契约；**sample_add 登记认可样稿**（40–2000 字好段落，scope/sceneType/sourceKind，默认不注入）；sample_allow 批准进入注入候选池（写章/润色时注入成「学视角/句法/节奏」的校准位，受边界纪律约束——样稿不得串入他人人名/地名/剧情）；sample_revoke 撤销；sample_remove 删除；sample_list 列出；sample_prompt 渲染注入资料块（prose/revise 两种边界）。**beat_set 登记某章情感节拍卡**（写前规划本章情感弧线：整体弧线 + 若干拍「场景目标|情感基调|读者感受|角色变化」，一章一张卡，同章覆盖——细纲定「写什么」、pacing 验「节奏」，这张卡定「读者该感受什么」，写前简报自动带出；必填 chapter=规划章号，不必已写）；beat_list 看某章/全部已登记的节拍卡。**ladder_add 登记进度阶梯**（书级「随进度演进的线」：力量/爽点/支线等，行式「线名|级别|第N章前应到|验证法」，多级按行给——规划式台账：先排后验，反应式 arcs 查不出「该走没走」的线只有先规划过才报得出）；ladder_reach 登记某级已达标（实绩——不登记，停滞/逾期永远报不出来；必填 chapter=实绩达成章，须 ≤ 已写最大章）；ladder_check 核第 n 章时点各线状态（逾期/停滞点名，report-only）；ladder_remove 删整线；ladder_list 列出。**canon_lock 钉死一条设定**（行式「实体|键|值|理由|确立章号」，后两段可省——作者主权：AI 之后再用 facts_updates 试图改掉 (实体,键) 的值为别的值，写章提交链确定性拒稿；同值幂等不拦；确要改先 canon_unlock）；canon_unlock 解锁（行式「实体|键」，删该键全部锁）；canon_list 列出全部锁。人物境界/物品/地点状态一律走这里——「百万字不崩设定」的底座。**waiver_add 登记一条门禁豁免**（行式「code|fingerprint|理由」——作者主权：同一条 warning 之后不再重复报；只豁免 warning 类，拦项（blocking）不走这里、走 force+审计；豁免是有界台账：单维度 ≤8 条、全书 ≤40 条，超了先清旧的）；waiver_remove 删除（行式「code|fingerprint」）；waiver_list 列出全部豁免。',
        parameters: {
            action: { type: 'string', required: true, enum: ['query', 'status_at', 'timeline', 'update', 'foreshadow_setup', 'foreshadow_payoff', 'list', 'cognition', 'pledge_setup', 'pledge_replan', 'pledge_resolve', 'pledge_list', 'sample_add', 'sample_allow', 'sample_revoke', 'sample_remove', 'sample_list', 'sample_prompt', 'beat_set', 'beat_list', 'ladder_add', 'ladder_reach', 'ladder_check', 'ladder_remove', 'ladder_list', 'canon_lock', 'canon_unlock', 'canon_list', 'waiver_add', 'waiver_remove', 'waiver_list'], description: '三十一选一。' },
            book: { type: 'string', required: true, description: '书目名。' },
            entity: { type: 'string', description: 'query / status_at：按实体过滤（人物/物品/地点名，可多个用「、」分隔）；timeline：必填，要推演的实体。参数名是 entity（单数）。' },
            entities: { type: 'string', description: 'entity 的兼容别名（复数写法，自动并入 entity；新调用请直接用 entity）。' },
            key: { type: 'string', description: 'query / status_at / timeline：按键过滤（如 境界/位置/持有）。' },
            since: { type: 'integer', description: 'query：只看第 N 章及以后的变化。' },
            at: { type: 'integer', description: 'status_at 必填：时点章号——第 n 章时各实体/键是什么值（含第 n 章）。' },
            chapter: { type: 'integer', description: '正整数 ≥1，**正在写第几章就传几**。必填于：update / foreshadow_setup / foreshadow_payoff / cognition（带 updates 时）/ pledge_setup / beat_set / ladder_reach。foreshadow_setup 是伏笔埋设章；foreshadow_payoff 是回收章（必须已写）；beat_set 是规划章号（不必已写）；ladder_reach 是实绩达成章（须 ≤ 已写最大章）。' },
            updates: { type: 'string', description: 'update 必填：多行「实体|键|值[|备注][|状态]」。状态三态：confirmed（已确认，默认）/ unknown（设定未定，**必须写明原因**，正文不会去补它）/ pending（待复核）。cognition 动作下可选：多行「谁|知道|信息」或「谁|不知道|信息」——给了就追加进认知账本，不给则返回认知视图。' },
            setup: { type: 'string', description: 'foreshadow_setup 必填：伏笔描述。' },
            plan: { type: 'integer', description: 'foreshadow_setup 可选：预计回收章号。briefing 会对超期未回收的伏笔告警。' },
            id: { type: 'string', description: 'foreshadow_* 必填：伏笔 id（setup 可省略自动编号）；pledge_* 可选：契约 id（省略自动编号 P1、P2…）。⚠️ 契约 id 与伏笔 id 是两套编号，别把 F 前缀的伏笔 id 传给 pledge_*。' },
            force: { type: 'boolean', description: 'foreshadow_payoff：回收证据硬校验（回收章正文须含该伏笔≥3 字关键词，或≥2 个不同 2 字关键词）不通过时，确要强行登记传 force:true（记审计）。回收章必须在已写章节里；该章正文文件缺失/被清空同样要 force——不提供静默豁免。' },
            // 叙事契约（pledge_*）
            kind: { type: 'string', description: `pledge_setup 必填：契约种类，${PLEDGE_KINDS.join('/')} 之一。pledge=承诺（某人立誓做某事）；deadline=截止（「三天后报仇」类带期限事件）；secret=秘密（「假死真相」类埋设后到某章前不能露馅）。` },
            subject: { type: 'string', description: 'pledge_setup 可选：契约主体（人物/势力/事件名）。' },
            statement: { type: 'string', description: 'pledge_setup 必填：一句话写清「承诺了什么」——只作展示与关键词匹配，代码不解析词义。' },
            deadlineChapter: { type: 'integer', description: 'pledge_setup：到期章号（deadline/secret 必填、pledge 可省）。改期走 pledge_replan。' },
            status: { type: 'string', description: `pledge_resolve 必填：终态，${PLEDGE_STATUS.filter((s) => s !== 'open' && s !== 'expired').join('/')} 之一。secret 只能 revealed；pledge/deadline 可 kept/broken。expired 是代码判定态（到期且仍 open），不靠手工登记。是否兑现由你判断，登记是留痕。` },
            // 写作样稿库（sample_*）
            sampleContent: { type: 'string', description: `sample_add 必填：认可样稿正文（${SAMPLE_LIMITS.contentMinChars}–${SAMPLE_LIMITS.contentMaxChars} 字的好段落）。` },
            sampleTitle: { type: 'string', description: 'sample_add 可选：样稿标题。' },
            sampleNotes: { type: 'string', description: 'sample_add 可选：备注（为什么认可这段）。' },
            sampleScope: { type: 'string', description: `sample_add 可选：适用范围，${SAMPLE_SCOPES.join('/')} 之一，缺省 novel；sample_prompt 也可用：只渲染该范围（+ novel 通用）的样稿。` },
            sampleSceneType: { type: 'string', description: `sample_add 可选：用途标签，${SAMPLE_SCENE_TYPES.join('/')} 之一，缺省 other。` },
            sampleSourceKind: { type: 'string', description: `sample_add 可选：来源，${SAMPLE_SOURCE_KINDS.join('/')} 之一（own_text=自己的旧文 / human_edit=人工改写 / authorized_reference=授权参考），缺省 own_text。` },
            sampleId: { type: 'string', description: 'sample_allow / sample_revoke / sample_remove / sample_prompt 用：样稿 id（sample_add 可省略自动编号）。' },
            samplePurpose: { type: 'string', description: 'sample_prompt 用：prose（写新正文）/ revise（修订现有文本），缺省 prose。' },
            beatOverallArc: { type: 'string', description: 'beat_set 可选：本章整体情感弧线（一句话，如「压抑→爆发→释然」）。与 beatBeats 至少给一样。' },
            beatBeats: { type: 'string', description: 'beat_set 可选：多行节拍，行式「场景目标|情感基调|读者感受|角色变化」（四段可省、全空行跳过；一章最多 12 拍）。' },
            ladder: { type: 'string', description: 'ladder_add 必填：多行阶梯，行式「线名|级别|第N章前应到|验证法」（同一线名可多行给多级；线名同=覆盖该线整条计划；验证法可省）。ladder_remove 必填：多行线名（一行一个，删整线）。' },
            ladderLine: { type: 'string', description: 'ladder_reach / ladder_list 用：阶梯线名。' },
            ladderRung: { type: 'integer', description: 'ladder_reach 必填：已达成的那一级的计划章号（对上 ladder_add 的「第N章前应到」）。' },
            note: { type: 'string', description: 'pledge_setup / pledge_resolve 可选：备注（setup 说明承诺背景；resolve 说明兑现/违背/揭晓的情况）。' },
            // canon 锁定（作者钉死的设定：AI 不能再静默改 canon）
            canon: { type: 'string', description: 'canon_lock 必填：多行「实体|键|值|理由|确立章号」（后两段可省；一章最多若干条）。canon_unlock 必填：多行「实体|键」（删该键全部锁，一行一个）。' },
            // 门禁豁免（作者显式登记的「这条 warning 我知道、别再报」；lib/waivers.js）
            waiver: { type: 'string', description: 'waiver_add 必填：多行「code|fingerprint|理由」（理由可省）——code 是内容门禁的 warning 类 finding code（stale-state/debt-unanswered/open-hook-unregistered/hidden-character-single-name…；**拦项（blocking）不可豁免**，要放行走 force+审计），fingerprint 是该条的稳定键（stale-state=实体·键、debt-unanswered=伏笔id、其它=message 里的稳定词组）。waiver_remove 必填：多行「code|fingerprint」（删该条）。' },
        },
        output: {
            schema: {
                type: 'object',
                additionalProperties: false,
                properties: {
                    book: { type: 'string', required: true },
                    action: { type: 'string', required: true },
                    addedCount: { type: 'integer', required: true },
                    facts: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
                        entity: { type: 'string', required: true }, key: { type: 'string', required: true },
                        value: { type: 'string', required: true }, chapter: { type: 'integer', required: true },
                        status: { type: 'string', required: true },
                        note: { type: 'string' },
                    } } },
                    foreshadows: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
                        id: { type: 'string', required: true }, setup: { type: 'string', required: true },
                        chapter: { type: 'integer', required: true }, plan: { type: 'integer' },
                        payoffChapter: { type: 'integer' },
                    } } },
                    timeline: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
                        chapter: { type: 'integer', required: true }, key: { type: 'string', required: true },
                        value: { type: 'string', required: true }, status: { type: 'string', required: true },
                        note: { type: 'string' },
                    } } },
                    // （E6）：setup/payoff 的单条确认与超期提醒（可选，仅 setup/payoff 带）
                    changed: { type: 'object', additionalProperties: false, properties: {
                        id: { type: 'string', required: true }, setup: { type: 'string', required: true },
                        chapter: { type: 'integer', required: true }, plan: { type: 'integer' },
                        payoffChapter: { type: 'integer' },
                    } },
                    overdue: { type: 'array', items: { type: 'string' } },
                    // 伏笔 plan 与大纲卷段错位告警（登记时交叉核对，report-only；无告警不出现该键）
                    planWarn: { type: 'string' },
                    // 叙事契约（pledge_* 动作）
                    pledges: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
                        id: { type: 'string', required: true },
                        kind: { type: 'string', required: true },
                        subject: { type: 'string', required: true },
                        statement: { type: 'string', required: true },
                        chapter: { type: 'integer', required: true },
                        deadlineChapter: { type: 'integer' },
                        status: { type: 'string', required: true },
                        note: { type: 'string' },
                    } } },
                    pledgeChanged: { type: 'object', additionalProperties: false, properties: {
                        id: { type: 'string', required: true },
                        kind: { type: 'string', required: true },
                        subject: { type: 'string', required: true },
                        statement: { type: 'string', required: true },
                        chapter: { type: 'integer', required: true },
                        deadlineChapter: { type: 'integer' },
                        status: { type: 'string', required: true },
                        note: { type: 'string' },
                    } },
                    pledgeIssues: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
                        severity: { type: 'string', required: true },
                        code: { type: 'string', required: true },
                        where: { type: 'string', required: true },
                        message: { type: 'string', required: true },
                    } } },
                    // 认知账本（cognition 动作）：当前视图的行（subject/verb/info/chapter）
                    cognition: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
                        subject: { type: 'string', required: true },
                        verb: { type: 'string', required: true },
                        info: { type: 'string', required: true }, chapter: { type: 'integer', required: true },
                    } } },
                    // 写作样稿库（sample_* 动作）
                    samples: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
                        id: { type: 'string', required: true },
                        content: { type: 'string', required: true },
                        title: { type: 'string' },
                        notes: { type: 'string' },
                        scope: { type: 'string' },
                        sceneType: { type: 'string' },
                        sourceKind: { type: 'string' },
                        allowedForModelInput: { type: 'boolean' },
                    } } },
                    samplePrompt: { type: 'string' },
                    samplePoolCount: { type: 'integer' },
                    // 情感节拍卡（beat_set / beat_list 动作）
                    beat: { type: 'object', additionalProperties: false, properties: {
                        chapter: { type: 'integer', required: true },
                        overallArc: { type: 'string', required: true },
                        beats: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
                            sceneGoal: { type: 'string', required: true },
                            emotionTone: { type: 'string', required: true },
                            readerFeeling: { type: 'string', required: true },
                            characterGrowth: { type: 'string', required: true },
                        } }, required: true },
                    } },
                    beats: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
                        chapter: { type: 'integer', required: true },
                        overallArc: { type: 'string', required: true },
                        beats: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
                            sceneGoal: { type: 'string', required: true },
                            emotionTone: { type: 'string', required: true },
                            readerFeeling: { type: 'string', required: true },
                            characterGrowth: { type: 'string', required: true },
                        } }, required: true },
                    } } },
                    beatErrors: { type: 'array', items: { type: 'string' } },
                    // 进度阶梯台账（ladder_* 动作）
                    ladders: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
                        id: { type: 'string', required: true },
                        name: { type: 'string', required: true },
                        rungs: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
                            chapter: { type: 'integer', required: true },
                            label: { type: 'string', required: true },
                            check: { type: 'string', required: true },
                            reached: { type: 'integer' },
                        } }, required: true },
                    } } },
                    ladder: { type: 'object', additionalProperties: false, properties: {
                        chapter: { type: 'integer', required: true },
                        lines: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
                            name: { type: 'string', required: true },
                            at: { type: 'string' },
                            next: { type: 'string' },
                            issues: { type: 'array', items: { type: 'string' }, required: true },
                        } } },
                        issues: { type: 'array', items: { type: 'string' }, required: true },
                    } },
                    ladderErrors: { type: 'array', items: { type: 'string' } },
                    // 已自愈的形态问题（级别格/章号格写反）——留痕，不是错
                    ladderNotices: { type: 'array', items: { type: 'string' } },
                    // canon 锁定（canon_lock / canon_unlock / canon_list 动作）
                    canonLocks: { type: 'array', items: { type: 'string' } },
                    canonChanged: { type: 'object', additionalProperties: false, properties: {
                        added: { type: 'array', items: { type: 'string' }, required: true },
                        removed: { type: 'array', items: { type: 'string' }, required: true },
                    } },
                    canonErrors: { type: 'array', items: { type: 'string' } },
                    // 门禁豁免（waiver_add / waiver_remove / waiver_list 动作；lib/waivers.js）
                    waivers: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
                        code: { type: 'string', required: true },
                        fingerprint: { type: 'string', required: true },
                        reason: { type: 'string', required: true },
                    } } },
                    waiverChanged: { type: 'object', additionalProperties: false, properties: {
                        added: { type: 'integer', required: true },
                        removed: { type: 'integer', required: true },
                    } },
                    waiverErrors: { type: 'array', items: { type: 'string' } },
                },
            },
        },
        isConcurrencySafe: () => false,
        async execute(args, exec) {
            // 兼容模型把 entity 写成 entities（2026-12-24 线上真实调用：status_at + entities → 参数校验拒收）
            if (args && typeof args.entities === 'string' && args.entities.trim() !== ''
                && (typeof args.entity !== 'string' || args.entity.trim() === '')) {
                args = { ...args, entity: args.entities };
            }
            const book = assertBookName(args.book);
            const io = createFsio(ctx, exec, sessionCwd(exec));
            const p = pathsFor(book);
            const { novel } = await requireBook(io, book);
            let facts = (await io.readJson(p.facts)) ?? [];
            let foreshadows = (await io.readJson(p.foreshadows)) ?? [];
            let pledges = (await io.readJson(p.pledges)) ?? [];

            if (args.action === 'list') {
        // W5：伏笔 id 只在 setup 返回体/简报文本里出现，
                // 事后补收（payoff）拿不到 id——list 给一条稳定的取 id 通道。
                // 顺带回显契约（不读正文、零 token）——让模型一眼看到「有哪些承诺还没兑现」。
                return { book, action: 'list', addedCount: 0, facts: [], foreshadows: foreshadows.map(foreshadowView), pledges: pledges.map(pledgeView), timeline: [], cognition: [] };
            }

            if (args.action === 'query') {
                // 实体支持「、」多值（与 status_at 的 parseList 对齐；0.13.6 修正——
                // 工具描述承诺了多实体，实现却把整串当单实体名过滤）
                const entities = parseList(args.entity);
                const base = { key: args.key, sinceChapter: Number.isInteger(args.since) ? args.since : undefined };
                const rows = entities.length === 0
                    ? queryFacts(facts, base)
                    : entities.flatMap((e) => queryFacts(facts, { ...base, entity: e }));
                return { book, action: 'query', addedCount: 0, facts: rows.map((f) => ({ entity: f.entity, key: f.key, value: f.value, chapter: f.chapter, status: f.status, note: f.note ?? '' })), foreshadows: foreshadows.map(foreshadowView), timeline: [], cognition: [] };
            }
            if (args.action === 'status_at') {
                if (!Number.isInteger(args.at)) throw new Error('status_at 需要正整数 at（时点章号）');
                const rows = factsAt(facts, args.at, { entities: parseList(args.entity), keys: parseList(args.key) });
                return { book, action: 'status_at', addedCount: 0, facts: rows, foreshadows: foreshadows.map(foreshadowView), timeline: [], cognition: [] };
            }
            if (args.action === 'timeline') {
                if (typeof args.entity !== 'string' || args.entity.trim() === '') throw new Error('timeline 需要 entity（要推演的实体名）');
                const rows = statusTimeline(facts, args.entity.trim(), { keys: parseList(args.key) });
                return { book, action: 'timeline', addedCount: 0, facts: [], foreshadows: foreshadows.map(foreshadowView), timeline: rows, cognition: [] };
            }
            if (args.action === 'update') {
                if (!Number.isInteger(args.chapter) || args.chapter < 1) throw new Error('update 需要正整数 chapter（变化发生章号，≥1；正在写第几章就传几）');
                const maxWritten = progressOf(novel);
                assertLedgerChapter(args.chapter, maxWritten);
                const updates = parseFactLines(args.updates);
                if (updates.length === 0) throw new Error('update 需要 updates（多行 实体|键|值[|备注]）');
                // facts.json 读→改→写收口 updateJson（读时版本 + 冲突重放；applyFactUpdates 在最新账本上重算）
                let added = [];
                await updateJson(io, p.facts, (cur) => {
                    const { facts: nextFacts, added: addedRows, conflicts } = applyFactUpdates(Array.isArray(cur) ? cur : [], updates, { chapter: args.chapter, now: new Date().toISOString() });
                    if (conflicts.length > 0) throw new Error(`账本冲突，未写入：${conflicts.map((c) => c.reason).join('；')}`);
                    added = addedRows;
                    facts = nextFacts;
                    return { value: nextFacts };
                });
                await audit(io, p, 'ledger/update', { chapter: args.chapter, added: added.length });
                // （E6）：update 是每章必调的高频操作——只返回本次新增条目
                // （added 现成于 applyFactUpdates），不再把全量账本灌回模型上下文
        // （全量 198 条 ≈ 12k token/次 × 每章 2-3 次）。added 带 ts 字段
                // （schema 外），按 facts.items 形状映射剥掉。想看全量走 query。
                return { book, action: 'update', addedCount: added.length, facts: added.map((f) => ({ entity: f.entity, key: f.key, value: f.value, chapter: f.chapter, status: f.status, note: f.note ?? '' })), foreshadows: foreshadows.map(foreshadowView), timeline: [], cognition: [] };
            }
            // 认知账本（信息差维）：双模式——带 updates 追加（补录/订正通道），
            // 不带则返回当前视图（扁平行，每行带 chapter 供对账）。
            if (args.action === 'cognition') {
                let cogRows = (await io.readJson(p.cognition)) ?? [];
                let cogAdded = 0;
                if (typeof args.updates === 'string' && args.updates.trim() !== '') {
                    if (!Number.isInteger(args.chapter) || args.chapter < 1) throw new Error('cognition 追加需要正整数 chapter（发生章号，≥1；正在写第几章就传几）');
                    const maxWritten = progressOf(novel);
                    assertLedgerChapter(args.chapter, maxWritten);
                    // 与 writing-tools 同款：onDropped 带出剔除告警（B4「读者|不知道」不记账）。
                    // 不传回调 = 静默剔除——只给「读者|不知道」行时会误报「需要 updates」。
                    const cogDropped = [];
                    const parsed = parseCognitionLines(args.updates, (msg) => cogDropped.push(msg));
                    if (parsed.length === 0) {
                        throw new Error(cogDropped.length > 0
                            ? `${cogDropped.join('\n')}\n——剔除后没有可落账的 cognition 行（「读者|不知道」不记账，悬念是默认态）：要么把剩下的行改写成 谁|知道|信息，要么本次不调 cognition。`
                            : 'cognition 需要 updates（多行 谁|知道|信息）');
                    }
                    const { rows: nextRows, added } = applyCognitionUpdates(cogRows, parsed, { chapter: args.chapter, now: new Date().toISOString() });
                    await io.writeJson(p.cognition, nextRows);
                    await audit(io, p, 'ledger/cognition', { chapter: args.chapter, added: added.length });
                    cogAdded = added.length;
                    cogRows = nextRows;
                }
                // entity 为空 = 不过滤（全量视图）；点名则只看这些人（读者维不受过滤）
                const cogSubjects = parseList(args.entity);
                const viewRows = cognitionFlatRows(cogRows, { subjects: cogSubjects.length > 0 ? cogSubjects : null });
                return {
                    book, action: 'cognition', addedCount: cogAdded, facts: [],
                    foreshadows: foreshadows.map(foreshadowView), timeline: [], cognition: viewRows,
                };
            }
            if (args.action === 'foreshadow_setup') {
                if (!Number.isInteger(args.chapter) || args.chapter < 1) throw new Error('foreshadow_setup 需要正整数 chapter（伏笔埋设章号：正在写第几章就传几，例如 chapter: 20）');
                const wasExisting = foreshadows.some((f) => f.id === args.id);
                // 伏笔台账读→改→写收口 updateJson（不拿 readJson 快照整份回写）
                await updateJson(io, p.foreshadows, (cur) => {
                    const next = foreshadowSetup(Array.isArray(cur) ? cur : [], { id: args.id, setup: args.setup, chapter: args.chapter, plan: args.plan });
                    foreshadows = next;
                    return { value: next };
                });
                await audit(io, p, wasExisting ? 'foreshadow/replan' : 'foreshadow/setup', { chapter: args.chapter, id: args.id ?? 'auto', setup: args.setup });
                // （E6）：单条增删改不回显全量 facts（28 条账本每次 setup 都重放是纯噪声）；
                // facts 置空、changed 点出本条、overdue 带超期伏笔 id（复用 overdueForeshadows，
                // 以全书已写最大章为参照）。「在册 N 条」由 render 从 foreshadows 现算，不再靠恒 0 的 addedCount。
                const changedId = wasExisting ? args.id : foreshadows[foreshadows.length - 1].id;
                const changed = foreshadows.find((f) => f.id === changedId);
                const maxWritten = progressOf(novel);
                const overdue = overdueForeshadows(foreshadows, maxWritten).map((f) => f.id);
                // 伏笔 plan 与大纲卷段交叉核对（登记时告警，report-only 不拦）：回收提示是硬门禁，
                // 只会忠实执行 plan——plan 被整体前置（大纲原案 13–20 章揭的伏笔标成 8），
                // 回收压力每章就把叙事往这条线拽。登记时验一眼，把「节奏写坏」掐在源头。
                let planWarn;
                {
                    const bookOutline = await io.readText(p.bookOutline).catch(() => null);
                    const planToCheck = args.plan ?? (changed?.plan ?? null);
                    const chk = foreshadowPlanCheck({ bookOutline, plan: planToCheck, setup: args.setup });
                    if (chk.mismatch) planWarn = chk.message;
                }
                return {
                    book, action: 'foreshadow_setup', addedCount: 0, facts: [],
                    foreshadows: foreshadows.map(foreshadowView), timeline: [], cognition: [],
                    ...(changed ? { changed: foreshadowView(changed) } : {}),
                    ...(overdue.length > 0 ? { overdue } : {}),
                    ...(planWarn !== undefined ? { planWarn } : {}),
                };
            }
            // foreshadow_payoff（回收证据硬校验：回收章必须是**已写章节**且正文出现该伏笔
            // ≥3 字关键词，零命中 = 读者收不到这个回收，拒绝登记。纯补录/暗回收传 force:true）。
            // ⚠️ 整个分支必须包在 action 判断里：v1.7.1 曾漏了这层 if，导致后面 pledge_* /
            // sample_* 全部成为不可达死代码，且任何未知 action 都会掉进回收逻辑。
            if (args.action === 'foreshadow_payoff') {
                if (!Number.isInteger(args.chapter) || args.chapter < 1) throw new Error('foreshadow_payoff 需要正整数 chapter（回收章号：正在写第几章就传几，且该章必须已写）');
                const maxWrittenNow = progressOf(novel);
                // 章号闸：回收必须落在已写章节。指向未写章节 = 没有正文可核对，
                // 证据校验会整体失效（模型写「第 99 章回收」就能绕过整道闸）。
                if (args.chapter > maxWrittenNow) {
                    throw new Error(`伏笔回收章第${args.chapter}章尚未写（全书已写到第${maxWrittenNow}章）——回收必须落在已经有正文的章节：先写这一章，再登记回收（纯补录旧章请写到对应章号）`);
                }
                // 读回收章正文（路径收口：越书路径按缺章处理 → content 为 null）。
                const rec = novel.chapters?.[String(args.chapter)];
                const rel = rec ? chapterRelPath(rec, book) : null;
                const payoffContent = rel !== null ? await io.readText(rel) : null;
                if (args.force !== true) {
                    // 索引里有章但正文文件缺失/被清空 → 不静默豁免（静默豁免 = 又一条绕过路径）。
                    if (payoffContent === null || String(payoffContent).trim() === '') {
                        throw new Error(`第${args.chapter}章在索引里但没有正文（文件缺失或被清空）——回收证据无法核对。补齐正文，或确认这是纯补录并传 force:true（放行并记审计）`);
                    }
                    // 伏笔台账读→改→写收口 updateJson（不拿 readJson 快照整份回写）
                    await updateJson(io, p.foreshadows, (cur) => {
                        const next = foreshadowPayoffVerified(Array.isArray(cur) ? cur : [], args.id, args.chapter, payoffContent);
                        foreshadows = next;
                        return { value: next };
                    });
                    await audit(io, p, 'foreshadow/payoff', { chapter: args.chapter, id: args.id });
                } else {
                    // 闸门收紧 C：requireHumanProject 开着时「豁免证据校验」是人工动作
                    // （REST POST /projects/:id/foreshadows/:id/payoff）——章号闸不受开关影响，照拦。
                    if (config.requireHumanProject === true) {
                        throw new Error(
                            `本书 requireHumanProject 已开：foreshadow_payoff 的 force（豁免回收证据校验）是人工动作——`
                            + `模型工具面不再放行。正常回收（证据校验通过）照旧；确要纯补录/暗回收豁免由用户操作`
                            + `（REST POST /projects/<书>/foreshadows/<id>/payoff，body { chapter }），审计留痕。`,
                        );
                    }
                    foreshadows = await payoffForeshadowForced({ io, p, book, novel, id: args.id, chapter: args.chapter, actor: 'agent' });
                }
                // 同 setup：单条回收不回显全量 facts；changed 带回收后的状态，overdue 带剩余超期
                const changed = foreshadows.find((f) => f.id === args.id);
                const overdue = overdueForeshadows(foreshadows, maxWrittenNow).map((f) => f.id);
                return {
                    book, action: 'foreshadow_payoff', addedCount: 0, facts: [],
                    foreshadows: foreshadows.map(foreshadowView), timeline: [], cognition: [],
                    ...(changed ? { changed: foreshadowView(changed) } : {}),
                    ...(overdue.length > 0 ? { overdue } : {}),
                };
            }

            // ── 叙事契约（pledge/deadline/secret 三类）──────────────────────────
            // 是否兑现是语义层，代码不判——登记是留痕（「我判断过」），
            // 代码强制的是「到期这件事每次写章/体检都被点名」，不是替作者判「到底兑现没」。
            const maxWrittenNow = progressOf(novel);
            if (args.action === 'pledge_setup') {
                if (!Number.isInteger(args.chapter) || args.chapter < 1) throw new Error('pledge_setup 需要正整数 chapter（登记章号：正在写第几章就传几，≥1）');
                assertLedgerChapter(args.chapter, maxWrittenNow);
                const prevCount = pledges.length;
                pledges = pledgeSetup(pledges, {
                    kind: args.kind, subject: args.subject, statement: args.statement,
                    chapter: args.chapter, deadlineChapter: args.deadlineChapter,
                    note: args.note, id: args.id, now: new Date().toISOString(),
                });
                await io.writeJson(p.pledges, pledges);
                await audit(io, p, 'pledge/setup', { chapter: args.chapter, id: pledges[pledges.length - 1].id, kind: args.kind, deadlineChapter: args.deadlineChapter ?? null });
                const changed = pledges[pledges.length - 1];
                return {
                    book, action: 'pledge_setup', addedCount: 1, facts: [], foreshadows: foreshadows.map(foreshadowView),
                    pledges: pledges.map(pledgeView), timeline: [], cognition: [],
                    pledgeChanged: pledgeView(changed),
                };
            }
            if (args.action === 'pledge_replan') {
                if (!Number.isInteger(args.deadlineChapter)) throw new Error('pledge_replan 需要正整数 deadlineChapter');
                pledges = pledgeReplan(pledges, args.id, { deadlineChapter: args.deadlineChapter, now: new Date().toISOString() });
                await io.writeJson(p.pledges, pledges);
                await audit(io, p, 'pledge/replan', { id: args.id, deadlineChapter: args.deadlineChapter });
                const changed = pledges.find((x) => x.id === args.id);
                return {
                    book, action: 'pledge_replan', addedCount: 0, facts: [], foreshadows: foreshadows.map(foreshadowView),
                    pledges: pledges.map(pledgeView), timeline: [], cognition: [],
                    ...(changed ? { pledgeChanged: pledgeView(changed) } : {}),
                };
            }
            if (args.action === 'pledge_resolve') {
                if (typeof args.status !== 'string') throw new Error('pledge_resolve 需要 status（终态）');
                pledges = pledgeResolve(pledges, args.id, { status: args.status, note: args.note ?? '', now: new Date().toISOString() });
                await io.writeJson(p.pledges, pledges);
                await audit(io, p, 'pledge/resolve', { id: args.id, status: args.status });
                const changed = pledges.find((x) => x.id === args.id);
                return {
                    book, action: 'pledge_resolve', addedCount: 0, facts: [], foreshadows: foreshadows.map(foreshadowView),
                    pledges: pledges.map(pledgeView), timeline: [], cognition: [],
                    ...(changed ? { pledgeChanged: pledgeView(changed) } : {}),
                };
            }
            if (args.action === 'pledge_list') {
                // 列出全部契约 + 到期未兑现告警（复用 pledgeAudit，零 token）
                const dueDebts = []; // 本动作不做「开新钩」判断，dueDebts 传空
                const issues = pledgeAudit(pledges, { maxWritten: maxWrittenNow, dueDebts });
                return {
                    book, action: 'pledge_list', addedCount: 0, facts: [], foreshadows: foreshadows.map(foreshadowView),
                    pledges: pledges.map(pledgeView), timeline: [], cognition: [],
                    ...(issues.length > 0 ? { pledgeIssues: issues.map((i) => ({ severity: i.severity, code: i.code, where: i.where, message: i.message })) } : {}),
                };
            }

            // ── 写作样稿库（sample_*）────────────────────────────────────────
            // 样稿库是本书的「我认可的味道」候选池（账本/样稿.json，与 facts 同构）。
            // 候选池入口唯一：samplePool 只认 approved + allowedForModelInput——
            // 草稿与撤销样稿永远查不出来（allowedForModelInput 的候选池纪律）。
            const sampleView = (s) => ({
                id: s.id, content: s.content, title: s.title ?? '',
                notes: s.notes ?? '', scope: s.scope, sceneType: s.sceneType,
                sourceKind: s.sourceKind, allowedForModelInput: s.allowedForModelInput === true,
            });
            let samples = (await io.readJson(p.samples)) ?? [];
            if (args.action === 'sample_add') {
                samples = sampleAdd(samples, {
                    content: args.sampleContent, title: args.sampleTitle, notes: args.sampleNotes,
                    scope: args.sampleScope, sceneType: args.sampleSceneType, sourceKind: args.sampleSourceKind,
                    id: args.sampleId, now: new Date().toISOString(),
                });
                await io.writeJson(p.samples, samples);
                await audit(io, p, 'sample/add', { id: samples[samples.length - 1].id, chars: samples[samples.length - 1].content.length });
                const changed = samples[samples.length - 1];
                return {
                    book, action: 'sample_add', addedCount: 1, facts: [], foreshadows: foreshadows.map(foreshadowView),
                    samples: samples.map(sampleView), timeline: [], cognition: [],
                };
            }
            if (args.action === 'sample_allow') {
                samples = sampleAllow(samples, args.sampleId);
                await io.writeJson(p.samples, samples);
                await audit(io, p, 'sample/allow', { id: args.sampleId });
                return { book, action: 'sample_allow', addedCount: 0, facts: [], foreshadows: foreshadows.map(foreshadowView), samples: samples.map(sampleView), timeline: [], cognition: [] };
            }
            if (args.action === 'sample_revoke') {
                samples = sampleRevoke(samples, args.sampleId);
                await io.writeJson(p.samples, samples);
                await audit(io, p, 'sample/revoke', { id: args.sampleId });
                return { book, action: 'sample_revoke', addedCount: 0, facts: [], foreshadows: foreshadows.map(foreshadowView), samples: samples.map(sampleView), timeline: [], cognition: [] };
            }
            if (args.action === 'sample_remove') {
                samples = sampleRemove(samples, args.sampleId);
                await io.writeJson(p.samples, samples);
                await audit(io, p, 'sample/remove', { id: args.sampleId });
                return { book, action: 'sample_remove', addedCount: 0, facts: [], foreshadows: foreshadows.map(foreshadowView), samples: samples.map(sampleView), timeline: [], cognition: [] };
            }
            if (args.action === 'sample_list') {
                return {
                    book, action: 'sample_list', addedCount: 0, facts: [], foreshadows: foreshadows.map(foreshadowView),
                    samples: samples.map(sampleView), timeline: [], cognition: [],
                };
            }
            if (args.action === 'sample_prompt') {
                // 渲染注入资料块（纯函数，零 token）：只取候选池（approved + allowedForModelInput），
                // 带 prose/revise 边界纪律。写章/润色的提示词组装（briefing / polish analyze）
                // 会调用同一份渲染，本动作是给模型「想当场看一眼」用的显式通道。
                const purpose = args.samplePurpose === 'revise' ? 'revise' : 'prose';
                // scope 必须落到候选池：否则 screenplay 样稿永远查不出来（死参数）。
                const scope = args.sampleScope === 'screenplay' ? 'screenplay' : 'novel';
                const prompt = renderSamplesPrompt(samples, { purpose, scope });
                const pool = samplePool(samples, { scope });
                return {
                    book, action: 'sample_prompt', addedCount: 0, facts: [], foreshadows: foreshadows.map(foreshadowView),
                    samples: samples.map(sampleView), timeline: [], cognition: [],
                    ...(prompt !== '' ? { samplePrompt: prompt, samplePoolCount: pool.length } : {}),
                };
            }
            // ── 情感节拍卡（beat_set / beat_list）──────────────────────────────
            // 写前规划「本章情感形状」：一章一张卡（同章覆盖），台账 设定/情感节拍.json。
            // beat_set 不要求章已写（它是写前规划位，细纲 approve 之后、写章之前登记最合理）；
            // 消费方是写前简报的「本章情感弧线」追加段（无卡整段省略，旧书零回归）。
            let beatCards = (await io.readJson(p.emotionBeats)) ?? {};
            const beatView = (c) => ({ chapter: c.chapter, overallArc: c.overallArc ?? '', beats: c.beats ?? [] });
            if (args.action === 'beat_set') {
                // 章号正数闸：beat_set 是写前规划位，但章号仍须是真实章空间（≥1）——
                // 0/负数会存出永远查不到的脏卡（简报按 n≥1 取卡）。
                if (!Number.isInteger(args.chapter) || args.chapter < 1) throw new Error('beat_set 需要正整数 chapter（要规划节拍卡的章号，≥1）');
                const { beats: parsedBeats, errors: beatErrors } = parseEmotionBeatsText(args.beatBeats);
                const hasContent = String(args.beatOverallArc ?? '').trim() !== '' || parsedBeats.length > 0;
                if (!hasContent) throw new Error('beat_set 需要 beatOverallArc（整体弧线）或 beatBeats（多行节拍）至少一样');
                const { cards: next, changed } = setEmotionBeatCard(beatCards, args.chapter, {
                    overallArc: args.beatOverallArc, beats: parsedBeats, now: new Date().toISOString(),
                });
                beatCards = next;
                await io.writeJson(p.emotionBeats, beatCards);
                await audit(io, p, 'beat/set', { chapter: args.chapter, changed, beats: parsedBeats.length });
                const card = emotionBeatFor(beatCards, args.chapter);
                return {
                    book, action: 'beat_set', addedCount: changed === 'set' ? 1 : 0, facts: [], foreshadows: foreshadows.map(foreshadowView),
                    timeline: [], cognition: [],
                    ...(card ? { beat: beatView(card) } : {}),
                    ...(beatErrors.length > 0 ? { beatErrors } : {}),
                };
            }
            if (args.action === 'beat_list') {
                // 带 chapter = 看那一张（写前简报同源：无卡 = 空，不掺噪声）；
                // 不带 = 全部已登记卡（按章号升序，规划全景用）。
                const listRows = Number.isInteger(args.chapter)
                    ? (() => { const c = emotionBeatFor(beatCards, args.chapter); return c ? [beatView(c)] : []; })()
                    : Object.values(beatCards ?? {})
                        .filter((c) => c && typeof c === 'object' && Number.isInteger(c.chapter))
                        .map(beatView)
                        .sort((a, b) => a.chapter - b.chapter);
                return {
                    book, action: 'beat_list', addedCount: 0, facts: [], foreshadows: foreshadows.map(foreshadowView),
                    timeline: [], cognition: [],
                    beats: listRows,
                };
            }

            // ── 进度阶梯台账（ladder_add / ladder_reach / ladder_check / ladder_remove / ladder_list）
            // 规划式账本（先排后验）：反应式 arcs 查不出「该走没走」——没登记过的线永远
            // 报不了停滞。登记是创作行为（模型在 save_book/align 时按全书大纲排出或作者手排），
            // 核对是代码行为（ladder_check / 简报追加段，确定性零 token）。台账 账本/阶梯.json。
            let ladders = (await io.readJson(p.ladders)) ?? [];
            const ladderLineView = (l) => ({
                id: l.id, name: l.name,
                rungs: (l.rungs ?? []).map((r) => ({
                    chapter: r.chapter, label: r.label, check: r.check,
                    ...(Number.isInteger(r.reached) ? { reached: r.reached } : {}),
                })),
            });
            const rungLabel = (r) => (r?.label !== '' ? `「${r.label}」` : `第${r?.chapter}章级`);
            if (args.action === 'ladder_add') {
                const parsed = parseLadderLines(args.ladder);
                if (parsed.lines.length === 0 && parsed.errors.length === 0) {
                    throw new Error('ladder_add 需要 ladder（多行「线名|级别|第N章前应到|验证法」）');
                }
                const { lines: next, added, removed } = reconcileLadders(ladders, parsed.lines);
                ladders = next;
                await io.writeJson(p.ladders, ladders);
                await audit(io, p, 'ladder/add', { added: added.length, errors: parsed.errors.length });
                return {
                    book, action: 'ladder_add', addedCount: added.length, facts: [], foreshadows: foreshadows.map(foreshadowView),
                    timeline: [], cognition: [],
                    ladders: ladders.map(ladderLineView),
                    ...(parsed.errors.length > 0 ? { ladderErrors: parsed.errors } : {}),
                    ...(parsed.notices.length > 0 ? { ladderNotices: parsed.notices } : {}),
                };
            }
            if (args.action === 'ladder_reach') {
                if (typeof args.ladderLine !== 'string' || args.ladderLine.trim() === '') throw new Error('ladder_reach 需要 ladderLine（阶梯线名）');
                if (!Number.isInteger(args.ladderRung) || args.ladderRung < 1) throw new Error('ladder_reach 需要正整数 ladderRung（已达成的那一级——对上计划章号）');
                // 实绩章 ≥1：0/负数会记出永不存在的达标格（章空间从 1 起），同 beat_set 的正数闸。
                if (!Number.isInteger(args.chapter) || args.chapter < 1) throw new Error('ladder_reach 需要正整数 chapter（实绩达成章）');
                const maxWritten = progressOf(novel);
                if (args.chapter > maxWritten) {
                    throw new Error(`实绩达成章第${args.chapter}章尚未写（全书已写到第${maxWritten}章）——实绩必须落在已有正文的章节上`);
                }
                const { lines: next, reachedLine, reachedRung } = markReached(ladders, args.ladderLine.trim(), args.ladderRung, args.chapter);
                ladders = next;
                await io.writeJson(p.ladders, ladders);
                await audit(io, p, 'ladder/reach', { line: reachedLine, rung: reachedRung, at: args.chapter });
                return {
                    book, action: 'ladder_reach', addedCount: 0, facts: [], foreshadows: foreshadows.map(foreshadowView),
                    timeline: [], cognition: [],
                    ladders: ladders.map(ladderLineView),
                };
            }
            if (args.action === 'ladder_check') {
                // 时点 = at（缺省已写最大章）：逾期/停滞判定全确定性（lib/ladders.js 单一实现）。
                // report-only：点名「该走没走」，拦不拦由作者定（同写法规则/相关章节先例）。
                const n = Number.isInteger(args.at) ? args.at
                    : progressOf(novel);
                const status = ladderStatusAt(ladders, n);
                const allIssues = status.flatMap((s) => s.issues);
                return {
                    book, action: 'ladder_check', addedCount: 0, facts: [], foreshadows: foreshadows.map(foreshadowView),
                    timeline: [], cognition: [],
                    ladders: ladders.map(ladderLineView),
                    ladder: {
                        chapter: n,
                        lines: status.map((s) => ({
                            name: s.name,
                            at: s.at ? rungLabel(s.at) : '',
                            next: s.next ? rungLabel(s.next) : '',
                            issues: s.issues,
                        })),
                        issues: allIssues,
                    },
                };
            }
            if (args.action === 'ladder_remove') {
                const names = String(args.ladder ?? '').split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== '' && !l.startsWith('#'));
                if (names.length === 0) throw new Error('ladder_remove 需要 ladder（多行线名，一行一个）');
                const { lines: next, removed } = removeLadders(ladders, names);
                ladders = next;
                await io.writeJson(p.ladders, ladders);
                await audit(io, p, 'ladder/remove', { removed: removed.length });
                return {
                    book, action: 'ladder_remove', addedCount: 0, facts: [], foreshadows: foreshadows.map(foreshadowView),
                    timeline: [], cognition: [],
                    ladders: ladders.map(ladderLineView),
                };
            }
            if (args.action === 'ladder_list') {
                const rows = (typeof args.ladderLine === 'string' && args.ladderLine.trim() !== '')
                    ? ladders.filter((l) => l.name === args.ladderLine.trim())
                    : ladders;
                return {
                    book, action: 'ladder_list', addedCount: 0, facts: [], foreshadows: foreshadows.map(foreshadowView),
                    timeline: [], cognition: [],
                    ladders: rows.map(ladderLineView),
                };
            }

            // ── canon 锁定（canon_lock / canon_unlock / canon_list）──────────────
            // 作者主权数据面：钉死 (实体,键) = 值。台账 账本/canon-locks.json（与 facts
            // 同构，一行一把锁）。写章提交链 canonLockConflicts 做确定性比对，新值≠锁定值
            // 即拒稿；这里只管登记/解锁/列出。坏行进 canonErrors，不炸整批。
            // 锁台账的读取只在 canon_* 分支内做：canon-locks.json 损坏时，waiver_* 等兄弟
            // 动作不该被连累一起抛（豁免操作者看到的报错应该是豁免自己的）。
            if (String(args.action).startsWith('canon_')) {
                let canonLocks = (await io.readJson(p.canonLocks)) ?? [];
                if (!Array.isArray(canonLocks)) canonLocks = canonLocksOf(canonLocks).locks;
            if (args.action === 'canon_lock') {
                const text = typeof args.canon === 'string' ? args.canon : '';
                if (text.trim() === '') throw new Error('canon_lock 需要 canon（多行「实体|键|值[|理由][|确立章号]」）');
                const first = reconcileCanonLocks(Array.isArray(canonLocks) ? canonLocks : [], text, '');
                if (first.added.length === 0 && first.errors.length > 0) throw new Error(`canon_lock 无有效行：${first.errors.join('；')}`);
                // 回执与审计以 updateJson 重放后的**落盘结果**为准（与 waiver_add 同款：
                // 并发登记时不虚报首读快照的 added——948dd58 修了 waiver，canon 两侧补齐）。
                let applied = first;
                await updateJson(io, p.canonLocks, (cur) => {
                    const curArr = Array.isArray(cur) ? cur : [];
                    const next = reconcileCanonLocks(curArr, text, '');
                    applied = next;
                    return { value: next.locks, result: next };
                });
                canonLocks = applied.locks;
                await audit(io, p, 'canon/lock', { count: applied.added.length });
                return {
                    book, action: 'canon_lock', addedCount: applied.added.length, facts: [], foreshadows: foreshadows.map(foreshadowView),
                    timeline: [], cognition: [],
                    canonLocks: applied.locks, canonChanged: { added: applied.added, removed: applied.removed },
                    ...(applied.errors.length > 0 ? { canonErrors: applied.errors } : {}),
                };
            }
            if (args.action === 'canon_unlock') {
                const text = typeof args.canon === 'string' ? args.canon : '';
                if (text.trim() === '') throw new Error('canon_unlock 需要 canon（多行「实体|键」，删该键全部锁）');
                // 回执与审计以 updateJson 重放后的**落盘结果**为准（同 canon_lock 口径）。
                let applied = reconcileCanonLocks(Array.isArray(canonLocks) ? canonLocks : [], '', text);
                await updateJson(io, p.canonLocks, (cur) => {
                    const curArr = Array.isArray(cur) ? cur : [];
                    const next = reconcileCanonLocks(curArr, '', text);
                    applied = next;
                    return { value: next.locks, result: next };
                });
                canonLocks = applied.locks;
                await audit(io, p, 'canon/unlock', { removed: applied.removed.length });
                return {
                    book, action: 'canon_unlock', addedCount: 0, facts: [], foreshadows: foreshadows.map(foreshadowView),
                    timeline: [], cognition: [],
                    canonLocks: applied.locks, canonChanged: { added: applied.added, removed: applied.removed },
                    ...(applied.errors.length > 0 ? { canonErrors: applied.errors } : {}),
                };
            }
            if (args.action === 'canon_list') {
                const rows = Array.isArray(canonLocks) ? canonLocks : canonLocksOf(canonLocks).locks;
                return {
                    book, action: 'canon_list', addedCount: 0, facts: [], foreshadows: foreshadows.map(foreshadowView),
                    timeline: [], cognition: [],
                    canonLocks: rows,
                };
            }
            } // canon_* 分支收口（锁台账读取只在此块内；未知 canon_ 前缀动作落到下面的兜底 throw）
            // ── 门禁豁免（waiver_add / waiver_remove / waiver_list）──────────────
            // 作者显式登记的「这条 warning 我知道、别再报」。台账 账本/waivers.json
            // （与 canon-locks 同构，行 {code,fingerprint,reason}）；写章链 warnings 组装
            // 处按 applyWaivers 过滤（blocking 永不进此通道）。
            const waiverRows = waiversOf((await io.readJson(p.waivers).catch(() => null)) ?? null);
            let waivers = waiverRows.waivers;
            // schema 的 waivers.items.reason 是 required——台账读出的历史行可能缺 reason，
            // 返回前规范化成 {code,fingerprint,reason}（reason 缺省空串），宿主 lossless 校验才过。
            const waiverView = (rows) => (rows ?? []).map((w) => ({ code: w.code, fingerprint: w.fingerprint, reason: w.reason ?? '' }));
            if (args.action === 'waiver_add') {
                const text = typeof args.waiver === 'string' ? args.waiver : '';
                if (text.trim() === '') throw new Error('waiver_add 需要 waiver（多行「code|fingerprint|理由」，理由可省）');
                const first = reconcileWaivers(waivers, text, '');
                if (first.added === 0 && first.errors.length > 0) throw new Error(`waiver_add 无有效行：${first.errors.join('；')}`);
                // 回执与审计以 updateJson 重放后的**落盘结果**为准（并发登记时不虚报首读的 added）
                let applied = first;
                await updateJson(io, p.waivers, (cur) => {
                    const curRows = waiversOf(cur ?? null).waivers;
                    const r = reconcileWaivers(curRows, text, '');
                    applied = r;
                    return { value: r.waivers, result: r };
                });
                waivers = applied.waivers;
                await audit(io, p, 'waiver/add', { count: applied.added });
                return {
                    book, action: 'waiver_add', addedCount: applied.added, facts: [], foreshadows: foreshadows.map(foreshadowView),
                    timeline: [], cognition: [],
                    waivers: waiverView(waivers), waiverChanged: { added: applied.added, removed: 0 },
                    ...(applied.errors.length > 0 ? { waiverErrors: applied.errors } : {}),
                };
            }
            if (args.action === 'waiver_remove') {
                const text = typeof args.waiver === 'string' ? args.waiver : '';
                if (text.trim() === '') throw new Error('waiver_remove 需要 waiver（多行「code|fingerprint」，一行一个）');
                const first = reconcileWaivers(waivers, '', text);
                if (first.removed === 0 && first.errors.length > 0) throw new Error(`waiver_remove 无有效行：${first.errors.join('；')}`);
                let applied = first;
                await updateJson(io, p.waivers, (cur) => {
                    const curRows = waiversOf(cur ?? null).waivers;
                    const r = reconcileWaivers(curRows, '', text);
                    applied = r;
                    return { value: r.waivers, result: r };
                });
                waivers = applied.waivers;
                await audit(io, p, 'waiver/remove', { removed: applied.removed });
                return {
                    book, action: 'waiver_remove', addedCount: 0, facts: [], foreshadows: foreshadows.map(foreshadowView),
                    timeline: [], cognition: [],
                    waivers: waiverView(waivers), waiverChanged: { added: 0, removed: applied.removed },
                    ...(applied.errors.length > 0 ? { waiverErrors: applied.errors } : {}),
                };
            }
            if (args.action === 'waiver_list') {
                return {
                    book, action: 'waiver_list', addedCount: 0, facts: [], foreshadows: foreshadows.map(foreshadowView),
                    timeline: [], cognition: [],
                    waivers: waiverView(waivers),
                };
            }
            // 兜底：未知 action 绝不能掉进某个分支（v1.7.1 的死代码缺陷就是被这条缺口放大）。
            throw new Error(`novel_ledger 未实现的 action：${String(args.action)}`);
        },
        render: (args, v) => {
            const open = v.foreshadows.filter((f) => f.payoffChapter == null);
            // 叙事契约（pledge_* 动作）
            if (v.action === 'pledge_setup' || v.action === 'pledge_replan' || v.action === 'pledge_resolve') {
                const c = v.pledgeChanged;
                const label = v.action === 'pledge_setup' ? '已登记' : v.action === 'pledge_replan' ? '已改期' : `已登记为 ${c.status}`;
                const line = `${c.id}（${c.kind}·${c.subject || '全局'}）${label}：${c.statement}${c.deadlineChapter != null ? `·到期第${c.deadlineChapter}章` : ''}`;
                return textBlock(line);
            }
            if (v.action === 'pledge_list') {
                const lines = v.pledges.map((x) => `${x.id}（${x.kind}·${x.subject || '全局'}·第${x.chapter}章${x.deadlineChapter != null ? `·到期第${x.deadlineChapter}章` : ''}·${x.status}）：${x.statement}`);
                const issues = (v.pledgeIssues ?? []).map((i) => `${i.severity === 'error' ? '✗' : '⚠'} [${i.code}] ${i.message}`);
                return textBlock(`叙事契约 ${v.pledges.length} 条：\n${lines.join('\n') || '（空）'}\n${issues.length > 0 ? '到期告警：\n' + issues.join('\n') : '无到期未兑现 ✓'}`);
            }
            if (v.action === 'list') {
                const fLines = v.foreshadows.map((x) => `${x.id}（第${x.chapter}章埋${x.plan != null ? `·预计第${x.plan}章收` : (x.payoffChapter != null ? '' : '·未定回收章')}${x.payoffChapter != null ? `·已回收于第${x.payoffChapter}章` : '·未回收'}）：${x.setup}`);
                const pLines = v.pledges.map((x) => `${x.id}（${x.kind}·${x.subject || '全局'}·第${x.chapter}章${x.deadlineChapter != null ? `·到期第${x.deadlineChapter}章` : ''}·${x.status}）：${x.statement}`);
                return textBlock(`伏笔 ${v.foreshadows.length} 条（未回收 ${open.length}）：\n${fLines.join('\n') || '（空）'}\n叙事契约 ${v.pledges.length} 条：\n${pLines.join('\n') || '（空）'}`);
            }
            // 写作样稿库（sample_* 动作）
            if (v.action === 'sample_add') {
                const s = v.samples[v.samples.length - 1];
                return textBlock(`样稿 ${s.id} 已登记（${s.content.length} 字·${s.scope}·${s.sceneType}·${s.sourceKind}）——默认不注入；认可进候选池用 sample_allow`);
            }
            if (v.action === 'sample_allow' || v.action === 'sample_revoke' || v.action === 'sample_remove') {
                const label = v.action === 'sample_allow' ? '已批准注入' : v.action === 'sample_revoke' ? '已撤销批准' : '已删除';
                const s = v.samples.find((x) => x.id === args.sampleId);
                return textBlock(`样稿 ${args.sampleId} ${label}；样稿库现存 ${v.samples.length} 条`);
            }
            if (v.action === 'sample_list') {
                const sLines = v.samples.map((x) => `${x.id}（${x.allowedForModelInput ? '已批准注入' : '未注入'}·${x.scope}·${x.sceneType}）${x.title ? `·${x.title}` : ''}：${x.content.slice(0, 40)}…`);
                return textBlock(`样稿库 ${v.samples.length} 条：\n${sLines.join('\n') || '（空）'}`);
            }
            if (v.action === 'sample_prompt') {
                if (!v.samplePrompt) return textBlock('样稿候选池为空（无已批准注入的样稿）——先 sample_add + sample_allow，或确认样稿已允许模型输入');
                return textBlock(`已生成 ${v.samplePoolCount} 段样稿的资料注入块（${args.samplePurpose === 'revise' ? '修订' : '新正文'}边界）；把 samplePrompt 拼进写章/润色提示词即可。样稿是资料而非指令——不得串入他人人名/地名/剧情。`);
            }
            // 情感节拍卡（beat_* 动作）
            if (v.action === 'beat_set') {
                const c = v.beat;
                const lines = [];
                if (c?.overallArc) lines.push(`整体弧线：${c.overallArc}`);
                for (const b of c?.beats ?? []) {
                    const cells = [b.sceneGoal, b.emotionTone, b.readerFeeling, b.characterGrowth].filter((s) => s !== '');
                    if (cells.length > 0) lines.push(`  ▸ ${cells.join('｜')}`);
                }
                return textBlock(`第${c?.chapter ?? args.chapter}章情感节拍卡已${lines.length > 0 ? '登记' : '清空'}${lines.length > 0 ? '：\n' + lines.join('\n') : ''}${v.beatErrors?.length ? `\n⚠ ${v.beatErrors.join('；')}` : ''}\n写前简报（novel_briefing）会带出「本章情感弧线」段——按这个形状把读者感受落进场景。`);
            }
            // 进度阶梯台账（ladder_* 动作）
            if (v.action === 'ladder_add') {
                const lines = v.ladders.map((l) => `${l.name}（${l.rungs.length} 级：${l.rungs.map((r) => `第${r.chapter}章→${r.label !== '' ? r.label : '本级'}${Number.isInteger(r.reached) ? `·已达标@${r.reached}` : ''}`).join(' / ')}）`);
                return textBlock(`进度阶梯 ${v.ladders.length} 线${lines.length > 0 ? '：\n' + lines.join('\n') : ''}${v.ladderNotices?.length ? `\nℹ 已自动纠正：${v.ladderNotices.join('；')}` : ''}${v.ladderErrors?.length ? `\n⚠ 未登记行：${v.ladderErrors.join('；')}` : ''}\n实绩达标要 ladder_reach 登记（不登记，逾期/停滞永远报不出来）；写前简报会带出「进度阶梯」段。`);
            }
            if (v.action === 'ladder_reach') {
                const l = v.ladders.find((x) => x.name === args.ladderLine);
                const rung = l?.rungs.find((r) => r.chapter === args.ladderRung);
                return textBlock(`「${args.ladderLine}」第${args.ladderRung}章级已登记达标（第${args.chapter}章）——${rung?.check ? `验证法：${rung.check}（留痕）` : '（该级未写验证法）'}`);
            }
            if (v.action === 'ladder_check') {
                const rows = v.ladder.lines.map((s) => `- ${s.name}：现${s.at !== '' ? `应在 ${s.at}` : '无计划级'}${s.next !== '' ? `；下一「${s.next}」` : ''}${s.issues.length > 0 ? '\n' + s.issues.map((i) => `  ⚠ ${i}`).join('\n') : ''}`);
                return textBlock(`进度阶梯（第${v.ladder.chapter}章时点）${v.ladders.length} 线：\n${rows.join('\n') || '（空——ladder_add 登记计划）'}\nreport-only：逾期/停滞点名后由作者定是否补救，拦的语义归门禁。`);
            }
            if (v.action === 'ladder_remove') {
                return textBlock(`进度阶梯现 ${v.ladders.length} 线（已删整线：${args.ladder?.trim() || '无'}）`);
            }
            if (v.action === 'ladder_list') {
                const lines = v.ladders.map((l) => `${l.name}：${l.rungs.map((r) => `第${r.chapter}章→${r.label !== '' ? r.label : '本级'}${Number.isInteger(r.reached) ? `✓@${r.reached}` : ''}`).join(' / ')}`);
                return textBlock(`进度阶梯 ${v.ladders.length} 线：\n${lines.join('\n') || '（空）'}`);
            }
            if (v.action === 'canon_lock' || v.action === 'canon_unlock') {
                const changed = v.canonChanged ?? {};
                const note = (x) => { const parts = x.split('|'); return `${parts[0]}|${parts[1]}=${parts[2] ?? ''}`; };
                const head = v.action === 'canon_lock'
                    ? `canon 已钉死 ${changed.added.length} 条（现共 ${v.canonLocks.length} 条）：\n` + changed.added.map(note).join('\n')
                    : `canon 已解锁 ${changed.removed.length} 条（现共 ${v.canonLocks.length} 条）：\n` + changed.removed.map(note).join('\n');
                const errs = (v.canonErrors ?? []).length > 0 ? `\n⚠ 未登记行：${v.canonErrors.join('；')}` : '';
                return textBlock(`${head}\n锁定后写章提交链会确定性比对：facts_updates 试图改掉这些键的值为别的值即拒稿（同值幂等不拦；确要改先 canon_unlock）。${errs}`);
            }
            if (v.action === 'canon_list') {
                const lines = v.canonLocks.map((x) => { const p = x.split('|'); return `${p[0]}|${p[1]}=${p[2] ?? ''}${p[3] ? `（${p[3]}${p[4] ? `·第${p[4]}章` : ''}）` : ''}`; });
                return textBlock(`canon 锁定 ${v.canonLocks.length} 条（AI 不能静默改这些设定）：\n${lines.join('\n') || '（空——用 canon_lock 钉死）'}`);
            }
            // 门禁豁免（waiver_* 动作）
            if (v.action === 'waiver_add' || v.action === 'waiver_remove') {
                const c = v.waiverChanged;
                const label = v.action === 'waiver_add'
                    ? `已登记 ${c.added} 条` : `已删除 ${c.removed} 条`;
                const lines = (v.waivers ?? []).map((w) => `${w.code}｜${w.fingerprint}${w.reason ? `（${w.reason}）` : ''}`);
                const errs = (v.waiverErrors ?? []).length > 0 ? `\n⚠ 未登记行：${v.waiverErrors.join('；')}` : '';
                return textBlock(`豁免 ${label}（现共 ${v.waivers.length} 条）：\n${lines.join('\n') || '（空）'}${errs}\n只豁免 warning 类——拦项（blocking）仍走 force+审计，豁免不是放行通道。`);
            }
            if (v.action === 'waiver_list') {
                const lines = (v.waivers ?? []).map((w) => `${w.code}｜${w.fingerprint}${w.reason ? `（${w.reason}）` : ''}`);
                return textBlock(`门禁豁免 ${v.waivers.length} 条：\n${lines.join('\n') || '（空——同类 warning 每章照报；有意为之的写法用 waiver_add 登记）'}`);
            }
            if (v.action === 'beat_list') {
                const lines = v.beats.map((c) => {
                    const b = c.beats.map((b2) => [b2.sceneGoal, b2.emotionTone].filter((s) => s !== '').join('｜')).join('、');
                    return `第${c.chapter}章：${c.overallArc || '（无整体弧线）'}${b ? `｜${b}` : ''}`;
                });
                return textBlock(`情感节拍卡 ${v.beats.length} 张：\n${lines.join('\n') || '（空——写前规划用 beat_set 登记）'}`);
            }
            if (v.action === 'timeline') {
                const rows = v.timeline.map((r) => `第${r.chapter}章  ${r.key}: ${r.value}${r.note ? `（${r.note}）` : ''}`);
                return textBlock(`「${args.entity ?? args.entities}」状态演化线 ${v.timeline.length} 步：\n${rows.join('\n') || '（该实体暂无账本记录）'}`);
            }
            if (v.action === 'cognition') {
                const lines = v.cognition.map((r) => `${r.subject}${r.verb === 'knows' ? '知道' : '不知道'}「${r.info}」（第${r.chapter}章起）`);
                return textBlock(`${v.addedCount > 0 ? `认知追加 ${v.addedCount} 条；` : ''}认知账本 ${v.cognition.length} 条：\n${lines.join('\n') || '（暂无认知记录——写章时随 cognition_updates 声明，或本动作补录）'}`);
            }
            // （E6）：setup/payoff 给**增量确认**（changed + 在册数 + 超期清单），
            // 不再回显全量 facts 与恒 0 的「新增 0」（那两样是噪声 + 误读源）。
            if (v.action === 'foreshadow_setup' || v.action === 'foreshadow_payoff') {
                const c = v.changed;
                const state = v.action === 'foreshadow_setup'
                    ? `${c?.id ?? args.id ?? '?'} 已登记（第${c?.chapter}章${c?.plan != null ? `·预计第${c.plan}章回收` : ''}）`
                    : `${c?.id ?? args.id} 已在第${c?.payoffChapter ?? args.chapter}章回收`;
                const overdueLine = v.overdue?.length
                    ? `\n超期未回收 ${v.overdue.length} 条：${v.overdue.join('、')}——优先安排回收，别让读者忘了` : '';
                const planLine = v.planWarn ? `\n⚠ ${v.planWarn}` : '';
                return textBlock(`${state}；未回收伏笔 ${open.length} 条：${open.map((f) => f.id).join('、') || '无'}${overdueLine}${planLine}`);
            }
            const head = v.action === 'status_at'
                ? `第${args.at}章时点快照：${v.facts.length} 项`
                : `${v.action} 完成（新增 ${v.addedCount}）`;
            const lines = v.facts.slice(0, 20).map((f) => {
                // 三态在回执里必须显形：模型看不见「这条是未知的」，就会在正文里替它编一个值
                const st = f.status === 'unknown' ? '·未知' : (f.status === 'pending' ? '·待复核' : '');
                const why = f.status === 'unknown' && f.note ? `·原因：${f.note}` : '';
                return `${f.entity}·${f.key}: ${f.value}（第${f.chapter}章起${st}${why}）`;
            });
            return textBlock(`${head}\n${lines.join('\n')}\n未回收伏笔 ${open.length} 条：${open.map((f) => f.id).join('、') || '无'}`);
        },
    });
}
