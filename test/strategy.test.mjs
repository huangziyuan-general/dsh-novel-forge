// test/strategy.test.mjs — 长线战略层回归钉。
// 蓝图完整性/覆盖判定、写章门禁（新书 block / 存量 warn / force hard 债）、
// beat 节奏债、复盘检查点、人工闸默认与批准通道。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
    normalizeBlueprint, validateBlueprint, strategyGateDecision,
    upcomingObligations, renderStrategySection, OBLIGATION_CAP, beatStats, reviewReport,
} from '../lib/strategy.js';
import { saveStrategyDraft, approveStrategy, loadStrategy } from '../lib/strategy-io.js';
import { commitChapter } from '../lib/chapter-commit.js';
import { buildBriefing } from '../lib/briefing.js';
import { pathsFor } from '../lib/store.js';
import { DEBT_CODES } from '../lib/quality-debt.js';
import { handle as projectsHandle } from '../lib/server-routes/projects.js';

const GOOD = {
    totalChapters: 60,
    ending: '主角能否在不成为新魔头的前提下终结乱世',
    volumes: [
        {
            name: '卷一·山门', from: 1, to: 30, goal: '立足山门', opponent: '执法堂',
            map: '青石镇', payoffType: '打脸立威', climax: '大比夺魁',
            protagonistFrom: '怯懦', protagonistTo: '敢担事',
        },
        {
            name: '卷二·郡城', from: 31, to: 60, goal: '郡城扬名', opponent: '郡守府',
            map: '郡城', payoffType: '以弱胜强', climax: '夜斩郡守',
            protagonistFrom: '敢担事', protagonistTo: '有担当的领袖',
        },
    ],
    arcTargets: [{ character: '主角', dimension: '心境', from: '怯懦', to: '无畏', volume: '卷二·郡城' }],
    rhythm: { climaxEvery: 5, maxFlatRun: 6 },
};

function memIo(initial = {}) {
    const files = new Map(Object.entries(initial));
    const api = {
        cwd: '/mem',
        files,
        async stat(p) {
            return files.has(p) ? { target: p, info: { type: 'file', version: String(files.get(p)).length } } : null;
        },
        async abs(p) { return `/mem/${p}`; },
        async readText(p) { return files.has(p) ? files.get(p) : null; },
        async readJson(p) {
            const t = await api.readText(p);
            return t === null ? null : JSON.parse(t);
        },
        async writeText(p, text, mode) {
            if (mode === 'create' && files.has(p)) {
                const error = new Error(`FS_NOT_OBSERVED: ${p} 已存在`);
                error.code = 'FS_NOT_OBSERVED';
                throw error;
            }
            files.set(p, text);
            return { version: String(text).length };
        },
        async writeJson(p, value) { return api.writeText(p, `${JSON.stringify(value, null, 2)}\n`); },
        async readTextWithVersion(p) {
            return files.has(p) ? { text: files.get(p), version: String(files.get(p)).length } : { text: null, version: null };
        },
        async readJsonWithVersion(p) {
            const { text, version } = await api.readTextWithVersion(p);
            return { value: text === null ? null : JSON.parse(text), version };
        },
        async writeTextAtVersion(p, text, version) {
            if (version === null || version === undefined) return api.writeText(p, text, 'create');
            if (!files.has(p) || String(files.get(p)).length !== version) {
                const error = new Error(`FS_STALE_VERSION: ${p}`);
                error.code = 'FS_STALE_VERSION';
                throw error;
            }
            files.set(p, text);
            return { version: String(text).length };
        },
        async writeJsonAtVersion(p, value, version) {
            return api.writeTextAtVersion(p, `${JSON.stringify(value, null, 2)}\n`, version);
        },
        async appendLine(p, line) { return api.writeText(p, `${files.get(p) ?? ''}${line}\n`); },
        async listNames() { return []; },
    };
    return api;
}

const TEST_CFG = {
    minChapterChars: 60, maxChapterChars: 20000, contextBudgetChars: 6000,
    scanTopK: 8, repetitionWindow: 10, strategyGate: 'warn',
};
const CHAPTER_TEXT = '雪落了一夜。测试角色把刀横在膝上，听着码头方向的橹声。那盏风灯在雾里晃，晃到第三次的时候，她站了起来。她认得那个节奏——三长两短，是义庄的暗号。\n\n她推开门，风把檐下的灯笼吹得直转。台阶上摆着一只湿透的布鞋，鞋尖朝着屋里，像是有人站在门外，把鞋脱了才进来。\n\n她没有捡那只鞋。她只是把刀换到了左手。';

