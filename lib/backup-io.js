// lib/backup-io.js — 书稿状态快照的 IO 层（所有读写走 io 抽象，经 ctx.fs/fsio 收口）。
import { updateJson } from './fsio.js';
import { canHardDelete } from './retention.js';
import {
    BACKUP_KEEP, SNAPSHOT_DIRS, backupIndexDoc, backupSummary, newBackupId,
    normalizeIndex, prunePlan, restorableFiles, validBackupId, validRelPath,
} from './backup.js';

/** 枚举快照覆盖的书稿文件（书目录相对路径）：novel.json + 大纲（含细纲）/人物/设定/账本。 */
export async function listSnapshotFiles(io, p) {
    const rels = [];
    if (await io.stat(p.meta)) rels.push('novel.json');
    for (const dir of SNAPSHOT_DIRS) {
        const names = await io.listNames(`${p.bookName}/${dir}`);
        for (const name of names) {
            if (typeof name !== 'string' || name === '') continue;
            // 忽略编辑器/临时残留
            if (name.endsWith('.tmp') || name.startsWith('.nf-tmp')) continue;
            const rel = `${dir}/${name}`;
            if (validRelPath(rel)) rels.push(rel);
        }
    }
    return rels;
}

/**
 * 创建一份状态快照。
 * @returns {Promise<{id, at, reason, tag, fileCount, chars, pruned}>}
 */
export async function createBackup(io, p, { reason = 'manual', tag = '', keep = BACKUP_KEEP, now = Date.now(), id } = {}) {
    const at = new Date(now).toISOString();
    const bid = validBackupId(id) ? id : newBackupId(now);
    const rels = await listSnapshotFiles(io, p);
    const files = [];
    for (const rel of rels) {
        let text = null;
        try { text = await io.readText(`${p.bookName}/${rel}`); } catch { text = null; }
        if (text === null) continue;
        await io.writeText(p.backupFile(bid, rel), text, 'replace');
        files.push({ path: rel, chars: text.length });
    }
    const entry = { id: bid, at, reason, tag: String(tag ?? '').slice(0, 40), files };
    await updateJson(io, p.backupIndex, (cur) => {
        const items = normalizeIndex(cur).filter((x) => x.id !== bid);
        return { value: backupIndexDoc([entry, ...items]) };
    });
    const pruned = await pruneBackups(io, p, { keep });
    return {
        ...backupSummary(entry),
        pruned: pruned.removed,
    };
}

export async function readBackupIndex(io, p) {
    let raw = null;
    try { raw = await io.readJson(p.backupIndex); } catch { raw = null; }
    return normalizeIndex(raw);
}

/** 列出快照摘要（最新在前）。 */
export async function listBackups(io, p) {
    return (await readBackupIndex(io, p)).map(backupSummary);
}

/** 清理超出保留份数的旧快照。宿主无 deleteFile 时不动（不制造索引与磁盘的假账）。 */
export async function pruneBackups(io, p, { keep = BACKUP_KEEP } = {}) {
    const items = await readBackupIndex(io, p);
    const { drop } = prunePlan(items, { keep });
    if (drop.length === 0) return { removed: 0, kept: items.length };
    if (!canHardDelete(io)) return { removed: 0, kept: items.length, note: '宿主不支持 deleteFile，旧快照保留未删' };
    const removedIds = new Set();
    const failedIds = new Set();
    for (const item of drop) {
        let ok = true;
        for (const f of restorableFiles(item)) {
            const full = p.backupFile(item.id, f.path);
            try {
                const st = await io.stat(full);
                if (st !== null) await io.deleteFile(full, { version: st.info.version });
            } catch { ok = false; /* 单文件删失败不阻断整体清理：该快照留索引，下次再清 */ }
        }
        if (ok) removedIds.add(item.id);
        else failedIds.add(item.id);
    }
    if (removedIds.size > 0) {
        // 基于最新索引过滤（不拿读时快照整体覆盖）：清理期间并发新建的快照
        // 不许被这次重写吞掉。
        await updateJson(io, p.backupIndex, (cur) => ({
            value: backupIndexDoc(normalizeIndex(cur).filter((x) => !removedIds.has(x.id))),
        }));
    }
    const kept = items.filter((x) => !removedIds.has(x.id));
    return { removed: removedIds.size, kept: kept.length, ...(failedIds.size > 0 ? { note: `${failedIds.size} 份旧快照清理失败，索引保留待下次重试` } : {}) };
}

/**
 * 从快照恢复：先把当前状态再快照一份（reason='pre-restore'），再把快照内
 * 文件逐份写回原路径。恢复是显式动作，调用方须由作者/用户触发。
 * 两道硬闸：① pre-restore 快照失败即中止——没有退路的覆盖恢复不许发生；
 * ② 先把快照全部文件读齐校验可读，缺一份就整批中止，不做半恢复
 * （novel.json 已回旧版、账本还是新版的混合状态比不恢复更难收拾）。
 */
export async function restoreBackup(io, p, id, { keep = BACKUP_KEEP, now = Date.now() } = {}) {
    if (!validBackupId(id)) throw new Error(`快照 id 不合式：${String(id)}`);
    const items = await readBackupIndex(io, p);
    const item = items.find((x) => x.id === id);
    if (item === undefined) throw new Error(`快照不存在：${id}（novel_project action=backup 查看可用快照）`);
    const payloads = [];
    const missing = [];
    for (const f of restorableFiles(item)) {
        let text = null;
        try { text = await io.readText(p.backupFile(id, f.path)); } catch { text = null; }
        if (text === null) missing.push(f.path);
        else payloads.push({ path: f.path, text });
    }
    if (missing.length > 0) {
        throw new Error(`快照 ${id} 不完整：${missing.length} 个文件读不到（${missing.slice(0, 5).join('、')}）——已中止恢复，未写入任何文件。换一份快照，或先 novel_project action=backup 新建一份当前状态快照再处理`);
    }
    let preBackupId = null;
    try {
        const pre = await createBackup(io, p, { reason: `pre-restore:${id}`, now, keep: keep + 1 });
        preBackupId = pre.id;
    } catch (error) {
        throw new Error(`恢复前快照（pre-restore）创建失败，已中止恢复，未写入任何文件：${String(error?.message ?? error)}。先排查备份写入（磁盘/权限），或手动备份书目录后再恢复`);
    }
    const restored = [];
    for (const f of payloads) {
        await io.writeText(`${p.bookName}/${f.path}`, f.text, 'replace');
        restored.push(f.path);
    }
    return { restored: restored.length, skipped: [], preBackupId, files: restored };
}
