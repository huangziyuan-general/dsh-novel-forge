// lib/server-routes/insights.js — 只读体检 / 结构诊断 / 并发批量起草。
//
// 从 server-api.js 按域拆出；每条路由的入口条件、响应体逐字保留。
// fence 校验已中央收口到 server-api.js 派发层（2026-10-28），路由内不再各自检查。
// continuity 与 diagnose 都是纯本地零 token；draft-batch 需要模型引擎（D2 并发起草）。

import { buildDashboard, driftReadout } from '../dashboard.js';
import { readChapterTexts } from '../chapter-io.js';
import { reviewForPlatform } from '../platform-review.js';
import { listRecoveryCandidates, readRecoveryCandidate, recoveryView, validRecoveryId } from '../recovery.js';
import { MAX_AGE_DAYS, RETENTION_POLICY } from '../retention.js';
import { HttpRequestError } from '../server-http.js';
import { readKnobs, platformOptions } from '../knobs.js';
import { needsRestart } from '../host-config.js';
import { buildBriefing } from '../briefing.js';
import { injectionView } from '../injection.js';
import { parseSemver } from '../update-check.js';

/** 批量起草的进程内按书互斥（非 resume 双批次防重入；跨进程兜底是幂等回执）。 */
const draftBatchLocks = new Map();

/**
 * @param {object} req 请求
 * @param {object} res 响应
 * @param {string[]} segments 路径段
 * @param {object} api 共享依赖（http 基元 + workspace 索引 + 库）
 * @returns {Promise<boolean>} 是否已处理
 */
