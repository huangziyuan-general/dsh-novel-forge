// test/false-enforcement.test.mjs — 「代码强制」里的**假强制**回归（2026-12 真机三章实测）。
//
// 这组测试钉的是七条真机抓出来的缺陷——每一条都是「该报的报了/不该报的也报了」：
//   ① basis 指纹截断 → 每章带 basis 提交必误报「简报已过期」
//   ② 语言基因禁忌词不做说话人归属 → 别人的台词被记到该角色头上
//   ③ 要素覆盖率要求第一人称主角名逐字出现 → 第一人称稿必假阳性
//   ④ 里程碑台账逐字匹配大纲措辞 → 照大纲写完的章被报「仍未安排」
//   ⑤ 契约声明的世界书白名单没有保留额 → 硬承诺被预算悄悄裁掉
//   ⑥ 认知账本不结算「不知道→知道」 → 简报注入矛盾的知识状态
//   ⑦ 没有「叙述越界」维度的门禁 → 上帝视角落在判据盲区
//
// 真机证据在 tmp/live-report.md（工作区本地，不入发行面）。

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { computeBasis, sameBasisDigest } from '../lib/basis.js';
import { briefingSnapshot } from '../lib/briefing.js';
import { voiceConsistency } from '../lib/voice.js';
import { povOf, povIntrusions, povCoverageExempt } from '../lib/pov.js';
import { contentGate } from '../lib/content-gate.js';
import { milestoneLedger, formatLedger } from '../lib/milestone.js';
import { buildContextPack } from '../lib/contextpack.js';
import { cognitionView } from '../lib/cognition.js';

// ── ① basis 指纹 ───────────────────────────────────────────────────────────

test('① basis：短形式指纹（模型带回来的）不再被判成「简报已过期」', () => {
    const full = computeBasis({ outline: '细纲', contract: null, worldbook: [], facts: [] }).digest;
    assert.equal(full.length, 16, '指纹 16 位十六进制');
    assert.equal(sameBasisDigest(full.slice(0, 12), full), true, '前 12 位也算同一份依据');
    assert.equal(sameBasisDigest(full, full), true);
    assert.equal(sameBasisDigest('deadbeef', full), false, '不同指纹不算同一份');
    assert.equal(sameBasisDigest('abc', full), false, '太短的残片不认（<32 bit）');
    assert.equal(sameBasisDigest('', full), false);
});

test('① basis：简报渲染给的是**完整**指纹（模型能原样带回来）', () => {
    const snap = briefingSnapshot({ basis: { digest: '8ef4a457d629115a' }, dropped: [], truncated: [], conflicts: [] });
    assert.ok(snap.lines.join('\n').includes('8ef4a457d629115a'), '指纹要完整出现');
    assert.ok(!snap.lines.join('\n').includes('8ef4a457d629…'), '不许再截短');
});

// ── ② 语言基因禁忌词 ───────────────────────────────────────────────────────

test('② 禁忌词：归到别人名下 → 不算他说的（不点名）', () => {
    const voices = [{ name: '顾晏', voice: { taboo: ['刁民'] } }];
    const content = '贺延把茶盏一放：「账已赔、案已结，再翻就是刁民。」\n顾晏没有接话。';
    const r = voiceConsistency({ content, voices, castNames: ['陆昭', '贺延', '顾晏'] });
    assert.equal(r.issues.length, 0, '贺延说的话不该记到顾晏头上');
});

test('② 禁忌词：他自己的台词里出现 → 仍要抓（检出范围不许收窄）', () => {
    const voices = [{ name: '顾晏', voice: { taboo: ['刁民'] } }];
    const content = '顾晏把册子一合：「再翻就是刁民。」';
    const r = voiceConsistency({ content, voices, castNames: ['贺延', '顾晏'] });
    assert.equal(r.issues.length, 1, '本人说出口就要抓');
    assert.ok(r.issues[0].message.includes('刁民'));
});