test('validateBlueprint：完整蓝图通过；尾部未覆盖/卷章位断裂/弧线悬空逐项点名', () => {
    assert.equal(validateBlueprint(normalizeBlueprint(GOOD)).complete, true);
    const tail = structuredClone(GOOD);
    tail.volumes[1].to = 40;
    const tailCheck = validateBlueprint(normalizeBlueprint(tail));
    assert.equal(tailCheck.complete, false);
    assert.ok(tailCheck.problems.some((p) => p.includes('尾部 20 章没有战略覆盖')));
    const gap = structuredClone(GOOD);
    gap.volumes[1].from = 35;
    assert.ok(validateBlueprint(normalizeBlueprint(gap)).problems.some((p) => p.includes('不连续')));
    const dangling = structuredClone(GOOD);
    dangling.arcTargets[0].volume = '卷三·不存在';
    assert.ok(validateBlueprint(normalizeBlueprint(dangling)).problems.some((p) => p.includes('悬空引用')));
    assert.equal(validateBlueprint(null).complete, false);
    // 阶梯覆盖警告（不拦）
    const warn = validateBlueprint(normalizeBlueprint(GOOD), { ladders: [] });
    assert.equal(warn.complete, true);
    assert.ok(warn.warnings.some((w) => w.includes('阶梯台账为空')));
});

test('strategyGateDecision：新书 block / 存量 warn / force forced / off 放行', () => {
    const bp = normalizeBlueprint(GOOD);
    const check = validateBlueprint(bp);
    assert.equal(strategyGateDecision({ mode: 'block', writtenCount: 0, bp: null, check: validateBlueprint(null) }).action, 'block');
    assert.equal(strategyGateDecision({ mode: 'block', writtenCount: 5, bp: null, check: validateBlueprint(null) }).action, 'warn');
    assert.equal(strategyGateDecision({ mode: 'block', writtenCount: 0, bp, check }).action, 'block', '草稿未批准也拦');
    const approved = { ...bp, status: 'approved' };
    assert.equal(strategyGateDecision({ mode: 'block', writtenCount: 0, bp: approved, check }).action, 'pass');
    assert.equal(strategyGateDecision({ mode: 'block', writtenCount: 0, bp: null, check: validateBlueprint(null), force: true }).action, 'forced');
    assert.equal(strategyGateDecision({ mode: 'off', writtenCount: 0, bp: null, check: validateBlueprint(null) }).action, 'pass');
});

test('upcomingObligations：阶梯/伏笔/卷末高潮/弧线终点前瞻聚合', () => {
    const bp = normalizeBlueprint(GOOD);
    const obs = upcomingObligations(bp, 25, {
        ladders: [{ name: '力量线', rungs: [{ chapter: 28, label: '筑基', reached: null }, { chapter: 10, label: '练气', reached: 9 }] }],
        foreshadows: [{ id: 'F1', setup: '布鞋的来历', plan: 27, payoffChapter: null }],
        window: 10,
    });
    const kinds = obs.map((o) => o.kind);
    assert.ok(kinds.includes('ladder') && kinds.includes('foreshadow') && kinds.includes('volume-climax'));
    assert.ok(obs.every((o) => o.chapter >= 25 && o.chapter <= 35));
});

test('beatStats：连续平淡与距上次高潮，未申报章不打断', () => {
    const chapters = {
        1: { beat: '高潮' }, 2: { beat: '推进' }, 3: {}, 4: { beat: '过渡' }, 5: { beat: '推进' },
    };
    const stats = beatStats(chapters, 5);
    assert.equal(stats.flatRun, 3);
    assert.equal(stats.sinceClimax, 4);
});

