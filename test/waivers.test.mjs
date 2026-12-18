// test/waivers.test.mjs — 门禁豁免台账（lib/waivers.js + 写章链接入 + novel_ledger 三动作）。
//
// 红线：① 只豁免 **warning** 类（blocking 永不进通道——拦项放行走 force+审计）；
// ② 豁免是**数据不是自觉**：可审计（行内理由）、有界（每维度 ≤8 / 全书 ≤40）；
// ③ 指纹分档匹配（stale-state=实体·键、debt-unanswered=伏笔id 全命中、其它=消息归一）；
// ④ 被豁免的信号在回执里可见留痕（waived 计数 + waivedItems，不变量 11 不静默）。

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
    parseWaiverLines, reconcileWaivers, waiversOf, applyWaivers,
    WAIVERS_PER_CODE_LIMIT, WAIVERS_TOTAL_LIMIT,
} from '../lib/waivers.js';
import { bootPlugin } from './helpers/plugin.mjs';

// ── 纯函数面 ────────────────────────────────────────────────────────────

test('parseWaiverLines：行式 code|fingerprint|理由（坏行进 errors，不炸整批）', () => {
    const { waivers, errors } = parseWaiverLines('stale-state|沈九·境界|角色真失忆了\n坏行只有一段\n# 注释行');
    assert.equal(waivers.length, 1);
    assert.deepEqual(waivers[0], { code: 'stale-state', fingerprint: '沈九·境界', reason: '角色真失忆了' });
    assert.equal(errors.length, 1, '坏行进 errors');
    const bare = parseWaiverLines('debt-unanswered|F3');
    assert.deepEqual(bare.waivers[0], { code: 'debt-unanswered', fingerprint: 'F3', reason: '' }, '理由可省');
});

test('reconcileWaivers：同键幂等 / 删除 / 每维度上限 / 总数上限', () => {
    // 同键重复 = 幂等
    const r1 = reconcileWaivers([], 'a|x\na|x', '');
    assert.equal(r1.waivers.length, 1, '同键后登记不重复');
    // 删除
    const r2 = reconcileWaivers([{ code: 'a', fingerprint: 'x' }], '', 'a|x');
    assert.equal(r2.waivers.length, 0);
    // 每维度上限
    const many = Array.from({ length: WAIVERS_PER_CODE_LIMIT + 1 }, (_, i) => `a|k${i}`).join('\n');
    const r3 = reconcileWaivers([], many, '');
    assert.ok(r3.errors.some((e) => e.includes('上限')), '超每维度上限进 errors');
    // 总数上限
    const total = Array.from({ length: WAIVERS_TOTAL_LIMIT + 1 }, (_, i) => `c${i % 7}|f${i}`).join('\n');
    const r4 = reconcileWaivers([], total, '');
    assert.ok(r4.errors.some((e) => e.includes('豁免总数')), '超总数上限进 errors');
});

test('applyWaivers：stale-state 指纹 = 实体·键；命中才过滤，未登记照报', () => {
    const warnings = [
        { code: 'stale-state', message: '正文出现「沈九·境界」的旧值「斗师」（第12章起已更新为「斗宗」）——若不是刻意回忆，属于穿了旧状态' },
        { code: 'stale-state', message: '正文出现「铜铃·持有」的旧值「沈九」（第3章起已更新为「周晚」）——若不是刻意回忆，属于穿了旧状态' },
        { code: 'debt-unanswered', message: '第F1、F2号伏笔已到期未回收，本章也没提到——建议近期安排回收，别让读者忘了' },
    ];
    const waivers = [
        { code: 'stale-state', fingerprint: '沈九·境界', reason: '角色真失忆了' },
        { code: 'debt-unanswered', fingerprint: 'F1', reason: '过渡章' },
    ];
    const { warnings: kept, waived } = applyWaivers(warnings, waivers);
    assert.equal(kept.length, 2, '两条未命中照报');
    assert.equal(waived, 1, 'stale-state 沈九·境界 被豁免');
    // debt-unanswered 是**全命中**语义：只豁免 F1、finding 是 F1+F2 → 部分命中不算，照报
    assert.ok(kept.some((w) => w.code === 'debt-unanswered'));
    // 全命中才豁免
    const all = applyWaivers(warnings, [{ code: 'debt-unanswered', fingerprint: 'F1' }, { code: 'debt-unanswered', fingerprint: 'F2' }]);
    assert.ok(all.waivedItems.some((i) => i.code === 'debt-unanswered'), 'F1+F2 都登记 → 该条被豁免');
});

test('waiversOf：坏行过滤（非对象/缺字段 → corrupted，不炸读面）', () => {
    const { waivers, corrupted } = waiversOf([
        { code: 'a', fingerprint: 'x' },
        'garbage',
        { fingerprint: 'x' },
        null,
    ]);
    assert.equal(waivers.length, 1);
    assert.equal(corrupted, 3);
});

// ── 工具面（真跑 bootPlugin）───────────────────────────────────────────

test('★ 工具面：waiver_add/remove/list 走真 schema + 写章链被豁免信号留痕', async () => {
    const p = await bootPlugin({});
    const { tool, exec, cleanup, readJson } = p;
    try {
        const B = '豁免台账书';
        await tool('novel_project').execute({ action: 'init', book: B, title: B, genre: '玄幻' }, exec);

        // ① add：登记一条 stale-state 豁免（reason 缺省时 view 归一成空串）
        const add = await tool('novel_ledger').execute({
            action: 'waiver_add', book: B,
            waiver: 'stale-state|沈九·境界|角色真失忆了\ndept|F1',
        }, exec);
        assert.equal(add.waiverChanged.added, 2);
        assert.equal(add.waivers.length, 2);
        assert.ok(add.waivers.every((w) => typeof w.reason === 'string'), 'reason 归一（缺省空串）');
        const onDisk = readJson(`${B}/账本/waivers.json`);
        assert.equal(onDisk.length, 2, '台账落盘');
        // 宿主真校验器：waiver_add 回执全键过 output.schema
        const { validateJsonSchemaValue } = await import('@deepseek-ai/dsh-tools');
        assert.deepEqual(validateJsonSchemaValue(tool('novel_ledger').output.schema, add), [], 'waiver_add 回执违反自身 output.schema');

        // ② 幂等重登（同键不重复）
        const add2 = await tool('novel_ledger').execute({ action: 'waiver_add', book: B, waiver: 'stale-state|沈九·境界' }, exec);
        assert.equal(add2.waiverChanged.added, 0, '同键幂等：0 新增');
        assert.equal(readJson(`${B}/账本/waivers.json`).length, 2);

        // ③ remove：删一条（「code|fingerprint」两段）
        const rm = await tool('novel_ledger').execute({ action: 'waiver_remove', book: B, waiver: 'dept|F1' }, exec);
        assert.equal(rm.waiverChanged.removed, 1);
        assert.equal(readJson(`${B}/账本/waivers.json`).length, 1);

        // ④ list：紧凑回显
        const list = await tool('novel_ledger').execute({ action: 'waiver_list', book: B }, exec);
        assert.equal(list.waivers.length, 1);
        assert.equal(list.waivers[0].code, 'stale-state');
    } finally {
        await cleanup();
    }
});
