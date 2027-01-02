// lib/server-routes/chapters.js — 章节路由（目录 / 读正文 / 保存 / 一键写章占位 /
// 一键润色 / 一键机械校对）。
//
// 从 server-api.js 按域拆出；每条路由的入口条件、响应体逐字保留。
// fence 校验已中央收口到 server-api.js 派发层（2026-10-28），路由内不再各自检查。
// runChapterRevision 是 polish/proofread 共用的实现（原样从 registerServerApi 内搬出）。
//
// ⚠️ POST /chapters/:no（面板「💾 保存」）**必须走 lib/chapter-commit.js 那条唯一提交链**：
// 它曾是全插件唯一的旁路——任意字数（含 0 字）都能落盘并写进 novel.json.chars，
// 机审/内容门禁/账本/审计全被绕空，「代码强制 > 提示词自觉」在这条路上不成立。
// 现在面板与模型共用同一套判定，只在**流程门禁**（细纲是否已批准）上分道：
// 人手工改稿不该被「先写细纲」拦住，但内容级判定（字数/重复/死人复活/泄底）一条不让。

import { runChapterGates, isGateRejection } from '../chapter-commit.js';
import { normalizeQuotes } from '../punctuation.js';
import { applyFactUpdates, parseFactLines, parseFactEvidence } from '../ledger.js';
import { parseCognitionLines } from '../cognition.js';
import { fireLedgerExtract } from '../ledger-extract.js';
import { accumulateDebt } from '../quality-debt.js';
import { indexChapters, fireVecBackfill } from '../index-store.js';
import { unarchiveChapter } from '../rollback-tx.js';
import { chapterImpactReport, chapterSourceRefs } from '../impact-io.js';
import { reviewAnnotations, setAnnotationStatus, tryReanchorChapterAnnotations } from '../annotation-io.js';
import { ANNOTATION_STATUSES } from '../annotations.js';
import { polishIssues } from '../engine-tasks.js';
import { approveOutline } from '../outline-approve.js';
import { createBackup } from '../backup-io.js';
// 提交事务日志（与写章链/提案应用同一份）：面板存章也是一条写路径，
// 崩溃在 novel.json 之后、账本之前同样会丢账本增量——三条写路径统一口径。
import { writeCommitIntent, safeClearCommitIntent, recoverCommitJournal } from '../commit-journal.js';

/**
 * 发布前把模型拉进回路（D1 的 REST 面）。
 *
 * 两个端点共用一条实现：polish=按病灶清单整章改写，proofread=机械校对。
 * 三条纪律：
 *   ① 产物一律是**提案**（用户点「应用」才生成新版本）——旁路不能成为绕过提案制的后门；
 *   ② 引擎失败回**人话**（code + message + advice）+ 语义化状态码，不再裸 501；
 *   ③ actor 记 'user'——这是面板按钮触发的，不是模型自己发起的。
 */
