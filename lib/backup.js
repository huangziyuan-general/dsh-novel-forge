// lib/backup.js — 书稿状态快照备份（纯函数，零 IO）。
//
// 为什么只备份「可变状态文件」而不备份正文：
//   正文版本化落盘（第N章-标题-vK.md）**永不覆盖**，新版永远是新文件——
//   正文的时光机已经是文件系统本身。真正会被原地改写的只有 novel.json 与
//   大纲 / 人物 / 设定 / 账本 这些 JSON/Markdown 文档（世界书改错一条、
//   账本被误覆盖、承诺书手滑清空…）。快照口径就是这一组文件：
//   「改错之前长什么样」有地方可翻、可还原。
//
// 存放下 `.novel/backups/`：
//   index.json              {version, items:[{id, at, reason, tag, files:[{path, chars}]}]}
//   <id>/<相对路径>          逐文件原文（与书目录同构，恢复即原样写回）
//
// 保留策略：默认保留最近 BACKUP_KEEP 份；超出部分由 prunePlan 排出（IO 侧仅在
// 宿主支持 deleteFile 时真删，否则保留——宁可占盘也不留「索引说没了、文件还在」的假账）。

export const BACKUP_KEEP = 5;
export const BACKUP_INDEX_VERSION = 1;

/** 快照覆盖的目录（书目录相对路径）。正文刻意不在列——见文件头。 */
export const SNAPSHOT_DIRS = ['大纲', '大纲/细纲', '人物', '设定', '账本'];

/** 备份 id：`b_<时间 base36>_<随机 base36>`（字母数字下划线，可直接做目录名）。 */
export function newBackupId(now = Date.now(), rand = Math.random) {
    const t = (Number.isFinite(now) ? Math.trunc(now) : Date.now()).toString(36);
    const r = Math.floor((typeof rand === 'function' ? rand() : 0) * 36 ** 4).toString(36).padStart(4, '0');
    return `b_${t}_${r}`;
}

export function validBackupId(id) {
    return typeof id === 'string' && /^b_[0-9a-z]{1,12}_[0-9a-z]{1,8}$/.test(id);
}

/** 相对路径必须是书目录内的安全相对路径（禁绝对路径 / 反斜杠 / 空段 / ..）。 */
export function validRelPath(rel) {
    if (typeof rel !== 'string' || rel === '' || rel.length > 512) return false;
    if (rel.startsWith('/') || rel.includes('\\') || rel.includes('\0')) return false;
    return rel.split('/').every((seg) => seg !== '' && seg !== '.' && seg !== '..');
}

/** 索引归一（容忍旧形状/坏行）：返回按时间倒序的条目数组。 */
export function normalizeIndex(raw) {
    const rows = Array.isArray(raw?.items) ? raw.items : Array.isArray(raw) ? raw : [];
    const seen = new Set();
    const items = [];
    for (const row of rows) {
        if (row === null || typeof row !== 'object') continue;
        const id = typeof row.id === 'string' ? row.id : '';
        if (!validBackupId(id) || seen.has(id)) continue;
        seen.add(id);
        const files = (Array.isArray(row.files) ? row.files : [])
            .filter((f) => f !== null && typeof f === 'object' && validRelPath(f.path))
            .map((f) => ({ path: f.path, chars: Number.isInteger(f.chars) ? f.chars : 0 }));
        items.push({
            id,
            at: typeof row.at === 'string' ? row.at : '',
            reason: typeof row.reason === 'string' ? row.reason : '',
            tag: typeof row.tag === 'string' ? row.tag : '',
            files,
        });
    }
    items.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : (a.id < b.id ? 1 : -1)));
    return items;
}

export function backupIndexDoc(items) {
    return { version: BACKUP_INDEX_VERSION, items };
}

/** 保留最近 keep 份：返回 { keep, drop }（都按时间倒序）。keep 非法时回退默认。 */
export function prunePlan(items, { keep = BACKUP_KEEP } = {}) {
    const sorted = normalizeIndex(items);
    const n = Number.isInteger(keep) && keep >= 1 ? keep : BACKUP_KEEP;
    return { keep: sorted.slice(0, n), drop: sorted.slice(n) };
}

/** 列表视图用的摘要（不含逐文件明细时也够看懂）。 */
export function backupSummary(item) {
    const files = Array.isArray(item?.files) ? item.files : [];
    return {
        id: item?.id ?? '',
        at: item?.at ?? '',
        reason: item?.reason ?? '',
        ...(item?.tag ? { tag: item.tag } : {}),
        fileCount: files.length,
        chars: files.reduce((acc, f) => acc + (Number.isInteger(f?.chars) ? f.chars : 0), 0),
    };
}

/** 恢复前的最低形状校验：返回可写回的文件清单（跳过非法路径）。 */
export function restorableFiles(item) {
    const files = Array.isArray(item?.files) ? item.files : [];
    return files.filter((f) => f !== null && typeof f === 'object' && validRelPath(f.path));
}