test('蓝图保存/批准：不完整不许批准；已批准后模型覆盖被人工闸拦；复盘记录不被保存清掉', async () => {
    const book = '战略书';
    const p = pathsFor(book);
    const io = memIo({ [`${book}/novel.json`]: JSON.stringify({ title: book, chapters: {} }) });
    const bad = structuredClone(GOOD);
    bad.volumes = [];
    await saveStrategyDraft({ io, p, book, raw: bad, actor: 'agent' });
    await assert.rejects(() => approveStrategy({ io, p, book, actor: 'user' }), /不完整，不能批准/);
    await saveStrategyDraft({ io, p, book, raw: GOOD, actor: 'agent' });
    const { bp } = await approveStrategy({ io, p, book, actor: 'user' });
    assert.equal(bp.status, 'approved');
    assert.ok(io.files.get(p.strategyDoc).includes('已批准'), 'MD 副本同步渲染');
    await assert.rejects(
        () => saveStrategyDraft({ io, p, book, raw: GOOD, actor: 'agent', requireHumanProject: true }),
        /覆盖是人工动作/,
    );
    // 人通道可覆盖，覆盖后回草稿
    const { bp: draft } = await saveStrategyDraft({ io, p, book, raw: GOOD, actor: 'user', requireHumanProject: true });
    assert.equal(draft.status, 'draft');
});

test('commitChapter：新书无蓝图 strategyGate=block 拒写；存量书记 strategy-gap 债', async () => {
    const book = '战略门禁书';
    const p = pathsFor(book);
    const novel = { title: book, approvals: { outline: { 1: true } }, chapters: {}, cast: [] };
    const io = memIo({
        [`${book}/novel.json`]: JSON.stringify(novel),
        [`${book}/大纲/细纲/第1章.md`]: '# 第1章 雪夜\n\n- 码头相遇：她在雾里认出暗号。',
    });
    await assert.rejects(
        () => commitChapter({
            config: { ...TEST_CFG, strategyGate: 'block' }, io, p, book,
            novel: structuredClone(novel), n: 1, title: '雪夜', content: CHAPTER_TEXT, summary: '雪夜',
        }),
        /战略蓝图门禁未通过/,
    );
    const out = await commitChapter({
        config: { ...TEST_CFG, strategyGate: 'warn' }, io, p, book,
        novel: structuredClone(novel), n: 1, title: '雪夜', content: CHAPTER_TEXT, summary: '雪夜',
    });
    assert.ok(out.qualityDebt.items.some((d) => d.code === 'strategy-gap'), 'warn 档记 major 债');
    assert.equal(DEBT_CODES['strategy-gap'], 'major');
    assert.equal(DEBT_CODES['strategy-forced'], 'hard');
});

test('commitChapter：蓝图批准后 beat 落盘，连续平淡超限记 climax-gap', async () => {
    const book = '节奏债书';
    const p = pathsFor(book);
    const chapters = {};
    for (let k = 1; k <= 7; k += 1) chapters[String(k)] = { title: `第${k}章`, beat: '推进', latest: 1 };
    const novel = { title: book, approvals: { outline: { 8: true } }, chapters, cast: [] };
    const io = memIo({
        [`${book}/novel.json`]: JSON.stringify(novel),
        [`${book}/大纲/细纲/第8章.md`]: '# 第8章 试探\n\n- 对峙：僵持。',
    });
    await saveStrategyDraft({ io, p, book, raw: GOOD, actor: 'agent' });
    await approveStrategy({ io, p, book, actor: 'user' });
    const out = await commitChapter({
        config: { ...TEST_CFG, strategyGate: 'block' }, io, p, book,
        novel: structuredClone(novel), n: 8, title: '试探', content: CHAPTER_TEXT, summary: '试探',
        beat: '过渡',
    });
    assert.ok(out.qualityDebt.items.some((d) => d.code === 'climax-gap'), `平淡 8 章超上限 6 应记债：${JSON.stringify(out.qualityDebt.items)}`);
    const saved = JSON.parse(io.files.get(`${book}/novel.json`));
    assert.equal(saved.chapters['8'].beat, '过渡', 'beat 申报落章节索引');
});

