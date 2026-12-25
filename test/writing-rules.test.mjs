// test/writing-rules.test.mjs — 书级写法规则台账（lib/writing-rules.js 纯函数面 + 工具面接线）。
//
// 四条红线：
//   · 解析逐行校验坏行进 errors 不炸整批（静默吞行 = 作者以为登记了其实没有）；
//   · reconcile 按 name upsert + id 续号 gap 安全（nextSuffixedId，删过 R5 不回编 R5）；
//   · 确定性计数阈值：forbidden ≥1 即报 / risk ≥2 成片才报 / encourage 只计数不罚缺；
//   · 工具面：rules_add 落 设定/写法规则.json（updateJson 版本重放），noai 扫描 book 路径
//     出 bookRules 段（report-only 不进八维分），空台账省略该键（宿主 lossless 拒 null）。

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
    parseWritingRulesText, reconcileWritingRules, scanWritingRules, renderWritingRulesSection,
    RULE_TYPES, validRuleRow,
} from '../lib/writing-rules.js';
import { commitChapter } from '../lib/chapter-commit.js';
import { pathsFor } from '../lib/store.js';
import { settleChapterDebt } from '../lib/debt-settle.js';
import { testConfig } from './helpers/plugin.mjs';

const GOOD_TEXT = '他嘴角勾起，眼神深邃地望着远方。她宛如一轮明月。';

// ── 解析 ─────────────────────────────────────────────────────────────

test('parseWritingRulesText：五段行式 + 缺省段 + 注释行 + 坏行不炸整批', () => {
    const raw = [
        '禁嘴角|forbidden|high|嘴角勾起,眼神深邃|改用具体动作',
        '比喻成片|risk|medium|仿佛,宛如,如同|成片时换直写',
        '鼓励短句|encourage|low||句长控制在15字内',   // 鼓励类可不填检测词
        '# 注释行',
        '',
        '',
        '坏类型|xxx|low|词|方向',                      // 类型无效 → errors
    ].join('\n');
    const { rules, errors } = parseWritingRulesText(raw);
    assert.equal(rules.length, 3, '三条合法行进台账');
    assert.deepEqual(rules[0], { name: '禁嘴角', type: 'forbidden', severity: 'high', patterns: ['嘴角勾起', '眼神深邃'], instruction: '改用具体动作' });
    assert.deepEqual(rules[2].patterns, [], '鼓励类无检测词合法');
    assert.equal(errors.length, 1, '坏行进 errors 不炸整批');
    assert.match(errors[0], /类型「xxx」无效/, '坏行错误点名无效类型');
    assert.deepEqual(parseWritingRulesText(''), { rules: [], errors: [] }, '空输入零行零错');
});

test('reconcileWritingRules：name upsert + 新行 id 取现存最大+1 + remove 按名删', () => {
    let rules = reconcileWritingRules([], [
        { name: 'A', type: 'forbidden', severity: 'high', patterns: ['x'], instruction: '' },
        { name: 'B', type: 'risk', severity: 'medium', patterns: ['y'], instruction: '' },
    ]).rules;
    assert.deepEqual(rules.map((r) => r.id), ['R1', 'R2']);
    // 删 B 后现存最大 = R1 → 新行取 R2（id 只在台账内唯一，空位可重用，无跨文档引用）
    rules = reconcileWritingRules(rules, [], ['B']).rules;
    assert.deepEqual(rules.map((r) => r.id), ['R1']);
    const after = reconcileWritingRules(rules, [{ name: 'C', type: 'encourage', severity: 'low', patterns: [], instruction: '短句' }]);
    assert.equal(after.rules.find((r) => r.name === 'C').id, 'R2', '新行 id = 现存最大+1（空位可重用）');
    // 同名 upsert 改检测词，不并影子行
    const up = reconcileWritingRules(after.rules, [{ name: 'C', type: 'encourage', severity: 'high', patterns: ['新词'], instruction: '新方向' }]);
    assert.equal(up.rules.filter((r) => r.name === 'C').length, 1, '同名覆盖不并影子行');
    assert.deepEqual(up.rules.find((r) => r.name === 'C').patterns, ['新词']);
});

