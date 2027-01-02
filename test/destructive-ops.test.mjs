// test/destructive-ops.test.mjs — 破坏性/还原类动作：模型面闸门 + 人通道 + 共享实现。
//
// 这组动作（backup_restore / trash_purge / rollback 执行与撤销 / promise_restore）在
// requireHumanProject 开着时被模型面拒（lib/project-gates.js 的 assertDestructiveAllowed）。
// 闸门只锁模型面——**人通道必须真的存在**，否则这族动作在宿主通道就是彻底不可达
// （模型面被拒、面板没入口、REST 没路由）。本文件钉住两件事：
//   ① 模型面确实被拒，且拒绝文案指向人通道（不是死路）；
//   ② 人通道有对应路由，且模型面与人通道**共用同一份实现**（lib/destructive-ops.js）。
//
// 第 ② 条不是风格洁癖：回退那套事务序（快照先行 → 回读校验 → 账本打标 → 落标 →
// 补偿摘标）抄第二份必错一处，错的还是「失败后状态是否干净」这种最贵的面。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const { bootPlugin } = await import('./helpers/plugin.mjs');
const { pathsFor } = await import('../lib/store.js');
const { executeRollbackOp, cancelRollbackOp } = await import('../lib/destructive-ops.js');

const REPO = path.join(import.meta.dirname, '..');

/** 造一本有 3 章 + 一行第 3 章账本的书（直接落盘，不走写章链——这里要测的是回退事务序）。 */
function seedBook(root, book) {
    const chapters = {};
    for (const n of [1, 2, 3]) {
        const file = `正文/第${n}章-测试-v1.md`;
        fs.mkdirSync(path.join(root, book, '正文'), { recursive: true });
        fs.writeFileSync(path.join(root, book, file), `第${n}章的正文内容。\n`);
        chapters[String(n)] = {
            title: '测试', versions: [1], files: [{ version: 1, file }],
            latest: 1, path: file, chars: 100, summary: `第${n}章`,
        };
    }
    const novel = { id: 'nb_test', title: book, stage: 'writing', chapters, sessions: [] };
    fs.mkdirSync(path.join(root, book, '账本'), { recursive: true });
    fs.writeFileSync(path.join(root, book, 'novel.json'), JSON.stringify(novel, null, 2));
    fs.writeFileSync(path.join(root, book, '账本', 'facts.json'), JSON.stringify([
        { entity: '测试角色', key: '状态', value: '活', chapter: 3, ts: '2026-01-01T00:00:00.000Z' },
    ], null, 2));
    fs.writeFileSync(path.join(root, book, '账本', '伏笔.json'), '[]');
    fs.writeFileSync(path.join(root, book, '账本', 'cognition.json'), '[]');
    fs.writeFileSync(path.join(root, book, '账本', 'relations.json'), '[]');
    fs.writeFileSync(path.join(root, book, '账本', 'arcs.json'), '[]');
    fs.writeFileSync(path.join(root, book, '账本', 'pledges.json'), '[]');
    return novel;
}

test('★ 模型面：人工闸开着时五个破坏性动作全被拒，且文案指向人通道', async () => {
    const p = await bootPlugin({ config: { requireHumanProject: true } });
    const { tool, exec, cleanup, root } = p;
    try {
        const B = '闸门测试书';
        await tool('novel_project').execute({ action: 'init', book: B, title: B }, exec);
        seedBook(root, B);

        const cases = [
            { action: 'backup_restore', extra: { backupId: 'b_x' } },
            { action: 'trash_purge', extra: {} },
            { action: 'rollback', extra: { to: 2, execute: true } },
            { action: 'rollback_cancel', extra: {} },
            { action: 'promise_restore', extra: { v: 1 } },
        ];
        for (const c of cases) {
            await assert.rejects(
                () => tool('novel_project').execute({ action: c.action, book: B, ...c.extra }, exec),
                (error) => {
                    const msg = String(error?.message ?? error);
                    assert.match(msg, /requireHumanProject 已开/, `${c.action}：拒绝文案要说明是人工闸拦的`);
                    assert.match(msg, /面板|REST/, `${c.action}：拒绝文案要指向人通道，不许是死路`);
                    return true;
                },
                `${c.action}：人工闸开着时模型面必须拒绝`,
            );
        }
    } finally { cleanup(); }
});