test('buildBriefing：战略位置段含本卷目标与到期义务；无蓝图出缺失提示', async () => {
    const book = '战略简报书';
    const p = pathsFor(book);
    const novel = {
        title: book, logline: '测试', cast: [], approvals: { outline: { 25: true } },
        chapters: { 24: { title: '前章', path: `${book}/正文/第24章.md`, summary: '前章摘要', latest: 1, beat: '推进' } },
    };
    const io = memIo({
        [`${book}/novel.json`]: JSON.stringify(novel),
        [`${book}/大纲/细纲/第25章.md`]: '# 第25章\n\n## 本章必写场景\n- 对峙：僵持',
        [`${book}/正文/第24章.md`]: '前章正文。',
        [p.ladders]: JSON.stringify([{ name: '力量线', rungs: [{ chapter: 28, label: '筑基', reached: null }] }]),
    });
    const briefMissing = await buildBriefing({ config: TEST_CFG, io, book, novel, n: 25, p });
    assert.ok(briefMissing.rendered.includes('还没有战略蓝图'));
    await saveStrategyDraft({ io, p, book, raw: GOOD, actor: 'agent' });
    await approveStrategy({ io, p, book, actor: 'user' });
    const brief = await buildBriefing({ config: TEST_CFG, io, book, novel, n: 25, p });
    assert.ok(brief.rendered.includes('战略位置'), '战略段在简报里');
    assert.ok(brief.rendered.includes('立足山门'), '本卷目标进简报');
    assert.ok(brief.rendered.includes('筑基'), '到期义务进简报');
});

test('reviewReport：计划 vs 实际对账行齐全', () => {
    const bp = { ...normalizeBlueprint(GOOD), status: 'approved' };
    const novel = { chapters: { 1: { beat: '高潮' }, 2: { beat: '推进' }, 31: { beat: '推进' } } };
    const report = reviewReport(bp, {
        novel,
        ladders: [{ name: '力量线', rungs: [{ chapter: 10, label: '练气', reached: null }] }],
        foreshadows: [{ id: 'F1', setup: '布鞋', plan: 20, payoffChapter: null }],
    });
    assert.equal(report.maxWritten, 31);
    assert.ok(report.lines.some((l) => l.includes('逾期未达 1 级')));
    assert.ok(report.lines.some((l) => l.includes('超计划回收章 1 条')));
    assert.ok(report.lines.some((l) => l.includes('节奏申报')));
});

test('blueprintSkeleton：卷头抽取/开区间封顶/同 from 后写覆盖/弧线骨架/不编造战略字段', async () => {
    const { blueprintSkeleton } = await import('../lib/strategy.js');
    const outline = [
        '# 全书大纲', '',
        '## 第一卷《山门》（1-30章）', '旧规划。', '',
        '## 第一卷《山门》第 1–25 章', '修订后规划（同 from 后写覆盖）。', '',
        '## 第二卷《郡城》第 26 章起', '开区间。',
    ].join('\n');
    const { blueprint, sources, notes } = blueprintSkeleton({
        bookOutline: outline,
        novel: { chapters: { 40: {}, 41: {} } },
        arcs: [
            { character: '主角', dimension: '心境', value: '怯懦', chapter: 3 },
            { character: '主角', dimension: '心境', value: '动摇', chapter: 20 },
        ],
    });
    assert.equal(blueprint.volumes.length, 2, '同 from 卷头只留后写的');
    assert.deepEqual([blueprint.volumes[0].from, blueprint.volumes[0].to], [1, 25]);
    assert.deepEqual([blueprint.volumes[1].from, blueprint.volumes[1].to], [26, 41], '开区间按已写章数封顶');
    assert.equal(blueprint.totalChapters, 41);
    assert.equal(blueprint.volumes[0].goal, '', '战略字段留空不编造');
    assert.equal(blueprint.ending, '');
    assert.equal(blueprint.arcTargets.length, 1);
    assert.equal(blueprint.arcTargets[0].from, '怯懦', '弧线 from 取最早登记值');
    assert.equal(blueprint.arcTargets[0].to, '', '弧线终点留空待决策');
    assert.ok(sources.length >= 2 && notes.some((n) => n.includes('开区间')));
    const check = validateBlueprint(normalizeBlueprint(blueprint));
    assert.equal(check.complete, false, '骨架不完整，缺口逐项点名');
    assert.ok(check.problems.some((p) => p.includes('ending')));
});