test('validRuleRow：畸形行被滤出（台账读坏/手工编辑不炸判定面）', () => {
    assert.ok(validRuleRow({ id: 'R1', name: 'x', type: 'forbidden', severity: 'high', patterns: ['a'] }));
    assert.ok(!validRuleRow(null));
    assert.ok(!validRuleRow({ id: 'R1', name: 'x', type: 'forbidden', severity: 'high', patterns: 'a' }));
    assert.ok(!validRuleRow({ id: 'R1', name: 'x', type: 'xxx', severity: 'high', patterns: ['a'] }), '非法类型滤出');
    assert.deepEqual(RULE_TYPES, ['forbidden', 'risk', 'encourage']);
});

test('★ rules 读动作过滤口径：items 只含 validRuleRow 行（schema items 全 required，坏行不出工具面）', () => {
    // 模拟 style-tool rules 读动作的 base 过滤：手编坏行（缺字段）被滤出，好行原样保留
    const good = { id: 'R1', name: '禁开头', type: 'forbidden', severity: 'high', patterns: ['话说'], instruction: '改具体场景切入' };
    const bad = { id: 'R2', name: '坏行' };
    assert.deepEqual([good, bad].filter(validRuleRow), [good]);
});

// ── 确定性计数 ───────────────────────────────────────────────────────

test('★ scanWritingRules 阈值：forbidden≥1 即报 / risk≥2 成片才报 / encourage 只计数', () => {
    const rules = reconcileWritingRules([], [
        { name: '禁嘴角', type: 'forbidden', severity: 'high', patterns: ['嘴角勾起', '眼神深邃'], instruction: '改用具体动作' },
        { name: '比喻成片', type: 'risk', severity: 'medium', patterns: ['仿佛', '宛如', '如同'], instruction: '成片时换直写' },
        { name: '鼓励短句', type: 'encourage', severity: 'low', patterns: [], instruction: '句长控制在15字内' },
    ]).rules;
    const r = scanWritingRules(GOOD_TEXT, rules);
    // 禁嘴角：「嘴角勾起」「眼神深邃」各 1 次 = 2 命中 → forbidden 报
    assert.equal(r.counts.find((c) => c.name === '禁嘴角').hits, 2);
    // 比喻成片：只有「宛如」1 处（仿佛/如同缺席）→ 未达 2 的成片阈，不报
    assert.equal(r.counts.find((c) => c.name === '比喻成片').hits, 1);
    assert.ok(!r.issues.some((s) => s.includes('比喻成片')), 'risk 单词不报');
    // 鼓励项命中 0 也不罚（不报缺失）
    assert.ok(!r.issues.some((s) => s.includes('鼓励短句')));
    assert.match(r.issues[0], /禁嘴角/, 'forbidden 命中进 issues');
    assert.match(r.issues[0], /改用具体动作/, '修正方向随问题进 issues');
    // 成片才报：堆到 2 处「宛如」
    const r2 = scanWritingRules('她宛如明月，又宛如晨雾。', rules);
    assert.ok(r2.issues.some((s) => s.includes('比喻成片')), 'risk 成片（≥2）触发');
});

test('scanWritingRules：空台账/空文本零命中不炸', () => {
    assert.deepEqual(scanWritingRules('任意正文', []).issues, []);
    assert.deepEqual(scanWritingRules('任意正文', []).counts, []);
    const one = [{ id: 'R1', name: 'x', type: 'forbidden', severity: 'high', patterns: ['无'], instruction: '' }];
    assert.equal(scanWritingRules('', one).counts[0].hits, 0, '空文本 0 命中');
    assert.deepEqual(scanWritingRules('', one).issues, [], '空文本零 issues');
    // 畸形行被 validRuleRow 滤出（台账读坏/手工编辑不炸判定面）
    assert.deepEqual(scanWritingRules('无', [{ type: 'forbidden', patterns: ['无'] }]), { counts: [], issues: [] });
});

