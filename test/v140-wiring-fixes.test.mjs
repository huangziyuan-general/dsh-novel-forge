// test/v140-wiring-fixes.test.mjs — v1.4.0 三主线的**工具接线层**回归。
//
// 来源：v1.4.0 review 实锤的三个接线 bug（纯函数测试全绿、一上真路径就炸的同一类）：
//   ① novel_polish submit 的 review_quotes 校验引用了还没声明的 original（TDZ，带引文必炸）；
//   ② novel_project check 把 fullscan 提示**字符串**展开进 return（数字键垃圾 + schema 违约）；
//   ③ novel_arc query 只把首个人物传进 arcsAt（多人物查询静默丢人）。
// 纯函数层已有 v140-relations-arcs.test.mjs；本文件专钉「接线层必须真的能跑」。
// review 收编三条（continuity-io 损坏响亮 / relation query 成对 guard / arc query 前瞻可见性）也钉在这里。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { bootPlugin, chapterOf } from './helpers/plugin.mjs';

// 宿主 SDK（schema 校验器）是否可用——真校验器只在 symlink 了 @deepseek-ai/dsh-tools 的
// 环境里有（npm run setup-dev）；缺失时退化成「fullscan 递归 null 扫描」，仍有牙（能抓 null）。
const hasSdk = fs.existsSync(path.join(import.meta.dirname, '..', 'node_modules', '@deepseek-ai', 'dsh-tools'));

const OUTLINE = [
    '第1章：雨夜来客。出场：测试角色。事件：收殓无名的尸体。',
    '',
    '## 本章必写场景',
    '- 雨夜停尸房：验尸的动作要点、雨声与油灯的环境要点、与来客的对话要点',
    '- 无名尸体：布鞋留在门槛的动作要点、红泥印记的线索要点、收殓入殓的处置要点',
].join('\n');

test('★ novel_arc query：多人物查询必须回全（快照层只传首人 = 静默丢人）', async () => {
    const p = await bootPlugin();
    const { tool, exec, cleanup } = p;
    try {
        await tool('novel_project').execute({ action: 'init', book: '弧线书', title: '弧线书' }, exec);
        // 未写章的书 query 快照落在第 1 章（maxWritten=0 → n=1）——登记章号须落在快照内才可见
        await tool('novel_arc').execute({ action: 'update', book: '弧线书', chapter: 1, updates: '张三|心性|隐忍' }, exec);
        await tool('novel_arc').execute({ action: 'update', book: '弧线书', chapter: 1, updates: '李四|心性|张扬' }, exec);
        const q = await tool('novel_arc').execute({ action: 'query', book: '弧线书', character: '张三、李四' }, exec);
        assert.deepEqual(
            q.arcs.map((a) => a.character).sort(),
            ['张三', '李四'],
            '两个人物都登记过，query 必须两条都回',
        );
    } finally {
        cleanup();
    }
});

test('★ novel_project check fullscan：return 形状必须逐字段守 schema（字符串展开 = 数字键垃圾）', async () => {
    const p = await bootPlugin();
    const { tool, exec, cleanup } = p;
    try {
        await tool('novel_project').execute({ action: 'init', book: '体检书', title: '体检书' }, exec);
        const r = await tool('novel_project').execute({ action: 'check', book: '体检书', fullscan: true }, exec);
        assert.deepEqual(
            Object.keys(r).sort(),
            ['action', 'book', 'continuity', 'drift', 'fullscan', 'next'],
            `return 键集必须与 output.schema 一致：${Object.keys(r).join(',')}`,
        );
        assert.equal(r.fullscan.ok, true, '空书 fullscan 应该是干净的');
        // ④ 派生面漂移：空书三处都无漂移 → drift.ok 恒 true，键集稳定
        assert.equal(r.drift.ok, true, '空书无漂移');
        assert.deepEqual(r.drift.indexMissing, []);
        assert.equal(r.drift.baselineLag, 0);
        assert.equal(r.drift.ledgerIssues, 0);
        assert.match(r.next, /全书深扫（线程自洽）通过/, '深扫结论必须进 next 提示，不许散成数字键');
    } finally {
        cleanup();
    }
});