test('backfillStrategy：存草稿且已有蓝图拒绝覆盖', async () => {
    const { backfillStrategy } = await import('../lib/strategy-io.js');
    const book = '旧书骨架';
    const p = pathsFor(book);
    const novel = { title: book, chapters: { 10: {} } };
    const io = memIo({
        [`${book}/novel.json`]: JSON.stringify(novel),
        [p.bookOutline]: '## 第一卷《山门》（1-30章）\n规划。',
    });
    const { bp, check } = await backfillStrategy({ io, p, book, novel, actor: 'user' });
    assert.equal(bp.status, 'draft');
    assert.equal(bp.volumes.length, 1);
    assert.equal(check.complete, false);
    await assert.rejects(() => backfillStrategy({ io, p, book, novel, actor: 'user' }), /已存在，骨架生成不覆盖/);
});

test('回退归档后：战略层只认现行线（复盘/节奏/骨架不被旧线章污染）', async () => {
    const { liveChaptersOf, progressOf } = await import('../lib/rollback-tx.js');
    const { blueprintSkeleton } = await import('../lib/strategy.js');
    const bp = { ...normalizeBlueprint(GOOD), status: 'approved' };
    const novel = {
        chapters: {
            1: { beat: '高潮' }, 2: { beat: '推进' }, 3: { beat: '推进' }, 4: { beat: '推进' },
            5: { beat: '推进' }, 6: { beat: '推进' },
        },
        archivedChapters: [5, 6],
    };
    assert.equal(progressOf(novel), 4);
    const report = reviewReport(bp, { novel });
    assert.equal(report.maxWritten, 4, '复盘进度止于现行线');
    assert.equal(report.stats.beatDeclared, 4, '归档旧线章不进节奏统计');
    assert.equal(beatStats(liveChaptersOf(novel), 4).declared, 4);
    const sk = blueprintSkeleton({
        bookOutline: '## 第一卷 第1-8章\n规划。\n\n## 第二卷《郡城》第 26 章起\n开区间。',
        novel: { chapters: { 1: {}, 2: {}, 3: {}, 4: {}, 5: {}, 6: {} }, archivedChapters: [5, 6] },
    });
    assert.equal(sk.blueprint.volumes[0].name, '第一卷', '范围去掉后不残留悬空「第」');
    assert.deepEqual([sk.blueprint.volumes[1].from, sk.blueprint.volumes[1].to], [26, 26]);
    assert.ok(sk.notes.some((n) => n.includes('起章第 26 章已超过已写进度（第 4 章）')), '封顶说明与实际一致');
});

test('commitChapter：回退归档后无现行章 → 战略门禁 block 仍拦新书', async () => {
    const book = '战略回退门禁书';
    const p = pathsFor(book);
    const novel = {
        title: book, approvals: { outline: { 1: true } },
        chapters: { 1: { title: '旧线章', latest: 1, beat: '推进' } },
        archivedChapters: [1], cast: [],
    };
    const io = memIo({
        [`${book}/novel.json`]: JSON.stringify(novel),
        [`${book}/大纲/细纲/第1章.md`]: '# 第1章 雪夜\n\n- 码头相遇：她在雾里认出暗号。',
    });
    await assert.rejects(
        () => commitChapter({
            config: { ...TEST_CFG, strategyGate: 'block' }, io, p, book,
            novel: structuredClone(novel), n: 1, title: '雪夜', content: CHAPTER_TEXT, summary: '雪夜',
        }),
        /战略蓝图门禁未通过/,
    );
});

test('strategy-templates：平台节奏覆盖题材、节点与建议卷表', async () => {
    const { resolveStrategyTemplate, suggestVolumeSplit } = await import('../lib/strategy-templates.js');
    const t = resolveStrategyTemplate({ genre: '玄幻', platform: 'fanqie' });
    assert.equal(t.genre, 'xuanhuan');
    assert.deepEqual(t.rhythm, { climaxEvery: 2, maxFlatRun: 3 }, '番茄节奏覆盖玄幻档');
    assert.equal(t.rhythmSource, 'platform');
    assert.ok(t.milestones.length >= 3 && t.payoffTypes.includes('境界突破'));
    const noPlatform = resolveStrategyTemplate({ genre: '悬疑', platform: '不存在' });
    assert.equal(noPlatform.platform, '');
    assert.deepEqual(noPlatform.rhythm, { climaxEvery: 3, maxFlatRun: 4 }, '无平台用题材档');
    const vols = suggestVolumeSplit(800, resolveStrategyTemplate({ genre: '玄幻' }));
    assert.equal(vols[0].from, 1);
    assert.equal(vols.at(-1).to, 800);
    for (let i = 1; i < vols.length; i += 1) assert.equal(vols[i].from, vols[i - 1].to + 1, '卷表连续覆盖');
});