// ── 注入渲染 ─────────────────────────────────────────────────────────

test('renderWritingRulesSection：三类标注 + 封顶 + 空台账返回空串', () => {
    const rules = reconcileWritingRules([], [
        { name: '禁嘴角', type: 'forbidden', severity: 'high', patterns: ['嘴角'], instruction: '改用具体动作' },
        { name: '鼓励短句', type: 'encourage', severity: 'low', patterns: [], instruction: '短句' },
        { name: '比喻成片', type: 'risk', severity: 'medium', patterns: ['仿佛'], instruction: '直写' },
    ]).rules;
    const body = renderWritingRulesSection(rules);
    assert.match(body, /【禁用】禁嘴角/);
    assert.match(body, /【推荐】鼓励短句/);
    assert.match(body, /【留意】比喻成片/);
    assert.ok(!/改剧情/.test(body), '渲染只带台账内容');
    assert.equal(renderWritingRulesSection([]), '', '空台账 → 空串（调用方跳过该段）');
});

// ── 工具面接线（真走 bootPlugin：台账落盘 + noai bookRules + 简报段）─────

test('★ 工具面：rules_add 落台账 / noai bookRules 段 / 空台账省略该键 / 简报注入段', async () => {
    const { bootPlugin } = await import('./helpers/plugin.mjs');
    const p = await bootPlugin({ config: { minChapterChars: 300, maxChapterChars: 20000 } });
    const { tool, exec, cleanup } = p;
    try {
        const initRc = await tool('novel_project').execute({ action: 'init', book: '规则书', title: '规则书' }, exec);
        assert.equal(initRc.seededRules, true, 'init 空书落默认写法规则种子（⑭ 维对新书即生效）');

        // save_chapter → approve → 写章
        await tool('novel_outline').execute({
            action: 'save_chapter', book: '规则书', chapter: 1,
            outline: '第1章：夜访。出场：守夜人。事件：守夜人夜访祠堂。\n\n## 本章必写场景\n- 祠堂：守夜人夜访，见旧影。',
        }, exec);
        await tool('novel_outline').execute({ action: 'approve', book: '规则书', chapter: 1 }, exec);
        const { chapterOf } = await import('./helpers/plugin.mjs');
        const writeCh1 = {
            book: '规则书', chapter: 1, title: '夜访',
            content: `${GOOD_TEXT}\n\n${chapterOf(400)}`,
            summary: '守夜人夜访',
        };
        const firstWrite = await tool('novel_write_chapter').execute(writeCh1, exec);
        assert.equal(firstWrite.forced, false, '台账还没有 forbidden 规则时写章不受 ⑭ 影响（零回归）');

        // rules_add：合法行进台账，坏行进 errors 不炸整批
        const add = await tool('novel_style').execute({
            action: 'rules_add', book: '规则书',
            text: '禁嘴角|forbidden|high|嘴角勾起,眼神深邃|改用具体动作\n坏行|xxx\n鼓励短句|encourage|low||短句',
        }, exec);
        assert.equal(add.rules.count, 8, 'init 种子 6 条 + 本测试 2 条合法行');
        assert.equal(add.rules.errors.length, 1, '坏行进 errors');
        assert.match(add.rules.errors[0], /类型「xxx」无效/, '坏行点名无效类型');
        // 台账真的落盘（机器状态 JSON，与 facts 同构）；种子在前（R1 起）
        const onDisk = JSON.parse(p.read(`规则书/设定/写法规则.json`));
        assert.equal(onDisk.length, 8);
        assert.equal(onDisk[0].id, 'R1');
        assert.equal(onDisk[0].name, '废话句·同义反复', '种子首行 = 种子 R1（种子词表单一实现在 writing-rules.js）');
        // rules list 回执
        const list = await tool('novel_style').execute({ action: 'rules', book: '规则书' }, exec);
        assert.equal(list.rules.count, 8);
        // rules_remove 按名删
        const rm = await tool('novel_style').execute({ action: 'rules_remove', book: '规则书', text: '鼓励短句' }, exec);
        assert.equal(rm.rules.count, 7);
        assert.deepEqual(rm.rules.removed, ['鼓励短句']);

        // ★ ⑭ 维（写后登记的新规则拦**新章**，不回溯已落盘章）：重写第 1 章（同内容含「嘴角勾起」
        // 2 次）→ forbidden 命中 ≥1 当场拒稿，拒绝理由带规则名+修正方向
        await assert.rejects(
            tool('novel_write_chapter').execute({ ...writeCh1 }, exec),
            (e) => /本书禁用「嘴角勾起、眼神深邃」（规则 禁嘴角）/.test(String(e.message ?? e)),
            'forbidden 命中进提交链拒稿（⑭ 维 blocking）',
        );
        // ★ 模型工具面**没有** force（闸门 A 定版成果）：误传 force 被 defineTool 未知字段
        // 守卫硬拒——⑭ 维的放行钥匙只在 lib 层/REST 用户通道
        await assert.rejects(
            tool('novel_write_chapter').execute({ ...writeCh1, force: true }, exec),
            /未知字段/,
            '模型面误传 force 硬拒（不是静默忽略）',
        );

        // 人可 force 放行（闸门 A 定版后**工具面没有 force**——模型通道开不了，force 走
        // commitChapter 用户主权通道，同 batch5 先例；放行留审计 + write-rule-forced hard 债）
        {
            const novel = p.readJson('规则书/novel.json');
            const io = p.io();
            const p2 = pathsFor('规则书');
            const rc = await commitChapter({
                config: testConfig({ minChapterChars: 300, maxChapterChars: 20000 }),
                io, p: p2, book: '规则书', novel, n: 1,
                title: writeCh1.title, content: writeCh1.content, summary: writeCh1.summary,
                force: true, committedBy: 'user',
            });
            // rc.forced 是**阶段门禁面**的 forced（细纲已批准 → 本就不用 force，false 正确）；
            // ⑭ 面 force 放行的证据在债表：write-rule-forced hard 债
            assert.equal(rc.forced, false, '细纲已批准 → 阶段门禁面 forced=false（force 是越内容判定用的，不是越阶段用的）');
            const after = p.readJson('规则书/novel.json');
            const debts = after.quality?.debts?.['1'] ?? [];
            assert.ok(debts.some((d) => d.code === 'write-rule-forced'), 'force 越过 forbidden 落 write-rule-forced hard 债（回头核对的那笔）');
        }

        // noai 扫描 book 路径出 bookRules（扫的是**落盘章**，与门禁互不干扰）
        const scan = await tool('novel_noai_scan').execute({ book: '规则书', chapter: 1 }, exec);
        assert.ok(scan.bookRules !== undefined, '非空台账出 bookRules 段');
        const hit = scan.bookRules.counts.find((c) => c.name === '禁嘴角');
        assert.equal(hit.hits, 2, '「嘴角勾起」+「眼神深邃」各 1 次');
        assert.ok(scan.bookRules.issues.some((s) => s.includes('禁嘴角')));
        // 八维分与 phrases 段不受 bookRules 影响（report-only 不碰加权）
        assert.equal(typeof scan.score, 'number');

        // 删除**全部**规则（种子 6 条 + 本测试 1 条）→ 空台账：bookRules 键必须**省略**
        // （宿主 lossless 拒 null，缺键合法；种子是可删的默认值，作者删了就是删了）
        const allNames = ['废话句·同义反复', '格言式宣告', '近义词错配（稀奇/稀罕）', 'AI 腔套话', '说教腔', '对白加毛边', '禁嘴角'];
        await tool('novel_style').execute({ action: 'rules_remove', book: '规则书', text: allNames.join('\n') }, exec);
        const scan2 = await tool('novel_noai_scan').execute({ book: '规则书', chapter: 1 }, exec);
        assert.ok(scan2.bookRules === undefined, '空台账省略 bookRules 键');
        // 台账清空后重写不再被 ⑭ 拦（forbidden 消失 → ⑭ 静默，零回归可逆）
        // 先结清前面 force 放行留下的 hard 债——机器写章通道遇未结 hard 债会被结算关拦下
        // （三轮圆桌裁决：只砍机器惯性、不砍作者主权），本用例要验的是 ⑭ 静默而非硬债闸。
        // H3 收口：hard 债**模型面 settle 拒**（被拦的一方自己解锁 = 结算关形同虚设），
        // 结清走人通道（与面板/REST 同一实现 debt-settle.settleChapterDebt，actor='user'）。
        await assert.rejects(
            () => tool('novel_quality').execute({ action: 'settle', book: '规则书', chapter: 1 }, exec),
            /硬债只能由作者核对后结清/,
            '模型工具面不结 hard 债（H3：拦住机器通道的债不能被机器自己清掉）',
        );
        await settleChapterDebt(p.io(), pathsFor('规则书'), '规则书', 1, { actor: 'user' });
        const afterRemove = await tool('novel_write_chapter').execute({ ...writeCh1 }, exec);
        assert.equal(afterRemove.forced, false, '台账空了 ⑭ 维静默（规则是作者可撤销的纪律，不是永久枷锁）');

        // 简报注入段：登记规则后写前简报带「写法规则（本书纪律）」段
        await tool('novel_style').execute({
            action: 'rules_add', book: '规则书', text: '禁嘴角|forbidden|high|嘴角勾起,眼神深邃|改用具体动作',
        }, exec);
        const brief = await tool('novel_briefing').execute({ book: '规则书', chapter: 1 }, exec);
        const ruleSec = brief.sections.find((s) => s.name === '写法规则（本书纪律）');
        assert.ok(ruleSec !== undefined, '简报带写法规则段');
        assert.match(ruleSec.content, /【禁用】禁嘴角/);
        // 删空全部规则后简报段消失
        await tool('novel_style').execute({ action: 'rules_remove', book: '规则书', text: allNames.join('\n') }, exec);
        const brief2 = await tool('novel_briefing').execute({ book: '规则书', chapter: 1 }, exec);
        assert.ok(brief2.sections.find((s) => s.name === '写法规则（本书纪律）') === undefined, '无规则不注入');
    } finally {
        cleanup();
    }
});

