// test/dialogue-texture.test.mjs — 对白机械（「对白像交接任务/说明书」检测）回归钉。
//
// 病根：AI 默认输出「平均人」的对白——礼貌、完整、逻辑严密，但零摩擦、爱念规则/强行升华：
//   「编外时段是十一点半之后。现在，不属于你。」（播报）
//   「表上写十一点。」（干陈述）
//   「规矩是给人定的，铁疙瘩不在此列。」（假大空升华）
// 人版：「你还不能使用」「我的表**可是**到了十一点」「你那块表是自己调的吧」（有指令感/语气毛边/具体质疑）。
// 判定同 ⑫ 记账体三条件型（单维高不算病）：对白量 ≥40 字（守卫，**不看占比**——动作密集章对白 24% 也判）+ 语气词密度 <8‰ + 对白内格言 ≥1‰。
// 词表是启发式（宁漏勿误报）：单章只走 content-gate ⑬ 维 warning，近 3 章 ≥2 章落 minor 批次债。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { measureDialogueTexture, dialogueStiffDebtItems, DIALOGUE_MIN_CHARS, MARKER_PER_K_MAX, APHORISM_PER_K_MIN } from '../lib/dialogue-texture.js';
import { DEBT_CODES } from '../lib/quality-debt.js';
import { contentGate } from '../lib/content-gate.js';

// 用户钦定的两版对照（2026-12-04）：AI 版必判机械，人版必不判。
const AI_VERSION = `秦峥从台后站起身。稽查袖章在半灯下泛着一道冷白，他抬手拦住来路：“编外时段是十一点半之后。现在，不属于你。”
“表上写十一点。”陆衍抬了抬左腕。哑黑金属腕终贴着皮肤，表盘上八格刻度亮着，映不出一点别人的光。
“表？”秦峥的指节叩了叩台面，“规矩是给人定的，铁疙瘩不在此列。”`;
const HUMAN_VERSION = `秦峥从台后站起身。稽查袖章在半灯下泛着一道冷白，他抬手拦住来路：“训练室编外使用时段是十一点半之后。现在，你还不能使用。”
“我的表可是到了十一点。”陆衍抬了抬左腕。哑黑金属腕终贴着皮肤，表盘上八格刻度亮着，映不出一点别人的光。
“表？”秦峥的指节叩了叩台面，“你那块表是自己调的吧。”`;

test('★ 判据有牙：AI 版对白必判机械，人版必不判（改前/改后对照锁死）', () => {
    const ai = measureDialogueTexture(AI_VERSION);
    assert.equal(ai.applicable, true, 'AI 版对白占比达标，整维应生效');
    assert.equal(ai.stiff, true, 'AI 版（零摩擦 + 对白里有「不在此列/规矩是」）必判机械');

    const human = measureDialogueTexture(HUMAN_VERSION);
    assert.equal(human.applicable, true);
    assert.equal(human.stiff, false, '人版（「可是」「吧」提供摩擦 + 无格言）必不判');
});

test('守卫：对白量不足的章整维静默（看**量**不看占比，不空转）', () => {
    const narration = measureDialogueTexture('她把最后一枚铜钱按进香炉，灰烬腾起来。院门吱呀一声开了条缝。她没有回头。'.repeat(10));
    assert.equal(narration.applicable, false, '无引号对白 → applicable=false，不判');
    assert.equal(narration.stiff, false);

    const sparse = measureDialogueTexture('「嗯。」他应了一声。' + '走廊尽头传来脚步声，她攥紧了门把。'.repeat(40));
    assert.equal(sparse.applicable, false, `对白量 <${DIALOGUE_MIN_CHARS} 字 → 守卫静默（统计噪声太大）`);

    // ★ 真书校准锚点（2026-12-04，某书第 1 章：对白 572 字、占比 24%）：
    // 低占比 + 足量对白 → **照样判**——旧「占比 ≥30%」守卫把这本书整个静默了，已废。
    const lowRatio = measureDialogueTexture(
        ('“规矩是给人定的，铁疙瘩不在此列。”'
            + '巷子很静，地上的脚印还没干。风过巷口，狗吠了两声就停了。他走到巷子尽头站住，门口路灯照出半截断木板。整条巷子没有人，也没有人能听见那一声响。'
        ).repeat(3));
    assert.equal(lowRatio.applicable, true, '对白 48 字达标、占比仅 18% → 仍生效（动作密集章不豁免）');
    assert.ok(lowRatio.dialogueRatio < 0.30, '夹具占比 18% 低于旧守卫线 30%，证明看的是量不是占比');
    assert.equal(lowRatio.stiff, true, '低占比机械章照样判 stiff（守卫不再豁免）');
});

