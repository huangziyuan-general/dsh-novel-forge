// test/xray.test.mjs — 横向体检（lib/xray.js 纯函数面）：20 章一段的题材词密度对比。
//
// 红线：
//   · 分段 + 密度度量：段长切分、density = 命中/字数×1000（千分比，四舍五入到分位），
//     无词表 → available:false（整段省略，旧书零回归）；
//   · 基线 = 前半段（⌈段数/2⌉）均值；后半段偏离 ≥ratio 倍（双向）才点名——
//     「往多漂」（换味主方向）与「往少漂」对称，基线为 0 时后半段只要 >0 就算「往多漂」；
//   · 渲染：无词表/无段 → 空串；有可疑段 → 逐段密度 + ⚠ 点名 + 纪律说明。

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { segmentDensity, xrayDrift, renderXraySection, signatureActionCurve, signatureActionDebtItems } from '../lib/xray.js';
import { xrayDebtItems } from '../lib/xray.js';
import { parseSignatureActions } from '../lib/promise-terms.js';

const C = (no, text) => ({ no, text });

test('★ segmentDensity：20 章一段切分 + 千分比密度 + 无词表 available:false', () => {
    // 40 章，每章 100 字；前 40 章「掌柜」命中：第 1-10 章各 1 次（共 10 次）
    const early = Array.from({ length: 20 }, (_, i) => C(i + 1, '字'.repeat(99) + (i < 10 ? '掌柜' : '掌柜'.slice(0, 0))));
    const flat = Array.from({ length: 20 }, (_, i) => C(i + 21, '字'.repeat(100)));
    const { segments, available } = segmentDensity([...early, ...flat], ['掌柜'], { segmentSize: 20 });
    assert.equal(available, true);
    assert.equal(segments.length, 2, '40 章 / 20 段长 = 2 段');
    assert.equal(segments[0].from, 1);
    assert.equal(segments[0].to, 20);
    assert.equal(segments[0].hits, 10, '前 10 章各 1 次');
    // density = 10 / 2000 × 1000 = 5‰
    assert.equal(segments[0].density, 5);
    assert.equal(segments[1].hits, 0, '后 20 章零命中');
    assert.equal(segments[1].density, 0);
    // 无词表
    const none = segmentDensity([...early, ...flat], []);
    assert.equal(none.available, false, '空词表 → available:false');
    assert.deepEqual(none.segments, []);
});

test('★ xrayDrift：往多漂（基线 0 后半段 >0）/ 往少漂 / 不漂三态', () => {
    // 往多漂：前 20 章 0 命中（基线 0），后 20 章全命中 → 后半段点名 up
    const upEarly = Array.from({ length: 20 }, (_, i) => C(i + 1, '字'.repeat(100)));
    const upLate = Array.from({ length: 20 }, (_, i) => C(i + 21, '掌柜掌柜账房'));
    const up = xrayDrift([...upEarly, ...upLate], ['掌柜', '账房'], { segmentSize: 20 });
    assert.equal(up.baseline, 0, '前段零命中 → 基线 0');
    assert.equal(up.drifted.length, 1, '后段点名');
    assert.equal(up.drifted[0].direction, 'up');
    assert.equal(up.drifted[0].from, 21);
    assert.equal(up.drifted[0].to, 40);
    assert.equal(up.drifted[0].ratio, null, '基线 0 → 倍数 null');

    // 往少漂：前 20 章密度 60‰（每章 6 次/100 字），后 20 章 0 → 点名 down
    const downEarly = Array.from({ length: 20 }, (_, i) => C(i + 1, '掌柜'.repeat(6) + '字'.repeat(40)));
    const downLate = Array.from({ length: 20 }, (_, i) => C(i + 21, '字'.repeat(100)));
    const down = xrayDrift([...downEarly, ...downLate], ['掌柜'], { segmentSize: 20 });
    assert.equal(down.drifted.length, 1);
    assert.equal(down.drifted[0].direction, 'down');
    assert.equal(down.drifted[0].ratio, 0, '0 / 60 = 0×');

    // 不漂：前后段密度相同 → 无点名
    const steady = Array.from({ length: 40 }, (_, i) => C(i + 1, '掌柜掌柜' + '字'.repeat(96)));
    const flat = xrayDrift(steady, ['掌柜'], { segmentSize: 20 });
    assert.equal(flat.drifted.length, 0, '密度齐平 → 无漂移');
});