// ── init 种子守卫：只补空书，坏台账绝不覆盖（2026-12-04 修）────────────────
// readJson 的 catch 兜底会把「损坏/非数组」的既有台账当空台账盖掉种子 = 抹掉手编现场。
// 分支：缺失 → 落种；损坏 JSON / 非数组 → 留现场不落种；空文件/空数组（无内容可丢）→ 落种。
test('★ init 种子守卫：缺失/空残留补种，损坏与非数组台账绝不覆盖', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const { bootPlugin } = await import('./helpers/plugin.mjs');
    const p = await bootPlugin();
    const { tool, exec, cleanup } = p;
    const rulesPath = path.join(p.root, '种子守卫书/设定/写法规则.json');
    const metaPath = path.join(p.root, '种子守卫书/novel.json');
    try {
        // ① 文件缺失 → 落种
        let rc = await tool('novel_project').execute({ action: 'init', book: '种子守卫书', title: '种子守卫书' }, exec);
        assert.equal(rc.seededRules, true, '缺失台账 init 必须落种');
        assert.equal(JSON.parse(fs.readFileSync(rulesPath, 'utf8')).length, 6, '种子 6 条');

        // ② 损坏 JSON → 留现场不覆盖（重建同名书 = init 再跑一遍）
        fs.writeFileSync(rulesPath, '{坏JSON');
        fs.rmSync(metaPath);
        rc = await tool('novel_project').execute({ action: 'init', book: '种子守卫书', title: '种子守卫书' }, exec);
        assert.equal(rc.seededRules, undefined, '损坏台账不落种（回执不带 seededRules）');
        assert.equal(fs.readFileSync(rulesPath, 'utf8'), '{坏JSON', '损坏现场必须原样保留，不许被种子抹掉');

        // ③ 非数组解析结果 → 同样留现场
        fs.writeFileSync(rulesPath, '{"note":"手编结构"}');
        fs.rmSync(metaPath);
        rc = await tool('novel_project').execute({ action: 'init', book: '种子守卫书', title: '种子守卫书' }, exec);
        assert.equal(rc.seededRules, undefined, '非数组台账不落种');
        assert.equal(fs.readFileSync(rulesPath, 'utf8'), '{"note":"手编结构"}');

        // ④ 空数组残留 → 补种（无内容可丢，同软删残留修复语义）
        fs.writeFileSync(rulesPath, '[]');
        fs.rmSync(metaPath);
        rc = await tool('novel_project').execute({ action: 'init', book: '种子守卫书', title: '种子守卫书' }, exec);
        assert.equal(rc.seededRules, true, '空数组残留补种');
        assert.equal(JSON.parse(fs.readFileSync(rulesPath, 'utf8')).length, 6);
    } finally {
        cleanup();
    }
});