// ── xray / 招牌动作 的 null 字段回归（纯函数层全绿、一上宿主 schema 就炸的那一类）──────
// 空书 fullscan 永远碰不到 xray/signatureAction（available:false 整块省略），所以旧测试全绿、
// 真机一跑就 INVALID_TOOL_OUTPUT。这里造一本 40 章书**真的触发两个 null 生成点**：
//   ① 承诺书「## 可核验条款」词 前 20 章零命中、后 20 章命中 → xray 基线 0 的 up 漂移，
//      xrayDrift 把这类项的 ratio 置 null（算不出倍数）→ fullscan.xray.drifted[].ratio；
//   ② 承诺书「## 招牌动作」声明动作但**不写密度下限**（行式第 3 格可省＝默认形态）→
//      signatureActionCurve 的 minDensity 恒 null → fullscan.signatureAction.minDensity。
// 宿主 output.schema 两处都是 number（拒 null）：null 必须**省略键**，不许填 null。
test('★ check fullscan：xray 基线 0 漂移 / 招牌动作无下限 → 禁止把 null 带进 return（INVALID_TOOL_OUTPUT 回归）', async () => {
    const p = await bootPlugin();
    const { tool, exec, root, cleanup } = p;
    const book = 'xray书';
    try {
        await tool('novel_project').execute({ action: 'init', book, title: book }, exec);

        // 承诺书：可核验条款词「银两」（前 20 章零命中 → xray 基线 0 up 漂移）+
        // 招牌动作「开市」（关键词「开市」，第 3 格省 = 不设密度下限 → minDensity null）。
        await tool('novel_project').execute({
            action: 'promise', book,
            promise: [
                '## 可核验条款',
                '市井经营|银两|0',
                '',
                '## 招牌动作',
                '开市|开市',          // 无第 3 格 = 不设下限（默认形态）
            ].join('\n'),
        }, exec);

        // 40 章正文：1–20 章**零命中**（前段密度 0 → 基线 0），21–40 章含「银两/开市」。
        // 直接手造章节文件 + novel.json 记录（readChapterTexts 只认 rec.path + 正文文件，
        // 不走写章门禁，省 40 次 write_chapter 的开销）。
        const novel = p.readJson(`${book}/novel.json`);
        for (let n = 1; n <= 40; n += 1) {
            const has = n > 20;
            const body = has
                ? `第${n}天，掌柜数了数抽屉里的银两，天一亮就拉开门板开市。`
                : `第${n}天，夜色沉下来，铺子里只剩一盏灯，掌柜守着账本发呆。`;
            fs.mkdirSync(path.join(root, book, '正文'), { recursive: true });
            fs.writeFileSync(path.join(root, book, '正文', `第${n}章-${book}-v1.md`), body);
            novel.chapters[String(n)] = {
                title: book, version: 1, latest: 1,
                files: [{ version: 1, file: `${book}/正文/第${n}章-${book}-v1.md` }],
                path: `${book}/正文/第${n}章-${book}-v1.md`,
                chars: body.length, summary: '',
            };
        }
        p.writeJson(`${book}/novel.json`, novel);

        const r = await tool('novel_project').execute({ action: 'check', book, fullscan: true }, exec);
        // 触发点确实在场（否则下面断言是空转）：
        assert.equal(r.fullscan.xray.baseline, 0, '前段零命中 → 基线 0');
        assert.ok(r.fullscan.xray.drifted.length > 0, '基线 0 + 后段命中 → up 漂移点名');
        assert.ok(r.fullscan.signatureAction.available === true, '招牌动作在场');
        // ★ 核心回归：两个 null 生成点都必须省略键，绝不填 null。
        assert.ok(r.fullscan.xray.drifted.every((d) => !('ratio' in d) || typeof d.ratio === 'number'),
            `xray.drifted[].ratio 不得为 null（基线 0 项省略键）：${JSON.stringify(r.fullscan.xray.drifted)}`);
        assert.ok(typeof r.fullscan.signatureAction.minDensity === 'number' || !('minDensity' in r.fullscan.signatureAction),
            `signatureAction.minDensity 不得为 null（无下限时省略键）：${JSON.stringify(r.fullscan.signatureAction)}`);
        // 宿主真实校验器兜底（有 symlink 就真验；缺失时退化成递归 null 扫描，仍有牙）：
        if (hasSdk) {
            const { validateJsonSchemaValue } = await import('@deepseek-ai/dsh-tools');
            const violations = validateJsonSchemaValue(tool('novel_project').output.schema, r);
            assert.deepEqual(violations, [], `check fullscan 输出违反 output.schema：${violations.join('；')}`);
        } else {
            const noNulls = (o) => Object.values(o).every((v) => (
                typeof v === 'object' && v !== null ? noNulls(v) : v !== null));
            assert.ok(noNulls(r.fullscan), `fullscan 递归不得含 null：${JSON.stringify(r.fullscan)}`);
        }
        // next 文案：基线 0 项不得渲染出「≈undefined×」
        assert.ok(!/undefined/.test(r.next), `next 文案不得出现 undefined：${r.next}`);
    } finally {
        cleanup();
    }
});

