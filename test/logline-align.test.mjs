// test/logline-align.test.mjs — logline 放大校验（纯函数面，advisory）。
//
// 三条红线：
//   · 抽锚点：目标/阻碍动词族与人名粗粒度识别，停用词剔除；
//   · 单章校验保守：锚点 < 2 不适用；命中任一即算在轨；零落点才报；
//   · 全书覆盖：只报零落点的章，不改变任何门禁状态。

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseLogline, loglineAnchors, loglineOutlineCheck, loglineCoverage, loglineUpdateReaction, renderLoglineNote } from '../lib/logline-align.js';

const LOG = '一个落魄书生为了替父报仇寻找凶手，却被朝廷通缉。';

test('★ 解析：目标 / 阻碍 / 锚点', () => {
    const p = parseLogline(LOG);
    assert.ok(p.anchors.length >= 2);
    assert.equal(p.goal, '寻找凶手');
    assert.ok(p.obstacle.length > 0);
    assert.ok(!p.anchors.includes('一个'), '停用词剔除');
});

test('★ logline 太短 → 不适用，不提示', () => {
    assert.equal(loglineOutlineCheck({ logline: '复仇', outline: '随便什么' }).applicable, false);
    assert.equal(loglineOutlineCheck({ logline: '', outline: '随便什么' }).applicable, false);
});

test('★ 细纲有任一锚点 → ok，不报', () => {
    const r = loglineOutlineCheck({ logline: LOG, outline: '## 本章必写场景\n- 书生夜查凶手踪迹。' });
    assert.equal(r.applicable, true);
    assert.equal(r.ok, true);
    assert.equal(r.message, '');
    assert.ok(r.confirmed.length > 0);
});

test('★ 零落点 → advisory 文案点名锚点', () => {
    const r = loglineOutlineCheck({ logline: LOG, outline: '## 本章必写场景\n- 天气很好，众人喝茶。' });
    assert.equal(r.ok, false);
    assert.match(r.message, /零字面落点/);
    assert.match(renderLoglineNote(r), /改 logline|重写细纲/);
    assert.equal(renderLoglineNote({ applicable: false, message: 'x' }), '');
});

test('★ 全书覆盖：只报零落点的章', () => {
    const c = loglineCoverage({
        logline: LOG,
        outlines: {
            '1': '书生寻找凶手',
            '2': '书生寻找凶手',
            '3': '天气很好，喝茶',
        },
    });
    assert.equal(c.applicable, true);
    assert.deepEqual(c.drifted, [3]);
    assert.match(c.note, /第3章/);
    assert.equal(c.chapters.length, 3);
});

test('★ 空 logline → 不适用，不炸', () => {
    const c = loglineCoverage({ logline: '', outlines: { '1': '任意' } });
    assert.equal(c.applicable, false);
    assert.match(c.note, /太短/);
});

// ── 评审圆桌 2026-12-07 收敛项：单章校验并入 synopsis + 形状统一 ──────────

test('★ 单章校验吃 synopsis 并集：logline 太短 + 规范摘要仍可校验（修复前 approve 关口整层空转）', () => {
    // logline 只有一个锚点（<2 → 旧实现直接不适用）；synopsis 键值行补足锚点
    const r = loglineOutlineCheck({ logline: '复仇', synopsis: KV_SYNOPSIS, outline: '天气很好，众人喝茶。' });
    assert.equal(r.applicable, true, 'synopsis 并集后锚点 ≥2，必须可校验');
    assert.equal(r.ok, false, '细纲零落点要报');
    assert.match(r.message, /零字面落点/);
    const okCase = loglineOutlineCheck({ logline: '复仇', synopsis: KV_SYNOPSIS, outline: '旧敌现身，主角迎敌。' });
    assert.equal(okCase.ok, true, '「旧敌」是 synopsis 的锚点，命中即算在轨');
});

test('★ 不传 synopsis → 行为与旧版逐字一致（零回归）', () => {
    const r = loglineOutlineCheck({ logline: '复仇', outline: '随便什么' });
    assert.equal(r.applicable, false);
});

test('★ 不可适用路径也返回 ok:false（形状统一，消费方守卫不依赖它）', () => {
    const r = loglineOutlineCheck({ logline: '太短', outline: 'x' });
    assert.equal(r.ok, false);
});

test('★ 停用词扩充：功能词 gram 不再当锚点（噪声锚点在 OR 判据下压低检出率）', () => {
    const p = parseLogline(LOG);
    for (const w of ['却被', '时候', '之间', '然而']) {
        assert.ok(!p.anchors.includes(w), `「${w}」不应成为锚点`);
    }
    // 名词性锚点不受影响
    assert.ok(p.anchors.includes('书生'));
    assert.ok(p.anchors.includes('凶手'));
});

// ── P2-3：规范「键：值」5 句摘要的锚点（此前散文动词族对它恒空） ──────

const KV_SYNOPSIS = '主角：墨\n目标：复仇\n阻碍：旧敌\n代价：失去所爱\n结局：归于平静';

test('★ 键：值形态解析：白名单键取值，锚点不再是空操作', () => {
    const p = parseLogline(KV_SYNOPSIS);
    assert.equal(p.protagonist, '墨');
    assert.equal(p.goal, '复仇');
    assert.equal(p.obstacle, '旧敌');
    // 每行值都贡献滑窗锚点（修复前这条输入 anchors 恒 []，整个 synopsis 层空转）
    assert.ok(p.anchors.length >= 2, `锚点应 ≥2，实际 ${p.anchors.length}`);
    assert.ok(p.anchors.includes('复仇'), '目标行的值整段也是锚点');
    assert.ok(p.anchors.includes('旧敌'));
    assert.ok(p.anchors.includes('失去所爱'), '代价行的值也进锚点');
});

test('★ 键：值只认白名单键：散文里的冒号句不误收', () => {
    const p = parseLogline('他说道：今天出发。目标未明。');
    // 「目标未明。」行没有冒号 → 不是 KV 行；「他说道」不在白名单 → 不收
    assert.equal(p.protagonist, '', '非白名单键不许当键：值收');
    const p2 = parseLogline('主角：\n目标：  \n结局：归隐');
    assert.equal(p2.goal, '', '空值不收');
    assert.ok(p2.anchors.includes('归隐'), '有值的键照收');
});

test('★ loglineAnchors：散文 logline + 键：值 synopsis 两路并集', () => {
    const anchors = loglineAnchors('一个少年为了复仇踏上了旅程。', KV_SYNOPSIS);
    assert.ok(anchors.includes('旅程'), '散文 logline 的锚点在');
    assert.ok(anchors.includes('旧敌'), 'synopsis 键：值行的锚点在');
    // 只有 synopsis、logline 为空也能独立抽够锚点（init 只给摘要的书）
    const only = loglineAnchors('', KV_SYNOPSIS);
    assert.ok(only.length >= 2, '空 logline + 规范摘要仍应可校验');
});

test('★ 更新回执文案中性：不再把 synopsis_update 误归因成「logline 已改」', () => {
    const r = loglineUpdateReaction({
        logline: '一个少年为了复仇踏上了旅程。',
        synopsis: KV_SYNOPSIS,
        outlines: { '1': '天气很好，众人喝茶' },
    });
    assert.ok(r.drifted.length > 0, '零落点的章必须点名');
    assert.match(r.note, /立意已更新/);
    assert.ok(!r.note.includes('logline 已改'), '★ 两条通道共用，不许写死 logline 归因');
});
