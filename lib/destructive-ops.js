// lib/destructive-ops.js — 破坏性/还原类动作的**单一实现**。
//
// 这族动作（backup_restore / trash_purge / rollback 执行与撤销 / promise_restore）
// 把书状态整体拨回旧点或永久删除，与「松动闸门」同族：被约束者不能自批。
// 不变量 8 要求它们在 requireHumanProject 开着时只剩人工通道——但「人工通道」
// 必须**真的存在**：模型面加守卫（lib/project-gates.js 的 assertDestructiveAllowed）
// 的同时，这里提供一份**模型面与 REST 人通道共用**的实现：
//   · 模型工具面（lib/tools/project-tool.js）：先过人工闸，再调本模块；
//   · REST 人通道（lib/server-routes/maintenance.js）：actor='user' 恒可用，直接调本模块。
// 守卫只锁模型面，闸门逻辑不进这里——这里是「怎么做」，不是「准不准做」。
//
// 为什么单独成模块（而不是各通道各写一份）：抄第二份必在「快照先行 / 补偿摘标 /
// 读时版本守卫 / 审计 actor 口径」上漂移——回退那套事务序尤其长，抄一遍必错一处。
//
// io 纪律：全部文件读写走 ctx.fs（lib/fsio.js 收口），本模块零 node:fs。

import { updateJson } from './fsio.js';
import { audit } from './tools/common.js';
import { restoreBackup } from './backup-io.js';
import { purgeTrash } from './trash-io.js';
import { appendRevision, getRevision, revisionViews } from './promise-revisions.js';
import {
    planRollback, rollbackJournalRow, verifySnapshotIntegrity, cancelRollbackGuard,
    rollbackJournalOf, latestCancellableRollback,
    markRowsArchivedAbove, markForeshadowsArchivedAbove,
    unmarkRowsArchived, unmarkForeshadows,
} from './rollback-tx.js';

/** 要打旧线标的六本账本（行不删，只盖 archived 标记）。 */
export const ARCHIVE_LEDGER_KEYS = ['facts', 'foreshadows', 'cognition', 'relations', 'arcs', 'pledges'];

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

/**
 * 从快照恢复（backup_restore）。
 * @returns {{backupId:string, restored:string[], skipped:string[], preBackupId:string|null, files:number}}
 */
export async function restoreBackupOp({ io, p, book, backupId, actor = 'agent' }) {
    if (typeof backupId !== 'string' || backupId.trim() === '') {
        throw new Error('backup_restore 需要 backupId（见 novel_project action=backups 列表）');
    }
    const id = backupId.trim();
    const res = await restoreBackup(io, p, id);
    await audit(io, p, 'backup/restore', { id, restored: res.restored, via: actor });
    return {
        backupId: id,
        restored: res.restored,
        skipped: res.skipped ?? [],
        preBackupId: res.preBackupId ?? null,
        files: res.files.length,
    };
}

/**
 * 清空回收站（trash_purge）。不传 backupId = 全清；传了 = 只清那一条。
 */
export async function purgeTrashOp({ io, p, book, backupId = null, actor = 'agent' }) {
    const id = typeof backupId === 'string' && backupId.trim() !== '' ? backupId.trim() : undefined;
    const purged = await purgeTrash(io, p, id);
    await audit(io, p, 'trash/purge', { id: id ?? null, purged, via: actor });
    return { purged, id: id ?? null };
}

/**
 * 执行回退（rollback execute=true）：把 to+1 章及以后归档成旧线。
 * 事务序（**快照先行**）：journal 写失败 = 本次回退作废，标都不会落。
 *   ① 快照一律以**磁盘 novel.json** 为权威源（内存对象被 rememberSession 就地改过）；
 *   ② journal 行先落盘（cancel 的还原源 + 审计），再落标归档；
 *   ③ 回读 journal 行做内部完整性校验（snapshot 字节 vs 记录 hash）。
 * 落标前失败：按事务 id 摘掉已打的账本标记（补偿），并摘掉日志里这条未完成的行。
 */