test('★ novel_polish submit + review_quotes：引文校验必须在原文读取之后（TDZ）且真拦假引文', async () => {
    const p = await bootPlugin({ config: { minChapterChars: 300, maxChapterChars: 5000 } });
    const { tool, exec, cleanup } = p;
    try {
        await tool('novel_project').execute({ action: 'init', book: '润色书', title: '润色书' }, exec);
        await tool('novel_outline').execute({ action: 'save_chapter', book: '润色书', chapter: 1, outline: OUTLINE }, exec);
        await tool('novel_outline').execute({ action: 'approve', book: '润色书', chapter: 1 }, exec);
        const original = chapterOf(400);
        await tool('novel_write_chapter').execute({
            book: '润色书', chapter: 1, title: '雨夜来客',
            content: original, summary: '来客留鞋',
        }, exec);

        // 假引文：逐字不在原文里 → 必须被 grounding 闸拦下（而不是 ReferenceError）
        await assert.rejects(
            () => tool('novel_polish').execute({
                action: 'submit', book: '润色书', chapter: 1,
                content: original + '结尾补一句。',
                review_quotes: '段1|这句引文根本不在正文里出现',
            }, exec),
            /审稿引文未通过 grounding/,
            '假引文必须被拒收——报 ReferenceError 或放行都算失败',
        );

        // 真引文（逐字取自原文）→ 校验通过，提交继续走到落提案
        const quote = original.replace(/\s+/g, '').slice(0, 12);
        const ok = await tool('novel_polish').execute({
            action: 'submit', book: '润色书', chapter: 1,
            content: original + '结尾补一句。',
            review_quotes: `段1|${quote}`,
        }, exec);
        assert.equal(ok.action, 'submit');
        assert.equal(typeof ok.id, 'string', '真引文必须放行到提案登记');
    } finally {
        cleanup();
    }
});

test('★ novel_arc query/status_at：前瞻可见性——登记在快照之后的行必须报 forwardRows（不能像「登记丢了」）', async () => {
    const p = await bootPlugin();
    const { tool, exec, cleanup } = p;
    try {
        await tool('novel_project').execute({ action: 'init', book: '前瞻书', title: '前瞻书' }, exec);
        // 未写章新书 update 不设章号上限（guard 跳过）——正好造出「快照(第1章)之后」的登记
        await tool('novel_arc').execute({ action: 'update', book: '前瞻书', chapter: 1, updates: '张三|心性|隐忍' }, exec);
        await tool('novel_arc').execute({ action: 'update', book: '前瞻书', chapter: 5, updates: '张三|心性|爆发' }, exec);
        const q = await tool('novel_arc').execute({ action: 'query', book: '前瞻书' }, exec);
        assert.equal(q.snapshotChapter, 1, 'query 快照 = 已写章号（新书为 1）');
        assert.equal(q.arcs.length, 1, '第 5 章的登记不在第 1 章快照里');
        assert.equal(q.arcs[0].chapter, 1, '可见的是第 1 章那条');
        assert.equal(q.forwardRows, 1, '快照之后的登记必须以 forwardRows 报出来');
        const s = await tool('novel_arc').execute({ action: 'status_at', book: '前瞻书', at: 5 }, exec);
        assert.equal(s.snapshotChapter, 5);
        assert.equal(s.arcs.length, 1, 'arcsAt 是「每 人物·维度 取时点最新读数」——第 1 章那条在第 5 章已被接替');
        assert.equal(s.arcs[0].value, '爆发', '第 5 章时点的读数是最新值');
        assert.equal(s.forwardRows, 0, '快照之后没有剩余登记');
        const s1 = await tool('novel_arc').execute({ action: 'status_at', book: '前瞻书', at: 1 }, exec);
        assert.equal(s1.arcs[0].value, '隐忍', '时点推演回第 1 章必须看到当时的值');
    } finally {
        cleanup();
    }
});

test('★ novel_relation query/status_at：a 与 b 必须成对给出（单边 = 费解的「实体名不能为空」）', async () => {
    const p = await bootPlugin();
    const { tool, exec, cleanup } = p;
    try {
        await tool('novel_project').execute({ action: 'init', book: '成对书', title: '成对书' }, exec);
        await assert.rejects(
            () => tool('novel_relation').execute({ action: 'query', book: '成对书', a: '甲' }, exec),
            /成对给出/,
            '只给 a 必须前置拒绝并说清怎么改',
        );
        await assert.rejects(
            () => tool('novel_relation').execute({ action: 'status_at', book: '成对书', b: '乙', at: 1 }, exec),
            /成对给出/,
            '只给 b 同样必须拒绝',
        );
        // 成对给出（即便空账本）照常可用
        const ok = await tool('novel_relation').execute({ action: 'query', book: '成对书', a: '甲', b: '乙' }, exec);
        assert.deepEqual(ok.relations, []);
    } finally {
        cleanup();
    }
});

test('★ continuity-io：relations.json 损坏必须响亮（静默 .catch(()=>[]) = 一致性维度失踪）', async () => {
    const p = await bootPlugin();
    const { tool, exec, io, cleanup } = p;
    try {
        await tool('novel_project').execute({ action: 'init', book: '损坏书', title: '损坏书' }, exec);
        await tool('novel_relation').execute({ action: 'update', book: '损坏书', chapter: 1, updates: '甲|乙|盟友|结盟' }, exec);
        // 手工改坏（机器状态 JSON 不许坏；坏了体检必须喊出来而不是当「没有关系数据」）
        await io().writeText('损坏书/账本/relations.json', '{oops', {});
        await assert.rejects(
            () => tool('novel_project').execute({ action: 'check', book: '损坏书', fullscan: true }, exec),
            /不是合法 JSON/,
            '损坏的关系账本必须让 check 响亮失败',
        );
    } finally {
        cleanup();
    }
});
