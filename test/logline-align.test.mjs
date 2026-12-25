// test/logline-align.test.mjs — logline 放大校验（纯函数面，advisory）。
//
// 三条红线：
//   · 抽锚点：目标/阻碍动词族与人名粗粒度识别，停用词剔除；
//   · 单章校验保守：锚点 < 2 不适用；命中任一即算在轨；零落点才报；
//   · 全书覆盖：只报零落点的章，不改变任何门禁状态。

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseLogline, loglineAnchors, loglineOutlineCheck, loglineCoverage, loglineUpdateReaction, loglineParseReliable, renderLoglineNote } from '../lib/logline-align.js';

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
    // B6 后空 logline 走「解析残缺」守卫，note 从「太短」改为改写建议
    assert.match(c.note, /太短|结构化/);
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

// ---- B6（2026-12-21）：散文残缺解析守卫 ----
// 合成误报样本（仿真实残缺形态）：主角/目标正则双空，唯一解析出的段是阻碍
// （阻碍词族首命中高频字「被」），锚点全是这段的滑窗垃圾，细纲零命中必然误报。
// 守卫：散文残缺 → applicable=false，不报。
const PROSE = '一场体检，她发现自己才是那个被拦住的人，全家却把药留给了抱来的姐姐。她笑着签了离家书——三年后，求她回来的人排到了门外。';

test('B6 散文残缺（主角/目标双空）→ 单章校验不适用', () => {
    const p = parseLogline(PROSE);
    assert.equal(p.reliable, false, '散文残缺应标记 unreliable');
    const r = loglineOutlineCheck({ logline: PROSE, outline: '本章写术前谈话与三个条件，全程不提姐姐。' });
    assert.equal(r.applicable, false, '残缺解析不支撑零落点判据');
    assert.equal(r.message, '');
});

test('B6 散文残缺 → 全书覆盖/更新反应跳过并给改写建议', () => {
    const c = loglineCoverage({ logline: PROSE, outlines: { '1': '任意', '2': '任意' } });
    assert.equal(c.applicable, false);
    assert.match(c.note, /结构化/);
    const u = loglineUpdateReaction({ logline: PROSE, outlines: { '1': '任意' } });
    assert.deepEqual(u.drifted, []);
    assert.match(u.note, /结构化/);
});

test('B6 散文残缺 logline + 可靠 synopsis → synopsis 救回，恢复校验', () => {
    const syn = '主角：阿禾\n目标：查清旧账，拿回祖屋\n阻碍：族里把祖屋留给了堂兄';
    const r = loglineOutlineCheck({ logline: PROSE, synopsis: syn, outline: '天气很好，众人喝茶。' });
    assert.equal(r.applicable, true, 'synopsis 可靠时应恢复校验');
    assert.equal(r.ok, false);
});

test('B6 散文完整形态零命中 → 仍然要报（不劣化）', () => {
    const r = loglineOutlineCheck({ logline: LOG, outline: '## 本章必写场景\n- 天气很好，众人喝茶。' });
    assert.equal(r.applicable, true);
    assert.equal(r.ok, false);
    assert.match(r.message, /零字面落点/);
    assert.ok(!r.message.includes('「—」'), '占位符不再用 em-dash（正文破折号不算）');
});

test('B6 不可信 logline 的垃圾锚点不并入可信 synopsis 锚点', () => {
    const syn = '主角：阿禾\n目标：查清旧账，拿回祖屋\n阻碍：族里把祖屋留给了堂兄';
    const anchors = loglineAnchors(PROSE, syn);
    assert.ok(!anchors.includes('被拦') && !anchors.includes('拦住') && !anchors.includes('的人'), '残缺 logline 的滑窗垃圾不得进并集');
    // 旧漏洞复现：细纲只含 logline 阻碍段滑窗里的词，synopsis 锚点全不在 → 不得判 ok
    const r = loglineOutlineCheck({ logline: PROSE, synopsis: syn, outline: '他被人拦了，那些被拦住的人跪下道谢。' });
    assert.equal(r.applicable, true);
    assert.equal(r.ok, false, 'synopsis 锚点零命中时不能被 logline 垃圾锚点救成 ok');
    const only = loglineAnchors(PROSE, '');
    assert.deepEqual(only, [], '唯一来源不可信时并集为空');
});

test('B6 KV 只写阻碍（缺主角/目标）→ 视为残缺，不适用', () => {
    assert.equal(parseLogline('阻碍：有人一直在追杀他').reliable, false);
    assert.equal(parseLogline('主角：阿禾\n目标：查清旧账').reliable, true);
    const r = loglineOutlineCheck({ logline: '阻碍：有人一直在追杀他', outline: '天气很好，众人喝茶。' });
    assert.equal(r.applicable, false);
    assert.equal(loglineParseReliable('阻碍：有人一直在追杀他', ''), false);
});

test('B6 KV 形态可靠 → 不受守卫影响', () => {
    const kv = '主角：落魄书生\n目标：寻找凶手\n阻碍：朝廷通缉';
    const r = loglineOutlineCheck({ logline: kv, outline: '天气很好，众人喝茶。' });
    assert.equal(r.applicable, true);
    assert.equal(r.ok, false, 'KV 结构化输入零命中仍要报');
});
