// test/injection.test.mjs — 注入预览（lib/injection.js + 面板 load-injection 动作）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDom, loadClient } from './helpers/dom.mjs';
import { injectionView, estimateTokens, INJECTION_TOKEN_RATIO } from '../lib/injection.js';

const BUNDLE = new URL('../lib/client.js', import.meta.url);

test('injectionView：分段字数/预算/丢弃/警告/token 粗估逐字段对齐', () => {
    assert.equal(estimateTokens(0), 0);
    assert.equal(estimateTokens(100), Math.ceil(100 * INJECTION_TOKEN_RATIO));
    assert.equal(estimateTokens(-5), 0);
    assert.equal(estimateTokens('oops'), 0);

    const brief = {
        chapter: 3,
        sections: [{ name: '本章细纲', content: '一二三' }, { name: '人物卡', content: '甲乙丙丁' }],
        totalChars: 200,
        budget: { pack: 120, packBudget: 4000, append: 80, appendBudget: 2000, total: 200 },
        dropped: ['样本库'],
        truncated: [{ name: '世界书', original: 500, kept: 300 }],
        conflicts: [{ loser: 'A', winner: 'B' }],
        rendered: '<<本章细纲>>\n一二三',
        warnings: ['人物卡缺失：张三'],
    };
    const view = injectionView(brief);
    assert.equal(view.chapter, 3);
    assert.equal(view.totalChars, 200);
    assert.deepEqual(view.sections, [{ name: '本章细纲', chars: 3 }, { name: '人物卡', chars: 4 }]);
    assert.equal(view.budget.total, 200);
    assert.deepEqual(view.dropped, ['样本库']);
    assert.equal(view.truncated.length, 1);
    assert.equal(view.conflicts.length, 1);
    assert.deepEqual(view.warnings, ['人物卡缺失：张三']);
    assert.equal(view.tokens.approx, estimateTokens(200));
    assert.ok(view.tokens.note.includes('粗估'));
    assert.equal(view.rendered, '<<本章细纲>>\n一二三');

    // 缺字段不炸：totalChars 由 sections 现算，budget 缺省 null
    const bare = injectionView({ chapter: 1, sections: [{ name: 'A', content: 'abcd' }] });
    assert.equal(bare.totalChars, 4 + 1 + 4);
    assert.equal(bare.budget, null);
    assert.deepEqual(bare.dropped, []);
    assert.deepEqual(injectionView(null).sections, []);
});

test('客户端注入预览：load-injection 请求 /injection，章号从 data-field 读取，失败可见', async () => {
    const requests = [];
    let fail = false;
    const fetch = (url) => {
        const u = String(url);
        if (/\/panel-config/.test(u)) return Promise.resolve({ json: () => Promise.resolve({ ok: true, value: { autoOpenPanel: false } }) });
        requests.push(u);
        if (fail) return Promise.reject(new Error('boom'));
        const chapter = Number(new URL(u, 'http://x').searchParams.get('chapter') || 3);
        return Promise.resolve({ json: () => Promise.resolve({ ok: true, value: {
            chapter, defaultChapter: 3, totalChars: 200, rendered: '<<本章细纲>>\n正文',
            sections: [{ name: '本章细纲', chars: 3 }],
            budget: { pack: 120, packBudget: 4000, append: 80, appendBudget: 2000, total: 200 },
            dropped: ['样本库'], truncated: [], conflicts: [], warnings: [],
            tokens: { approx: 120, ratio: 0.6, note: '粗估' },
        } }) });
    };
    const dom = createDom();
    const mod = loadClient(dom, BUNDLE, { fetch });
    const controller = mod.exports.__internals.createForgeController({ sessionId: 's1' });
    controller.state.selected = '书A';

    await controller.handleAction('load-injection', { dataset: {} });
    const first = requests.find((u) => u.includes('/injection'));
    assert.ok(first, `必须请求 /injection，实际请求：${requests.join(', ')}`);
    assert.ok(first.includes('/projects/') && first.includes('/injection'), `路径不对：${first}`);
    assert.ok(!first.includes('chapter='), '未填章号时走服务端默认（不带 chapter 参数）');
    assert.equal(controller.state.injection.chapter, 3);
    assert.equal(controller.state.injectionChapter, '3', '回包 chapter 回填输入框');
    assert.equal(controller.state.injectionLoading, false);

    // 输入框章号 → 带 ?chapter= 请求
    controller.state.injectionChapter = '7';
    await controller.handleAction('load-injection', { dataset: {} });
    const second = requests.filter((u) => u.includes('/injection')).pop();
    assert.ok(second.includes('chapter=7'), `应按输入章号请求，实际：${second}`);
    assert.equal(controller.state.injection.chapter, 7);

    // 失败必须可见（不静默保留旧简报）
    fail = true;
    await controller.handleAction('load-injection', { dataset: {} });
    assert.equal(controller.state.injection, null);
    assert.match(controller.state.injectionError, /boom/);
    assert.equal(controller.state.injectionLoading, false);
});
