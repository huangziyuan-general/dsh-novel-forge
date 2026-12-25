// lib/server-routes/quality.js — POST /projects/:id/quality/settle（硬债结清的人通道）。
//
// 硬债结算关（lib/hard-debt-gate.js）拦住机器通道后，作者核对完要去**作者自己**的入口
// 结清——此前结清动作 novel_quality settle 只注册在模型工具面且无人工闸，被拦的一方
// 自己调一次就解锁，「确定性 block」退化成「多一次工具调用」。现在：
//   · 模型工具面 settle 遇 hard 债拒绝（lib/debt-settle.js allowHard=false）；
//   · 面板「已核对，结清」按钮 / 本 REST 端点走 allowHard=true + actor='user'。
// fence / Host / Origin / 宿主准入都在 lib/server-api.js 派发层中央收口，路由内不查。

import { settleChapterDebt } from '../debt-settle.js';
import { bookQualityView } from '../quality-debt.js';

/**
 * @param {object} req 请求
 * @param {object} res 响应
 * @param {string[]} segments 路径段
 * @param {object} api 共享依赖
 * @returns {Promise<boolean>} 是否已处理
 */
export async function handle(req, res, segments, api) {
    const { writeJson, fail, failError, readJsonBody, safeDecode, validBookId, locateBook, requestSession, store } = api;

    // POST /projects/:id/quality/settle — 结清某章质量债（含 hard；作者主权动作）
    if (req.method === 'POST' && segments[0] === 'projects' && segments[2] === 'quality' && segments[3] === 'settle' && segments.length === 4) {
        const bookId = safeDecode(segments[1]);
        if (!validBookId(bookId)) { fail(res, 400, 'BAD_BOOK', 'invalid book id'); return true; }
        let body;
        try { body = await readJsonBody(req); } catch (error) { failError(res, error); return true; }
        const chapter = Number(body.chapter);
        if (!Number.isInteger(chapter) || chapter < 1) {
            fail(res, 400, 'INVALID_FIELD', 'chapter 必须是正整数（要结清哪一章的债）');
            return true;
        }
        try {
            const found = await locateBook(bookId, { session: requestSession(req, body) });
            if (!found) { fail(res, 404, 'NOT_FOUND', '书不存在'); return true; }
            const r = await settleChapterDebt(found.fsio, store.pathsFor(bookId), bookId, chapter, { actor: 'user' });
            writeJson(res, 200, { ok: true, value: { chapter, count: r.count, view: bookQualityView(r.novel) } });
        } catch (error) {
            // 书不存在 / 并发删除等业务性拒绝，不是服务故障
            fail(res, 400, 'SETTLE_REJECTED', String(error?.message ?? error));
        }
        return true;
    }

    return false;
}