export async function handle(req, res, segments, api) {
    const {
        engine, config, writeJson, readJsonBody, fail, failError, safeDecode, validBookId, locateBook, requestSession,
        store, continuity, loadContinuityInputs, healthIssues, readIndexedChapters,
        diagnoseIntro, runDraftBatch, validSessionId, proposals, effectiveCharConfig, charConfigSourceLabel,
        runIdempotent, validInvocationNonce, hasInvocationNonce,
        hostConfigWritable, parseQuery,
    } = api;

    // GET /panel-config — 面板引导配置（issue #8；只读、零书 io、零 token）：
    // 客户端 apply 时取 autoOpenPanel 决定是否自动打开锻炉 tab。缺省 true
    // （与历史版本行为逐字一致）；config 缺字段（MCP/测试通道直传部分配置）
    // 同样按 true。fence 头校验在派发层中央收口，本路由天然只应面板自身请求。
    if (req.method === 'GET' && segments[0] === 'panel-config' && segments.length === 1) {
        // host 级旋钮读数（lib/knobs.js 单一事实源）随面板配置一起下发——
        // 设置页据此渲染「宿主级可调项 + 当前值 + 何时该动 + 在哪改」。
        // 只读、零书 io：book 级旋钮（字数/平台/偏好）要书 id，走 /projects/:id/status。
        const hostKnobs = readKnobs(config ?? {}, null, {}).filter((k) => k.scope === 'host');
        writeJson(res, 200, {
            ok: true,
            value: {
                autoOpenPanel: config?.autoOpenPanel !== false,
                hostKnobs,
                hostConfigWritable,
                platformOptions: platformOptions(),
            },
        });
        return true;
    }

    // POST /host-config — 面板宿主旋钮真设置：写回 dsh profile patch，HMR 自动重载。
    // 只接受 /panel-config 下发过的旋钮 key 与校验过的类型（lib/host-config.js 单一事实源），
    // 不碰书稿、不碰工作区。fence/Host 校验在派发层中央收口。
    if (req.method === 'POST' && segments[0] === 'host-config' && segments.length === 1) {
        let body;
        // failError 分流：413 BODY_TOO_LARGE / 400 BAD_BODY 按原状态码回——吞成 400 BAD_JSON
        // 会让面板把「请求太大」当成「请求体坏了」来修（与其它路由同一口径）。
        try { body = await readJsonBody(req); }
        catch (error) { failError(res, error); return true; }
        try {
            const result = api.writeHostConfig(body?.values ?? {});
            const needs = needsRestart(body?.values ?? {});
            writeJson(res, 200, {
                ok: true,
                value: {
                    ...result,
                    needsRestart: needs,
                    message: result.changed.length === 0
                        ? '没有改动，无需重载。'
                        : needs
                            ? `已保存 ${result.changed.length} 项，但其中有 HMR 覆盖不了的旋钮，请重启 DSH 才生效。`
                            : `已保存 ${result.changed.length} 项。dsh 会自动重载插件（约 2 秒），面板可能短暂刷新。`,
                },
            });
        } catch (error) {
            fail(res, 400, 'HOST_CONFIG_ERROR', error.message);
        }
        return true;
    }

    // GET /engine-diag — 旁路引擎服务面自诊断（issue #10；只读、零书 io、零 token）：
    // 把 ctx 上 llm/subagents/agents 等服务的探测细节（存在性 + 方法名集合）原样吐给
    // 用户——宿主发行面漂移（如 44.x Desktop 特征检测落空）时，用户贴回这份 JSON 即可
    // 定位漂移点。只收集方法名、不输出属性值（无凭据/配置泄漏面）。
    if (req.method === 'GET' && segments[0] === 'engine-diag' && segments.length === 1) {
        const probe = api.probeEngineServices();
        writeJson(res, 200, {
            ok: true,
            value: {
                node: process.version,
                platform: process.platform,
                ...probe,
            },
        });
        return true;
    }

    // GET /projects/:id/recovery-candidates — 失败生成候选（只读，不自动成为正文）
    if (req.method === 'GET' && segments[0] === 'projects' && segments[2] === 'recovery-candidates' && segments.length === 3) {
        const bookId = safeDecode(segments[1]);
        if (!validBookId(bookId)) { fail(res, 400, 'BAD_BOOK', 'invalid book id'); return true; }
        try {
            const found = await locateBook(bookId, { session: requestSession(req) });
            if (!found) { fail(res, 404, 'NOT_FOUND', '书不存在'); return true; }
            const candidates = await listRecoveryCandidates(found.fsio, store.pathsFor(bookId), JSON.parse(found.text));
            writeJson(res, 200, { ok: true, value: { candidates } });
        } catch (error) { failError(res, error); }
        return true;
    }

    // GET /projects/:id/recovery-candidates/:rid — 取全文到编辑器，仍须用户保存才落章
    if (req.method === 'GET' && segments[0] === 'projects' && segments[2] === 'recovery-candidates' && segments.length === 4) {
        const bookId = safeDecode(segments[1]);
        const recoveryId = safeDecode(segments[3]);
        if (!validBookId(bookId)) { fail(res, 400, 'BAD_BOOK', 'invalid book id'); return true; }
        if (!validRecoveryId(recoveryId)) { fail(res, 400, 'BAD_RECOVERY_ID', '恢复候选 id 不合式'); return true; }
        try {
            const found = await locateBook(bookId, { session: requestSession(req) });
            if (!found) { fail(res, 404, 'NOT_FOUND', '书不存在'); return true; }
            const { candidate, pruned } = await readRecoveryCandidate(found.fsio, store.pathsFor(bookId), recoveryId);
            if (candidate === null) {
                // 区分「被保留策略清出」与「从未存在」：前者用户看到的是 404，
                // 文案必须说清原因，否则会以为是自己记错了 id。
                if (pruned) {
                    fail(res, 404, 'RECOVERY_PRUNED', `恢复候选已被保留策略清理（保留最近 ${RETENTION_POLICY.recovery.keepNewest} 个或 ${MAX_AGE_DAYS} 天内的候选），无法再取回`);
                    return true;
                }
                fail(res, 404, 'RECOVERY_NOT_FOUND', '恢复候选不存在');
                return true;
            }
            const novel = JSON.parse(found.text);
            const stale = candidate.kind === 'draft' && novel.chapters?.[String(candidate.chapter)] !== undefined;
            writeJson(res, 200, { ok: true, value: { ...recoveryView(candidate, { stale }), partialText: candidate.partialText } });
        } catch (error) { failError(res, error); }
        return true;
    }

    // GET /update-check?current=x.y.z — 更新检测（设置页按钮触发；只读 npm registry 最新版本号，
    // 只报不装）。current 必填：服务端不知道浏览器那半的版本，由面板带上自己的 PLUGIN_VERSION。
    if (req.method === 'GET' && segments[0] === 'update-check' && segments.length === 1) {
        const current = String(parseQuery(req.url).get('current') ?? '').trim();
        if (parseSemver(current) === null) {
            fail(res, 400, 'BAD_VERSION', 'current 必须是 x.y.z（当前面板版本）');
            return true;
        }
        try {
            const value = await api.checkUpdate(current);
            writeJson(res, 200, { ok: true, value });
        } catch (error) {
            fail(res, 502, 'UPDATE_CHECK_FAILED', String(error?.message ?? error));
        }
        return true;
    }

    // GET /projects/:id/continuity — 全书一致性校验（面板体检用；纯函数零 token）
    if (req.method === 'GET' && segments[0] === 'projects' && segments[2] === 'continuity' && segments.length === 3) {
        const bookId = safeDecode(segments[1]);
        if (!validBookId(bookId)) { fail(res, 400, 'BAD_BOOK', 'invalid book id'); return true; }
        try {
            const found = await locateBook(bookId, { session: requestSession(req) });
            if (!found) { fail(res, 404, 'NOT_FOUND', '书不存在'); return true; }
            const { fsio, text } = found;
            const novel = JSON.parse(text);
            const p = store.pathsFor(bookId);
            const inputs = await loadContinuityInputs(fsio, p, novel);
            const result = continuity.validateContinuity(inputs);
            // 方向2：把「存储健康度」体检（控制字符路径 / NaN→null 残留 / 幽灵提案 /
            // 检索索引陈旧块）合并进全书体检——与 novel_project repair 共用 lib/health.js，
            // 面板零改动即可见。
            const styleBaseline = await fsio.readJson(p.styleBaseline).catch(() => null);
            const proposalFilesOnDisk = (await fsio.listNames(p.proposalsDir))
                .filter((name) => name.endsWith('.json')).map((name) => name.slice(0, -5));
            // 派生检索索引的陈旧块（删章后索引残留）：只读诊断，不修改（清理走 repair）。
            // 索引不可用时 chapters 为 []，不会误报。
            const { chapters: indexedChapters } = await readIndexedChapters(fsio, p);
            const issues = continuity.sortIssues([
                ...result.issues,
                ...healthIssues({
                    novel, styleBaseline,
                    proposalIds: (novel.proposals ?? []).map((x) => x?.id),
                    proposalFilesOnDisk,
                    indexedChapters,
                }),
            ]);
            const errors = issues.filter((i) => i.severity === 'error').length;
            const warnings = issues.filter((i) => i.severity === 'warning').length;
            writeJson(res, 200, {
                ok: true,
                value: { ok: errors === 0, stats: { ...result.stats, errors, warnings }, issues },
            });
        } catch (error) {
            failError(res, error);
        }
        return true;
    }

    // GET /projects/:id/injection?chapter=N — 写前注入预览（面板「AI 收到的简报」）：
    // 与 novel_briefing 同一份组装实现（buildBriefing），只读零写盘零模型调用；
    // 缺省章 = 最新已写章 + 1。返回简报全文 + 分段字数 + 预算报账 + token 粗估。
    if (req.method === 'GET' && segments[0] === 'projects' && segments[2] === 'injection' && segments.length === 3) {
        const bookId = safeDecode(segments[1]);
        if (!validBookId(bookId)) { fail(res, 400, 'BAD_BOOK', 'invalid book id'); return true; }
        try {
            const found = await locateBook(bookId, { session: requestSession(req) });
            if (!found) { fail(res, 404, 'NOT_FOUND', '书不存在'); return true; }
            const novel = JSON.parse(found.text);
            const maxWritten = Object.keys(novel.chapters ?? {})
                .map(Number)
                .filter((k) => Number.isInteger(k) && k >= 1)
                .reduce((m, k) => Math.max(m, k), 0);
            const defaultChapter = maxWritten + 1;
            const raw = parseQuery(req.url).get('chapter');
            let chapter = defaultChapter;
            if (raw !== null && raw.trim() !== '') {
                const parsed = Number(raw);
                if (!Number.isInteger(parsed) || parsed < 1) {
                    fail(res, 400, 'BAD_CHAPTER', 'chapter 必须是正整数');
                    return true;
                }
                chapter = parsed;
            }
            const { config: briefCfg } = effectiveCharConfig(config ?? {}, novel);
            const brief = await buildBriefing({
                config: briefCfg,
                io: found.fsio,
                book: bookId,
                novel,
                n: chapter,
            });
            writeJson(res, 200, { ok: true, value: { ...injectionView(brief), defaultChapter } });
        } catch (error) {
            failError(res, error);
        }
        return true;
    }

    // GET /projects/:id/diagnose — 黄金三章确定性诊断（novel_diagnose 同款算法，零 token）
    // 面板的「结构诊断」此前引导去会话、文案误称"需要模型判断"——其实 diagnoseIntro
    // 是纯词表打分（lib/diagnose.js），REST 直接跑，与 /continuity 同类。
    if (req.method === 'GET' && segments[0] === 'projects' && segments[2] === 'diagnose' && segments.length === 3) {
        const bookId = safeDecode(segments[1]);
        if (!validBookId(bookId)) { fail(res, 400, 'BAD_BOOK', 'invalid book id'); return true; }
        try {
            const found = await locateBook(bookId, { session: requestSession(req) });
            if (!found) { fail(res, 404, 'NOT_FOUND', '书不存在'); return true; }
            const { fsio, text } = found;
            const novel = JSON.parse(text);
            const limit = 3; // 黄金三章
            const keys = Object.keys(novel.chapters ?? {}).map(Number).filter((k) => k >= 1).sort((a, b) => a - b).slice(0, limit);
            const chapters = [];
            for (const k of keys) {
                const rec = novel.chapters[String(k)];
                const rel = store.chapterRelPath(rec, bookId);
                if (!rel) continue;
                const content = await fsio.readText(rel);
                if (content !== null) chapters.push({ chapter: k, title: rec.title, content });
            }
            const outline = (await fsio.readText(store.pathsFor(bookId).bookOutline)) ?? '';
            const d = diagnoseIntro({ chapters, outline, logline: novel.logline ?? '' });
            writeJson(res, 200, { ok: true, value: { ...d, sampled: chapters.length } });
        } catch (error) {
            failError(res, error);
        }
        return true;
    }

    // GET /projects/:id/dashboard — 创作驾驶舱：聚合进度/体检/大纲/提案/平台口径。
    // 与 continuity/diagnose 同为只读零 token；不写盘、不改状态，只做“下一步”判断。
    if (req.method === 'GET' && segments[0] === 'projects' && segments[2] === 'dashboard' && segments.length === 3) {
        const bookId = safeDecode(segments[1]);
        if (!validBookId(bookId)) { fail(res, 400, 'BAD_BOOK', 'invalid book id'); return true; }
        try {
            const found = await locateBook(bookId, { session: requestSession(req) });
            if (!found) { fail(res, 404, 'NOT_FOUND', '书不存在'); return true; }
            const { fsio, text } = found;
            const novel = JSON.parse(text);
            const p = store.pathsFor(bookId);
            const bookOutline = await fsio.readText(p.bookOutline) ?? '';
            const chapterTexts = await readChapterTexts(fsio, bookId, novel);
            // 平台是书上的落库事实；eff 只保证 min/max。单读 novel.platform，
            // 否则未设平台会默认成 qidian、番茄书会跑错表。
            const bookPlatform = store.platformOf(novel);
            const { config: eff, source } = effectiveCharConfig(config, novel);
            // 长篇全书逐章审稿会让面板打开变慢；这里抽样“黄金三章 + 最近 12 章”。
            // 需要看单章全表时仍走 novel_audit platform，职责不重叠。
            const nos = [...new Set([
                ...chapterTexts.slice(0, 3).map((x) => x.n),
                ...chapterTexts.slice(-12).map((x) => x.n),
            ])].sort((a, b) => a - b);
            const platformReviews = [];
            if (bookPlatform !== '') {
                for (const no of nos) {
                    const row = chapterTexts.find((x) => x.n === no);
                    if (!row) continue;
                    try {
                        platformReviews.push(reviewForPlatform({
                            content: row.text, chapter: no, platform: bookPlatform,
                            charConfig: { minChapterChars: eff.minChapterChars, maxChapterChars: eff.maxChapterChars },
                            charSource: source,
                        }));
                    } catch {
                        // 平台 id 只在存储健康面报；驾驶舱不能因为一行污染数据而整体失败。
                    }
                }
            }
            const inputs = await loadContinuityInputs(fsio, p, novel);
            const continuityResult = continuity.validateContinuity(inputs);
            const styleBaseline = await fsio.readJson(p.styleBaseline).catch(() => null);
            const proposalFilesOnDisk = (await fsio.listNames(p.proposalsDir))
                .filter((name) => name.endsWith('.json')).map((name) => name.slice(0, -5));
            const { chapters: indexedChapters } = await readIndexedChapters(fsio, p);
            const storageIssues = healthIssues({
                novel, styleBaseline,
                proposalIds: (novel.proposals ?? []).map((x) => x?.id),
                proposalFilesOnDisk,
                indexedChapters,
            });
            const continuityIssues = continuity.sortIssues([...continuityResult.issues, ...storageIssues]);
            const errors = continuityIssues.filter((i) => i.severity === 'error').length;
            const warnings = continuityIssues.filter((i) => i.severity === 'warning').length;
            const continuityForDash = {
                ok: errors === 0,
                stats: { ...continuityResult.stats, errors, warnings },
                issues: continuityIssues,
            };
            const proposalList = await proposals.listProposals(fsio, bookId).catch(() => []);
            // 进度阶梯台账（`novel_ledger ladder_add` 登记的「该走没走」计划线）：缺失/读坏按空
            // 处理——驾驶舱不因一个加分台账的坏数据整体失败（同 styleBaseline 的读法）。
            const ladders = await fsio.readJson(p.ladders).catch(() => []);
            // 漂移体检（#4，「第 60 章就该亮红灯、别攒到 152 章」）：横向体检（xray
            // 题材词段漂）+ 招牌动作密度曲线（承诺书「## 招牌动作」段，量「越写越窄」）。读坏按
            // available:false（整块省略，旧书零回归）——驾驶舱不因一个加分体检的坏数据整体失败。
            const promiseText = (await fsio.readText(p.promise).catch(() => null)) ?? '';
            const drift = driftReadout({ chapterTexts, promiseText });
            const diagnosisInput = [];
            for (const no of Object.keys(novel.chapters ?? {}).map(Number).filter((n) => n >= 1).sort((a, b) => a - b).slice(0, 3)) {
                const rel = store.chapterRelPath(novel.chapters[String(no)], bookId);
                if (!rel) continue;
                const content = await fsio.readText(rel);
                if (content !== null) diagnosisInput.push({ chapter: no, title: novel.chapters[String(no)]?.title, content });
            }
            const diagnosis = diagnoseIntro({
                chapters: diagnosisInput, outline: bookOutline, logline: novel.logline ?? '',
            });
            const dashboard = buildDashboard({
                novel, bookOutline, chapterTexts,
                drift,
                continuity: continuityForDash,
                healthIssues: storageIssues,
                diagnosis,
                proposals: Array.isArray(proposalList?.proposals) ? proposalList.proposals : [],
                platformReviews,
                ladders,
                charConfig: {
                    platform: bookPlatform,
                    charMin: eff.minChapterChars,
                    charMax: eff.maxChapterChars,
                    charSource: source,
                },
            });
            writeJson(res, 200, {
                ok: true,
                value: {
                    ...dashboard,
                    charSourceLabel: charConfigSourceLabel(source, novel),
                },
            });
        } catch (error) {
            failError(res, error);
        }
        return true;
    }

    // POST /projects/:id/draft-batch — 并发批量起草（D2）
    //
    // 并发生成 → **串行提交**（同一条 chapter-commit 硬约束链：机审/账本/
    // 内容门禁/契约指标一个都不少）。失败不整批回滚：1 章挂了其余照落盘。
    // 并发默认 1，上限 4，且只在有场景契约裁过上下文的书上放开。
    if (req.method === 'POST' && segments[0] === 'projects' && segments[2] === 'draft-batch' && segments.length === 3) {
        const bookId = safeDecode(segments[1]);
        if (!validBookId(bookId)) { fail(res, 400, 'BAD_BOOK', 'invalid book id'); return true; }
        try {
            // **先读 body，再定位书**：body.session 是本次请求显式声明的会话，它必须参与
            // 归属判据。修前 locateBook 排在 readJsonBody 之前 → 同一个请求里书按
            // query/请求头定位、引擎按 body 的会话锚定，两个会话口径分家：多根同名书时
            // 起草改的是 A 拷贝、父锚定记到 B 拷贝名下。
            const body = await readJsonBody(req);
            // body.session 进引擎父锚定候选链——不过白名单即「锚定任意字符串」原语
            if (body.session !== undefined && typeof body.session === 'string' && body.session !== ''
                && !validSessionId(body.session)) {
                fail(res, 400, 'INVALID_FIELD', 'session id 形状不合式');
                return true;
            }
            const bodySession = typeof body.session === 'string' ? body.session.trim() : '';
            if (body.invocationNonce !== undefined && !validInvocationNonce(body.invocationNonce)) {
                fail(res, 400, 'INVALID_NONCE', 'invocationNonce 须为 8–128 位字母、数字、下划线或连字符'); return true;
            }
            const found = await locateBook(bookId, { session: bodySession === '' ? requestSession(req) : bodySession });
            if (!found) { fail(res, 404, 'NOT_FOUND', '书不存在'); return true; }
            const novel = JSON.parse(found.text);
            // 幂等回执先于任何基于检查点的状态判据：BATCH_DONE / BATCH_RUNNING 若挡在
            // runIdempotent 之前，同一 nonce 的已完成请求回放不到，超时重试只会拿到 409。
            // 首次请求（无 nonce）由 runIdempotent 直接执行同一段逻辑
            // （resume → 范围校验 → 引擎检查）。
            const invocation = await runIdempotent({
                io: found.fsio, p: store.pathsFor(bookId), nonce: body.invocationNonce,
                operation: 'draft-batch',
                payload: {
                    from: Number(body.from ?? 1), count: Number(body.count ?? 1),
                    concurrency: Number(body.concurrency ?? 1), force: body.force === true,
                    resume: body.resume === true,
                },
                execute: async () => {
                    let from = Number(body.from ?? 1);
                    let count = Number(body.count ?? 1);
                    let force = body.force === true;
                    let resumed = false;
                    // 断点续跑：resume=true 时参数取上次批量的检查点（.novel/batch-checkpoint.json，
                    // runDraftBatch 每章提交后更新）。已落盘的章由 planDraftBatch 自动挡掉，只重试未完成的。
                    if (body.resume === true) {
                        const pCk = store.pathsFor(bookId);
                        const ck = await found.fsio.readJson(pCk.batchCheckpoint);
                        if (ck === null) throw new HttpRequestError(400, 'NO_CHECKPOINT', '没有可续的批量检查点（先跑一次批量起草）');
                        if (ck.status === 'done') throw new HttpRequestError(409, 'BATCH_DONE', `上次批量已完成（第${ck.from}–${Number(ck.from) + Number(ck.count) - 1} 章），无断点可续`);
                        // 运行中防重入：上次批量可能还在跑（面板按钮按 status !== 'done' 就显示），
                        // 两个 runDraftBatch 并发会对同章各落一版——版本化不覆盖、无损坏，但白烧
                        // 一份配额。startedAt 距今 10 分钟内视为仍在进行；缺失/解析失败按过期放行
                        //（检查点是便利设施，不拦正路；web 重启留下的 running 10 分钟后自然可续）。
                        // 未来时间戳（垃圾/时钟漂移 >1min）同样放行——守卫宁可漏放，不可永锁。
                        const startedAgeMs = Date.now() - Date.parse(ck.startedAt);
                        if (ck.status === 'running' && startedAgeMs >= -60_000 && startedAgeMs < 10 * 60_000) {
                            throw new HttpRequestError(409, 'BATCH_RUNNING', `上次批量（第${ck.from}–${Number(ck.from) + Number(ck.count) - 1} 章，${ck.startedAt} 启动）可能仍在进行——等它结束，或启动已超过 10 分钟再续`);
                        }
                        from = Number.isInteger(ck.from) ? ck.from : from;
                        count = Number.isInteger(ck.count) ? ck.count : count;
                        force = ck.force === true || force;
                        resumed = true;
                    }
                    if (!Number.isInteger(from) || from < 1) throw new HttpRequestError(400, 'BAD_RANGE', 'from 必须是正整数');
                    if (!Number.isInteger(count) || count < 1 || count > 20) throw new HttpRequestError(400, 'BAD_RANGE', 'count 必须是 1–20');
                    // 引擎检查放在请求形状校验之后：resume/NO_CHECKPOINT 这类 4xx 不该被 503 抢答
                    if (engine === null) throw new HttpRequestError(503, 'ENGINE_UNAVAILABLE', '模型引擎未就绪：本进程没有可用的模型服务');
                    // 进程内按书互斥（非 resume 双批次防重入）：409 防重入此前只在 resume 分支——
                    // 两个非 resume 请求（双开面板 / 误点两次）并发时各自快照起草、串行提交同一批章，
                    // 同章各落一版（版本化不覆盖，但白烧一份配额、账本债双份）。检查点的让路语义
                    // 只保护检查点文件本体，拦不住批次本身。跨进程兜底仍是幂等回执（invocationNonce）。
                    // 锁键 = 工作区根 + 书名：同名书可能在多个根下各有一份，只按 bookId 互斥会把
                    // 另一个根的同名书误判成「本书在跑」（假 409）。用 locateBook 选定的那份拷贝的 root。
                    const lockKey = `${found.root}\u0000${bookId}`;
                    const busy = draftBatchLocks.get(lockKey);
                    if (busy !== undefined) {
                        throw new HttpRequestError(409, 'BATCH_RUNNING', `本书已有一个批量在跑（${busy} 启动）——等它结束再发，或用 resume:true 续跑`);
                    }
                    draftBatchLocks.set(lockKey, new Date().toISOString());
                    try {
                        const result = await runDraftBatch({
                            engine, config, io: found.fsio, p: store.pathsFor(bookId), book: bookId, novel,
                            from, count,
                            concurrency: Number(body.concurrency ?? 1),
                            force,
                            sessionId: typeof body.session === 'string' && body.session !== '' ? body.session : undefined,
                            sessionCandidates: Array.isArray(novel.sessions) ? novel.sessions.filter((s) => typeof s === 'string' && s !== '') : [],
                        });
                        return { result, resumed };
                    } finally {
                        draftBatchLocks.delete(lockKey);
                    }
                },
            });
            const { result, resumed } = invocation.value;
            const receiptStored = invocation.receiptStored === true;
            const receiptFailed = hasInvocationNonce(body.invocationNonce) && !receiptStored;
            writeJson(res, 200, {
                ok: true,
                value: {
                    resumed,
                    replayed: invocation.replayed,
                    receiptStored,
                    recoveryCandidates: await listRecoveryCandidates(found.fsio, store.pathsFor(bookId), novel),
                    concurrency: result.concurrency,
                    stats: result.stats,
                    warnings: receiptFailed
                        ? [...(result.warnings ?? []), '幂等回执写入失败：本次结果已返回；同键重试可能重新执行整个批量，请先核对批次与章节状态']
                        : result.warnings,
                    checkpoint: result.checkpoint,
                    items: result.items,
                    results: result.results.map((r) => ({
                        chapter: r.chapter, ok: r.ok, committed: r.committed,
                        ...(r.title === undefined ? {} : { title: r.title }),
                        ...(r.chars === undefined ? {} : { chars: r.chars }),
                        ...(r.version === undefined ? {} : { version: r.version }),
                        ...(r.stage === undefined ? {} : { stage: r.stage }),
                        ...(r.reason === undefined ? {} : { reason: r.reason }),
                        ...(r.recoveryId === undefined ? {} : { recoveryId: r.recoveryId }),
                        ...(r.contentGate === undefined ? {} : { contentGate: r.contentGate }),
                        ...(r.noai === undefined ? {} : { noai: r.noai }),
                    })),
                },
            });
        } catch (error) {
            failError(res, error);
        }
        return true;
    }

    return false;
}
