// lib/server-routes/maintenance.js — 破坏性/还原类动作的**人通道**（REST）。
//
// 为什么要有这一组路由：不变量 8 规定 backup_restore / trash_purge / rollback 执行与撤销 /
// promise_restore 这族动作在 requireHumanProject 开着时**只剩人工通道**——但闸门只锁
// 模型面（lib/tools/project-tool.js 的 assertDestructiveAllowed）。若人通道不存在，这族
// 动作在宿主通道就是**彻底不可达**：模型面被拒、面板没有入口、REST 也没有路由。
// 本文件补上那条缺失的出路（actor='user' 恒可用），实现与模型面共用同一份
// lib/destructive-ops.js——不抄第二份事务序。
//
// 只读半（列快照 / 列回收站 / 承诺书修订 / 回退计划预演）也在本文件里：
// 人要做破坏性动作，得先看得见影响面。
//
// fence / Host / Origin / 宿主准入都在 lib/server-api.js 派发层中央收口，路由内不查。

import { listBackups } from '../backup-io.js';
import { listTrash } from '../trash-io.js';
import { revisionViews } from '../promise-revisions.js';
import { planRollback } from '../rollback-tx.js';
import {
    restoreBackupOp, purgeTrashOp, executeRollbackOp, cancelRollbackOp, restorePromiseOp,
} from '../destructive-ops.js';

/**
 * @param {object} req 请求
 * @param {object} res 响应
 * @param {string[]} segments 路径段
 * @param {object} api 共享依赖
 * @returns {Promise<boolean>} 是否已处理
 */