test('② 禁忌词：说话人判不出来 → 只报词、不点名（不硬扣在谁头上）', () => {
    const voices = [{ name: '顾晏', voice: { taboo: ['刁民'] } }];
    const content = '「世安兄弟来得早。」他转着拇指上的玉扳指，又转向我，「再翻就是刁民。」';
    const r = voiceConsistency({ content, voices, castNames: ['贺延', '顾晏'] });
    assert.equal(r.issues.length, 1, '词确实在台词里 → 仍要报');
    assert.ok(!r.issues[0].message.includes('出现在**他的台词**里'), '不许断言是他说的');
    assert.ok(r.issues[0].message.includes('说话人无法从正文判定'), '要写清「请人工核对」');
});

// ── ③ 第一人称要素豁免 ────────────────────────────────────────────────────

test('③ 第一人称稿：叙述者本名不算「要素缺失」（第一人称里本名本就不出现）', () => {
    const contract = { chapter: 3, scene: '', participants: ['陆昭', '顾晏'], hidden: [], settings: [], forbidden: [], notes: '第一人称视角锁定陆昭', goal: '', conflict: '', outcome: '' };
    const content = '我把灯芯挑亮了一分。桌上那本册子摊着，末页空着。';
    const pov = povOf({ content, contract, castNames: ['陆昭', '顾晏', '贺延'] });
    assert.equal(pov.mode, 'first');
    assert.equal(pov.narrator, '陆昭');
    const { terms, exempt } = povCoverageExempt({ terms: ['陆昭', '顾晏', '清河渡'], pov });
    assert.deepEqual(exempt, ['陆昭']);
    assert.deepEqual(terms, ['顾晏', '清河渡'], '只豁免视角人物一个名字');
});

test('③ 第三人称稿不豁免（本名该出现还是要出现）', () => {
    const contract = { chapter: 3, scene: '', participants: ['陆昭'], hidden: [], settings: [], forbidden: [], notes: '第三人称', goal: '', conflict: '', outcome: '' };
    const pov = povOf({ content: '陆昭把灯芯挑亮了一分。他没有回头。', contract, castNames: ['陆昭'] });
    const { terms, exempt } = povCoverageExempt({ terms: ['陆昭'], pov });
    assert.deepEqual(exempt, []);
    assert.deepEqual(terms, ['陆昭']);
});

// ── ④ 里程碑台账 ──────────────────────────────────────────────────────────

test('④ 台账：区间已经写过 → 不再叫「仍未安排」（措辞不同 ≠ 没写）', () => {
    const outline = '### 卷一（第 1-2 章）\n- 第 1-2 章：暴雨夜、查脚印、年年补记、结局。';
    const chapters = [{ n: 1, text: '雨下了一夜。' }, { n: 2, text: '他把旧账箱打开。' }];
    const ledger = milestoneLedger({ bookOutline: outline, chapter: 3, chapters });
    const out = formatLedger(ledger);
    assert.ok(!out.includes('仍未安排：'), '写过的区间不叫「仍未安排」');
    assert.ok(out.includes('措辞未对齐'), '要说清是措辞问题、需人工判断');
});

test('④ 台账：细纲里点名过 → 不算欠账（细纲是照着大纲写的）', () => {
    const outline = '### 卷一（第 1-2 章）\n- 第 1-2 章：暴雨夜、查脚印。';
    const chapters = [{ n: 1, text: '雨下了一夜。' }];
    const chapterOutlines = [{ n: 1, text: '## 本章必写场景\n- 查脚印：栈桥上那一串脚印' }];
    const ledger = milestoneLedger({ bookOutline: outline, chapter: 3, chapters, chapterOutlines });
    const row = ledger.overdue.find((r) => r.from === 1);
    assert.ok(row);
    assert.ok(!row.missed.includes('查脚印'), '细纲点过名的词不算欠账');
});

test('④ 台账：区间没写过 → 仍叫「仍未安排」（真欠账别放过）', () => {
    const outline = '### 卷一（第 1-4 章）\n- 第 1-4 章：概念1、概念2。';
    const ledger = milestoneLedger({ bookOutline: outline, chapter: 9, chapters: [] });
    assert.ok(formatLedger(ledger).includes('仍未安排：'));
});