test('★ xrayDrift 基线=0 多数段判据：单后段偶发命中不报；后段多数 >0 才报 up', () => {
    // 前 40 章 0 命中（基线 0），后 40 章只有第 1 段 1 次命中 → 不报（偶发不冤枉）
    const sparse = [
        ...Array.from({ length: 40 }, (_, i) => C(i + 1, '字'.repeat(100))),
        ...Array.from({ length: 20 }, (_, i) => C(i + 41, '掌柜'.repeat(i === 0 ? 1 : 0) + '字'.repeat(i === 0 ? 0 : 100))),
        ...Array.from({ length: 20 }, (_, i) => C(i + 61, '字'.repeat(100))),
    ];
    const r1 = xrayDrift(sparse, ['掌柜'], { segmentSize: 20 });
    assert.equal(r1.drifted.length, 0, '后段仅 1/2 段有命中（非多数）→ 不报 up');

    // 后 40 章全段命中（2/2 多数）→ 报 up
    const all = [
        ...Array.from({ length: 40 }, (_, i) => C(i + 1, '字'.repeat(100))),
        ...Array.from({ length: 20 }, (_, i) => C(i + 41, '掌柜掌柜' + '字'.repeat(90))),
        ...Array.from({ length: 20 }, (_, i) => C(i + 61, '掌柜掌柜' + '字'.repeat(90))),
    ];
    const r2 = xrayDrift(all, ['掌柜'], { segmentSize: 20 });
    assert.equal(r2.drifted.length, 2, '后段 2/2 多数 >0 → 两段各报 up');
    assert.ok(r2.drifted.every((d) => d.direction === 'up'));
});

test('★ xrayDrift 归零判据对齐 signatureActionCurve：近零（≤基线/20）也报 down', () => {
    // 前段密度 20‰，后段 1‰（= 基线/20）→ down（与 signatureActionCurve 的 collapsed 同口径）
    const near = [
        ...Array.from({ length: 20 }, (_, i) => C(i + 1, '词'.repeat(20) + '字'.repeat(80))),
        ...Array.from({ length: 20 }, (_, i) => C(i + 21, '词'.repeat(1) + '字'.repeat(99))),
    ];
    const r = xrayDrift(near, ['词'], { segmentSize: 20 });
    assert.equal(r.drifted.length, 1, '近零（= 基线/20）→ 报 down');
    assert.equal(r.drifted[0].direction, 'down');
});

test('★ xrayDrift：段数 <2 → 不判定（不冤枉短书）', () => {
    const short = Array.from({ length: 10 }, (_, i) => C(i + 1, '掌柜'));
    const r = xrayDrift(short, ['掌柜'], { segmentSize: 20 });
    assert.equal(r.drifted.length, 0, '10 章 < 20 段长只有 1 段，无基线可比');
});

test('renderXraySection：无词表空串 / 有段无漂摊开密度 / 有漂点名', () => {
    assert.equal(renderXraySection({ available: false, segments: [] }), '', '无词表整段省略');
    const steady = Array.from({ length: 40 }, (_, i) => C(i + 1, '掌柜掌柜' + '字'.repeat(96)));
    const flat = renderXraySection(xrayDrift(steady, ['掌柜']));
    assert.match(flat, /横向密度/, '有段就摊开密度（透明不藏着）');
    assert.match(flat, /无明显偏离/, '无漂也给结论');
    assert.ok(!flat.includes('偏离本书前段基线'), '无漂不带可疑段');
    const body = renderXraySection(xrayDrift([
        ...Array.from({ length: 20 }, (_, i) => C(i + 1, '字'.repeat(100))),
        ...Array.from({ length: 20 }, (_, i) => C(i + 21, '掌柜掌柜账房')),
    ], ['掌柜', '账房']));
    assert.match(body, /横向密度/, '段密度行在场');
    assert.match(body, /偏离本书前段基线/, '可疑段点名（相对本书设定）');
    assert.match(body, /不是拿别的题材套这本书/, '澄清：词表来自本书自己，非通用商战表');
});