test('蓝图 milestones：归一排序、到期义务、超总章数警告、模板偏离警告', () => {
    const bp = normalizeBlueprint({
        ...GOOD,
        milestones: [{ chapter: 50, label: '推荐节点' }, { chapter: 3, label: '黄金三章' }, { chapter: 9999, label: '超界' }],
        rhythm: { climaxEvery: 9, maxFlatRun: 12 },
    });
    assert.deepEqual(bp.milestones.map((m) => m.chapter), [3, 50, 9999]);
    const obs = upcomingObligations(bp, 45, { window: 10 });
    assert.ok(obs.some((o) => o.kind === 'milestone' && o.chapter === 50));
    // 模板节点进简报义务位时带「经验值·」前缀：它是启发式，不是平台硬规则。
    const tpl = normalizeBlueprint({
        ...bp, milestones: [{ chapter: 50, label: '推荐节点', source: 'template' }],
    });
    const obs2 = upcomingObligations(tpl, 45, { window: 10 });
    const mrow = obs2.find((o) => o.kind === 'milestone');
    assert.ok(mrow.label.startsWith('经验值·'), `模板节点义务要标经验值：${mrow?.label}`);
    const own = normalizeBlueprint({
        ...bp, milestones: [{ chapter: 50, label: '我定的节点' }],
    });
    const obs3 = upcomingObligations(own, 45, { window: 10 });
    assert.ok(!obs3.find((o) => o.kind === 'milestone').label.startsWith('经验值·'),
        '作者自己定的节点不加经验值前缀');
    const check = validateBlueprint(bp, {
        template: { genreLabel: '玄幻', platformLabel: '番茄', rhythm: { climaxEvery: 2, maxFlatRun: 3 }, volumeChapters: [60, 100] },
    });
    assert.ok(check.warnings.some((w) => w.includes('超出预计总章数')));
    assert.ok(check.warnings.some((w) => w.includes('明显宽于')));
    assert.equal(check.complete, true, '模板偏离只是警告，不拦批准');
});

test('backfill 套模板：节奏与平台节点进骨架', async () => {
    const { backfillStrategy } = await import('../lib/strategy-io.js');
    const book = '模板旧书';
    const p = pathsFor(book);
    const novel = { title: book, genre: '玄幻', platform: 'fanqie', chapters: { 10: {} } };
    const io = memIo({
        [`${book}/novel.json`]: JSON.stringify(novel),
        [p.bookOutline]: '## 第一卷《山门》（1-30章）\n规划。',
    });
    const { bp, sources } = await backfillStrategy({ io, p, book, novel, actor: 'user' });
    // 模板套用的数值带 source='template'：作者在蓝图里分得清「模板默认」与自己定的值
    // （不变量 9：模板数值必须标注启发式、非平台官方规则——标记落在数据面）。
    assert.deepEqual(bp.rhythm, { climaxEvery: 2, maxFlatRun: 3, source: 'template' });
    assert.ok(bp.milestones.length >= 3);
    assert.ok(bp.milestones.every((m) => m.source === 'template'), '平台节点也要带来源标记');
    assert.ok(sources.some((x) => x.includes('模板')));
});

test('到期义务超上限：聚合不截断，简报列前 N 条并给「另有 N 项」尾注', () => {
    const bp = normalizeBlueprint(GOOD);
    // 窗口内塞 13 条阶梯级（卷末高潮与弧线终点也会入窗，总数必然 > OBLIGATION_CAP）
    const rungs = Array.from({ length: 13 }, (_, i) => ({ chapter: 25 + (i % 3), label: `级${i}`, reached: null }));
    const ladders = [{ name: '力量线', rungs }];
    const all = upcomingObligations(bp, 25, { ladders, window: 10 });
    assert.ok(all.length > OBLIGATION_CAP, `夹具要超上限，实际 ${all.length}`);
    assert.equal(all.length, upcomingObligations(bp, 25, { ladders, window: 10 }).length, '聚合层可重入');
    const text = renderStrategySection(bp, 25, { ladders, window: 10 });
    assert.ok(text.includes(`另有 ${all.length - OBLIGATION_CAP} 项`),
        `截断必须可见（被挤掉的义务不能静默消失）：${text}`);
    // 反例：不超上限就不许出现尾注（尾注滥发等于噪声）
    const few = renderStrategySection(bp, 25, { ladders: [], window: 10 });
    assert.ok(!few.includes('另有'), `不超上限不给尾注：${few}`);
});

