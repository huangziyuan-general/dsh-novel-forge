// test/require-human-project.test.mjs — 闸门收紧 C（项目面松动闸门一族）回归钉。
//
// 与 B（细纲 approve）同一病根：被约束者自己松闸门。C 管四类模型可自设的松动入口，
// 全部走共享中立模块 lib/project-gates.js（模型面/REST 单一实现，actor 留痕）：
//   ① novel_project set_stage（阶段重置/纠正，整体）
//   ② novel_project phase 的 force 半（绕过九阶段入场条件）——不带 force 的合法推进不受影响
//   ③ novel_project promise_template 的覆盖半（force 覆盖已有承诺书）——首次生成不受影响
//   ④ novel_ledger foreshadow_payoff 的 force 半（豁免回收证据校验）——证据校验通过的正常回收不受影响
// 总开关 config.requireHumanProject（bootPlugin 未传 → 按关处理；宿主 Config schema 默认 true）：
// 开着时模型面四项拒绝、REST 人通道恒可用；
// 不开时模型面照旧（不砍主流程）。MCP 独立通道走固定 config，行为不变。
// 章号闸（回收章必须已写）不受任何开关影响。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { bootPlugin } from './helpers/plugin.mjs';
import {
    setStageGate, enterPhaseGate, applyPromiseTemplate, payoffForeshadowForced,
} from '../lib/project-gates.js';
import { pathsFor } from '../lib/store.js';
import { requireBook } from '../lib/tools/common.js';

let h; // 默认档（开关未开）
before(async () => { h = await bootPlugin(); });
after(() => h.cleanup());

/** 造「有章 + 有伏笔」的可测书：init + 写第 1 章 + 伏笔登记。 */
async function seedBook(hx, book) {
    await hx.tool('novel_project').execute({ action: 'init', book, title: book }, hx.exec);
    const meta = path.join(hx.root, book, 'novel.json');
    const j = JSON.parse(fs.readFileSync(meta, 'utf8'));
    j.outlineContract = 'warn';
    fs.writeFileSync(meta, JSON.stringify(j));
    await hx.approveOutline(book, 1);
    const { chapterOf } = await import('./helpers/plugin.mjs');
    await hx.tool('novel_write_chapter').execute({
        book, chapter: 1, title: '初稿', content: chapterOf(2400), summary: 's',
    }, hx.exec);
    await hx.tool('novel_ledger').execute({
        action: 'foreshadow_setup', book, id: 'F1', setup: '城西红泥伏笔', chapter: 1,
    }, hx.exec);
}

test('默认档：模型面四项松动入口照旧可用（不砍主流程）', async () => {
    await seedBook(h, '默认书');
    // ① set_stage（阶段重置）
    const s1 = await h.tool('novel_project').execute({ action: 'set_stage', book: '默认书', stage: 'revision' }, h.exec);
    assert.equal(s1.stage, 'revision');
    // ② phase force 推进（seed 后 writing 入场条件已满足，forced 可能为 false——只断言推进成功）
    const s2 = await h.tool('novel_project').execute({ action: 'phase', book: '默认书', stage: 'writing', force: true }, h.exec);
    assert.equal(s2.action, 'phase');
    // ③ promise_template 覆盖（先建一份承诺书，再 force 覆盖）
    await h.tool('novel_project').execute({ action: 'promise', book: '默认书', promise: '本书承诺：绝不烂尾。' }, h.exec);
    const s3 = await h.tool('novel_project').execute({ action: 'promise_template', book: '默认书', force: true }, h.exec);
    assert.equal(s3.hasPromise, true);
    // ④ foreshadow_payoff force（回收章=1 已写，证据缺失但 force 豁免）
    const s4 = await h.tool('novel_ledger').execute({ action: 'foreshadow_payoff', book: '默认书', id: 'F1', chapter: 1, force: true }, h.exec);
    assert.ok(s4.changed?.status === 'paid_off' || s4.foreshadows?.length === 1, 'force 回收落账');
});

test('开关档：模型面四项拒绝，REST 人通道（共享实现 actor=user）恒可用', async () => {
    const h2 = await bootPlugin({ config: { requireHumanProject: true } });
    try {
        await seedBook(h2, '人批书');
        const io = () => h2.io();
        const p = () => pathsFor('人批书');
        const novelOf = async () => (await requireBook(io(), '人批书')).novel;

        // ① set_stage 模型面拒绝
        await assert.rejects(
            () => h2.tool('novel_project').execute({ action: 'set_stage', book: '人批书', stage: 'writing' }, h2.exec),
            /requireHumanProject/,);
        // ② phase force 模型面拒绝；不带 force 的合法推进照旧
        await assert.rejects(
            () => h2.tool('novel_project').execute({ action: 'phase', book: '人批书', stage: 'writing', force: true }, h2.exec),
            /requireHumanProject/);
        // ③ promise_template 覆盖模型面拒绝（须先有承诺书才触发「覆盖」半）
        await h2.tool('novel_project').execute({ action: 'promise', book: '人批书', promise: '本书承诺：绝不烂尾。' }, h2.exec);
        await assert.rejects(
            () => h2.tool('novel_project').execute({ action: 'promise_template', book: '人批书', force: true }, h2.exec),
            /requireHumanProject/);
        // ④ payoff force 模型面拒绝；正常回收（证据不足会拒，force 被开关锁）
        await assert.rejects(
            () => h2.tool('novel_ledger').execute({ action: 'foreshadow_payoff', book: '人批书', id: 'F1', chapter: 1, force: true }, h2.exec),
            /requireHumanProject/);

        // ── REST 人通道（四项共享实现，actor='user'）─
        // ① 阶段重置
        await setStageGate({ io: io(), p: p(), book: '人批书', stage: 'writing', actor: 'user' });
        // ② phase force 推进
        await enterPhaseGate({
            io: io(), p: p(), book: '人批书', stage: 'revision', force: true,
            facts: {}, actor: 'user', boardMap: (b) => ({ phase: b.phase, status: b.status }),
        });
        // ③ 承诺书覆盖
        const n2 = await novelOf();
        await applyPromiseTemplate({ io: io(), p: p(), book: '人批书', novel: n2, genre: '悬疑', allowOverwrite: true, actor: 'user' });
        // ④ 伏笔强制回收
        const n3 = await novelOf();
        await payoffForeshadowForced({ io: io(), p: p(), book: '人批书', novel: n3, id: 'F1', chapter: 1, actor: 'user' });
        // 审计留痕：四项都是 actor=user
        const auditText = fs.readFileSync(path.join(h2.root, '人批书', '.novel', 'audit.jsonl'), 'utf8');
        for (const a of ['project/set_stage', 'phase/forced', 'promise/template', 'foreshadow/payoff_forced']) {
            const row = JSON.parse(auditText.split('\n').filter((l) => l.includes(`"${a}"`)).pop());
            assert.equal(row.actor, 'user', `${a} 审计行必须留 actor=user`);
        }
    } finally {
        h2.cleanup();
    }
});

test('fail-fast：requireHumanProject 非布尔拒启动（不变量 7）', async () => {
    await assert.rejects(
        () => bootPlugin({ config: { requireHumanProject: 1 } }),
        /requireHumanProject 必须是布尔值/);
});
