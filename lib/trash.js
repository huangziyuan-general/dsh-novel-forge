// lib/trash.js — 回收站（纯函数，零 IO）。
//
// 收录会被原地删改的书稿内容（整书软删的 novel.json、被删的世界书条目、被删的场景契约、
// 被删的术语），删除前先留一份到 `.novel/trash/<id>.json`，索引 `.novel/trash/index.json`。
// 与备份的分工：备份是「整本书的可变状态快照」，回收站是「单条被删内容的可恢复坟场」——
// 删错了单条不必整本回滚。

export const TRASH_KINDS = ['book-meta', 'worldbook-entry', 'scene-contract', 'glossary-entry', 'file'];
export const TRASH_KEEP = 100;

export function newTrashId(now = Date.now(), rand = Math.random) {
    const t = (Number.isFinite(now) ? Math.trunc(now) : Date.now()).toString(36);
    const r = Math.floor((typeof rand === 'function' ? rand() : 0) * 36 ** 4).toString(36).padStart(4, '0');
    return `t_${t}_${r}`;
}

export function validTrashId(id) {
    return typeof id === 'string' && /^t_[0-9a-z]{1,12}_[0-9a-z]{1,8}$/.test(id);
}

export function normalizeTrashIndex(raw) {
    const rows = Array.isArray(raw?.items) ? raw.items : Array.isArray(raw) ? raw : [];
    const seen = new Set();
    const items = [];
    for (const row of rows) {
        if (row === null || typeof row !== 'object') continue;
        const id = typeof row.id === 'string' ? row.id : '';
        if (!validTrashId(id) || seen.has(id)) continue;
        seen.add(id);
        items.push({
            id,
            at: typeof row.at === 'string' ? row.at : '',
            kind: typeof row.kind === 'string' ? row.kind : 'file',
            label: typeof row.label === 'string' ? row.label : '',
        });
    }
    items.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : (a.id < b.id ? 1 : -1)));
    return items;
}

export function trashIndexDoc(items) {
    return { version: 1, items };
}

/** 超出上限时排出最旧的若干条。 */
export function planTrashPrune(items, { keep = TRASH_KEEP } = {}) {
    const sorted = normalizeTrashIndex(items);
    const n = Number.isInteger(keep) && keep >= 1 ? keep : TRASH_KEEP;
    return { keep: sorted.slice(0, n), drop: sorted.slice(n) };
}
