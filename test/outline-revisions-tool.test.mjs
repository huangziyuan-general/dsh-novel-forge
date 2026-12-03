// test/outline-revisions-tool.test.mjs — 大纲修订历史的工具面（真走 bootPlugin）。
//
// 三条红线：
//   · 首写（无旧大纲）→ 不落修订历史行、回执不带 outlineRevision 键（零回归）；
//   · 覆盖已有大纲 → 旧全文快照进台账（source:'outline'），回执带 outlineRevision.v，
//     live 文件是新版；restore 走追加语义（回退前先快照当前 live，回退本身可再撤销）；
//   · restore 的 v 不存在 → 响亮失败（列出可用版本号），绝不静默写空。

import { test } from 'node:test';
import assert from 'node:assert/strict';

const { bootPlugin } = await import('./helpers/plugin.mjs');

const V1 = [
    '# 大纲',
    '## 卷一 青石镇（第1–30章）',
    '- 父子双穿、双系统上线，黑风寨战书压顶。',
].join('\n');
const V2 = [
    '# 大纲',
    '## 卷一 青石镇（第1–30章）',
    '- 父子双穿、双系统上线；新增黑风寨夜袭前置战。',
    '## 卷二 县城（第31–70章）',
    '- 收徒扬名，三宗争抢。',
].join('\n');

test('★ 工具面：首写不落历史 / 覆盖落 v1 / restore 追加语义 / v 不存在响亮失败', async () => {
    const p = await bootPlugin({});
    const { tool, exec, cleanup, read } = p;
    try {
        const B = '大纲修订书';
        await tool('novel_project').execute({ action: 'init', book: B, title: B, genre: '玄幻' }, exec);

        // ① 首写：无旧文 → 不落历史行，回执不带 outlineRevision
        const first = await tool('novel_outline').execute({ action: 'save_book', book: B, outline: V1 }, exec);
        assert.equal(first.outlineRevision, undefined, '首写不掺修订历史键');

        // ② 覆盖：旧全文落 v1（source:'outline'），回执带 outlineRevision.v=1，live 是新文
        const second = await tool('novel_outline').execute({ action: 'save_book', book: B, outline: V2 }, exec);
        assert.equal(second.outlineRevision?.v, 1, '覆盖时旧版快照 v1');
        assert.equal(second.outlineRevision?.revisions?.[0]?.source, 'outline', '来源标记 outline');
        const liveAfterSave = read(`${B}/大纲/全书大纲.md`);
        assert.ok(liveAfterSave.includes('夜袭前置战'), 'live 已是新文');
        const revRaw = JSON.parse(read(`${B}/.novel/outline-revisions.json`));
        assert.equal(revRaw.length, 1, '台账一行');
        assert.ok(revRaw[0].content.includes('黑风寨战书压顶'), '快照的是旧全文');

        // ③ outline_revisions：紧凑视图（v/chars/source），next 带 restore 指引
        const list = await tool('novel_outline').execute({ action: 'outline_revisions', book: B }, exec);
        assert.equal(list.outlineRevision.revisions.length, 1, 'list 一行');
        assert.equal(list.outlineRevision.revisions[0].v, 1, '紧凑视图带 v');
        assert.ok(!JSON.stringify(list).includes('黑风寨战书压顶'), 'list 不带全文（紧凑）');
        assert.match(list.next, /outline_restore/);

        // ④ outline_restore v=1：live 写回旧版；当前 live 先快照 v2（追加语义）
        const restore = await tool('novel_outline').execute({ action: 'outline_restore', book: B, v: 1 }, exec);
        assert.equal(restore.v, 1);
        assert.equal(restore.restored?.v, 2, '当前 live 先快照 v2（回退可再撤销）');
        const liveAfterRestore = read(`${B}/大纲/全书大纲.md`);
        assert.ok(liveAfterRestore.includes('黑风寨战书压顶'), 'live 已回退到 v1 全文');
        assert.ok(!liveAfterRestore.includes('夜袭前置战'), '新文不再在 live');
        const revAfterRestore = JSON.parse(read(`${B}/.novel/outline-revisions.json`));
        assert.equal(revAfterRestore.length, 2, '历史只增长（v1 旧版 + v2 被替换版）');
        assert.equal(revAfterRestore[1].source, 'outline-restore', '回退快照来源标记');
        assert.match(revAfterRestore[1].note, /回退自 v1/);
        const auditLog = read(`${B}/.novel/audit.jsonl`);
        assert.ok(auditLog.includes('outline/restore'), 'audit 行可追溯');

        // ⑤ restore 后再 list：v2 在前（倒序），两行
        const list2 = await tool('novel_outline').execute({ action: 'outline_revisions', book: B }, exec);
        assert.deepEqual(list2.outlineRevision.revisions.map((x) => x.v), [2, 1], '倒序紧凑视图');

        // ⑥ v 不存在 → 响亮失败（列出可用版本号）
        await assert.rejects(
            () => tool('novel_outline').execute({ action: 'outline_restore', book: B, v: 99 }, exec),
            /没有 v99/,
        );

        // ⑦ save_book 的 major note 升级为真备份文案（提 outline_restore 指引）
        const swap = await tool('novel_outline').execute({ action: 'save_book', book: B, outline: V2 }, exec);
        if (swap.anchorDiff?.major) {
            assert.match(swap.note, /outline_restore/, 'major note 指到真回退通道');
            assert.ok(!swap.note.includes('不自动保留'), '不再说「旧版全文不自动保留」（已有历史）');
        }
    } finally {
        cleanup();
    }
});

test('★ 快照写失败必须中止覆盖：live 大纲一字不动，不许静默丢历史（M-1 回归）', async () => {
    const p = await bootPlugin({});
    const { tool, exec, cleanup, read, exists, ctx } = p;
    try {
        const B = '快照失败书';
        await tool('novel_project').execute({ action: 'init', book: B, title: B, genre: '玄幻' }, exec);
        await tool('novel_outline').execute({ action: 'save_book', book: B, outline: V1 }, exec);

        // 故障注入：修订台账落盘失败（磁盘满/权限/版本冲突的最小模拟）
        const realWriteText = ctx.fs.writeText.bind(ctx.fs);
        ctx.fs.writeText = async (target, content, intent) => {
            if (String(target.targetKey).includes('outline-revisions.json')) throw new Error('模拟：台账写入失败');
            return realWriteText(target, content, intent);
        };
        try {
            // 覆盖：快照先落盘——失败 → 抛错中止，live 不许被换成新文
            await assert.rejects(
                () => tool('novel_outline').execute({ action: 'save_book', book: B, outline: V2 }, exec),
                /台账写入失败/,
                '快照失败必须响亮抛出（旧实现 .catch 吞掉后照跑覆盖 → 旧大纲永久丢失）',
            );
            const liveAfterFail = read(`${B}/大纲/全书大纲.md`);
            assert.ok(liveAfterFail.includes('黑风寨战书压顶'), 'live 仍是旧文（覆盖被中止）');
            assert.ok(!liveAfterFail.includes('夜袭前置战'), '新文一个字都没落');
            assert.equal(exists(`${B}/.novel/outline-revisions.json`), false, '台账根本没被创建（覆盖在快照处中止）');
        } finally {
            ctx.fs.writeText = realWriteText;
        }

        // 恢复后照常工作（失败不留后遗症）
        const ok = await tool('novel_outline').execute({ action: 'save_book', book: B, outline: V2 }, exec);
        assert.equal(ok.outlineRevision?.v, 1, '恢复后覆盖照常落 v1 快照');
    } finally {
        cleanup();
    }
});
