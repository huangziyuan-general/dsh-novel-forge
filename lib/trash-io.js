// lib/trash-io.js — 回收站 IO（所有书稿读写经 io 抽象）。
import { updateJson } from './fsio.js';
import { canHardDelete } from './retention.js';
import {
    TRASH_KEEP, newTrashId, normalizeTrashIndex, planTrashPrune, trashIndexDoc, validTrashId,
} from './trash.js';

async function readIndex(io, p) {
    let raw = null;
    try { raw = await io.readJson(p.trashIndex); } catch { raw = null; }
    return normalizeTrashIndex(raw);
}

/** 删除前存证：写入 payload 文件 + 追加索引。返回条目摘要。 */
export async function putTrash(io, p, { kind, label = '', payload, now = Date.now(), id } = {}) {
    const tid = validTrashId(id) ? id : newTrashId(now);
    const at = new Date(now).toISOString();
    const record = {
        id: tid,
        at,
        kind: String(kind ?? 'file'),
        label: String(label ?? '').slice(0, 80),
        payload: payload ?? null,
    };
    await io.writeJson(p.trashItem(tid), record);
    const entry = { id: tid, at, kind: record.kind, label: record.label };
    await updateJson(io, p.trashIndex, (cur) => {
        const items = normalizeTrashIndex(cur).filter((x) => x.id !== tid);
        return { value: trashIndexDoc([entry, ...items]) };
    });
    // 超上限：宿主可硬删时清理最旧的 payload + 索引；否则保留索引（不造成「索引没了坟还在」）
    const items = await readIndex(io, p);
    const { drop } = planTrashPrune(items, { keep: TRASH_KEEP });
    if (drop.length > 0 && canHardDelete(io)) {
        const removedIds = new Set();
        for (const item of drop) {
            const file = p.trashItem(item.id);
            try {
                const st = await io.stat(file);
                if (st !== null) await io.deleteFile(file, { version: st.info.version });
                removedIds.add(item.id);
            } catch { /* 单条清理失败不阻断：该条留索引，下次再清 */ }
        }
        if (removedIds.size > 0) {
            await updateJson(io, p.trashIndex, (cur) => ({
                value: trashIndexDoc(normalizeTrashIndex(cur).filter((x) => !removedIds.has(x.id))),
            }));
        }
    }
    return entry;
}

/** 列出回收站条目（不含 payload 原文）。 */
export async function listTrash(io, p) {
    return readIndex(io, p);
}

/** 读一条完整记录（含 payload）。不存在返回 null。 */
export async function readTrashItem(io, p, id) {
    if (!validTrashId(id)) return null;
    try {
        const rec = await io.readJson(p.trashItem(id));
        if (rec === null || typeof rec !== 'object' || rec.id !== id) return null;
        return rec;
    } catch {
        return null;
    }
}

/**
 * 恢复一条回收站条目。
 * 各 kind 的落点：worldbook-entry → 设定/世界书.json；scene-contract → 设定/场景契约.json；
 * glossary-entry → 设定/术语表.json；book-meta → novel.json（仅当现文件为空/缺失，不覆盖在用书）；
 * file → payload.path（书内相对路径，且仅当现位置为空/缺失）。
 * fail-loud：已存在同 id/同条目的内容不重复写（返回 restored:false 说明原因）。
 */
