// lib/tools/project-tool.js — novel_project（书目生命周期、阶段状态机、对账修复、一致性校验、承诺书）。
// 从 project-tools.js 按工具拆出；schema 与描述原样保留。

import { defineTool } from './define-tool.js';
import {
    defaultNovel, pathsFor, chapterRelPath, containedBookPath, newBookId, DEFAULT_VERSION_KEEP,
    PLATFORM_IDS, parsePlatform, platformOf, platformNote,
    parseCharsSpec, charLimitsOf, charLimitsNote, charLimitsView,
} from '../store.js';
import { assertBookName, createFsio, isVersionConflict, sessionCwd, updateJson } from '../fsio.js';
import { scanChapterFiles } from '../repair-scan.js';
import { audit, requireBook, textBlock } from './common.js';
import { phaseBoard, renderPhaseBoard, phaseLabel } from '../phases.js';
import { loadPhaseFacts } from '../phase-io.js';
import { breakerDigest } from '../circuit-breaker.js';
import { setStageGate, enterPhaseGate, applyPromiseTemplate } from '../project-gates.js';
import { defaultWritingRulesSeed } from '../writing-rules.js';
import { validateContinuity, fullscanThreads } from '../continuity.js';
import { loadContinuityInputs } from '../continuity-io.js';
import { readChapterTexts } from '../chapter-io.js';
import { parsePromiseTerms, promiseDriftSeries, parseSignatureActions } from '../promise-terms.js';
import { parsePromiseClauses, promiseClauseStates } from '../promise-state.js';
import { xrayDrift, signatureActionCurve } from '../xray.js';
import { diagnoseGoldfinger } from '../goldfinger.js';
import { seedGuardrails } from './guardrail.js';
import {
    appendRevision, getRevision, revisionViews,
} from '../promise-revisions.js';
import { createBackup, listBackups, restoreBackup } from '../backup-io.js';
import { listTrash, restoreTrash, purgeTrash } from '../trash-io.js';
import { anchorDiff, renderAnchorDiffSummary } from '../anchor-diff.js';
import { hasControlChars, stripControlChars, numericNullFields, ghostProposals,
    indexMissingChapters, styleBaselineLag, ledgerStructuralIssues } from '../health.js';
// 派生检索索引（书/.novel/index.db）的对账修复：索引落盘 io 收口在 index-store.js
import { pruneGhostIndex, readIndexedChapters } from '../index-store.js';
import { addPreference, removePreference } from '../preferences.js';
import { readKnobs, platformOptions } from '../knobs.js';
import { loglineCoverage, loglineUpdateReaction } from '../logline-align.js';
import { planRollback, rollbackJournalRow, verifySnapshotIntegrity, cancelRollbackGuard, rollbackJournalOf,
    latestCancellableRollback,
    markRowsArchivedAbove, markForeshadowsArchivedAbove, unmarkRowsArchived, unmarkForeshadows, progressOf } from '../rollback-tx.js';
import {
    selectPromiseChapters, PROMISE_REVIEW_SYSTEM,
    buildPromiseReviewPrompt, parsePromiseReview, promiseItemsFromMarkdown,
} from '../reader-promises.js';

/** 阶段看板行 → 输出 schema 形状（去掉 report 对象，展平成计数）。 */
function boardRow(b) {
    return {
        phase: b.phase, label: b.label, order: b.order, status: b.status,
        current: b.current, entryOk: b.entryOk, missing: b.missing,
        ...(b.report === null || b.report === undefined
            ? {}
            : { errorCount: b.report.errorCount, warningCount: b.report.warningCount }),
    };
}

// ── 回退的旧线账本行打标 / 摘标（io 收口；打标判据在 lib/rollback-tx.js 纯函数）──────
// 六本按章记账的账本都要标：facts / foreshadows / cognition / relations / arcs / pledges。
// 新增一种按章记账的账本时这里**必须**跟着加——否则新账本的旧线行会继续参与新线判定
// （漏标 = 时点推演吃旧线值，正是这次修的病）。updateJson 冲突重放，tagged/changed 为 0
// 时不写盘（幂等，重跑只补差额）；失败向上抛——回退在落标前中止，状态干净。
const ARCHIVE_LEDGER_KEYS = ['facts', 'foreshadows', 'cognition', 'relations', 'arcs', 'pledges'];

async function markLedgerArchived(io, p, key, above, txId) {
    const out = await updateJson(io, p[key], (cur) => {
        const rows = Array.isArray(cur) ? cur : [];
        const marked = key === 'foreshadows'
            ? markForeshadowsArchivedAbove(rows, above, txId)
            : markRowsArchivedAbove(rows, above, txId);
        // 伏笔「埋设在线、回收在旧线」只算 unpayoffed（tagged=0）——这也是账本变更，必须写盘。
        const touched = marked.tagged + (marked.unpayoffed ?? 0);
        return touched > 0 ? { value: marked.rows, result: marked } : undefined;
    });
    return { tagged: out.result?.tagged ?? 0, unpayoffed: out.result?.unpayoffed ?? 0 };
}

async function unmarkLedgerArchived(io, p, key, txId) {
    const out = await updateJson(io, p[key], (cur) => {
        const rows = Array.isArray(cur) ? cur : [];
        const cleared = key === 'foreshadows'
            ? unmarkForeshadows(rows, txId)
            : unmarkRowsArchived(rows, txId);
        return cleared.changed > 0 ? { value: cleared.rows, result: cleared } : undefined;
    });
    return { changed: out.result?.changed ?? 0 };
}

