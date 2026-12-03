// test/goldfinger.test.mjs — 金手指形态诊断（lib/goldfinger.js 纯函数面）。
//
// 红线（真书语料校准，2026-12）：
//   · 判据是「升级触发词 × 可计数机制词」**共现**，不是「有计数词」——
//     规则怪谈/账目流（对账=解谜爽点本身，不驱动变强）必须 green，不误伤；
//   · 共现但阶梯有非数值线 → yellow（有钟兜着），0 条 → red；
//   · 成长词须 ≥2 处才算强耦合（散见 1 处不亮——实证样本：两本账目流书各只散见 1 处）；
//   · 零输入全静默（旧书/新书 init 后跑不炸）。

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { diagnoseGoldfinger } from '../lib/goldfinger.js';
import { noDuplicateWords, GROWTH_WORDS, COUNT_WORDS } from '../lib/goldfinger.js';

test('★ red：升级绑在可计数机制上、无非数值线（四本真书形态）', () => {
    // 某资源系：灵力即弹匣 + 哑火 + 修为
    assert.equal(diagnoseGoldfinger({
        promise: '灵力即弹匣——打空就是哑火；兵气九缕，变强靠省着用，修为上限九缕。',
        outline: '',
    }).risk, 'red');
    // 某概率系：并发跳档 + 突破
    assert.equal(diagnoseGoldfinger({
        promise: '以概率、损耗系数丈量世界；战斗严禁超当前并发。',
        outline: '并发 8→32→1024→破万；修为每跳一档突破一重境界。',
    }).risk, 'red');
    // 某规则系：罚恶先举证 + 雷诀精进
    assert.equal(diagnoseGoldfinger({
        promise: '每亲手惩治一桩确凿恶行，镇恶雷诀自行精进一分；罚当其罪，不做无脑杀伐。',
        outline: '勘验、证词、对质——不查完不能升级。',
    }).risk, 'red');
});

test('★ green：计数词是解谜爽点本身、不驱动变强（规则怪谈不误伤）', () => {
    // 某账目流书：读账解谜，无升级耦合
    assert.equal(diagnoseGoldfinger({
        promise: '每客一笔账，主角靠读账破解死期成因；规则解谜爽，一客一案闭环。',
        outline: '',
    }).risk, 'green', '计数词在场但无升级结果词 → 不亮');
    // 某规则书：规则可对账
    assert.equal(diagnoseGoldfinger({
        promise: '每一条夜班守则都是可对账的——主角靠记录、比对、试错挖出破绽。',
        outline: '',
    }).risk, 'green');
    // 零输入
    assert.equal(diagnoseGoldfinger({}).risk, 'green');
    assert.equal(diagnoseGoldfinger({ promise: 'x'.repeat(200) }).risk, 'green');
});

test('★ yellow：共现但阶梯有非数值线兜着（某师徒本形态：结算×恒持平 + 打脸立威线）', () => {
    const r = diagnoseGoldfinger({
        promise: '双系统每日一次结算、双倍返还；修为恒持平，境界每卷突破。',
        outline: '打脸+身份反差喜剧双驱动。',
        ladderLines: [
            { name: '主线', rungs: [{ chapter: 30, label: '称霸县城', check: '' }] },
            { name: '打脸立威线', rungs: [{ chapter: 25, label: '黑风寨跪服', check: '当众收服' }] },
        ],
    });
    assert.equal(r.risk, 'yellow');
    assert.equal(r.nonNumericLadderLines, 1, '打脸立威线命中非数值正则');
});

test('★ 成长词散见 1 处不亮（真机校准阈值）', () => {
    // 只有 1 个成长词 + 计数词 → green
    const r = diagnoseGoldfinger({
        promise: '每章一个规则钩子，账目可核对；主角偶有提升。',
        outline: '',
    });
    assert.equal(r.growthHits, 1, '只 1 处成长词');
    assert.equal(r.risk, 'green', '成长词 <2 不算强耦合');
});

test('★ message 分档齐全 + 字段形状', () => {
    const red = diagnoseGoldfinger({ promise: '灵力即弹匣，修为精进靠结算。' });
    assert.match(red.message, /金手指形态红灯/);
    assert.match(red.message, /付不可逆代价|非数值主弧/, '红灯带处方');
    assert.equal(typeof red.countHits, 'number');
    assert.equal(typeof red.nonNumericLadderLines, 'number');
    const green = diagnoseGoldfinger({});
    assert.match(green.message, /金手指形态健康/);
});

test('★ 词表无重复词（growthHits 按词计次，重复词会让红灯门槛被同一处命中偷偷凑满）', () => {
    assert.equal(noDuplicateWords(GROWTH_WORDS), true, 'GROWTH_WORDS 无重复');
    assert.equal(noDuplicateWords(COUNT_WORDS), true, 'COUNT_WORDS 无重复');
});
