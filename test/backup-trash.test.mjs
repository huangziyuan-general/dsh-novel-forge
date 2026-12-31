// test/backup-trash.test.mjs — 书稿状态快照实备份 + 回收站（纯逻辑 + 真走工具链）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    BACKUP_KEEP, backupSummary, newBackupId, normalizeIndex, prunePlan, restorableFiles, validBackupId, validRelPath,
} from '../lib/backup.js';
import { newTrashId, normalizeTrashIndex, planTrashPrune, validTrashId } from '../lib/trash.js';
import { pruneBackups } from '../lib/backup-io.js';
import { TRASH_KEEP } from '../lib/trash.js';
import { purgeTrash, putTrash } from '../lib/trash-io.js';
import { pathsFor } from '../lib/store.js';

const { bootPlugin } = await import('./helpers/plugin.mjs');
const { chapterOf } = await import('./helpers/plugin.mjs');

test('backup 纯逻辑：id/路径校验、索引归一、保留计划', () => {
    const id = newBackupId(1700000000000, () => 0.5);
    assert.ok(validBackupId(id), '生成的 id 必须合式');
    assert.equal(validBackupId('../evil'), false);
    assert.equal(validBackupId('b_x'), false);

    assert.equal(validRelPath('设定/世界书.json'), true);
    assert.equal(validRelPath('../outside.md'), false);
    assert.equal(validRelPath('/abs/path.md'), false);
    assert.equal(validRelPath('设定\\x.md'), false);
    assert.equal(validRelPath('a//b.md'), false);

    const items = [
        { id: 'b_1_a', at: '2026-01-01T00:00:00.000Z', reason: 'manual', files: [{ path: 'novel.json', chars: 10 }, { path: '../x', chars: 1 }] },
        { id: 'b_2_b', at: '2026-01-02T00:00:00.000Z', reason: 'auto', files: [{ path: '设定/故事承诺书.md', chars: 100 }] },
        { id: 'bad id!', at: '2026-01-03T00:00:00.000Z', reason: 'x', files: [] },
        { id: 'b_2_b', at: '2026-01-04T00:00:00.000Z', reason: 'dup', files: [] },
    ];
    const norm = normalizeIndex(items);
    assert.equal(norm.length, 2, '坏行/重复 id 被剔除');
    assert.equal(norm[0].id, 'b_2_b', '按时间倒序');
    assert.equal(norm[1].files.length, 1, '非法相对路径的文件被剔掉');
    assert.equal(restorableFiles(norm[0]).length, 1);

    const { keep, drop } = prunePlan(norm, { keep: 1 });
    assert.equal(keep.length, 1);
    assert.equal(drop.length, 1);
    assert.equal(keep[0].id, 'b_2_b');
    assert.equal(BACKUP_KEEP, 5);
    assert.deepEqual(Object.keys(backupSummary(norm[1])).sort(), ['at', 'chars', 'fileCount', 'id', 'reason']);
});

test('trash 纯逻辑：id/索引归一/淘汰计划', () => {
    const id = newTrashId(1700000000000, () => 0.25);
    assert.ok(validTrashId(id));
    assert.equal(validTrashId('../../etc/passwd'), false);
    const norm = normalizeTrashIndex([
        { id: 't_1_a', at: '2026-01-01T00:00:00.000Z', kind: 'worldbook-entry', label: 'x' },
        { id: 't_2_b', at: '2026-01-02T00:00:00.000Z', kind: 'glossary-entry', label: 'y' },
        { id: 'nope', at: '2026-01-03T00:00:00.000Z', kind: 'x', label: 'z' },
    ]);
    assert.equal(norm.length, 2);
    assert.equal(norm[0].id, 't_2_b');
    const { keep, drop } = planTrashPrune(norm, { keep: 1 });
    assert.equal(keep[0].id, 't_2_b');
    assert.equal(drop[0].id, 't_1_a');
});