async function runChapterRevision(req, res, bookId, chapterNo, mode, api) {
    const { engine, config, writeJson, readJsonBody, fail, failError, locateBook, store, sectionOf, parseBanRules, runRevisionTask, validSessionId, requestSession, runIdempotent, validInvocationNonce, hasInvocationNonce } = api;
    // 章节号同款守卫（R3 的 polish/proofread 半边）：NaN/小数以前靠「查不到章节记录 →
    // NO_CHAPTER」兜底才没出事，但那依赖「先查记录、后拼路径」的顺序——形状校验就该在入口。
    if (!Number.isInteger(chapterNo) || chapterNo < 1) return fail(res, 400, 'BAD_CHAPTER', '章节号必须为正整数');
    // 请求形状校验先于引擎 503（与 draft-batch 同款纪律：4xx 不该被 503 抢答）
    let body;
    try { body = await readJsonBody(req); }
    catch (error) { return failError(res, error); }
    if (body.session !== undefined && typeof body.session === 'string' && body.session !== ''
        && !validSessionId(body.session)) {
        return fail(res, 400, 'INVALID_FIELD', 'session id 形状不合式');
    }
    if (body.invocationNonce !== undefined && !validInvocationNonce(body.invocationNonce)) {
        return fail(res, 400, 'INVALID_NONCE', 'invocationNonce 须为 8–128 位字母、数字、下划线或连字符');
    }
    if (body.guidance !== undefined && typeof body.guidance !== 'string') {
        return fail(res, 400, 'INVALID_FIELD', 'guidance 必须是字符串');
    }
    if (body.selectedIssueIds !== undefined && (!Array.isArray(body.selectedIssueIds)
        || body.selectedIssueIds.some((id) => typeof id !== 'string' || id === ''))) {
        return fail(res, 400, 'INVALID_FIELD', 'selectedIssueIds 必须是非空字符串组成的数组');
    }
    if (body.chapterVersion !== undefined && !Number.isInteger(body.chapterVersion)) {
        return fail(res, 400, 'INVALID_FIELD', 'chapterVersion 必须是整数');
    }
    if (engine === null) {
        return fail(res, 503, 'ENGINE_UNAVAILABLE', '模型引擎未就绪：本进程没有可用的模型服务');
    }
    try {
        // 会话跟书走：同书多根并存时按 sessions 归属选拷贝（与列表端同判据），
    // 否则面板书卡显示 A 拷贝、引擎却改到 B 拷贝
        const found = await locateBook(bookId, { session: requestSession(req, body) });
        if (!found) return fail(res, 404, 'NOT_FOUND', '书不存在');
        const { fsio } = found;
        const novel = JSON.parse(found.text);
        const rec = novel.chapters?.[String(chapterNo)];
        const recRel = store.chapterRelPath(rec, bookId);
        if (!recRel) return fail(res, 400, 'NO_CHAPTER', `第${chapterNo}章尚未保存，无可修订内容`);
        const content = (await fsio.readText(recRel).catch(() => null)) ?? '';
        if (content.trim() === '') return fail(res, 400, 'EMPTY_CHAPTER', `第${chapterNo}章正文为空`);

        const p = store.pathsFor(bookId);
        const outline = (await fsio.readText(p.chapterOutline(chapterNo)).catch(() => null)) ?? '';
        const allIssues = mode === 'polish'
            ? (await reviewAnnotations(fsio, p, {
                chapter: chapterNo, version: rec.latest, content,
                freshIssues: polishIssues(content, { top: Math.max(1, config.scanTopK) }),
            })).filter((issue) => issue.status === 'open')
            : [];
        const guidance = typeof body.guidance === 'string' ? body.guidance.trim() : '';
        let issues = allIssues;
        if (mode === 'polish' && body.selectedIssueIds !== undefined) {
            if (body.chapterVersion !== rec.latest) {
                return fail(res, 409, 'STALE_REVIEW', `审稿项基于 v${body.chapterVersion}，当前已是 v${rec.latest}——请重新读取审稿项`);
            }
            const selected = new Set(body.selectedIssueIds);
            const known = new Set(allIssues.map((issue) => issue.id));
            const unknown = [...selected].filter((id) => !known.has(id));
            if (unknown.length > 0) return fail(res, 409, 'STALE_REVIEW', '部分审稿项已变化，请重新读取后再选择');
            issues = allIssues.filter((issue) => selected.has(issue.id));
            if (issues.length === 0 && guidance === '') {
                return fail(res, 400, 'EMPTY_REVIEW_SELECTION', '至少勾选一条审稿项，或填写作者指导；未选意见不会进入提示词');
            }
        }
        const banSection = sectionOf(outline, ['本章禁止偏离项', '禁止偏离']);
        const forbidden = mode === 'polish' ? parseBanRules(banSection).banned : [];

        const invocation = await runIdempotent({
            io: fsio, p, nonce: body.invocationNonce, operation: `chapter-${mode}`,
            payload: {
                chapter: chapterNo, version: rec.latest,
                selectedIssueIds: body.selectedIssueIds === undefined ? null : [...body.selectedIssueIds].sort(), guidance,
            },
            shouldCache: (result) => result.ok === true,
            execute: () => runRevisionTask(engine, fsio, bookId, {
                mode, chapter: chapterNo, title: rec.title, content, issues, forbidden, guidance, actor: 'user',
                names: Array.isArray(novel.cast) ? novel.cast : [],
                sessionId: typeof body.session === 'string' && body.session !== '' ? body.session : undefined,
                sessionCandidates: Array.isArray(novel.sessions) ? novel.sessions.filter((s) => typeof s === 'string' && s !== '') : [],
            }),
        });
        const result = invocation.value;

        if (!result.ok) {
            const code = result.error?.code ?? 'ENGINE_FAILURE';
            const status = code === 'ENGINE_UNAVAILABLE' ? 503
                : code === 'NO_ROUTE' ? 409
                    : code === 'GUARD_BLOCKED' ? 422
                        : code === 'ABORTED' ? 499
                            : 502;
            return writeJson(res, status, {
                ok: false,
                error: { code, message: result.error?.message ?? '引擎调用失败', advice: result.error?.advice ?? '' },
                value: {
                    mode, chapter: chapterNo, attempts: result.attempts,
                    blocked: result.blocked ?? null,
                    warnings: result.warnings ?? [],
                },
            });
        }
        const receiptStored = invocation.receiptStored === true;
        const receiptFailed = hasInvocationNonce(body.invocationNonce) && !receiptStored;
        return writeJson(res, 200, {
            ok: true,
            value: {
                mode: result.mode, chapter: result.chapter, proposalId: result.proposalId,
                replayed: invocation.replayed,
                receiptStored,
                chars: result.chars, deltaChars: result.deltaChars,
                attempts: result.attempts,
                route: result.route === null ? null : { provider: result.route.provider, model: result.route.model, source: result.route.source },
                warnings: receiptFailed
                    ? [...(result.warnings ?? []), '幂等回执写入失败：本次结果已返回；同键重试可能重新执行本次生成，请先核对提案状态']
                    : result.warnings,
                next: `提案 ${result.proposalId} 已登记——到「待批准提案」里点应用才生成新版本`,
            },
        });
    } catch (error) {
        return failError(res, error);
    }
}

