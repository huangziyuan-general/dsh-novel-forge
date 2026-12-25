// lib/server-routes/proposals.js — 提案端点（融合第一批 · A1）。
//
// 从 server-api.js 按域拆出；每条路由的入口条件、响应体逐字保留。

import { applyExtractionProposal, listExtractionProposals } from '../extraction-io.js';
import { parseFactLines, parseFactEvidence } from '../ledger.js';
import { parseCognitionLines } from '../cognition.js';
import { fireLedgerExtract } from '../ledger-extract.js';
// fence 校验已中央收口到 server-api.js 派发层（2026-10-28），路由内不再各自检查。
//
// 提案的「应用 / 丢弃 / 清理」是**用户主权动作**，刻意不进工具面
// （见 lib/tools/propose-tools.js 的 enum 只有 propose/list）。
// 面板通过这几个端点操作，审计里 actor 一律记 'user' ——
// 于是「谁批准的修订」在 audit.jsonl 里可查，模型无法自己批准自己。

/**
 * 从请求体解析账本入参（P3：应用改稿也要能回写账本）。
 *
 * 形状与写章链**完全同形**（多行文本），解析也走同一份实现——面板将来加输入框时，
 * 用户看到的就是 novel_write_chapter 的那三个字段，不用学第二套格式。
 * 三个字段都可缺省：缺省 = 不动账本（applyProposal 会在回执里提示账本可能停在旧世界线）。
 * @param {object} body
 * @returns {{updates?: object[], evidences?: object[], cognitions?: object[]}}
 */
function ledgerFromBody(body) {
    const out = {};
    if (typeof body?.facts_updates === 'string' && body.facts_updates.trim() !== '') {
        out.updates = parseFactLines(body.facts_updates);
    }
    if (typeof body?.facts_evidence === 'string' && body.facts_evidence.trim() !== '') {
        out.evidences = parseFactEvidence(body.facts_evidence, { updates: out.updates ?? [] });
    }
    if (typeof body?.cognition_updates === 'string' && body.cognition_updates.trim() !== '') {
        out.cognitions = parseCognitionLines(body.cognition_updates);
    }
    return out;
}

/**
 * 应用成功但**没带**账本更新时，后台排一次抽取（与批量起草 / 面板保存同一条实现）。
 *
 * 为什么必须补这一步：改稿最常见的动作就是改状态（「他死了」→「他没死」），
 * 而 apply 只写正文。不抽一次，账本就永远停在旧世界线，下一章门禁按旧世界线拦人。
 * 抽取失败不改变「已应用」这个事实（派生物失败绝不回滚成稿），所以这里吞掉错误。
 */
function scheduleLedgerExtract(store, api, bookId, fsio, chapter, path) {
    if (api.config.ledgerExtract?.enabled === false) return;
    if (api.engine === undefined || api.engine === null) return;
    const maxLines = Number.isInteger(api.config.ledgerExtract?.maxLines) && api.config.ledgerExtract.maxLines >= 1
        ? api.config.ledgerExtract.maxLines : 8;
    void (async () => {
        try {
            const text = await fsio.readText(path);
            if (typeof text === 'string' && text.trim() !== '') {
                fireLedgerExtract({
                    io: fsio, p: store.pathsFor(bookId), book: bookId,
                    chapter, content: text, engine: api.engine, maxLines,
                });
            }
        } catch { /* 抽取是派生动作：失败不该影响「应用成功」的结论 */ }
    })();
}

/**
 * @param {object} req 请求
 * @param {object} res 响应
 * @param {string[]} segments 路径段
 * @param {object} api 共享依赖（http 基元 + workspace 索引 + 库）
 * @returns {Promise<boolean>} 是否已处理
 */
