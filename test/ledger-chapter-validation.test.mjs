// test/ledger-chapter-validation.test.mjs — novel_ledger 必填章号的报错必须可操作。
// 真实会话里模型调 foreshadow_setup 漏了 chapter，只收到「需要正整数 chapter」——看不出该传什么；
// 且旧校验只判 Number.isInteger，0 / 负数也能通过「正整数」口径。这里钉死两件事：
//   ① 缺参/非正整数/≤0 一律拒绝，报错里说明 chapter 是什么、该传什么；
//   ② 补齐 chapter 后正常落账。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

import { bootPlugin } from './helpers/plugin.mjs';

let h;
before(async () => { h = await bootPlugin(); });
after(() => h.cleanup());

test('novel_ledger：foreshadow_setup 缺 chapter 的报错给出可操作指引', async () => {
    await h.tool('novel_project').execute({ action: 'init', book: '章号校验书', title: '章号校验书' }, h.exec);
    const ledger = h.tool('novel_ledger');
    await assert.rejects(
        () => ledger.execute({ action: 'foreshadow_setup', book: '章号校验书', setup: '骨哨半声', plan: 2 }, h.exec),
        (e) => /foreshadow_setup 需要正整数 chapter/.test(e.message) && /正在写第几章就传几/.test(e.message),
        '缺 chapter 的报错要说明伏笔埋设章号怎么传',
    );
    for (const bad of [0, -1]) {
        await assert.rejects(
            () => ledger.execute({ action: 'foreshadow_setup', book: '章号校验书', chapter: bad, setup: '骨哨半声' }, h.exec),
            /需要正整数 chapter/,
            `chapter=${bad} 必须按正整数口径拒绝`,
        );
    }
    for (const bad of [1.5, '2']) {
        // 非整数在宿主参数 schema 层就会被截下（ToolArgsError），同样拒绝
        await assert.rejects(
            () => ledger.execute({ action: 'foreshadow_setup', book: '章号校验书', chapter: bad, setup: '骨哨半声' }, h.exec),
            (e) => e instanceof Error && e.message.length > 0,
            `chapter=${JSON.stringify(bad)} 必须被拒绝`,
        );
    }
    const ok = await ledger.execute({ action: 'foreshadow_setup', book: '章号校验书', chapter: 1, setup: '骨哨半声', plan: 2 }, h.exec);
    assert.equal(ok.foreshadows.length, 1, '补齐 chapter 后正常登记');
});

test('novel_ledger：update / pledge_setup 的 chapter 同样按正整数 ≥1 校验', async () => {
    const ledger = h.tool('novel_ledger');
    await assert.rejects(
        () => ledger.execute({ action: 'update', book: '章号校验书', chapter: 0, updates: '林一|境界|练气一层' }, h.exec),
        /update 需要正整数 chapter/,
    );
    await assert.rejects(
        () => ledger.execute({ action: 'pledge_setup', book: '章号校验书', chapter: -2, kind: 'pledge', statement: '绝不烂尾' }, h.exec),
        /pledge_setup 需要正整数 chapter/,
    );
});
