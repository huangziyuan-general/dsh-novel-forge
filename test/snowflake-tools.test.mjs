// test/snowflake-tools.test.mjs — 雪花法放大链的**工具面**回归（纯函数面在
// logline-align / scene-beats 各自的测试里）。
//
// 三条红线：
//   · init 的 synopsis 参数必须落盘——参数描述承诺了 init 支持，落盘丢失就是静默丢参数；
//   · novel_character save 的 arc 基线章号 = 本书当前已写最大章——硬编码 1 会让存量书
//     登记一条弧就触发 diagnoseArcStall 的假 no-move 债（major 债 + 每章 warning）；
//   · novel_scene save 三要素缺项提示的条件 = 本次碰过三要素 或 首次建契约——
//     存量契约缺三要素、本次没碰 → 不提示（防吵闹，注释与实现必须一致）。

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

import { bootPlugin, chapterOf } from './helpers/plugin.mjs';

let h;
before(async () => { h = await bootPlugin(); });
after(() => h.cleanup());

// ── P2-1：init 的 synopsis 不再静默丢弃 ─────────────────────────────

test('★ init 带 synopsis → novel.json 落盘；不带 → 不长出该键（零回归）', async () => {
    const rc = await h.tool('novel_project').execute(
        { action: 'init', book: '摘要书', title: '摘要书', synopsis: '主角：墨\n目标：复仇\n阻碍：旧敌' },
        h.exec,
    );
    assert.equal(rc.action, 'init');
    const meta = h.readJson('摘要书/novel.json');
    assert.equal(meta.synopsis, '主角：墨\n目标：复仇\n阻碍：旧敌',
        '★ 参数描述承诺了 init 支持 synopsis，落盘丢失 = 静默丢参数');

    await h.tool('novel_project').execute({ action: 'init', book: '无摘要书', title: '无摘要书' }, h.exec);
    assert.ok(!('synopsis' in h.readJson('无摘要书/novel.json')),
        '没传不许凭空长出 synopsis 键（defaultNovel 空串省略的旧语义）');
});

// ── P2-2：arc 基线章号 = 当前已写最大章 ──────────────────────────────

test('★ novel_character save 的 arc 基线章号取当前已写最大章，不硬编码 1', async () => {
    await h.tool('novel_project').execute({ action: 'init', book: '弧线书', title: '弧线书' }, h.exec);
    // 写两章造出现场：arcChapter 应取 2——硬编码 1 的实现这里会落 chapter:1，
    // 第 21 章起 diagnoseArcStall 就按「此后 20 章未动」落假 no-move 债。
    // 两章内容必须不同（chapterOf 同参两次 = 逐字相同 → 跨章复读门禁拒稿）。
    const altChapter = (n) => {
        const narr = (k) => `她把第${k}册账簿翻到夹着干花的那页，指尖停了停，又合上推回架上，屋外的更声正好敲过三响。`;
        const talk = '“先别声张。”他压低了声音，“等明早点完数再说。”';
        const tail = '窗纸上透进一线天光，桌角那杯茶已经凉透了，谁也没有去续。';
        const paras = [];
        let chars = tail.length;
        let i = 0;
        while (chars < n) {
            const block = i % 2 === 0 ? narr(i / 2 + 1) : talk;
            paras.push(block);
            chars += block.length;
            i += 1;
        }
        return [...paras, tail].join('\n\n');
    };
    const drafts = [chapterOf(2400), altChapter(2400)];
    for (const n of [1, 2]) {
        await h.approveOutline('弧线书', n);
        await h.tool('novel_write_chapter').execute({
            book: '弧线书', chapter: n, title: `第${n}章`, content: drafts[n - 1], summary: '初稿',
        }, h.exec);
    }
    const rc = await h.tool('novel_character').execute(
        {
            action: 'save', book: '弧线书', name: '弧线角色',
            card: '外在底色：测试用人物卡', arc: '从怯懦到无畏：觉醒后成为护城者',
        },
        h.exec,
    );
    assert.equal(rc.arc, '从怯懦到无畏：觉醒后成为护城者');
    const arcs = h.readJson('弧线书/账本/arcs.json');
    const row = arcs.find((r) => r.dimension === '角色弧');
    assert.ok(row, 'arcs.json 必须落一条 dimension=角色弧');
    assert.equal(row.character, '弧线角色');
    assert.equal(row.chapter, 2, '★ 基线章号 = 本书当前已写最大章（修复前硬编码 1）');
    assert.equal(row.value, '从怯懦到无畏：觉醒后成为护城者');
});

// ── P3.1：三要素提示条件与实现一致（注释改从代码后的钉） ──────────────

