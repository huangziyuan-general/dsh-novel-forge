// test/guardrail-seed-nonnumeric.test.mjs — 非数值主弧派生（lib/guardrail-seed.js seedNonNumericLadder）。
//
// 红线（数值阶梯装得最全的那本塌得也最深）：
//   · 大纲自报的「从X到Y」关系/立场/认知线抽成阶梯（复用 goldfinger NON_NUMERIC_LINE 单一真相）；
//   · 级章号取该行所属卷末（闭合卷取 B、开卷/末卷用全书最大有限卷末兜底），**不猜章号**——
//     抽不到卷末的行不派生；
//   · 只派生大纲**明确写了的**非数值推进，不硬造；抽不出任何线 → 0 行 + notes（诊断面据此处方）；
//   · 封顶 4 条（多了变清单，同主线 8 级纪律）。

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { seedNonNumericLadder } from '../lib/guardrail-seed.js';
import { NON_NUMERIC_LINE } from '../lib/goldfinger.js';

const OUTLINE = [
    '# 全书大纲',
    '## 卷一（第 1-30 章）',
    '- 沈岳对沈溪：从跪什么跪到默许当众磕头。',
    '- 打脸立威，黑风寨跪服。',
    '## 卷二（第 31-70 章）',
    '- 父子立场：从压到互敬。',
    '## 卷三（第 71-120 章）',
    '- 认知：从神兵是天授到知道那是人造。',
    '## 卷四（第 121章起）',
    '- 上界来使抵达。',
].join('\n');

test('★ 非数值主弧：大纲「从X到Y」抽线 + 级章号=卷末 + 封顶 4 条', () => {
    const { lines, notes } = seedNonNumericLadder(OUTLINE);
    assert.ok(lines.length > 0, '抽出了非数值线');
    assert.ok(lines.length <= 4, '封顶 4 条');
    // 每一级章号都是合法有限整数（不猜）
    for (const l of lines) {
        for (const r of l.rungs) {
            assert.ok(Number.isInteger(r.chapter) && r.chapter >= 1, '章号合法');
            assert.equal(typeof r.check, 'string');
        }
    }
    // 「跪什么跪→默许当众磕头」这条挂在卷一（第 1-30 章）→ 级章号 30
    const line1 = lines.find((l) => /跪什么跪/.test(l.name));
    assert.ok(line1, '抽出了「跪什么跪」线');
    assert.equal(line1.rungs[0].chapter, 30, '卷一末 = 第 30 章');
    // 「认知」线挂在卷三（71-120）→ 级章号 120
    const line3 = lines.find((l) => /认知/.test(l.name));
    if (line3) assert.equal(line3.rungs[0].chapter, 120, '卷三末 = 第 120 章');
    assert.ok(notes.length === 0 || notes.every((n) => typeof n === 'string'));
});

test('★ 无「从X到Y」/ 无卷区间 → 0 行 + notes（不硬造，诊断面据此处方）', () => {
    const r = seedNonNumericLadder('# 大纲\n随便写点东西，没有卷区间也没有关系弧线。');
    assert.equal(r.lines.length, 0, '抽不出 → 0 行');
    assert.ok(r.notes.some((n) => n.includes('非数值主线')), '挂 notes 说明缺线');
});

test('★ 纯数值线（只提境界/修为数字，无关系语义）不命中非数值正则', () => {
    const r = seedNonNumericLadder('## 卷一（第 1-30 章）\n- 修为：练气四层到九层。');
    // 「练气四层到九层」含「到」但 NON_NUMERIC_LINE 只认关系/立场/认知词，纯数值境界不命中
    assert.equal(r.lines.length, 0, '纯数值境界推进不是非数值主弧（该进主线数值线）');
});

test('★ NON_NUMERIC_LINE 是 goldfinger 与 seed 共享的单一真相（两处不漂移）', () => {
    assert.ok(NON_NUMERIC_LINE.test('打脸立威'), '打脸命中非数值');
    assert.ok(NON_NUMERIC_LINE.test('从敌意到和解'), '关系倒转命中');
    assert.ok(!NON_NUMERIC_LINE.test('并发 8 线程'), '数值词不命中');
});