export async function executeRollbackOp({ io, p, book, to, note = '', actor = 'agent', novel = null }) {
    if (!Number.isInteger(to) || to < 1) throw new Error('rollback 需要正整数 to（回退到哪一章）');
    const facts = (await io.readJson(p.facts).catch(() => [])) ?? [];
    const foreshadows = (await io.readJson(p.foreshadows).catch(() => [])) ?? [];
    const nowNovel = novel ?? (await io.readJson(p.meta)) ?? {};
    const plan = planRollback({ novel: nowNovel, to, facts, foreshadows });
    if (!plan.ok) throw new Error(`回退不可执行：${plan.reason}`);

    const diskNovel = (await io.readJson(p.meta)) ?? nowNovel;
    const row = rollbackJournalRow({
        id: `rb_${Date.now().toString(36)}_${globalThis.crypto.randomUUID().slice(0, 8)}`,
        at: new Date().toISOString(),
        kind: 'rollback', to, from: Math.max(...plan.archived),
        archived: plan.archived, novel: diskNovel, note: note ?? '',
        via: actor === 'user' ? 'panel' : 'tool',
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
    // 旧线账本行打标（行不删）：打标在落标**之前**——失败即中止回退（novel.json 还没动，状态干净）。
    const markedLedgers = {};
    let metaWritten = false;
    try {
        for (const key of ARCHIVE_LEDGER_KEYS) {
            const out = await markLedgerArchived(io, p, key, to, row.id);
            const touched = out.tagged + (out.unpayoffed ?? 0);
            if (touched > 0) markedLedgers[key] = touched;
        }
        await updateJson(io, p.meta, (latest) => {
            if (latest === undefined || latest === null || typeof latest !== 'object') {
                throw new Error(`书目不存在（回退中途被删？）：${p.meta}`);
            }
            latest.archivedChapters = [...new Set([
                ...(Array.isArray(latest.archivedChapters) ? latest.archivedChapters : []),
                ...plan.archived,
            ])].sort((a, b) => a - b);
            latest.rollbackPoint = to;
            latest.updatedAt = new Date().toISOString();
            return { value: latest, result: latest };
        });
        metaWritten = true;
    } catch (error) {
        if (metaWritten) throw error;
        // 落标前失败：按事务 id 摘掉已打的账本标记（补偿），并摘掉日志里这条未完成的 rollback 行。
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
    await audit(io, p, 'rollback/execute', {
        to, archived: plan.archived.length, stale: plan.staleLines.total, txId: row.id, markedLedgers, via: actor,
    });
    return {
        to,
        txId: row.id,
        archived: plan.archived,
        archivedCount: plan.archived.length,
        staleLines: plan.staleLines,
        openForeshadows: plan.openForeshadows,
        resumeAt: plan.resumeAt,
        validAtCount: plan.validAt.length,
        brief: plan.brief,
        markedLedgers,
    };
}

/**
 * 撤销回退（rollback_cancel）：只把归档标记两字段设回去，其余字段保留现状。
 * 还原前三道闸：① journal 行完整性；② 章节集合守卫（回退后新写的章拦还原）；
 * ③ 新线行守卫（回退后写了带账的章——旧线行复活会与新线行在同一章号上纠缠）。
 */
export async function cancelRollbackOp({ io, p, book, actor = 'agent', novel = null }) {
    const nowNovel = novel ?? (await io.readJson(p.meta)) ?? {};
    const journal = (await io.readJson(p.rollbackJournal).catch(() => null)) ?? [];
    const lastRollback = latestCancellableRollback(rollbackJournalOf(Array.isArray(journal) ? journal : []).rows);
    if (lastRollback === null) {
        return {
            canceled: false,
            next: '没有可撤销的回退记录（事务日志为空、无 rollback 行，或最近的回退已被撤销）——本书没有执行过可撤销的回退。',
        };
    }
    const integrity = verifySnapshotIntegrity(lastRollback);
    if (!integrity.ok) {
        throw new Error(`取消回退被拦下（fail-loud）：${integrity.mismatch.join('；')}——journal 行损坏，请人工核对 .novel/rollback-journal.json`);
    }
    const liveRows = [];
    for (const key of ARCHIVE_LEDGER_KEYS) {
        const rows = (await io.readJson(p[key]).catch(() => null)) ?? [];
        if (Array.isArray(rows)) for (const r of rows) if (r !== null && typeof r === 'object') liveRows.push(r);
    }
    const guard = cancelRollbackGuard(lastRollback.snapshot, nowNovel, { to: lastRollback.to, rows: liveRows });
    if (!guard.ok) {
        throw new Error(`取消回退被守卫拦下（fail-loud）：${guard.mismatch.join('；')}`);
    }
    await updateJson(io, p.meta, (latest) => {
        if (latest === undefined || latest === null || typeof latest !== 'object') {
            throw new Error(`书目不存在（回退中途被删？）：${p.meta}`);
        }
        const snap = lastRollback.snapshot ?? {};
        const next = { ...latest };
        if (snap.archivedChapters === undefined) delete next.archivedChapters;
        else next.archivedChapters = snap.archivedChapters;
        if (snap.rollbackPoint === undefined) delete next.rollbackPoint;
        else next.rollbackPoint = snap.rollbackPoint;
        next.updatedAt = new Date().toISOString();
        return { value: next, result: next };
    });
    // 摘掉本次回退打的旧线标记（按事务 id，只碰自己标的）。
    const unmarkedLedgers = {};
    for (const key of ARCHIVE_LEDGER_KEYS) {
        const out = await unmarkLedgerArchived(io, p, key, lastRollback.id);
        if (out.changed > 0) unmarkedLedgers[key] = out.changed;
    }
    await updateJson(io, p.rollbackJournal, (cur) => ({
        value: [...(Array.isArray(cur) ? cur : []), rollbackJournalRow({
            id: `rc_${Date.now().toString(36)}_${globalThis.crypto.randomUUID().slice(0, 8)}`,
            at: new Date().toISOString(), kind: 'restore', from: lastRollback.to,
            novel: lastRollback.snapshot, note: `撤销 ${lastRollback.id}`,
            restores: lastRollback.id, via: actor === 'user' ? 'panel' : 'tool',
        })],
        result: undefined,
    }));
    await audit(io, p, 'rollback/cancel', {
        restoreFrom: lastRollback.to, txId: lastRollback.id, unmarkedLedgers, via: actor,
    });
    return {
        canceled: true,
        txId: lastRollback.id,
        to: lastRollback.to,
        unmarkedLedgers,
        next: `已撤销回退：归档标记从事务日志 ${lastRollback.id} 的快照还原（第${lastRollback.to}章及以后的归档已解除），旧线账本行的归档标记已摘除${Object.keys(unmarkedLedgers).length > 0 ? `（${Object.entries(unmarkedLedgers).map(([k, n]) => `${k} ${n} 行`).join('、')}）` : ''}——回退之后 novel.json 的其它改动（人物/简介/阶段/会话归属）均保留。正文文件始终未删，无需恢复。`,
    };
}

/**
 * 承诺书回退旧版（promise_restore）：追加语义——写回前把当前 live 全文快照进台账
 * （回退本身可再撤销）；v 不存在 → 响亮失败。
 */
export async function restorePromiseOp({ io, p, book, v, actor = 'agent' }) {
    if (!Number.isInteger(v) || v < 1) {
        throw new Error('promise_restore 需要正整数 v（要回退到的旧版本号，见 promise_revisions）');
    }
    const { value: curLedger, version: ledgerVersion } = await io.readJsonWithVersion(p.promiseRevisions);
    const revisions = Array.isArray(curLedger) ? curLedger : [];
    const target = getRevision(revisions, v);
    if (target === null) {
        const views = revisionViews(revisions).map((x) => x.v).join('、') || '（空）';
        throw new Error(`承诺书没有 v${v} 这一版——先 promise_revisions 看有哪些版本（v${views}）`);
    }
    const curLive = (await io.readText(p.promise)) ?? '';
    // 回退前先快照当前 live（回退本身也是一次覆写）：有内容才记，避免空版噪声。
    let nextRevisions = revisions;
    let snapshotV = null;
    if (curLive.trim() !== '') {
        nextRevisions = appendRevision(revisions, curLive, {
            source: 'promise-restore', note: `回退自 v${v}`, at: new Date().toISOString(),
        });
        snapshotV = nextRevisions[nextRevisions.length - 1].v;
        await io.writeJsonAtVersion(p.promiseRevisions, nextRevisions, ledgerVersion);
    }
    const restored = target.content.endsWith('\n') ? target.content : `${target.content}\n`;
    // 不变量 3：承诺书 live 文件走读时版本守卫（并发覆写响亮失败），不许 auto。
    const live = await io.readTextWithVersion(p.promise);
    await io.writeTextAtVersion(p.promise, restored, live?.version ?? null);
    await audit(io, p, 'promise/restore', { toV: v, ...(snapshotV !== null ? { snapshotV } : {}), via: actor });
    return {
        v,
        chars: target.chars,
        promise: target.content,
        snapshotV,
        revisions: revisionViews(nextRevisions),
        next: `承诺书已回退到 v${v}（${target.chars} 字）。${snapshotV !== null ? `当前内容先快照为 v${snapshotV}，回退本身可再撤销。` : ''}`,
    };
}