// ── ⑤ 契约世界书白名单 ────────────────────────────────────────────────────

test('⑤ 契约白名单的世界书：预算吃紧时先保住它（其余条目让路）', () => {
    // 场景照真机第 2 章复刻：人物卡（弹性）把预算吃紧，契约白名单的 W1 差点被裁掉。
    const worldEntries = [
        { id: 'W1', content: 'W1 内容：清河渡口的老规矩。'.repeat(6) },
        { id: 'W2', content: 'W2 内容：十年前沉船旧案的来龙去脉。'.repeat(6) },
    ];
    const castCards = [{ name: '陆昭', card: '陆昭：渡口账房。'.repeat(30) }];
    const pack = buildContextPack({ chapter: 1, castCards, worldEntries, contractSettings: ['W1'], budget: 1000 });
    const names = pack.sections.map((s) => s.name);
    assert.ok(names.includes('世界书·W1'), '契约声明的条目必须进包');
    assert.ok(!names.includes('世界书·W2'), '没声明的条目才是先被牺牲的那个');
    assert.ok(names.includes('人物卡·陆昭'), '弹性块先让路，而不是把契约条目挤掉');
});

test('⑤ 契约白名单：弹性层给它让路（契约条目不吃弹性上限）', () => {
    // 没有契约保留额时（修前口径）：W1/W2 都在包内 —— 契约条目没被保护。
    const worldEntries = [
        { id: 'W1', content: 'W1 内容：清河渡口的老规矩。'.repeat(6) },
        { id: 'W2', content: 'W2 内容：十年前沉船旧案的来龙去脉。'.repeat(6) },
    ];
    const castCards = [{ name: '陆昭', card: '陆昭：渡口账房。'.repeat(30) }];
    const withContract = buildContextPack({ chapter: 1, castCards, worldEntries, contractSettings: ['W1'], budget: 1000 });
    const withoutContract = buildContextPack({ chapter: 1, castCards, worldEntries, budget: 1000 });
    const namesWith = withContract.sections.map((s) => s.name);
    const namesWithout = withoutContract.sections.map((s) => s.name);
    assert.ok(namesWithout.includes('世界书·W1') && namesWithout.includes('世界书·W2'),
        '没有契约声明 → 不占保留额 → 两条都装得下（同一场景的对照）');
    assert.ok(namesWith.includes('世界书·W1') && !namesWith.includes('世界书·W2'),
        '声明了契约 → 保留额从弹性层扣 → 非契约条目让路，契约条目保住');
});

// ── ⑥ 认知结算 ────────────────────────────────────────────────────────────

test('⑥ 认知：后章「知道」覆盖前章「不知道」（同话题）→ 简报不再注入矛盾状态', () => {
    const rows = [
        { subject: '陆昭', verb: 'doesNotKnow', info: '无名渡资是谁趁夜添的，被涂去的名字是谁', chapter: 1 },
        { subject: '陆昭', verb: 'knows', info: '账册末页多出一笔无名渡资，墨迹未干', chapter: 1 },
        { subject: '陆昭', verb: 'knows', info: '十年前挪灯半尺是老顾按贺延吩咐；无名渡资是老顾年年照他笔顺补记', chapter: 2 },
    ];
    const view = cognitionView(rows, { subjects: ['陆昭'], atChapter: 2 });
    const me = view.characters.find((c) => c.name === '陆昭');
    assert.equal(me.doesNotKnow.length, 0, '被后章的正向行结算掉');
    assert.equal(me.knows.length, 2, '同话题的旧「知道」行不误删');
});

test('⑥ 认知：不相关的话题不结算（「不知道老顾查过账本」留着）', () => {
    const rows = [
        { subject: '老顾', verb: 'doesNotKnow', info: '陆昭已经核对过账册墨色、笔迹并追查到栈桥', chapter: 1 },
        { subject: '老顾', verb: 'knows', info: '陆昭已查明真相并设局对质', chapter: 2 },
    ];
    const view = cognitionView(rows, { subjects: ['老顾'], atChapter: 2 });
    const g = view.characters.find((c) => c.name === '老顾');
    assert.equal(g.doesNotKnow.length, 1, '话题不重合 → 不结算');
});