export async function restoreTrash(io, p, id) {
    if (!validTrashId(id)) throw new Error(`回收站条目 id 不合式：${String(id)}`);
    const rec = await readTrashItem(io, p, id);
    if (rec === null) throw new Error(`回收站里没有条目：${id}（novel_project action=trash 查看）`);
    const payload = rec.payload ?? {};
    if (rec.kind === 'worldbook-entry') {
        const entry = payload.entry;
        if (entry === null || typeof entry !== 'object') throw new Error('回收站条目损坏：缺世界书条目内容');
        const outcome = await updateJson(io, p.worldbook, (cur) => {
            const rows = Array.isArray(cur) ? cur : [];
            if (rows.some((x) => String(x?.id) === String(entry.id))) return undefined;
            return { value: [...rows, entry], result: { total: rows.length + 1 } };
        });
        const restored = outcome?.result !== undefined;
        const total = restored ? outcome.result.total : 0;
        return restored
            ? { id, kind: rec.kind, restored: true, note: `已恢复世界书条目 ${entry.id}（当前 ${total} 条）` }
            : { id, kind: rec.kind, restored: false, note: `世界书里已有 id=${entry.id} 的条目，未重复写入` };
    }
    if (rec.kind === 'scene-contract') {
        const chapter = payload.chapter;
        if (!Number.isInteger(chapter) || payload.contract === null || typeof payload.contract !== 'object') {
            throw new Error('回收站条目损坏：缺场景契约内容');
        }
        const outcome = await updateJson(io, p.sceneContracts, (cur) => {
            const obj = cur !== null && typeof cur === 'object' && !Array.isArray(cur) ? { ...cur } : {};
            if (obj[String(chapter)] !== undefined) return undefined;
            obj[String(chapter)] = payload.contract;
            return { value: obj, result: { restored: true } };
        });
        const restored = outcome?.result?.restored === true;
        return { id, kind: rec.kind, restored, note: restored ? `已恢复第${chapter}章场景契约` : `第${chapter}章场景契约已存在，未覆盖` };
    }
    if (rec.kind === 'glossary-entry') {
        const term = typeof payload.term === 'string' ? payload.term : '';
        if (term === '') throw new Error('回收站条目损坏：缺术语');
        const outcome = await updateJson(io, p.glossary, (cur) => {
            const rows = Array.isArray(cur) ? cur : [];
            if (rows.some((x) => String(x?.term) === term)) return undefined;
            return { value: [...rows, { term, definition: String(payload.definition ?? '') }], result: { restored: true } };
        });
        const restored = outcome?.result?.restored === true;
        return restored
            ? { id, kind: rec.kind, restored: true, note: `已恢复术语「${term}」` }
            : { id, kind: rec.kind, restored: false, note: `术语表里已有「${term}」，未重复写入` };
    }
    if (rec.kind === 'book-meta') {
        const content = typeof payload.content === 'string' ? payload.content : '';
        if (content.trim() === '') throw new Error('回收站条目损坏：novel.json 内容为空');
        const cur = await io.readText(p.meta);
        if (cur !== null && cur.trim() !== '') {
            return { id, kind: rec.kind, restored: false, note: '当前 novel.json 非空（书未被删除或已重建），不覆盖' };
        }
        await io.writeText(p.meta, content, 'replace');
        return { id, kind: rec.kind, restored: true, note: '已恢复 novel.json（被面板删除的书回到列表）' };
    }
    if (rec.kind === 'file') {
        const rel = typeof payload.path === 'string' ? payload.path : '';
        if (!/^[^/]+(\/[^/]+)*$/.test(rel) || rel.split('/').some((s) => s === '.' || s === '..') || rel.includes('\\')) {
            throw new Error(`回收站条目路径非法：${rel}`);
        }
        const target = `${p.bookName}/${rel}`;
        const cur = await io.readText(target);
        if (cur !== null && cur.trim() !== '') {
            return { id, kind: rec.kind, restored: false, note: `${rel} 当前非空，不覆盖` };
        }
        await io.writeText(target, String(payload.content ?? ''), 'replace');
        return { id, kind: rec.kind, restored: true, note: `已恢复文件 ${rel}` };
    }
    throw new Error(`回收站条目类型不支持恢复：${rec.kind}`);
}

/** 彻底清除：给了 id 清一条，没给清空全部。无 deleteFile 时不动；删除失败的条目留索引待重试。 */
export async function purgeTrash(io, p, id) {
    const items = await readIndex(io, p);
    const targets = typeof id === 'string' && id !== ''
        ? items.filter((x) => x.id === id)
        : items;
    if (targets.length === 0) return { removed: 0, kept: items.length };
    const removedIds = new Set();
    if (canHardDelete(io)) {
        for (const item of targets) {
            const file = p.trashItem(item.id);
            try {
                const st = await io.stat(file);
                if (st !== null) await io.deleteFile(file, { version: st.info.version });
                removedIds.add(item.id);
            } catch { /* 单条失败不阻断：索引保留待下次 */ }
        }
    } else {
        return { removed: 0, kept: items.length, note: '宿主不支持 deleteFile，无法彻底清除回收站文件' };
    }
    if (removedIds.size === 0) return { removed: 0, kept: items.length };
    const kept = items.filter((x) => !removedIds.has(x.id));
    await updateJson(io, p.trashIndex, (cur) => ({
        value: trashIndexDoc(normalizeTrashIndex(cur).filter((x) => !removedIds.has(x.id))),
    }));
    return { removed: removedIds.size, kept: kept.length };
}
