// test/rewrite-guard.test.mjs — 无效重写守卫（lib/rewrite-guard.js 纯函数面）。
//
// 红线（一批 31 章全量零重写实测校准）：
//   · 逐字一致 / 仅标点空白差 → ineffective=true（「换版本号但没换稿」，实测 30 章同形态）；
//   · 真换了实质句子（哪怕字数差很小）→ ineffective=false（不误伤正常改稿）；
//   · 首写 / 无旧版 → 不判（ineffective=false，别冤枉第 1 版）；
//   · 归一化只保留汉字与字母数字——全角/半角标点、换行差异不进句比较。

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { rewriteGuard, normalizeText, sentenceSet, sentenceOverlap } from '../lib/rewrite-guard.js';

const PREV = '他走进屋里，案上摊着一册账。他把账翻到第三页，核了一遍，两讫。门外有人叩了三下，他应了一声。';

test('★ 逐字一致 → 无效重写（实测 30 章同形态）', () => {
    const r = rewriteGuard({ prev: PREV, next: PREV });
    assert.equal(r.ineffective, true);
    assert.equal(r.addedSentences, 0);
    assert.equal(r.removedSentences, 0);
    assert.equal(r.overlap, 1);
    assert.equal(r.charDelta, 0);
    assert.match(r.message, /疑似无效重写/);
});

test('★ 仅空白/全半角差 → 仍判无效（句子实质没动，句切分不变）', () => {
    // 空格、尾换行、全角空格都不是句界（句界只有 。！？；换行）——加了这些等于没改。
    const next = `  ${PREV.replace(/，/g, '， ')}\n`;
    const r = rewriteGuard({ prev: PREV, next });
    assert.equal(r.ineffective, true, '空白差异不进句比较');
    assert.equal(r.overlap, 1);
});

test('★ 加了实质新句 → 不判无效（正常改稿，哪怕只加一句）', () => {
    const r = rewriteGuard({ prev: PREV, next: `${PREV}他放下笔。` });
    assert.equal(r.ineffective, false);
    assert.equal(r.addedSentences, 1);
    assert.match(r.message, /正常改稿/);
});

test('★ 换掉实质句子（字数差很小）→ 不判无效', () => {
    const r = rewriteGuard({
        prev: PREV,
        next: '他走进屋里，发现账本被水浸了。他把湿页一张张拆开晾干，重新誊抄。门外的人没再叩门。',
    });
    assert.equal(r.ineffective, false, '换了实质句 → 不是无效重写');
    assert.ok(r.addedSentences > 0 && r.removedSentences > 0);
});

test('★ 首写 / 无旧版 → 不判（无旧稿可比）', () => {
    assert.equal(rewriteGuard({ prev: '', next: PREV }).ineffective, false);
    assert.match(rewriteGuard({ prev: '', next: PREV }).message, /无旧版可比/);
    assert.equal(rewriteGuard({ prev: PREV }).ineffective, false, 'next 缺省按无新稿');
});

test('★ 归一化与句集合：只留汉字与字母数字', () => {
    assert.equal(normalizeText('甲走进（屋）里！ a1 b2 '), '甲走进屋里a1b2');
    assert.equal(normalizeText(''), '');
    const a = sentenceSet('他走进屋里。他坐下了。');
    const b = sentenceSet(' 他 走进屋里 。他坐下了 。');
    assert.equal(sentenceOverlap(a, b), 1, '空白/全角差异归一成同一句集合');
    assert.equal(sentenceSet('').size, 0);
});