// ── ⑦ 叙述越界维度 ────────────────────────────────────────────────────────

test('⑦ 门禁：叙述写进他人心里要报（真机第 2 章原样）', () => {
    const contract = { chapter: 2, scene: '', participants: ['陆昭', '老顾'], hidden: [], settings: [], forbidden: [], notes: '第一人称视角锁定陆昭', goal: '', conflict: '', outcome: '' };
    const content = '他没点灯——他大概以为这屋里没人。我没有出声。';
    const g = contentGate({ content, chapter: 2, contract, cast: ['陆昭', '老顾'] });
    const hit = g.warnings.find((w) => w.code === 'pov-intrusion');
    assert.ok(hit, '叙述越权要有 finding');
    assert.ok(hit.message.includes('上帝视角'), '要说清这是越权');
});

test('⑦ 门禁：台词里的「他以为」不算越权（合法用法）', () => {
    const contract = { chapter: 2, scene: '', participants: ['陆昭', '老顾'], hidden: [], settings: [], forbidden: [], notes: '第一人称视角锁定陆昭', goal: '', conflict: '', outcome: '' };
    const content = '「他大概以为这屋里没人。」老顾说。我没有出声。';
    const g = contentGate({ content, chapter: 2, contract, cast: ['陆昭', '老顾'] });
    assert.equal(g.warnings.find((w) => w.code === 'pov-intrusion'), undefined, '台词不算越权');
});

test('⑦ 门禁：叙述者自己的推测不算越权（「我猜他大概不知道」）', () => {
    const contract = { chapter: 2, scene: '', participants: ['陆昭', '老顾'], hidden: [], settings: [], forbidden: [], notes: '第一人称视角锁定陆昭', goal: '', conflict: '', outcome: '' };
    const content = '我猜他大概不知道这件事。我把灯挑亮。';
    const g = contentGate({ content, chapter: 2, contract, cast: ['陆昭', '老顾'] });
    assert.equal(g.warnings.find((w) => w.code === 'pov-intrusion'), undefined, '叙述者的推测是合法的');
});

test('⑦ 视角：契约 pov 字段优先于正文推断', () => {
    const contract = { chapter: 2, scene: '', participants: ['陆昭'], hidden: [], settings: [], forbidden: [], notes: '', pov: '陆昭', povMode: 'first', goal: '', conflict: '', outcome: '' };
    const pov = povOf({ content: '我把灯挑亮。', contract, castNames: ['陆昭'] });
    assert.equal(pov.mode, 'first');
    assert.equal(pov.narrator, '陆昭');
    assert.equal(pov.source, 'contract');
});
test('⑦ 视角：契约只给 pov（不给 povMode）时 source 仍记 contract，不被模式推断清空', () => {
    const contract = { chapter: 2, scene: '', participants: ['陆昭'], hidden: [], settings: [], forbidden: [], notes: '', pov: '陆昭', goal: '', conflict: '', outcome: '' };
    const pov = povOf({ content: '我推开门，看见他站在院子里，我愣住了。', contract, castNames: ['陆昭'] });
    assert.equal(pov.narrator, '陆昭');
    assert.equal(pov.source, 'contract');
});

test('⑦ 越权判定：含否定词的合法叙述不误报（「不会知道」「并没有意识到」）', () => {
    const pov = { mode: 'first', narrator: '陆昭' };
    const rows = povIntrusions({
        content: '他不会知道这件事的。\n她并没有意识到危险。\n他父亲不知道这回事。',
        pov, castNames: ['陆昭', '老顾'],
    });
    assert.equal(rows.length, 0, `合法否定式被误报：${JSON.stringify(rows)}`);
});

test('⑦ 越权判定：同句多个内心动词取句中最早的那个（主语取对）', () => {
    const pov = { mode: 'first', narrator: '陆昭' };
    const rows = povIntrusions({ content: '老顾知道陆昭以为自己稳了。', pov, castNames: ['陆昭', '老顾'] });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].subject, '老顾', '主语应是最靠近句中最早动词的「老顾」');
});