// ── 提案应用回执同源⑭（2026-12-04 修：contentGate 此前漏传 writingRules）────
test('★ 提案应用回执带⑭信号（applyProposal 的 contentGate 同源传写法规则台账）', async () => {
    const { bootPlugin, chapterOf } = await import('./helpers/plugin.mjs');
    const { submitRevisionProposal, applyProposal } = await import('../lib/proposals.js');
    const p = await bootPlugin({ config: { minChapterChars: 300, maxChapterChars: 20000 } });
    const { tool, exec, cleanup } = p;
    try {
        await tool('novel_project').execute({ action: 'init', book: '提案回执书', title: '提案回执书' }, exec);
        await tool('novel_outline').execute({
            action: 'save_chapter', book: '提案回执书', chapter: 1,
            outline: '第1章：夜访。出场：守夜人。事件：守夜人夜访祠堂。\n\n## 本章必写场景\n- 祠堂：守夜人夜访，见旧影。',
        }, exec);
        await tool('novel_outline').execute({ action: 'approve', book: '提案回执书', chapter: 1 }, exec);
        await tool('novel_write_chapter').execute({
            book: '提案回执书', chapter: 1, title: '夜访',
            content: `${GOOD_TEXT}\n\n${chapterOf(400)}`, summary: '守夜人夜访',
        }, exec);

        // 提案正文带种子 R2（格言式宣告 forbidden：「规矩是给人定的」）的命中词面
        const io = p.io();
        const sub = await submitRevisionProposal(io, '提案回执书', {
            chapter: 1, reason: '对白落地', content: `${GOOD_TEXT}\n\n稽查员叩了叩台面：“规矩是给人定的，铁疙瘩不在此列。”`,
        });
        const rc = await applyProposal(io, '提案回执书', sub.id, testConfig({ minChapterChars: 300, maxChapterChars: 20000 }));
        assert.ok(rc.gate !== null, '应用回执必须带门禁 notice');
        assert.ok(
            rc.gate.blocking.some((m) => m.includes('规矩是给人定的')),
            `⑭ forbidden 命中必须出现在应用回执（同源写法规则台账）：${JSON.stringify(rc.gate.blocking)}`,
        );
    } finally {
        cleanup();
    }
});