test('★ 备份：创建 → 列表 → 改坏后恢复（恢复前状态另存 pre-restore 快照）', async () => {
    const p = await bootPlugin({});
    const { tool, exec, read, exists, cleanup } = p;
    try {
        const B = '备份测试书';
        await tool('novel_project').execute({ action: 'init', book: B, title: B, genre: '悬疑' }, exec);
        await tool('novel_worldbook').execute({ action: 'add', book: B, id: 'W1', keywords: '钟', content: '钟楼夜漏。' }, exec);
        await tool('novel_project').execute({ action: 'promise', book: B, promise: '## 读者承诺清单\n- p1｜夜漏真相：每章推进一点\n' }, exec);

        const created = await tool('novel_project').execute({ action: 'backup', book: B, tag: '基线' }, exec);
        assert.equal(created.action, 'backup');
        assert.ok(validBackupId(created.backup.id));
        assert.ok(created.backup.fileCount >= 2, `至少备份 novel.json + 设定/世界书.json + 承诺书（实际 ${created.backup.fileCount}）`);
        assert.ok(exists(`${B}/.novel/backups/index.json`));
        assert.ok(exists(`${B}/.novel/backups/${created.backup.id}/novel.json`));

        const listed = await tool('novel_project').execute({ action: 'backups', book: B }, exec);
        assert.equal(listed.backups.length, 1);
        assert.equal(listed.backups[0].id, created.backup.id);

        // 把承诺书写坏，再恢复快照
        await tool('novel_project').execute({ action: 'promise', book: B, promise: '被误改的承诺书' }, exec);
        assert.match(read(`${B}/设定/故事承诺书.md`), /被误改/);
        const restored = await tool('novel_project').execute({ action: 'backup_restore', book: B, backupId: created.backup.id }, exec);
        assert.equal(restored.action, 'backup_restore');
        assert.ok(restored.backup.restored >= 1, '至少恢复了承诺书');
        assert.match(read(`${B}/设定/故事承诺书.md`), /夜漏真相/);
        assert.ok(validBackupId(restored.backup.preBackupId), '恢复前状态另存快照（可反悔）');
        assert.equal(read(`${B}/设定/世界书.json`).includes('钟楼夜漏'), true, '世界书也回到快照时点');
    } finally {
        cleanup();
    }
});

test('★ 自动备份：写章提交前自动快照（正文不备份），快照数受保留份数约束', async () => {
    const p = await bootPlugin({});
    const { tool, exec, exists, cleanup } = p;
    try {
        const B = '自动备份书';
        await tool('novel_project').execute({ action: 'init', book: B, title: B, genre: '悬疑' }, exec);
        await tool('novel_project').execute({ action: 'promise', book: B, promise: '## 读者承诺清单\n- p1｜追查\n' }, exec);
        await p.approveOutline(B, 1);
        const w = await tool('novel_write_chapter').execute({
            book: B, chapter: 1, title: '雨夜', content: chapterOf(2200),
            summary: '第一章', cast: '测试角色',
        }, exec);
        assert.equal(w.chapter, 1);
        assert.ok(exists(`${B}/.novel/backups/index.json`), '写章后自动产生快照');
        const listed = await tool('novel_project').execute({ action: 'backups', book: B }, exec);
        assert.ok(listed.backups.length >= 1);
        assert.ok(listed.backups.some((b) => b.reason.includes('auto:chapter:1')), '自动快照原因可见');
        // 正文不备份：快照里没有 正文/ 文件（正文版本化永不覆盖）
        const auto = listed.backups.find((b) => b.reason.includes('auto:chapter:1'));
        assert.equal(exists(`${B}/.novel/backups/${auto.id}/正文`), false, '正文不进入状态快照');
        assert.ok(exists(`${B}/.novel/backups/${auto.id}/novel.json`), 'novel.json 在快照内');
    } finally {
        cleanup();
    }
});