// REST 人通道与模型面同口径（评审发现 1）：面板详情/人工批准不传 template 的话，
// 同一蓝图两面的 warnings 不同——requireHumanProject 开着时面板是唯一批准通道。
const restApi = async (io, novelJson) => ({
    trusted: () => true,
    fail: (res, status, code, message) => { res.got = { status, code, message }; },
    failError: (res, error) => { res.got = { status: 500, message: error.message }; },
    writeJson: (res, status, payload) => { res.got = { status, payload }; },
    parseQuery: (u) => new URLSearchParams(String(u).split('?')[1] ?? ''),
    safeDecode: (s) => decodeURIComponent(s),
    validBookId: () => true,
    requestSession: () => '',
    store: { ...await import('../lib/store.js') },
    config: { minChapterChars: 2000, maxChapterChars: 4000 },
    locateBook: async () => ({ root: '/ws', fsio: io, text: novelJson }),
});

test('REST 详情与人工批准带模板偏离警告（与模型面同口径）', async () => {
    const book = '口径书';
    const p = pathsFor(book);
    // GOOD 的 maxFlatRun=6 宽于番茄模板（3，+2 阈值 5）但不宽于玄幻题材档（5，阈值 7）——
    // 平台一设就该有警告、不设就该没有，正反例都在这一份夹具里。
    const files = {
        [`${book}/novel.json`]: JSON.stringify({ id: 'nb_t', title: book, platform: 'fanqie', chapters: {} }),
        [p.strategy]: JSON.stringify(normalizeBlueprint(GOOD)),
    };
    const io = memIo(files);
    const api = await restApi(io, files[`${book}/novel.json`]);

    // 正例：平台在场 → 详情与批准的 warnings 都要含模板偏离
    const detailRes = {};
    await projectsHandle({ method: 'GET', url: `/projects/${book}`, headers: {} }, detailRes, ['projects', book], api);
    const warnings = detailRes.got?.payload?.value?.strategyView?.warnings ?? [];
    assert.ok(warnings.some((w) => w.includes('明显宽于')),
        `面板详情必须带模板偏离警告（模型面有、REST 没有就是两套口径）：${JSON.stringify(warnings)}`);

    const approveRes = {};
    await projectsHandle({ method: 'POST', url: `/projects/${book}/strategy/approve`, headers: {} }, approveRes, ['projects', book, 'strategy', 'approve'], api);
    assert.equal(approveRes.got?.status, 200, approveRes.got?.message ?? '');
    assert.ok((approveRes.got?.payload?.value?.warnings ?? []).some((w) => w.includes('明显宽于')),
        '人工批准回执同样要带模板偏离警告');
    assert.equal(approveRes.got?.payload?.value?.status, 'approved');

    // 反例：没有平台就没有平台档偏离（玄幻题材档 6 不超阈值 7）→ 不许凭空冒警告
    const plainFiles = {
        [`${book}/novel.json`]: JSON.stringify({ id: 'nb_t', title: book, chapters: {} }),
        [p.strategy]: JSON.stringify(normalizeBlueprint(GOOD)),
    };
    const plainRes = {};
    await projectsHandle({ method: 'GET', url: `/projects/${book}`, headers: {} }, plainRes, ['projects', book], await restApi(memIo(plainFiles), plainFiles[`${book}/novel.json`]));
    const plainWarnings = plainRes.got?.payload?.value?.strategyView?.warnings ?? [];
    assert.ok(!plainWarnings.some((w) => w.includes('明显宽于')),
        `无平台不该有平台偏离警告：${JSON.stringify(plainWarnings)}`);
});