test('三条件缺一不可（防单词误伤）', () => {
    // 有格言但**有摩擦**（加了「吧/可是」）→ 不判
    const withFriction = measureDialogueTexture('“规矩是给人定的吧。现在，你不在此列，走吧。”'.repeat(20));
    assert.equal(withFriction.stiff, false, '格言在但语气词密（「吧」高频）→ 零摩擦条件不成立');

    // 有摩擦也缺格言（纯口语章）→ 不判
    const chatty = measureDialogueTexture('“得了吧，你这表是自己调的吧。”“哪能啊，我从不赖账。”'.repeat(20));
    assert.equal(chatty.stiff, false, '零摩擦过了但格言 0‰ → 不判');

    // 零摩擦 + 有格言（AI 版同型）→ 判（fixture 须同时：无摩擦词 + 对白内含格言词）
    const stiff = measureDialogueTexture('“编外时段是十一点半之后。规矩是给人定的。”'.repeat(20));
    assert.equal(stiff.stiff, true, '同型机械对白必判（零摩擦 + 对白内格言「规矩是」）');
});

test('批次债：近 3 章 ≥2 章机械才成债（窗口纪律同 ⑫/⑩）', () => {
    const stiffCh = measureDialogueTexture(AI_VERSION);
    assert.equal(stiffCh.stiff, true);

    // 只有本章机械（前两章是活人味对白）→ 不落债
    assert.equal(
        dialogueStiffDebtItems({ content: AI_VERSION, chapter: 3, history: [
            { no: 1, content: HUMAN_VERSION },
            { no: 2, content: HUMAN_VERSION },
        ] }).length, 0, '单章机械不落债（报信号不判死刑）');

    // 近 3 章 2 章机械 → 一条 minor 债
    const items = dialogueStiffDebtItems({ content: AI_VERSION, chapter: 3, history: [
        { no: 1, content: HUMAN_VERSION },
        { no: 2, content: AI_VERSION },
    ] });
    assert.equal(items.length, 1, '窗口攒够才成债');
    assert.equal(items[0].code, 'dialogue-stiff');
    assert.ok(items[0].message.includes('对白连续偏机械'), '债文案点名病灶与回头方向');

    // 章号 <1 不产债（同 ⑫ 的 guard）
    assert.equal(dialogueStiffDebtItems({ content: AI_VERSION, chapter: 0 }).length, 0);
});

test('债码登记在 DEBT_CODES 单一真相（不靠 fallback 兜底）', () => {
    assert.equal(DEBT_CODES['dialogue-stiff'], 'minor', 'dialogue-stiff 必须显式登记 minor（同 ledger-flavor 档）');
});

test('content-gate ⑬ 维：机械对白出 warning（report-only 不拦）', () => {
    // 干净的机械对白（**不重复段落**——repeat 同句会先撞 ④ 章内逐字复读的 blocking，
    // 污染「⑬ 是 warning 不进 blocking」的断言）：零摩擦 + 对白内格言「规矩是」+ 低占比达标。
    const stiffText = `秦峥拦住来路：“编外时段是十一点半之后。现在，不属于你。”
陆衍抬腕：“表上写十一点，我到了。”
秦峥叩了叩台面：“规矩是给人定的，铁疙瘩不在此列。你的资格未达标。”
陆衍转身走了。他回头又看了一眼那块表，刻度还亮着。`;
    assert.equal(measureDialogueTexture(stiffText).stiff, true, '夹具自身必须先判 stiff');
    const gate = contentGate({
        content: stiffText,
        chapter: 2,
        contract: null,
    });
    const stiffWarns = gate.warnings.filter((w) => w.code === 'dialogue-stiff');
    assert.ok(stiffWarns.length > 0, '机械对白必须出 ⑬ 维 warning（证据，不阻断）');
    assert.equal(gate.ok, true, '⑬ 是 warning 维，不得进 blocking（report-only 档）');
    assert.ok(gate.checks.dialogueTexture !== undefined, '判定结果进 checks（同 ⑫ ledgerFlavor 口径）');
});

test('阈值常量导出（配方表锚点：写崩先查这行）', () => {
    // 改词表/阈值前先看这里：三条件任一放宽都会改变「机械」判定面。
    assert.equal(DIALOGUE_MIN_CHARS, 40, '对白守卫：对白量 <40 字的章不判（不看占比——动作密集章 24% 对白照样判，2026-12-04 真书校准）');
    assert.equal(MARKER_PER_K_MAX, 8, '零摩擦：对白语气词 <8‰ 才算零摩擦（改后阈值先回放触发率）');
    assert.equal(APHORISM_PER_K_MIN, 1, '格言：对白内 ≥1‰ 算有强行升华');
});