test('★ 回收站：世界书条目/场景契约/术语删除前存证，可恢复', async () => {
    const p = await bootPlugin({});
    const { tool, exec, cleanup } = p;
    try {
        const B = '回收站测试书';
        await tool('novel_project').execute({ action: 'init', book: B, title: B, genre: '悬疑' }, exec);
        // 世界书条目
        await tool('novel_worldbook').execute({ action: 'add', book: B, id: 'W1', keywords: '钟', content: '钟楼夜漏。' }, exec);
        await tool('novel_worldbook').execute({ action: 'remove', book: B, id: 'W1' }, exec);
        assert.equal((await tool('novel_worldbook').execute({ action: 'list', book: B }, exec)).count, 0);
        // 场景契约
        await tool('novel_scene').execute({ action: 'save', book: B, chapter: 1, scene: '钟楼夜查', participants: '测试角色' }, exec);
        await tool('novel_scene').execute({ action: 'delete', book: B, chapter: 1 }, exec);
        // 术语
        await tool('novel_glossary').execute({ action: 'add', book: B, term: '刻漏', definition: '计时器' }, exec);
        await tool('novel_glossary').execute({ action: 'remove', book: B, term: '刻漏' }, exec);

        const listed = await tool('novel_project').execute({ action: 'trash', book: B }, exec);
        assert.equal(listed.action, 'trash');
        const kinds = listed.trash.map((t) => t.kind).sort();
        assert.deepEqual(kinds, ['glossary-entry', 'scene-contract', 'worldbook-entry']);

        for (const item of listed.trash) {
            const r = await tool('novel_project').execute({ action: 'trash_restore', book: B, backupId: item.id }, exec);
            assert.equal(r.trashRestore.restored, true, `恢复 ${item.kind} 应成功：${r.trashRestore.note}`);
        }
        assert.equal((await tool('novel_worldbook').execute({ action: 'list', book: B }, exec)).count, 1, '世界书条目回来了');
        assert.equal((await tool('novel_scene').execute({ action: 'list', book: B }, exec)).count, 1, '场景契约回来了');
        assert.equal((await tool('novel_glossary').execute({ action: 'list', book: B }, exec)).count, 1, '术语回来了');

        // 再恢复一次：同条目已在 → 不重复写（restored:false 且说明原因）
        const again = await tool('novel_project').execute({ action: 'trash_restore', book: B, backupId: listed.trash[0].id }, exec);
        assert.equal(again.trashRestore.restored, false);
        assert.match(again.trashRestore.note, /已有|已存在/);

        // 清除（宿主替身无 deleteFile → 不伪造删除，返回原因）
        const purged = await tool('novel_project').execute({ action: 'trash_purge', book: B }, exec);
        assert.equal(purged.action, 'trash_purge');
        assert.ok(Number.isInteger(purged.trashPurged.removed));
        assert.ok(Number.isInteger(purged.trashPurged.kept));
    } finally {
        cleanup();
    }
});

function memoryBookIo(failDelete = new Set()) {
    const files = new Map();
    let stamp = 0;
    return {
        files,
        failDelete,
        async readJson(p) { return files.has(p) ? JSON.parse(JSON.stringify(files.get(p))) : null; },
        async readJsonWithVersion(p) {
            stamp += 1;
            return { value: files.has(p) ? JSON.parse(JSON.stringify(files.get(p))) : null, version: stamp };
        },
        async writeJsonAtVersion(p, value) { files.set(p, JSON.parse(JSON.stringify(value))); },
        async writeJson(p, value) { files.set(p, JSON.parse(JSON.stringify(value))); },
        async stat(p) { return files.has(p) ? { info: { version: 1 } } : null; },
        async deleteFile(p) {
            if (failDelete.has(p)) throw new Error('EIO');
            files.delete(p);
        },
    };
}