/**
 * @param {object} req 请求
 * @param {object} res 响应
 * @param {string[]} segments 路径段
 * @param {object} api 共享依赖（http 基元 + workspace 索引 + 库）
 * @returns {Promise<boolean>} 是否已处理
 */
export async function handle(req, res, segments, api) {
    const {
        writeJson, readJsonBody, fail, failError, safeDecode, validBookId, locateBook, parseQuery, requestSession,
        store, config, versioning, updateJson, isVersionConflict, auditLine, engine,
    } = api;

    // GET /projects/:id/chapters — 章节目录（听书 / 列表用）
    if (req.method === 'GET' && segments[0] === 'projects' && segments[2] === 'chapters' && segments.length === 3) {
        const bookId = safeDecode(segments[1]);
        if (!validBookId(bookId)) { fail(res, 400, 'BAD_BOOK', 'invalid book id'); return true; }
        try {
            // ?session= 归属判据与列表端一致：多根同名书时定位到本会话名下的那份
            const session = requestSession(req);
            const found = await locateBook(bookId, { session });
            if (!found) { fail(res, 404, 'NOT_FOUND', '书不存在'); return true; }
            const { text } = found;
            const novel = JSON.parse(text);
            const list = Object.entries(novel.chapters ?? {})
                .map(([no, rec]) => ({
                    no: Number(no),
                    title: rec?.title ?? `第 ${no} 章`,
                    chars: rec?.chars ?? 0,
                    version: rec?.latest ?? 0,
                }))
                .sort((a, b) => a.no - b.no);
            writeJson(res, 200, { ok: true, value: list });
        } catch (error) {
            failError(res, error);
        }
        return true;
    }

    // GET /projects/:id/chapters/:no — 读章节正文
    if (req.method === 'GET' && segments[0] === 'projects' && segments[2] === 'chapters' && segments.length === 4) {
        const bookId = safeDecode(segments[1]);
        if (!validBookId(bookId)) { fail(res, 400, 'BAD_BOOK', 'invalid book id'); return true; }
        const chapterNo = Number(segments[3]);
        // 与 POST 同款守卫：NaN 当键查恒返回空串，看着像「这章没内容」，
        // 而真相是请求写错了——响亮 400 比静默空值好。
        if (!Number.isInteger(chapterNo) || chapterNo < 1) { fail(res, 400, 'BAD_CHAPTER', '章节号必须为正整数'); return true; }
        try {
            const session = requestSession(req);
            const found = await locateBook(bookId, { session });
            if (!found) { fail(res, 404, 'NOT_FOUND', '书不存在'); return true; }
            const { fsio, text } = found;
            const novel = JSON.parse(text);
            const rec = novel.chapters?.[String(chapterNo)];
            // 章节记录 schema 只认 path / files[].file（都含书目前缀）——
            // 0.13.1 曾读不存在的 rec.file 还另拼一层 bookId/正文/ → 阅读器恒空。
            const rel = store.chapterRelPath(rec, bookId);
            if (!rel) { writeJson(res, 200, { ok: true, value: '' }); return true; }
            const content = await fsio.readText(rel).catch(() => '');
            writeJson(res, 200, { ok: true, value: content ?? '' });
        } catch (error) {
            failError(res, error);
        }
        return true;
    }

    // GET /projects/:id/chapters/:no/impact — 前章改动影响清单（只读，不自动改后章）
    if (req.method === 'GET' && segments[0] === 'projects' && segments[2] === 'chapters' && segments[4] === 'impact' && segments.length === 5) {
        const bookId = safeDecode(segments[1]);
        if (!validBookId(bookId)) { fail(res, 400, 'BAD_BOOK', 'invalid book id'); return true; }
        const chapterNo = Number(segments[3]);
        if (!Number.isInteger(chapterNo) || chapterNo < 1) { fail(res, 400, 'BAD_CHAPTER', '章节号必须为正整数'); return true; }
        try {
            const found = await locateBook(bookId, { session: requestSession(req) });
            if (!found) { fail(res, 404, 'NOT_FOUND', '书不存在'); return true; }
            const novel = JSON.parse(found.text);
            if (!novel.chapters?.[String(chapterNo)]) { fail(res, 404, 'NO_CHAPTER', `第${chapterNo}章尚未保存`); return true; }
            const value = await chapterImpactReport(found.fsio, store.pathsFor(bookId), bookId, novel, chapterNo);
            writeJson(res, 200, { ok: true, value });
        } catch (error) { failError(res, error); }
        return true;
    }

    // GET /projects/:id/chapters/:no/review-issues — 稳定 ID 的可勾选审稿项（零 token）
    if (req.method === 'GET' && segments[0] === 'projects' && segments[2] === 'chapters' && segments[4] === 'review-issues' && segments.length === 5) {
        const bookId = safeDecode(segments[1]);
        if (!validBookId(bookId)) { fail(res, 400, 'BAD_BOOK', 'invalid book id'); return true; }
        const chapterNo = Number(segments[3]);
        if (!Number.isInteger(chapterNo) || chapterNo < 1) { fail(res, 400, 'BAD_CHAPTER', '章节号必须为正整数'); return true; }
        try {
            const found = await locateBook(bookId, { session: requestSession(req) });
            if (!found) { fail(res, 404, 'NOT_FOUND', '书不存在'); return true; }
            const novel = JSON.parse(found.text);
            const rec = novel.chapters?.[String(chapterNo)];
            const rel = store.chapterRelPath(rec, bookId);
            const content = rel === null ? null : await found.fsio.readText(rel);
            if (!content || content.trim() === '') { fail(res, 400, 'NO_CHAPTER', `第${chapterNo}章没有可审稿正文`); return true; }
            const issues = await reviewAnnotations(found.fsio, store.pathsFor(bookId), {
                chapter: chapterNo, version: rec.latest, content,
                freshIssues: polishIssues(content, { top: Math.max(1, config.scanTopK) }),
            });
            writeJson(res, 200, { ok: true, value: { chapter: chapterNo, version: rec.latest, issues } });
        } catch (error) { failError(res, error); }
        return true;
    }

    // POST /projects/:id/chapters/:no/annotations/:id — 显式解决、重开或标记失效。
    if (req.method === 'POST' && segments[0] === 'projects' && segments[2] === 'chapters' && segments[4] === 'annotations' && segments.length === 6) {
        const bookId = safeDecode(segments[1]);
        const chapterNo = Number(segments[3]);
        const annotationId = safeDecode(segments[5]);
        if (!validBookId(bookId) || !Number.isInteger(chapterNo) || chapterNo < 1 || annotationId === '') {
            fail(res, 400, 'BAD_ANNOTATION', '书、章节或批注 id 不合式'); return true;
        }
        let body;
        try { body = await readJsonBody(req); } catch (error) { failError(res, error); return true; }
        if (!ANNOTATION_STATUSES.includes(body.status)) {
            fail(res, 400, 'BAD_ANNOTATION_STATUS', 'status 必须是 open / resolved / stale'); return true;
        }
        try {
            const found = await locateBook(bookId, { session: requestSession(req, body) });
            if (!found) { fail(res, 404, 'NOT_FOUND', '书不存在'); return true; }
            const annotation = await setAnnotationStatus(found.fsio, store.pathsFor(bookId), {
                chapter: chapterNo, id: annotationId, status: body.status,
            });
            writeJson(res, 200, { ok: true, value: { annotation } });
        } catch (error) {
            if (/批注不存在/.test(String(error?.message ?? error))) fail(res, 404, 'ANNOTATION_NOT_FOUND', String(error.message));
            else failError(res, error);
        }
        return true;
    }

    // POST /projects/:id/chapters/:no — 保存章节（面板「💾 保存」）
    // 判定段与 novel_write_chapter **共用同一个函数**（runChapterGates：机审/账本/内容门禁/
    // 禁项/熔断，只豁免流程门禁）；写段留在这里——版本号必须在 updateJson 的冲突重放里算，
    // 两个面板同时存同一章不能撞车（commitChapter 的写段没有这个重放，不能直接借用）。
    // 被门禁拦下 → 409 + 原文，面板给「仍要保存（记审计）」的二次确认。
    if (req.method === 'POST' && segments[0] === 'projects' && segments[2] === 'chapters' && segments.length === 4) {
        const bookId = safeDecode(segments[1]);
        if (!validBookId(bookId)) { fail(res, 400, 'BAD_BOOK', 'invalid book id'); return true; }
        const chapterNo = Number(segments[3]);
        if (!Number.isInteger(chapterNo) || chapterNo < 1) { fail(res, 400, 'BAD_CHAPTER', '章节号必须为正整数'); return true; }
        let body;
        try {
            body = await readJsonBody(req);
        } catch (error) {
            failError(res, error);
            return true;
        }
        const rawContent = String(body.text ?? '');
        if (rawContent.trim() === '') {
            // 旧实现在这里连校验都没有：编辑器空稿一存 → 0 字章节落盘 + 索引登记 + 版本 +1
            fail(res, 400, 'EMPTY_CHAPTER', '正文为空——面板保存不写空版本（要清掉这一章请走删除/提案）');
            return true;
        }
        // 引号规范（GB/T 15834—2011）：面板人工保存与写章链同一道闸。判定段内部
        // 也会再转一次（幂等），这里先转是为了落盘/冲突比较/响应回显用同一份文本；
        // 转换数经 judged.softWarnings 可见，不静默。
        const content = normalizeQuotes(rawContent).text;
        try {
            // 保存跟读同源：body.session（客户端 saveChapter 会带上）归属判据选拷贝
            const found = await locateBook(bookId, { session: requestSession(req, body) });
            if (!found) { fail(res, 404, 'NOT_FOUND', '书不存在'); return true; }
            const { fsio, text } = found;
            const novel = JSON.parse(text);
            store.migrateNovel(novel);   // 旧书借这次写盘补上 schemaVersion 与结构锚点
            const prev = novel.chapters?.[String(chapterNo)];
            // 标题：旧实现一律写「第 N 章」，面板每存一次就把真标题抹掉一次
            // （chapterRecord 的 title 无兜底，旧值直接丢）。人工保存没给标题就沿用原标题。
            const given = typeof body.title === 'string' ? body.title.trim() : '';
            const placeholder = given === '' || given === `第 ${chapterNo} 章`;
            const title = placeholder ? (prev?.title ?? `第 ${chapterNo} 章`) : given;
            const force = body.force === true;
            // 账本入参（P3）：面板人工改稿与模型写章**同形同解析**——人把「他死了」改成
            // 「他没死」，账本必须跟着动，否则下一章内容门禁按旧世界线拦人且无法自愈。
            // 三个字段都可缺省（旧面板不发 body 也不受影响）：缺省时 updates 为空，
            // 判定段会照旧落 no-ledger-suspect 债，并在回执里明确「账本没动」。
            let updates = [];
            let evidences = [];
            let cognitions = [];
            const cogDropped = [];
            try {
                updates = parseFactLines(body.facts_updates);
                evidences = parseFactEvidence(body.facts_evidence, { updates });
                // 与工具面同款：onDropped 带出剔除告警（「读者|不知道」不记账）——
                // 不传回调 = 静默剔除，面板存的认知行丢了没有任何提示。
                cognitions = parseCognitionLines(body.cognition_updates, (msg) => cogDropped.push(msg));
            } catch (error) {
                fail(res, 400, 'BAD_LEDGER', String(error?.message ?? error));
                return true;
            }
            // 判定段（不过就 throw，由下面的 isGateRejection 分 409/500）
            // 字数口径与工具面同源：本书自定义区间 > 平台 > 插件默认。面板保存和模型写章
            // 走的是同一个 runChapterGates，配置不同源就会「同样一版字，人存得进、机器拒」。
            const judged = await runChapterGates({
                config: store.effectiveCharConfig(config, novel).config,
                io: fsio, p: store.pathsFor(bookId), book: bookId, novel, n: chapterNo,
                content, castNames: [], updates, evidences, cognitions, force, committedBy: 'user', stageGate: false,
                // 人工保存不驱动熔断也不受其锁死（skipBreaker）：熔断解锁条件（聊天里
                // approve 细纲）对人工编辑不可达也无意义；模型/批量路径不带此参，行为不变。
                skipBreaker: true,
            });
            const sourceRefs = await chapterSourceRefs(fsio, store.pathsFor(bookId), bookId, novel, chapterNo, content, {
                basis: judged.basis, facts: judged.facts, foreshadows: judged.foreshadows,
            });
            // 写前状态快照（旁路：失败不阻断保存）
            try {
                await createBackup(fsio, store.pathsFor(bookId), { reason: `auto:rest-save:${chapterNo}`, tag: 'auto' });
            } catch { /* 快照失败不阻断面板保存 */ }
            // 读时捕获版本 + 冲突重放：版本号（prev.latest + 1）必须从**重读后的
            // 最新索引**推出来。原实现是「先读一次 → 末尾 writeTextIfVersion」，
            // 而那是写前一刻才 stat，版本永远匹配 —— 读-改-写窗口里别人刚落的
            // 新版本会被抹掉，还会算出同一个 vN 覆盖别人的正文文件。
            let rec;
            let savedNovel = null;
            // 上次提交（写章 / 提案应用 / 上次面板保存）若崩溃在半途，先恢复 pending 意图
            // 再存本次——否则本次写新意图会把旧意图覆盖掉（未落盘的账本增量静默丢失）。
            // 恢复冲突/日志损坏会响亮抛错，不静默跳过。
            const journalNotes = await recoverCommitJournal({ io: fsio, p: store.pathsFor(bookId), book: bookId });
            let intentWritten = false;
            await updateJson(fsio, `${bookId}/novel.json`, async (latest) => {
                if (latest === undefined) throw new Error(`书目不存在：${bookId}`);
                store.migrateNovel(latest);
                const prevLatest = latest.chapters?.[String(chapterNo)];
                // 版本号统一走 versioning.nextVersion（唯一入口，见 lib/versioning.js 的约定）：
                // 这里原本内联「latest + 1」，是第三个绕过统一入口的地方。索引里的 latest 一旦
                // 缺失或破损（手工编辑过 novel.json、repair 之前的旧索引），而磁盘上其实已有 v1，
                // 就会算出同一个 v1 → writeText 以 create 撞车 → 用户看到 500 IO_FAILURE，
                // 而真相只是版本号算重了。按磁盘上的真实文件名取最大版本号才是唯一真相。
                const names = (prevLatest?.files ?? []).map((f) => f.file.split('/').pop() ?? '');
                const version = versioning.nextVersion(names, chapterNo);
                const rel = `${bookId}/正文/${versioning.chapterFileName(chapterNo, title, version)}`;
                try {
                    await fsio.writeText(rel, `${content.trimEnd()}\n`, 'create');    // 永不覆盖已有版本
                } catch (error) {
                    // 撞上自己上一轮重放写的那一份（逐字相同）→ 认领；否则是别人的版本
                    if (!isVersionConflict(error) || (await fsio.readText(rel)) !== `${content.trimEnd()}\n`) throw error;
                }
                // 提交意图前置（与写章链/提案应用同一事务日志）：账本回写在 novel.json 之后，
                // 崩溃窗口靠 minVersion 恢复——新版本没落索引则意图作废，账本不先行。
                intentWritten = await writeCommitIntent(fsio, store.pathsFor(bookId), {
                    book: bookId,
                    chapter: chapterNo,
                    groundedUpdates: judged.groundedUpdates ?? [],
                    cognitions: judged.cognitionResult?.added ?? [],
                    now: judged.now ?? new Date().toISOString(),
                    minVersion: version,
                });
                rec = store.chapterRecord(prevLatest, {
                    title, version, file: rel,
                    // 字数口径与机审同源（先剥 markdown 强调再数）——旧实现直接数原文，
          // 一章 188 个 `*` 被算成 188 字，面板显示的篇幅比读者看到的虚高。
                    chars: judged.auditResult.chars,
                    sourceRefs,
                });
                if (!latest.chapters) latest.chapters = {};
                latest.chapters[String(chapterNo)] = rec;
                // 回退收敛（与 commitChapter 同语义）：面板保存 = 作者对第 n 章的改写，
                // 若该章还在回退归档里，这次保存让它回到现行线。
                unarchiveChapter(latest, chapterNo);
                // 跨章节奏状态（②）：面板人工保存也占一章的节奏额度——人改的稿
                // 照样进冷却矩阵与档位统计，否则面板存的几章在节奏体检里是隐形的
                // （模型面算得到、面板面算不到，同一本书两套节奏账）。
                const paceRec = judged.pacing?.record;
                if (paceRec !== undefined && paceRec !== null) {
                    if (!latest.pacing || typeof latest.pacing !== 'object') latest.pacing = {};
                    if (!latest.pacing.chapters || typeof latest.pacing.chapters !== 'object') latest.pacing.chapters = {};
                    latest.pacing.chapters[String(chapterNo)] = paceRec;
                }
                // 面板保存与写章链同源：有债记账，没债清旧账。否则人工重写干净后，
                // novel_quality 仍会显示上一版的债。
                // 「怎么覆盖」不在这重写——与 commitChapter 共用 quality-debt.accumulateDebt
                // 那一份实现（两处各写一遍，清零语义就会在某一次改动里丢掉）。
                latest.quality = {
                    ...(latest.quality ?? {}),
                    debts: accumulateDebt(latest.quality?.debts, chapterNo, judged.debts ?? []),
                };
                savedNovel = latest;
                return { value: latest };
            });

            // ── 账本回写（P3「三条写入路径同步账本」）──────────────────────────
            // 人工改稿后账本必须跟着动：把「某人死了」改成「没死」而账本仍是死的，下一章内容
            // 门禁会按旧世界线拦人，且没有任何机制自愈。手法与 commitChapter 同源——在**最新**
            // 账本上重放 applyFactUpdates（不拿判定段快照整份回写，避免抹掉并发追加的行）。
            // 失败降级为 warning + 审计：正文已落盘，账本回写失败不该让用户以为保存失败。
            const ledgerWarnings = [];
            let ledgerFacts = 0;
            let ledgerCognition = 0;
            if (Array.isArray(judged.nextFacts) && judged.nextFacts.length > 0) {
                try {
                    await updateJson(fsio, store.pathsFor(bookId).facts, (cur) => {
                        const re = applyFactUpdates(Array.isArray(cur) ? cur : [], judged.groundedUpdates ?? [], { chapter: chapterNo, now: judged.now });
                        if (re.conflicts.length > 0) throw new Error(re.conflicts.map((c) => c.reason).join('；'));
                        ledgerFacts = re.added.length;
                        return re.added.length > 0 ? { value: re.facts } : undefined;
                    });
                } catch (error) {
                    ledgerWarnings.push(`账本未回写：${String(error?.message ?? error)}——正文已保存，请用 novel_ledger update 手工对齐`);
                }
            }
            if (judged.cognitionResult !== null && judged.cognitionResult !== undefined && judged.cognitionResult.added.length > 0) {
                try {
                    await updateJson(fsio, store.pathsFor(bookId).cognition, (cur) => {
                        const base = Array.isArray(cur) ? cur : [];
                        const seen = new Set(base.map((r) => [r?.subject, r?.verb, r?.info, r?.chapter].join('\u0000')));
                        const fresh = judged.cognitionResult.added.filter((r) => {
                            const k = [r.subject, r.verb, r.info, r.chapter].join('\u0000');
                            if (seen.has(k)) return false;
                            seen.add(k);
                            return true;
                        });
                        ledgerCognition = fresh.length;
                        return fresh.length > 0 ? { value: [...base, ...fresh] } : undefined;
                    });
                } catch (error) {
                    ledgerWarnings.push(`认知账本未回写：${String(error?.message ?? error)}`);
                }
            }
            // 账本全部落盘才清提交意图。清失败**不许把「正文已保存」报成失败**——
            // 降级成可见 warning（残留意图下次提交会被幂等重放并清掉）。
            if (intentWritten && ledgerWarnings.length === 0) {
                const cleared = await safeClearCommitIntent(fsio, store.pathsFor(bookId), { book: bookId, chapter: chapterNo });
                if (!cleared) {
                    ledgerWarnings.push('提交事务日志未能清除（正文与账本都已落盘）——残留意图会在下次提交时被幂等重放并清掉');
                }
            }
            if (journalNotes.length > 0) ledgerWarnings.push(...journalNotes);
            // 没带账本更新时后台抽一次（与批量起草同一套实现、同一条按书串行链）：
            // 否则面板改稿也是记忆盲区，且是**最容易被忽略**的那条——人改的稿常改设定。
            if (updates.length === 0 && config.ledgerExtract?.enabled !== false && engine !== undefined && engine !== null) {
                try {
                    fireLedgerExtract({
                        io: fsio, p: store.pathsFor(bookId), book: bookId, chapter: chapterNo, content,
                        engine,
                        maxLines: Number.isInteger(config.ledgerExtract?.maxLines) && config.ledgerExtract.maxLines >= 1
                            ? config.ledgerExtract.maxLines : 8,
                    });
                    ledgerWarnings.push('本次未带 facts_updates：已后台排队账本抽取（status=pending，请复核）');
                } catch (error) {
                    ledgerWarnings.push(`账本抽取排队失败（不影响保存）：${String(error?.message ?? error)}`);
                }
            }
            // ── 检索索引续建（M4 收口）────────────────────────────────────────────
            // 面板保存 = 第 n 章多了一个新版本，索引里的旧块还是修订前的正文——
            // 不续建就永远召回被否掉的稿，且简报的新鲜度检查只比章号、不会告警。
            // 与写章链同一入口（index-store.indexChapters 单一实现）；失败降级为
            // warning（索引是派生物，不阻断保存）。
            try {
                const idx = await indexChapters({
                    io: fsio, p: store.pathsFor(bookId), book: bookId,
                    novel: savedNovel ?? novel, only: [chapterNo],
                    embed: null, // 同步只建词法索引（嵌入是网络调用，不能挡面板保存）
                });
                if (idx.ok === false) ledgerWarnings.push(`检索索引未更新：${idx.reason}`);
                // 向量回填（后台）：面板改稿同样要让 kNN 通道跟上，否则语义召回一直
                // 停在改稿前的旧向量（M3 修复）。后台串行、不阻塞面板响应。
                if (idx.ok === true) {
                    fireVecBackfill({
                        io: fsio, p: store.pathsFor(bookId), book: bookId,
                        chapters: [chapterNo], config,
                    }).catch(() => {});
                }
            } catch (error) {
                ledgerWarnings.push(`检索索引更新失败（不影响保存）：${String(error?.message ?? error)}`);
            }
            let impact = null;
            await tryReanchorChapterAnnotations(fsio, store.pathsFor(bookId), { chapter: chapterNo, version: rec.latest, content });
            try { impact = await chapterImpactReport(fsio, store.pathsFor(bookId), bookId, savedNovel ?? novel, chapterNo); }
            catch (error) { console.warn(`[novel-forge] 第 ${chapterNo} 章影响清单生成失败（正文已保存）: ${error?.message ?? error}`); }
            // 审计断档修复（H5）：面板改的每一版正文也要在审计链上可查。
            // forced/blocked 必须进审计：面板上「仍要保存」放行了什么硬伤，事后要查得到。
            await fsio.appendLine(`${bookId}/.novel/audit.jsonl`,
                auditLine('rest/chapter_save', {
                    chapter: chapterNo, version: rec.latest, title, chars: rec.chars,
                    forced: force, blocked: judged.cgate.ok ? [] : judged.cgate.blocking.map((b) => b.code),
                    ledgerFacts, ledgerCognition,
                }, 'user'));
            writeJson(res, 200, {
                ok: true,
                value: {
                    chapter: rec, text: content, chars: rec.chars, version: rec.latest, forced: force,
                    impact,
                    // 账本回写结果（0 = 没动账本；>0 = 本次人工改稿同步了几行）——面板据此提示
                    ledger: { facts: ledgerFacts, cognition: ledgerCognition, provided: updates.length > 0 },
                    warnings: [
                        ...judged.verdict.warnings,
                        ...judged.cgate.warnings.map((w) => w.message),
                        ...judged.softWarnings,
                        ...ledgerWarnings,
                        ...cogDropped,
                        ...(judged.cgate.ok ? [] : judged.cgate.blocking.map((b) => `已跳过内容门禁：${b.message}`)),
                    ],
                    // force 真的放行了内容门禁时，把被放行的硬伤原样带回——不许静默
                    ...(judged.cgate.ok ? {} : { blocked: judged.cgate.blocking.map((b) => b.message) }),
                },
            });
        } catch (error) {
            if (isGateRejection(error)) {
                // 409＝内容/流程判定没过（用户可改稿或显式 force）；500＝io/程序故障。
                // 混成一个码，面板就只能把"正文 1450 字低于下限"显示成"服务故障"。
                fail(res, 409, 'GATE_REJECTED', String(error?.message ?? error));
                return true;
            }
            failError(res, error);
        }
        return true;
    }

    // POST /projects/:id/chapters/:no/approve — 细纲批准（闸门收紧 B 的人通道）
    //
    // 面板「批准第 N 章细纲」按钮打到这里：复用工具面同一份 approveOutline 单一实现
    // （via:'panel'），写 novel.json.approvals.outline + outlineVia + 熔断清零，全走
    // updateJson 版本守卫。trusted fence 已在 server-api.js 集中检查（本地回环 + header）。
    // 这是「细纲须人批准」的代码化通道——requireHumanApprove 开着时模型面 approve 被拒，
    // 这里是唯一合法入口；没开时也可用（outlineVia='panel' 让看板区分人批/自批）。
    if (req.method === 'POST' && segments[0] === 'projects' && segments[2] === 'chapters' && segments[4] === 'approve' && segments.length === 5) {
        const bookId = safeDecode(segments[1]);
        if (!validBookId(bookId)) { fail(res, 400, 'BAD_BOOK', 'invalid book id'); return true; }
        const chapterNo = Number(segments[3]);
        if (!Number.isInteger(chapterNo) || chapterNo < 1) { fail(res, 400, 'BAD_CHAPTER', '章节号必须为正整数'); return true; }
        try {
            const found = await locateBook(bookId, { session: requestSession(req) });
            if (!found) { fail(res, 404, 'NOT_FOUND', '书不存在'); return true; }
            const novel = JSON.parse(found.text);
            store.migrateNovel(novel);
            // approveOutline 内部已写 outline/approve 审计行（via:'panel'，单一真相）——不在此
            // 再写第二份（同 save 端点 rest/chapter_save 的口径，但 approve 的动作审计在共享实现里）。
            const value = await approveOutline({
                io: found.fsio, p: store.pathsFor(bookId), book: bookId, novel, chapter: chapterNo,
                via: 'panel',
            });
            writeJson(res, 200, { ok: true, value });
        } catch (error) {
            failError(res, error);
        }
        return true;
    }

    // POST /projects/:id/chapters/:no/write — 一键写章（调用 briefing + write_chapter 工具逻辑）
    if (req.method === 'POST' && segments[0] === 'projects' && segments[2] === 'chapters' && segments[4] === 'write' && segments.length === 5) {
        // 写章需要模型参与，从 HTTP 端无法直接调用
        // 返回 501 提示用户通过聊天调用 novel_write_chapter
        fail(res, 501, 'NOT_IMPLEMENTED', '一键写章需要模型参与，请在聊天中调用 novel_write_chapter');
        return true;
    }

    // POST /projects/:id/chapters/:no/polish — 一键润色（D1 旁路引擎：出提案，不落正文）
    if (req.method === 'POST' && segments[0] === 'projects' && segments[2] === 'chapters' && segments[4] === 'polish' && segments.length === 5) {
        const bookId = safeDecode(segments[1]);
        if (!validBookId(bookId)) { fail(res, 400, 'BAD_BOOK', 'invalid book id'); return true; }
        // runChapterRevision 经 writeJson/fail 收口（两者返回 undefined）——dispatch 契约是
        // 「本分支已处理必须回 true」，直接 return 它的 undefined 会落到 404 二次写响应
    // （ERR_HTTP_HEADERS_SENT，症状是润色/校对面板只收到半截错）。
        await runChapterRevision(req, res, bookId, Number(segments[3]), 'polish', api);
        return true;
    }

    // POST /projects/:id/chapters/:no/proofread — 一键机械校对（D1 旁路引擎：守卫更严）
    if (req.method === 'POST' && segments[0] === 'projects' && segments[2] === 'chapters' && segments[4] === 'proofread' && segments.length === 5) {
        const bookId = safeDecode(segments[1]);
        if (!validBookId(bookId)) { fail(res, 400, 'BAD_BOOK', 'invalid book id'); return true; }
        await runChapterRevision(req, res, bookId, Number(segments[3]), 'proofread', api);
        return true;
    }

    return false;
}
