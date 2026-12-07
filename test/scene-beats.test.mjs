// test/scene-beats.test.mjs — 场景三要素（goal/conflict/outcome）纯函数面。
//
// 三条红线：
//   · 归一化：中文别名（目标/冲突/结局）与英文键同认，存量契约缺字段补空串不报错；
//   · 简报注入：三要素进写前简报，且隐藏人物名被 scrub（目标/冲突/结局里写「抓住X」= 泄底）；
//   · 指纹：改三要素会变指纹（熔断解除通道依赖它判「真的改了」）；缺项检查只报缺哪几项。

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
    normalizeContract, renderContractSection, contractDigest, contractFingerprint, missingBeats,
} from '../lib/scene-contract.js';

test('★ 三要素归一化：英文键 + 中文别名同认', () => {
    const c = normalizeContract({
        chapter: 3, goal: '拿到令牌', conflict: '守卫拦路', outcome: '令牌到手但暴露行踪',
    });
    assert.equal(c.goal, '拿到令牌');
    assert.equal(c.conflict, '守卫拦路');
    assert.equal(c.outcome, '令牌到手但暴露行踪');

    const c2 = normalizeContract({ chapter: 3, 目标: '找出内鬼', 冲突: '证据被毁', 结局: '内鬼逃脱' });
    assert.equal(c2.goal, '找出内鬼');
    assert.equal(c2.conflict, '证据被毁');
    assert.equal(c2.outcome, '内鬼逃脱');
});

test('★ 存量契约缺三要素 → 补空串，不炸', () => {
    const c = normalizeContract({ chapter: 1, scene: '开场', participants: '甲' });
    assert.equal(c.goal, '');
    assert.equal(c.conflict, '');
    assert.equal(c.outcome, '');
    assert.deepEqual(missingBeats(c), ['目标', '冲突', '结局']);
});

test('★ 三要素进写前简报，且隐藏人物名被擦掉', () => {
    const c = normalizeContract({
        chapter: 4,
        scene: '夜探',
        hidden: 'X',
        goal: '抓住X',
        conflict: 'X 的替身挡路',
        outcome: 'X 逃脱',
    });
    const section = renderContractSection(c);
    assert.match(section, /本章场景骨架/);
    assert.match(section, /目标：抓住（该人物）/);
    assert.ok(!section.includes('X'), `简报不得出现隐藏人物名：${section}`);

    const full = normalizeContract({ chapter: 5, scene: '收网', goal: '拿到账本', conflict: '证人反悔', outcome: '账本到手' });
    const s2 = renderContractSection(full);
    assert.match(s2, /目标：拿到账本｜冲突：证人反悔｜结局：账本到手/);
});

test('★ 指纹覆盖三要素：改骨架 = 真改动（熔断可解）', () => {
    const base = normalizeContract({ chapter: 2, scene: '对峙', goal: '逼供', conflict: '对方沉默', outcome: '无果' });
    const same = normalizeContract({ chapter: 2, scene: '对峙', goal: '逼供', conflict: '对方沉默', outcome: '无果' });
    const changed = normalizeContract({ chapter: 2, scene: '对峙', goal: '逼供', conflict: '对方沉默', outcome: '招供' });
    assert.equal(contractFingerprint(base), contractFingerprint(same), '原样重存指纹不变');
    assert.notEqual(contractFingerprint(base), contractFingerprint(changed), '改结局 → 指纹变化');
});

test('★ digest 带骨架标记，缺项检查精确', () => {
    const c = normalizeContract({ chapter: 6, goal: '脱身' });
    assert.match(contractDigest(c), /骨架 目标/);
    assert.deepEqual(missingBeats(c), ['冲突', '结局']);
    assert.deepEqual(missingBeats(null), ['目标', '冲突', '结局']);
});