export function defineProjectTool(ctx, config, { engine } = {}) {
    return defineTool({
        name: 'novel_project',
        description: '小说工程管理：init 创建本地工程，status 看概况，repair 对账，check 跑一致性校验；promise 读/写故事承诺书，promise_template 零 token 生成题材清单，promise_review 复用 annotate 做带原文证据的兑现复核（仅建议）；preference 管理用户明确确认的本书偏好，platform/chars 管理投放平台与字数口径。书 = 工作区内的一个目录；正文/大纲/人物/设定/账本目录随首次写入自动创建。',
        parameters: {
            action: { type: 'string', required: true, enum: ['init', 'status', 'phase', 'set_stage', 'repair', 'check', 'promise', 'promise_template', 'promise_review', 'promise_revisions', 'promise_restore', 'guardrail_seed', 'preference', 'platform', 'chars', 'logline_update', 'synopsis_update', 'rollback', 'rollback_cancel', 'backup', 'backups', 'backup_restore', 'trash', 'trash_restore', 'trash_purge'], description: 'init 创建新书；status 查看概况；phase 九阶段状态机；set_stage 纠正阶段；repair 对账；check 一致性；promise 读/写故事承诺书（自由行文；「## 读者承诺清单」段的每条「- 条目」或「- id｜label：promise」都会派生成结构化清单，「## 可核验条款」段的管道行式「要素|关键词,关键词|每章最低命中」才进机判条款；每次覆写前旧版自动进修订历史）；promise_template 按题材生成本地承诺清单；promise_review 用 annotate 复核最近三章的兑现情况（仅建议）；promise_revisions 看承诺书修订历史（有哪些旧版）；promise_restore 把某版旧全文写回（改错了回到上一版）；guardrail_seed 自动派生护栏（进度阶梯/可核验条款/弧线基线，从大纲·世界书·人物卡派生，只补缺不覆盖，作者删改即权威）；preference 本书长期作者偏好；platform 投放平台；chars 每章字数区间；logline_update 改一句话立意（advisory 报告下游细纲对齐）；synopsis_update 改 5 句摘要（logline 放大，advisory 同档）；rollback 非破坏性回退——把 to+1 章及以后归档成旧线（正文版本文件与账本行**全保留不删**，写章链的「当前值」上界随回退点收到 to；先双快照+hash 回读验证再落标，可 rollback_cancel 撤销）；rollback_cancel 从最近一次回退的快照撤销归档；backup 创建书稿状态快照（novel.json + 大纲/人物/设定/账本；正文版本化永不覆盖不备份）；backups 列快照；backup_restore 从快照恢复（先自动再快照一份 pre-restore）；trash 列回收站（被删的世界书条目/场景契约/术语/整书软删的 novel.json）；trash_restore 恢复某条；trash_purge 清空（或按 backupId 清一条）。' },
            to: { type: 'integer', description: 'rollback 必填：回退到哪一章（含）——to+1 章及以后归档为旧线。必须 < 已写最大章。' },
            execute: { type: 'boolean', description: 'rollback：缺省/false=只出**回退计划与简报**（dryRun，不落标——影响面先给作者看）；true=真正执行（双快照 + hash 回读验证 + 落标归档 + 事务日志行）。' },
            rollbackNote: { type: 'string', description: 'rollback：本次回退的一句理由（进事务日志行，审计可查为什么回到第 to 章）。可省。' },
            platform: { type: 'string', description: 'init / platform：本书投放平台，qidian（起点）/ fanqie（番茄）/ jjwxc（晋江）/ qimao（七猫）/ feilu（飞卢）；platform 不传＝读当前值，传空串＝清除（回到本插件默认字数口径）。缺省不设平台＝行为与旧版完全一致。' },
            chars: { type: 'string', description: 'init / chars：**用户给这本书定的每章字数区间**，写成「下限-上限」（如 "2500-3500"，也接受 ~ / – / 、/ 空格 分隔）。不传＝读当前值；传空串＝清除自定义（回落到平台口径或插件配置）。设了它，写章门禁/简报/细纲/提案/润色/审计全按这个区间判。' },
            force: { type: 'boolean', description: 'phase：强行进入；promise_template：覆盖已有故事承诺书。' },
            book: { type: 'string', required: true, description: '书目名（工作区内的目录名，如「示例书」）。' },
            title: { type: 'string', description: 'init：书名（默认与 book 相同）。' },
            genre: { type: 'string', description: 'init / promise_template：题材，如 玄幻/悬疑/都市；模板缺省用本书题材。' },
            logline: { type: 'string', description: 'init：一句话故事（立意层，之后每次写章都会随上下文包出现）。' },
            synopsis: { type: 'string', description: 'init / synopsis_update：5 句摘要（主角/目标/阻碍/代价/结局 各一句），logline 的放大。写前简报「全书方向」段据此注入。传空串＝清除。' },
            stage: { type: 'string', description: 'phase/set_stage：目标阶段。九阶段 topic/setting/character/outline/volume/chapter/writing/revision/done；兼容旧名 planning/outline/drafting/revising/done。phase 不给则返回看板。' },
            promise: { type: 'string', description: 'promise：故事承诺书 Markdown 正文（写就存、省略则读）。写清「本书向读者承诺什么」——爽点类型、感情线走向、绝不做的事。**已兑现的条目在前面加 `[x]`**（或行尾写「（已兑现）」）——插件会把它从写前简报的硬注入里撤下（完成的承诺不再约束新章）；带期限的条目（「N 章之内…」）期限过了还没打勾，会在简报里被点名：要么打勾，要么它就是欠账。' },
            preference: { type: 'string', description: 'preference：要长期记住的一条本书创作偏好；必须同时 confirmed:true。省略则读取，不从正文或修改历史自动推断。' },
            preferenceId: { type: 'string', description: 'preference：要删除的偏好 id；必须同时 confirmed:true。' },
            confirmed: { type: 'boolean', description: 'preference：用户已明确要求长期记住/删除本条偏好时才为 true。' },
            from: { type: 'integer', description: 'promise_review：起始章号；from/to 都省略时取最近三章。' },
            to: { type: 'integer', description: 'promise_review：结束章号；单次最多五章、30000 字。' },
            v: { type: 'integer', description: 'promise_restore：要回退到的旧版本号（见 promise_revisions 列出的 v）。' },
            backupId: { type: 'string', description: 'backup_restore：要恢复的快照 id（见 backups 列表）；trash_restore / trash_purge：回收站条目 id（trash_purge 省略 = 清空全部）。' },
            keep: { type: 'integer', description: 'backup：保留最近几份快照（缺省 5；超出部分在宿主支持 deleteFile 时清理）。' },
            tag: { type: 'string', description: 'backup：给快照打一个短标记（进索引/列表，便于辨认，可省）。' },
            fullscan: { type: 'boolean', description: 'check：true=额外跑**全书深扫**（v1.4.0 主线2）——关系线停走 / 弧线停走 / hard 质量债未结 / 无 plan 伏笔，跨台账的线程自洽，纯本地零 token。改稿与收尾前建议开。' },
            xrayKeywords: { type: 'string', description: 'check fullscan：横向体检（xray）用的题材词表（逗号分隔，如「掌柜,账房,算账,银两」）。缺省用承诺书「可核验条款」的关键词；没条款又没给词则 xray 整段省略（旧书零回归）。用来点名「温水式换味」——哪些 20 章段密度偏离基线 ≥2 倍。' },
            signatureAction: { type: 'string', description: 'check fullscan：招牌动作密度曲线用的动作名/词表（如「开火」或「开火,射击,枪响」逗号分隔多个词）。缺省读承诺书「## 招牌动作」段的第一行；没声明则整段省略。量「本书招牌动作的密度衰减」——越写越窄的盲区（招牌动作密度滑到近零＝词没换、心死了）。' },
        },
        output: {
            schema: {
                type: 'object',
                additionalProperties: false,
                properties: {
                    book: { type: 'string', required: true },
                    action: { type: 'string', required: true },
                    fullscan: { type: 'object', additionalProperties: false, properties: {
                        ok: { type: 'boolean', required: true },
                        errors: { type: 'integer', required: true },
                        warnings: { type: 'integer', required: true },
                        issues: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
                            severity: { type: 'string', required: true },
                            code: { type: 'string', required: true },
                            where: { type: 'string', required: true },
                            message: { type: 'string', required: true },
                        } } },
                        // logline 放大校验（全书 advisory，只读不落债）：一句话立意的锚点
                        // 在逐章细纲里的落点；零落点的章点名。抽不到锚点时整段省略。
                        loglineAlignment: { type: 'object', additionalProperties: false, properties: {
                            applicable: { type: 'boolean', required: true },
                            anchors: { type: 'array', required: true, items: { type: 'string' } },
                            drifted: { type: 'array', required: true, items: { type: 'integer' } },
                            note: { type: 'string', required: true },
                        } },
                        // 批次漂移读数（只读，不落债——债在 commit 批界落；无条款省略该键）：
                        // 承诺书「可核验条款」的 10 章批覆盖率时间线 + 漂移判定（起步强、收尾塌）。
                        promiseDrift: { type: 'object', additionalProperties: false, properties: {
                            baseline: { type: 'number', required: true },
                            floor: { type: 'number', required: true },
                            drifted: { type: 'boolean', required: true },
                            series: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
                                from: { type: 'integer', required: true },
                                to: { type: 'integer', required: true },
                                rate: { type: 'number', required: true },
                            } } },
                        } },
                        // #3 横向体检（xray）：20 章一段的题材词密度时间线 + 偏离基线 ≥2 倍的可疑段。
                        // 无词表（没可核验条款且没显式给词）时省略该键（available:false，旧书零回归）。
                        xray: { type: 'object', additionalProperties: false, properties: {
                            baseline: { type: 'number', required: true },
                            segmentSize: { type: 'integer', required: true },
                            segments: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
                                from: { type: 'integer', required: true },
                                to: { type: 'integer', required: true },
                                density: { type: 'number', required: true },
                            } } },
                            drifted: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
                                from: { type: 'integer', required: true },
                                to: { type: 'integer', required: true },
                                density: { type: 'number', required: true },
                                baseline: { type: 'number', required: true },
                                ratio: { type: 'number' },
                                direction: { type: 'string', required: true },
                            } } },
                        } },
                        // 招牌动作密度曲线（密度衰减盲区）：承诺书「## 招牌动作」
                        // 段声明的本书招牌动作，逐段密度 + 低于下限/近零点名（越写越窄的机器信号）。
                        // 没声明招牌动作段 → available:false，整段省略（旧书零回归）。
                        signatureAction: { type: 'object', additionalProperties: false, properties: {
                            available: { type: 'boolean', required: true },
                            baseline: { type: 'number', required: true },
                            minDensity: { type: 'number' },
                            segments: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
                                from: { type: 'integer', required: true },
                                to: { type: 'integer', required: true },
                                density: { type: 'number', required: true },
                            } } },
                            belowFloor: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
                                from: { type: 'integer', required: true },
                                to: { type: 'integer', required: true },
                                density: { type: 'number', required: true },
                                minDensity: { type: 'number', required: true },
                            } } },
                            collapsed: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
                                from: { type: 'integer', required: true },
                                to: { type: 'integer', required: true },
                                density: { type: 'number', required: true },
                                baseline: { type: 'number', required: true },
                            } } },
                        } },
                    } },
                    // 派生面漂移（check 默认就跑，纯本地只报不修）：派生面（检索索引/风格基线）
                    // 与权威源（章节索引/账本）对不上时的缺口清单 + 账本脏行。修走 repair/build。
                    drift: { type: 'object', additionalProperties: false, properties: {
                        indexMissing: { type: 'array', required: true, items: { type: 'integer' } },
                        baselineLag: { type: 'integer', required: true },
                        ledgerIssues: { type: 'integer', required: true },
                        ok: { type: 'boolean', required: true },
                    } },
                    title: { type: 'string' },
                    genre: { type: 'string' },
                    stage: { type: 'string' },
                    next: { type: 'string' },
                    forced: { type: 'boolean' },
                    // P1/P4：logline_update / synopsis_update 回执
                    logline: { type: 'string' },
                    synopsis: { type: 'string' },
                    loglineDrift: { type: 'array', items: { type: 'integer' } },
                    phases: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
                        phase: { type: 'string', required: true }, label: { type: 'string', required: true },
                        order: { type: 'integer', required: true }, status: { type: 'string', required: true },
                        current: { type: 'boolean', required: true }, entryOk: { type: 'boolean', required: true },
                        missing: { type: 'array', items: { type: 'string' }, required: true },
                        errorCount: { type: 'integer' }, warningCount: { type: 'integer' },
                    } } },
                    breaker: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
                        chapter: { type: 'integer', required: true }, count: { type: 'integer', required: true },
                    } } },
                    chapters: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
                        chapter: { type: 'integer', required: true }, title: { type: 'string', required: true },
                        latest: { type: 'integer', required: true }, chars: { type: 'integer', required: true },
                        summary: { type: 'string' },
                    } } },
                    openForeshadows: { type: 'integer' },
                    factCount: { type: 'integer' },
                    approvedChapters: { type: 'integer' },
                    approvedVia: { type: 'object', additionalProperties: false, properties: {
                        tool: { type: 'integer', required: true }, panel: { type: 'integer', required: true },
                    } },
                    missing: { type: 'array', items: { type: 'string' } },
                    orphanFiles: { type: 'array', items: { type: 'string' } },
                    droppedApprovals: { type: 'integer' },
                    // repair 体检（方向2/3）：路径卫生 / 幽灵提案 / 数值 null 残留 / 派生索引陈旧
                    pathIssues: { type: 'array', items: { type: 'string' } },
                    missingProposals: { type: 'array', items: { type: 'string' } },
                    orphanProposals: { type: 'array', items: { type: 'string' } },
                    stateIssues: { type: 'array', items: { type: 'string' } },
                    indexGhostChapters: { type: 'array', items: { type: 'integer' } },
                    indexRemoved: { type: 'integer' },
                    indexNote: { type: 'string' },
                    promise: { type: 'string' },
                    hasPromise: { type: 'boolean' },
                    // 承诺条目状态机（0.21.x，lib/promise-state.js）：fulfilled=已兑现（作者标记
                    // [x]，会从写前简报的硬注入里撤下）｜overdue=带期限且期限已过未标记｜
                    // pending=待兑现。状态可见，模型才知道该不该给条目打勾。
                    promiseStates: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
                        text: { type: 'string', required: true },
                        heading: { type: 'string' },
                        status: { type: 'string', required: true },
                        deadline: { type: 'integer' },
                    } } },
                    // 锚点改写留痕（promise 写分支 major 才带）：承诺书是门禁参照物，
                    // 方向性换血时回执与 audit（promise/save 的 anchorMajor/anchorNote）点名。
                    anchorDiff: { type: 'object', additionalProperties: false, properties: {
                        major: { type: 'boolean', required: true },
                        charDelta: { type: 'number', required: true },
                        jaccard: { type: 'number', required: true },
                        volumes: { type: 'object', additionalProperties: false, properties: {
                            kept: { type: 'integer', required: true },
                            removed: { type: 'integer', required: true },
                            added: { type: 'integer', required: true },
                        } },
                        genreTerms: { type: 'object', additionalProperties: false, properties: {
                            lost: { type: 'array', items: { type: 'string' }, required: true },
                            gained: { type: 'array', items: { type: 'string' }, required: true },
                        } },
                        selfDeclared: { type: 'boolean', required: true },
                    } },
                    // #5 金手指形态诊断（promise 写入点顺带出；非 green 才带该键）：
                    // 承诺书刚写完＝诊断源刚齐，「升级触发×可计数机制」共现的风险档当场可见。
                    goldfinger: { type: 'object', additionalProperties: false, properties: {
                        risk: { type: 'string', required: true },
                        countHits: { type: 'integer', required: true },
                        growthHits: { type: 'integer', required: true },
                        nonNumericLadderLines: { type: 'integer', required: true },
                    } },
                    note: { type: 'string' },
                    promiseTemplate: { type: 'object', additionalProperties: false, properties: {
                        genre: { type: 'string', required: true }, label: { type: 'string', required: true },
                        items: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
                            id: { type: 'string', required: true }, label: { type: 'string', required: true }, promise: { type: 'string', required: true },
                        } } },
                    } },
                    promiseReview: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
                        id: { type: 'string', required: true }, label: { type: 'string', required: true }, status: { type: 'string', required: true },
                        chapter: { type: 'integer' }, quote: { type: 'string', required: true }, advice: { type: 'string', required: true },
                    } } },
                    reviewedChapters: { type: 'array', items: { type: 'integer' } },
                    advisory: { type: 'boolean' },
                    // 承诺书修订历史（#4）：promise 覆写 / promise_revisions / promise_restore 都带——
                    // 紧凑视图（不带全文），v = 本次新快照的版号（覆写/回退时）或回退目标版号。
                    v: { type: 'integer' },
                    promiseRevision: { type: 'object', additionalProperties: false, properties: {
                        v: { type: 'integer' },
                        revisions: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
                            v: { type: 'integer', required: true },
                            at: { type: 'string' },
                            chars: { type: 'integer' },
                            source: { type: 'string' },
                            note: { type: 'string' },
                        } } },
                    } },
                    // 护栏自动派生（#1）：guardrail_seed 回执——派生了哪些面、新增项、说明。
                    guardrailSeed: { type: 'object', additionalProperties: false, properties: {
                        seeded: { type: 'object', additionalProperties: false, properties: {
                            ladders: { type: 'boolean', required: true },
                            arcs: { type: 'boolean', required: true },
                            terms: { type: 'boolean', required: true },
                        } },
                        added: { type: 'object', additionalProperties: false, properties: {
                            ladders: { type: 'array', items: { type: 'string' } },
                            arcs: { type: 'array', items: { type: 'string' } },
                            terms: { type: 'array', items: { type: 'string' } },
                        } },
                        notes: { type: 'array', items: { type: 'string' } },
                        // 金手指形态诊断：升级触发×可计数机制共现 → 正文自动收敛成记账的风险档。
                        goldfinger: { type: 'object', additionalProperties: false, properties: {
                            risk: { type: 'string', required: true },
                            countHits: { type: 'integer', required: true },
                            growthHits: { type: 'integer', required: true },
                            nonNumericLadderLines: { type: 'integer', required: true },
                        } },
                    } },
                    // 平台落库（T1）：不设置时省略该字段（而不是给 null），schema 只声明 string。
                    platform: { type: 'string' },
                    // 字数口径（自定义 > 平台 > 插件默认）：charLimits 只在设了自定义时出现；
                    // charMin/charMax/charSource 三件套恒在——回执必须说清「按哪个数、为什么」。
                    charLimits: { type: 'string' },
                    charMin: { type: 'integer' },
                    charMax: { type: 'integer' },
                    charSource: { type: 'string' },
                    charNote: { type: 'string' },
                    // 回退事务（lib/rollback-tx.js）：rollback 回执恒带 to/rollbackPlan/brief；
                    // execute=false（缺省）= dryRun 只出计划；execute=true 时带 executed=true + 执行 next。
                    // rollback_cancel 回执带 canceled（true=已撤销 / false=无可撤销记录，两者 next 不同）。
                    to: { type: 'integer' },
                    execute: { type: 'boolean' },
                    executed: { type: 'boolean' },
                    canceled: { type: 'boolean' },
                    markedLedgers: { type: 'object', additionalProperties: false, properties: {
                        facts: { type: 'integer' }, foreshadows: { type: 'integer' }, cognition: { type: 'integer' },
                        relations: { type: 'integer' }, arcs: { type: 'integer' }, pledges: { type: 'integer' },
                    } },
                    unmarkedLedgers: { type: 'object', additionalProperties: false, properties: {
                        facts: { type: 'integer' }, foreshadows: { type: 'integer' }, cognition: { type: 'integer' },
                        relations: { type: 'integer' }, arcs: { type: 'integer' }, pledges: { type: 'integer' },
                    } },
                    rollbackPlan: { type: 'object', additionalProperties: false, properties: {
                        archived: { type: 'array', required: true, items: { type: 'integer' } },
                        staleLines: { type: 'object', additionalProperties: false, properties: {
                            facts: { type: 'integer', required: true },
                            foreshadows: { type: 'integer', required: true },
                            total: { type: 'integer', required: true },
                        } },
                        openForeshadows: { type: 'array', required: true, items: { type: 'string' } },
                        resumeAt: { type: 'integer', required: true },
                        validAtCount: { type: 'integer', required: true },
                    } },
                    brief: { type: 'array', items: { type: 'string' } },
                    // 旋钮家底表（status 回执）：每个可控旋钮 + 当前值 + 是否缺省 + 何时该动 + 在哪改。
                    // 单一事实源 lib/knobs.js——「设置藏起来 = 没设」，status 是查设置的第一站。
                    knobs: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
                        key: { type: 'string', required: true },
                        scope: { type: 'string', required: true },
                        group: { type: 'string' },
                        label: { type: 'string', required: true },
                        hint: { type: 'string', required: true },
                        where: { type: 'string', required: true },
                        // 面板控件类型（host 旋钮）：knobs.js 单一事实源下发给 status 回执
                        type: { type: 'string' },
                        options: { type: 'array', items: { type: 'string' } },
                        min: { type: 'number' },
                        max: { type: 'number' },
                        // 多态当前值：host 旋钮是 boolean / number（窗口·预算）/ string（档位），
                        // book 旋钮是 string——用 oneOf（宿主校验器不收 type 数组）
                        current: { oneOf: [{ type: 'string' }, { type: 'boolean' }, { type: 'number' }] },
                        atDefault: { type: 'boolean' },
                        hasValue: { type: 'boolean' },
                        known: { type: 'boolean' },
                        source: { type: 'string' },
                        effective: { type: 'string' },
                    } } },
                    // 平台可选项清单（设置页「投放平台」格用）
                    platformOptions: { type: 'array', items: { type: 'string' } },
                    // 书稿路径（0.21.x）：工作区相对路径。模型此前靠 find/glob 猜路径
                    // （真机实测：glob 两次才定位到细纲、bash find 列出整棵树才读齐设定）——
                    // 回执直接给路径，省掉的是「找文件」那一整轮。
                    paths: { type: 'object', additionalProperties: false, properties: {
                        root: { type: 'string', required: true },
                        bookOutline: { type: 'string' },
                        chapters: { type: 'string' },
                        outlineDir: { type: 'string' },
                        castDir: { type: 'string' },
                        settingsDir: { type: 'string' },
                        ledgerDir: { type: 'string' },
                    } },
                    // 写法规则种子：init 落空书默认台账时为 true（有台账不覆盖 → 缺省省略）
                    seededRules: { type: 'boolean' },
                    preferences: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
                        id: { type: 'string', required: true }, text: { type: 'string', required: true },
                        confirmedBy: { type: 'string', required: true }, createdAt: { type: 'string', required: true }, updatedAt: { type: 'string', required: true },
                    } } },
                    preferenceCount: { type: 'integer' },
                    continuity: { type: 'object', additionalProperties: false, properties: {
                        ok: { type: 'boolean', required: true },
                        errors: { type: 'integer', required: true },
                        warnings: { type: 'integer', required: true },
                        issues: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
                            severity: { type: 'string', required: true },
                            code: { type: 'string', required: true },
                            where: { type: 'string', required: true },
                            message: { type: 'string', required: true },
                        } } },
                    } },
                    // 书稿快照（backup / backups / backup_restore）
                    backup: { type: 'object', additionalProperties: false, properties: {
                        id: { type: 'string', required: true },
                        at: { type: 'string', required: true },
                        reason: { type: 'string', required: true },
                        tag: { type: 'string' },
                        fileCount: { type: 'integer', required: true },
                        chars: { type: 'integer', required: true },
                        pruned: { type: 'integer' },
                        restored: { type: 'integer' },
                        skipped: { type: 'array', items: { type: 'string' } },
                        preBackupId: { type: 'string' },
                    } },
                    backups: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
                        id: { type: 'string', required: true },
                        at: { type: 'string', required: true },
                        reason: { type: 'string', required: true },
                        tag: { type: 'string' },
                        fileCount: { type: 'integer', required: true },
                        chars: { type: 'integer', required: true },
                    } } },
                    // 回收站（trash / trash_restore / trash_purge）
                    trash: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
                        id: { type: 'string', required: true },
                        at: { type: 'string', required: true },
                        kind: { type: 'string', required: true },
                        label: { type: 'string', required: true },
                    } } },
                    trashRestore: { type: 'object', additionalProperties: false, properties: {
                        id: { type: 'string', required: true },
                        kind: { type: 'string', required: true },
                        restored: { type: 'boolean', required: true },
                        note: { type: 'string', required: true },
                    } },
                    trashPurged: { type: 'object', additionalProperties: false, properties: {
                        removed: { type: 'integer', required: true },
                        kept: { type: 'integer', required: true },
                        note: { type: 'string' },
                    } },
                },
            },
        },
        isConcurrencySafe: () => false,
        async execute(args, exec) {
            const book = assertBookName(args.book);
            const io = createFsio(ctx, exec, sessionCwd(exec));
            const p = pathsFor(book);

            // ── 回收站（不依赖 requireBook：整书软删后 novel.json 为空串，也要能列出/恢复）──
            if (args.action === 'trash') {
                return { book, action: 'trash', trash: await listTrash(io, p), backups: await listBackups(io, p) };
            }
            if (args.action === 'trash_restore') {
                if (typeof args.backupId !== 'string' || args.backupId.trim() === '') {
                    throw new Error('trash_restore 需要 backupId（回收站条目 id，见 action=trash 列表）');
                }
                const restored = await restoreTrash(io, p, args.backupId.trim());
                try { await audit(io, p, 'trash/restore', { id: restored.id, kind: restored.kind, restored: restored.restored }); } catch { /* 整书软删时审计可写可不写 */ }
                return { book, action: 'trash_restore', trashRestore: restored };
            }
            if (args.action === 'trash_purge') {
                const purged = await purgeTrash(io, p, typeof args.backupId === 'string' && args.backupId.trim() !== '' ? args.backupId.trim() : undefined);
                return { book, action: 'trash_purge', trashPurged: purged };
            }

            // ── 书稿状态快照（可变状态文件；正文版本化永不覆盖不备份）──
            if (args.action === 'backup') {
                await requireBook(io, book);
                const created = await createBackup(io, p, {
                    reason: typeof args.tag === 'string' && args.tag.trim() !== '' ? `manual:${args.tag.trim()}` : 'manual',
                    tag: typeof args.tag === 'string' ? args.tag.trim() : '',
                    ...(Number.isInteger(args.keep) && args.keep >= 1 ? { keep: args.keep } : {}),
                });
                await audit(io, p, 'backup/create', { id: created.id, fileCount: created.fileCount, tag: created.tag });
                return { book, action: 'backup', backup: created };
            }
            if (args.action === 'backups') {
                await requireBook(io, book);
                return { book, action: 'backups', backups: await listBackups(io, p), next: '恢复：novel_project action=backup_restore backupId=<id>' };
            }
            if (args.action === 'backup_restore') {
                await requireBook(io, book);
                if (typeof args.backupId !== 'string' || args.backupId.trim() === '') {
                    throw new Error('backup_restore 需要 backupId（见 novel_project action=backups 列表）');
                }
                const res = await restoreBackup(io, p, args.backupId.trim());
                await audit(io, p, 'backup/restore', { id: args.backupId.trim(), restored: res.restored });
                return {
                    book, action: 'backup_restore',
                    backup: {
                        id: args.backupId.trim(), at: '', reason: 'restore', fileCount: res.files.length, chars: 0,
                        restored: res.restored,
                        ...(res.skipped.length > 0 ? { skipped: res.skipped } : {}),
                        ...(res.preBackupId !== null ? { preBackupId: res.preBackupId } : {}),
                    },
                };
            }

            if (args.action === 'init') {
                // 软删除残留（面板 DELETE 把 novel.json 写成空串留审计）不算「已存在」：
                // 重建同名书是用户的明确意图——novel.json 重建（replace），旧章文件留在
                // 原地，跑 novel_project repair 可把它们对账成孤儿清单。此前空串会撞
                // 「不是合法 JSON（可能被手工改坏）」的误导报错（修复 2026-10-28）。
                const existingText = await io.readText(p.meta);
                let softDeleted = false;
                if (existingText !== null) {
                    if (existingText.trim() === '') {
                        softDeleted = true;
                    } else {
                        try { JSON.parse(existingText); } catch (error) {
                            throw new Error(`${p.meta} 不是合法 JSON（可能被手工改坏）：${error.message}`);
                        }
                        throw new Error(`书目已存在：「${book}」。换一个书名，或直接 status 查看。`);
                    }
                }
                // 平台在 init 时若给了就一并落库；不设＝与旧版完全一致（字数口径按插件配置）。
                const initPlatform = args.platform === undefined ? '' : parsePlatform(args.platform);
                if (initPlatform === null) {
                    throw new Error(`不认识的平台：「${args.platform}」。可选 ${PLATFORM_IDS.join(' / ')}。`);
                }
                // 用户给的每章字数区间（开书时收集，落库成事实）：给了就在**第一次写盘**里带上，
                // 免得出现「书已建好、区间还没落地」的窗口（那期间写的章按默认口径放行）。
                const initChars = parseCharsSpec(args.chars);
                if (!initChars.ok) throw new Error(`每章字数区间不合法：${initChars.error}`);
                const novel = defaultNovel({
                    title: args.title ?? book,
                    genre: args.genre ?? '未分类',
                    logline: args.logline ?? '',
                    // synopsis 参数在 init 的描述里承诺了「init / synopsis_update」，此前只在
                    // synopsis_update 分支被读——开书时传 5 句摘要会被静默丢弃。落盘口径与
                    // synopsis_update 一致：trim 后空串存空串（defaultNovel 缺省值）。
                    synopsis: typeof args.synopsis === 'string' ? args.synopsis.trim() : '',
                    session: io.sessionId,
                    platform: initPlatform,
                    charLimits: initChars.limits ?? null,
                });
                await io.writeJson(p.meta, novel, softDeleted ? 'replace' : 'create');
                // 写法规则种子（2026-12-04 钦定「之后所有书都适用」的落实）：新书 init 自带
                // 默认纪律台账（同义反复/格言宣告/近义词错配 forbidden + AI 腔套话 risk，
                // writing-rules.js 单一实现）——⑭ 维（提交链门禁）对新书即生效。
                // 已有台账（重建同名书 / 手工登记过）绝不覆盖：种子只补空书。
                let seededRules = false;
                // 只在「文件缺失 / 空文件（软删残留）/ 空数组残留」时落种——
                // **读不出内容的台账绝不覆盖**：损坏 JSON、非数组解析结果照旧盖种子
                // 就把用户手编现场抹了（2026-12-04 修：「有台账的书绝不覆盖」对坏文件
                // 也成立）。readText 只做 IO 不做解析，catch 归缺失；空文件 = 无内容
                // 可丢，补种即修复（同 novel.json 空文件的软删残留语义）。
                let canSeed = false;
                const rulesText = await io.readText(p.writingRules).catch(() => null);
                if (rulesText === null || rulesText.trim() === '') {
                    canSeed = true;
                } else {
                    try {
                        const parsed = JSON.parse(rulesText);
                        canSeed = Array.isArray(parsed) && parsed.length === 0;
                    } catch { canSeed = false; } // 损坏 JSON：留现场不覆盖
                }
                if (canSeed) {
                    await io.writeJson(p.writingRules, defaultWritingRulesSeed());
                    seededRules = true;
                }
                await audit(io, p, 'init', {
                    book, title: novel.title, genre: novel.genre,
                    platform: initPlatform, charLimits: charLimitsOf(novel),
                });
                return {
                    book, action: 'init', title: novel.title, genre: novel.genre,
                    ...(initPlatform === '' ? {} : { platform: initPlatform }),
                    ...charLimitsView(config, novel),
                    ...(seededRules ? { seededRules: true } : {}),
                    next: '依次：novel_outline save_book 存全书大纲 → novel_character save 建人物卡 → novel_worldbook add 固化设定 → novel_outline save_chapter+approve 批准细纲 → novel_write_chapter 写章'
                        + (softDeleted ? '（检测到此目录曾被面板删除：novel.json 已重建，旧正文文件仍在——novel_project repair 可对账出孤儿清单）' : '')
                        + (seededRules ? '。已落默认写法规则台账（设定/写法规则.json，forbidden 命中进写章提交门禁拒稿）——可按书增删（novel_style rules_add/rules_remove）' : ''),
                    charNote: charLimitsNote(config, novel),
                };
            }

            // status
            if (args.action === 'status') {
                const { novel } = await requireBook(io, book);
                const facts = (await io.readJson(p.facts)) ?? [];
                const foreshadows = (await io.readJson(p.foreshadows)) ?? [];
                const chapters = Object.entries(novel.chapters ?? {})
                    .map(([k, c]) => ({ chapter: Number(k), title: c.title, latest: c.latest, chars: c.chars, summary: c.summary ?? '' }))
                    .sort((a, b) => a.chapter - b.chapter);
                // 0.19.0：批准通道归属——自批占比是看板可见性数字（
                // 168/168 工具自批是大纲漂移的第一缺口，先让 status 能看见它）。
                const via = novel.approvals?.outlineVia && typeof novel.approvals.outlineVia === 'object'
                    ? novel.approvals.outlineVia : {};
                const approvedNums = Object.keys(novel.approvals?.outline ?? {})
                    .map(Number).filter(Number.isInteger);
                const panelApproved = approvedNums.filter((n) => via[String(n)] === 'panel').length;
                // 旋钮家底表（lib/knobs.js 单一事实源）：status 是查设置的第一站，
                // 把「本书当前旋钮 + 值 + 何时该动 + 在哪改」一并带回——设置藏在看不到的地方等于没设。
                // preferences 条数从台账读（读不出标 unknown，不当成 0）；platformOptions 给可选项清单。
                // 缺文件 = 本书还没登记偏好（0 条，known:true）；文件损坏 = 读不出，
                // 传 undefined 让 readKnobs 标 known:false——注释写的是「读不出标 unknown，
                // 不当成 0」，代码必须同口径，否则面板对坏台账谎报「0 条」。
                let prefDoc = null;
                try { prefDoc = await io.readJson(p.preferences); } catch { prefDoc = undefined; }
                const preferenceCount = prefDoc === undefined ? undefined
                    : Array.isArray(prefDoc?.items) ? prefDoc.items.length : 0;
                return {
                    book, action: 'status', title: novel.title, genre: novel.genre, stage: novel.stage,
                    chapters, openForeshadows: foreshadows.filter((f) => f.payoffChapter === null).length,
                    factCount: facts.length,
                    approvedChapters: approvedNums.length,
                    approvedVia: { tool: approvedNums.length - panelApproved, panel: panelApproved },
                    // 概况里顺带回显生效字数口径（含出处）——status 是用户/模型查这本书
                    // 设置的第一站，设置藏在看不到的地方等于没设。
                    platform: platformOf(novel),
                    ...charLimitsView(config, novel),
                    knobs: readKnobs(config, novel, { preferenceCount }),
                    platformOptions: platformOptions(),
                    paths: {
                        root: `${book}/`,
                        bookOutline: p.bookOutline,
                        chapters: `${book}/正文`,
                        outlineDir: p.outlineDir,
                        castDir: `${book}/人物`,
                        settingsDir: `${book}/设定`,
                        ledgerDir: p.ledgerDir,
                    },
                };
            }

            // phase —— 九阶段状态机（F1）：不给 stage 看板；给了则带入场条件地进入。
            // 「设定没定就想写大纲」「大纲没过就想写正文」在这里被拦住。
            if (args.action === 'phase') {
                const { novel } = await requireBook(io, book);
                const facts = await loadPhaseFacts(io, p, novel);
                const bd = breakerDigest(novel);
                if (args.stage === undefined || String(args.stage).trim() === '') {
                    return {
                        book, action: 'phase', stage: novel.stage,
                        phases: phaseBoard(novel, facts).map(boardRow), breaker: bd.rows,
                    };
                }
                // 闸门收紧 C：requireHumanProject 开着时「绕过入场条件的 force 推进」是人工动作
                // （REST /projects/:id/phase）。不 force 的合法推进（入场条件满足）不受影响。
                if (args.force === true && config.requireHumanProject === true) {
                    throw new Error(
                        `本书 requireHumanProject 已开：phase 的 force（绕过入场条件）是人工动作——`
                        + `模型工具面不再放行。入场条件满足时直接 novel_project phase（不带 force）照旧；`
                        + `确要强行推进由用户在面板操作（或 REST POST /projects/<书>/phase，body 带 stage + force）。`,
                    );
                }
                // 同 platform/chars：推进阶段是「改一个字段」，走 updateJson 冲突重放，
                // 不在旧快照上整份回写（窗口期别人的章节索引/会话归属会被抹掉）。
                const out = await enterPhaseGate({
                    io, p, book, stage: args.stage, force: args.force, facts, actor: 'agent', boardMap: boardRow,
                });
                return {
                    // stage 回显**归一后的阶段 id**（out.stage），不是入参 args.stage：
                    // 入参可能是旧别名（planning→topic、drafting→writing…），照原样回显会让
                    // 模型以为落库的是 planning、实际盘上写的是 topic——两处对不上。
                    book, action: 'phase', stage: out.stage, forced: out.res.forced,
                    phases: out.board ?? [], breaker: bd.rows,
                };
            }

            // platform —— 本书投放平台（落库事实）：写章字数门禁与 novel_audit 的默认口径都从它派生。
      // 不给 platform 就只读；给空串清除；给了新值就写。允许对**已有书**补设（有书无平台时
            // 写作门禁按起点口径放行、平台审稿按番茄口径判死，两边打架）。
            if (args.action === 'platform') {
                const { novel } = await requireBook(io, book);
                const current = platformOf(novel);
                if (args.platform === undefined) {
                    return {
                        book, action: 'platform',
                        ...(current === '' ? {} : { platform: current }),
                        ...charLimitsView(config, novel),
                        next: platformNote(current),
                    };
                }
                const want = String(args.platform).trim() === '' ? null : parsePlatform(args.platform);
                if (String(args.platform).trim() !== '' && want === null) {
                    throw new Error(`不认识的平台：「${args.platform}」。可选 ${PLATFORM_IDS.join(' / ')}，或传空串清除。`);
                }
                // 读-改-写走 updateJson 冲突重放：设平台是「改一个字段」，不该顺手抹掉
                // 窗口期内别人写进去的章节索引/会话归属/熔断计数。旧实现读一次再整份回写
                // （saveBook），版本是写前一刻才 stat 的——REST 面板同期存过章，这里就会
                // 静默覆盖（幽灵提案、计数清零、归属丢失）。与 REST 面 projects.js 同形。
                const { written: platformWritten, result: platformView } = await updateJson(io, p.meta, (latest) => {
                    if (!latest || typeof latest !== 'object') return undefined;
                    if (want === null) delete latest.platform; else latest.platform = want;
                    latest.updatedAt = new Date().toISOString();
                    return {
                        value: latest,
                        // 回显必须在**重读后的最新内容**上算，不能在旧快照上算
                        result: { ...charLimitsView(config, latest), next: platformNote(want === null ? '' : want) },
                    };
                });
                // 未落盘守卫（同 phase/set_stage 的「未落盘」）：mutator 见 latest 缺失返回 undefined
                // → written:false、platformView 为 undefined。旧实现把 undefined 当成功返回，
                // 于是「书目在并发里被删」时回执缺 charMin/charMax 却报 ok——静默半失败。
                if (!platformWritten) throw new Error(`平台设置未落盘：书目不存在或无变化（${book}）`);
                await audit(io, p, 'project/platform', { platform: want });
                return {
                    book, action: 'platform',
                    ...(want === null ? {} : { platform: want }),
                    // 平台一改，生效区间就跟着改——把新数字当场回显（含出处），
                    // 免得调用方以为「设了平台但门禁没变」。
                    ...platformView,
                };
            }

            // chars —— 本书每章字数区间（用户钦定的字数设置，优先级高于平台口径）。
            // 落库在 novel.json.charLimits：它是**事实**，不是每次调用手传的参数——
            // 只有落库，写章门禁/简报/细纲/提案/润色/审计六条链才可能算出同一个区间。
            if (args.action === 'chars') {
                const { novel } = await requireBook(io, book);
                if (args.chars === undefined) {
                    return {
                        book, action: 'chars',
                        ...charLimitsView(config, novel),
                        next: charLimitsNote(config, novel),
                    };
                }
                const parsed = parseCharsSpec(args.chars);
                if (!parsed.ok) throw new Error(`每章字数区间不合法：${parsed.error}`);
                // 同上：字数区间也是「改一个字段」，走 updateJson 冲突重放，不整份回写
                const { written: charsWritten, result: charsView } = await updateJson(io, p.meta, (latest) => {
                    if (!latest || typeof latest !== 'object') return undefined;
                    if (parsed.limits === null) delete latest.charLimits; else latest.charLimits = parsed.limits;
                    latest.updatedAt = new Date().toISOString();
                    return {
                        value: latest,
                        result: { ...charLimitsView(config, latest), next: charLimitsNote(config, latest) },
                    };
                });
                // 未落盘守卫同 platform：并发里书目被删时 mutator 返回 undefined，
                // 不能当成「设置成功」返回缺字段的回执。
                if (!charsWritten) throw new Error(`字数区间未落盘：书目不存在或无变化（${book}）`);
                await audit(io, p, 'project/chars', { charLimits: parsed.limits });
                return {
                    book, action: 'chars',
                    ...charsView,
                };
            }

            // P1 logline_update：改一句话立意 → advisory 报告下游细纲对齐（loglineUpdateReaction 单一实现）。
            // 雪花法放大链反应：改了 logline，已写细纲不会自动对齐——回执把零落点的章列出来。
            if (args.action === 'logline_update') {
                if (typeof args.logline !== 'string' || args.logline.trim() === '') {
                    throw new Error('logline_update 需要非空 logline（一句话故事）');
                }
                const { novel: loglineNovel } = await requireBook(io, book);
                // 与 synopsis_update 对称：落盘/审计/回执都走 trim 后的值（前导空白会让
                // 「已更新」回执与文件内容不一致，也污染简报里的立意锚点）。
                const logline = args.logline.trim();
                const outlines = {};
                for (const k of Object.keys(loglineNovel.approvals?.outline ?? {})) {
                    const no = Number(k);
                    if (!Number.isInteger(no)) continue;
                    const t = await io.readText(p.chapterOutline(no)).catch(() => null);
                    if (t !== null) outlines[String(no)] = t;
                }
                const reaction = loglineUpdateReaction({
                    logline, outlines, synopsis: String(loglineNovel.synopsis ?? ''),
                });
                const { written: loglineWritten } = await updateJson(io, p.meta, (latest) => {
                    if (!latest || typeof latest !== 'object') return undefined;
                    latest.logline = logline;
                    latest.updatedAt = new Date().toISOString();
                    return { value: latest };
                });
                if (!loglineWritten) throw new Error(`logline 未落盘：书目不存在或无变化（${book}）`);
                await audit(io, p, 'project/logline_update', { logline });
                return {
                    book, action: 'logline_update', logline,
                    ...(reaction.drifted.length > 0 ? { loglineDrift: reaction.drifted } : {}),
                    next: '一句话立意已更新——写前简报「全书方向」段随新 logline 走。'
                        // synopsis 是 logline 的放大（评审圆桌 2026-12-07）：改立意后旧摘要
                        // 不会自动过期，简报里会新旧立意并存——回执必须点名让人同步。
                        + (String(loglineNovel.synopsis ?? '').trim() !== ''
                            ? '\n⚠ 本书已写 5 句摘要（synopsis）——它是旧立意的放大，请用 novel_project synopsis_update 同步改写，否则写前简报里新旧立意并存。'
                            : '')
                        + (reaction.note !== '' ? `\n⚠ ${reaction.note}` : ''),
                };
            }

            // P4 synopsis_update：改 5 句摘要（logline 放大）→ advisory 同档。
            // 空串 = 清除（回到只有 logline 的旧行为，零回归）。
            if (args.action === 'synopsis_update') {
                const newSynopsis = typeof args.synopsis === 'string' ? args.synopsis.trim() : '';
                const { novel } = await requireBook(io, book);
                const outlines = {};
                for (const k of Object.keys(novel.approvals?.outline ?? {})) {
                    const no = Number(k);
                    if (!Number.isInteger(no)) continue;
                    const t = await io.readText(p.chapterOutline(no)).catch(() => null);
                    if (t !== null) outlines[String(no)] = t;
                }
                const reaction = loglineUpdateReaction({
                    logline: novel.logline ?? '', outlines, synopsis: newSynopsis,
                });
                const { written: synWritten } = await updateJson(io, p.meta, (latest) => {
                    if (!latest || typeof latest !== 'object') return undefined;
                    if (newSynopsis === '') delete latest.synopsis; else latest.synopsis = newSynopsis;
                    latest.updatedAt = new Date().toISOString();
                    return { value: latest };
                });
                if (!synWritten) throw new Error(`synopsis 未落盘：书目不存在或无变化（${book}）`);
                await audit(io, p, 'project/synopsis_update', { chars: newSynopsis.length });
                return {
                    book, action: 'synopsis_update', synopsis: newSynopsis,
                    ...(reaction.drifted.length > 0 ? { loglineDrift: reaction.drifted } : {}),
                    next: newSynopsis === ''
                        ? '5 句摘要已清除——写前简报「全书方向」段回到只有 logline。'
                        : '5 句摘要已更新——写前简报「全书方向」段据此注入（logline 一句话 + synopsis 五句话）。'
                        + (reaction.note !== '' ? `\n⚠ ${reaction.note}` : ''),
                };
            }

            // rollback / rollback_cancel —— 非破坏性回退事务（lib/rollback-tx.js 纯逻辑 + 本处 io 收口）。
            // 语义按本仓模型：正文多版本永不删、账本 append-only 不删行 → 回退 = 把 to+1..M 章
            // 归档成旧线（novel.archivedChapters + rollbackPoint），写章链的账本「当前值」上界
            // 随回退点收到 to（写 N+1 时天然只看 ≤to 的账本行）。先双快照 + FNV 回读验证，
            // 校验不过 fail-loud 拒绝落标；快照进 append-only 事务日志（rollback_cancel 的还原源）。
            if (args.action === 'rollback' || args.action === 'rollback_cancel') {
                const { novel } = await requireBook(io, book);
                const facts = (await io.readJson(p.facts).catch(() => [])) ?? [];
                const foreshadows = (await io.readJson(p.foreshadows).catch(() => [])) ?? [];
                if (args.action === 'rollback') {
                    if (!Number.isInteger(args.to) || args.to < 1) throw new Error('rollback 需要正整数 to（回退到哪一章）');
                    const plan = planRollback({ novel, to: args.to, facts, foreshadows });
                    if (!plan.ok) throw new Error(`回退不可执行：${plan.reason}`);
                    const base = {
                        book, action: 'rollback', to: args.to,
                        execute: args.execute === true,
                        rollbackPlan: {
                            archived: plan.archived,
                            staleLines: plan.staleLines,
                            openForeshadows: plan.openForeshadows,
                            resumeAt: plan.resumeAt,
                            validAtCount: plan.validAt.length,
                        },
                        brief: plan.brief,
                    };
                    if (args.execute !== true) {
                        base.next = `这是**回退计划**（dryRun，未落标）——${plan.archived.length} 章将归档为旧线、${plan.staleLines.total} 行账本移出当前值。确认无误再执行：novel_project rollback book=${book} to=${args.to} execute=true。`;
                        return base;
                    }
                    // 真正执行（拍板事务序：**快照先行**——journal 写失败 = 本次回退作废，
                    // 标都不会落；校验不过 fail-loud 拒绝）：
                    // ① 快照一律以**磁盘 novel.json** 为权威源：requireBook 的内存对象被
                    //    rememberSession 就地改过（sessions 等），stringify 与磁盘字节可能不一致，
                    //    cancel 的还原源必须是磁盘那份；
                    // ② journal 行先落盘（cancel 的还原源 + 审计），再落标归档；
                    // ③ 回读 journal 行做内部完整性校验（snapshot 字节 vs 记录 hash，防写坏/截断）。
                    const diskNovel = (await io.readJson(p.meta)) ?? novel;
                    const row = rollbackJournalRow({
                        id: `rb_${Date.now().toString(36)}_${globalThis.crypto.randomUUID().slice(0, 8)}`, at: new Date().toISOString(),
                        kind: 'rollback', to: args.to, from: Math.max(...plan.archived),
                        archived: plan.archived, novel: diskNovel, note: args.rollbackNote ?? '',
                    });
                    // 校验先行：快照完整性不过就不往日志里留一条会被 cancel 当成「最近一次回退」的坏行。
                    const preIntegrity = verifySnapshotIntegrity(row);
                    if (!preIntegrity.ok) {
                        throw new Error(`回退前快照完整性校验失败，拒绝执行（fail-loud）：${preIntegrity.mismatch.join('；')}`);
                    }
                    await updateJson(io, p.rollbackJournal, (cur) => ({
                        value: [...(Array.isArray(cur) ? cur : []), row], result: row,
                    }));
                    const writtenRows = (await io.readJson(p.rollbackJournal)) ?? [];
                    const integrity = verifySnapshotIntegrity(writtenRows[writtenRows.length - 1]);
                    if (!integrity.ok) {
                        // 回读不一致：把刚追加的坏行摘掉（否则 cancel 会把它当最近一次回退），再 fail-loud。
                        await updateJson(io, p.rollbackJournal, (cur) => ({
                            value: (Array.isArray(cur) ? cur : []).filter((x) => x?.id !== row.id), result: undefined,
                        })).catch(() => {});
                        throw new Error(`回退前快照回读校验失败，拒绝执行（fail-loud）：${integrity.mismatch.join('；')}`);
                    }
                    // 旧线账本行打标（行不删，非破坏性回退）：章号落在归档区间的行盖上
                    // `archived: <事务id>`，此后时点推演/冲突判定/简报摘要跳过它们——回退后
                    // 重写同章、新线记新值都对旧线行透明。打标在落标**之前**：失败即中止回退
                    //（novel.json 还没动，状态干净）；幂等，重跑只补未标的行。cancel 按事务 id 摘标。
                    const markedLedgers = {};
                    let metaWritten = false;
                    try {
                        for (const key of ARCHIVE_LEDGER_KEYS) {
                            const out = await markLedgerArchived(io, p, key, args.to, row.id);
                            const touched = out.tagged + (out.unpayoffed ?? 0);
                            if (touched > 0) markedLedgers[key] = touched;
                        }
                        // 落标：archivedChapters + rollbackPoint（updateJson 冲突重放，不整份回写旧快照）
                        await updateJson(io, p.meta, (latest) => {
                            if (latest === undefined || latest === null || typeof latest !== 'object') throw new Error(`书目不存在（回退中途被删？）：${p.meta}`);
                            latest.archivedChapters = [...new Set([...(Array.isArray(latest.archivedChapters) ? latest.archivedChapters : []), ...plan.archived])].sort((a, b) => a - b);
                            latest.rollbackPoint = args.to;
                            latest.updatedAt = new Date().toISOString();
                            return { value: latest, result: latest };
                        });
                        metaWritten = true;
                    } catch (error) {
                        if (metaWritten) throw error;
                        // 落标前失败：按事务 id 摘掉已打的账本标记（补偿），并摘掉日志里这条未完成的 rollback 行。
                        // 补偿失败不掩盖原始错误，但要在报错里点名，提醒作者人工清理。
                        const compFailed = [];
                        for (const key of ARCHIVE_LEDGER_KEYS) {
                            try {
                                await unmarkLedgerArchived(io, p, key, row.id);
                            } catch {
                                compFailed.push(key);
                            }
                        }
                        await updateJson(io, p.rollbackJournal, (cur) => ({
                            value: (Array.isArray(cur) ? cur : []).filter((x) => x?.id !== row.id), result: undefined,
                        })).catch(() => { compFailed.push('rollbackJournal'); });
                        const suffix = compFailed.length > 0
                            ? `；补偿未完成：${compFailed.join('、')}（请人工核对事务 ${row.id} 的账本标记）`
                            : '（已摘除本次已打的账本标记，状态回到回退前）';
                        throw new Error(`回退执行失败${suffix}：${error?.message ?? error}`, { cause: error });
                    }
                    base.markedLedgers = markedLedgers;
                    await audit(io, p, 'rollback/execute', { to: args.to, archived: plan.archived.length, stale: plan.staleLines.total, txId: row.id, markedLedgers });
                    base.executed = true;
                    base.next = `已回退到第${args.to}章：${plan.archived.length} 章归档为旧线（正文与账本行**全保留**，事务 ${row.id} 已落日志）。`
                        + `旧线账本行已打标——新线的时点推演/冲突判定不再吃它们，重写第${plan.resumeAt}章起任意章号都畅通。`
                        + `写一章后进度自动前移；归档全部重写完，回退自动解除。撤销：novel_project rollback_cancel book=${book}。`;
                    return base;
                }
                // rollback_cancel：取事务日志最近一行 rollback 的快照，**只把归档标记两字段**
                // 设回去（撤掉本次回退加的、还原更早回退留下的）；其余字段一律保留现状——
                // 整份快照回写曾把回退之后合法改过的人物/简介/阶段/会话归属静默抹平，
                // cancel 的目的是「撤销归档」，不是「时光倒流整个 novel.json」。
                const journal = (await io.readJson(p.rollbackJournal).catch(() => null)) ?? [];
                // 只撤销尚未被撤销的最近一次回退：已 restore 过的 rollback 行不再
                // 是目标（重复 cancel 同一回退、嵌套回退够不着外层，都是旧口径的病）。
                const lastRollback = latestCancellableRollback(rollbackJournalOf(Array.isArray(journal) ? journal : []).rows);
                if (lastRollback === null) {
                    return { book, action: 'rollback_cancel', canceled: false, next: '没有可撤销的回退记录（事务日志为空、无 rollback 行，或最近的回退已被撤销）——本书没有执行过可撤销的回退。' };
                }
                // 还原前的三道闸：① journal 行自身完整性（snapshot 字节 vs 记录 hash——
                // 写坏/截断的行不能当还原源，fail-loud）；② 章节集合守卫（回退后新写的章拦还原——
                // 那些章的索引在快照里不存在，语义上无法与「撤销归档」共存）；③ 新线行守卫
                //（回退后写了带账的章——账本里有 chapter > to 且未打旧线标的行——还原会让
                // 旧线行复活并与新线行在同一章号上纠缠，先处理新线账再撤销）。
                const integrity = verifySnapshotIntegrity(lastRollback);
                if (!integrity.ok) {
                    throw new Error(`取消回退被拦下（fail-loud）：${integrity.mismatch.join('；')}——journal 行损坏，请人工核对 .novel/rollback-journal.json`);
                }
                const liveRows = [];
                for (const key of ARCHIVE_LEDGER_KEYS) {
                    const rows = (await io.readJson(p[key]).catch(() => null)) ?? [];
                    if (Array.isArray(rows)) for (const r of rows) if (r !== null && typeof r === 'object') liveRows.push(r);
                }
                const guard = cancelRollbackGuard(lastRollback.snapshot, novel, { to: lastRollback.to, rows: liveRows });
                if (!guard.ok) {
                    throw new Error(`取消回退被守卫拦下（fail-loud）：${guard.mismatch.join('；')}`);
                }
                await updateJson(io, p.meta, (latest) => {
                    if (latest === undefined || latest === null || typeof latest !== 'object') throw new Error(`书目不存在（回退中途被删？）：${p.meta}`);
                    const snap = lastRollback.snapshot ?? {};
                    const next = { ...latest };
                    if (snap.archivedChapters === undefined) delete next.archivedChapters;
                    else next.archivedChapters = snap.archivedChapters;
                    if (snap.rollbackPoint === undefined) delete next.rollbackPoint;
                    else next.rollbackPoint = snap.rollbackPoint;
                    next.updatedAt = new Date().toISOString();
                    return { value: next, result: next };
                });
                // 摘掉本次回退打的旧线标记（按事务 id，只碰自己标的；更早回退的标记不动），
                // 旧线行重新参与时点推演——撤销归档后旧线再次成为「现行线」。
                const unmarkedLedgers = {};
                for (const key of ARCHIVE_LEDGER_KEYS) {
                    const out = await unmarkLedgerArchived(io, p, key, lastRollback.id);
                    if (out.changed > 0) unmarkedLedgers[key] = out.changed;
                }
                await updateJson(io, p.rollbackJournal, (cur) => ({ value: [...(Array.isArray(cur) ? cur : []), rollbackJournalRow({ id: `rc_${Date.now().toString(36)}_${globalThis.crypto.randomUUID().slice(0, 8)}`, at: new Date().toISOString(), kind: 'restore', from: lastRollback.to, novel: lastRollback.snapshot, note: `撤销 ${lastRollback.id}`, restores: lastRollback.id, via: 'tool' })], result: undefined }));
                await audit(io, p, 'rollback/cancel', { restoreFrom: lastRollback.to, txId: lastRollback.id, unmarkedLedgers });
                return { book, action: 'rollback_cancel', canceled: true, unmarkedLedgers, next: `已撤销回退：归档标记从事务日志 ${lastRollback.id} 的快照还原（第${lastRollback.to}章及以后的归档已解除），旧线账本行的归档标记已摘除${Object.keys(unmarkedLedgers).length > 0 ? `（${Object.entries(unmarkedLedgers).map(([k, n]) => `${k} ${n} 行`).join('、')}）` : ''}——回退之后 novel.json 的其它改动（人物/简介/阶段/会话归属）均保留。正文文件始终未删，无需恢复。` };
            }

            // set_stage —— 显式阶段重置/纠正通道（默认 advanceStage 只前进，无撤回口）
            if (args.action === 'set_stage') {
                // 闸门收紧 C：requireHumanProject 开着时阶段重置是人工动作（REST /projects/:id/stage）
                if (config.requireHumanProject === true) {
                    throw new Error(
                        `本书 requireHumanProject 已开：set_stage（阶段重置/纠正）是人工动作——模型工具面不再放行。`
                        + `由用户在面板操作（或 REST POST /projects/<书>/stage）完成；`
                        + `模型的正常阶段推进用 novel_project phase（不带 force 的合法推进不受影响）。`,
                    );
                }
                await requireBook(io, book);
                // 同 phase/platform/chars：改阶段是「改一个字段」，走 updateJson 冲突重放。
                // 旧实现整份回写旧快照，窗口期内别人登记的新章/会话归属会被抹掉。
                // resetStage 对未知阶段抛错（非版本类），照旧直接冒到调用方。
                const stage = await setStageGate({ io, p, book, stage: args.stage, actor: 'agent' });
                return { book, action: 'set_stage', stage, next: `阶段已设为 ${stage}` };
            }

            // repair —— novel.json 索引与磁盘对账：文件被手工删除/移动后的自愈通道
            if (args.action === 'repair') {
                // 只做存在性校验：**不拿 requireBook 的快照当回写基底**——
                // 对账在下面的 updateJson mutator 内以**最新** novel.json 为基底做
                // （旧实现整份回写旧快照，会抹掉并发期间别人登记的新章记录）。
                await requireBook(io, book);
                // ── 对账（基底 = **最新** novel.json，在 updateJson 的 mutator 内做）────────
                // 为什么搬进 mutator：旧实现拿 requireBook 的**旧快照**整份回写
                // （`{...latest, ...novel}`）——并发期间别人登记的新章记录会被这份旧快照
                // 整表盖掉（正文文件还在盘上，退化成孤儿）。现在基底是 latest，且**只重算
                // repair 真正动过的三个面**：chapters / approvals.outline / id；
                // 其余字段（stage/quality/pacing/…）repair 不碰，就不写回去。
                // mutator 是 async（updateJson 会 await）——对账要读盘确认文件存在性。
                const reconciled = await updateJson(io, p.meta, async (latest) => {
                    if (latest === undefined || latest === null) throw new Error(`书目不存在（对账中途被删？）：${book}`);
                    const work = { ...latest };
                    const miss = [];
                    const pathFix = [];
                    // 方向4：老书补稳定 id（此前建的书没有 id，同名/改名后身份不可判）
                    if (typeof work.id !== 'string' || work.id === '') work.id = newBookId();
                    // 方向2：路径卫生——含控制字符的章节路径先归一化再对账（否则好章被判「整章丢失」误删）
                    for (const rec of Object.values(work.chapters ?? {})) {
                        for (const f of rec?.files ?? []) {
                            if (hasControlChars(f?.file)) { pathFix.push(f.file); f.file = stripControlChars(f.file); }
                        }
                        if (hasControlChars(rec?.path)) { pathFix.push(rec.path); rec.path = stripControlChars(rec.path); }
                    }
                    const chapters = {};
                    for (const [k, rec] of Object.entries(work.chapters ?? {})) {
                        const files = [];
                        for (const f of rec.files ?? []) {
                            // 路径收口（跟进项①）：repair 是对账工具——越书路径视为「该文件不可达」，
                            // 进 missing 清单随对账清出索引，而不是把外来文件读进来当好章。
                            if (containedBookPath(book, f?.file) === null) { miss.push(f?.file ?? ''); continue; }
                            if ((await io.readText(f.file)) !== null) files.push(f);
                            else miss.push(f.file);
                        }
                        if (files.length === 0) continue; // 整章丢失 → 移除记录
                        rec.files = files;
                        rec.versions = [...new Set(files.map((f) => f.version))].sort((a, b) => a - b);
                        rec.latest = rec.versions[rec.versions.length - 1];
                        const lastFile = files[files.length - 1].file;
                        if (rec.path !== lastFile) rec.path = lastFile;
                        const content = await io.readText(rec.path);
                        if (content !== null) rec.chars = content.replace(/\s/g, '').length;
                        chapters[k] = rec;
                    }
                    work.chapters = Object.fromEntries(
                        Object.entries(chapters).sort(([a], [b]) => Number(a) - Number(b)),
                    );
                    let dropped = 0;
                    const approvals = { ...(work.approvals?.outline ?? {}) };
                    for (const k of Object.keys(approvals)) {
                        if ((await io.readText(p.chapterOutline(Number(k)))) === null) {
                            delete approvals[k];
                            dropped += 1;
                        }
                    }
                    work.approvals = { ...(work.approvals ?? {}), outline: approvals };
                    work.updatedAt = new Date().toISOString();
                    return { value: work, result: { missing: miss, pathIssues: pathFix, droppedApprovals: dropped, novel: work } };
                });
                const missing = reconciled.result.missing;
                const pathIssues = reconciled.result.pathIssues;
                const droppedApprovals = reconciled.result.droppedApprovals;
                const novel = reconciled.result.novel;
                // 孤儿正文扫描：**必须在上面的对账之后**——被整条移除的记录留下的正文，
                // 此刻才真的成为孤儿（扫在前面会漏报）。判据收口在 lib/repair-scan.js
                // （纯函数，单测直钉）：files[] / rec.path / **rec.pruned[]** 都算在用——
                // pruned 是「按保留策略裁出索引、文件仍在盘上」的历史版本，不并进来就会把
                // 作者自己的版本历史报成孤儿。
                const { orphanFiles, prunedOnDisk, evictedHistory } = scanChapterFiles({
                    chapters: novel.chapters ?? {},
                    onDisk: await io.listNames(p.chaptersDir),
                    book,
                });
                // 方向3：幽灵提案——「索引有文件无」（面板点开必失败）/「文件有索引无」（冷归档）。
                // 只报告不删：文件缺失可能是同步未落盘，把索引清掉就再也找不回这条提案。
                const proposalIds = (novel.proposals ?? []).map((x) => x?.id).filter((id) => typeof id === 'string');
                const proposalFilesOnDisk = (await io.listNames(p.proposalsDir))
                    .filter((name) => name.endsWith('.json')).map((name) => name.slice(0, -5));
                const { missing: missingProposals, orphan: orphanProposals } = ghostProposals(proposalIds, proposalFilesOnDisk);
                // 方向2：数值字段落成 null 的体检（NaN→null 的盘面残留）
                const styleBaseline = await io.readJson(p.styleBaseline).catch(() => null);
                const stateIssues = numericNullFields(novel, styleBaseline);
                // 方向2：派生检索索引对账——删章后索引会残留「查无此文」的幽灵块。
                // 索引是派生物（删了重跑 build 即得），所以这里**真删**；不可用则记 reason 不阻断。
                const indexResult = await pruneGhostIndex(io, p, Object.keys(novel.chapters ?? {}));
                // novel.json 对账修复已在上面的 mutator 内落盘（基底 = latest，
                // 只重算 chapters / approvals.outline / id）——**不再有第二条整份回写路径**。
                await audit(io, p, 'project/repair', {
                    missingFiles: missing.length, droppedApprovals, orphan: orphanFiles.length,
                    pruned: prunedOnDisk, prunedEvicted: evictedHistory,
                    pathFixed: pathIssues.length, missingProposals: missingProposals.length,
                    orphanProposals: orphanProposals.length, stateIssues: stateIssues.length,
                    indexGhosts: indexResult.ghostChapters.length, indexRemoved: indexResult.removed,
                    chapters: Object.keys(novel.chapters).length,
                });
                const facts = (await io.readJson(p.facts)) ?? [];
                const foreshadows = (await io.readJson(p.foreshadows)) ?? [];
                // 文案只列前 20 个：长书残留上百个时整份塞进返回值既烧 token 也没法读，
                // 全量列表在 orphanFiles 数组里给面板/调用方。
                const shown = orphanFiles.slice(0, 20);
                const orphanText = orphanFiles.length > 0
                    ? `发现 ${orphanFiles.length} 个未被索引引用的正文文件（仅报告，本工具不删除任何正文；确认可弃后请交给系统回收站）：${shown.join('、')}${orphanFiles.length > shown.length ? `…另有 ${orphanFiles.length - shown.length} 个` : ''}；`
                    : '';
                // 方向2/3 体检文案：只在命中时append，保持清账路径的 next 简短
                const health = [
                    prunedOnDisk > 0 ? `已归档历史版本 ${prunedOnDisk} 个（索引每章只留最近 ${DEFAULT_VERSION_KEEP} 版，文件仍在 正文/ 里，不算孤儿）` : '',
                    evictedHistory > 0 ? `注意：有 ${evictedHistory} 个更早的历史版本已溢出 pruned 对账台账（单章修订超 ${DEFAULT_VERSION_KEEP}+200 版才会发生）——这些文件还在 正文/ 里但文件名已无法逐一对账，若孤儿清单里有像版本命名的文件，多半是它们` : '',
                    pathIssues.length > 0 ? `已修正 ${pathIssues.length} 条含控制字符的路径（\r/\n 等会让 fs file not found）` : '',
                    missingProposals.length > 0 ? `幽灵提案：${missingProposals.length} 条索引登记但提案文件不在（面板点开会失败）——${missingProposals.slice(0, 10).join('、')}` : '',
                    orphanProposals.length > 0 ? `冷归档提案：${orphanProposals.length} 份提案文件已不在索引中（不删，仅报告）` : '',
                    stateIssues.length > 0 ? `状态体检：${stateIssues.length} 处数值字段为 null（NaN→null 残留）——${stateIssues.slice(0, 6).join('、')}` : '',
                    indexResult.ghostChapters.length > 0
                        ? `检索索引：已清掉第 ${indexResult.ghostChapters.join('、')} 章的 ${indexResult.removed} 个残留块（这些章已从书里删除，不清的话 novel_search 会把这些旧段落当成素材找回来）`
                        : '',
                    !indexResult.ok ? `检索索引这次没对账：${indexResult.reason}（不影响写作；想恢复检索时跑 novel_search build 重建索引）` : '',
                ].filter((x) => x !== '');
                return {
                    book, action: 'repair', stage: novel.stage, missing, droppedApprovals, orphanFiles,
                    pathIssues,
                    ...(missingProposals.length > 0 ? { missingProposals } : {}),
                    ...(orphanProposals.length > 0 ? { orphanProposals } : {}),
                    ...(stateIssues.length > 0 ? { stateIssues } : {}),
                    ...(indexResult.ghostChapters.length > 0 ? { indexGhostChapters: indexResult.ghostChapters, indexRemoved: indexResult.removed } : {}),
                    ...(indexResult.ok ? {} : { indexNote: `检索索引未对账：${indexResult.reason}` }),
                    chapters: Object.entries(novel.chapters).map(([k, c]) => ({ chapter: Number(k), title: c.title, latest: c.latest, chars: c.chars, summary: c.summary ?? '' })),
                    openForeshadows: foreshadows.filter((f) => f.payoffChapter === null).length,
                    factCount: facts.length,
                    next: `对账完成：清理 ${missing.length} 个失效文件引用，撤销 ${droppedApprovals} 个无细纲批准；${orphanText}现余 ${Object.keys(novel.chapters).length} 章。`
                        + (health.length > 0 ? `体检：${health.join('；')}。` : ''),
                };
            }

            // check —— 全书一致性校验（纯函数，零 token）：死人复活 / 伏笔倒挂 / 索引缺失 / 账本冲突
            // v1.4.0 主线2：fullscan=true 额外跑**全书深扫**（关系线停走 / 弧线停走 / hard 质量债未结 /
            // 无 plan 伏笔）——跨台账的「线程」自洽，仍零 token、纯本地。
            if (args.action === 'check') {
                const { novel } = await requireBook(io, book);
                const inputs = await loadContinuityInputs(io, p, novel);
                const c = validateContinuity(inputs);
                let fullscan = null;
                if (args.fullscan === true) {
                    const relations = (await io.readJson(p.relations)) ?? [];
                    const arcs = (await io.readJson(p.arcs)) ?? [];
                    const debts = novel.quality?.debts ?? {};
                    const maxWritten = progressOf(novel);
                    const issues = fullscanThreads({ relations, arcs, foreshadows: inputs.foreshadows, debts, maxWritten, facts: inputs.facts, cast: novel.cast ?? [] });
                    const errors = issues.filter((i) => i.severity === 'error').length;
                    const warnings = issues.filter((i) => i.severity === 'warning').length;
                    fullscan = { ok: errors === 0, errors, warnings, issues: issues.map((i) => ({ severity: i.severity, code: i.code, where: i.where, message: i.message })) };
                    // 批次漂移读数（与写章链 ⑩/⑪ 维同判据同口径：promise-terms.js 单一实现）：
                    // 承诺书「可核验条款」逐章词频按 10 章批拉时间线——「起步强、收尾塌」是
                    // 温水式换轨的机器信号（长篇连载在第 2-3 批就该亮灯）。只读不落债——
                    // 债在 commit 批界落 major（fullscan 是只读通道，写盘语义不属于它）。
                    const promiseText = (await io.readText(p.promise).catch(() => null)) ?? '';
                    const pTerms = parsePromiseTerms(promiseText).terms;
                    if (pTerms.length > 0) {
                        // 正文走 readChapterTexts 直读（inputs.texts 只在有死亡实体时才装全量，
                        // 不可靠——漂移判据缺正文等于瞎算）：升序章节行喂批次时间线。
                        const pRows = await readChapterTexts(io, book, novel);
                        const pd = promiseDriftSeries(pRows.map((r) => ({ no: r.n, content: r.text })), pTerms);
                        fullscan.promiseDrift = {
                            baseline: pd.baseline, floor: pd.floor, drifted: pd.drifted,
                            series: pd.series,
                        };
                    }
                    // 横向体检（#3，xray）：把整本书切 20 章一段，逐段量「题材词密度」与前段
                    // 基线比，偏离 ≥2 倍点名——补逐章 / 15 章窗口都看不出的「温水式换味」。
                    // 词表单一真相：优先显式 xrayKeywords，缺省用承诺书「可核验条款」的关键词并集
                    //（#2 的 maxHits 拦逐章、xray 拦横向段漂，同一份词表两个消费面）。
                    // 无词表（没条款且没显式给词）→ available:false，整段省略（旧书零回归）。
                    const xrayKw = (typeof args.xrayKeywords === 'string' && args.xrayKeywords.trim() !== '')
                        ? args.xrayKeywords.split(/[,，、\s]+/).map((k) => k.trim()).filter((k) => k !== '')
                        : [...new Set(pTerms.flatMap((t) => t.keywords))];
                    const xrayRows = await readChapterTexts(io, book, novel);
                    const xr = xrayDrift(xrayRows.map((r) => ({ no: r.n, text: r.text })), xrayKw);
                    if (xr.available) {
                        fullscan.xray = {
                            baseline: xr.baseline,
                            segmentSize: 20,
                            segments: xr.segments.map((s) => ({ from: s.from, to: s.to, density: s.density })),
                            // 基线=0 的 up 漂移项 ratio 为 null（算不出倍数）——output.schema 的 ratio 是
                            // number（拒 null，与 gateCoverage/charLimits 同纪律）：把 null 项剥成「省略 ratio 键」，
                            // 否则真机宿主判 INVALID_TOOL_OUTPUT（纯函数测试全绿、一上 schema 就炸的那类）。
                            drifted: xr.drifted.map((d) => ({
                                from: d.from, to: d.to, density: d.density,
                                baseline: d.baseline, direction: d.direction,
                                ...(d.ratio !== null ? { ratio: d.ratio } : {}),
                            })),
                        };
                    }
                    // 招牌动作密度曲线（密度衰减盲区）：
                    // 量本书自己声明的招牌动作（承诺书「## 招牌动作」段），报「越写越窄」。
                    // 词表单一真相：显式 signatureAction 优先，缺省读承诺书「## 招牌动作」段
                    // （parseSignatureActions 单一实现）；没声明 → available:false，整段省略（旧书零回归）。
                    const sigActions = parseSignatureActions(promiseText).actions;
                    const sigAction = (typeof args.signatureAction === 'string' && args.signatureAction.trim() !== '')
                        ? { name: args.signatureAction.trim(), keywords: args.signatureAction.split(/[,，、|/]+/).map((k) => k.trim()).filter((k) => k !== ''), minDensity: null }
                        : sigActions[0];
                    const sigRows = xrayRows.map((r) => ({ no: r.n, text: r.text }));
                    const sig = signatureActionCurve(sigRows, sigAction ?? {});
                    if (sig.available) {
                        fullscan.signatureAction = {
                            available: true,
                            baseline: sig.baseline,
                            // 没声明密度下限（行式第 3 格可省，默认形态）时 minDensity=null——schema 是
                            // number（拒 null）：省略键，不填 null（同上面 ratio 一条纪律）。
                            ...(sig.minDensity !== null ? { minDensity: sig.minDensity } : {}),
                            segments: sig.segments.map((s) => ({ from: s.from, to: s.to, density: s.density })),
                            belowFloor: sig.belowFloor,
                            collapsed: sig.collapsed,
                        };
                    }
                    // logline 放大校验（全书 advisory）：一句话立意的锚点逐章查细纲
                    // 有没有字面落点，零落点的章点名。只读不落债、不进门禁——与
                    // approve 的单章 advisory 同一份纯函数（logline-align.js）。
                    const outlines = {};
                    for (const k of Object.keys(novel.approvals?.outline ?? {})) {
                        const no = Number(k);
                        if (!Number.isInteger(no)) continue;
                        const t = await io.readText(p.chapterOutline(no));
                        if (t !== null) outlines[String(no)] = t;
                    }
                    const lc = loglineCoverage({ logline: novel.logline ?? '', outlines, synopsis: String(novel.synopsis ?? '') });
                    if (lc.applicable) {
                        fullscan.loglineAlignment = {
                            applicable: true,
                            anchors: lc.anchors,
                            drifted: lc.drifted,
                            note: lc.note,
                        };
                    }
                    await audit(io, p, 'project/check_fullscan', {
                        errors, warnings, promiseDrift: fullscan.promiseDrift?.drifted === true,
                        loglineDrift: lc.drifted?.length ?? 0,
                        xray: fullscan.xray ? fullscan.xray.drifted.length : 0,
                        signatureAction: fullscan.signatureAction ? fullscan.signatureAction.collapsed.length + fullscan.signatureAction.belowFloor.length : 0,
                    });
                }
                // ④ 派生面漂移对账（check 默认就跑，纯本地只报不修）：
                //   · 检索索引（派生物）落后于章节索引（权威源）——novel_search 会召不回这些章；
                //   · 风格基线落后（建基线后又写了几章）——对照带在漂移，该重建；
                //   · 各台账脏行（缺章号/非对象）——会被时间线守卫静默排除，指认出来。
                // 索引不可用时按「未建」处理（缺口=全部已写章，不谎报无缺口）；
                // 文案区分「未建索引」（正常状态，build 一次建齐）与「增量落后」（build 续建），
                // 同一数值两种成因，措辞分开免得未建索引的新书被全缺口长清单吓到。
                const { chapters: indexedChapters, ok: indexOk } = await readIndexedChapters(io, p);
                const styleBaseline = await io.readJson(p.styleBaseline).catch(() => null);
                const indexMissing = indexMissingChapters(novel, indexedChapters);
                const baselineLag = styleBaselineLag(novel, styleBaseline);
                const cognitionRows = (await io.readJson(p.cognition).catch(() => [])) ?? [];
                const ledgerIssues = ledgerStructuralIssues({
                    facts: inputs.facts ?? [], relations: inputs.relations ?? [], arcs: inputs.arcs ?? [],
                    foreshadows: inputs.foreshadows ?? [], pledges: inputs.pledges ?? [], cognition: cognitionRows,
                });
                const drift = {
                    indexMissing,
                    baselineLag,
                    ledgerIssues: ledgerIssues.length,
                    ok: indexMissing.length === 0 && baselineLag === 0 && ledgerIssues.length === 0,
                };
                return {
                    book, action: 'check',
                    continuity: { ok: c.ok, errors: c.stats.errors, warnings: c.stats.warnings, issues: c.issues },
                    drift,
                    ...(fullscan !== null ? { fullscan } : {}),
                    next: (c.ok
                        ? `一致性校验通过（${c.stats.chapters} 章 / ${c.stats.facts} 条账本 / ${c.stats.foreshadows} 条伏笔 / 死亡实体 ${c.stats.deaths}）。`
                        : `发现 ${c.stats.errors} 处硬伤、${c.stats.warnings} 处警告——修完再往后写；索引类问题可试 repair 对账。`)
                        + (drift.ok === false
                            ? `\n派生面漂移：${drift.indexMissing.length > 0
                                ? (indexOk
                                    ? `第${drift.indexMissing.slice(0, 8).join('、')}${drift.indexMissing.length > 8 ? '…' : ''}章未进检索索引（novel_search build 续建这几章）；`
                                    : `检索索引还没建过（已写 ${drift.indexMissing.length} 章均未入索引，属正常状态；novel_search build 一次建齐）；`)
                                : ''}${drift.baselineLag > 0 ? `风格基线落后 ${drift.baselineLag} 章（novel_style build 重建）；` : ''}${drift.ledgerIssues > 0 ? `${drift.ledgerIssues} 行台账缺章号/非对象（被时间线守卫静默排除，核对后补章号或删除）` : ''}`
                            : '')
                        + (fullscan !== null
                            ? (fullscan.ok
                                ? '\n全书深扫（线程自洽）通过 ✓'
                                : `\n全书深扫：${fullscan.errors} 处硬伤、${fullscan.warnings} 处警告——关系线/弧线停走或 hard 质量债未结，先看上面清单再往下写。`)
                                + (fullscan.xray?.drifted?.length > 0
                                    ? `\n横向体检（xray，20 章一段，词表＝${(typeof args.xrayKeywords === 'string' && args.xrayKeywords.trim() !== '') ? '你给的词' : '承诺书可核验条款词'}）：${fullscan.xray.drifted.map((d) => `第${d.from}–${d.to}章 密度 ${d.density}‰ ${d.direction === 'up' ? '高于' : '低于'}基线${typeof d.ratio === 'number' ? `（≈${d.ratio}× ${fullscan.xray.baseline}‰）` : '（基线为 0，倍数无意义）'}`).join('；')}——偏离本书题材设定的横向信号（词表来自本书自己的条款，不是拿别的题材套这本书）：核对全书大纲/承诺书，这些段是主动换线（改条款口径）还是跑偏了（往回收）。`
                                    : '')
                                + ((fullscan.signatureAction?.collapsed?.length > 0 || fullscan.signatureAction?.belowFloor?.length > 0)
                                    ? `\n招牌动作衰减（承诺书声明的招牌动作，每 20 章段密度）：${fullscan.signatureAction.segments.map((s) => `第${s.from}–${s.to}章 ${s.density}‰`).join('；')}——近零段 ${fullscan.signatureAction.collapsed.map((c) => `第${c.from}–${c.to}章（基线 ${c.baseline}‰）`).join('、')}${fullscan.signatureAction.belowFloor.length > 0 ? `；低于你开的下限 ${fullscan.signatureAction.belowFloor.length} 段` : ''}。招牌动作衰减到近零＝「词没换、心死了」（密度滑到基线 1/20 以下）：要么把招牌动作拉回大纲必写场景，要么确认这是主动收线（改承诺书声明口径）。`
                                    : '')
                            : ''),
                };
            }

            // promise —— 故事承诺书：写清「本书向读者承诺什么」，每次写章自动注入上下文
            if (args.action === 'promise') {
                await requireBook(io, book);
                const incoming = args.promise === undefined ? '' : String(args.promise).trim();
                if (incoming === '') {
                    const cur = (await io.readText(p.promise)) ?? '';
                    // 承诺条目状态机（0.21.x）：读出来就带状态——模型据此决定给哪条打勾
                    const states = promiseClauseStates(parsePromiseClauses(cur), { chapter: 0 });
                    return {
                        book, action: 'promise', promise: cur, hasPromise: cur.trim() !== '',
                        ...(states.length > 0
                            ? { promiseStates: states.map((s) => ({
                                text: s.text,
                                heading: s.heading,
                                status: s.status,
                                ...(Number.isInteger(s.deadline) ? { deadline: s.deadline } : {}),
                            })) }
                            : {}),
                    };
                }
                // 锚点改写留痕（承诺书与全书大纲同为门禁参照物）：覆盖已有承诺书时做
                // 结构 diff，方向性换血（如删除整段「绝不做的事」、题材词群替换）在回执
                // 与 audit（promise/save 的 anchorMajor/anchorNote）里点名，不拦。
                // 读时捕获版本（并发守卫）：承诺书是门禁参照物，读-改-写必须带基线版本——
                // 旧实现用 writeText(...,'auto')，那是「stat 完立刻写」，守卫窗口毫秒级，
                // 别人在读与写之间落的改动会被静默覆盖（AGENTS.md 点名的 H2 根因）。
                const { text: oldPromise, version: promiseVersion } = await io.readTextWithVersion(p.promise);
                const diff = anchorDiff({ oldText: oldPromise, newText: incoming });
                // 修订历史：覆写前把**旧全文**快照进台账（有旧版才记——首写无「上一版」可回）。
                // ⚠ 快照必须**先落盘、失败即中止覆写**（读时版本 + writeJsonAtVersion）：旧实现
                // 先覆盖 live 正文、再补快照且 .catch 吞错 → 快照失败时旧承诺书永久丢失，回执却
                // 还带着盘上并不存在的 promiseRevision.v（按它 restore 会报「没有 vN」）。
                const { value: curLedger, version: ledgerVersion } = await io.readJsonWithVersion(p.promiseRevisions);
                let revisions = Array.isArray(curLedger) ? curLedger : [];
                let revisionV = null;
                if ((oldPromise ?? '').trim() !== '') {
                    const nextRevisions = appendRevision(revisions, oldPromise, { source: 'promise', at: new Date().toISOString() });
                    revisionV = nextRevisions[nextRevisions.length - 1].v;
                    revisions = nextRevisions;
                    await io.writeJsonAtVersion(p.promiseRevisions, revisions, ledgerVersion); // 冲突/损坏 → 抛，live 承诺书一字未动
                }
                // #5 金手指形态诊断挂到承诺书写入点：承诺书刚写完＝诊断源刚齐（升级触发词×
                // 可计数机制词共现），此时亮灯比开书后才发现便宜得多。读 大纲/阶梯台账 同批
                // 喂 diagnoseGoldfinger（纯函数，不额外写盘）；只报信号不拦保存（创作主权）。
                const gfOutline = await io.readText(p.bookOutline).catch(() => '');
                const gfLadders = (await io.readJson(p.ladders).catch(() => [])) ?? [];
                const gf = diagnoseGoldfinger({ promise: incoming, outline: gfOutline, ladderLines: gfLadders });
                // 结构化清单 = 承诺书 Markdown 的**投影**（唯一真相是承诺书本身）：
                // 派得出就写（promise_review 直接可用），派不出也写空数组——**绝不保留**
                // 上一版清单（那是过期投影，会让兑现复核按旧清单出结论）。
                const derivedItems = promiseItemsFromMarkdown(incoming);
                await io.writeJson(p.readerPromises, { schemaVersion: 1, genre: 'custom', label: '手工承诺书', items: derivedItems });
                // live 承诺书：读时版本守卫写（期间被别人改过 → 响亮失败，不静默覆盖）
                try {
                    await io.writeTextAtVersion(p.promise, `${incoming}\n`, promiseVersion);
                } catch (error) {
                    if (!isVersionConflict(error)) throw error;
                    throw new Error('承诺书写入失败：期间被其他写入改动（版本冲突）——请重新读一遍承诺书再写');
                }
                await audit(io, p, 'promise/save', {
                    chars: incoming.replace(/\s/g, '').length,
                    ...(revisionV !== null ? { snapshotV: revisionV } : {}),
                    goldfinger: gf.risk,
                    ...(diff.applicable ? { anchorOverwritten: true, anchorMajor: diff.major, ...(diff.major ? { anchorNote: renderAnchorDiffSummary(diff) } : {}) } : {}),
                });
                return {
                    book, action: 'promise', promise: incoming, hasPromise: true,
                    ...(revisionV !== null ? { promiseRevision: { v: revisionV, revisions: revisionViews(revisions) } } : {}),
                    ...(gf.risk !== 'green' ? { goldfinger: { risk: gf.risk, countHits: gf.countHits, growthHits: gf.growthHits, nonNumericLadderLines: gf.nonNumericLadderLines } } : {}),
                    ...(diff.major ? { anchorDiff: { major: diff.major, charDelta: diff.charDelta, jaccard: diff.jaccard, volumes: diff.volumes, genreTerms: diff.genreTerms, selfDeclared: diff.selfDeclared }, note: `⚠️ ${renderAnchorDiffSummary(diff)}——承诺书是门禁参照物之一，本次方向性改写后，请同步核对全书大纲/可核验条款是否还在同一立意上` } : {}),
                    next: '承诺书已保存——之后每次写章都会随上下文包注入；正文若与承诺冲突，内容门禁/审稿环节会指出来。'
                        + (derivedItems.length === 0
                            ? ' ⚠ 未能从承诺书派生出结构化清单（「## 读者承诺清单」段写「- 条目」或「- id｜label：promise」即可派生；「## 可核验条款」段用行式「要素|关键词,关键词|每章最低命中」才进机判条款）——清单为空时 promise_review 与承诺条款机检不可用'
                            : '')
                        + (revisionV !== null ? `（改错可回退：novel_project promise_revisions 看历史 / promise_restore v=${revisionV} 回到上一版）` : '')
                        + (gf.risk === 'red' ? ` ⚠ ${gf.message}` : gf.risk === 'yellow' ? ` ⚠ ${gf.message}` : ''),
                };
            }
            if (args.action === 'promise_template') {
                const { novel } = await requireBook(io, book);
                // 闸门收紧 C：requireHumanProject 开着时「覆盖已有承诺书」是人工动作
                // （REST /projects/:id/promise/template）。承诺书是题材条款/xray 词表/guardrail
                // 的判据源（「尺子被搬走」），覆盖走人通道；**生成新承诺书**（无既有）不受影响。
                const existingHas = ((await io.readTextWithVersion(p.promise)).text ?? '').trim() !== '';
                if (existingHas && config.requireHumanProject === true) {
                    throw new Error(
                        `本书 requireHumanProject 已开：故事承诺书已存在，覆盖是人工动作——模型工具面不再放行。`
                        + `由用户在面板操作（或 REST POST /projects/<书>/promise/template，body 带 genre 可选）；`
                        + `旧版已存修订历史（promise_revisions 可查 / promise_restore 可回退）。`,
                    );
                }
                const value = await applyPromiseTemplate({
                    io, p, book, novel, genre: args.genre, allowOverwrite: args.force === true, actor: 'agent',
                });
                return value;
            }
            if (args.action === 'promise_review') {
                if (engine === null || engine === undefined) throw new Error('承诺兑现复核需要模型引擎；当前环境不可用');
                const { novel } = await requireBook(io, book);
                // 清单来源优先级：**① 当前承诺书现派生**（承诺书是唯一真相）→ ② reader-promises.json
                // 里的模板投影 → 都没有才报错。
                // 为什么 ① 在前：手工改写承诺书后，模板投影就是过期清单——按它复核会给出
                // 一套「按旧承诺」的结论，比不给结论更糟（M3 闭环修复：两条承诺书路径不再互斥）。
                const stored = await io.readJson(p.readerPromises);
                const storedItems = (stored !== null && typeof stored === 'object' && Array.isArray(stored.items)) ? stored.items : [];
                const storedValid = storedItems.length > 0
                    && typeof stored.genre === 'string' && typeof stored.label === 'string'
                    && storedItems.every((item) => typeof item?.id === 'string' && item.id !== ''
                        && typeof item?.label === 'string' && typeof item?.promise === 'string');
                const promiseText = (await io.readText(p.promise)) ?? '';
                const derivedItems = promiseItemsFromMarkdown(promiseText);
                let template;
                if (derivedItems.length > 0) {
                    template = {
                        genre: typeof stored?.genre === 'string' ? stored.genre : 'custom',
                        label: typeof stored?.label === 'string' ? stored.label : '手工承诺书',
                        items: derivedItems,
                    };
                } else if (storedValid) {
                    template = { genre: stored.genre, label: stored.label, items: storedItems };
                } else {
                    throw new Error('尚无结构化承诺清单可复核：手工承诺书里没有「## 读者承诺清单」段（也没有「## 可核验条款」段）——加一段即可复核；运行 promise_template 也能生成，但它会覆盖本书承诺书，请谨慎');
                }
                const ids = new Set(template.items.map((item) => item.id));
                if (ids.size !== template.items.length) throw new Error('承诺清单含重复 id，请重新运行 promise_template');
                const chapters = [];
                for (const key of Object.keys(novel.chapters ?? {}).sort((a, b) => Number(a) - Number(b))) {
                    const n = Number(key);
                    if (!Number.isInteger(n) || n < 1) continue;
                    const rec = novel.chapters[key];
                    const rel = chapterRelPath(rec, book);
                    if (rel === null) continue;
                    const content = await io.readText(rel);
                    if (content !== null && content.trim() !== '') chapters.push({ n, title: rec.title ?? `第${n}章`, content });
                }
                const selected = selectPromiseChapters(chapters, { from: args.from, to: args.to });
                const result = await engine.run('annotate', {
                    system: PROMISE_REVIEW_SYSTEM,
                    prompt: buildPromiseReviewPrompt({ template, chapters: selected }),
                    maxTokens: 4096, timeoutMs: 180000, signal: exec?.signal,
                });
                if (!result.ok) {
                    const failure = result.error ?? {};
                    throw new Error(`承诺兑现复核模型调用失败（${failure.code ?? 'ENGINE_FAILURE'}）：${failure.message ?? '未知错误'}${failure.advice ? `；${failure.advice}` : ''}`);
                }
                const review = parsePromiseReview(result.text, { template, chapters: selected });
                await audit(io, p, 'promise/review', {
                    from: selected[0].n, to: selected[selected.length - 1].n,
                    statuses: review.map((item) => item.status),
                });
                return {
                    book, action: 'promise_review', reviewedChapters: selected.map((chapter) => chapter.n), advisory: true,
                    promiseReview: review.map((item) => ({
                        id: item.id, label: item.label, status: item.status,
                        ...(item.chapter === null ? {} : { chapter: item.chapter }), quote: item.quote, advice: item.advice,
                    })),
                    next: '兑现复核仅供参考，不进入写章门禁、质量债或评分；证据不足的项会明确标为 uncertain。',
                };
            }
            // promise_revisions —— 承诺书修订历史（list 面）：看有哪些旧版、各自字数/来源/备注。
            // 只给紧凑视图（不带全文，别把 20 份承诺书灌进上下文）；要看某版全文走 promise_restore。
            if (args.action === 'promise_revisions') {
                await requireBook(io, book);
                const revisions = (await io.readJson(p.promiseRevisions).catch(() => [])) ?? [];
                const views = revisionViews(revisions);
                return {
                    book, action: 'promise_revisions',
                    promiseRevision: { revisions: views },
                    next: views.length === 0
                        ? '承诺书还没有修订历史（每次覆写前会把旧版快照进台账，目前无可回退版本）。'
                        : `承诺书共 ${views.length} 个旧版（v${views[views.length - 1].v}…v${views[0].v}）。要回到某版：novel_project promise_restore v=<版本号>（回退本身也是一次覆写，会再落一行，永远可再回退）。`,
                };
            }
            // promise_restore —— 把某版旧全文写回 live 承诺书（改错了回到上一版）。
            // 追加语义：写回前同样把**当前** live 全文快照进台账（回退可再撤销）；v 不存在 → 响亮失败。
            if (args.action === 'promise_restore') {
                await requireBook(io, book);
                if (!Number.isInteger(args.v) || args.v < 1) throw new Error('promise_restore 需要正整数 v（要回退到的旧版本号，见 promise_revisions）');
                const { value: curLedger, version: ledgerVersion } = await io.readJsonWithVersion(p.promiseRevisions);
                const revisions = Array.isArray(curLedger) ? curLedger : [];
                const target = getRevision(revisions, args.v);
                if (target === null) {
                    throw new Error(`承诺书没有 v${args.v} 这一版——先 promise_revisions 看有哪些版本（v${revisionViews(revisions).map((x) => x.v).join('、') || '（空）'}）`);
                }
                const curLive = (await io.readText(p.promise)) ?? '';
                // 回退前先快照当前 live（回退本身也是一次覆写）：有内容才记，避免空版噪声。
                // 快照先落盘（读时版本 + writeJsonAtVersion），失败即中止回退——live 还是原内容。
                let nextRevisions = revisions;
                let snapshotV = null;
                if (curLive.trim() !== '') {
                    nextRevisions = appendRevision(revisions, curLive, { source: 'promise-restore', note: `回退自 v${args.v}`, at: new Date().toISOString() });
                    snapshotV = nextRevisions[nextRevisions.length - 1].v;
                    await io.writeJsonAtVersion(p.promiseRevisions, nextRevisions, ledgerVersion);
                }
                const restored = target.content.endsWith('\n') ? target.content : `${target.content}\n`;
                // 不变量 6：承诺书 live 文件走读时版本守卫（并发覆写响亮失败），不许 auto。
                const live = await io.readTextWithVersion(p.promise);
                await io.writeTextAtVersion(p.promise, restored, live?.version ?? null);
                await audit(io, p, 'promise/restore', { toV: args.v, ...(snapshotV !== null ? { snapshotV } : {}) });
                return {
                    book, action: 'promise_restore', v: args.v,
                    promise: target.content, hasPromise: true,
                    ...(snapshotV !== null ? { promiseRevision: { v: snapshotV, revisions: revisionViews(nextRevisions) } } : {}),
                    next: `承诺书已回退到 v${args.v}（${target.chars} 字）。${snapshotV !== null ? `当前内容先快照为 v${snapshotV}，回退本身可再撤销。` : ''}`,
                };
            }
            // guardrail_seed —— 护栏自动派生（#1）：从大纲/世界书/人物卡派生可删改的默认护栏
            // （阶梯/可核验条款/弧线基线），只补缺不覆盖（作者删改即权威）。派生逻辑单一实现在
            // lib/tools/guardrail.js（纯函数在 lib/guardrail-seed.js）；首次写章若护栏全缺也会
            // 自动派生同一套，本动作是「源更新后手动重跑」的逃生口。
            if (args.action === 'guardrail_seed') {
                const { novel } = await requireBook(io, book);
                const r = await seedGuardrails({ io, p, novel });
                // 金手指形态诊断：同一次读源（承诺书+大纲+阶梯台账）顺带跑纯函数问诊——
                // 「升级触发×可计数机制」共现且无非数值线 → 红灯（正文会自动长成记账，
                // 四本真书样本）。只报信号不拦写作（创作主权在作者），红灯时处方进回执。
                const gfPromise = await io.readText(p.promise).catch(() => '');
                const gfOutline = await io.readText(p.bookOutline).catch(() => '');
                const gfLadders = (await io.readJson(p.ladders).catch(() => [])) ?? [];
                const gf = diagnoseGoldfinger({ promise: gfPromise, outline: gfOutline, ladderLines: gfLadders });
                const any = r.seeded.ladders || r.seeded.arcs || r.seeded.terms;
                return {
                    book, action: 'guardrail_seed',
                    guardrailSeed: {
                        seeded: r.seeded,
                        added: r.added,
                        notes: r.notes,
                        goldfinger: { risk: gf.risk, countHits: gf.countHits, growthHits: gf.growthHits, nonNumericLadderLines: gf.nonNumericLadderLines },
                    },
                    next: any
                        ? '护栏已派生（可删改）：阶梯=主线/设定兑现线，条款=世界书常驻设定词，弧线=人物卡开书基线——删掉某条即停用，后续写章简报与内容门禁会随台账生效。'
                        : '本次没有新增护栏（源未齐或已派生过/作者已管理）：' + (r.notes.length > 0 ? r.notes.join('；') : '源文件（大纲/世界书/人物卡）齐备后重跑本动作。')
                        + (gf.risk !== 'green' ? `\n⚠ ${gf.message}` : ''),
                };
            }
            if (args.action === 'preference') {
                await requireBook(io, book);
                const current = (await io.readJson(p.preferences)) ?? { schemaVersion: 1, scope: 'book', items: [] };
                if (args.preference !== undefined && args.preferenceId !== undefined) throw new Error('添加与删除不能同时进行：preference 与 preferenceId 只传一个');
                if (args.preferenceId !== undefined) {
                    const removed = removePreference(current, args.preferenceId, { confirmed: args.confirmed === true });
                    await io.writeJson(p.preferences, removed.document);
                    await audit(io, p, 'preference/remove', { id: removed.item.id });
                    return { book, action: 'preference', preferences: removed.document.items, preferenceCount: removed.document.items.length, next: `已删除偏好：${removed.item.text}` };
                }
                if (args.preference !== undefined) {
                    const added = addPreference(current, args.preference, { confirmed: args.confirmed === true, now: new Date().toISOString() });
                    if (added.added) {
                        await io.writeJson(p.preferences, added.document);
                        await audit(io, p, 'preference/add', { id: added.item.id });
                    }
                    return { book, action: 'preference', preferences: added.document.items, preferenceCount: added.document.items.length, next: added.added ? `已记住本书偏好：${added.item.text}` : '这条偏好已经存在，未重复记录' };
                }
                return { book, action: 'preference', preferences: current.items ?? [], preferenceCount: (current.items ?? []).length, next: '读取偏好不会新增记录；只有 confirmed:true 的明确请求才会写入。' };
            }
        },
        render: (_args, v) => textBlock(
            v.action === 'init'
                ? `已创建《${v.title}》（${v.genre}）。下一步：${v.next}`
                : v.action === 'phase'
                    ? renderPhaseBoard(v.phases, { current: phaseLabel(v.stage) })
                        + (v.breaker.length > 0
                            ? `\n\n熔断计数：${v.breaker.map((b) => `第${b.chapter}章 ×${b.count}`).join('、')}（≥3 即拒绝再写，改细纲或场景契约可解除）`
                            : '')
                        + (v.forced ? '\n（force 放行：入场条件未满足仍推进，已记审计）' : '')
                : v.action === 'repair'
                    ? `${v.next}`
                    : v.action === 'check'
                        ? `一致性校验：${v.continuity.ok ? '未发现硬伤 ✓' : `${v.continuity.errors} 处硬伤`}（${v.continuity.warnings} 处警告）\n`
                            + (v.continuity.issues.length === 0
                                ? '全部检查项通过。'
                                : v.continuity.issues.map((i) => `${i.severity === 'error' ? '✗' : '⚠'} [${i.where}] ${i.message}`).join('\n'))
                            + (v.fullscan !== undefined
                                ? `\n\n—— 全书深扫（${v.fullscan.errors} 错 / ${v.fullscan.warnings} 警）——\n`
                                    + (v.fullscan.issues.length === 0
                                        ? '线程自洽 ✓'
                                        : v.fullscan.issues.map((i) => `${i.severity === 'error' ? '✗' : '⚠'} [${i.code}] ${i.message}`).join('\n'))
                                : '')
                        : v.action === 'promise'
                            ? (v.hasPromise
                                ? `故事承诺书（${String(v.promise ?? '').replace(/\s/g, '').length} 字）：\n${v.promise}`
                                : '故事承诺书尚未建立——novel_project promise 写入后，每次写章都会注入上下文（承诺写了才有人看）。')
                                + (v.promiseRevision?.v !== undefined ? `\n\n已快照旧版 v${v.promiseRevision.v}（可回退）：${(v.promiseRevision.revisions ?? []).map((r) => `v${r.v}`).join('、')}` : '')
                                + (v.goldfinger && v.goldfinger.risk !== 'green'
                                    ? `\n⚠ 金手指形态诊断（${v.goldfinger.risk}）：升级/变强绑在「可计数/可举证机制」上（计数词 ${v.goldfinger.countHits} 处、成长词 ${v.goldfinger.growthHits} 处、非数值线 ${v.goldfinger.nonNumericLadderLines} 条）——正文会自动收敛成记账。处方见回执 next（把升级触发改成「付不可逆代价」或补一条非数值主弧）。`
                                    : '')
                                + (typeof v.note === 'string' ? `\n\n${v.note}` : '')
                            : v.action === 'promise_template'
                                ? `${v.next}\n\n${v.promise}`
                                : v.action === 'promise_review'
                                    ? `承诺兑现复核（第 ${(v.reviewedChapters ?? []).join('、')} 章；仅建议，不影响门禁）\n${(v.promiseReview ?? []).map((item) => `- ${item.label}：${item.status}${item.chapter === undefined ? '' : `（第${item.chapter}章）`}${item.quote ? `\n  证据：${item.quote}` : ''}${item.advice ? `\n  建议：${item.advice}` : ''}`).join('\n')}`
                                : v.action === 'promise_revisions'
                                    ? `${v.next}\n${(v.promiseRevision?.revisions ?? []).length === 0 ? '（无旧版）' : (v.promiseRevision.revisions ?? []).map((r) => `- v${r.v}：${r.chars} 字${r.at ? ` · ${r.at}` : ''}${r.source ? ` · ${r.source}` : ''}${r.note ? ` · ${r.note}` : ''}`).join('\n')}`
                                    : v.action === 'promise_restore'
                                        ? `${v.next}\n\n承诺书现文（v${v.v}）：\n${v.promise}`
                                        : v.action === 'guardrail_seed'
                                            ? `${v.next}\n${(v.guardrailSeed?.notes ?? []).filter((n) => n !== '').map((n) => `· ${n}`).join('\n')}`
                                            + ((v.guardrailSeed?.goldfinger && v.guardrailSeed.goldfinger.risk !== 'green')
                                                ? `\n⚠ 金手指形态诊断（${v.guardrailSeed.goldfinger.risk}）：升级触发绑在可计数/可举证机制上、且无非数值主弧——正文会自动收敛成记账。建议开书前把升级触发改成「付不可逆代价」或补一条非数值主弧（关系/立场/认知）。`
                                                : '')
                                        : v.action === 'preference'
                                            ? `${v.next}\n${(v.preferences ?? []).length === 0 ? '（本书尚无长期偏好）' : v.preferences.map((item) => `- ${item.id}：${item.text}`).join('\n')}`
                            : v.action === 'set_stage'
                                ? String(v.next ?? '')
                                // render 抛错＝宿主把**整次输出判无效**（模型拿不到回执数据，define-tool.js
                                // 头部同类缺陷）——新增 action 必须在这里补分支，别让它们漏进 status 兜底。
                                : v.action === 'chars'
                                    ? `每章字数口径：${v.charMin}–${v.charMax} 字${v.charLimits ? `（自定义 ${v.charLimits}）` : ''}\n${v.next}`
                                    : v.action === 'platform'
                                        ? `本书平台：${v.platform ?? '未设置'}；生效字数 ${v.charMin}–${v.charMax} 字\n${v.next}`
                                        : v.action === 'rollback'
                                            ? `回退${v.executed === true ? '已执行' : '计划'}：到第${v.to}章（${v.rollbackPlan?.archived?.length ?? 0} 章归档为旧线）\n${(v.brief ?? []).join('\n')}\n${v.next ?? ''}`
                                            : v.action === 'rollback_cancel'
                                                ? `撤销回退：${v.canceled === true ? '已还原 novel.json（归档标记清除）' : '无可撤销记录'}\n${v.next ?? ''}`
                                                : v.action === 'backup'
                                                    ? `已创建状态快照 ${v.backup.id}：${v.backup.fileCount} 个文件 / ${v.backup.chars} 字符（${v.backup.reason}）${v.backup.pruned > 0 ? `；清理旧快照 ${v.backup.pruned} 份` : ''}\n可用 novel_project action=backups 查看，action=backup_restore backupId=${v.backup.id} 恢复。`
                                                    : v.action === 'backups'
                                                        ? `书稿快照（${(v.backups ?? []).length} 份，最新在前）：\n`
                                                            + ((v.backups ?? []).length === 0
                                                                ? '（暂无快照——novel_project action=backup 创建）'
                                                                : v.backups.map((b) => `- ${b.id} · ${b.at} · ${b.reason}${b.tag ? ` · ${b.tag}` : ''} · ${b.fileCount} 文件 / ${b.chars} 字符`).join('\n'))
                                                        : v.action === 'backup_restore'
                                                            ? `已从快照 ${v.backup.id} 恢复 ${v.backup.restored} 个文件`
                                                                + (v.backup.skipped?.length ? `（缺失跳过 ${v.backup.skipped.length} 个）` : '')
                                                                + (v.backup.preBackupId ? `；恢复前状态已另存快照 ${v.backup.preBackupId}` : '')
                                                            : v.action === 'trash'
                                                                ? `回收站（${(v.trash ?? []).length} 条）：\n`
                                                                    + ((v.trash ?? []).length === 0
                                                                        ? '（空）'
                                                                        : v.trash.map((t) => `- ${t.id} · ${t.at} · ${t.kind} · ${t.label}`).join('\n'))
                                                                    + `\n书稿快照（${(v.backups ?? []).length} 份）：${(v.backups ?? []).length === 0 ? '无' : v.backups.map((b) => b.id).join('、')}`
                                                                : v.action === 'trash_restore'
                                                                    ? `${v.trashRestore.restored ? '已恢复' : '未恢复'}（${v.trashRestore.kind}）：${v.trashRestore.note}`
                                                                    : v.action === 'trash_purge'
                                                                        ? `回收站清理：移除 ${v.trashPurged.removed} 条，保留 ${v.trashPurged.kept} 条${v.trashPurged.note ? `（${v.trashPurged.note}）` : ''}`
                                                                        : `《${v.title}》 stage=${v.stage}；章节 ${v.chapters?.length ?? 0}；账本 ${v.factCount} 条；未回收伏笔 ${v.openForeshadows}。`
                                                    + (v.paths !== undefined
                                                        ? `\n书稿路径（工作区相对，别再 find/glob 猜）：根目录 ${v.paths.root}｜正文 ${v.paths.chapters}｜大纲 ${v.paths.bookOutline}｜细纲 ${v.paths.outlineDir}｜人物 ${v.paths.castDir}｜设定 ${v.paths.settingsDir}｜账本 ${v.paths.ledgerDir}`
                                                        : '')
        ),
    });
}