// ── #1 招牌动作密度曲线（4.3‰→0.1‰ 衰减盲区）─────────────────────
const SIG = parseSignatureActions('## 招牌动作\n开火|开火,射击,枪响,哒|2').actions[0];

test('★ parseSignatureActions：段内动作抽出 + 坏行进 errors + 段外不掺', () => {
    const { actions, errors } = parseSignatureActions([
        '## 招牌动作',
        '开火|开火,射击,枪响,哒|2',
        '斗法|斗法,符,法诀',        // 第 3 格省 = 不设下限
        '坏词|',                       // 缺关键词 → error
        '',
        '## 其它',
        '段外|词|1',                    // 段外不抽
    ].join('\n'));
    assert.equal(actions.length, 2, '只抽「## 招牌动作」段的两条');
    assert.deepEqual(actions[0], { name: '开火', keywords: ['开火', '射击', '枪响', '哒'], minDensity: 2 });
    assert.equal(actions[1].minDensity, null, '第 3 格省 = 不设下限');
    assert.equal(errors.length, 1, '坏词行进 errors 不炸整批');
    assert.ok(!actions.some((a) => a.name === '段外'), '段外行不抽');
    // 无段 / 空输入 → 零动作零错（旧承诺书零回归）
    assert.deepEqual(parseSignatureActions(''), { actions: [], errors: [] });
    assert.deepEqual(parseSignatureActions('# 承诺书\n自由散文。'), { actions: [], errors: [] });
});

test('★ signatureActionCurve：衰减形态（前段 4.3‰→后段近零）→ collapsed 点名；健康曲线不报', () => {
    // 前 20 章每章 4 次「开火」≈4‰ 基线；后 20 章每章 0 次 → 近零段
    const early = Array.from({ length: 20 }, (_, i) => C(i + 1, '开火开火开火开火' + '字'.repeat(80)));
    const late = Array.from({ length: 20 }, (_, i) => C(i + 21, '字'.repeat(100)));
    const curve = signatureActionCurve([...early, ...late], SIG);
    assert.equal(curve.available, true);
    assert.ok(curve.baseline > 0, '前段基线 >0');
    assert.ok(curve.collapsed.length > 0, '后段近零 → collapsed 点名（4.3→0.1 衰减形态）');
    assert.equal(curve.collapsed[0].to, 40, '点名落在末段');
    // 健康曲线（前后段密度齐平）→ 不报
    const steady = Array.from({ length: 40 }, (_, i) => C(i + 1, '开火开火开火开火' + '字'.repeat(80)));
    const okCurve = signatureActionCurve(steady, SIG);
    assert.equal(okCurve.collapsed.length, 0, '密度齐平 → 无 collapsed');
    // 无词表 → available:false
    assert.equal(signatureActionCurve(steady, {}).available, false);
});

test('★ signatureActionDebtItems：10 章批界衰减落 major；非批界/无声明/短书不落', () => {
    const early = Array.from({ length: 10 }, (_, i) => C(i + 1, '开火开火开火开火' + '字'.repeat(60)));
    // 第 20 章批界：前 10 章强、第 11-20 章塌
    const weak = Array.from({ length: 10 }, (_, i) => C(i + 11, '字'.repeat(100)));
    const at20 = signatureActionDebtItems({ chapter: 20, history: [...early, ...weak], action: SIG });
    assert.ok(at20.some((i) => i.code === 'signature-action-declining'), '批界衰减落 major');
    // 非批界（第 19 章）→ 不报（10 章批界纪律，同 promise-drift）
    const at19 = signatureActionDebtItems({ chapter: 19, history: [...early, ...weak.slice(0, 9)], action: SIG });
    assert.ok(!at19.some((i) => i.code === 'signature-action-declining'), '非批界不重复报');
    // 无招牌动作声明 → 永不落
    assert.deepEqual(signatureActionDebtItems({ chapter: 20, history: [...early, ...weak], action: null }), []);
    // 短书（<2 段）→ 不落
    assert.deepEqual(signatureActionDebtItems({ chapter: 10, history: early, action: SIG }), [], '10 章 1 段无可比');
});