test('★ 人通道（共享实现）：回退执行 → 旧线打标 → 撤销 → 状态复原', async () => {
    const p = await bootPlugin({ config: { requireHumanProject: true } });
    const { cleanup, root, io } = p;
    try {
        const B = '人通道测试书';
        const dir = path.join(root, B);
        fs.mkdirSync(dir, { recursive: true });
        seedBook(root, B);
        const paths = pathsFor(B);
        const ioo = io();

        const exec = await executeRollbackOp({ io: ioo, p: paths, book: B, to: 2, actor: 'user' });
        assert.equal(exec.canceled, undefined);
        assert.deepEqual(exec.archived, [3], '第 3 章归档为旧线');
        assert.equal(exec.resumeAt, 3, '续写从第 3 章起');
        const after = JSON.parse(fs.readFileSync(path.join(dir, 'novel.json'), 'utf8'));
        assert.deepEqual(after.archivedChapters, [3], '落标：archivedChapters');
        assert.equal(after.rollbackPoint, 2, '落标：rollbackPoint');
        const facts = JSON.parse(fs.readFileSync(path.join(dir, '账本', 'facts.json'), 'utf8'));
        assert.match(String(facts[0].archived ?? ''), /^rb_/, '第 3 章的账本行打上旧线标记（行不删）');

        const cancel = await cancelRollbackOp({ io: ioo, p: paths, book: B, actor: 'user' });
        assert.equal(cancel.canceled, true);
        const restored = JSON.parse(fs.readFileSync(path.join(dir, 'novel.json'), 'utf8'));
        assert.equal(restored.archivedChapters, undefined, '撤销后归档标记摘掉（快照里没有这个字段就删掉，不留空数组）');
        assert.equal(restored.rollbackPoint, undefined, '撤销后回退点摘掉');
        const facts2 = JSON.parse(fs.readFileSync(path.join(dir, '账本', 'facts.json'), 'utf8'));
        assert.equal(facts2[0].archived, undefined, '撤销后旧线标记摘掉（行仍在）');
    } finally { cleanup(); }
});

test('★ 护栏：模型面被锁住的每个破坏性动作，人通道都必须有一条对应路由', () => {
    const toolSrc = fs.readFileSync(path.join(REPO, 'lib', 'tools', 'project-tool.js'), 'utf8');
    const routeSrc = fs.readFileSync(path.join(REPO, 'lib', 'server-routes', 'maintenance.js'), 'utf8');
    // 逐个动作块找 assertDestructiveAllowed 调用，取它所在的 args.action 分支。
    const guarded = new Set();
    let current = [];
    for (const line of toolSrc.split('\n')) {
        // 一行里可能并列多个动作分支（rollback || rollback_cancel）——全收进来。
        const found = [...line.matchAll(/args\.action === '([a-z_]+)'/g)].map((m) => m[1]);
        if (found.length > 0) current = found;
        if (!line.includes('assertDestructiveAllowed(config,')) continue;
        // 动作 id 取**拒绝文案括号里**的那一段（'撤销回退（rollback_cancel）' → rollback_cancel）——
        // 文案就是作者看到的东西，它必须点得出自己锁的是哪个动作。
        const label = line.match(/（([^）]*)）/);
        // 只取第一个 id：'执行回退（rollback execute）' 的动作是 rollback，
        // 'execute' 是修饰词不是动作名。
        const ids = label !== null ? (label[1].match(/[a-z_]+/g) ?? []) : [];
        const action = ids.length > 0 ? ids[0] : current[0];
        if (action !== undefined) guarded.add(action);
    }
    assert.ok(guarded.size >= 5, `应至少锁住 5 个破坏性动作，实际 ${guarded.size}`);
    for (const action of guarded) {
        assert.ok(
            routeSrc.includes(`segments[2] === '${action}'`),
            `模型面锁住了 ${action}，但人通道没有对应路由——这族动作在宿主通道就彻底不可达`,
        );
    }
});
