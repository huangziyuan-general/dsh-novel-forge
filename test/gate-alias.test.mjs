// test/gate-alias.test.mjs — 0.20.0 契约判定增强直测：
// ① 场景标题别名（splitTitleAliases/parseScenes/sceneMatched——治「词面偏严」漏判）；
// ② 禁项声明「X不出场」时 resolveSceneCast 自动剔出出场名单（治机审要素噪声）。

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { splitTitleAliases, parseScenes, computeGateMetrics, sceneMatched, sceneMatchDetail } from '../lib/gate-metrics.js';
import { resolveSceneCast } from '../lib/scene-contract.js';

test('splitTitleAliases：括号别名', () => {
    const r = splitTitleAliases('残牌对火（膳庖同源）');
    assert.equal(r.title, '残牌对火');
    assert.deepEqual(r.aliases, ['膳庖同源']);
});

test('splitTitleAliases：竖线别名（多枚，/ 分隔）', () => {
    const r = splitTitleAliases('章末收束｜内心独白/两本账隐喻');
    assert.equal(r.title, '章末收束');
    assert.deepEqual(r.aliases, ['内心独白', '两本账隐喻']);
});

test('splitTitleAliases：拍/字数括号不被当别名（stripSceneMeta 先行）', () => {
    const scenes = parseScenes('- 开柜取纸（拍：洇条/逐字核）：柜面旧痕\n');
    assert.equal(scenes[0].title, '开柜取纸');
    assert.deepEqual(scenes[0].aliases, []);
});

test('parseScenes：无别名条目 aliases 为空数组', () => {
    const scenes = parseScenes('- 名字：卖炭翁问名\n');
    assert.deepEqual(scenes[0].aliases, []);
});

test('sceneMatched/computeGateMetrics：别名命中即算覆盖', () => {
    const outline = '## 本章必写场景\n- 残牌对火（膳庖同源）：残牌揭示同一火头\n- 真题：正文写了这个\n';
    const content = '她把残牌凑近灯下——膳与庖，同一火头、同一道令。真题已写。';
    const m = computeGateMetrics({ content, outline });
    assert.equal(m.available, true);
    assert.equal(m.coverage, 100);
    assert.deepEqual(m.missedScenes, []);
});

test('computeGateMetrics：别名也豁免禁项', () => {
    const outline = '## 本章必写场景\n- 对火（残牌）：揭示\n\n## 本章禁止偏离项\n- 不得使用「残牌」一词\n';
    const m = computeGateMetrics({ content: '对火完成。', outline });
    // 「残牌」是别名 → 禁词被豁免，不判命中
    assert.deepEqual(m.bannedHits, []);
});

test('resolveSceneCast：禁项声明不出场的人被剔出名单', () => {
    const r = resolveSceneCast({
        contract: { participants: '江离、阿萝、汤执事', forbidden: ['阿萝不出场', '现代词汇'], hidden: [] },
        cast: ['江离', '阿萝', '汤执事'],
    });
    assert.deepEqual(r.inject, ['江离', '汤执事']);
    assert.ok(r.dropped.includes('阿萝'));
});

test('resolveSceneCast：禁项非人名（误抓）不影响名单', () => {
    const r = resolveSceneCast({
        contract: { participants: '江离', forbidden: ['储物戒指不出场'], hidden: [] },
        cast: ['江离'],
    });
    assert.deepEqual(r.inject, ['江离']);
});

// ── B1（2026-12-21）：missedScenesDetail——漏检回执带抽词与命中明细 ──

test('B1 未命中场景带抽词/命中/判据明细，不再黑盒', () => {
    const outline = [
        '# 第1章细纲',
        '## 本章必写场景',
        '- 账本摊牌：旧账本夹着欠条，欠款三十万未清（拍：当场翻脸）',
        '- 律师进场：周明递名片（拍：单独所有）',
    ].join('\n');
    // 正文只写了第二个场景（含其描述原词），第一个场景抽词全部不命中
    const content = '周明递名片过来，共有情况一栏是空的，单独所有。';
    const g = computeGateMetrics({ content, outline });
    assert.equal(g.available, true);
    assert.equal(g.missedScenes.length, 1);
    assert.ok(Array.isArray(g.missedScenesDetail) && g.missedScenesDetail.length === 1, 'missedScenesDetail 必须随未命中场景产出');
    const d = g.missedScenesDetail[0];
    assert.equal(d.title, '账本摊牌');
    assert.ok(Array.isArray(d.keywords) && d.keywords.length >= 2, `抽词非空（实际：${d.keywords.join('/')}）`);
    assert.equal(d.hits.length, 0, '全未命中时 hits 应为空');
    assert.match(d.via, /未命中|判漏|互证/);
    // 写进正文后 → 明细消失（场景命中）：desc 原词「旧账本夹着欠条」连续出现
    const g2 = computeGateMetrics({ content: content + '\n结果出来了。旧账本夹着欠条，欠款三十万左右。', outline });
    assert.equal(g2.missedScenes.length, 0);
    assert.equal(g2.missedScenesDetail.length, 0);
});

test('B1 sceneMatched 转发 sceneMatchDetail，命中判据单实现', () => {
    const scene = { title: '账本摊牌', aliases: ['摊牌'], desc: '旧账本夹着欠条' };
    assert.equal(sceneMatched('旧账本夹着欠条了。', scene), true, '描述关键词逐字命中');
    const d = sceneMatchDetail('她想起结果。账本。旧事如烟', { ...scene, aliases: [] });
    assert.equal(d.matched, false);
    assert.ok(d.keywords.length > 0 && d.hits.length < d.keywords.length, '明细区分抽词与命中');
});
