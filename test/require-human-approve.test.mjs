// test/require-human-approve.test.mjs — 闸门收紧 B（细纲批准通道）回归钉。
//
// 三件事，一个根：批准通道没有人的闸，是大纲漂移无人拦截的第一道缺口（真机实证某连载本
// 曾 168/168 全自批——看板捕捉到后 B 版把「人工批准」落成工具层事实，不是提示词自觉）。
//   ① 开关未传（bootPlugin 直接走 apply → 按关处理；宿主 Config schema 默认已是 true，
//      见 audit-fixes 的 schema 断言）：模型面 approve 照旧可用（不砍写章主流程的钥匙，
//      自动连载/批量起草不受影响），outlineVia='tool'，看板自批占比可见；
//   ② 开了开关：模型面 approve / novel_import backfill approve 直接拒绝——批准只剩人通道；
//   ③ 人通道（lib/outline-approve.js 的 approveOutline via:'panel'，REST /approve 同一实现）
//      恒可用，批准留痕 outlineVia='panel'，看板自批占比从此能区分「人批 / 自批」。
// 配置 fail-fast（不变量 5）：requireHumanApprove 传非布尔，apply 当场拒启动。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { bootPlugin } from './helpers/plugin.mjs';
import { approveOutline } from '../lib/outline-approve.js';

let h; // 默认档（开关未开）
before(async () => { h = await bootPlugin(); });
after(() => h.cleanup());

/** 造「有细纲、可批准」的书：init + 细纲写盘 + outlineContract=warn（免 strict 对齐行驳回）。 */
async function seedApprovable(h, book, chapter = 1) {
    await h.tool('novel_project').execute({ action: 'init', book, title: book }, h.exec);
    const meta = path.join(h.root, book, 'novel.json');
    const j = JSON.parse(fs.readFileSync(meta, 'utf8'));
    j.outlineContract = 'warn';
    fs.writeFileSync(meta, JSON.stringify(j));
    fs.mkdirSync(path.join(h.root, book, '大纲', '细纲'), { recursive: true });
    fs.writeFileSync(path.join(h.root, book, '大纲', '细纲', `第${chapter}章.md`),
        `第${chapter}章：雨夜来客。出场：测试角色。事件：收殓无名尸体。`);
}

test('默认档：模型面 approve 照旧可用，outlineVia 记 tool（不砍主流程推进钥匙）', async () => {
    await seedApprovable(h, '自批书');
    const r = await h.tool('novel_outline').execute({ action: 'approve', book: '自批书', chapter: 1 }, h.exec);
    assert.equal(r.approved, true);
    assert.equal(r.via, 'tool', '模型面批准的通道归属必须是 tool');
    const meta = h.readJson('自批书/novel.json');
    assert.equal(meta.approvals.outline['1'], true);
    assert.equal(meta.approvals.outlineVia['1'], 'tool', 'outlineVia 记 tool——看板自批占比的数据源');
    const audit = h.read('自批书/.novel/audit.jsonl');
    const row = JSON.parse(audit.split('\n').filter((l) => l.includes('outline/approve')).pop());
    assert.equal(row.via, 'tool', '审计行 outline/approve 同带 via');
});

test('开关档：模型面 approve 被拒——批准只剩人通道', async () => {
    const h2 = await bootPlugin({ config: { requireHumanApprove: true } });
    try {
        await seedApprovable(h2, '人批书');
        await assert.rejects(
            () => h2.tool('novel_outline').execute({ action: 'approve', book: '人批书', chapter: 1 }, h2.exec),
            /requireHumanApprove/, '模型面 approve 必须被拒（不是静默忽略 force，是根本没有这条参数）');
        // novel_import backfill 的 approve 旁路同样管住（不留 import 这条口子）
        await assert.rejects(
            () => h2.tool('novel_import').execute({ action: 'backfill', book: '人批书', approve: true }, h2.exec),
            /requireHumanApprove/, 'backfill approve 走同一条闸');
        // 拒绝后 novel.json 没有任何批准痕迹
        const meta = h2.readJson('人批书/novel.json');
        assert.equal(meta.approvals.outline['1'], undefined, '被拒的批准不得留下 approvals 痕迹');

        // 人通道（REST /approve 的同一实现，via:'panel'）恒可用——开关只管模型面
        const io = h2.io();
        const p = (await import('../lib/store.js')).pathsFor('人批书');
        const { novel } = await (await import('../lib/tools/common.js')).requireBook(io, '人批书');
        const r = await approveOutline({ io, p, book: '人批书', novel, chapter: 1, via: 'panel' });
        assert.equal(r.approved, true);
        assert.equal(r.via, 'panel');
        const meta2 = h2.readJson('人批书/novel.json');
        assert.equal(meta2.approvals.outline['1'], true);
        assert.equal(meta2.approvals.outlineVia['1'], 'panel', '人批留痕 outlineVia=panel——自批占比从此可分');
    } finally {
        h2.cleanup();
    }
});

test('fail-fast：requireHumanApprove 非布尔拒启动（不变量 5）', async () => {
    await assert.rejects(
        () => bootPlugin({ config: { requireHumanApprove: 'yes' } }),
        /requireHumanApprove 必须是布尔值/);
});