export async function handle(req, res, segments, api) {
    const { writeJson, readJsonBody, fail, failError, safeDecode, validBookId, locateBook, proposals, requestSession, store } = api;

    // GET /projects/:id/proposals — 列出提案
    if (req.method === 'GET' && segments[0] === 'projects' && segments[2] === 'proposals' && segments.length === 3) {
        const bookId = safeDecode(segments[1]);
        if (!validBookId(bookId)) { fail(res, 400, 'BAD_BOOK', 'invalid book id'); return true; }
        try {
            const found = await locateBook(bookId, { session: requestSession(req) });
            if (!found) { fail(res, 404, 'NOT_FOUND', '书不存在'); return true; }
            const value = await proposals.listProposals(found.fsio, bookId);
            const extractionProposals = await listExtractionProposals(found.fsio, store.pathsFor(bookId));
            writeJson(res, 200, { ok: true, value: { ...value, extractionProposals } });
        } catch (error) {
            failError(res, error);
        }
        return true;
    }

    // GET /projects/:id/proposals/:pid — 单条提案全文（应用前让人看清改了什么）
    if (req.method === 'GET' && segments[0] === 'projects' && segments[2] === 'proposals' && segments.length === 4) {
        const bookId = safeDecode(segments[1]);
        if (!validBookId(bookId)) { fail(res, 400, 'BAD_BOOK', 'invalid book id'); return true; }
        try {
            const found = await locateBook(bookId, { session: requestSession(req) });
            if (!found) { fail(res, 404, 'NOT_FOUND', '书不存在'); return true; }
            const value = await proposals.readProposal(found.fsio, bookId, safeDecode(segments[3]));
            writeJson(res, 200, { ok: true, value });
        } catch (error) {
            fail(res, 404, 'PROPOSAL_NOT_FOUND', String(error?.message ?? error));
        }
        return true;
    }

    // POST /projects/:id/proposals/prune — 清理已终态提案索引
    if (req.method === 'POST' && segments[0] === 'projects' && segments[2] === 'proposals' && segments[3] === 'prune' && segments.length === 4) {
        const bookId = safeDecode(segments[1]);
        if (!validBookId(bookId)) { fail(res, 400, 'BAD_BOOK', 'invalid book id'); return true; }
        try {
            const found = await locateBook(bookId, { session: requestSession(req) });
            if (!found) { fail(res, 404, 'NOT_FOUND', '书不存在'); return true; }
            const value = await proposals.pruneProposals(found.fsio, bookId, 'user');
            writeJson(res, 200, { ok: true, value });
        } catch (error) {
            fail(res, 400, 'PROPOSAL_REJECTED', String(error?.message ?? error));
        }
        return true;
    }

    // POST /projects/:id/proposals/:pid/apply — 应用提案（生成新版本，旧版保留）
    if (req.method === 'POST' && segments[0] === 'projects' && segments[2] === 'proposals' && segments[4] === 'apply' && segments.length === 5) {
        const bookId = safeDecode(segments[1]);
        if (!validBookId(bookId)) { fail(res, 400, 'BAD_BOOK', 'invalid book id'); return true; }
        const proposalId = safeDecode(segments[3]);
        let body;
        try { body = await readJsonBody(req); } catch (error) { failError(res, error); return true; }
        let ledger;
        try { ledger = ledgerFromBody(body); } catch (error) { fail(res, 400, 'BAD_LEDGER', String(error?.message ?? error)); return true; }
        try {
            const found = await locateBook(bookId, { session: requestSession(req, body) });
            if (!found) { fail(res, 404, 'NOT_FOUND', '书不存在'); return true; }
            const value = await proposals.applyProposal(found.fsio, bookId, proposalId, api.config, 'user', { ledger });
            // 没带账本更新 → 后台抽一次（补账本盲区；带了就按上传的行落账，不再重复抽）
            if (ledger.updates === undefined) {
                scheduleLedgerExtract(store, api, bookId, found.fsio, value.chapter, value.path);
            }
            writeJson(res, 200, { ok: true, value });
        } catch (error) {
            // 提案不存在 / 状态非 pending / 文件缺失 都是业务性拒绝，不是服务故障。
            fail(res, 400, 'PROPOSAL_REJECTED', String(error?.message ?? error));
        }
        return true;
    }

    // POST /projects/:id/proposals/:pid/discard — 丢弃提案（正文不动）
    if (req.method === 'POST' && segments[0] === 'projects' && segments[2] === 'proposals' && segments[4] === 'discard' && segments.length === 5) {
        const bookId = safeDecode(segments[1]);
        if (!validBookId(bookId)) { fail(res, 400, 'BAD_BOOK', 'invalid book id'); return true; }
        const proposalId = safeDecode(segments[3]);
        try {
            const found = await locateBook(bookId, { session: requestSession(req) });
            if (!found) { fail(res, 404, 'NOT_FOUND', '书不存在'); return true; }
            const value = await proposals.discardProposal(found.fsio, bookId, proposalId, 'user');
            writeJson(res, 200, { ok: true, value });
        } catch (error) {
            fail(res, 400, 'PROPOSAL_REJECTED', String(error?.message ?? error));
        }
        return true;
    }

    // POST /projects/:id/proposals/:pid/merge — 用户在面板逐段选择后应用三路合并稿
    if (req.method === 'POST' && segments[0] === 'projects' && segments[2] === 'proposals' && segments[4] === 'merge' && segments.length === 5) {
        const bookId = safeDecode(segments[1]);
        if (!validBookId(bookId)) { fail(res, 400, 'BAD_BOOK', 'invalid book id'); return true; }
        let body;
        try { body = await readJsonBody(req); } catch (error) { failError(res, error); return true; }
        if (typeof body.content !== 'string' || body.content.trim() === ''
            || !Number.isInteger(body.currentVersion) || typeof body.currentHash !== 'string') {
            fail(res, 400, 'INVALID_FIELD', '合并需要非空 content、整数 currentVersion 与 currentHash'); return true;
        }
        const proposalId = safeDecode(segments[3]);
        let ledger;
        try { ledger = ledgerFromBody(body); } catch (error) { fail(res, 400, 'BAD_LEDGER', String(error?.message ?? error)); return true; }
        try {
            const found = await locateBook(bookId, { session: requestSession(req, body) });
            if (!found) { fail(res, 404, 'NOT_FOUND', '书不存在'); return true; }
            const value = await proposals.applyProposal(found.fsio, bookId, proposalId, api.config, 'user', {
                mergedContent: body.content, expectedVersion: body.currentVersion, expectedHash: body.currentHash,
                ledger,
            });
            if (ledger.updates === undefined) {
                scheduleLedgerExtract(store, api, bookId, found.fsio, value.chapter, value.path);
            }
            writeJson(res, 200, { ok: true, value });
        } catch (error) {
            if (error?.code === 'MERGE_CONFLICT') fail(res, 409, 'MERGE_CONFLICT', String(error?.message ?? error));
            else fail(res, 400, 'PROPOSAL_REJECTED', String(error?.message ?? error));
        }
        return true;
    }

    // GET /projects/:id/extraction-proposals — 人物/设定候选（模型不可经此应用）。
    if (req.method === 'GET' && segments[0] === 'projects' && segments[2] === 'extraction-proposals' && segments.length === 3) {
        const bookId = safeDecode(segments[1]);
        if (!validBookId(bookId)) { fail(res, 400, 'BAD_BOOK', 'invalid book id'); return true; }
        try {
            const found = await locateBook(bookId, { session: requestSession(req) });
            if (!found) { fail(res, 404, 'NOT_FOUND', '书不存在'); return true; }
            const value = await listExtractionProposals(found.fsio, store.pathsFor(bookId));
            writeJson(res, 200, { ok: true, value: { proposals: value } });
        } catch (error) { failError(res, error); }
        return true;
    }

    // POST /projects/:id/extraction-proposals/:pid/apply — 用户逐项编辑/选择后应用。
    if (req.method === 'POST' && segments[0] === 'projects' && segments[2] === 'extraction-proposals' && segments[4] === 'apply' && segments.length === 5) {
        const bookId = safeDecode(segments[1]);
        const proposalId = safeDecode(segments[3]);
        if (!validBookId(bookId) || !/^[A-Za-z0-9_-]{1,64}$/.test(proposalId)) { fail(res, 400, 'BAD_PROPOSAL', '书或提案 id 不合式'); return true; }
        let body;
        try { body = await readJsonBody(req); } catch (error) { failError(res, error); return true; }
        if (!Array.isArray(body.items) || body.items.length === 0 || body.items.length > 20
            || body.items.some((item) => item === null || typeof item !== 'object' || Array.isArray(item) || typeof item.id !== 'string')) {
            fail(res, 400, 'INVALID_FIELD', 'items 必须是 1–20 个带 id 的候选对象'); return true;
        }
        try {
            const found = await locateBook(bookId, { session: requestSession(req, body) });
            if (!found) { fail(res, 404, 'NOT_FOUND', '书不存在'); return true; }
            const value = await applyExtractionProposal(found.fsio, bookId, proposalId, body.items);
            writeJson(res, 200, { ok: true, value });
        } catch (error) {
            if (/已变化|已处理|已出现/.test(String(error?.message ?? error))) fail(res, 409, 'EXTRACTION_CONFLICT', String(error.message));
            else fail(res, 400, 'EXTRACTION_REJECTED', String(error?.message ?? error));
        }
        return true;
    }

    return false;
}
