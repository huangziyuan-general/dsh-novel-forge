// test/rollback-advice.test.mjs — 熔断定向回退建议（纯函数面）。
//
// 三条红线：
//   · 按拒因码分类到具体改动目标（细纲禁项 / 账本冲突 / 字数颗粒度 / 跨章重复 …）；
//   · 受影响章节按卷段圈定，只列已写章；下一章依赖单独提示；
//   · 未知码不静默消失——落到通用建议，且建议只出文本不改数据。

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { rollbackAdvice, renderRollbackAdvice } from '../lib/rollback-advice.js';

const BOOK = '## 卷一 · 凡界（第 1-10 章）\n- 第 1-10 章：开场。\n## 卷二 · 灵州（第 11-20 章）\n- 第 11-20 章：远行。';

function novelWith(code, detail, written = [7, 8, 9, 12]) {
    return {
        chapters: Object.fromEntries(written.map((n) => [String(n), { path: `第${n}章.md` }])),
        gateFailures: {
            '7': 3,
            '7:last': { code, detail, at: '2026-01-01T00:00:00.000Z' },
        },
    };
}

test('★ outline-banned → 指到细纲禁项段', () => {
    const a = rollbackAdvice({ novel: novelWith('outline-banned', '储物戒指'), chapter: 7, bookOutline: BOOK });
    assert.equal(a.target, '细纲禁项段');
    assert.match(a.detail, /储物戒指/);
    assert.equal(rollbackAdvice({ novel: novelWith('outline-banned', ''), chapter: 7 }).target, '细纲禁项段');
});

test('★ 字数 / 重复 → 指到场景颗粒度与雷同场景', () => {
    const short = rollbackAdvice({ novel: novelWith('audit', '正文 1200 字，低于下限 2000'), chapter: 7 });
    assert.match(short.target, /场景/);
    assert.ok(short.steps.some((s) => s.includes('3–5')));

    const rep = rollbackAdvice({ novel: novelWith('audit', '与第6章高度重复（8字重合率 0.41）'), chapter: 7 });
    assert.match(rep.target, /雷同/);
    assert.ok(rep.steps.some((s) => s.includes('第6章') || s.includes('点名')));
});

test('★ 受影响章节按卷段圈定，不含跨卷的已写章', () => {
    const a = rollbackAdvice({ novel: novelWith('audit', '字数不足'), chapter: 7, bookOutline: BOOK });
    assert.deepEqual(a.affected, [7, 8, 9], '卷一的 12 章不列进来');
    assert.equal(a.nextWritten, 8, '下一章依赖单独提示（7 之后最近的已写章）');
});

test('★ 无卷结构 → 列全部已写章（不猜卷）', () => {
    const a = rollbackAdvice({ novel: novelWith('audit', '字数不足'), chapter: 7, bookOutline: '' });
    assert.deepEqual(a.affected, [7, 8, 9, 12]);
});

test('★ 对齐行点名', () => {
    const outline = '对齐：卷一 · 凡界\n\n## 本章必写场景\n- 场景A：x。';
    const a = rollbackAdvice({ novel: novelWith('audit', '字数不足'), chapter: 7, chapterOutline: outline });
    assert.match(a.alignLine, /对齐：卷一/);
});

test('★ hidden 泄底拒因 → 指到 hidden 名单（内容门禁真实 code 形态；路由须先于泛化 audit 兜底）', () => {
    // code 用 chapter-commit.js:514 的真实形态：blocking 码逗号串
    const a = rollbackAdvice({ novel: novelWith('hidden-character-leaked', '「老周」被场景契约声明为本章隐藏人物，正文却出现了其名'), chapter: 7 });
    assert.equal(a.target, '场景契约的 hidden 名单');
    // 防御钉：即使未来聚合码带上 audit 字样，泄底 detail 也必须路由到 hidden
    const agg = rollbackAdvice({ novel: novelWith('audit,hidden-character-leaked', '泄底'), chapter: 7 });
    assert.equal(agg.target, '场景契约的 hidden 名单');
});

test('★ 未知拒因 → 通用建议不静默', () => {
    const a = rollbackAdvice({ novel: novelWith('BRAND_NEW_CODE', '从未见过的拒因'), chapter: 7 });
    assert.ok(a.steps.length >= 2);
    assert.match(a.steps[0], /完整重读/);
    const text = renderRollbackAdvice(a);
    assert.match(text, /拒因原文/);
    assert.match(text, /解锁通道/);
});

test('★ 空 last → 不炸，给通用建议', () => {
    const a = rollbackAdvice({ novel: { chapters: {} }, chapter: 3 });
    assert.equal(a.count, 0);
    assert.equal(a.code, '');
    assert.deepEqual(a.affected, []);
    assert.match(a.summary, /第3章/);
});