test('★ novel_scene save 三要素提示：缺项报 / 齐全不报 / 存量契约没碰不报', async () => {
    await h.tool('novel_project').execute({ action: 'init', book: '契约书', title: '契约书' }, h.exec);
    const triad = (rc) => rc.warnings.filter((w) => w.includes('三要素'));

    // 首次建该章契约（isNewContract）：缺三要素 → 报
    const first = await h.tool('novel_scene').execute(
        { action: 'save', book: '契约书', chapter: 1, scene: '开场', hidden: '' },
        h.exec,
    );
    assert.equal(triad(first).length, 1, '首次建契约缺三要素必须提示');
    assert.match(triad(first)[0], /缺 目标\/冲突\/结局/);

    // 三要素补齐 → 不再报（hidden 传空串避开 hidden 提示，只看三要素）
    const full = await h.tool('novel_scene').execute(
        {
            action: 'save', book: '契约书', chapter: 1, scene: '开场',
            goal: '拿到令牌', conflict: '守卫拦路', outcome: '令牌到手', hidden: '',
        },
        h.exec,
    );
    assert.equal(triad(full).length, 0, '三要素齐全不许报');

    // 存量契约缺三要素：首次建报；**本次没碰三要素**的后续 save 不报（防吵闹）
    const legacy = await h.tool('novel_scene').execute(
        { action: 'save', book: '契约书', chapter: 2, scene: '中场', hidden: '' },
        h.exec,
    );
    assert.equal(triad(legacy).length, 1, 'chapter 2 首次建契约仍要报');
    const again = await h.tool('novel_scene').execute(
        { action: 'save', book: '契约书', chapter: 2, scene: '中场（改）', hidden: '' },
        h.exec,
    );
    assert.equal(triad(again).length, 0,
        '★ 存量契约缺三要素、本次没碰三要素 → 不提示（实现条件 = beatsTouched || isNewContract）');

    // 本次碰了三要素但只给一项 → 报缺的那几项
    const partial = await h.tool('novel_scene').execute(
        { action: 'save', book: '契约书', chapter: 2, scene: '中场（改）', goal: '逼供', hidden: '' },
        h.exec,
    );
    assert.equal(triad(partial).length, 1);
    assert.match(triad(partial)[0], /缺 冲突\/结局/, '缺项点名要精确到没给的那两项');
});

// ── 评审圆桌 2026-12-07：approve 单章 logline advisory 必须吃 synopsis 并集 ──
// 修复前 outline-approve 只传 logline：「logline 空、摘要规范」的书在批准关口
// 锚点 <2 整层静默空转——与 check --fullscan / logline_update 的并集口径不一致。

test('★ approve 关口：logline 空 + synopsis 规范 → 细纲零落点照报（audit 留痕）', async () => {
    await h.tool('novel_project').execute(
        {
            action: 'init', book: '并集书', title: '并集书',
            synopsis: '主角：墨\n目标：复仇\n阻碍：旧敌\n代价：失去所爱\n结局：归于平静',
        },
        h.exec,
    );
    // 5 场景 × 4 拍（过声明量门禁），且与 synopsis 的锚点（复仇/旧敌/失去所爱/归于平静…）
    // 零字面交集——修复前 approve 的 loglineOutlineCheck 锚点 <2 直接不适用
    const outline = [
        '## 本章必写场景',
        '- 渡口赶路：清晨起雾、船工收缆、主角背箱登船、船离岸',
        '- 江心风急：风变向、伙计收帆、浪头打湿货物',
        '- 靠岸争客：脚夫抢生意、箱子险些摔地、给了赏钱',
        '- 客栈落脚：前台登记、付清房钱、上楼查看房间',
        '- 夜里盘点：清点行装、给刀上油、吹灯睡下',
    ].join('\n');
    await h.approveOutline('并集书', 1, outline);
    const auditRows = h.read('并集书/.novel/audit.jsonl').trim().split('\n').map((l) => JSON.parse(l));
    assert.ok(
        auditRows.some((r) => r.action === 'outline/logline_drift'),
        'synopsis 的锚点必须参与 approve 单章校验（修复前此行永不出现）',
    );
});

test('★ approve 关口：synopsis 为空 → advisory 不适用，零行为变化（零回归）', async () => {
    await h.tool('novel_project').execute({ action: 'init', book: '无立意书', title: '无立意书' }, h.exec);
    const outline = [
        '## 本章必写场景',
        '- 渡口赶路：清晨起雾、船工收缆、主角背箱登船、船离岸',
        '- 江心风急：风变向、伙计收帆、浪头打湿货物',
        '- 靠岸争客：脚夫抢生意、箱子险些摔地、给了赏钱',
        '- 客栈落脚：前台登记、付清房钱、上楼查看房间',
        '- 夜里盘点：清点行装、给刀上油、吹灯睡下',
    ].join('\n');
    await h.approveOutline('无立意书', 1, outline);
    const auditRows = h.read('无立意书/.novel/audit.jsonl').trim().split('\n').map((l) => JSON.parse(l));
    assert.ok(
        !auditRows.some((r) => r.action === 'outline/logline_drift'),
        '没有 logline 也没有 synopsis 的书不许误报',
    );
});

// ── B2（2026-12-21）：save 增量更新——已有人物可省 card 只更新 voice ──

test('B2 已有人物省 card → 增量模式，卡正文保持原样只更新 voice', async () => {
    await h.tool('novel_project').execute({ action: 'init', book: '增量书', title: '增量书' }, h.exec);
    const card = '外在底色：谨慎多疑\n隐性欲望：被认可';
    await h.tool('novel_character').execute(
        { action: 'save', book: '增量书', name: '闻岐', card, voice: '口头禅|记录在案' },
        h.exec,
    );
    // 第一次存的卡 + voice
    const c1 = await h.tool('novel_character').execute(
        { action: 'save', book: '增量书', name: '闻岐', voice: '口头禅|记录在案\n行为规则|不说没事了' },
        h.exec,
    );
    assert.equal(c1.action, 'save');
    // 卡正文应保持原样（增量模式不重写卡）
    const md = h.read('增量书/人物/闻岐.md');
    assert.equal(md.trim(), card, '省 card 的 save 不得改动卡正文');
    // voice 应已更新为两键
    const voices = h.readJson('增量书/设定/语言基因.json');
    assert.ok(voices['闻岐'], 'voice 落盘');
    assert.ok(JSON.stringify(voices['闻岐']).includes('不说没事了'));
});

test('B2 新建人物缺 card → 报错并指引增量用法', async () => {
    await h.tool('novel_project').execute({ action: 'init', book: '新建书', title: '新建书' }, h.exec);
    await assert.rejects(
        async () => h.tool('novel_character').execute(
            { action: 'save', book: '新建书', name: '新人', voice: '口头禅|哼' },
            h.exec,
        ),
        /新建必须给 card.*增量模式/s,
    );
});
