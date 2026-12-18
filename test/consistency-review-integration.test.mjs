// test/consistency-review-integration.test.mjs — 人设一致性复核的提交链接线。
//
// 0.24.x 重构一致性模块时把这几条行为用例删了，只剩解析层单测；这里补回「开关 / 命中 /
// 失败 / 不可用」四条路：命中必须产出 warning + character-inconsistency(major) 债 + 审计行
// + CED 行；其余三条必须静默跳过且不落 CED 行（不把「没审」记成「0 错误」）。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

import { commitChapter } from '../lib/chapter-commit.js';
import { requireBook } from '../lib/tools/common.js';
import { pathsFor } from '../lib/store.js';
import { bootPlugin, chapterOf, testConfig } from './helpers/plugin.mjs';

let h;
before(async () => { h = await bootPlugin(); });
after(() => h.cleanup());

const HIT = '测试角色|rule-violation|设定要求不与人争辩，正文顶嘴|“你少管我。”';

async function makeBook(book) {
    await h.tool('novel_project').execute({ action: 'init', book }, h.exec);
    // 有语言基因卡才会进 voiced（判定依据为空就不该调模型猜人设）。
    await h.tool('novel_character').execute({
        action: 'save', book, name: '测试角色',
        card: '外在底色：沉默寡言。隐性欲望：守住铺子。',
        voice: '行为规则|不与人争辩第二句',
    }, h.exec);
    await h.approveOutline(book, 1);
}

/** 正文要同时满足：字数下限、cast 名字在正文里出现、带一句可当证据的对白。 */
function body() {
    return chapterOf(2300) + '\n\n测试角色把窗关上，低声说：“你少管我。”';
}

async function commit(book, { engine, enabled }) {
    const io = h.io();
    const p = pathsFor(book);
    const { novel } = await requireBook(io, book);
    return commitChapter({
        config: testConfig({
            consistencyReview: { enabled },
            search: { autoAnnotate: false },
        }),
        io, p, book, novel, n: 1, title: '第1章', content: body(), summary: '一致性接线',
        castNames: ['测试角色'], committedBy: 'user', engine,
    });
}

test('★ 开关开 + 命中：warning + major 债 + 审计行 + CED 行', async () => {
    await makeBook('一致性命中本');
    const calls = [];
    const engine = {
        isAvailable: () => true,
        run: async (kind) => {
            calls.push(kind);
            return kind === 'consistency' ? { ok: true, text: HIT } : { ok: true, text: '' };
        },
    };
    const res = await commit('一致性命中本', { engine, enabled: true });
    assert.equal(calls.filter((k) => k === 'consistency').length, 1, '开关开才调 engine');
    assert.ok(res.warnings.some((w) => w.includes('人设一致性复核')), '命中必须当场有话可说');
    assert.ok(res.qualityDebt.items.some((d) => d.code === 'character-inconsistency' && d.level === 'major'),
        'engine 判定只挂 major 债，不得进 problems 阻断');
    const audit = h.read('一致性命中本/.novel/audit.jsonl');
    assert.ok(audit.includes('write_chapter/consistency_review'), '复核结果要留审计');
    const metrics = h.readJson('一致性命中本/.novel/consistency-metrics.json');
    assert.equal(metrics[0].chapter, 1);
    assert.equal(metrics[0].errors, 1);
    assert.equal(metrics[0].byType['rule-violation'], 1);
});

test('★ 开关默认关：不调 engine、不落 CED 行、正文照常落盘', async () => {
    await makeBook('一致性默认关本');
    const calls = [];
    const engine = { isAvailable: () => true, run: async (kind) => { calls.push(kind); return { ok: true, text: HIT }; } };
    const res = await commit('一致性默认关本', { engine, enabled: false });
    assert.equal(calls.length, 0, '默认关 = 零模型成本');
    assert.ok(!res.warnings.some((w) => w.includes('人设一致性复核')));
    assert.equal(h.exists('一致性默认关本/.novel/consistency-metrics.json'), false);
});

test('★ engine 失败：静默跳过（无 warning、无 CED 行），不阻断落盘', async () => {
    await makeBook('一致性失败本');
    const engine = { isAvailable: () => true, run: async () => ({ ok: false, error: 'boom' }) };
    const res = await commit('一致性失败本', { engine, enabled: true });
    assert.ok(!res.warnings.some((w) => w.includes('人设一致性复核')));
    assert.equal(h.exists('一致性失败本/.novel/consistency-metrics.json'), false);
    assert.ok(res.path, '正文已落盘');
});

test('★ engine 不可用：不调不炸', async () => {
    await makeBook('一致性不可用本');
    const engine = { isAvailable: () => false, run: async () => { throw new Error('不该被调用'); } };
    const res = await commit('一致性不可用本', { engine, enabled: true });
    assert.ok(!res.warnings.some((w) => w.includes('人设一致性复核')));
    assert.equal(h.exists('一致性不可用本/.novel/consistency-metrics.json'), false);
});