export async function handle(req, res, segments, api) {
    const {
        writeJson, fail, failError, readJsonBody, safeDecode, validBookId,
        locateBook, requestSession, store, parseQuery,
    } = api;

    // ── GET /projects/:id/maintenance —— 破坏性动作的影响面（只读）────────────
    // 列快照 / 列回收站 / 承诺书修订历史 / 回退计划预演（?to=N），
    // 让作者在点确认之前先看得见要动什么。
    if (req.method === 'GET' && segments[0] === 'projects' && segments[2] === 'maintenance' && segments.length === 3) {
        const bookId = safeDecode(segments[1]);
        if (!validBookId(bookId)) { fail(res, 400, 'BAD_BOOK', 'invalid book id'); return true; }
        try {
            const found = await locateBook(bookId, { session: requestSession(req) });
            if (!found) { fail(res, 404, 'NOT_FOUND', '书不存在'); return true; }
            const p = store.pathsFor(bookId);
            const novel = await found.fsio.readJson(p.meta).catch(() => null);
            const [backups, trash, revisions, facts, foreshadows] = await Promise.all([
                listBackups(found.fsio, p).catch(() => []),
                listTrash(found.fsio, p).catch(() => []),
                found.fsio.readJson(p.promiseRevisions).catch(() => []),
                found.fsio.readJson(p.facts).catch(() => []),
                found.fsio.readJson(p.foreshadows).catch(() => []),
            ]);
            const value = {
                backups,
                trash,
                promiseRevisions: revisionViews(Array.isArray(revisions) ? revisions : []),
                rollbackPoint: novel?.rollbackPoint ?? null,
                archivedChapters: Array.isArray(novel?.archivedChapters) ? novel.archivedChapters : [],
            };
            // 回退计划预演：?to=N 时给「会归档哪些章、多少行账本移出当前值」——
            // 与模型面 dryRun 同一份 planRollback（人看到的和模型看到的是同一套数）。
            let to = NaN;
            try { to = Number(parseQuery(req?.url ?? '').get('to') ?? NaN); } catch { to = NaN; }
            if (Number.isInteger(to) && to >= 1 && novel !== null) {
                const plan = planRollback({
                    novel,
                    to,
                    facts: Array.isArray(facts) ? facts : [],
                    foreshadows: Array.isArray(foreshadows) ? foreshadows : [],
                });
                value.rollbackPlan = plan.ok
                    ? {
                        ok: true,
                        archived: plan.archived,
                        staleLines: plan.staleLines,
                        openForeshadows: plan.openForeshadows,
                        resumeAt: plan.resumeAt,
                        brief: plan.brief,
                    }
                    : { ok: false, reason: plan.reason };
            }
            writeJson(res, 200, { ok: true, value });
        } catch (error) {
            failError(res, error);
        }
        return true;
    }

    // ── 下面五条都是破坏性动作：actor='user' 恒可用（人通道），实现共用 destructive-ops ──
    // 失败一律 400 + 原文原因（业务性拒绝不是服务故障），作者看得见为什么没成。

    // POST /projects/:id/backup_restore —— 从快照恢复
    if (req.method === 'POST' && segments[0] === 'projects' && segments[2] === 'backup_restore' && segments.length === 3) {
        const bookId = safeDecode(segments[1]);
        if (!validBookId(bookId)) { fail(res, 400, 'BAD_BOOK', 'invalid book id'); return true; }
        let body;
        try { body = await readJsonBody(req); } catch (error) { failError(res, error); return true; }
        try {
            const found = await locateBook(bookId, { session: requestSession(req, body) });
            if (!found) { fail(res, 404, 'NOT_FOUND', '书不存在'); return true; }
            const r = await restoreBackupOp({
                io: found.fsio, p: store.pathsFor(bookId), book: bookId,
                backupId: body.backupId, actor: 'user',
            });
            writeJson(res, 200, { ok: true, value: r });
        } catch (error) {
            fail(res, 400, 'MAINTENANCE_REJECTED', String(error?.message ?? error));
        }
        return true;
    }

    // POST /projects/:id/trash_purge —— 清空回收站
    if (req.method === 'POST' && segments[0] === 'projects' && segments[2] === 'trash_purge' && segments.length === 3) {
        const bookId = safeDecode(segments[1]);
        if (!validBookId(bookId)) { fail(res, 400, 'BAD_BOOK', 'invalid book id'); return true; }
        let body;
        try { body = await readJsonBody(req); } catch (error) { failError(res, error); return true; }
        try {
            const found = await locateBook(bookId, { session: requestSession(req, body) });
            if (!found) { fail(res, 404, 'NOT_FOUND', '书不存在'); return true; }
            const r = await purgeTrashOp({
                io: found.fsio, p: store.pathsFor(bookId), book: bookId,
                backupId: body.backupId ?? null, actor: 'user',
            });
            writeJson(res, 200, { ok: true, value: r });
        } catch (error) {
            fail(res, 400, 'MAINTENANCE_REJECTED', String(error?.message ?? error));
        }
        return true;
    }

    // POST /projects/:id/rollback —— 执行回退（人通道恒是执行，不走 dryRun）
    if (req.method === 'POST' && segments[0] === 'projects' && segments[2] === 'rollback' && segments.length === 3) {
        const bookId = safeDecode(segments[1]);
        if (!validBookId(bookId)) { fail(res, 400, 'BAD_BOOK', 'invalid book id'); return true; }
        let body;
        try { body = await readJsonBody(req); } catch (error) { failError(res, error); return true; }
        const to = Number(body.to);
        if (!Number.isInteger(to) || to < 1) {
            fail(res, 400, 'INVALID_FIELD', 'to 必须是正整数（回退到哪一章）');
            return true;
        }
        try {
            const found = await locateBook(bookId, { session: requestSession(req, body) });
            if (!found) { fail(res, 404, 'NOT_FOUND', '书不存在'); return true; }
            const r = await executeRollbackOp({
                io: found.fsio, p: store.pathsFor(bookId), book: bookId, to,
                note: typeof body.note === 'string' ? body.note : '',
                actor: 'user',
            });
            writeJson(res, 200, { ok: true, value: r });
        } catch (error) {
            fail(res, 400, 'MAINTENANCE_REJECTED', String(error?.message ?? error));
        }
        return true;
    }

    // POST /projects/:id/rollback_cancel —— 撤销回退
    if (req.method === 'POST' && segments[0] === 'projects' && segments[2] === 'rollback_cancel' && segments.length === 3) {
        const bookId = safeDecode(segments[1]);
        if (!validBookId(bookId)) { fail(res, 400, 'BAD_BOOK', 'invalid book id'); return true; }
        let body;
        try { body = await readJsonBody(req); } catch (error) { failError(res, error); return true; }
        try {
            const found = await locateBook(bookId, { session: requestSession(req, body) });
            if (!found) { fail(res, 404, 'NOT_FOUND', '书不存在'); return true; }
            const r = await cancelRollbackOp({
                io: found.fsio, p: store.pathsFor(bookId), book: bookId, actor: 'user',
            });
            writeJson(res, 200, { ok: true, value: r });
        } catch (error) {
            fail(res, 400, 'MAINTENANCE_REJECTED', String(error?.message ?? error));
        }
        return true;
    }

    // POST /projects/:id/promise_restore —— 承诺书回退旧版
    if (req.method === 'POST' && segments[0] === 'projects' && segments[2] === 'promise_restore' && segments.length === 3) {
        const bookId = safeDecode(segments[1]);
        if (!validBookId(bookId)) { fail(res, 400, 'BAD_BOOK', 'invalid book id'); return true; }
        let body;
        try { body = await readJsonBody(req); } catch (error) { failError(res, error); return true; }
        const v = Number(body.v);
        if (!Number.isInteger(v) || v < 1) {
            fail(res, 400, 'INVALID_FIELD', 'v 必须是正整数（要回退到的旧版本号）');
            return true;
        }
        try {
            const found = await locateBook(bookId, { session: requestSession(req, body) });
            if (!found) { fail(res, 404, 'NOT_FOUND', '书不存在'); return true; }
            const r = await restorePromiseOp({
                io: found.fsio, p: store.pathsFor(bookId), book: bookId, v, actor: 'user',
            });
            writeJson(res, 200, { ok: true, value: r });
        } catch (error) {
            fail(res, 400, 'MAINTENANCE_REJECTED', String(error?.message ?? error));
        }
        return true;
    }

    return false;
}