test('清理失败时索引保留待下次重试：pruneBackups / putTrash / purgeTrash', async () => {
    const p = pathsFor('失败清理书');
    const io = memoryBookIo();
    const oldId = newBackupId(1700000000000, () => 0.5);
    const newId = newBackupId(1700000001000, () => 0.5);
    const oldFile = p.backupFile(oldId, '设定/世界书.json');
    const newFile = p.backupFile(newId, 'novel.json');
    io.files.set(oldFile, '{"old":true}');
    io.files.set(newFile, '{"new":true}');
    io.files.set(p.backupIndex, {
        version: 1,
        items: [
            { id: newId, at: new Date(1700000001000).toISOString(), reason: 'manual', files: [{ path: 'novel.json', chars: 10 }] },
            { id: oldId, at: new Date(1700000000000).toISOString(), reason: 'manual', files: [{ path: '设定/世界书.json', chars: 10 }] },
        ],
    });
    io.failDelete.add(oldFile);
    const failed = await pruneBackups(io, p, { keep: 1 });
    assert.equal(failed.removed, 0, '删除失败的快照不计入 removed');
    assert.equal(failed.kept, 2, '失败的旧快照留在索引里');
    assert.match(failed.note ?? '', /清理失败/);
    assert.equal(io.files.get(p.backupIndex).items.length, 2, '索引不得提前摘掉失败项');
    assert.equal(io.files.has(oldFile), true);
    io.failDelete.delete(oldFile);
    const retried = await pruneBackups(io, p, { keep: 1 });
    assert.equal(retried.removed, 1);
    assert.equal(retried.kept, 1);
    assert.deepEqual(io.files.get(p.backupIndex).items.map((x) => x.id), [newId]);

    // 回收站：putTrash 超限清理失败时索引保留
    const pt = pathsFor('失败清理回收站');
    const tio = memoryBookIo();
    const oldEntries = [];
    for (let i = 0; i < TRASH_KEEP; i += 1) {
        const tid = newTrashId(1700000000000 + i * 1000, () => 0.25);
        oldEntries.push({ id: tid, at: new Date(1700000000000 + i * 1000).toISOString(), kind: 'glossary-entry', label: '旧' });
        tio.files.set(pt.trashItem(tid), { id: tid, at: new Date(1700000000000 + i * 1000).toISOString(), kind: 'glossary-entry', label: '旧', payload: {} });
    }
    tio.files.set(pt.trashIndex, { version: 1, items: oldEntries });
    const droppedId = oldEntries[0].id; // 最旧 = 时间最小
    tio.failDelete.add(pt.trashItem(droppedId));
    const entry = await putTrash(tio, pt, { kind: 'glossary-entry', label: '新', payload: {}, now: 1800000000000 });
    assert.ok(validTrashId(entry.id));
    const keptIndex = tio.files.get(pt.trashIndex).items;
    assert.equal(keptIndex.length, TRASH_KEEP + 1, '清理失败的旧条目仍留在索引（含新条目）');
    assert.ok(keptIndex.some((x) => x.id === droppedId), '被删失败的条目索引保留');

    // purgeTrash：失败项留索引，成功项才移除
    const pp = pathsFor('清除失败书');
    const pio = memoryBookIo();
    const idA = newTrashId(1700000000000, () => 0.1);
    const idB = newTrashId(1700000001000, () => 0.1);
    for (const id of [idA, idB]) {
        pio.files.set(pp.trashItem(id), { id, at: new Date(1700000000000).toISOString(), kind: 'glossary-entry', label: 'x', payload: {} });
    }
    pio.files.set(pp.trashIndex, {
        version: 1,
        items: [
            { id: idB, at: new Date(1700000001000).toISOString(), kind: 'glossary-entry', label: 'b' },
            { id: idA, at: new Date(1700000000000).toISOString(), kind: 'glossary-entry', label: 'a' },
        ],
    });
    pio.failDelete.add(pp.trashItem(idA));
    const purged = await purgeTrash(pio, pp);
    assert.equal(purged.removed, 1);
    assert.equal(purged.kept, 1);
    assert.deepEqual(pio.files.get(pp.trashIndex).items.map((x) => x.id), [idA], '删除失败的条目留在索引待重试');
    assert.equal(pio.files.has(pp.trashItem(idA)), true);
});