test('★ signatureActionDebtItems 债只认最近一段：历史段塌过但最近段恢复 → 不落（不无界刷历史债）', () => {
    const early = Array.from({ length: 10 }, (_, i) => C(i + 1, '开火开火开火开火' + '字'.repeat(60)));
    const weak = Array.from({ length: 10 }, (_, i) => C(i + 11, '字'.repeat(100)));
    const recovered = Array.from({ length: 10 }, (_, i) => C(i + 21, '开火开火开火开火' + '字'.repeat(60)));
    // 40 章：1-10 强、11-20 塌、21-40 恢复 → 最近一段（31-40）有密度 → 债面不再追 11-20 的历史
    const at40 = signatureActionDebtItems({ chapter: 40, history: [...early, ...weak, ...recovered], action: SIG });
    assert.deepEqual(at40, [], '最近段恢复 → 不报历史段的衰减（债只认当前状态，每 10 章不刷同一信号）');
});

// ── ⑩.7 题材词密度批界债（可核验条款词最近一段归零）─────────────────────

test('★ xrayDebtItems：10 章批界最近段归零落 minor；非批界/无词表/前段基线0 不落', () => {
    // 前 20 章每章 100 次「词」（密度 1000‰），最近 10 章（21-30）全零 → 批界 30 落 minor
    const strong = Array.from({ length: 20 }, (_, i) => C(i + 1, '词'.repeat(100)));
    const zero = Array.from({ length: 10 }, (_, i) => C(i + 21, '字'.repeat(1000)));
    const at30 = xrayDebtItems({ chapter: 30, history: [...strong, ...zero], keywords: ['词'] });
    assert.equal(at30.length, 1, '批界 30：最近段归零 → 1 条 minor');
    assert.equal(at30[0].code, 'xray-density-collapsed');
    // 非批界（章 31）→ 不报（10 章批界纪律）
    const at31 = xrayDebtItems({ chapter: 31, history: [...strong, ...zero], keywords: ['词'] });
    assert.equal(at31.length, 0, '非批界不重复报');
    // 无词表 → 永不落
    assert.deepEqual(xrayDebtItems({ chapter: 30, history: [...strong, ...zero], keywords: [] }), []);
    // 前段基线 0（全书零命中）→ 不落（没有「该出现却没出现」一说）
    const allZero = Array.from({ length: 30 }, (_, i) => C(i + 1, '字'.repeat(100)));
    assert.deepEqual(xrayDebtItems({ chapter: 30, history: allZero, keywords: ['词'] }), [], '前段零命中无基线');
});

test('★ xrayDebtItems 债只认最近一段：后段有归零但最近段仍有命中 → 不落', () => {
    // 前 20 章强（1000‰），第 21-30 章零，第 31-40 章强（1000‰）→ 最近段（31-40）仍有命中
    const strong = Array.from({ length: 20 }, (_, i) => C(i + 1, '词'.repeat(100)));
    const zero = Array.from({ length: 10 }, (_, i) => C(i + 21, '字'.repeat(1000)));
    const recovered = Array.from({ length: 10 }, (_, i) => C(i + 31, '词'.repeat(100) + '字'.repeat(0)));
    const at40 = xrayDebtItems({ chapter: 40, history: [...strong, ...zero, ...recovered], keywords: ['词'] });
    assert.equal(at40.length, 0, '最近段恢复命中 → 不报（债只认当前状态，不追历史债）');
});
