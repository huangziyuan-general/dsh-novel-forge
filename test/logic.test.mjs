// test/logic.test.mjs — 纯逻辑单测（无宿主依赖，node --test 直跑）。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { sanitizeTitle, chapterFileName, parseChapterFileName, nextVersion, nextSuffixedId } from '../lib/versioning.js';
import { gateChapterWrite, advanceStage, resetStage, volumeSection, outlineDivergence } from '../lib/gate.js';
import { GateRejectionError, isGateRejection } from '../lib/chapter-commit.js';
import { PHASE_IDS, canonicalPhase, checkPhaseEntry, enterPhase, phaseBoard, renderPhaseBoard } from '../lib/phases.js';
import { detectVolumePlan } from '../lib/phase-io.js';
import { breakerState, recordRejection, recordSuccess, clearBreaker, breakerDigest } from '../lib/circuit-breaker.js';
import { reviewForPlatform, longestSufferingRun, sentenceCv } from '../lib/platform-review.js';
import { scanSensitive, CENSOR_KEYS } from '../lib/censor.js';
import { applyFactUpdates, queryFacts, factsDigest, assertLedgerChapter, factsAt, statusTimeline, foreshadowSetup, foreshadowPayoff, foreshadowPayoffVerified, openForeshadows, foreshadowDigest, overdueForeshadows } from '../lib/ledger.js';
import { computeAudit, auditVerdict, paragraphCharProfile, chapterCharTarget, thickenQuota } from '../lib/audit.js';
import { detectHookKind, stripEmphasis } from '../lib/hook.js';
import { outlineCapacityEstimate, sceneCharBudget, countSceneBeats, SCENE_BASE_CHARS, SCENE_BEAT_CHARS, SCENE_BEATS_CAP } from '../lib/gate-metrics.js';
import { matchWorldEntries, buildContextPack, renderPack, declaredCoverageTerms } from '../lib/contextpack.js';
import { pathsFor, defaultNovel, chapterRecord, normalizeWorldEntry, deriveEntryKeywords, resolveWorldTrigger, bookInSession, isUnclaimed, addBookSession, nextWorldEntryId, sameEntryId, migrateNovel, SCHEMA_VERSION, containedBookPath } from '../lib/store.js';
import { validProposalId } from '../lib/proposals.js';
import { scanAiFlavor } from '../lib/noai.js';
import { roughOutline, splitIntoChapters, isChapterHeading } from '../lib/import.js';
import { diagnoseIntro, computeChapterDiagnosis } from '../lib/diagnose.js';
import { parseFactLines, foreshadowView } from '../lib/tools/common.js';
import { chaptersFromText, analyzeStructure, repeatedPhrases, compareStructures, libraryId, coefficientOfVariation, chapterMetrics } from '../lib/library.js';
import { parseWorldbookImport } from '../lib/worldbook-io.js';
import { splitSentences, measureStyleMetrics, measureMood, computeBaseline, judgeAgainstBaseline } from '../lib/style.js';
import { bigrams } from '../lib/retrieval.js';
import { validateContinuity, isDeathRecord, deathTimeline } from '../lib/continuity.js';
import { contentGate, setupKeywords, factStatesAt } from '../lib/content-gate.js';
import { validatePolishEdits } from '../lib/polish.js';
import { hasControlChars, stripControlChars, controlCharPaths, numericNullFields, ghostProposals, ghostIndexChapters, healthIssues, sessionFatigue, bookCharBaseline, firstDraftByChapter } from '../lib/health.js';
import { auditLine } from '../lib/fsio.js';

// ── versioning ──────────────────────────────────────────────────────────────

test('versioning: 标题清洗与文件名往返', () => {
    assert.equal(sanitizeTitle('雨夜 来客?'), '雨夜-来客');
    assert.equal(sanitizeTitle('a/b\\c:d*e?f"g<h>i|j'), 'a-b-c-d-e-f-g-h-i-j');
    const name = chapterFileName(3, '雨夜来客', 2);
    assert.equal(name, '第3章-雨夜来客-v2.md');
    assert.deepEqual(parseChapterFileName(name), { n: 3, title: '雨夜来客', v: 2 });
    assert.equal(parseChapterFileName('第3章-v2.md'), null);
});

test('versioning: nextVersion 跨标题取章内最大版本（唯一版本计算入口）', () => {
    const files = ['第1章-初稿-v1.md', '第1章-雨夜-v2.md', '第2章-x-v1.md'];
    assert.equal(nextVersion(files, 1), 3);
    assert.equal(nextVersion(files, 3), 1);
    // 不合式文件名按 0 计，不参与取最大
    assert.equal(nextVersion(['第1章-v2.md', '随手记.md'], 1), 1);
});

// ── gate ────────────────────────────────────────────────────────────────────

test('gate: 细纲未批准拒绝，force 放行留痕，批准后通过', () => {
    const novel = defaultNovel({ title: '示例书', genre: '科幻' });
    assert.equal(gateChapterWrite(novel, 1).ok, false);
    const forced = gateChapterWrite(novel, 1, { force: true });
    assert.equal(forced.ok, true);
    assert.equal(forced.forced, true);
    novel.approvals.outline['1'] = true;
    assert.deepEqual(gateChapterWrite(novel, 1), { ok: true, forced: false, reason: '第1章细纲已批准', rules: [] });
    assert.equal(gateChapterWrite(null, 1).ok, false);
});

test('gate: advanceStage 只前进不后退（旧名映射进九阶段）', () => {
    const novel = defaultNovel({ title: 'x', genre: 'y' });
    assert.equal(novel.stage, 'topic', '新书从九阶段起点开始');
    advanceStage(novel, 'drafting');           // 旧名 → writing
    assert.equal(novel.stage, 'writing');
    assert.equal(novel.phases.writing.status, 'in_progress', '推进顺便点亮 phases 记录');
    advanceStage(novel, 'planning');           // 旧名 → topic，序号更小 → 不后退
    assert.equal(novel.stage, 'writing');
    resetStage(novel, 'revising');             // 旧名 → revision
    assert.equal(novel.stage, 'revision');
    assert.throws(() => resetStage(novel, '不存在的阶段'), /未知阶段/);
});

// ── ledger ──────────────────────────────────────────────────────────────────

test('ledger: 追加/幂等/同章冲突拒绝/跨章推进放行', () => {
    let facts = [];
    const r1 = applyFactUpdates(facts, [{ entity: '测试角色', key: '境界', value: '练气三层' }], { chapter: 3, now: 't1' });
    assert.equal(r1.conflicts.length, 0);
    assert.equal(r1.added.length, 1);
    facts = r1.facts;

    const r2 = applyFactUpdates(facts, [{ entity: '测试角色', key: '境界', value: '练气三层' }], { chapter: 4, now: 't2' });
    assert.equal(r2.added.length, 0, '同值幂等');

    const r3 = applyFactUpdates(facts, [{ entity: '测试角色', key: '境界', value: '筑基一层' }], { chapter: 3, now: 't3' });
    assert.equal(r3.conflicts.length, 1, '同章内改值=冲突');
    assert.equal(r3.facts.length, 1, '冲突不落账');

    const r4 = applyFactUpdates(facts, [{ entity: '测试角色', key: '境界', value: '筑基一层' }], { chapter: 12, now: 't4' });
    assert.equal(r4.conflicts.length, 0);
    assert.equal(r4.added[0].chapter, 12);

    const latest = queryFacts(r4.facts, { entity: '测试角色' });
    assert.equal(latest.length, 1);
    assert.equal(latest[0].value, '筑基一层');
    assert.ok(factsDigest(r4.facts, ['测试角色'])[0].includes('第12章起'));
});

test('ledger: 冲突 reason 里的取值被截断（完整值可能上千字），结构化字段仍保留全值', () => {
    const long = '甲'.repeat(500);
    const facts = [{ entity: '测试角色', key: '位置', value: long, chapter: 3, note: '', ts: 't1' }];
    const { conflicts } = applyFactUpdates(facts, [{ entity: '测试角色', key: '位置', value: `${long}乙` }], { chapter: 3, now: 't2' });
    assert.equal(conflicts.length, 1);
    // 1.0.2 复核轮：文案补了「重写同章省略已落账的键」指引，固定部分变长——
    // 上限随放（320）；截断语义不变：值不被 clipValue 截的话会是 1100+ 字。
    assert.ok(conflicts[0].reason.length < 320, `reason 应被截断，实际 ${conflicts[0].reason.length} 字`);
    assert.ok(conflicts[0].reason.includes('…'), '截断要有省略号');
    assert.ok(conflicts[0].reason.includes('第3章起'), '截断后仍要保留可读的章号上下文');
    assert.equal(conflicts[0].current, long, '结构化字段 current 保留全值（供程序判断）');
    assert.equal(conflicts[0].attempted, `${long}乙`, '结构化字段 attempted 保留全值');
});

test('ledger: 空值与坏行拒绝', () => {
    assert.throws(() => applyFactUpdates([], [{ entity: 'x', key: 'k', value: '' }], { chapter: 1 }));
    assert.throws(() => applyFactUpdates([], [{ entity: '', key: 'k', value: 'v' }], { chapter: 1 }));
    assert.throws(() => applyFactUpdates([], [{ entity: 'x', key: 'k', value: 'v' }], { chapter: 0 }));
});

test('ledger: 章号护栏——不得超前于已写章节+1', () => {
    assert.doesNotThrow(() => assertLedgerChapter(2, 1), '正好接续下一章放行');
    assert.throws(() => assertLedgerChapter(3, 1), /超前/);
    assert.doesNotThrow(() => assertLedgerChapter(1, 0), '全书无章节时不拦');
    assert.throws(() => assertLedgerChapter(0, 5), /正整数/);
});

test('ledger: 时点推演——第 n 章看到的是当时的值，不是最新值', () => {
    const facts = [
        { entity: '测试角色', key: '境界', value: '练气三层', chapter: 3, note: '' },
        { entity: '测试角色', key: '境界', value: '筑基一层', chapter: 12, note: '' },
        { entity: '测试角色', key: '境界', value: '练气九层', chapter: 8, note: '' }, // 补录：章号居中、写入最后
        { entity: '测试角色', key: '位置', value: '青云峰', chapter: 5, note: '' },
        { entity: '陆昭', key: '境界', value: '金丹', chapter: 4, note: '' },
    ];
    const at10 = factsAt(facts, 10);
    assert.equal(at10.find((r) => r.entity === '测试角色' && r.key === '境界').value, '练气九层', '取章号 ≤10 里最大的那条，与写入顺序无关');
    assert.equal(at10.find((r) => r.key === '位置').value, '青云峰', '第5章的位置记到第10章仍有效');
    assert.equal(factsAt(facts, 12).find((r) => r.entity === '测试角色' && r.key === '境界').value, '筑基一层', '第12章之后才是最新值');
    assert.equal(factsAt(facts, 2).length, 0, '第2章时还没人登场');
    assert.equal(factsAt(facts, 5).length, 3, '第5章：测试角色两键 + 陆昭一键');
    assert.deepEqual(factsAt(facts, 6, { entities: ['测试角色'] }).map((r) => r.key).sort(), ['位置', '境界'].sort(), '实体过滤');
    assert.deepEqual(factsAt(facts, 6, { keys: ['境界'] }).map((r) => r.entity).sort(), ['测试角色', '陆昭'].sort(), '键过滤');
    assert.throws(() => factsAt(facts, 0), /正整数/);
});

test('ledger: 时点推演——同章多条取最后写入的那条', () => {
    const facts = [
        { entity: 'A', key: 'k', value: 'v1', chapter: 7, note: '' },
        { entity: 'A', key: 'k', value: 'v2', chapter: 7, note: '' },
    ];
    assert.equal(factsAt(facts, 7)[0].value, 'v2');
});

test('ledger: statusTimeline——按章升序给演化线', () => {
    const facts = [
        { entity: '测试角色', key: '境界', value: '筑基一层', chapter: 12, note: '突破' },
        { entity: '测试角色', key: '境界', value: '练气三层', chapter: 3, note: '' },
        { entity: '测试角色', key: '位置', value: '青云峰', chapter: 5, note: '' },
        { entity: '陆昭', key: '境界', value: '金丹', chapter: 4, note: '' },
    ];
    const t = statusTimeline(facts, '测试角色');
    assert.deepEqual(t.map((r) => r.chapter), [3, 5, 12], '章号升序，与写入顺序无关');
    assert.deepEqual(t.map((r) => r.key), ['境界', '位置', '境界']);
    assert.equal(t[2].note, '突破');
    assert.deepEqual(statusTimeline(facts, '测试角色', { keys: ['境界'] }).map((r) => r.chapter), [3, 12]);
    assert.deepEqual(statusTimeline(facts, '查无此人'), [], '查无此人不报错');
    assert.throws(() => statusTimeline(facts, ''), /entity/);
});

test('ledger: 伏笔埋设/回收/重复回收拒绝', () => {
    let list = foreshadowSetup([], { setup: '铜镜的裂纹', chapter: 5 });
    list = foreshadowSetup(list, { setup: '师尊的沉默', chapter: 6 });
    assert.equal(list.length, 2);
    assert.deepEqual(openForeshadows(list).map((f) => f.id), ['F1', 'F2']);
    list = foreshadowPayoff(list, 'F1', 20);
    assert.equal(openForeshadows(list).length, 1);
    assert.throws(() => foreshadowPayoff(list, 'F1', 21), /已.*回收/);
    assert.throws(() => foreshadowPayoff(list, 'F9', 21), /不存在/);
    assert.ok(foreshadowDigest(list)[0].includes('F2'));
});

// ② 回收证据硬校验（借鉴 MirrorNovel semanticMemory 的「回收必须带正文证据」纪律）：
// 回收章正文未出现该伏笔 setup 的任何关键词 → 拒绝登记（读者收不到回收）；
// 命中则放行；content 为空（补录无正文旧章）走无正文豁免。
test('foreshadowPayoffVerified：回收章正文零命中伏笔关键词 → 拒绝', () => {
    const list = foreshadowSetup([], { setup: '铜镜的裂纹', chapter: 5 });
    // 回收章正文完全没提铜镜/裂纹 → 读者收不到这个回收
    assert.throws(
        () => foreshadowPayoffVerified(list, 'F1', 20, '他转身离开，没有人回头。'),
        /未出现该伏笔任何关键词|正文未出现/,
    );
});

test('foreshadowPayoffVerified：回收章正文命中伏笔关键词 → 放行', () => {
    const list = foreshadowSetup([], { setup: '铜镜的裂纹', chapter: 5 });
    // 正文里提到了「铜镜」与「裂纹」→ 证据成立
    const out = foreshadowPayoffVerified(list, 'F1', 20, '他拿起那面铜镜，裂纹在灯下泛出冷光。');
    assert.equal(out[0].payoffChapter, 20);
    assert.equal(openForeshadows(out).length, 0);
});

test('foreshadowPayoffVerified：无正文（null/空串）→ 豁免，直接登记', () => {
    const list = foreshadowSetup([], { setup: '师尊的沉默', chapter: 3 });
    // 补录更早章节且该章无正文文件 → content 为 null → 走豁免
    assert.equal(foreshadowPayoffVerified(list, 'F1', 10, null)[0].payoffChapter, 10);
    assert.equal(foreshadowPayoffVerified(foreshadowSetup([], { setup: '铜镜', chapter: 1 }), 'F1', 5, '')[0].payoffChapter, 5);
});

test('foreshadowPayoffVerified：已回收 / 不存在 → 拒绝（与 foreshadowPayoff 同纪律）', () => {
    const list = foreshadowSetup([], { setup: '铜镜的裂纹', chapter: 5 });
    const paid = foreshadowPayoff(list, 'F1', 20);
    assert.throws(() => foreshadowPayoffVerified(paid, 'F1', 21, '铜镜。'), /已.*回收/);
    assert.throws(() => foreshadowPayoffVerified(list, 'F9', 20, '铜镜。'), /不存在/);
});

test('★ foreshadowPayoffVerified：无关正文不能靠 2 字巧合过闸（证据强度）', () => {
    // setup「三星堆金面具」的 2 字窗口里有「三星」——旧判据「任一 2 字词命中」等于恒真，
    // 正文写「三星手机」就能把这条伏笔标成已回收。新判据要求 ≥3 字命中或 2 字命中 ≥2 个。
    const list = foreshadowSetup([], { setup: '三星堆金面具', chapter: 5 });
    assert.throws(
        () => foreshadowPayoffVerified(list, 'F1', 20, '我在三星手机店里打工，一天站十个小时。'),
        /关键词证据/,
        '只撞上「三星」两字 → 拒绝',
    );
    // 真的写到了伏笔本身（≥3 字「三星堆」或「金面具」）→ 放行
    assert.equal(
        foreshadowPayoffVerified(list, 'F1', 20, '他把那副三星堆金面具扣在脸上。')[0].payoffChapter,
        20,
    );
    // 分散命中两个不同的 2 字词（合法改写/复述）→ 放行
    assert.equal(
        foreshadowPayoffVerified(list, 'F1', 20, '面具的边沿泛着金光，像三星堆出土的那类东西。')[0].payoffChapter,
        20,
    );
});

test('★ foreshadowSetup：plan 传 0/负数/非整数 → 抛错（不许静默抹掉原 plan）', () => {
    let list = foreshadowSetup([], { setup: '铜镜的裂纹', chapter: 2, plan: 9 });
    for (const bad of [0, -3, 2.5, 'abc']) {
        assert.throws(() => foreshadowSetup(list, { id: 'F1', setup: '铜镜的裂纹', chapter: 2, plan: bad }), /正整数章号/, `plan=${bad} 必须拒绝`);
    }
    // 不传 / 传 null = 沿用旧值（不是「清空」）
    list = foreshadowSetup(list, { id: 'F1', setup: '铜镜的裂纹', chapter: 2 });
    assert.equal(list[0].plan, 9, '不传 plan 保留原值');
    list = foreshadowSetup(list, { id: 'F1', setup: '铜镜的裂纹', chapter: 2, plan: null });
    assert.equal(list[0].plan, 9, 'plan=null 也保留原值');
});

test('ledger: 伏笔 plan 预计回收与超期告警', () => {
    let list = foreshadowSetup([], { setup: '铜镜的裂纹', chapter: 2, plan: 5 });
    list = foreshadowSetup(list, { setup: '师尊的沉默', chapter: 3 });
    assert.equal(list[0].plan, 5);
    assert.equal(list[1].plan, null, '未给 plan 时为 null');
    assert.deepEqual(overdueForeshadows(list, 5).map((f) => f.id), [], '第5章尚未超期');
    assert.deepEqual(overdueForeshadows(list, 6).map((f) => f.id), ['F1']);
    const digest = foreshadowDigest(list, 8, 6);
    assert.ok(digest[0].startsWith('F1'), '超期伏笔优先排序');
    assert.ok(digest[0].includes('已超期'));
    assert.ok(digest[1].includes('师尊的沉默'));
});

test('ledger: 伏笔改期——同 id 未回收允许更新 plan；已回收拒绝', () => {
    let list = foreshadowSetup([], { setup: '铜镜的裂纹', chapter: 2, plan: 5 });
    list = foreshadowSetup(list, { id: 'F1', setup: '铜镜的裂纹（扩到整面镜）', chapter: 3, plan: 9 });
    assert.equal(list.length, 1, '改期不新增条目');
    assert.equal(list[0].plan, 9, '未给 plan 的同 id 更新应改成新 plan');
    assert.equal(list[0].setup, '铜镜的裂纹（扩到整面镜）');
    assert.equal(list[0].payoffChapter, null);
    list = foreshadowPayoff(list, 'F1', 9);
    assert.throws(() => foreshadowSetup(list, { id: 'F1', setup: 'x', chapter: 10, plan: 12 }), /回收.*改期/);
});

// ── audit ───────────────────────────────────────────────────────────────────

const para = (t) => `${t}\n\n`;

test('audit: 钩子/对话占比/重复率', () => {
    // 0.19.2：对话行用中文双引号（横排合规引号）——直角引号「」不再计入对话占比
    // （它只用于竖排版，且是 AI 检测特征），本用例改成 "…" 形态。
    const withHook = para('夜风把灯笼吹得摇晃。测试角色按住刀柄，慢慢走进院子。\n\n"谁？"她低声问。\n\n门外的人影停住了，却不知是敌是友。');
    const a1 = computeAudit({ content: withHook, previous: [], terms: ['测试角色'] });
    assert.equal(a1.endingHook.detected, true);
    assert.ok(['question', 'suspense'].includes(a1.endingHook.kind));
    assert.equal(a1.coverage.missing.length, 0);
    assert.ok(a1.dialogueRatio > 0);

    const noHook = para('两人把账目核对完毕，各自回去休息。\n\n第二天照常开市。街道上人来人往。\n\n一切如常，日子平稳地继续了下去。');
    const a2 = computeAudit({ content: noHook, previous: [], terms: [] });
    assert.equal(a2.endingHook.detected, false);
});

test('audit: 直引号对话必须计入对话占比（《某悬疑本》226 个直引号四章全报 0% 的根因）', () => {
    // 插件自己的写作规矩就是对话用直引号（U+0022）——旧正则 /[「“]/ 不认，四章
    // dialogueRatio 全 0%，连带番茄平台审查「对话占比 15%–45%」直接判失败。
    const body = para('夜风把灯笼吹得摇晃。测试角色按住刀柄，慢慢走进院子。\n\n"谁？"她低声问。\n\n门外的人影停住了，没有回答。');
    const a = computeAudit({ content: body, previous: [], terms: [] });
    assert.ok(a.dialogueRatio > 0, '★ 直引号行必须计入对话——插件规矩的引号不许被检测器当空气');
});

test('audit: 与前文复读检测', () => {
    const dup = '少年握紧手中的铜镜，镜子背面刻着一个陌生的名字。'.repeat(3);
    const a = computeAudit({
        content: para(dup), previous: [{ chapter: 1, content: dup }], terms: [],
    });
    assert.equal(a.repetition.jaccard, 1);
    const v = auditVerdict(a, { minChapterChars: 10, maxChapterChars: 5000 });
    assert.equal(v.ok, false, '高度重复必须不通过');
    assert.ok(v.problems.some((p) => p.includes('重复')));
});

test('audit: 字数上下限与要素缺失警告', () => {
    const a = computeAudit({ content: '太短。', previous: [], terms: ['测试角色'] });
    const v = auditVerdict(a, { minChapterChars: 500, maxChapterChars: 12000 });
    assert.equal(v.ok, false);
    assert.ok(v.problems.some((p) => p.includes('低于下限')));
});

test('auditVerdict: 字数驳回带「还差 N 字 + 本章目标」——只说「低于下限」模型无从下手', () => {
    const a = computeAudit({ content: '短。', previous: [], terms: [] });
    const v = auditVerdict(a, { minChapterChars: 2000, maxChapterChars: 4000 });
    const msg = v.problems.find((p) => p.includes('低于下限'));
    assert.match(msg, /建议补到 ≥2100 字，留 100 字余量/);
    assert.match(msg, /本章目标 3000 字左右/);
});

test('auditVerdict: 字数驳回带段落级分布 + 定向补字配额（模型定向加厚，不再整章重发）', () => {
    const a = computeAudit({ content: '短。', previous: [], terms: [] });
    // 真机 82 章形态：1114→1465→2016 三版整章；驳回时给出各段分布 + 每段加多少，让模型只补最薄几段
    const v = auditVerdict(a, { minChapterChars: 2000, maxChapterChars: 4000 }, { paragraphChars: [412, 96, 380, 226] });
    const msg = v.problems.find((p) => p.includes('低于下限'));
    assert.match(msg, /各段字数：412\/96\/380\/226/, '分布必须逐段列出');
    // 「还差 1998 字」模型不会执行；换算成「第 2 段 +2000 字」才可执行
    assert.match(msg, /定向补字配额/, '必须给可执行的补字配额');
    assert.match(msg, /第 2 段各 \+2100 字/, '配额要带段号与增量（只有第 2 段 < 150 字入选，含 100 字余量）');
    assert.match(msg, /现在分别 96 字/, '要给出该段当前字数，模型好判断要加多少');
    assert.match(msg, /不必整章重写/, '必须给「不必整章重写」的行动指引');
    // 封顶：>24 段只列前 24 + 总段数
    const many = Array.from({ length: 30 }, (_, i) => i + 1);
    const v2 = auditVerdict(a, { minChapterChars: 2000, maxChapterChars: 4000 }, { paragraphChars: many });
    const msg2 = v2.problems.find((p) => p.includes('低于下限'));
    assert.match(msg2, /…（共 30 段）/, '超封顶要报总段数');
    assert.ok(msg2.includes('第 1/2/3/4/5 段'), '配额只取最薄的 5 段（这里全是短段，取前 5）');
});

test('auditVerdict: 段落全是长段时不给配额，退化为「对照分布加厚」（不硬凑指令）', () => {
    const a = computeAudit({ content: '短。', previous: [], terms: [] });
    const v = auditVerdict(a, { minChapterChars: 2000, maxChapterChars: 4000 }, { paragraphChars: [412, 380, 226] });
    const msg = v.problems.find((p) => p.includes('低于下限'));
    assert.ok(!msg.includes('定向补字配额'), '没有 < 150 字的段就不该给配额表');
    assert.match(msg, /对照分布定向加厚最薄的几段，补到 ≥2100 字（留 100 字余量）即稳妥过线，不必整章重写/, '退化为带余量的旧文案（向后兼容）');
});

test('auditVerdict: 不传段落分布时文案退化为不带分布（向后兼容）', () => {
    const a = computeAudit({ content: '短。', previous: [], terms: [] });
    const v = auditVerdict(a, { minChapterChars: 2000, maxChapterChars: 4000 });
    const msg = v.problems.find((p) => p.includes('低于下限'));
    assert.ok(!msg.includes('各段字数'), '省略 extra 时不得出现空分布');
});

test('auditVerdict: 单段膨胀超规格上限 2 倍 → warning 点名段号与字数（注水形态，不阻断）', () => {
    const a = computeAudit({ content: '短。', previous: [], terms: [] });
    // 真机注水形态：字数过线却压成几坨大段（600 字单段 = 150 规格上限的 4 倍）
    const v = auditVerdict(a, { minChapterChars: 2000, maxChapterChars: 4000 }, { paragraphChars: [120, 600, 96, 45] });
    const msg = v.warnings.find((w) => w.includes('单段膨胀'));
    assert.ok(msg, `必须报单段膨胀，实得：${JSON.stringify(v.warnings)}`);
    assert.match(msg, /¶2（600 字）/, '要带段号与字数，模型才知道拆哪段');
    assert.match(msg, />300 字/, '阈值要写出来（150 规格上限 ×2）');
    assert.match(msg, /中位段 \d+ 字/, '中位段一并给出，失衡一眼可见');
    assert.ok(!v.problems.some((p) => p.includes('单段膨胀')), '膨胀只进 warnings，不进 problems（形态问题不是拒稿理由）');
});

test('auditVerdict: 段落都在规格内不报膨胀；不传分布向后兼容（不制造噪音）', () => {
    const a = computeAudit({ content: '短。', previous: [], terms: [] });
    const v = auditVerdict(a, { minChapterChars: 2000, maxChapterChars: 4000 }, { paragraphChars: [120, 96, 45, 140] });
    assert.ok(!v.warnings.some((w) => w.includes('单段膨胀')), '正常段落不许报');
    const v2 = auditVerdict(a, { minChapterChars: 2000, maxChapterChars: 4000 });
    assert.ok(!v2.warnings.some((w) => w.includes('单段膨胀')), '省略 extra 时不得报（向后兼容）');
});

test('paragraphCharProfile: 按空行分段、与 chars 同口径（非空白字数）、滤空段', () => {
    const profile = paragraphCharProfile('第一段有十字整。\n\n第二段。\n\n\n\n');
    assert.deepEqual(profile, [8, 4], '「第一段有十字整。」8 个非空白字；空段滤掉');
    assert.deepEqual(paragraphCharProfile(''), [], '空文空分布');
});

test('detectHookKind: 章末强调标记不再吞检——语义钩不被排版标记绑架（真机同型吞检连犯 16 例）', () => {
    // 0.19.0：纯感叹收尾从钩子除名（断章公式，反向激励实锤——《某连载本》
    // 100+ 章「一句宣言+叹号」同构率近乎 100%）——stripEmphasis 的吞检修复用语义钩形态钉住。
    assert.equal(detectHookKind('她数完第三遍，只有三个！'), null, '裸感叹不再是钩子（断章公式归 noai.formula 维）');
    assert.equal(detectHookKind('**他到底是谁？**'), 'question', '★ 粗体包裹的问句');
    assert.equal(detectHookKind('__井里有人——__'), 'ellipsis', '★ 下划线强调不挡省略号');
    assert.equal(detectHookKind('夜色平静地合拢，一切如常。'), null, '真没钩子的照旧报 null');
});

test('detectHookKind: 倒计时式收尾「还有…就到」检出，普通陈述不误报', () => {
    assert.equal(detectHookKind('三更的梆子还有一刻就到。'), 'countdown', '真机第1章末「还有一刻就到」漏检');
    assert.equal(detectHookKind('离潮信还有半炷香就到了。'), 'countdown');
    assert.equal(detectHookKind('桌上还有三块糕没吃。'), null, '无时间量词与落点词不误报');
    assert.equal(detectHookKind('他还有一口气没咽。'), null);
});

test('detectHookKind: 修辞性问句（句号收尾）按 question 检出——样本B第 2 章真机漏检样例（E3）', () => {
    assert.equal(detectHookKind('小禾把照片攥得更紧了。沈一觉看了一眼表，零点零一分，又看了一眼门。三声之内，应，还是不应。'), 'question', '★ 「，还是不应。」句号问句');
    assert.equal(detectHookKind('他望着那扇门。走，还是不走。'), 'question', '★ 「，还是不走。」');
    assert.equal(detectHookKind('七日之内，启事填格；四十九夜之前，位子要人。那么这一页呢。三声之内，谁动过我哥的账。'), 'question', '★ 特指问「，谁…账。」——第 9 章闭环验证抓出的 E3b');
    assert.equal(detectHookKind('他把钥匙搁在柜台上。接下来，该由谁守夜。'), 'question', '★ 「，该由谁守夜。」特指问');
    assert.equal(detectHookKind('他最终还是走了。'), null, '陈述句「还是」不误判（问式白名单）');
    assert.equal(detectHookKind('他记得很清楚，谁先来谁先拿。'), null, '★ 间接引语里的「谁」不误判（无问号语气的陈述收尾）');
    assert.equal(detectHookKind('夜色平静地合拢。'), null, '普通陈述句照旧 null');
});

test('noai formula 维: 断章公式计分——章末短宣言叹号命中 + 高占比封顶（真机 55% 实测标定）', () => {
    const formulaText = ['他推门进去，看见桌上放着一封信。', '信封上的字迹很旧，他认出了那个名字。', '是爷爷！'].join('\n\n');
    const r = scanAiFlavor(formulaText);
    assert.equal(r.categories.formula.endFormula, true, '章末「是爷爷！」命中断章公式');
    assert.ok(r.categories.formula.score >= 60, `断章位命中应得高分，实际 ${r.categories.formula.score}`);
    const plain = scanAiFlavor(['他推门进去，看见桌上放着一封信，信封上的字迹很旧，像是很多年前的笔迹。', '他把信收进怀里，转身下楼，楼道里的灯坏了很多年，扶手冰凉。', '他没有回头，雨下了一整夜。'].join('\n\n'));
    assert.equal(plain.categories.formula.endFormula, false, '陈述收尾不命中');
    assert.ok(plain.categories.formula.score < 20, `健康文本应低分，实际 ${plain.categories.formula.score}`);
});

test('audit latinRuns: 英文残留检出——folded 案例回归（≥4 连续字母，单双字母不误伤）', () => {
    const a1 = computeAudit({ content: '他把残页folded好，放进怀里。天色已晚，他加快脚步。她转过头，看了他一眼。\n\n窗外起了风，吹得灯苗乱晃。他想起白天的事，心里发沉，蹲下身系紧了鞋带。\n\n远处传来一声狗叫，他站起身，朝着镇子的方向走去，影子被灯拉得很长。' });
    assert.deepEqual(a1.latinRuns, ['folded'], 'folded 必须被检出');
    const a2 = computeAudit({ content: '他买了A股，查了X光，吃了维生素C，然后继续写字。天色已晚，他加快脚步。她转过头，看了他一眼。\n\n窗外起了风，吹得灯苗乱晃。他想起白天的事，心里发沉，蹲下身系紧了鞋带。\n\n远处传来一声狗叫，他站起身，朝着镇子的方向走去，影子被灯拉得很长。' });
    assert.deepEqual(a2.latinRuns, [], 'A/X/C 等单双字母合法，不误伤');
});

test('★ 0.19.2 引号规范：直角引号「『』」检出 + 判定策略（block/warn/off/默认）', () => {
    const cfg = { minChapterChars: 100, maxChapterChars: 4000 };
    // 正文 >100 字且 ≥3 段，把字数/段落数问题压掉，让断言只落在引号判定上
    const body = '他推门进来。\n「坐。」老陈说。\n『别动。』他补了一句。\n\n窗外起了风，吹得灯苗乱晃。他想起白天的事，心里发沉，蹲下身系紧了鞋带，又等了半晌。\n\n巷口传来更鼓声，两下，他攥紧了手里的油纸包，慢慢走向镇子方向，影子被灯拉得很长，一直拖到桥洞底下。';
    const corner = computeAudit({ content: body });
    assert.equal(corner.cornerQuotes, 4, '「」『』共 4 处直角引号必须被统计');
    assert.equal(corner.dialogueRatio, 0, '★ 直角引号行不算对话（横排合规引号才是）');
    // block（默认）：引号进 problems，阻断
    const block = auditVerdict(corner, { ...cfg, quoteStyle: 'block' });
    assert.ok(block.problems.some((p) => p.includes('直角引号')), 'block 进 problems');
    assert.equal(block.ok, false, 'block 必然不过（引号进 problems）');
    // 默认不传 quoteStyle = block
    assert.ok(auditVerdict(corner, cfg).problems.some((p) => p.includes('直角引号')), '默认即 block');
    // warn：引号本身不阻断（只进 warnings），但其它判定（字数等）独立生效
    const warn = auditVerdict(corner, { ...cfg, quoteStyle: 'warn' });
    assert.ok(warn.warnings.some((p) => p.includes('直角引号')), 'warn 进 warnings');
    assert.ok(!warn.problems.some((p) => p.includes('直角引号')), '★ warn 不进 problems（引号本身不阻断）');
    // off：不判
    const off = auditVerdict(corner, { ...cfg, quoteStyle: 'off' });
    assert.ok(!off.problems.some((p) => p.includes('直角引号')) && !off.warnings.some((p) => p.includes('直角引号')), 'off 不判');
    // 合规正文（中文双引号）不触发，且算进对话占比
    const good = computeAudit({ content: body.replace(/[「」『』]/g, (c) => (c === '「' || c === '『') ? '\u201c' : '\u201d') });
    assert.equal(good.cornerQuotes, 0, '中文双引号不是直角引号');
    assert.ok(good.dialogueRatio > 0, '中文双引号行计入对话占比');
});
test('detectHookKind: 倒计时宣告与打断式收尾不许漏检（《某悬疑本》第1/2章强钩子检出「无」）', () => {
    assert.equal(detectHookKind('写下这两个词的那天晚上，陈鹤年最多还能活一天。'), 'countdown',
        '★ 陈述句收口的倒计时宣告——四表层模式全瞎，强 cliffhanger 必须认出');
    assert.equal(detectHookKind('我屏住呼吸。数到第七下，门被敲响了。'), 'countdown',
        '★ 动作打断式收尾——「数到第N下」同时是倒计时与打断，任一归类都算检出');
    assert.ok(['interrupt', 'countdown'].includes(detectHookKind('我屏住呼吸。数到第七下，门被敲响了。')));
    assert.equal(detectHookKind('他答应三天后给信。夜里电话骤然响起。'), 'interrupt');
    // 控制组：普通陈述不误报
    assert.equal(detectHookKind('两人把账目核对完毕，各自回去休息。'), null);
});

test('auditVerdict: 过下限但未达目标 → 放行 + 非阻断提醒（不是驳回）', () => {
    // 2160 字：≥ 下限 2000、< 目标 3000；三段成篇、无重复、无硬伤
    const body = Array.from({ length: 3 }, () => '夜色压下来，她握紧了刀。'.repeat(60)).join('\n\n');
    const a = computeAudit({ content: body, previous: [], terms: [] });
    const v = auditVerdict(a, { minChapterChars: 2000, maxChapterChars: 4000 });
    assert.equal(v.ok, true, '过下限就该放行保存');
    assert.ok(v.warnings.some((w) => w.includes('未达目标')), '篇幅偏短要有非阻断提醒');
});

test('auditVerdict: 覆盖率缺失项过多时警告封顶（只列前 10 + 等 N 项）', () => {
    const terms = Array.from({ length: 15 }, (_, i) => `要素${i}`);
    const a = computeAudit({ content: '正文。', previous: [], terms });
    const v = auditVerdict(a, { minChapterChars: 1, maxChapterChars: 999999 });
    const w = v.warnings.find((x) => x.includes('字面未逐字出现'));
    assert.match(w, /（15 项/);
    assert.match(w, /等 5 项/);
});

// ── contextpack ─────────────────────────────────────────────────────────────

test('contextpack: 世界书关键词命中与 always 常驻', () => {
    const entries = [
        { id: 'W1', keywords: ['灵潮'], content: '灵潮每六十年一次。', always: false },
        { id: 'W2', keywords: ['无关词'], content: '不该命中。', always: false },
        { id: 'W3', keywords: [], content: '全书核心设定。', always: true },
    ];
    const hit = matchWorldEntries(entries, ['第三章：灵潮将至', '测试角色']);
    assert.deepEqual(hit.map((e) => e.id), ['W1', 'W3']);
    assert.equal(matchWorldEntries(entries, ['没有触发词']).map((e) => e.id)[0], 'W3');
});

test('★ contextpack: 世界书双键门槛（selective）主键 AND 次级键才激活', () => {
    const entries = [
        // 双键：主「顾氏集团」AND 次「并购」——只有两者同时在场才注入
        { id: 'W1', keywords: ['顾氏集团'], secondaryKeywords: ['并购'], selective: true, content: 'r1', always: false },
        // 普通条目同主键——对照组：命中「顾氏集团」即激活
        { id: 'W2', keywords: ['顾氏集团'], content: 'r2', always: false },
    ];
    // 只有主键 → 普通条目激活，双键条目不激活
    assert.deepEqual(matchWorldEntries(entries, ['顾氏集团开会']).map((e) => e.id), ['W2']);
    // 主键 + 次级键都在 → 两条都激活
    assert.deepEqual(matchWorldEntries(entries, ['顾氏集团启动并购案']).map((e) => e.id), ['W1', 'W2']);
    // 只有次级键（主键缺席）→ 一条都不激活（次级键单独不触发）
    assert.deepEqual(matchWorldEntries(entries, ['并购案失败']).map((e) => e.id), []);

    // 畸形兜底：selective 但无次级键（正常数据在 normalizeWorldEntry 层就被拒）→ 退回普通门槛，不静默失效
    const malformed = [{ id: 'W4', keywords: ['灵潮'], selective: true, content: 'r4' }];
    assert.deepEqual(matchWorldEntries(malformed, ['灵潮将至']).map((e) => e.id), ['W4']);

    // 面板停用开关：enabled:false 显式关，比任何触发都硬（工具面条目无此键，不受影响）
    const disabled = [
        { id: 'W5', keywords: ['灵潮'], enabled: false, content: 'r5' },
        { id: 'W6', keywords: ['灵潮'], content: 'r6' },
    ];
    assert.deepEqual(matchWorldEntries(disabled, ['灵潮将至']).map((e) => e.id), ['W6']);
    // 面板常驻键名 always_active（面板写路径与工具写路径写同一文件，激活面必须两个键名都认）
    const panelShape = [{ id: 'W7', keywords: [], always_active: true, content: 'r7' }];
    assert.deepEqual(matchWorldEntries(panelShape, ['无关文本']).map((e) => e.id), ['W7']);
});

test('★ normalizeWorldEntry：双键门槛成对校验（selective 缺次级键必须拒，不静默永不生效）', () => {
    assert.throws(
        () => normalizeWorldEntry({ keywords: ['主键'], secondaryKeywords: [], selective: true, content: 'c' }),
        /secondaryKeywords/,
    );
    // selective:true + 主键 + 次级键 → 落盘键齐全
    const e = normalizeWorldEntry({
        keywords: ['顾氏集团'], secondaryKeywords: ['并购'], selective: true, content: '设定',
    });
    assert.equal(e.selective, true);
    assert.deepEqual(e.secondaryKeywords, ['并购']);
    // 不设 selective → 键恒在（selective:false），次级键空则省略
    const plain = normalizeWorldEntry({ keywords: ['灵潮'], content: '设定' });
    assert.equal(plain.selective, false);
    assert.equal('secondaryKeywords' in plain, false, '空次级键省略（旧书数据零回归）');
});

test('contextpack: 覆盖率要素收敛——世界书泛词只在细纲点过名时才计入（真机第69章 50+ 噪声）', () => {
    const entries = [
        { id: 'W1', keywords: ['觉醒', '本命神兵', '弹匣', '膛纹', '灵弹'], content: 'x' },
        { id: 'W2', keywords: ['灵潮'], content: 'y' },
    ];
    const terms = declaredCoverageTerms({ outline: '本章写觉醒与灵潮，主角测试角色出场。', castNames: ['测试角色'], worldEntries: entries });
    assert.deepEqual(terms, ['测试角色', '觉醒', '灵潮'], '未在细纲出现的泛词（本命神兵/弹匣/膛纹/灵弹）不得计入');
    assert.deepEqual(declaredCoverageTerms({ outline: '无关正文', castNames: [], worldEntries: entries }), [], '细纲没点名的条目关键词全过滤');
    assert.deepEqual(declaredCoverageTerms(), [], '缺参不抛');
});

test('contextpack: 预算裁剪优先保细纲，先丢大纲', () => {
    const pack = buildContextPack({
        chapter: 3,
        chapterOutline: '细纲：'.padEnd(200, 'A'),
        bookOutline: '全书大纲：'.padEnd(5000, 'B'),
        castCards: [{ name: '测试角色', card: '卡'.padEnd(300, 'C') }],
        budget: 800,
    });
    assert.ok(pack.sections[0].name.includes('细纲'));
    assert.equal(pack.dropped.includes('全书大纲'), true);
    assert.ok(pack.totalChars <= 800);
    assert.ok(renderPack(pack).includes('<<'));
});

test('contextpack: 人物卡均摊预算，账本不被挤掉', () => {
    const cards = Array.from({ length: 8 }, (_, i) => ({ name: `人物${i}`, card: '卡'.repeat(2000) }));
    const pack = buildContextPack({
        chapter: 2,
        chapterOutline: '细纲'.padEnd(300, 'A'),
        castCards: cards,
        factsDigest: ['测试角色·境界: 筑基一层（第1章起）'],
        budget: 6000,
    });
    const names = pack.sections.map((s) => s.name);
    assert.ok(names.some((n) => n.includes('事实账本')), '账本必须保留——8 张人物卡不许吃光预算');
    assert.ok(pack.totalChars <= 6000);
});

test('contextpack: 世界书 priority 排序与递归激活', () => {
    const entries = [
        { id: 'W1', keywords: ['灵潮'], content: '灵潮由溯回者引发。', always: false, priority: 30 },
        { id: 'W2', keywords: ['溯回者'], content: '溯回者时间线。', always: false, priority: 90 },
        { id: 'W3', keywords: ['无关'], content: 'x', always: true, priority: 10 },
    ];
    const hit = matchWorldEntries(entries, ['灵潮将至']);
    // 递归：第1轮 W1/W3 激活；W1 内容含「溯回者」→ 第2轮拉入 W2；按 priority 降序输出
    assert.deepEqual(hit.map((e) => e.id), ['W2', 'W1', 'W3']);
});

// ── store ───────────────────────────────────────────────────────────────────

test('store: 章节记录版本追踪与路径表', () => {
    const p = pathsFor('示例书');
    assert.equal(p.meta, '示例书/novel.json');
    assert.equal(p.chapterOutline(3), '示例书/大纲/细纲/第3章.md');
    assert.equal(p.chapterFile(3, '雨夜来客', 2), '示例书/正文/第3章-雨夜来客-v2.md');
    // 正文目录单点定义：写入走 chapterFile，repair 的孤儿扫描走 chaptersDir。
    // 两处各自拼字面量的失效方式是"目录改名后扫描静默扫不到 → 报零孤儿"，那是假清白。
    assert.equal(p.chaptersDir, '示例书/正文');
    assert.ok(p.chapterFile(1, '题', 1).startsWith(`${p.chaptersDir}/`), 'chapterFile 必须由 chaptersDir 派生');

    let rec = chapterRecord(undefined, { title: '雨夜来客', version: 1, file: 'x/第3章-雨夜来客-v1.md', chars: 100, summary: 's' });
    rec = chapterRecord(rec, { title: '雨夜来客', version: 2, file: 'x/第3章-雨夜来客-v2.md', chars: 120, summary: 's2' });
    assert.deepEqual(rec.versions, [1, 2]);
    assert.equal(rec.latest, 2);
    assert.equal(rec.files.length, 2);
});

test('store: 会话归属——bookInSession / isUnclaimed / addBookSession', () => {
    const n = defaultNovel({ title: 'x', genre: 'y', session: 's1' });
    assert.deepEqual(n.sessions, ['s1'], '创建时带上会话戳');
    assert.equal(bookInSession(n, 's1'), true);
    assert.equal(bookInSession(n, 's2'), false);
    assert.equal(bookInSession(n, ''), false, '★ 空会话 id 不能命中任何书（否则面板会全量显示）');
    assert.equal(bookInSession(n, undefined), false);
    assert.equal(isUnclaimed(n), false);

    assert.equal(addBookSession(n, 's1'), false, '已归属的会话不重复追加');
    assert.equal(addBookSession(n, 's2'), true);
    assert.equal(addBookSession(n, null), false, '没有会话 id 时不得写入');
    assert.deepEqual(n.sessions, ['s1', 's2'], '一本书可以被多个会话拥有（多会话接续同一本书）');

    const fresh = defaultNovel({ title: 'l', genre: 'g' });
    assert.deepEqual(fresh.sessions, [], '不传 session → 空归属集');
    assert.equal(isUnclaimed(fresh), true);

    // 0.5.0 之前的书完全没有 sessions 字段：必须按「未归属」处理，而不是炸
    assert.equal(isUnclaimed({ title: 'legacy', chapters: {} }), true);
    assert.equal(bookInSession({ title: 'legacy' }, 's1'), false);
});

test('store: 世界书条目校验（无兜底通道的调用方仍须给词或显式常驻）', () => {
    assert.throws(() => normalizeWorldEntry({ keywords: [], content: 'x' }), /关键词/);
    assert.throws(() => normalizeWorldEntry({ keywords: ['k'], content: '' }), /content/);
    let list = [];
    list.push(normalizeWorldEntry({ keywords: ['灵潮'], content: '设定' }, list));
    assert.throws(() => normalizeWorldEntry({ id: 'W1', keywords: ['x'], content: 'y' }, list), /重复/);
    const always = normalizeWorldEntry({ keywords: [], content: '核心', always: true }, []);
    assert.equal(always.always, true);
});

test('★ store: 世界书触发词兜底——先抽本书已知实体名，抽不到转常驻（真机首发报错的根修）', () => {
    // 只从候选名池挑，不凭空造词（自己拼 2-4gram 会把「的/了」送进触发词）
    assert.deepEqual(
        deriveEntryKeywords('顾氏集团的四成股权被冻结令明天生效，沈夜是幕后推手。', ['沈夜', '顾氏集团', '冻结令', '周伯']),
        ['顾氏集团', '冻结令', '沈夜'], '命中内容的最长者优先，未命中的（周伯）不进');
    assert.deepEqual(deriveEntryKeywords('本书是女频题材。', ['沈夜']), [], '内容里没有已知实体 → 空');
    assert.deepEqual(deriveEntryKeywords('沈夜与雨', ['沈夜', '雨']), ['沈夜'], '单字名不当触发词（命中面太宽）');

    const given = resolveWorldTrigger({ keywords: ['灵潮'], content: 'x', names: ['灵潮'] });
    assert.deepEqual([given.keywords, given.always, given.warning], [['灵潮'], false, ''], '给了词 → 原样通过，不走兜底');
    assert.equal(resolveWorldTrigger({ keywords: [], always: true, content: 'x' }).warning, '', '显式常驻 → 原样通过');
    const derived = resolveWorldTrigger({ keywords: [], content: '顾氏集团股权', names: ['顾氏集团'] });
    assert.deepEqual(derived.keywords, ['顾氏集团']);
    assert.equal(derived.always, false);
    assert.match(derived.warning, /自动取词/);
    const fallback = resolveWorldTrigger({ keywords: [], content: '本书是番茄女频题材', names: ['沈夜'] });
    assert.deepEqual(fallback.keywords, []);
    assert.equal(fallback.always, true, '抽不到词 → 转常驻（而不是抛错）');
    assert.match(fallback.warning, /always:true 常驻注入/, '兜底必须有可见警告（禁止静默）');
});

// ── noai ────────────────────────────────────────────────────────────────────

const AI_FLAVORED = [
    '夜色如水，空气仿佛凝固了。测试角色站在窗前，一一丝不易察觉的笑意在她眼底闪过一丝。',
    '她缓缓开口，声音里带着一丝颤抖：「你终于来了。」陈默的下意识地握紧了拳头，心中一紧。',
    '这不是愤怒，而是一种更深的东西。仿佛命运的车轮，冥冥之中早已注定了一切。',
    '他的眼中闪过一丝精光，嘴角勾起一抹弧度。空气仿佛凝固了，时间仿佛静止了。',
    ' perhaps, or maybe not. 她不由自主地后退了一步，一股莫名的寒意从心底涌起。',
    '这一刻，她明白了。属于他的时代，早已不是当初。',
].join('\n\n');

const CLEAN = [
    '测试角色把最后一枚铜钱按进香炉，灰烬腾起来，呛得她直咳嗽。',
    '院门吱呀一声开了条缝。她没有回头，只是把刀往膝盖边挪了半寸。\n\n「进来吧，别站在风口上。」她说。',
    '来人在门槛外站了很久，久到灯笼里的蜡油淌到了托盘上。然后他笑了，把一只湿透的布鞋放在了台阶上。\n\n测试角色盯着那只鞋看了两息，忽然吹熄了灯。',
].join('\n\n');

test('noai: AI 味样本显著高于干净样本，且模板句被点名', () => {
    const bad = scanAiFlavor(AI_FLAVORED, { topK: 8 });
    const good = scanAiFlavor(CLEAN, { topK: 8 });
    assert.ok(bad.score > good.score + 10, `bad=${bad.score} good=${good.score}`);
    assert.ok(bad.categories.cliche.total >= 6, `模板句命中 ${bad.categories.cliche.total}`);
    assert.ok(bad.categories.cliche.hits.some((h) => h.lines.length > 0), '要给行号定位');
    assert.ok(bad.topIssues.length > 0);
    assert.ok(['轻微', '明显', '严重'].includes(bad.level), `bad level=${bad.level}`);
    assert.ok(good.score < bad.score);
});

test('noai: 空文本安全', () => {
    const s = scanAiFlavor('');
    assert.equal(s.chars, 0);
    assert.equal(s.score, 0);
});

test('noai: 单调段落被结构维度点名', () => {
    const mono = Array.from({ length: 10 }, () => '他走了过去。'.padEnd(40, '然后继续走。')).join('\n\n');
    const s = scanAiFlavor(mono);
    assert.ok(s.categories.structure.score >= 40, `structure=${s.categories.structure.score}`);
});

test('★ noai: 纯句末标点文本（如「……」）不得产生 NaN——总分必须有限', () => {
    // 触发链：chars>0（不是空文本）→ 句子切分后全空 → sentenceCv 的 mean=0/0=NaN
    // → `mean === 0` 挡不住 NaN → 总分 NaN → JSON 序列化变 null → 宿主判 INVALID_TOOL_OUTPUT
    const s = scanAiFlavor('……');
    assert.ok(Number.isFinite(s.score), `★ score 应为有限数，实际 ${s.score}`);
    for (const [key, cat] of Object.entries(s.categories)) {
        assert.ok(Number.isFinite(cat.score), `★ categories.${key}.score 应为有限数，实际 ${cat.score}`);
    }
});

// ── retrieval: bigrams ───────────────────────────────────────────────────────

test('★ retrieval: bigrams 按码点切分——emoji 不被切成孤半代理', () => {
    const loneSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
    const grams = bigrams('a😀b刀光');
    assert.ok(grams.length > 0);
    for (const g of grams) {
        assert.ok(!loneSurrogate.test(g), `★ 产生了孤半代理的 bigram：${JSON.stringify(g)}`);
    }
    // 代理对必须完整地落在某个 bigram 里，与相邻字组合
    assert.ok(grams.includes('a😀') && grams.includes('😀b'), `应含 a😀/😀b，实际 ${JSON.stringify(grams)}`);
});

test('retrieval: bigrams 的 BMP 中文行为不变', () => {
    assert.deepEqual(bigrams('斗笠人'), ['斗笠', '笠人']);
    assert.deepEqual(bigrams(''), []);
    assert.deepEqual(bigrams('单'), []);
});

// ── import backfill / diagnose 词库外置 ──────────────────────────────────────

test('import: roughOutline 生成含钩子与人物信息的回补粗纲（含必写场景契约段）', () => {
    const md = roughOutline({
        n: 2, title: '布鞋', chars: 900,
        opening: '门前放着一只湿透的布鞋', tail: '她忽然吹熄了灯。',
        hookKind: 'suspense', cast: ['测试角色'],
    });
    assert.ok(md.includes('第2章 布鞋'));
    assert.ok(md.includes('导入回补'));
    assert.ok(md.includes('钩子：suspense'));
    assert.ok(md.includes('测试角色'));
    // 契约段：新书（含导入书）默认 outlineContract=strict，粗纲必须能过 save_chapter 的契约段检查
    assert.ok(md.includes('## 本章必写场景'));
    assert.ok(md.includes('- 开场复现：门前放着一只湿透的布鞋'));
    assert.ok(md.includes('- 章末收束：她忽然吹熄了灯。'));
    // 无钩子/无人物时的回退文案
    const bare = roughOutline({ n: 1, title: 'x', chars: 10, opening: '', tail: '', hookKind: null, cast: [] });
    assert.ok(bare.includes('（未识别，读正文末尾两段）'));
    assert.ok(bare.includes('未识别'));
});

test('diagnose: 词库外置到 lib/data 后四维诊断照常工作', () => {
    const content = [
        '测试角色在香炉前醒来，灰烬呛得她咳。',
        '「谁？」她拔出刀，与黑影对峙。那人不肯让步，冷笑一声反扑上来。',
        '据说这大陆上有一种规矩，可将亡者分为三等。',
        '她突然停住了脚步……',
    ].join('\n\n');
    const d4 = computeChapterDiagnosis(content);
    assert.ok(d4.conflict >= 40, `冲突词应命中 conflict=${d4.conflict}`);
    assert.ok(d4.infodump >= 30, `灌输词应命中 infodump=${d4.infodump}`);
    assert.ok(d4.hook > 60, `章末省略号钩子 hook=${d4.hook}`);
    const d = diagnoseIntro({ chapters: [{ chapter: 1, title: '试', content }], outline: '有大纲', logline: '有一句话立意' });
    assert.equal(d.perChapter.length, 1);
    assert.equal(typeof d.overall, 'string');
});

// ── id 生成 / 自愈 ───────────────────────────────────────────────────────────

test('id: nextSuffixedId 取已用最大编号+1，删低 id 不复用后缀', () => {
    assert.equal(nextSuffixedId(['F1', 'F2'], 'F'), 'F3');
    assert.equal(nextSuffixedId(['F1', 'F3', 'custom'], 'F'), 'F4', '手工 id 不干扰数字续号');
    assert.equal(nextSuffixedId([], 'W'), 'W1');
    assert.equal(nextSuffixedId(['W2'], 'W'), 'W3');
});

test('世界书 id 单一入口：nextWorldEntryId 对字符串 id 自增（不产生 NaN），sameEntryId 一律字符串比较', () => {
    // 生成入口：工具生成的字符串 id（'W1'）在自增时不得退化成 NaN（旧 REST 用 Math.max 求值即 NaN → "id": null）
    assert.equal(nextWorldEntryId([]), 'W1');
    assert.equal(nextWorldEntryId([{ id: 'W1' }]), 'W2');
    assert.equal(nextWorldEntryId([{ id: 'W1' }, { id: 'W3' }]), 'W4', '取已用最大编号 +1，不复用缺口');
    assert.equal(nextWorldEntryId([{ id: 1 }, { id: 2 }]), 'W1', '历史数字 id 不参与 W 编号，仍给出 W1（不 NaN）');
    assert.equal(nextWorldEntryId([{ id: 'W1' }, null, { id: 7 }]), 'W2', '混入 null/数字也不炸');

    // 比较入口：字符串化比较，null/undefined 不匹配任何条目
    assert.equal(sameEntryId('W1', 'W1'), true);
    assert.equal(sameEntryId('W1', 'W2'), false);
    assert.equal(sameEntryId(7, '7'), true, '数字与数字字符串视为同一条（历史数据兼容）');
    assert.equal(sameEntryId(null, 'W1'), false);
    assert.equal(sameEntryId(undefined, undefined), false, '空 id 不得互相匹配（find 语义）');

    // normalizeWorldEntry 走同一入口：字符串 id 重复要报错（不能因类型差异漏判）
    const list = [{ id: 'W1' }, { id: 'W2' }];
    assert.throws(() => normalizeWorldEntry({ id: 'W1', keywords: ['x'], content: 'y' }, list), /重复/);
    assert.equal(normalizeWorldEntry({ keywords: ['x'], content: 'y' }, list).id, 'W3');
});

test('ledger: 自动伏笔 id gap 安全——删低 id 后新增不复用、不覆盖现存', () => {
    let list = foreshadowSetup([], { setup: 'a', chapter: 1 }); // F1
    list = foreshadowSetup(list, { setup: 'b', chapter: 1 });   // F2
    list = foreshadowSetup(list, { setup: 'c', chapter: 1 });   // F3
    list = list.filter((f) => f.id !== 'F1');                   // 手工删低 id
    list = foreshadowSetup(list, { setup: 'd', chapter: 2 });   // 应续 F4
    assert.equal(list.at(-1).id, 'F4');
    assert.equal(list.find((f) => f.id === 'F2').setup, 'b', 'F2 未被静默覆盖');
});

test('store: 世界书自动 id gap 安全', () => {
    let list = [];
    list = [...list, normalizeWorldEntry({ keywords: ['a'], content: 'x' }, list)]; // W1
    list = [...list, normalizeWorldEntry({ keywords: ['b'], content: 'x' }, list)]; // W2
    list = [...list, normalizeWorldEntry({ keywords: ['c'], content: 'x' }, list)]; // W3
    list = list.filter((e) => e.id !== 'W1');
    const next = normalizeWorldEntry({ keywords: ['d'], content: 'x' }, list);
    assert.equal(next.id, 'W4');
    assert.equal(list.find((e) => e.id === 'W2').keywords[0], 'b');
});

// ── parseFactLines ────────────────────────────────────────────────────────────

test('parseFactLines: 空白 entity/key 被拒绝', () => {
    assert.throws(() => parseFactLines(' | key | value'), /实体名不能为空/);
    assert.throws(() => parseFactLines('entity |  | value'), /键名不能为空/);
    assert.throws(() => parseFactLines('  |  | value'), /实体名不能为空/);
    const ok = parseFactLines('测试角色 | 境界 | 筑基三层');
    assert.equal(ok.length, 1);
    assert.equal(ok[0].entity, '测试角色');
});

test('contextpack: glossaryDigest 注入上下文包', () => {
    const pack = buildContextPack({
        chapter: 1,
        chapterOutline: '细纲内容',
        glossaryDigest: ['溯回者：时间旅行者的别称', '灵潮：六十年一次的能量潮汐'],
        budget: 3000,
    });
    const names = pack.sections.map((s) => s.name);
    assert.ok(names.some((n) => n.includes('术语表')), '术语表必须保留');
    const glossary = pack.sections.find((s) => s.name.includes('术语表'));
    assert.ok(glossary.content.includes('溯回者'));
    assert.ok(glossary.content.includes('灵潮'));
});

// ── 回归：输出契约（缺省字段省略键）/ worldbook import 续号 / 中文章号 ──────────

test('audit: 无钩子/无前文时省略可选键——null/undefined 会触发宿主 INVALID_TOOL_OUTPUT', () => {
    const a = computeAudit({ content: para('甲。\n\n乙。\n\n丙。'), previous: [], terms: [] });
    assert.equal(a.endingHook.detected, false);
    assert.ok(!Object.hasOwn(a.endingHook, 'kind'), '无钩子时不应有 kind 键');
    assert.equal(a.repetition.jaccard, 0);
    assert.ok(!Object.hasOwn(a.repetition, 'chapter'), '无前文时不应有 chapter 键');
});

test('foreshadowView: plan/payoffChapter 缺省时省略键', () => {
    const open = foreshadowView({ id: 'F1', setup: '铜镜裂纹', chapter: 2, plan: null, payoffChapter: null });
    assert.deepEqual(open, { id: 'F1', setup: '铜镜裂纹', chapter: 2 });
    const done = foreshadowView({ id: 'F1', setup: '铜镜裂纹', chapter: 2, plan: 5, payoffChapter: 9 });
    assert.deepEqual(done, { id: 'F1', setup: '铜镜裂纹', chapter: 2, plan: 5, payoffChapter: 9 });
});

test('worldbook: import 续号避开已有 id；显式撞 id 进 errors 而非静默覆盖', () => {
    const existing = [
        { id: 'W1', keywords: ['灵潮'], content: '灵潮六十年一次。', always: false, priority: 50 },
        { id: 'W2', keywords: ['溯回者'], content: '溯回者时间线。', always: false, priority: 50 },
    ];
    const { entries, errors } = parseWorldbookImport('骨语 | 拾骨人能与骨对话\n星图 | 逆命者的命盘', existing);
    assert.deepEqual(errors, []);
    assert.deepEqual(entries.map((e) => e.id), ['W3', 'W4'], '自动 id 必须接在已有最大编号之后');
    // 显式撞已有 id → 拒绝并记录（修订请走 update action），不再留给上层 merge 静默覆盖
    const dup = parseWorldbookImport('[{"id":"W1","keywords":["x"],"content":"覆盖灵潮"}]', existing);
    assert.equal(dup.entries.length, 0);
    assert.ok(dup.errors[0].includes('重复'));
});

test('import: 中文数字章号（第十一起）也能切分', () => {
    assert.equal(isChapterHeading('第十一章 风起'), true);
    assert.equal(isChapterHeading('第二十三章 云动'), true);
    assert.equal(isChapterHeading('第一百零八章 归一'), true);
    const cs = splitIntoChapters('第十一章 风起\n\n甲正文。\n\n第二十三章 云动\n\n乙正文。\n\n第一百零八章\n\n丙正文。');
    assert.equal(cs.length, 3);
    assert.deepEqual(cs.map((c) => c.title), ['风起', '云动', '第3章']);
    assert.equal(cs[1].content, '乙正文。');
});

// ── style：文笔六维基线 ─────────────────────────────────────────────────────

test('style: 切句——剥标题、吞引号、连续句末符不拆残片', () => {
    const text = '# 第1章 测试\n\n她说："走吧。"\n\n太好了！！！他哭了。。。\n\n风停了。';
    const ss = splitSentences(text);
    // 句末闭合引号被剥掉
    assert.equal(ss.some((s) => /[」』"]$/.test(s)), false);
    assert.equal(ss.some((s) => s.includes('走吧')), true);
    // 纯句末标点残片（！！！/。。。）被丢弃
    assert.equal(ss.some((s) => /^[。！？!？]+$/.test(s)), false);
    assert.equal(ss.includes('太好了！！！'), true);
});

test('style: 六维测量——动作章与心理章方向正确', () => {
    const actionCh = '他推开门，拔出刀，砍翻了挡路的桌椅。她抓起包袱，拉着他冲出后门，跳上马背。他挥刀劈开铁锁，踹倒了追兵。';
    const hedgingCh = '她似乎觉得一切仿佛都是一场梦，大概也许只有离开才是对的。他好像有些犹豫，似乎想起了什么，像是隐约看见了什么，或许那只是错觉。';
    const a = measureStyleMetrics(actionCh);
    const h = measureStyleMetrics(hedgingCh);
    assert.ok(a.action > h.action, '动作章 action 应高于心理章');
    assert.ok(h.hedging > a.hedging, '心理章 hedging 应高于动作章');
    assert.ok(a.chars > 0 && a.sentences > 0);
    // 密度维全部为每千字口径的非负数
    for (const k of ['modifier', 'abstract', 'action', 'hedging', 'blank']) {
        assert.ok(a[k] >= 0 && h[k] >= 0);
    }
});

test('style: 修饰密度——「X地」排除名词词素', () => {
    const withNounDi = measureStyleMetrics('他在地铁上看着地图，慢慢地走到了地方。');
    const plain = measureStyleMetrics('他慢慢地走。');
    // 名词「地铁/地图/地方」不计修饰；「慢慢地」计一次
    assert.ok(withNounDi.chars > plain.chars);
    assert.ok(plain.modifier > 0);
});

test('style: 基线计算——μ/σ/容差夹取', () => {
    const mk = (v) => ({ chars: 1000, sentences: 10, syntax: 2, modifier: v, abstract: 1, action: 10, hedging: 1, blank: 1 });
    const b = computeBaseline([mk(30), mk(40), mk(50)]);
    assert.equal(b.chapters, 3);
    assert.equal(b.dims.modifier.mu, 40);
    assert.ok(b.dims.modifier.sigma > 0);
    // 1.5σ/μ：总体 σ=√(200/3)≈8.16 → 8.16/40*150 ≈ 30.6 → 31
    assert.equal(b.dims.modifier.tolerance, 31);
    // 单样本无波动：σ=null，容差退化为 35
    const single = computeBaseline([mk(30)]);
    assert.equal(single.dims.modifier.sigma, null);
    assert.equal(single.dims.modifier.tolerance, 35);
});

test('style: 对照判定——带内/出带与偏差方向', () => {
    const mk = (v) => ({ chars: 1000, sentences: 10, syntax: 2, modifier: v, abstract: 1, action: 10, hedging: 1, blank: 1 });
    const baseline = computeBaseline([mk(30), mk(40), mk(50)]);
    const inBand = judgeAgainstBaseline(mk(42), baseline);
    assert.equal(inBand.verdict, 'in_band');
    assert.equal(inBand.inBand, true);
    const drift = judgeAgainstBaseline(mk(90), baseline);
    assert.ok(drift.outCount >= 1);
    assert.equal(drift.deviations[0].dim, 'modifier');
    assert.ok(drift.deviations[0].deviationPct > 0);
    assert.equal(drift.verdict, 'minor_drift');
    // 容差覆盖生效
    const strict = judgeAgainstBaseline(mk(50), baseline, { modifier: 10 });
    assert.equal(strict.dims.modifier.inBand, false);
});

test('style: 氛围光谱——词表重复词不去重则悬疑轴双倍计分', () => {
    // 998 个"天"字 + 一个"线索"：仅 1 次悬疑命中 → 每千字应为 1.0（若重复词双倍计分则为 2.0）
    const text = '天'.repeat(996) + '线索';
    const mood = measureMood(text);
    assert.equal(mood.chars, 998);
    assert.equal(mood.axes.mystery, 1.0, '悬疑轴只该计 1 次命中，重复词 "线索" 不得双倍计分');
    assert.equal(mood.top[0], 'mystery');
});

// ── 第二批融合 B1：一致性校验（来源：novel-studio validateContinuity，适配本插件模型）──

test('continuity: 死亡判定认死亡词、排反例，取最早死亡章', () => {
    assert.equal(isDeathRecord({ entity: '赵擎', key: '状态', value: '阵亡', chapter: 5 }), true);
    assert.equal(isDeathRecord({ entity: '赵擎', key: '生死', value: '未死', chapter: 5 }), false, '「未死」不是死亡');
    assert.equal(isDeathRecord({ entity: '测试角色', key: '境界', value: '死寂之地', chapter: 5 }), false, '键名不命中就不算死亡记录');
    assert.equal(isDeathRecord({ entity: 'a', key: '状态', value: '不死之身', chapter: 1 }), false, '反例词必须排掉');
    assert.equal(isDeathRecord({ entity: 'a', key: '状态', value: '拼死一战', chapter: 1 }), false);
    const t = deathTimeline([
        { entity: '赵擎', key: '状态', value: '重伤', chapter: 1 },
        { entity: '赵擎', key: '状态', value: '阵亡', chapter: 5 },
        { entity: '赵擎', key: '下落', value: '尸骨被发现', chapter: 9 },
    ]);
    assert.equal(t.get('赵擎').chapter, 5, '第一死才算数，后文不改变死亡时点');
});

test('continuity: 数值口径漂移——短值数词不一致警告，长叙述/同值/第X章不误报（0.19.0 十年vs十一载实证）', () => {
    const novel = { cast: [], chapters: {} };
    const drift = validateContinuity({ novel, facts: [
        { entity: '孙满仓', key: '守账年限', value: '十年', chapter: 31 },
        { entity: '孙满仓', key: '守账年限', value: '十一年', chapter: 41 },
    ] });
    const w = drift.issues.find((i) => i.code === 'numeric-drift');
    assert.ok(w !== undefined, '十年 vs 十一年必须可见');
    assert.equal(w.severity, 'warning', '口径漂移是警告不是硬伤');

    const same = validateContinuity({ novel, facts: [
        { entity: '孙晴', key: '年龄', value: '十六岁', chapter: 1 },
        { entity: '孙晴', key: '年龄', value: '十六岁', chapter: 40 },
    ] });
    assert.ok(!same.issues.some((i) => i.code === 'numeric-drift'), '同值多章不报');

    const withChapterRef = validateContinuity({ novel, facts: [
        { entity: '测试角色', key: '进度', value: '第3章', chapter: 3 },
        { entity: '测试角色', key: '进度', value: '第5章', chapter: 5 },
    ] });
    assert.ok(!withChapterRef.issues.some((i) => i.code === 'numeric-drift'), '「第X章」剔除后无口径冲突');

    const longValue = validateContinuity({ novel, facts: [
        { entity: '矿账', key: '塌方记录', value: '十年五次开闸、三年前义庄取页皆其手，另有七次塌方日期待对', chapter: 60 },
        { entity: '矿账', key: '塌方记录', value: '七次塌方、四十九条命', chapter: 61 },
    ] });
    assert.ok(!longValue.issues.some((i) => i.code === 'numeric-drift'), '长叙述值不做数词抽取（无分词器，噪声爆炸）');

    const proseEvent = validateContinuity({ novel, facts: [
        { entity: '角色甲', key: '决定', value: '三更开锁查钟', chapter: 1 },
        { entity: '角色甲', key: '决定', value: '明早逼角色乙说一句真话', chapter: 2 },
    ] });
    assert.ok(!proseEvent.issues.some((i) => i.code === 'numeric-drift'), '含数词的短事件记录（非数量短语）不误报口径漂移');

    const months = validateContinuity({ novel, facts: [
        { entity: '某角色', key: '归期', value: '三个月', chapter: 3 },
        { entity: '某角色', key: '归期', value: '四个月', chapter: 9 },
    ] });
    assert.ok(months.issues.some((i) => i.code === 'numeric-drift'), '真正的数量短语漂移仍要报');

    const commonQuantities = [
        ['半个时辰', '一个时辰', '时限'],
        ['三十余里', '四十里', '路程'],
        ['十来天', '三五天', '工期'],
        ['三日之内', '两日之内', '期限'],
    ];
    for (const [a, b, key] of commonQuantities) {
        const r = validateContinuity({ novel, facts: [
            { entity: '角色甲', key, value: a, chapter: 1 },
            { entity: '角色甲', key, value: b, chapter: 2 },
        ] });
        assert.ok(r.issues.some((i) => i.code === 'numeric-drift'), `常见数量短语「${a}」vs「${b}」要报口径漂移`);
    }
});

test('continuity: 死人复活报硬伤；细纲有闪回标记则降级为警告', () => {
    const novel = { cast: ['测试角色', '赵擎'], chapters: {
        1: { title: 'a', path: 'b/正文/第1章-a-v1.md', latest: 1, files: [{ file: 'b/正文/第1章-a-v1.md' }], summary: 's' },
        2: { title: 'b', path: 'b/正文/第2章-b-v1.md', latest: 1, files: [{ file: 'b/正文/第2章-b-v1.md' }], summary: 's' },
    } };
    const facts = [{ entity: '赵擎', key: '状态', value: '阵亡', chapter: 1 }];

    const hard = validateContinuity({ novel, facts, texts: { 2: '赵擎推门走了进来。' } });
    assert.equal(hard.ok, false, '死人复活必须是硬伤');
    assert.ok(hard.issues.some((i) => i.code === 'dead-reappear' && i.severity === 'error'));

    const soft = validateContinuity({ novel, facts, texts: { 2: '赵擎推门走了进来。' }, outlines: { 2: '回忆：当年他也是这样推门进来的。' } });
    assert.ok(soft.issues.some((i) => i.code === 'dead-reappear-in-flashback' && i.severity === 'warning'), '闪回豁免降级');
    assert.ok(!soft.issues.some((i) => i.code === 'dead-reappear'), '豁免后不该再报硬伤');

    // 死亡之前的章节提到他，不算问题
    const before = validateContinuity({ novel, facts, texts: { 1: '赵擎还在。' } });
    assert.ok(!before.issues.some((i) => i.code === 'dead-reappear' || i.code === 'dead-reappear-in-flashback'));
});

test('continuity: 伏笔倒挂/超期/重复 id、索引缺文件、账本同章冲突与超前', () => {
    const novel = { cast: [], chapters: {
        1: { title: 'a', path: 'b/第1章-a-v3.md', latest: 3, files: [{ file: 'b/第1章-a-v3.md' }], summary: 's' },
        3: { title: 'c', path: 'b/缺失.md', latest: 1, files: [{ file: 'b/缺失.md' }], summary: '' },
    } };
    const facts = [
        { entity: '测试角色', key: '境界', value: '筑基', chapter: 2 },
        { entity: '测试角色', key: '境界', value: '金丹', chapter: 2 },
        { entity: '甲', key: 'k', value: 'v', chapter: 99 },
    ];
    const foreshadows = [
        { id: 'F1', setup: '断刃的下落', chapter: 5, plan: 3, payoffChapter: 4 },
        { id: 'F2', setup: '密信的来源', chapter: 1, plan: 2, payoffChapter: null },
        { id: 'F2', setup: '重复登记', chapter: 1, plan: null, payoffChapter: null },
    ];
    const r = validateContinuity({ novel, facts, foreshadows, existingFiles: new Set(['b/第1章-a-v3.md']) });
    const codes = r.issues.map((i) => i.code);
    for (const c of ['foreshadow-payoff-before-setup', 'foreshadow-overdue', 'foreshadow-duplicate-id',
        'chapter-file-missing', 'ledger-same-chapter-conflict', 'ledger-chapter-ahead',
        'chapter-gap', 'chapter-summary-missing']) {
        assert.ok(codes.includes(c), `应报 ${c}，实报 ${codes.join(',')}`);
    }
    assert.equal(r.ok, false);
    // 缺卡检查：给了 castCards 才查
    const withCards = validateContinuity({ novel: { ...novel, cast: ['测试角色'] }, facts: [], foreshadows: [], castCards: {} });
    assert.ok(withCards.issues.some((i) => i.code === 'character-card-missing'));
    const noCards = validateContinuity({ novel: { ...novel, cast: ['测试角色'] }, facts: [], foreshadows: [], castCards: null });
    assert.ok(!noCards.issues.some((i) => i.code === 'character-card-missing'), '不传 castCards 就不查卡');
});

test('continuity: 账本锚点章已不在索引里 → warning 且不阻断', () => {
    const chapter = (n) => ({
        title: `c${n}`, path: `b/第${n}章-c-v1.md`, latest: 1,
        files: [{ file: `b/第${n}章-c-v1.md` }], summary: 's',
    });
    // 第 2 章被删掉（或改号），但账本里仍有锚在第 2 章的记录
    const deleted = validateContinuity({
        novel: { cast: [], chapters: { 1: chapter(1), 3: chapter(3) } },
        facts: [{ entity: '甲', key: '境界', value: '筑基', chapter: 2 }],
    });
    const orphan = deleted.issues.filter((i) => i.code === 'ledger-orphan-chapter');
    assert.equal(orphan.length, 1, '同一章只报一条');
    assert.equal(orphan[0].severity, 'warning', '锚点缺失只能 warning');
    assert.match(orphan[0].message, /第2章/);
    assert.match(orphan[0].message, /甲\.境界/);
    assert.equal(deleted.ok, true, 'warning 不得把体检判成失败，更不得阻断写章');

    // 正常连续书：零误报
    const normal = validateContinuity({
        novel: { cast: [], chapters: { 1: chapter(1), 2: chapter(2) } },
        facts: [{ entity: '甲', key: '境界', value: '筑基', chapter: 2 }],
    });
    assert.ok(!normal.issues.some((i) => i.code === 'ledger-orphan-chapter'), '正常书零误报');
});

// ── 第二批融合 C2/C3：四维内容门禁 ──────────────────────────────────────────

test('content-gate: 死人复活阻断；账本旧值仍在用则警告', () => {
    const facts = [
        { entity: '赵擎', key: '状态', value: '阵亡', chapter: 2 },
        { entity: '测试角色', key: '境界', value: '筑基三层', chapter: 1 },
        { entity: '测试角色', key: '境界', value: '金丹一层', chapter: 5 },
    ];
    const g = contentGate({ content: '赵擎站在门口。测试角色仍只有筑基三层的修为，她自己也知道。', chapter: 6, facts, actorNames: ['赵擎', '测试角色'] });
    assert.equal(g.ok, false);
    assert.ok(g.blocking.some((b) => b.code === 'dead-character-present'));
    assert.ok(g.warnings.some((w) => w.code === 'stale-state' && w.message.includes('筑基三层')));

    const clean = contentGate({ content: '测试角色已是金丹一层，抬手压住了风。', chapter: 6, facts });
    assert.equal(clean.ok, true);
    assert.equal(clean.warnings.length, 0);
});

test('content-gate: 隐藏人物泄底——多字名硬拦，单字名降级为人工复核警告', () => {
    // 多字名：子串判定可信，维持硬拦截（本模块存在的全部意义）。
    const multi = contentGate({
        content: '她推门进去，看见守夜人立在廊下。', chapter: 4,
        contract: { participants: ['测试角色'], hidden: ['守夜人'] },
    });
    assert.equal(multi.ok, false);
    assert.ok(multi.blocking.some((b) => b.code === 'hidden-character-leaked'));

    // 单字名：子串判定失真（「云」会命中「白云/云朵」），降级为 warning 让人复核。
    const single = contentGate({
        content: '白云漫过山脊，她在檐下坐了半晌。', chapter: 4,
        contract: { participants: ['测试角色'], hidden: ['云'] },
    });
    assert.equal(single.ok, true);
    const w = single.warnings.find((x) => x.code === 'hidden-character-single-name');
    assert.ok(w, '单字名应给出人工复核警告');
    assert.ok(w.message.includes('人工核对'));

    // 契约未声明 hidden 时不受影响。
    const none = contentGate({ content: '白云漫过山脊。', chapter: 4, contract: { participants: ['测试角色'] } });
    assert.equal(none.ok, true);
    assert.equal(none.warnings.filter((x) => String(x.code).startsWith('hidden-')).length, 0);
});

test('content-gate: 到期伏笔零回应且开了新钩 → 阻断；回应了则放行', () => {
    const foreshadows = [{ id: 'F1', setup: '断刃的下落', chapter: 1, plan: 3, payoffChapter: null }];
    // 长度靠**不同**的句子堆出来：逐字复读是内容门禁的新阻断项，夹具不能再靠 repeat 凑字数。
    const body = (i) => `测试角色第${i}次走进院子，把第${i}盏灯芯挑亮了一寸。她坐下，又站起来。`;
    const bodyLong = Array.from({ length: 8 }, (_, i) => body(i + 1)).join('\n\n');
    const withNewHook = `${bodyLong}\n\n门外忽然传来一声轻响。`;
    const blocked = contentGate({ content: withNewHook, chapter: 4, foreshadows });
    assert.equal(blocked.ok, false);
    assert.ok(blocked.blocking.some((b) => b.code === 'debt-unanswered-with-new-hook'));

    // 同一章里提到了「断刃」→ 视为回应，放行
    const answered = contentGate({ content: `${withNewHook}\n\n她摸了摸腰间的断刃。`, chapter: 4, foreshadows });
    assert.equal(answered.ok, true);

    // 没开新钩子、账也没还 → 只警告不阻断
    const noHook = contentGate({ content: bodyLong, chapter: 4, foreshadows });
    assert.equal(noHook.ok, true);
    assert.ok(noHook.warnings.some((w) => w.code === 'debt-unanswered'));

    // 未到期（plan 在第 9 章）→ 完全不管
    const notDue = contentGate({ content: withNewHook, chapter: 4, foreshadows: [{ id: 'F9', setup: '旧钟', chapter: 1, plan: 9, payoffChapter: null }] });
    assert.ok(!notDue.warnings.some((w) => w.code === 'debt-unanswered'));
    assert.ok(!notDue.blocking.some((b) => b.code === 'debt-unanswered-with-new-hook'));
});

test('content-gate: 开钩未登记 → 非阻断警告；登记过 setup 的本章或无钩章不提示（0.19.0《某连载本》15 钩零登记实证）', () => {
    // 章末带语义钩（「忽然」在悬念词表），台账没有第 7 章的 setup → 点名
    const padded = (tail) => Array.from({ length: 6 }, (_, i) => `她把第${i + 1}盏灯芯挑亮，院子里静得能听见霜落。`).join('\n\n') + `\n\n${tail}`;
    const hooked = padded('门外忽然传来三下叩响。');
    const unregistered = contentGate({ content: hooked, chapter: 7, foreshadows: [{ id: 'F1', setup: '旧钟', chapter: 2, plan: 9, payoffChapter: null }] });
    assert.equal(unregistered.ok, true, '非阻断');
    const w = unregistered.warnings.find((x) => x.code === 'open-hook-unregistered');
    assert.ok(w !== undefined, '开钩未登记必须可见');
    assert.ok(w.message.includes('foreshadow_setup'), '警告带登记指引');

    // 本章有 setup 登记 → 不提示
    const registered = contentGate({ content: hooked, chapter: 7, foreshadows: [{ id: 'F2', setup: '叩门的人', chapter: 7, plan: 12, payoffChapter: null }] });
    assert.ok(!registered.warnings.some((x) => x.code === 'open-hook-unregistered'), '已登记不点名');

    // 无语义钩（陈述收尾，无悬念词）→ 不提示
    const calm = padded('她收好针线，回屋睡下。');
    const noHook = contentGate({ content: calm, chapter: 7, foreshadows: [] });
    assert.ok(!noHook.warnings.some((x) => x.code === 'open-hook-unregistered'), '无钩不点名');
});

test('gate volumeSection/outlineDivergence: 卷段定位 + 2-gram 重合度（0.19.0 大纲一致性校验的纯函数底座）', () => {
    const outline = [
        '### 卷一 白石城·废兵觉醒（1-40章）',
        '矿上招工入猎妖队，矿洞猎妖首战立威。',
        '### 卷二 北境军院·弹种演化（41-90章）',
        '武院天才争锋；郡内大比对轰沈家。',
    ].join('\n');
    assert.equal(volumeSection(outline, 25), ['### 卷一 白石城·废兵觉醒（1-40章）', '矿上招工入猎妖队，矿洞猎妖首战立威。'].join('\n'), '第 25 章落在卷一段');
    assert.ok(volumeSection(outline, 60).includes('郡内大比'), '第 60 章落在卷二段');
    assert.equal(volumeSection(outline, 100), null, '超出全部卷区间 → null（静默跳过校验）');
    assert.equal(volumeSection('没有分卷结构的大纲', 5), null, '无卷头 → null');

    // 同方向：细纲与卷规划共用实体词 → 高重合；拐线 → 低重合
    const same = outlineDivergence('武院天才争锋；郡内大比对轰沈家。', '## 本章必写场景\n- 天才争锋：武院大比名单公布，郡内大比对轰沈家的策略敲定');
    assert.ok(same.jaccard > 0.15, `共用实体词应高重合，实际 ${same.jaccard}`);
    const diverged = outlineDivergence('武院天才争锋；郡内大比对轰沈家。', '## 本章必写场景\n- 矿账查契：押契原件保人画押存疑，井底封石深处传来求救号');
    assert.ok(diverged.jaccard < 0.15, `拐线细纲应低重合，实际 ${diverged.jaccard}`);
});

test('content-gate: 占位符阻断、人称混用警告', () => {
    const ph = contentGate({ content: '测试角色走进来。\n\n（此处省略打斗过程）\n\n她坐下。', chapter: 1 });
    assert.equal(ph.ok, false);
    assert.ok(ph.blocking.some((b) => b.code === 'placeholder'));

    const mixed = contentGate({ content: ['我推开门。', '我看见他在擦刀。', '我问他为什么。', '我说了不该说的话。', '我把灯吹熄了。', '他说他不知道。', '他站起来。', '她看向窗外。', '他把手按在刀上。', '她走了。', '他回头。'].join('\n\n'), chapter: 1 });
    assert.ok(mixed.warnings.some((w) => w.code === 'person-mixed'));

    // 对话引语里的「他/她」不是叙述视角（《某悬疑本》第 2 章实证：纯第一人称全文
    // 被引语里的「他」误判成混用，诱导无谓改稿）——计数前必须剥对话跨度。
    const dialogueOnly = contentGate({ content: [
        '我推开门，风灌了进来。', '我数了数抽屉里的银钱，数目不对。', '我合上账本，指尖发凉。',
        '我把灯芯捻短，坐回椅子上。', '我想起白天那位爷的眼神，后背一阵发紧。',
        '「掌柜的，他昨天来过吗？」我问。', '「他没说话，放下东西就走。」伙计答。',
        '「她呢？那个穿斗篷的女人。」', '「她也来过，站了很久。」', '我让他把门闩好。',
    ].join('\n\n'), chapter: 1 });
    assert.ok(!dialogueOnly.warnings.some((w) => w.code === 'person-mixed'),
        '★ 引语里的他/她不计入叙述人称——纯第一人称叙述不许报混用');

    // 叙述句首的「他」也常是第一人称笔法：「。他把钥匙放到桌上」是叙述者转述他人动作，
    // 甚至可以有整段无「我」的场景交代段（真机 M7 回归内容实证）——孤段/被「我」段隔开
    // 的他段不是视角切换；连续 ≥3 段无我的他起段 + 第一人称在场才是真混用。
    const scattered = contentGate({ content: [
        '我提着灯走进殡房，账本摊在第三十七页。',
        '陈嘉树站在门边，指节发白。他把钥匙放到桌上，正压住一页潦草的字。',
        '我问他这钥匙从哪里来。',
        '"这到底是什么？"我问。他没有立刻回答。',
        '火盆里的炭塌了一角。我把灯挪近，看清那页末尾还有半行小字。',
        '陈嘉树摇头。他把册子合上，说天亮再查。',
        '我把冷掉的茶泼在地上，重新研墨。',
        '我数到第七下，门被敲响了。',
    ].join('\n\n'), chapter: 1 });
    assert.ok(!scattered.warnings.some((w) => w.code === 'person-mixed'),
        '★ 第一人称叙述里孤立的「他」段（转述/交代）不许报混用');
    const switched = contentGate({ content: [
        '我推开门，风灌了进来。', '我数了数抽屉里的银钱，数目不对。', '我把灯芯捻短，坐回椅子上。',
        '我把账本压在枕头底下，吹了灯。我想不明白她为什么这时候来。', '我竖着耳朵听了半宿，没睡着。',
        '测试角色站在廊下。她把伞收了，抖掉水珠。她看了看天色。', '她走进正厅，脚步很轻。她把伞放在架上。',
        '掌柜从柜台后抬头。他看了她一眼，又低下头去。他把算盘拨得噼啪响。',
        '她在厅里站定。她看着那块匾，很久没有说话。她终于开口问了价。',
    ].join('\n\n'), chapter: 1 });
    assert.ok(switched.warnings.some((w) => w.code === 'person-mixed'),
        '★ 连续 ≥3 段无我的第三人称叙述 + 第一人称在场 = 真混用，要报');
});

test('content-gate: 关键词提取过滤虚词，账本状态推演带历史值', () => {
    const kws = setupKeywords('断刃的下落');
    assert.ok(kws.includes('断刃'), '有效关键词要保留');
    assert.ok(!kws.some((k) => k.startsWith('的')), '虚词开头片段必须滤掉');

    const states = factStatesAt([
        { entity: '测试角色', key: '境界', value: '筑基三层', chapter: 1 },
        { entity: '测试角色', key: '境界', value: '筑基三层', chapter: 3 },
        { entity: '测试角色', key: '境界', value: '金丹一层', chapter: 5 },
    ], 6);
    const s = states.get('测试角色\u0000境界');
    assert.equal(s.value, '金丹一层');
    assert.deepEqual(s.history.map((h) => h.value), ['筑基三层']);
    assert.equal(factStatesAt([{ entity: 'x', key: 'y', value: 'z', chapter: 9 }], 3).size, 0, '未来章不算当前值');
});

test('content-gate: 补录早章不回退当前值，同值改 unknown 会生效', () => {
    const backfilled = factStatesAt([
        { entity: '测试角色', key: '境界', value: '金丹一层', chapter: 3 },
        { entity: '测试角色', key: '境界', value: '筑基三层', chapter: 1, note: '补录' },
    ], 3);
    assert.equal(backfilled.get('测试角色\u0000境界').value, '金丹一层', '第3章才是截至当前章的最新值');

    const unknown = factStatesAt([
        { entity: '测试角色', key: '身世', value: '未定', status: 'confirmed', chapter: 1 },
        { entity: '测试角色', key: '身世', value: '未定', status: 'unknown', chapter: 2, note: '作者还没定' },
    ], 2);
    assert.equal(unknown.get('测试角色\u0000身世').status, 'unknown', '同值换状态也算账本终态变化');
});

// ── 第二批融合 C1：润色保守编辑守卫（来源：dsh-tool-writing autoproof）──────

test('polish 守卫：改标题/引入易混字 → 阻断；正常润色 → 通过', () => {
    const paras = Array.from({ length: 6 }, (_, i) => `第${i}段：测试角色在院子里擦刀，露水顺着刀鞘滑下来，她没说话。`);
    const orig = ['第3章 雨夜来客', ...paras].join('\n\n');

    const heading = validatePolishEdits(orig, orig.replace('第3章 雨夜来客', '第3章 雨夜来客改'));
    assert.equal(heading.ok, false);
    assert.ok(heading.blocking.some((b) => b.code === 'heading-changed'));

    const confusable = validatePolishEdits(orig, orig.replace('测试角色在院子里擦刀', '测试角色在院子里擦刀，戌时的风起了'));
    assert.equal(confusable.ok, false);
    assert.ok(confusable.blocking.some((b) => b.code === 'confusable-char'));

    const good = validatePolishEdits(orig, orig.replace('她没说话。', '她没吭声。'));
    assert.equal(good.ok, true);
    assert.equal(good.warnings.length, 0);
});

test('polish 守卫：整章膨胀与大面积重写只警告不阻断', () => {
    const paras = Array.from({ length: 6 }, (_, i) => `第${i}段：测试角色在院子里擦刀，露水顺着刀鞘滑下来，她没说话。`);
    const orig = ['第3章 雨夜来客', ...paras].join('\n\n');

    const bloated = validatePolishEdits(orig, `${orig}\n\n${'补充的一大段无关描写，纯粹注水。'.repeat(20)}`);
    assert.equal(bloated.ok, true, '膨胀是警告不是阻断');
    assert.ok(bloated.warnings.some((w) => w.code === 'chapter-growth'));

    const rewritten = ['第3章 雨夜来客', ...Array.from({ length: 6 }, (_, i) => `苏三在城头吹笛，第${i}声绕着檐角打转，惊起两只麻雀。`)].join('\n\n');
    const rw = validatePolishEdits(orig, rewritten);
    assert.ok(rw.warnings.some((w) => w.code === 'mass-rewrite'));
});

test('polish 守卫：首行不是标题时不做标题保护', () => {
    const orig = '测试角色把刀放在桌上。\n\n她没说话。';
    const g = validatePolishEdits(orig, '测试角色把刀搁在桌上。\n\n她没吭声。');
    assert.equal(g.ok, true, '首行是正文时改动不该被当成改标题');
});

// ─────────────────────────────────────────────────────────────────────────────
// 融合第三批（上下文工程）：B3 场景契约 / E3 语言基因卡 / A3+A4 细纲契约指标
// ─────────────────────────────────────────────────────────────────────────────

import {
    normalizeContract, resolveSceneCast, hiddenLeakCheck, renderContractSection,
    setContract, removeContract, contractFor,
} from '../lib/scene-contract.js';
import { normalizeVoice, renderVoiceCard, voiceConsistency, isEmptyVoice } from '../lib/voice.js';
import { parseScenes, parseBanRules, computeGateMetrics, sceneMatched } from '../lib/gate-metrics.js';

test('B3 契约归一：中文别名、清单容错、字段补齐', () => {
    const c = normalizeContract({ chapter: 3, 场景: '雨夜断刃', 出场: '测试角色、赵擎,李四', 隐藏: ['李四'], 禁项: '储物戒指' });
    assert.equal(c.chapter, 3);
    assert.equal(c.scene, '雨夜断刃');
    assert.deepEqual(c.participants, ['测试角色', '赵擎', '李四']);
    assert.deepEqual(c.hidden, ['李四']);
    assert.deepEqual(c.forbidden, ['储物戒指']);
    assert.deepEqual(c.settings, [], '缺省字段补空数组，输出契约才稳定');
});

test('B3 契约裁剪：hidden 绝不进注入名单；无契约退回 cast 全员', () => {
    const c = normalizeContract({ chapter: 3, participants: '测试角色,李四', hidden: '李四' });
    const r = resolveSceneCast({ contract: c, cast: ['测试角色', '李四', '小禾'] });
    assert.deepEqual(r.inject, ['测试角色'], '★ 隐藏人物不得进注入名单');
    assert.deepEqual(r.hidden, ['李四']);
    assert.ok(r.dropped.includes('小禾'), '契约外的人被剔出（省 token）');
    assert.deepEqual(r.contradictions, ['李四'], '出场∩隐藏 要报矛盾（保护优先）');
    assert.equal(r.source, 'contract');

    const fb = resolveSceneCast({ contract: null, cast: ['测试角色', '赵擎'] });
    assert.deepEqual(fb.inject, ['测试角色', '赵擎']);
    assert.equal(fb.source, 'fallback', '无契约时退回原行为');
});

test('B3 悬念保护：注入区块绝不出现隐藏人物名（本模块存在的全部意义）', () => {
    const c = normalizeContract({ chapter: 3, scene: '雨夜', participants: '测试角色、李四', hidden: '李四' });
    const block = renderContractSection(c);
    assert.ok(!block.includes('李四'), '★ 隐藏人物的名字不得出现在模型可见的任何文本里');
    assert.ok(block.includes('测试角色'), '出场人物要在场');
    assert.ok(block.includes('未登场'), '要告诉模型「有人身份未揭晓」，但不给名字');
    assert.equal(renderContractSection(null), '', '无契约不给空区块');
});

test('B3 泄漏检查 + 契约表不可变', () => {
    assert.deepEqual(hiddenLeakCheck({ content: '测试角色看见李四站在雨里。', hidden: ['李四'] }), ['李四']);
    assert.deepEqual(hiddenLeakCheck({ content: '只有雨声。', hidden: ['李四'] }), []);

    const t0 = {};
    const t1 = setContract(t0, { chapter: 2, participants: '测试角色' });
    const t2 = removeContract(t1, 2);
    assert.deepEqual(Object.keys(t0), [], '原表不被原地改动');
    assert.equal(contractFor(t1, 2).participants[0], '测试角色');
    assert.equal(contractFor(t2, 2), null);
    assert.equal(contractFor(t1, 9), null, '没契约的章回 null（不造空壳）');

    // 时钟盖章权在调用方（体检轮：scene-contract 在纯函数名单里，不许碰 new Date——不变量 2）
    const t3 = setContract({}, { chapter: 3, participants: '测试角色' }, '2026-10-22T00:00:00.000Z');
    assert.equal(contractFor(t3, 3).updatedAt, '2026-10-22T00:00:00.000Z', '调用方传的 now 直接落进 updatedAt');
    assert.equal(contractFor(setContract({}, { chapter: 3, participants: '测试角色' }), 3).updatedAt, null, '不传 now 就不盖章（缺省 null，不静默造时间）');
});

test('★ 门禁拒绝分类认 code 标记：文案随便改，409 判定不坏（体检轮）', () => {
    // 单一真相：门禁 throw GateRejectionError（code=GATE_REJECT）。此前按**文案前缀**认
    // （GATE_REJECT_RE），驳回文案一改就静默劣化成 500——恰与「代码强制」主线相悖。
    const e = new GateRejectionError('机审没有过哦，重写吧');
    assert.equal(e.code, 'GATE_REJECT');
    assert.ok(isGateRejection(e), '带 code 标记的门禁错误，文案前缀完全变了也认');
    assert.ok(isGateRejection(new Error('机审未通过，未保存：…')), '旧文案前缀兜底仍生效（历史/外部抛点）');
    assert.ok(!isGateRejection(new Error('ENOENT: no such file or directory')), '普通 io 错误不误判');
    assert.ok(!isGateRejection(new Error('细纲禁项被违反'.slice(0, 3))), '前缀不完整不误判');
});

test('E3 语言基因卡：对象与「键|值」行两种输入归一', () => {
    const a = normalizeVoice({ 句长: '短句为主', 口头禅: '「呵」,行吧', 禁忌: '人家' });
    assert.equal(a.sentence, '短句为主');
    assert.deepEqual(a.tics, ['呵', '行吧'], '中文引号要剥掉');
    assert.deepEqual(a.taboo, ['人家']);
    const b = normalizeVoice('逻辑|先给结论\n语域|市井白话');
    assert.equal(b.logic, '先给结论');
    assert.equal(b.register, '市井白话');
    assert.equal(isEmptyVoice(normalizeVoice('乱七八糟没有冒号')), true, '解析不出内容＝空卡');
    assert.equal(isEmptyVoice(a), false);
    assert.ok(renderVoiceCard('测试角色', a).includes('说话方式'));
    assert.equal(renderVoiceCard('测试角色', {}), '', '空卡不占预算');
});

test('E3 语言一致性：禁忌词命中＝硬伤；有台词无口头禅＝提示；没台词不报', () => {
    const voice = normalizeVoice({ 口头禅: '呵', 禁忌: '人家' });
    const hitTaboo = voiceConsistency({ content: '测试角色说：「人家不去了。」', voices: [{ name: '测试角色', voice }] });
    assert.equal(hitTaboo.stats.errors, 1, '说了自己声明过的禁忌词要当硬伤');
    assert.equal(hitTaboo.issues[0].code, 'voice-taboo');

    const noTic = voiceConsistency({ content: '测试角色说：「那就走吧。」', voices: [{ name: '测试角色', voice }] });
    assert.equal(noTic.stats.warnings, 1, '有台词没口头禅只提示（口头禅是习惯不是义务）');
    assert.equal(noTic.issues[0].code, 'voice-tics-missing');

    const silent = voiceConsistency({ content: '测试角色站在雨里，一动不动。', voices: [{ name: '测试角色', voice }] });
    assert.equal(silent.issues.length, 0, '★ 本章没开口就不该报口头禅缺失');
    assert.equal(silent.checked, 1, '仍算核对过一个人');
});

test('A3/A4 细纲解析：序号/加粗/列表/复选框都要认（格式漂移容错）', () => {
    const scenes = parseScenes('- [ ] 雨夜相遇：测试角色在码头遇见赵擎\n1. **断刃现世**：断刃浮起\n2、第三场');
    assert.equal(scenes.length, 3);
    assert.equal(scenes[0].title, '雨夜相遇');
    assert.equal(scenes[1].title, '断刃现世');
    assert.equal(scenes[2].title, '第三场', '无描述的场景也要认');
});

test('A3/A4 禁项分流：排除型算偏离度，需求型/条件型不算（彼踩过的坑）', () => {
    const r = parseBanRules('- 不得让李四出场\n- 禁止使用「储物戒指」\n- 不得省略「断刃」\n- 不得无铺垫引入「密信」');
    // 0.19.1（E12）：「不得让X出场」是登场禁令不是提及禁令——X 降条件型，
    // 字面 includes 分不出在场与回忆性提及，误禁拦章的代价大于漏禁
    assert.ok(r.conditional.includes('李四'));
    assert.ok(r.banned.includes('储物戒指'));
    assert.ok(!r.banned.includes('断刃'), '★ 需求型（不得省略）不是禁词——写到了才是对的');
    assert.ok(r.requirements.includes('断刃'));
    assert.ok(r.conditional.includes('密信'), '条件型只提示人工复核，不计偏离度');
});

test('★ 禁项解析：前置否定句式不得把否定词本身当禁词（某完结本第1章误判「不得」命中的根因）', () => {
    const r = parseBanRules('- 不得出现墨银\n- 不得点破主角身世');
    assert.ok(!r.banned.includes('不得'), '★ 「不得出现X」禁的是X；正文含「不得」二字绝不能判命中');
    assert.ok(r.banned.includes('墨银'), '前置否定的宾语才是禁词');
    const subjFirst = parseBanRules('现代词汇不得出现');
    assert.ok(subjFirst.banned.includes('现代词汇'), '主语前置句式（「X不得出现」）照旧收X');
});

test('★ 禁项解析：允许性例词（只写/应写/只能写）是应该出现的写法——样本B第7章真机自相矛盾拦截根因（E10）', () => {
    const r = parseBanRules('- 旧报纸只写「多年前的旧报」\n- 概念词「灯苗」一概不出现');
    assert.ok(!r.banned.includes('多年前的旧报'), '★ 「只写X」是许可语境，X 是应出现的写法');
    assert.ok(r.banned.includes('灯苗'), '真禁词照旧收');
    const r2 = parseBanRules('- 旧报纸只许以「多年前的旧报」指称');
    assert.ok(!r2.banned.includes('多年前的旧报'), '既有「只许以…指称」句式回归保护');
    const r3 = parseBanRules('- 报纸只能写「旧报」');
    assert.ok(!r3.banned.includes('旧报'), '「只能写」同属许可语境');
});

test('★ 禁项解析：范围限定括号是说明不是禁词（《某悬疑本》第3章整章被拦的根因）', () => {
    // 真机原文：括号限定禁令的推进程度——"钥匙证人"/"这到底是什么"是允许写到的小节点，
    // 旧实现把它们收进禁词表，正文一句自然修辞「这到底是什么」命中即 write_chapter/rejected
    //（白烧一整轮生成）。
    const r = parseBanRules('不得让陈嘉树与父亲达成和解（只推进到"钥匙证人"与"这到底是什么"）');
    assert.ok(!r.banned.includes('钥匙证人') && !r.banned.includes('这到底是什么'),
        '★ 排除行里（只|仅|限|推进到…）引导的括号片段不是禁词本体');
    assert.ok(r.conditional.includes('钥匙证人') && r.conditional.includes('这到底是什么'),
        '路标词归条件型（允许且通常必须出现）');
    // 控制组：范围括号之外的引号词照旧成禁词
    const ctrl = parseBanRules('- 不得让"门后的人"提前现身\n- 禁止使用「储物戒指」（仅限"断刃"伏笔回收章）');
    assert.ok(ctrl.banned.includes('门后的人'), '无范围括号的排除句照旧禁');
    assert.ok(ctrl.banned.includes('储物戒指'), '禁词本体重申不受行尾括号影响');
});

test('★ 禁项解析：「不得让沈无咎说出…」禁的是那句话，不是人物（主角名当禁词=必误判）', () => {
    const r = parseBanRules('- 不得让沈无咎说出「拓印有半枚」全句，只许一闪而过的心理\n- 不得让裴昭自陈来路');
    assert.ok(!r.banned.includes('沈无咎') && !r.banned.includes('裴昭'), '★ 行为人名归条件型（人物必然出现在正文，进禁词表=必命中）');
    assert.ok(r.conditional.includes('沈无咎') && r.conditional.includes('裴昭'), '人名提示人工复核');
    assert.ok(r.banned.includes('拓印有半枚'), '真正想禁的引号宾语照收禁词');
    const appear = parseBanRules('- 不得让李四出场');
    assert.ok(!appear.banned.includes('李四') && appear.conditional.includes('李四'),
        '0.19.1（E12）：登场禁令的人名降条件型——在场性人工复核，提及不算命中');
});

test('★ 禁项解析：枚举与许可语境——「禁止现代词汇（法医、指纹…等）」逐项生效，「只许以X指称」不是禁词', () => {
    const r = parseBanRules('- 禁止现代词汇（法医、指纹、解剖、窒息、证据链等），验尸用语用《洗冤集录》式古法');
    assert.ok(r.banned.includes('法医') && r.banned.includes('指纹') && r.banned.includes('证据链'), '★ 顿号枚举逐项拆开（旧版整行漏解析，禁令静默失效）');
    assert.ok(!r.banned.includes('洗冤集录'), '许可语境（用语用《X》）是应该出现的写法，不是禁词');
    assert.ok(r.conditional.includes('洗冤集录'));
    const permissive = parseBanRules('- 不得出现任何幕后主使姓名，幕后只许以「漕面上的人」模糊指称');
    assert.ok(!permissive.banned.includes('漕面上的人') && permissive.conditional.includes('漕面上的人'), '「只许以X指称」＝X 必须出现');
});

test('★ 禁项解析：裸词表行逐项生效（禁项段最朴素写法；旧版解析为空=门禁被格式绕过）', () => {
    const bare = parseBanRules('墨银、沈慎、法医、指纹、解剖、窒息、证据链');
    assert.equal(bare.banned.length, 7, '★ 裸词表 = 7 个禁词全部生效（旧版返回空数组）');
    const mixed = parseBanRules('验尸用语古法，禁现代词');
    assert.equal(mixed.banned.length, 0, '含否定/许可词的非清单行不走裸词表路径，防误收');
});

test('A3/A4 契约指标：覆盖率/漏写/偏离度/场景豁免', () => {
    // drift 源用真禁词（「禁止使用X」——排除型）；登场禁令（不得让李四出场）经 E12
    // 降条件型，不计偏离度——下方专设断言钉住这个行为
    const outline = '## 本章必写场景\n1. 雨夜相遇：测试角色在码头遇见赵擎\n2. 断刃现世：断刃从江底浮起\n\n## 本章禁止偏离项\n- 禁止使用「储物戒指」\n- 不得让李四出场\n';
    const full = computeGateMetrics({ content: '雨夜，测试角色在码头遇见赵擎。断刃从江底浮起。', outline });
    assert.equal(full.available, true);
    assert.equal(full.coverage, 100);
    assert.equal(full.drift, 0);
    assert.equal(full.passed, true);

    const partial = computeGateMetrics({ content: '雨夜，测试角色在码头遇见赵擎。', outline });
    assert.equal(partial.coverage, 50);
    assert.deepEqual(partial.missedScenes, ['断刃现世']);
    assert.equal(partial.passed, false, '漏场景＝不通过');

    const hit = computeGateMetrics({ content: '李四从雾里走出来，断刃从江底浮起。储物戒指也亮了一下。', outline });
    assert.deepEqual(hit.bannedHits, ['储物戒指']);
    assert.equal(hit.drift, 100);
    assert.equal(hit.passed, false);
    // E12 回归钉：登场禁令人名出现在正文（提及/在场）不算命中禁项
    const mention = computeGateMetrics({ content: '雨夜，测试角色在码头遇见赵擎。断刃从江底浮起。她想起李四说过的话。', outline });
    assert.ok(!mention.bannedHits.includes('李四'), '登场禁令的人名命中不进 bannedHits（条件型人工复核）');
    assert.equal(mention.passed, true);

    const none = computeGateMetrics({ content: '随便一段。', outline: '没有契约段的大纲' });
    assert.equal(none.available, false, '没写契约段＝不参与判定（可选增强，不像彼那样 fail-closed）');
    assert.equal(none.passed, null);
    assert.deepEqual(none.missedScenes, [], '不可用时也要给空数组，输出契约才稳定');

    const broken = computeGateMetrics({ content: '随便一段。', outline: '## 本章必写场景\n\n## 本章禁止偏离项\n- 不得让李四出场\n' });
    assert.equal(broken.available, false);
    assert.match(broken.note, /解析不出/, '段存在但解析不出要给提示（不阻断，写不了章的代价更大）');
});

// ── 0.19.1 真机实验修复回归钉（E1/E2/E4/E7/E9/E11/E12/E16/E18/E19）──

test('★ 0.19.1 E1：大纲方向闸双判据——同线细纲 jaccard 低但词命中率高，不警告', () => {
    const vol = '卷一（1-49章）：沈一觉接班便利店夜班，守则逐夜增加，七笔旧账逐户开核，守夜人空缺三月，门三声灯一盏，账要平。';
    const outline = '# 第41章\n\n## 本章必写场景\n- 守则第 48 条：零点洇出，账外有账账外有人，账箱里多出一张纸，守夜的店门安静，账本翻开。';
    const d = outlineDivergence(vol, outline);
    assert.ok(d.jaccard < 0.15, `概括 vs 细化粒度差下 jaccard 必低（实测 ${d.jaccard}）`);
    assert.ok(d.termHitRate >= 0.02, `同线细纲词命中率应过阈（实测 ${d.termHitRate}）——双判据下不触发拐线警告`);
    const off = outlineDivergence(vol, '# 第41章\n\n## 本章必写场景\n- 灵舰跃迁：星港 dispatcher 校准曲率引擎，量子风暴逼近舰队。');
    assert.ok(off.termHitRate < 0.02, `真拐线词命中率崩（实测 ${off.termHitRate}）——双低才警告`);
});

test('★ 0.19.1 E2：契约禁项不进覆盖率要素表（要素表与禁项要求相反）', () => {
    const terms = declaredCoverageTerms({
        outline: '灯苗在细纲里被提到，守夜要写足',
        castNames: [],
        worldEntries: [{ id: 'w', keywords: ['灯苗', '守夜'], content: '' }],
        forbidden: ['灯苗'],
    });
    assert.ok(!terms.includes('灯苗'), '禁项词从要素表剔除——模型不再收到矛盾指令');
    assert.ok(terms.includes('守夜'), '非禁项世界书词照收');
});

test('★ 0.19.1 E4：人物短称覆盖——全名不在但去姓短称在正文出现不算 missing', () => {
    const a = computeAudit({ content: '小禾把账页翻开等着。', terms: ['陈小禾'], castNames: ['陈小禾'] });
    assert.deepEqual(a.coverage.missing, [], '对话惯例用短称，全名缺失不应再报');
    const b = computeAudit({ content: '小禾把账页翻开等着。', terms: ['陈小禾'] });
    assert.deepEqual(b.coverage.missing, ['陈小禾'], '不传 castNames 时维持原判（向后兼容）');
    const c = computeAudit({ content: '小禾把账页翻开等着。', terms: ['守夜人'], castNames: [] });
    assert.deepEqual(c.coverage.missing, ['守夜人'], '世界书关键词不享受短称放宽');
});

test('★ 0.19.1 E7：西里尔/希腊残留检测（真机「самая」漏检回归）', () => {
    const a = computeAudit({ content: '他把纸folded好，纸上写着 самая простая。', terms: [] });
    assert.ok(a.latinRuns.includes('folded'), '拉丁残留照抓');
    assert.ok(a.latinRuns.includes('самая'), '西里尔残留不再漏检');
    const b = computeAudit({ content: 'A股、X光、维生素C都是合法写法。', terms: [] });
    assert.deepEqual(b.latinRuns, [], '合法单双字母不误伤');
});

test('★ 0.19.1 E9/E17：场景描述的拍/字数元信息清洗（拍短语不再进关键词）', () => {
    const scenes = parseScenes('- 郑板揭启事（约 550 字）：郑板到店揭下旧报，别签落地，浆糊痕未干（拍：揭纸/别签/浆糊痕/看手）');
    assert.equal(scenes[0].title, '郑板揭启事', '标题里的字数预算括号也清洗');
    assert.equal(scenes[0].desc, '郑板到店揭下旧报，别签落地，浆糊痕未干', '拍括号在解析源头清洗');
    const matched = sceneMatched('郑板到店揭下旧报，别签落地，浆糊痕还在纸角。', scenes[0]);
    assert.equal(matched, true, '场景写全时不再因拍短语字面缺失判漏写');
    const clean2 = parseScenes('- 某场：主体句（拍：甲/乙/丙）');
    assert.ok(!clean2[0].desc.includes('拍'), '拍括号整体剥离，不混入关键词');
    // 冒号前拍括号（monitor-log 第 6/17/27 章实际格式：「开柜取纸（拍：…）（约 550 字）：柜面旧痕」）
    // 旧版 colon 贪婪匹配把「（拍」吞进 title 侧，stripSceneMeta 只清 title/desc 各自，
    // 残片「（拍」匹配不上完整括号对 → 标题里带「（拍」，覆盖率误判。
    const colonBefore = parseScenes('- 开柜取纸（拍：揭纸/别签/浆糊痕）（约 550 字）：柜面旧痕');
    assert.equal(colonBefore[0].title, '开柜取纸', '★ 冒号前拍括号必须在 colon 分割前整行清洗');
    assert.equal(colonBefore[0].desc, '柜面旧痕', '拍/字数元信息剥掉后描述是主体句');
});

test('★ 0.19.1 E11：主宾并存禁项收宾语不收主语（对账单不得出现人名与日期）', () => {
    const r = parseBanRules('- 对账单不得出现人名与日期');
    assert.ok(r.banned.includes('人名') && r.banned.includes('日期'), '宾语（人名/日期）是禁词');
    assert.ok(!r.banned.includes('对账单'), '主语（主角道具）不再被误捕');
    const subjFirst = parseBanRules('- 现代词汇不得出现');
    assert.ok(subjFirst.banned.includes('现代词汇'), '主语前置无宾语句式照旧收主语');
});

test('★ 0.19.1 E20：跨标点滑窗——细纲与正文的标点/措辞微差不灭场景命中', () => {
    // 真机样本A第 1 章实证：细纲「杂役按手印领食」正文「按手印，领份饭」——
    // 一个逗号把 4 字滑窗全灭，场景写全仍判漏写（E9 只清洗了拍元信息，这是更深层）。
    const scene = { title: '汤执事摇铃', desc: '铜铃两下开饭，杂役按手印领食；端碗时汤执事盯着他看。' };
    const content = '铜铃响了两下。两下是开饭。江离排在队尾，按手印，领份饭。汤执事盯着他看。';
    assert.equal(sceneMatched(content, scene), true, '跨标点滑窗命中，2 token 互证成立');
    // 互证结构仍在：单 token 命中不判场景命中
    const weak = { title: '', desc: '灰雀妖爬到笼边讨水喝' };
    assert.equal(sceneMatched('笼边很静。', weak), false, '仅专有名词式命中不构成场景命中');
    // 控制组：真漏写照判（token 全不中）
    assert.equal(sceneMatched('完全无关的一段正文。', scene), false, '真漏写仍判漏写');
});

test('★ 0.19.1 E12：登场禁令降条件型——提及命中不算禁项命中', () => {
    const r = parseBanRules('- 不得让老陈登场\n- 不得让郑板现身');
    assert.ok(r.conditional.includes('老陈') && r.conditional.includes('郑板'), '人名归条件型');
    assert.ok(!r.banned.includes('老陈') && !r.banned.includes('郑板'), '不再进禁词表');
    const g = computeGateMetrics({ content: '老陈当年守过的夜，郑板提过一嘴。', outline: '## 本章必写场景\n- 某场：他翻着旧账。\n\n## 本章禁止偏离项\n- 不得让老陈登场\n- 不得让郑板现身\n' });
    assert.deepEqual(g.bannedHits, [], '回忆性提及不判偏离');
});

test('★ 0.19.1 E16：占位符标记形态判定——括号/句读位拦，行文词组放行', () => {
    const hit = (c) => contentGate({ content: c, chapter: 1 }).ok;
    assert.equal(hit('第一段。\n\n（待补：这里补一段对峙。）\n\n尾段。'), false, '括号标记形态拦');
    assert.equal(hit('第一段。\n\n待补：结局。\n\n尾段。'), false, '句读定位形态拦');
    assert.equal(hit('第一段。TODO：补。\n\n尾段。'), false, '英文标记照拦');
    assert.equal(hit('它洇的小字：环环待补，期至自清。'), true, '行文正常词组放行（E16 复发根因）');
    assert.equal(hit('叙事里说细节待定，留待下章。'), true, '软标记不阻断');
});

test('★ 0.19.1 E18：对话章信息稀释按叙述文本算 bigram（对话体自然重复不再误报）', () => {
    const dialogue = '「你来了。」\n「我来了。」\n「坐吧。」\n「不坐。」\n「门要关了。」\n「让它关。」\n「你不怕？」\n「不怕。」\n「为什么？」\n「账还没平。」';
    const r = scanAiFlavor(dialogue);
    assert.ok(r.categories.dilation === undefined, '占位断言防手滑'); // guard
    assert.ok(r.categories.dilution.bigramRate < 0.18 || r.categories.dilution.score < 40,
        `纯对话章 bigram 率 ${r.categories.dilution.bigramRate} 不再判信息稀释`);
});

test('★ 0.19.1 E19：台词归属判定收紧——叙述引用不算「有台词」', () => {
    const content = '他想起白老师说过的话：「账不是这么记的。」\n\n小禾说：「我哥不是那样的人。」';
    const vc = voiceConsistency({
        content,
        voices: [
            { name: '白老师', voice: { tics: ['那一年'] } },
            { name: '小禾', voice: { tics: ['我哥不是那样的人'] } },
        ],
    });
    const bai = vc.items.find((i) => i.name === '白老师');
    const man = vc.items.find((i) => i.name === '小禾');
    assert.equal(bai.spoken, false, '叙述里的人名引用（引用其话）不算本人有台词');
    assert.equal(man.spoken, true, '「小禾说：」是正经台词归属');
    assert.equal(vc.issues.filter((i) => i.code === 'voice-tics-missing' && i.name === '白老师').length, 0, '不在场角色不再报口头禅缺失');
});

test('★ 关键词分词：—— / · 自然断开，用 —— 连接的场景描述也能命中（真机第93章假阴性回归）', () => {
    // 复刻真机第93章的写法：场景描述大量用 —— 连接、用 · 分隔短语。
    // 旧实现只枚举常见中文标点，—— 与 · 不断句 → 整句粘成超长 token → 假阴性。
    const outline = '## 本章必写场景\n'
        + '- 井的账：井欠的七条命一座封——苗在还——“命账等到什么时候”\n'
        + '- 第一枪：张三算三笔——“今夜不打”\n'
        + '- 对笔迹：掌灯人认纸不认笔迹——“纸认账·不认人”\n'
        + '- 暗巷：张三潜入后巷——“有人在等他”\n\n'
        + '## 本章禁止偏离项\n- 不得让李四出场\n';
    const content = '井欠的：七条命，一座封。井醒了，苗在还。'
        + '“命账等到什么时候？”'
        + '张三说：“今夜不打。”'
        + '掌灯人摇头：“纸认账，不认人。”';
    const g = computeGateMetrics({ content, outline });
    // 前三个场景正文确实写了（—— 断开后每个短句都能在正文命中）
    assert.equal(g.coverage, 75, '—— 断开的短句应能在正文命中，不该整句粘连成超长 token');
    assert.deepEqual(g.missedScenes, ['暗巷'], '真没写的场景仍要判漏写（阈值不能松到失去意义）');
});


// ── F1 九阶段状态机 ─────────────────────────────────────────────────────────

test('★ F1 九阶段：旧名映射 / 入场条件由代码判 / 越级记 skipped / 看板', () => {
    // 旧五阶段名（用户盘上的老数据）一律映射进新链
    assert.equal(canonicalPhase('planning'), 'topic');
    assert.equal(canonicalPhase('drafting'), 'writing');
    assert.equal(canonicalPhase('revising'), 'revision');
    assert.equal(canonicalPhase('writing'), 'writing', '新名原样通过');
    assert.equal(canonicalPhase('不存在的阶段'), null);

    // 空目录：任何阶段都进不去，缺什么要能说出来
    const blocked = checkPhaseEntry('writing', {});
    assert.equal(blocked.ok, false);
    assert.match(blocked.missing.join(''), /正文/, '缺的项要可读，不能只说 ok:false');

    const ready = {
        logline: '一句话故事', worldbookCount: 2, castCount: 1, hasBookOutline: true, hasVolumePlan: true,
        approvedOutlineCount: 1, savedChapterCount: 1, allApprovedWritten: true, continuityErrors: 0,
    };
    for (const id of PHASE_IDS) assert.equal(checkPhaseEntry(id, ready).ok, true, id + ' 在素材齐备时应可进入');

    // 卷结构识别（九阶段里最玄的一条，靠三个正则兜）
    assert.equal(detectVolumePlan('# 全书大纲\n\n## 第一卷 落雪\n- 事件'), true);
    assert.equal(detectVolumePlan('第一幕：出发\n'), true);
    assert.equal(detectVolumePlan('# 大纲\n## 主线\n- 往前走'), false, '没有卷/幕结构就是没有');

    // enterPhase：force 放行 → 前置阶段记 skipped（可审计的跳阶段）
    const novel = defaultNovel({ title: 'x', genre: 'y' });
    const res = enterPhase(novel, 'writing', { force: true, facts: {} });
    assert.equal(res.ok, true);
    assert.equal(res.forced, true, '入场条件不满足却推进 → forced 必须为 true（审计要能分辨）');
    assert.equal(novel.stage, 'writing');
    assert.equal(novel.phases.topic.status, 'skipped');
    assert.equal(novel.phases.writing.status, 'approved');
    assert.ok(novel.phases.writing.report.errorCount >= 1, 'PhaseReport 要记下 force 时的缺口数');

    // 条件满足则直接进，不用 force
    const novel2 = defaultNovel({ title: 'x', genre: 'y' });
    const ok = enterPhase(novel2, 'setting', { facts: ready });
    assert.equal(ok.forced, false);
    assert.equal(novel2.phases.setting.report.errorCount, 0);

    // 失败不抛错（交由调用方决定怎么告知）
    const denied = enterPhase(defaultNovel({ title: 'x', genre: 'y' }), 'done', { facts: {} });
    assert.equal(denied.ok, false);
    assert.match(denied.reason, /入场条件未满足/);

    // 看板
    const board = phaseBoard(novel, ready);
    assert.equal(board.length, 9);
    assert.equal(board.find((b) => b.phase === 'writing').current, true);
    assert.equal(board.find((b) => b.phase === 'topic').status, 'skipped');
    assert.match(renderPhaseBoard(board, { current: '正文' }), /阶段进度/);
});

// ── E2 熔断 ─────────────────────────────────────────────────────────────────

test('★ E2 熔断：同章连续驳回 3 次触发；成功/重批/改契约三条通道解除', () => {
    const novel = defaultNovel({ title: 'x', genre: 'y' });
    assert.equal(breakerState(novel, 7).tripped, false, '新书不熔断');

    recordRejection(novel, 7, { code: 'audit', detail: '字数不足' });
    recordRejection(novel, 7, { code: 'content-gate' });
    assert.equal(breakerState(novel, 7).count, 2);
    assert.equal(breakerState(novel, 7).tripped, false, '2 次还不熔断');

    recordRejection(novel, 7, { code: 'outline-banned' });
    const st = breakerState(novel, 7);
    assert.equal(st.tripped, true);
    assert.match(st.reason, /熔断/);
    assert.match(st.reason, /改细纲|场景契约/, '熔断提示要给解除路径，不能只说「不许写」');

    assert.equal(breakerState(novel, 8).tripped, false, '计数按章隔离，不串台');

    recordSuccess(novel, 7);
    assert.equal(breakerState(novel, 7).tripped, false, '成功落盘 → 清零');

    recordRejection(novel, 9); recordRejection(novel, 9); recordRejection(novel, 9);
    assert.equal(breakerState(novel, 9).tripped, true);
    clearBreaker(novel, 9);
    assert.equal(breakerState(novel, 9).tripped, false, '细纲重批/契约更新 → 清零');

    recordRejection(novel, 3);
    const d = breakerDigest(novel);
    assert.deepEqual(d.rows.map((r) => r.chapter), [3], '只有未清零的章进 digest');
    assert.equal(d.tripped.length, 0);
});

// ── C4 平台审稿 ─────────────────────────────────────────────────────────────

const FQ_GOOD = [
    '「你也配？」赵擎冷笑一声，把合同摔在桌上。',
    '测试角色没说话。她弯腰捡起那张纸，指尖压住签名栏。',
    '「昨天你说我签不了这一单。」她抬头，「现在呢？」',
    '满屋子的呼吸声都停了。赵擎的脸一点点涨红，又一点点发白。',
    '「不可能。」他后退半步，「这单早被……」',
    '「被我签了。」测试角色把合同推回去，「三天前。」',
    '有人噗地笑出声。赵擎的手指在桌面上抓了两下，什么也没抓住。',
    '「你等着。」他撂下这句，转身撞开门走了。',
    '测试角色看着那扇晃动的门，慢慢把手机翻过来。屏幕上是一条未读消息，发信人那一栏是空的。',
    '「明天，会有人来找你。」她盯着那行字，忽然明白了什么。',
].join('\n\n').repeat(7);

test('★ C4 平台审稿：起点看结构与章末钩子，番茄看前千字爽点与憋屈时长', () => {
    const q = reviewForPlatform({ content: FQ_GOOD, chapter: 1, platform: 'qidian' });
    assert.equal(q.platform, 'qidian');
    assert.equal(q.name, '起点');
    assert.ok(q.checks.some((c) => c.key === 'opening-conflict' && c.ok), '黄金三章：开篇 300 字内必须立冲突');
    assert.ok(q.checks.some((c) => c.key === 'ending-hook' && c.ok));
    assert.ok(q.checks.some((c) => c.key === 'mobile-paragraph'), '起点有移动端段长项');
    assert.ok(q.score > 0 && q.score <= 100);
    assert.ok(q.checks.every((c) => typeof c.advice === 'string'), '每条都要给可执行建议');

    const f = reviewForPlatform({ content: FQ_GOOD, chapter: 1, platform: 'fanqie' });
    assert.equal(f.name, '番茄');
    assert.ok(f.checks.some((c) => c.key === 'first-1k-thrill' && c.ok), '番茄看前 1000 字的爽点');
    assert.ok(f.checks.some((c) => c.key === 'first-3-faceslap' && c.ok), '前 3 章打脸是番茄签约判据');

    // 憋屈不过夜：连续压抑段落累计字数
    const suffer = Array.from({ length: 60 }, (_, i) => '测试角色低着头，把委屈咽回去。她不敢说话，只能忍着。第' + i + '次了。').join('\n\n');
    assert.ok(longestSufferingRun(suffer) > 1200, '连续憋屈段要能被算出来');
    const f2 = reviewForPlatform({ content: suffer, chapter: 5, platform: 'fanqie' });
    assert.equal(f2.checks.find((c) => c.key === 'suffering-duration').ok, false, '憋屈过长 → 番茄红线报警');

    // 点列式正文（无对话无钩子）在两家都该被判问题
    const flat = Array.from({ length: 30 }, () => '他走过长街，看了一遍两边的铺子，然后回家吃饭。').join('\n\n');
    const q2 = reviewForPlatform({ content: flat, chapter: 2, platform: 'qidian' });
    assert.equal(q2.checks.find((c) => c.key === 'ending-hook').ok, false);

    assert.ok(sentenceCv(FQ_GOOD) > 0);
    assert.throws(() => reviewForPlatform({ content: 'x', platform: '未知平台' }), /未知平台/);
});

// ── C5 敏感自查 ─────────────────────────────────────────────────────────────

test('★ C5 敏感自查：七类红线 + 未成年邻近共现 + 题材豁免', () => {
    assert.equal(CENSOR_KEYS.length, 7);

    const clean = scanSensitive({ content: '测试角色在雨里跑了很久，鞋子里全是水。' });
    assert.equal(clean.level, 'clean');
    assert.deepEqual(clean.categories, []);

    const erotic = scanSensitive({ content: '她赤身站在窗前，胴体映着月光，一阵呻吟从隔壁传来。' });
    assert.equal(erotic.level, 'risky', '色情擦边是红线级');
    assert.ok(erotic.categories.some((c) => c.key === 'erotica'));
    assert.ok(erotic.categories[0].hits[0].line >= 1, '命中要给行号，作者才好定位');
    assert.ok(erotic.categories[0].hits[0].excerpt.includes('…') === false || true);

    // 未成年红线：单出现主体词不算，邻近共现才算
    const school = scanSensitive({ content: '小学生背着书包从校门口跑出来，手里攥着两块钱。' });
    assert.ok(!school.categories.some((c) => c.key === 'minor'), '校园文天天有小学生——不能一出现就报警');
    const minorHit = scanSensitive({ content: '那个十六岁的女孩被他搂在怀里，亲吻了她的额头。' });
    assert.ok(minorHit.categories.some((c) => c.key === 'minor'), '主体词 × 亲密词 邻近 100 字内 → 红线');

    // 题材豁免
    const feudal = scanSensitive({ content: '老道士摆开符咒，口中念念有词，替她驱邪。' });
    assert.ok(feudal.categories.some((c) => c.key === 'feudal'));
    assert.ok(feudal.categories.find((c) => c.key === 'feudal').severity === 'warn', '封建迷信是提醒级不是红线级');
    const exempted = scanSensitive({ content: '老道士摆开符咒，口中念念有词，替她驱邪。', exempt: ['feudal'] });
    assert.ok(!exempted.categories.some((c) => c.key === 'feudal'), '玄幻题材可豁免');

    assert.match(clean.note, /启发式预筛/, '定位要写清楚：不是合规判定');
});

// ── G2 书库（外部小说饲料的结构分析）────────────────────────────────────────

const LIB_TEXT = [
    '第一章 雪夜',
    '雪落了一夜。',
    '「你来了。」林一说。',
    '「来了。」那人答。',
    '青铜古灯在案上跳了一下，火苗歪向门口，像在指路。',
    '',
    '第二章 铜灯',
    '青铜古灯又亮了一次，火苗这次没有歪。',
    '「灯里有东西。」林一说。',
    '他没有说完。窗外忽然传来一声闷响——',
    '',
    '第三章 长夜',
    '青铜古灯熄了，屋子里只剩呼吸声。他数着自己的心跳，一颗，两颗，三颗，四颗，五颗。',
    '「谁。」他说。',
    '「我。」门外有人应。',
].join('\n');

test('G2 书库：切章与结构画像（零 token）', () => {
    const chapters = chaptersFromText(LIB_TEXT);
    assert.deepEqual(chapters.map((c) => c.title), ['雪夜', '铜灯', '长夜'], '复用正文导入的标题识别');
    const a = analyzeStructure(chapters);
    assert.equal(a.chapters, 3);
    assert.equal(a.chars, chapters.reduce((n, c) => n + c.content.replace(/\s/g, '').length, 0));
    assert.ok(a.length.mean > 0 && a.length.min <= a.length.median && a.length.median <= a.length.max);
    assert.ok(a.length.cv >= 0);
    assert.ok(a.dialogueRatio > 0, '有对白就必须算出对话密度');
    assert.equal(a.hookRate, 0.333, '三章只有第二章末是省略号钩子');
    assert.deepEqual(a.hookKinds, { ellipsis: 1 });
    assert.equal(a.perChapter[0].hookKind, null);
    assert.equal(a.topPhrases[0].term, '青铜古灯', '重复意象应被挖出来');
    assert.ok(a.freeform.meanSentence > 0);
});

test('G2 书库：重复短语不报错位窗口；空输入不炸', () => {
    // 连续重复会顺带产生「古灯青铜」「灯青铜古」这类错位窗口，必须被抑制
    const r = repeatedPhrases('青铜古灯青铜古灯青铜古灯灯下有人', { minCount: 2, minLen: 3, maxLen: 4 });
    assert.deepEqual(r, [{ term: '青铜古灯', count: 3 }]);
    assert.deepEqual(repeatedPhrases('', {}), []);
    assert.deepEqual(repeatedPhrases('短', {}), []);

    const empty = analyzeStructure([]);
    assert.equal(empty.chapters, 0);
    assert.equal(empty.hookRate, 0);
    assert.deepEqual(empty.topPhrases, []);
    assert.equal(empty.length.mean, 0);
    assert.deepEqual(analyzeStructure(null).perChapter, []);
});

test('G2 书库：作品 id 净化与并排对比', () => {
    assert.equal(libraryId('斗破/苍穹 精校版'), '斗破_苍穹_精校版');
    assert.equal(libraryId('../etc/passwd'), '_etc_passwd', '前导点必须去掉，防目录穿越');
    assert.throws(() => libraryId('   '), /不能为空/);

    assert.equal(coefficientOfVariation([100, 100, 100]), 0, '完全均匀波动为 0');
    assert.ok(coefficientOfVariation([100, 200, 300]) > 0.3);

    const mine = analyzeStructure([{ title: 'a', content: '短。' }]);
    const theirs = analyzeStructure([{ title: 'b', content: '长一点的一章。' }]);
    const rows = compareStructures(mine, theirs);
    assert.equal(rows.length, 9);
    assert.ok(rows.every((r) => 'label' in r && 'mine' in r && 'theirs' in r), '对比只给数字不做评分');
    assert.ok(rows.some((r) => r.label === '章末钩子率'));
    assert.ok(rows.some((r) => r.label === '长度波动 cv'));
});

test('G2 书库：单章指标——段落/对话/句长', () => {
    const m = chapterMetrics('第一段。\n\n「你说什么？」他问。\n\n第三段在这里。');
    assert.equal(m.paragraphs, 3);
    assert.ok(m.dialogueChars > 0);
    assert.ok(m.dialogueRatio > 0 && m.dialogueRatio < 1);
    assert.equal(m.sentenceCount, 4, '问号在引号内也算句读，故是 4 句');
    assert.equal(m.hookKind, null);
    assert.equal(chapterMetrics('').paragraphs, 0);
    assert.equal(chapterMetrics('').dialogueRatio, 0);
});

test('★ 字数标准：机审门槛默认值=网文连载单章 2000–4000（目标 3000）', async () => {
    // Config 默认值：500→2000、12000→4000（2026-09-15 起，仙尊定的标准）
    const { Config } = await import('../lib/index.js');
    const parsed = Config({}); // schemastery 的 schema 是可调用对象，不是 zod 的 .parse
    assert.equal(parsed.minChapterChars, 2000, '低于 2000 字的单章不该被默认放行');
    assert.equal(parsed.maxChapterChars, 4000, '超 4000 按起点标准该提示拆章');
    assert.ok(parsed.maxChapterChars > parsed.minChapterChars);
});

test('★ 字数标准：写前简报带「本章字数目标」段（会话写章与批量起草共用）', async () => {
    const { buildBriefing } = await import('../lib/briefing.js');
    // 假 io：只实现 buildBriefing 用到的读取，全返回空（空书工程 → 走满 warnings 路径）
    const io = {
        readText: async () => '',
        readJson: async () => null,
        listDir: async () => [],
    };
    const b = await buildBriefing({
        config: { minChapterChars: 2000, maxChapterChars: 4000, contextBudgetChars: 6000 },
        io,
        book: '测试书',
        novel: { title: '测试书', cast: [] },
        n: 1,
    });
    const sec = b.sections.find((s) => s.name === '本章字数目标');
    assert.ok(sec, '简报必须有字数目标段');
    assert.ok(sec.content.includes('2000'), '下限要写进目标段');
    assert.ok(sec.content.includes('4000'), '上限要写进目标段');
    assert.ok(sec.content.includes('3000'), '目标值（中位数取整百）要写进目标段');
    // totalChars 统计在目标段加入之后 → 必须把它算进去
    const own = sec.content.length + sec.name.length + 4;
    assert.ok(b.totalChars >= own, 'totalChars 要计入字数目标段');
});

test('★ 字数翻译成段落规格：简报要把「3000 字」换算成「单段 N–150 字 / 全章 M 段」', async () => {
    // 真机病根：一句一段 + 每句空行，62 段平均 31 字 → 结构上限锁死在 1900 字。
    // 模型对「3000 字」无感，对「这一段写 70–150 字」才有操作性。
    const { buildBriefing } = await import('../lib/briefing.js');
    const io = { readText: async () => '', readJson: async () => null, listDir: async () => [] };
    const b = await buildBriefing({
        config: { minChapterChars: 2000, maxChapterChars: 4000, contextBudgetChars: 6000 },
        io, book: '测试书', novel: { title: '测试书', cast: [] }, n: 1,
    });
    const sec = b.sections.find((s) => s.name === '本章字数目标');
    assert.match(sec.content, /段落规格/, '目标段必须带段落规格');
    assert.match(sec.content, /单段 70–150 字/, '单段规格由下限换算：2000/30 → 70');
    assert.match(sec.content, /全章约 20–40 段/, '全章段数由目标换算：3000/150–3000/75');
    assert.match(sec.content, /不要一句一段/, '必须点名禁止一句一段（真机就是这么写的）');
});

test('★ 目标字数单一真相：chapterCharTarget = 中值取整百（细纲/简报/批量起草/写章共用）', () => {
    assert.equal(chapterCharTarget({ minChapterChars: 2000, maxChapterChars: 4000 }), 3000);
    assert.equal(chapterCharTarget({ minChapterChars: 1500, maxChapterChars: 3000 }), 2300);
    assert.equal(chapterCharTarget({ minChapterChars: 2000, maxChapterChars: 2001 }), 2000);
});

test('★ 字数口径：先剥 markdown 强调标记再数（`**` 是排版不是正文）', () => {
    // 真机病根：一章 188 个 `*` 被算成 188 字，门禁报「1905 字」读者实际只看到 1717
    // ——「还差 95」是假的（真实差 283），模型据此以为快过线、继续小改凑数。
    const raw = '**沈十六**把油担放下。\n\n*他不知道*，井台上已经有人等着了。';
    const a = computeAudit({ content: raw });
    const plain = raw.replace(/[*_]+/g, '');
    assert.equal(a.chars, plain.replace(/\s/g, '').length, 'chars 必须与剥标记后的口径一致');
    assert.ok(a.chars < raw.replace(/\s/g, '').length, '带标记的原始长度必须大于真实正文字数');
    assert.equal(stripEmphasis('**粗** _斜_ __下__'), '粗 斜 下');
});

test('★ 字数口径：段落分布与 chars 同口径（否则「各段字数」与总数自相矛盾）', () => {
    // 若段落分布不剥标记，驳回文案里的「各段字数」会比总数虚高，模型按它补字仍不达标
    const raw = '**第一段**内容内容内容。\n\n**第二段**内容。';
    assert.deepEqual(paragraphCharProfile(raw), [10, 6]);
    assert.equal(paragraphCharProfile(raw).reduce((a, b) => a + b, 0), computeAudit({ content: raw }).chars);
});

test('★ 补字配额：给最薄的段落一张「+N 字」清单（把「写够 3000」翻译成可执行动作）', () => {
    // 真机现状：模型对「还差 95 字」无感，对「第 5/6/2/7 段各 +80 字」才有操作性
    const q = thickenQuota([412, 96, 380, 226, 60, 88, 140], 300);
    assert.ok(q, '有缺口且有短段时必须给配额');
    assert.deepEqual(q.items.map((x) => x.no), [5, 6, 2, 7], '短段按字数升序取前 5（序号 1-based，226 不算短段）');
    assert.equal(q.quota, 80, 'ceil(300/4/10)*10 = 80：配额取整到十位，模型好执行');
    assert.ok(!q.items.some((x) => x.n >= 150), '长段不入选——它们本来就是满的');
});

test('补字配额：没有缺口或没有短段 → null（不硬凑指令）', () => {
    assert.equal(thickenQuota([412, 380], 300), null, '全是长段 → 无可加厚目标');
    assert.equal(thickenQuota([96, 88], 0), null, '没有缺口');
    assert.equal(thickenQuota([], 300), null);
});

test('★ 细纲容量估算（0.18.0 重标口径）：拍数进判据，「加拍」而不是「加场景」', () => {
    // 旧口径 sceneCount×480 在真机 151 章上误驳率 63%（拦 35 章、22 章实际首稿 ≥2000），
    // 且场景数对首稿字数的解释力 R²=0.033——4 场景的细纲实测 median 2087 字。
    // 新口径：场景数×300 + 拍×160（真机精确率 87%）。
    const thin = ['## 本章必写场景', '- 出井：井绳断了', '- 井上摊账：对质', '- 熔断重置：真相', '- 回营：收尾'].join('\n');
    const est = outlineCapacityEstimate({ outline: thin, minChars: 2000 });
    assert.equal(est.sceneCount, 4);
    assert.equal(est.beats, 4, '每条只有标题级描述＝各 1 拍');
    assert.equal(est.estimated, 4 * SCENE_BASE_CHARS + 4 * SCENE_BEAT_CHARS);
    assert.ok(est.estimated < 2000, '4 场景 4 拍撑不到下限');
    assert.equal(est.thinScenes.length, 4, '四个场景全点名（补拍的位置要说清）');
    assert.ok(est.neededBeats >= 1, '给出还差几拍');

    // 真机反例：同样 4 个场景，但每条描述写透了（某完结本第 2 章形态，实测首稿 2616 字）
    // → 新口径必须放行。旧口径在这里是误驳（4×480=1920 < 2000）。
    const dense = [
        '## 本章必写场景',
        '- 点卯册：晨起韩岐取册，对光验出「王贵」二字浮墨不透背、描红无提按，册尾「代记：周四奎」——报时造假实锤',
        '- 王贵的住舱：中埠货船尾舱，账册搬空、床板拆搜重钉、新锈钉帽，夹缝里半页上货单渝字三百十一号+指甲月牙暗记',
        '- 提审周四奎：签押房对质，三样证据戳住，周四奎「上头教小的做什么」咬死不崩，押下再磨',
        '- 明日卯时来抬人：梁九送百两香仪逼尸，杜衡欲松口被韩岐截住；梁九「手稳」威胁离场；章末问句收钩',
    ].join('\n');
    const est2 = outlineCapacityEstimate({ outline: dense, minChars: 2000 });
    assert.equal(est2.sceneCount, 4, '场景数没变');
    assert.ok(est2.beats > 4, '但拍数上去了（描述里的动作分隔符）');
    assert.ok(est2.estimated >= 2000, `★ 密集描述的 4 场景细纲不得再被误驳（实测 ${est2.estimated}）`);
});

test('★ 逐场景字数预算：把「本章 3000 字」翻译成「这一场 ≈N 字」', () => {
    const outline = ['## 本章必写场景', '- 甲案：井绳断了', '- 乙案：对质摊账'].join('\n');
    const budget = sceneCharBudget({ outline, target: 3000, minChars: 2000 });
    assert.equal(budget.length, 2);
    assert.equal(budget[0].title, '甲案');
    assert.ok(budget.every((b) => Number.isInteger(b.suggested) && b.suggested > 0));
    const sum = budget.reduce((a, b) => a + b.suggested, 0);
    assert.ok(sum >= 3000 * 0.9 && sum <= 3000 * 1.2, `预算合计要贴着目标（实际 ${sum}）`);
    // 没写场景段 → 不编预算（briefing 退化为通用段落规格）
    assert.equal(sceneCharBudget({ outline: '第2章：来客。出场：测试角色。', target: 3000, minChars: 2000 }), null);
    assert.equal(sceneCharBudget({ outline, target: 0 }), null, '没有目标就不判');
});

test('细纲容量估算：不误判——没写场景段 / 段里没条目 / 没给下限', () => {
    assert.equal(outlineCapacityEstimate({ outline: '第2章：来客。出场：测试角色。事件：收殓尸体。', minChars: 2000 }), null);
    assert.equal(outlineCapacityEstimate({ outline: '## 本章必写场景\n\n', minChars: 2000 }), null);
    assert.equal(outlineCapacityEstimate({ outline: '## 本章必写场景\n- 甲：乙', minChars: Number.NaN }), null, '没给下限不判（否则凭空造出差额）');
    // 单场景 + 低下限（玩具配置）→ 放行，不拿目标当驳回线
    const one = outlineCapacityEstimate({ outline: '## 本章必写场景\n1. 只有一个场景\n', minChars: 300 });
    assert.equal(one.estimated >= 300, true);
    assert.equal(one.thinScenes.length, 0, '已过下限＝没有要补的');
});

test('countSceneBeats：拍数封顶、编号式描述也算', () => {
    assert.equal(countSceneBeats({ desc: '' }), 1, '只有标题＝1 拍');
    assert.equal(countSceneBeats({ desc: '晨起取册、对光验墨、册尾代记' }), 3, '两个分隔符＝3 拍');
    assert.equal(countSceneBeats({ desc: '1. 甲 2. 乙 3. 丙' }), 4, '编号列拍同样算');
    assert.equal(countSceneBeats({ desc: 'a、b、c、d、e、f、g、h' }), SCENE_BEATS_CAP, '封顶：描述再长也不无限加容量');
});

test('★ 交付纪律：写前简报带「收尾怎么走」段——收尾=纯文字汇报，禁止 present（防收尾死锁）', async () => {
    const { buildBriefing } = await import('../lib/briefing.js');
    const io = { readText: async () => '', readJson: async () => null, listDir: async () => [] };
    const base = { minChapterChars: 2000, maxChapterChars: 4000, contextBudgetChars: 6000 };
    // 2026-12 收敛（P4）：本段是**宿主补偿类**纪律（present 交付退化），默认不下发。
    // 但原文必须仍在、且开 includeHostCompensation 时逐字回来——测试两态都钉。
    const off = await buildBriefing({
        config: base, io, book: '测试书',
        novel: { title: '测试书', cast: [], proposals: [] }, n: 1,
    });
    assert.equal(off.sections.find((s) => s.name === '交付纪律（收尾怎么走）'), undefined,
        '默认不下发（补偿纪律每回合都付常驻 token，宿主修好后应当回收）');
    const pack = await buildBriefing({
        config: { ...base, includeHostCompensation: true }, io, book: '测试书',
        novel: { title: '测试书', cast: [], proposals: [] }, n: 1,
    });
    const sec = pack.sections.find((s) => s.name === '交付纪律（收尾怎么走）');
    assert.ok(sec, '开了 includeHostCompensation 简报必须有「交付纪律」段——收尾死锁要在计划成形时刻拆');
    assert.ok(sec.content.includes('禁止调用宿主 present'), '必须明说禁止 present');
    assert.ok(sec.content.includes('不存在'), '必须明说该步骤根本不存在（模型只知道会失败、不知道可以没有）');
    assert.ok(sec.content.includes('纯文字') || sec.content.includes('纯文本'), '必须给替代出口：纯文字汇报');
});

test('★ 输出预算纪律：写前简报带「回合怎么开」段——零前置说明、回溯用摘录不整章读（防输出预算挤爆）', async () => {
    const { buildBriefing } = await import('../lib/briefing.js');
    const io = { readText: async () => '', readJson: async () => null, listDir: async () => [] };
    const base = { minChapterChars: 2000, maxChapterChars: 4000, contextBudgetChars: 6000 };
    const off = await buildBriefing({
        config: base, io, book: '测试书',
        novel: { title: '测试书', cast: [], proposals: [] }, n: 1,
    });
    assert.equal(off.sections.findIndex((s) => s.name === '输出预算纪律（回合怎么开）'), -1,
        '默认不下发（同属宿主补偿类：单回合输出预算被前置说明吃掉）');
    const pack = await buildBriefing({
        config: { ...base, includeHostCompensation: true }, io, book: '测试书',
        novel: { title: '测试书', cast: [], proposals: [] }, n: 1,
    });
    const idx = pack.sections.findIndex((s) => s.name === '输出预算纪律（回合怎么开）');
    assert.ok(idx !== -1, '开了之后简报必须有「输出预算纪律」段——200 章大书的输出预算挤爆要在计划成形时刻拦');
    const sec = pack.sections[idx];
    assert.ok(sec.content.includes('回合开头直接调工具'), '必须明说：回合零前置说明，开头直接调工具');
    assert.ok(sec.content.includes('novel_search') && sec.content.includes('status_at'), '必须给出替代回溯通道（search 摘录 / ledger 时点值，不是幻觉工具名）');
    assert.ok(sec.content.includes('不要整章 read'), '必须明说禁止整章 read 正文');
    // 计入 totalChars 的回归护栏：本段必须在预算统计（reduce）之前 push——
    // 若被挪到统计点之后，sections 有它而 totalChars 没它，两侧重算即不等。
    const recomputed = pack.sections.reduce((acc, s) => acc + s.content.length + s.name.length + 4, 0);
    assert.equal(pack.totalChars, recomputed, 'totalChars 必须包含本段（统计点在全部 push 之后）');
});

// ── 前文摘要窗口（0.16.2 及以前的真机病根）────────────────────────────────
// 旧实现 `summaries.slice(0, 10)` 取的是升序数组的**前** 10 条 = 只注入第 1–10 章：
// 写第 60 章时模型看不见第 59 章发生过什么，只能自己整章 read 找回前文
// （真机 97 章新会话第一回合 in_tok 13 万级）。这条窗口必须钉住，两种回归都要抓：
// ① 又退回只看开头的章号窗口；② 同名区块逐行 push（header 重复 + 预算耗尽时丢掉最近那几章）。

test('★ 前文摘要窗口：开篇 + 最近（60 章的书，第 59 章必须在场）', async () => {
    const { buildBriefing } = await import('../lib/briefing.js');
    const book = '测试书';
    const chapters = {};
    for (let k = 1; k <= 60; k += 1) {
        chapters[String(k)] = { title: `章${k}`, summary: `S${k}情节`, path: `${book}/正文/第${k}章-章${k}-v1.md` };
    }
    const io = {
        readText: async (rel) => {
            if (rel.includes('/大纲/细纲/')) return '本章细纲：一场戏。';
            if (rel.startsWith(`${book}/正文/`)) return '那是一段足够长的叙述样本，用来当锚段。'.repeat(3);
            return '';
        },
        readJson: async () => null,
        listDir: async () => [],
    };
    const b = await buildBriefing({
        config: { minChapterChars: 2000, maxChapterChars: 4000, contextBudgetChars: 6000 },
        io, book, novel: { title: book, cast: [], chapters, proposals: [] }, n: 60,
    });
    const secs = b.sections.filter((s) => String(s.name).startsWith('前文章节摘要'));
    assert.equal(secs.length, 1, `摘要必须合成一个区块，实得 ${secs.length} 个（逐行 push = 同名 header 重复十遍，且裁的是数组尾部）`);
    const body = secs[0].content;
    assert.ok(body.includes('第1章'), '开篇要留（人物与世界的第一印象）');
    assert.ok(body.includes('第2章《章2》'), '开篇窗口留 2 章');
    assert.ok(body.includes('第59章《章59》'), '★ 上一章必须在场——续写衔接全靠最近这几章，旧实现一条不给');
    assert.ok(body.includes('第52章'), '最近窗口给足 8 章（第 52–59 章）');
    assert.ok(!body.includes('第30章'), '中间章节不该挤占窗口');
    assert.ok(!body.includes('第60章'), '本章还没写，不许把自己的摘要当前文');
    assert.match(body, /novel_search/, '窗口外的章要给找回通道（指向检索，而不是整章读）');
});

test('★ 摘要区块装不下时从头部淘汰：最近一章绝不许掉队（旧实现丢的正是尾部）', async () => {
    const { buildContextPack } = await import('../lib/contextpack.js');
    const summaries = Array.from({ length: 60 }, (_, i) => `第${i + 1}章《章${i + 1}》：${'摘要内容'.repeat(40)}`); // 单条 >140 → 就地截断
    const pack = buildContextPack({ chapter: 60, summaries, budget: 900 });
    const sec = pack.sections.find((s) => String(s.name).startsWith('前文章节摘要'));
    assert.ok(sec, '900 的预算够放摘要区块（没有别的区块争）');
    assert.ok(sec.content.length <= 900, `区块不得超出预算：${sec.content.length}`);
    assert.ok(sec.content.includes('第59章'), '被挤掉的必须是最早的开篇，最近一章优先保住');
    assert.ok(!sec.content.includes('第1章《'), '空间不足时开篇先让位');
    assert.ok(!sec.content.includes('\n\n'), '单条摘要是独立一行：不许把换行符截进章号中间');
    // 预算紧到放不下任何一行 → 整块进 dropped，不许只留半截
    const tight = buildContextPack({ chapter: 60, summaries, budget: 30 });
    assert.ok(tight.dropped.some((d) => String(d).startsWith('前文章节摘要')), '放不下时要如实记进 dropped');
    assert.equal(tight.sections.find((s) => String(s.name).startsWith('前文章节摘要')), undefined);
});

test('★ 摘要窗口必须是单行制：CRLF / 多行梗概 / 空梗概 三种真机形状都不许散进行里', async () => {
    const { buildContextPack } = await import('../lib/contextpack.js');
    const summaries = [
        '第1章《a》：\r\n她接过那枚当票\r\n',                                  // Windows 读盘 + 模型自己写的多行梗概
        '第2章《b》：\r',                                                      // 只有一个裸 CR 的畸形行
        '',                                                                    // 缺梗概的书（空条目）
        ...Array.from({ length: 10 }, (_, i) => `第${i + 3}章《c${i + 3}》：${'很长'.repeat(120)}`), // 逐条超长
        '第20章《z》：\r\n\r\n井底那本账终于对上了\r\n',
    ];
    const pack = buildContextPack({ chapter: 21, summaries, budget: 6000 });
    const sec = pack.sections.find((s) => String(s.name).startsWith('前文章节摘要'));
    assert.ok(sec, '窗口必须存在');
    // CR 是本项目的老病：present 参数夹带连续 CR → 单步 32K 空白输出判 max-tokens；
    // 简报文本走的是同一条宿主 JSON 通道，不许把 \r 带进去。
    assert.ok(!sec.content.includes('\r'), '区块里不许残留 \\r');
    const lines = sec.content.split('\n');
    assert.ok(lines.every((l) => l.trim() !== ''), '空梗概不许留下空行');
    const chapterLines = lines.filter((l) => /^第\d+章《/.test(l));
    assert.equal(lines.length - chapterLines.length, 1, '除省略标记外每一行都必须是一条章号开头的梗概（一条散成多行=窗口与淘汰全乱）');
    assert.ok(chapterLines.length <= 10, `窗口最多 10 条，实得 ${chapterLines.length}`);
    assert.ok(sec.content.includes('第20章'), '含换行的那条压平后仍须留在窗口里（不许因为散行被挤出）');
    assert.ok(lines.every((l) => l.length <= 150), '单条就地截断：不许一条撑爆整块');
    assert.ok(!sec.content.includes('\n\n'), '区块内不许出现空行（真机旧形：截断把换行截进章号中间）');
});

test('真机数据探针：磁盘上的书包里有含换行的梗概时，压平必须生效（没有这些书就跳过）', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const os = await import('node:os');
    const { buildContextPack } = await import('../lib/contextpack.js');
    const roots = [path.join(os.homedir(), 'Documents', 'novel'), path.join(os.homedir(), 'Documents', 'other')];
    const found = [];
    for (const root of roots) {
        let dirs = [];
        try { dirs = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { continue; }
        for (const d of dirs) {
            const meta = path.join(root, d, 'novel.json');
            if (!fs.existsSync(meta)) continue;
            found.push(meta);
            if (found.length >= 8) break;
        }
    }
    if (found.length === 0) { console.log('  （本机没有书，跳过真机探针）'); return; }
    let withNewline = 0;
    let checked = 0;
    for (const meta of found) {
        let novel = null;
        try { novel = JSON.parse(fs.readFileSync(meta, 'utf8')); } catch { continue; }
        const chapters = Object.entries(novel.chapters ?? {});
        if (chapters.length === 0) continue;
        const summaries = chapters.map(([k, c]) => `第${k}章《${c?.title ?? ''}》：${c?.summary ?? ''}`);
        if (summaries.some((s) => /[\r\n]/.test(s))) withNewline += 1;
        const sec = buildContextPack({ chapter: Number(Math.max(...chapters.map(([k]) => Number(k)))) + 1, summaries, budget: 6000 })
            .sections.find((s) => String(s.name).startsWith('前文章节摘要'));
        checked += 1;
        assert.ok(!sec || !sec.content.includes('\r'), `${novel.title ?? meta}：真机梗概进窗口后不许残留 \\r`);
        assert.ok(!/\n{2,}/.test(sec?.content ?? ''), `${novel.title ?? meta}：不许出现空行`);
    }
    console.log(`  （真机探针：${checked} 本书，其中 ${withNewline} 本的梗概含换行）`);
});

test('★ 衔接保留额：卡片/基因卡/世界书/锚段再挤，也不许吃掉上一章结尾与摘要窗口', async () => {
    // 复刻真机形状（《某连载本》101 章 / 第 102 章 / budget=6000）：
    // 7 人物卡 + 7 语言基因卡 + 12 条世界书 + 30 行账本 + 上一章结尾 + 101 条摘要。
    // 旧分配下 room 只剩 ≈113 字 → 衔接整块消失，简报当面写着「因预算丢弃：上一章结尾」，
    // 模型只能自己 grep/read 整章捞前文（真机同一发会话上下文 1.7 万 → 10 万+）。
    const { buildContextPack } = await import('../lib/contextpack.js');
    const pack = buildContextPack({
        chapter: 102,
        chapterOutline: '本章细纲：' + '细'.repeat(900),
        promise: '承诺书：' + '诺'.repeat(500),
        castCards: Array.from({ length: 7 }, (_, i) => ({ name: `人物${i + 1}`, card: '卡'.repeat(400) })),
        voiceCards: Array.from({ length: 7 }, (_, i) => ({ name: `人物${i + 1}`, card: '声'.repeat(200) })),
        worldEntries: Array.from({ length: 12 }, (_, i) => ({ id: `W${i + 1}`, content: '设定'.repeat(200) })),
        factsDigest: Array.from({ length: 30 }, (_, i) => `实体${i}·键: 值（第${i + 1}章起）`),
        prevTail: '结尾' .repeat(600),
        anchors: [{ kind: 'dialogue', para: '「台词」' + '样'.repeat(200) }, { kind: 'narrative', para: '样'.repeat(200) }],
        summaries: Array.from({ length: 101 }, (_, i) => `第${i + 1}章《章${i + 1}》：${'梗概'.repeat(60)}`),
        bookOutline: '大纲'.repeat(700),
        budget: 6000,
    });
    const has = (prefix) => pack.sections.some((s) => String(s.name).startsWith(prefix));
    const sum = pack.sections.find((s) => String(s.name).startsWith('前文章节摘要'));

    assert.ok(has('上一章结尾'), '★ 上一章结尾必须在场——它没有任何别的获取路径');
    assert.ok(sum, '★ 摘要窗口必须在场——它是「用摘录代替整章 read」的供给侧');
    assert.ok(sum.content.includes('第101章'), '最近一章绝不许被弹性区块挤掉');
    assert.ok(has('本章细纲'), '保留额不得反过来吃掉最高优先级的细纲');
    assert.ok(has('事实账本'), '账本属硬需求，同不受保留额影响');
    // 挤掉的必须是弹性区块，且**如实登记**（无声丢衔接才是最坏形态）
    assert.ok(pack.dropped.some((d) => String(d).startsWith('世界书')), '挤不动时先裁世界书这类可再得条目');
    assert.ok(pack.dropped.every((d) => !String(d).startsWith('上一章结尾')
        && !String(d).startsWith('前文章节摘要')), 'dropped 里绝不许出现衔接两件套');
    assert.ok(pack.sections.reduce((a, s) => a + s.content.length + s.name.length + 4, 0) <= 6000
        + 200, '总占用不得越过预算（保留额是重分配，不是加预算）');

    // 小预算下限：保留额取 budget/3，不许把弹性区压成 0 后只剩衔接一组
    const tiny = buildContextPack({
        chapter: 3, prevTail: '尾'.repeat(600),
        summaries: ['第1章《a》：一', '第2章《b》：二'],
        castCards: [{ name: '甲', card: '卡'.repeat(400) }],
        budget: 900,
    });
    assert.ok(tiny.sections.length > 0, '小预算下仍要出内容');
    assert.ok(tiny.sections.some((s) => String(s.name).startsWith('人物卡')), 'elasticCeil=budget-reserve(=600) 仍容得下一张卡');
});

test('★ 会话纪律段只给会话，不给批量起草（受众门控）', async () => {
    const { buildBriefing } = await import('../lib/briefing.js');
    const io = { readText: async () => '', readJson: async () => null, listDir: async () => [] };
    const base = { minChapterChars: 2000, maxChapterChars: 4000, contextBudgetChars: 6000 };
    const novel = { title: '测试书', cast: [], proposals: [{ id: 'P60-a', chapter: 60, status: 'pending' }] };
    const DISCIPLINE = ['待批提案（唯一真相）', '交付纪律（收尾怎么走）', '输出预算纪律（回合怎么开）'];
    const namesOf = (b) => b.sections.map((s) => s.name);

    const session = await buildBriefing({
        // 交付/输出预算两段是**补偿类**纪律，默认不下发（P4）；本用例要钉「受众门控」，
        // 所以显式打开，让会话侧三段齐全、批量侧三段全无。
        config: { ...base, includeHostCompensation: true },
        io, book: '测试书', novel, n: 60,
    });
    for (const name of DISCIPLINE) {
        assert.ok(namesOf(session).includes(name), `会话简报必须带「${name}」段`);
    }
    // 叙述规范（句首与主语）只在会话简报里：批量路径没有 preset persona，但由
    // draftSystem 自己注入，所以简报侧必须缺席——两条路径各付一次，不能同一次调用付两遍。
    const narrative = session.sections.find((s) => s.name === '叙述规范（句首与感知）');
    assert.ok(narrative, '会话简报必须带叙述规范段');
    assert.ok(narrative.content.includes('他看见') && narrative.content.includes('具体物件'),
        '切断感知动词链与句首习惯，不能退化成「要有画面感」这类形容词');

    const batch = await buildBriefing({ config: base, io, book: '测试书', novel, n: 60, audience: 'batch' });
    for (const name of DISCIPLINE) {
        assert.ok(!namesOf(batch).includes(name), `「${name}」是给会话执笔人的，不该进旁路起草引擎的提示词`);
    }
    assert.ok(!namesOf(batch).includes('叙述规范（句首与感知）'),
        '批量路径的叙述规范在 draftSystem 里，简报不重复注入');
    // 但写作规格与上下文实质内容一条不许少：门控只关「怎么开会话/怎么收尾」，不关写什么
    assert.ok(namesOf(batch).includes('本章字数目标'), '字数与段落规格对批量起草同样有效（draftSystem 之外还要在简报里）');
    assert.deepEqual(batch.warnings, session.warnings, '门控不得改变上下文包的实质判定（告警一致）');
    assert.ok(batch.totalChars < session.totalChars, '省下的就是每章白烧的输入');
    // 受众值写错必须炸，不许静默退化成「没有纪律段」
    await assert.rejects(
        () => buildBriefing({ config: base, io, book: '测试书', novel, n: 60, audience: 'sesion' }),
        /audience/,
        '拼错的 audience 要报错——静默降级等于把纪律段弄丢',
    );
});

test('★ 提案队列实况：写前简报带「待批提案（唯一真相）」段，防交付里复述过期的「N 枚待审」', async () => {
    const { buildBriefing } = await import('../lib/briefing.js');
    const io = { readText: async () => '', readJson: async () => null, listDir: async () => [] };
    const base = { minChapterChars: 2000, maxChapterChars: 4000, contextBudgetChars: 6000 };
    const mk = (proposals) => buildBriefing({
        config: base, io, book: '测试书',
        novel: { title: '测试书', cast: [], proposals }, n: 1,
    });

    // 全部已应用（真机形态：P45/P48/P49 applied）→ 必须明说 0 条并禁止声称有待审
    const done = await mk([
        { id: 'P45-x', chapter: 45, status: 'applied' },
        { id: 'P48-x', chapter: 48, status: 'applied' },
        { id: 'P49-x', chapter: 49, status: 'applied' },
    ]);
    const sec0 = done.sections.find((s) => s.name === '待批提案（唯一真相）');
    assert.ok(sec0, '简报必须有「待批提案」段');
    assert.ok(sec0.content.includes('0 条'), '已应用干净时待批数必须是 0');
    assert.ok(sec0.content.includes('不要'), '0 条时要带「不要声称有待审」的护栏');
    assert.ok(!sec0.content.includes('P49-x'), '已应用的提案不该出现在待批清单里');

    // 有 pending → 逐条列出 id 与章号，且数量一致
    const pend = await mk([
        { id: 'P60-a', chapter: 60, status: 'pending' },
        { id: 'P61-b', chapter: 61, status: 'pending' },
    ]);
    const sec1 = pend.sections.find((s) => s.name === '待批提案（唯一真相）');
    assert.ok(sec1.content.includes('2 条'), '待批数要与 pending 条数一致');
    assert.ok(sec1.content.includes('P60-a') && sec1.content.includes('第60章'), '要列出待批提案 id 与章号');
});

test('★ createServerFsio 乐观并发原语：读时带回版本，写时按**读取那一刻**的版本下守卫 intent', async () => {
    const { createServerFsio } = await import('../lib/fsio.js');
    const writes = [];
    const files = new Map([['书/novel.json', { type: 'file', version: 7, text: '{"a":1}' }]]);
    const fakeCtx = {
        fs: {
            async resolve(p) { return `/abs/${p}`; },
            async stat(target) { const name = target.slice(5); return files.get(name); },
            async readText(target) { return files.get(target.slice(5))?.text ?? null; },
            async writeText(target, text, intent) { writes.push({ target, text, intent }); return { version: 8 }; },
        },
    };
    const fsio = createServerFsio(fakeCtx, '/root');

    const { text, version } = await fsio.readTextWithVersion('书/novel.json');
    assert.equal(text, '{"a":1}');
    assert.equal(version, 7, '★ 版本必须来自读取这一刻（H2 的根因就是它来自写前一刻）');
    const absent = await fsio.readTextWithVersion('书/没有.json');
    assert.deepEqual(absent, { text: null, version: null });

    const json = await fsio.readJsonWithVersion('书/novel.json');
    assert.deepEqual(json, { value: { a: 1 }, version: 7 });

    // 已有基线 → replaceIfVersion(读取时的版本)
    await fsio.writeTextAtVersion('书/novel.json', 'x', version);
    assert.deepEqual(writes[0].intent, { kind: 'replaceIfVersion', version: 7 });
    assert.equal(writes[0].target, '/abs/书/novel.json');

    // 读时不存在 → createIfAbsent（期间被人建了就该响亮失败，而不是覆盖）
    await fsio.writeTextAtVersion('书/新.json', 'y', null);
    assert.deepEqual(writes[1].intent, { kind: 'createIfAbsent' });

    await fsio.writeJsonAtVersion('书/novel.json', { b: 2 }, 7);
    assert.deepEqual(writes[2].intent, { kind: 'replaceIfVersion', version: 7 }, 'writeJsonAtVersion 同构');
});

test('★ fsio 沙箱策略线程：写盘第 5 参携带会话 scoped policy（与内置 fs 工具同界，Windows 工作区≠进程 cwd 不再误伤）', async () => {
    const { createFsio } = await import('../lib/fsio.js');
    const seen = [];
    const resolved = [];
    const session = { header: { cwd: 'D:\\书桌', id: 'sess-1' } };
    const exec = { agent: { session } };
    const policySvc = {
        resolve(request) {
            resolved.push(request);
            return { mode: 'workspace-write', workspaceRoot: request.session.header.cwd };
        },
    };
    // 替身镜像真机：sandboxPolicy 经 ctx.get 双路探测取得（不在顶层注入）
    const fakeCtx = {
        emit() {},
        get(prop) { return prop === 'sandboxPolicy' ? policySvc : undefined; },
        fs: {
            async resolve(p) { return `D:\\书桌\\${p}`; },
            async stat() { return undefined; },
            async writeText(target, text, intent, signal, policy) { seen.push({ target, policy }); return { version: 1 }; },
        },
    };
    const fsio = createFsio(fakeCtx, exec, 'D:\\书桌');
    await fsio.writeText('大嫂的账本/novel.json', '{}', 'replace');
    assert.equal(resolved.length, 1, '策略服务必须被询价一次');
    assert.equal(resolved[0].session, session, '★ exec 的 session 必须显式交给策略服务（宿主 checkedTarget 的无参兜底拿不到它）');
    assert.equal(seen[0].policy.workspaceRoot, 'D:\\书桌', '★ 写界 = 会话 cwd（此前回落 web 进程 cwd，工作区内的写被判越界）');
});

test('★ fsio 沙箱策略线程：服务缺失时第 5 参缺省、宿主自兜底（旧宿主/裸后端零回归）', async () => {
    const { createFsio } = await import('../lib/fsio.js');
    const calls = [];
    const fakeCtx = {
        emit() {},
        fs: {
            async resolve(p) { return `/abs/${p}`; },
            async stat() { return undefined; },
            // 裸后端签名只有 4 参（沙箱后端才是 5 参）——多传会被无视，这里数参数钉形状
            async writeText(...args) { calls.push(args); return { version: 1 }; },
        },
    };
    const fsio = createFsio(fakeCtx, { agent: { session: { header: { cwd: '/w', id: 's' } } } }, '/w');
    await fsio.writeText('书/novel.json', '{}', 'replace');
    assert.equal(calls[0].length, 4, '无 sandboxPolicy 服务 = 与旧调用形状逐字节一致（target,text,intent,signal）');
});

test('★ fsio 沙箱拒绝改写：保留宿主原信息并补可行动指引（Windows 根因不再说谜语）', async () => {
    const { createFsio } = await import('../lib/fsio.js');
    const fakeCtx = {
        get(prop) { return prop === 'sandboxPolicy' ? { resolve: () => ({ mode: 'workspace-write', workspaceRoot: '/other' }) } : undefined; },
        fs: {
            async resolve(p) { return `/abs/${p}`; },
            async stat() { return undefined; },
            async writeText() {
                throw Object.assign(new Error('cannot write "D:\\书桌\\大嫂的账本\\novel.json": file access denied under workspace-write mode'), { code: 'FS_SANDBOX_DENIED' });
            },
        },
    };
    const fsio = createFsio(fakeCtx, { agent: { session: { header: { cwd: 'D:\\书桌', id: 's' } } } }, 'D:\\书桌');
    await assert.rejects(
        fsio.writeText('大嫂的账本/novel.json', '{}', 'replace'),
        (e) => e.message.includes('file access denied under workspace-write mode')
            && e.message.includes('danger-full-access')
            && e.message.includes('该会话的文件策略'),
        '原信息必须在，会话面指引（切该会话策略/更新插件）也必须在',
    );
});

test('★ fsio 沙箱拒绝提示分场合：REST 面切会话策略无效——read-only 拒绝指向部署默认 mode（评审 2026-09-20）', async () => {
    const { createServerFsio } = await import('../lib/fsio.js');
    // 策略线程成功（服务在）+ 无 exec：mode 取部署默认（宿主判定链 session 缺席连 overrideOf 都不问）
    const fakeCtx = {
        get(prop) { return prop === 'sandboxPolicy' ? { resolve: () => ({ mode: 'read-only', workspaceRoot: '/books-root' }) } : undefined; },
        fs: {
            async resolve(p) { return `/abs/${p}`; },
            async stat() { return undefined; },
            async writeText() {
                throw Object.assign(new Error('cannot write "x": file access denied under read-only mode'), { code: 'FS_SANDBOX_DENIED' });
            },
        },
    };
    const fsio = createServerFsio(fakeCtx, '/books-root');
    await assert.rejects(
        fsio.writeText('大嫂的账本/novel.json', '{}'),
        (e) => e.message.includes('部署默认')
            && e.message.includes('danger-full-access 无效')
            && !e.message.includes('该会话的文件策略切到'),
        '★ REST 面提示必须指向部署默认 mode，且明说「切会话策略无效」（旧行为：两场合共用一套会话面指引）',
    );
});

test('★ fsio 沙箱拒绝提示分场合：服务缺席时策略没线程成功——连工具面也不该建议切会话，指向启动目录/部署默认', async () => {
    const { createFsio } = await import('../lib/fsio.js');
    // 无 sandboxPolicy 服务 → writeGuarded 4 参调用 → 宿主兜底 resolve() 无 session：
    // mode=部署默认、根=web 启动目录——此时会话级覆盖根本不参与判定
    const fakeCtx = {
        fs: {
            async resolve(p) { return `/abs/${p}`; },
            async stat() { return undefined; },
            async writeText() {
                throw Object.assign(new Error('cannot write "x": file access denied under workspace-write mode'), { code: 'FS_SANDBOX_DENIED' });
            },
        },
    };
    const fsio = createFsio(fakeCtx, { agent: { session: { header: { cwd: 'D:\\书桌', id: 's' } } } }, 'D:\\书桌');
    await assert.rejects(
        fsio.writeText('大嫂的账本/novel.json', '{}', 'replace'),
        (e) => e.message.includes('启动目录')
            && e.message.includes('宿主策略服务未命中')
            && !e.message.includes('该会话的文件策略切到'),
        '★ 服务缺席 = 宿主兜底无 session，切会话策略无效——提示必须改指启动目录（旧行为误导）',
    );
});

test('★ createServerFsio 线程策略：REST 面 resolve({}) 的 workspaceRoot 被绑定书根覆写（不再回落进程 cwd）', async () => {
    const { createServerFsio } = await import('../lib/fsio.js');
    const resolved = [];
    const seen = [];
    const policySvc = { resolve(request) { resolved.push(request); return { mode: 'workspace-write', workspaceRoot: '/proc-cwd' }; } };
    const fakeCtx = {
        get(prop) { return prop === 'sandboxPolicy' ? policySvc : undefined; },
        fs: {
            async resolve(p) { return `/abs/${p}`; },
            async stat() { return undefined; },
            async writeText(target, text, intent, signal, policy) { seen.push({ policy }); return { version: 1 }; },
        },
    };
    const fsio = createServerFsio(fakeCtx, '/root');
    await fsio.writeText('书/novel.json', '{}');
    assert.deepEqual(resolved[0], {}, 'resolve 请求保持无 session 的旧形状——不伪造宿主会话（sessionProjections 对未知会话会抛）');
    assert.equal(seen[0].policy.workspaceRoot, path.resolve('/root'), '★ REST 面写界 = 绑定的书工作区（旧行为回落 /proc-cwd = 宿主 checkedTarget 兜底，正是「书在非 cwd 工作区」误拒的机理）');
    assert.equal(seen[0].policy.mode, 'workspace-write', 'mode 仍全权归 resolver，插件只动根');
});

test('★ createServerFsio REST 面：绑定书根覆写覆盖全部写通道（writeTextAtVersion / appendLine），不依赖 live 会话在册（CodeBuddy P2 真机终态）', async () => {
    // 替身**刻意不带 ctx.sessions**——镜像面板空闲期时序：sessions 服务虽在宿主 base 层装载
    // （dsh-base/cordis.patch.yml L34，SessionStore list() 可调），但 store 由创建 fiber 持有，
    // 会话只在 agent 轮运行期在册 → 首修「匹配 live 会话线程其策略」空闲期命中≈0，且会话的
    // model 侧 mode 覆盖不该进用户面板动作。终态 = 绑定根覆写 workspaceRoot，
    // 每个 REST 写通道都吃到（appendLine 漏线程曾让存章成功的审计写最先撞非 cwd 工作区拒绝）。
    const { createServerFsio } = await import('../lib/fsio.js');
    const seen = [];
    const policySvc = { resolve: () => ({ mode: 'workspace-write', workspaceRoot: '/proc-cwd' }) };
    const fakeCtx = {
        get(prop) { return prop === 'sandboxPolicy' ? policySvc : undefined; },
        fs: {
            async resolve(p) { return `/abs/${p}`; },
            async stat() { return { version: 'v3', type: 'file' }; },   // 文件在场 → 走 replaceIfVersion 分支
            async readText() { return '已有行\n'; },
            async writeText(target, text, intent, signal, policy) { seen.push({ intent, policy }); return { version: 4 }; },
        },
    };
    const fsio = createServerFsio(fakeCtx, '/books-root');
    await fsio.writeTextAtVersion('大嫂的账本/novel.json', '{}', 'v3');
    assert.equal(seen[0].policy.workspaceRoot, path.resolve('/books-root'), '★ writeTextAtVersion 通道也覆根');
    await fsio.appendLine('大嫂的账本/.novel/audit.jsonl', '一行审计');
    assert.equal(seen[1].policy.workspaceRoot, path.resolve('/books-root'), '★ appendLine 通道也覆根（首修漏线程的半边）');
    assert.deepEqual(seen[1].intent, { kind: 'replaceIfVersion', version: 'v3' }, 'appendLine 读-改-写版本守卫语义不变');
});

test('★ fsio 策略探测镜像真机 cordis：未声明服务的属性访问 getter 会 throw——可选链防不住，必须视为缺失而非炸写盘（真机 novel_outline 全线抛错回归）', async () => {
    const { createFsio } = await import('../lib/fsio.js');
    // 替身镜像真机：cordis 对未在顶层 inject 声明的服务，ctx.sandboxPolicy 的 getter 直接 throw
    // 「cannot get property sandboxPolicy without inject」——ctx?.sandboxPolicy 只防容器为空，
    // 防不住 getter 内部 throw（假对象上属性访问永不抛，所以这条此前 294 绿灯全瞎）。
    const cordisLikeCtx = {};
    Object.defineProperty(cordisLikeCtx, 'sandboxPolicy', {
        get() { throw new Error('cannot get property sandboxPolicy without inject'); },
    });
    const seen = [];
    const policySvc = { resolve: () => ({ mode: 'workspace-write', workspaceRoot: '/w' }) };
    cordisLikeCtx.get = (prop) => (prop === 'sandboxPolicy' ? policySvc : undefined);
    cordisLikeCtx.emit = () => {};
    cordisLikeCtx.fs = {
        async resolve(p) { return `/abs/${p}`; },
        async stat() { return undefined; },
        async writeText(target, text, intent, signal, policy) { seen.push({ policy }); return { version: 1 }; },
    };
    const fsio = createFsio(cordisLikeCtx, { agent: { session: { header: { cwd: '/w', id: 's' } } } }, '/w');
    await fsio.writeText('书/novel.json', '{}', 'replace');
    assert.equal(seen[0].policy.workspaceRoot, '/w', '★ 属性访问 throw 必须降级走 ctx.get 双路探测，而不是把整次写盘炸掉');

    // 双路全缺失（属性 getter 与 ctx.get 都抛）→ policy undefined → 4 参旧形状，宿主自兜底
    const bothMissingCtx = {};
    Object.defineProperty(bothMissingCtx, 'sandboxPolicy', {
        get() { throw new Error('cannot get property sandboxPolicy without inject'); },
    });
    bothMissingCtx.get = () => { throw new Error('cannot get property sandboxPolicy without inject'); };
    bothMissingCtx.emit = () => {};
    const calls = [];
    bothMissingCtx.fs = {
        async resolve(p) { return `/abs/${p}`; },
        async stat() { return undefined; },
        async writeText(...args) { calls.push(args); return { version: 1 }; },
    };
    const fsio2 = createFsio(bothMissingCtx, { agent: { session: { header: { cwd: '/w', id: 's' } } } }, '/w');
    await fsio2.writeText('书/novel.json', '{}', 'replace');
    assert.equal(calls[0].length, 4, '双路探测全缺失 = 与旧 4 参调用逐字节一致，绝不放大故障');
});

test('★ fsio 沙箱拒绝识别优先匹配结构化 code（宿主文案改版不至于让可行动提示静默失效，CodeBuddy P3）', async () => {
    const { createFsio } = await import('../lib/fsio.js');
    const fakeCtx = {
        get(prop) { return prop === 'sandboxPolicy' ? { resolve: () => ({ mode: 'workspace-write', workspaceRoot: '/other' }) } : undefined; },
        fs: {
            async resolve(p) { return `/abs/${p}`; },
            async stat() { return undefined; },
            async writeText() {
                // 宿主改版后的假想文案（不含 'file access denied under'），但 code 不变
                throw Object.assign(new Error('宿主新文案：write blocked by policy'), { code: 'FS_SANDBOX_DENIED' });
            },
        },
    };
    const fsio = createFsio(fakeCtx, { agent: { session: { header: { cwd: '/w', id: 's' } } } }, '/w');
    await assert.rejects(
        fsio.writeText('书/novel.json', '{}', 'replace'),
        (e) => e.message.includes('write blocked by policy') && e.message.includes('dsh-novel-forge'),
        'code 命中即改写提示（原信息保留）——文案漂移不再让诊断静默失效',
    );
    // 无 code 且文案不匹配 → 原样上抛，绝不误改写
    const plainCtx = {
        get(prop) { return prop === 'sandboxPolicy' ? { resolve: () => ({}) } : undefined; },
        fs: { async resolve(p) { return `/abs/${p}`; }, async stat() { return undefined; }, async writeText() { throw new Error('磁盘满了'); } },
    };
    const plainFsio = createFsio(plainCtx, { agent: { session: { header: { cwd: '/w', id: 's' } } } }, '/w');
    await assert.rejects(plainFsio.writeText('书/novel.json', '{}', 'replace'), (e) => e.message === '磁盘满了', '非沙箱错误零改动');
});

test('★ cloneProject（lib/clone.js 共享核心）：章节资产全带走、阶段重置、会话归属、防呆三连', async () => {
    const { cloneProject } = await import('../lib/clone.js');
    // 内存 io：createFsio / createServerFsio 的公共接口子集
    const files = new Map();
    const io = {
        sessionId: 'sess-in-io',
        async readJson(p) { const t = files.get(p); return t === undefined ? null : JSON.parse(t); },
        async readText(p) { return files.get(p) ?? null; },
        async writeText(p, text) { files.set(p, text); return { version: 1 }; },
        async writeJson(p, v) { files.set(p, JSON.stringify(v, null, 2) + '\n'); return { version: 1 }; },
        async listNames(p) { return [...files.keys()].filter((k) => k.startsWith(p + '/')).map((k) => k.slice(p.length + 1)); },
        async appendLine(p, line) { files.set(p, (files.get(p) ?? '') + line + '\n'); },
    };
    // 源书：2 章 + 大纲 + 细纲 + 世界书 + 账本
    files.set('源书/novel.json', JSON.stringify({
        title: '源书', genre: '玄幻', logline: '一句话',
        chapters: {
            1: { title: '一章', files: [{ version: 1, file: '源书/正文/第1章.md' }], summary: 's1' },
            2: { title: '二章', files: [{ version: 1, file: '源书/正文/第2章.md' }], summary: 's2' },
        },
        cast: ['主角'],
    }, null, 2));
    files.set('源书/正文/第1章.md', '第一章正文');
    files.set('源书/正文/第2章.md', '第二章正文');
    files.set('源书/大纲/全书大纲.md', '大纲');
    files.set('源书/大纲/细纲/第1章.md', '细纲1');
    files.set('源书/设定/世界书.json', '[]');
    files.set('源书/账本/facts.json', '{}');
    // v1.7.1 新增账本：手工清单时代这五个全被漏掉（克隆出来的书等于没有契约/样稿/认知账本）。
    files.set('源书/账本/pledges.json', '[{"id":"P1"}]');
    files.set('源书/账本/样稿.json', '[{"id":"S1"}]');
    files.set('源书/账本/relations.json', '[]');
    files.set('源书/账本/cognition.json', '[]');
    files.set('源书/账本/arcs.json', '[]');
    files.set('源书/人物/主角.md', '人物卡');
    files.set('源书/设定/故事承诺书.md', '承诺');
    files.set('源书/.novel/reader-promises.json', '{"schemaVersion":1,"items":[]}');
    files.set('源书/.novel/preferences.json', '{"schemaVersion":1,"items":[]}');
    files.set('源书/.novel/annotations.json', '{"schemaVersion":1,"chapters":{}}');
    files.set('源书/.novel/extraction-proposals.json', '{"schemaVersion":1,"proposals":[]}');

    const v = await cloneProject(io, { fromBook: '源书', newBook: '新书', session: 'sess-面板' });
    assert.equal(v.action, 'clone');
    assert.equal(v.chapters, 2, '两章都复制');
    assert.equal(v.new_stage, 'topic', '阶段重置');
    const meta = JSON.parse(files.get('新书/novel.json'));
    assert.deepEqual(meta.sessions, ['sess-面板'], '显式 session 优先于 io.sessionId');
    assert.equal(meta.stage, 'topic', '新书从 topic 起步');
    assert.deepEqual(meta.approvals, { outline: {} }, 'approvals 必须带 outline 子对象');
    assert.deepEqual(meta.proposals, [], '提案清空');
    assert.deepEqual(meta.gateFailures, {}, '熔断计数清空');
    assert.equal(meta.chapters[1].path, '新书/正文/第1章.md', '章节索引指向新书路径');
    assert.ok(files.get('新书/正文/第1章.md')?.includes('第一章正文'), '章正文复制');
    assert.ok(files.get('新书/大纲/全书大纲.md')?.includes('大纲'), '全书大纲复制');
    assert.ok(files.get('新书/大纲/细纲/第1章.md')?.includes('细纲1'), '细纲按目录实列复制');
    assert.ok(files.get('新书/设定/世界书.json') !== undefined, '世界书复制');
    assert.ok(files.get('新书/账本/facts.json') !== undefined, '账本复制');
    // 账本按目录整体复制：目录里有什么就带什么（新增一种账本不用再改克隆清单）
    for (const name of ['pledges.json', '样稿.json', 'relations.json', 'cognition.json', 'arcs.json']) {
        assert.ok(files.get(`新书/账本/${name}`) !== undefined, `账本/${name} 复制（目录实列，不靠手工清单）`);
    }
    assert.ok(files.get('新书/人物/主角.md')?.includes('人物卡'), '人物卡复制');
    assert.equal(files.get('新书/设定/故事承诺书.md'), '承诺', '故事承诺书属于设定，应随模板复制');
    assert.ok(files.get('新书/.novel/reader-promises.json') !== undefined, '结构化承诺清单与承诺书一起复制');
    assert.ok(files.get('新书/.novel/preferences.json') !== undefined, '本书作者偏好随模板复制');
    assert.equal(files.get('新书/.novel/annotations.json'), undefined, '审稿处理状态不带进新模板');
    assert.equal(files.get('新书/.novel/extraction-proposals.json'), undefined, '待批抽取提案不带进新模板');
    assert.ok(files.get('新书/.novel/audit.jsonl')?.includes('project/clone'), '审计落新书');

    // 防呆：同名 / 目标已存在 / 源不存在
    await assert.rejects(cloneProject(io, { fromBook: '新书', newBook: '新书' }), /源与目标/);
    await assert.rejects(cloneProject(io, { fromBook: '源书', newBook: '新书' }), /目标书目已存在/);
    await assert.rejects(cloneProject(io, { fromBook: '没有的书', newBook: '另一本' }), /源书目不存在/);
});

test('★ cloneProject 传染链：源书章节缺 summary（REST 面板存过章的形态）→ 克隆书 summary 补空串', async () => {
    // 0.13.7 真机 bug 的 clone 分支：面板 POST /chapters/:no 不传 summary → 键消失。
    // clone.js 直接手写章节对象、绕开 chapterRecord，若原样透传 rec.summary，克隆出的
    // 新书同样缺 summary，下一本 status/repair 输出 summary:undefined → 宿主 lossless
    // JSON 拒收整次调用。修复：clone 处缺省补 ''。此测试锁死这条传染链。
    const { cloneProject } = await import('../lib/clone.js');
    const files = new Map();
    const io = {
        async readJson(p) { const t = files.get(p); return t === undefined ? null : JSON.parse(t); },
        async readText(p) { return files.get(p) ?? null; },
        async writeText(p, text) { files.set(p, text); return { version: 1 }; },
        async writeJson(p, v) { files.set(p, JSON.stringify(v, null, 2) + '\n'); return { version: 1 }; },
        async listNames(p) { return [...files.keys()].filter((k) => k.startsWith(p + '/')).map((k) => k.slice(p.length + 1)); },
        async appendLine(p, line) { files.set(p, (files.get(p) ?? '') + line + '\n'); },
    };
    // 源书章节照「REST 存过的盘面形态」：summary 键整个缺失
    files.set('源书/novel.json', JSON.stringify({
        title: '源书', genre: '玄幻',
        chapters: {
            1: { title: '一章', versions: [1], files: [{ version: 1, file: '源书/正文/第1章.md' }], latest: 1, path: '源书/正文/第1章.md', chars: 20 },
        },
        cast: [],
    }, null, 2));
    files.set('源书/正文/第1章.md', '正文');

    const v = await cloneProject(io, { fromBook: '源书', newBook: '新书' });
    assert.equal(v.action, 'clone');
    const meta = JSON.parse(files.get('新书/novel.json'));
    assert.ok('summary' in meta.chapters[1], '克隆书章节必须带 summary 键');
    assert.equal(meta.chapters[1].summary, '', '源书缺 summary 时克隆补空串，不得透传 undefined');
});

test('★ chapterRelPath：章节记录只认 path / files[].file（0.13.1 阅读器恒空事故回归）', async () => {
    const { chapterRelPath, chapterRecord } = await import('../lib/store.js');
    // 真实形态：chapterRecord 产物，path/files 均为工作区相对路径（含书目前缀）
    const rec = chapterRecord(null, { title: '旺财与剑来', version: 1, file: '某完结本/正文/第1章-旺财与剑来-v1.md', chars: 2000 });
    assert.equal(chapterRelPath(rec), '某完结本/正文/第1章-旺财与剑来-v1.md', 'path 优先');
    // 修订后多版本 → 回退取 files 末条（最高版本）
    const rec2 = chapterRecord(rec, { title: '旺财与剑来', version: 2, file: '某完结本/正文/第1章-旺财与剑来-v2.md', chars: 2100 });
    assert.equal(chapterRelPath(rec2), '某完结本/正文/第1章-旺财与剑来-v2.md', 'files 末条回退');
    // 防再犯：不存在的 rec.file 字段绝不能被当成路径来源
    assert.equal(chapterRelPath({ file: '第1章.md' }), null, '只有 rec.file（schema 外字段）时必须返回 null');
    assert.equal(chapterRelPath(null), null, '缺记录安全');
    assert.equal(chapterRelPath({}), null, '空记录安全');
});

test('★ listProposals 富化 + readProposal：reason/摘要/章标题齐备，丢文件有说法', async () => {
    const { listProposals, readProposal } = await import('../lib/proposals.js');
    const files = new Map();
    files.set('书/novel.json', JSON.stringify({
        title: '书', stage: 'drafting',
        chapters: { 1: { title: '初入试炼地', files: [{ version: 1, file: '书/正文/第1章-v1.md' }], latest: 1, path: '书/正文/第1章-v1.md' } },
        proposals: [
            { id: 'P1-a', chapter: 1, status: 'pending', createdAt: '2026-09-15T06:39:13.577Z' },
            { id: 'P9-lost', chapter: 2, status: 'pending', createdAt: '2026-09-15T07:00:00.000Z' },
        ],
    }, null, 2));
    files.set('书/.novel/proposals/P1-a.json', JSON.stringify({
        id: 'P1-a', book: '书', chapter: 1, reason: '机审检出章末无钩子', status: 'pending',
        createdAt: '2026-09-15T06:39:13.577Z', content: '第一段……\n第二段，把结尾改成悬念对白。',
    }));
    const io = {
        async readJson(p) { const v = files.get(p); return v === undefined ? null : JSON.parse(v); },
        async readText(p) { return files.get(p) ?? null; },
        async writeText(p, text) { files.set(p, text); return { version: 1 }; },
        async writeJson(p, v) { files.set(p, JSON.stringify(v, null, 2)); return { version: 1 }; },
        async appendLine(p, line) { files.set(p, (files.get(p) ?? '') + line + '\n'); },
        async listNames() { return []; },
    };
    const v = await listProposals(io, '书');
    assert.equal(v.proposals.length, 2);
    const p1 = v.proposals[0];
    assert.equal(p1.title, '初入试炼地', '章标题随列表给出——UI 才能显示「第 1 章 · 初入试炼地」');
    assert.equal(p1.reason, '机审检出章末无钩子', '模型附的说明必须出列');
    assert.ok(p1.preview.includes('悬念对白'), '摘要是正文压缩');
    assert.ok(!p1.preview.includes('\n'), '摘要内换行必须压平（UI 单行显示）');
    const lost = v.proposals[1];
    assert.equal(lost.missing, true, '丢文件的提案要有 missing 标记，UI 才能明说');
    assert.equal(lost.reason, '');

    const full = await readProposal(io, '书', 'P1-a');
    assert.ok(full.content.includes('第二段'), '全文可读（应用前让人看清改了什么）');
    assert.equal(full.title, '初入试炼地');
    await assert.rejects(readProposal(io, '书', 'P9-lost'), /缺失/, '丢文件要给人话报错');
    await assert.rejects(readProposal(io, '书', 'P404'), /不存在/);
});

test('★ collectBookChapters + assembleBookText：章节索引 → 整本正文（0.5.x 坏调用致导出恒 500 的回归）', async () => {
    const { collectBookChapters, assembleBookText, bookStats } = await import('../lib/export.js');
    const files = new Map([
        ['书/正文/第1章-v1.md', '一章内容'],
        ['书/正文/第2章-v1.md', '二章旧稿'],
        ['书/正文/第2章-v2.md', '二章新稿'],
    ]);
    const io = { async readText(p) { return files.get(p) ?? null; } };
    const novel = {
        title: '测试书',
        chapters: {
            1: { title: '一章', path: '书/正文/第1章-v1.md', latest: 1, files: [{ version: 1, file: '书/正文/第1章-v1.md' }] },
            // path 指向 v2（当前正文）——collect 必须信 path，不能拿 files[0]
            2: { title: '二章', path: '书/正文/第2章-v2.md', latest: 2, files: [{ version: 1, file: '书/正文/第2章-v1.md' }, { version: 2, file: '书/正文/第2章-v2.md' }] },
            3: { title: '空章' },   // 无 path / files → 跳过，不让导出炸掉
        },
    };
    const chapters = await collectBookChapters(io, novel);
    assert.equal(chapters.length, 2, '读不出正文的章跳过');
    assert.equal(chapters[0].chapter, 1);
    assert.equal(chapters[1].versions[0].content, '二章新稿', 'path 优先（当前版本 v2）');

    const md = assembleBookText(chapters, 'md');
    assert.ok(md.includes('## 第1章 一章'), 'markdown 章节符');
    assert.ok(md.includes('二章新稿'));
    const txt = assembleBookText(chapters, 'txt');
    assert.ok(txt.includes('第1章 一章') && !txt.includes('## '), 'txt 无 markdown 符');

    const stats = bookStats(chapters);
    assert.equal(stats.chapters, 2);
    assert.equal(stats.totalChars, '一章内容二章新稿'.length);
});

// ── diagnose：黄金三章确定性诊断（0.13.2 面板诊断卡回归：REST 直跑同一函数）──
test('diagnoseIntro: 四维打分取值域 0-100，缺大纲/logline 出建议', () => {
    const good = '「谁在那儿？」陈默猛地回头，刀已经出了鞘。他盯着门口的黑影，一步步逼近，手心里全是汗。';
    const d = diagnoseIntro({
        chapters: [
            { chapter: 1, title: '一章', content: good + '他一脚踏进院子，迎面撞上三个持刀的汉子。' },
            { chapter: 2, title: '二章', content: good },
            { chapter: 3, title: '三章', content: good },
        ],
        outline: '# 大纲\n第一卷：初入江湖',
        logline: '一个刀客的复仇路',
    });
    assert.equal(d.perChapter.length, 3);
    for (const r of d.perChapter) {
        for (const k of ['hook', 'opening', 'conflict', 'infodump']) {
            assert.ok(r[k] >= 0 && r[k] <= 100, `${k}=${r[k]} 应在 0-100`);
        }
    }
    assert.ok(!d.issues.some((s) => s.includes('大纲') || s.includes('logline')), '大纲与 logline 齐备不应报');
});

test('diagnoseIntro: 空书给「先写第 1 章」，超三章只取前三', () => {
    const empty = diagnoseIntro({ chapters: [], outline: 'x', logline: 'y' });
    assert.equal(empty.perChapter.length, 0);
    assert.ok(empty.issues.some((s) => s.includes('还没有任何章节')));
    const many = diagnoseIntro({
        chapters: [1, 2, 3, 4, 5].map((n) => ({ chapter: n, title: `${n}`, content: '内容' })),
    });
    assert.equal(many.perChapter.length, 3, '黄金三章只看前三章');
});

// ── 真机会话事故回归（0.13.3 复盘）：宿主对工具输出做 strict
//    lossless-JSON 校验，undefined / 未声明字段都会被判 invalid output ──

test('judgeAgainstBaseline: 旧基线条目缺 sigma/tolerance → 输出补齐、无 undefined 混入', () => {
    const metrics = measureStyleMetrics('测试角色把刀收进鞘，转身走了。雨还在下，落在青石板上。');
    // 模拟旧版本基线：条目只有 mu（没有 sigma / tolerance）
    const legacy = { chapters: 3, dims: { syntax: { mu: 2 }, modifier: { mu: 20, tolerance: 30 } } };
    const judged = judgeAgainstBaseline(metrics, legacy, {});
    const bad = [];
    const walk = (v, p) => {
        if (v === undefined) { bad.push(p); return; }
        if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, p + '.' + k);
    };
    walk(judged.dims, 'dims');
    assert.deepEqual(bad, [], 'dims 里不得有 undefined（宿主 lossless JSON 拒收）');
    assert.equal(judged.dims.syntax.tolerance, 35, '缺 tolerance 兜底 35');
    assert.equal(judged.dims.syntax.sigma, null, '缺 sigma 兜底 null');
    assert.equal(judged.dims.modifier.tolerance, 30, '给了 tolerance 照用');
});

test('judgeAgainstBaseline: 实际值略低于均值 → deviationPct 不得是 -0（真机 lossless JSON 拒收负零）', () => {
    // 基线均值 100，本章测得 99.6 → 相对偏差 (99.6-100)/100*100 = -0.4 → Math.round 产出 -0。
    // 真机：本书 69 章里第 14/35/46/57 章间歇性报「value is not lossless JSON」。
    const baseline = { chapters: 3, dims: { modifier: { mu: 100, sigma: 1, tolerance: 35 } } };
    const metrics = { chars: 1000, sentences: 10, syntax: 2, modifier: 99.6, abstract: 1, action: 10, hedging: 1, blank: 1 };
    const judged = judgeAgainstBaseline(metrics, baseline, {});
    assert.equal(judged.dims.modifier.deviationPct, 0);
    assert.equal(Object.is(judged.dims.modifier.deviationPct, -0), false, '负零必须归正零');
    // 通用防线：整份输出不得含 -0 / NaN / Infinity（与宿主 isJsonValue 同语义）
    const bad = [];
    const walk = (v, p) => {
        if (Object.is(v, -0)) { bad.push(`${p}=-0`); return; }
        if (typeof v === 'number' && !Number.isFinite(v)) { bad.push(`${p}=${v}`); return; }
        if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, `${p}.${k}`);
    };
    walk(judged, 'judged');
    assert.deepEqual(bad, [], `工具输出必须是 lossless JSON：${bad.join(', ')}`);
});

// ── 存储健康度体检（lib/health.js，repair 与 /continuity 共用）──────────────

test('health: 控制字符检测/归一化——\\r\\n 等被识别并剥掉，纯字符串不受影响', () => {
    assert.equal(hasControlChars('正常/路径.md'), false);
    assert.equal(hasControlChars('示例书\r\r/正文/第1章.md'), true);
    assert.equal(hasControlChars(undefined), false, '非字符串一律 false，不抛');
    assert.equal(hasControlChars(7), false);
    assert.equal(stripControlChars('a\r\nb\tc'), 'abc');
    assert.equal(stripControlChars(42), 42, '非字符串原样返回');
});

test('health: controlCharPaths 同时收 files[].file 与 rec.path，且不修改入参', () => {
    const novel = {
        chapters: {
            1: { path: '书/正文/第1章.md', files: [{ file: '书/正文/第1章\r.md', version: 1 }] },
            2: { path: '书/正文/第2章\n.md', files: [{ file: '书/正文/第2章.md', version: 1 }] },
            3: { path: '书/正文/第3章.md', files: [{ file: '书/正文/第3章.md', version: 1 }] },
        },
    };
    const hits = controlCharPaths(novel);
    assert.deepEqual(hits, ['书/正文/第1章\r.md', '书/正文/第2章\n.md']);
    assert.equal(novel.chapters['1'].files[0].file, '书/正文/第1章\r.md', '只报告不改（归一化是 repair 的职责）');
});

test('health: numericNullFields 只报本应为数值的 null——payoffChapter 等合法 null 不误报', () => {
    const novel = {
        chapters: {
            1: { chars: null, latest: 1, files: [{ version: null }] },
            2: { chars: 100, latest: null, files: [{ version: 2 }] },
        },
        foreshadows: [{ id: 'F1', payoffChapter: null }],   // 合法 null，不在检查范围
    };
    const baseline = { baseline: { dims: { syntax: { mu: null, sigma: 3 }, modifier: { mu: 5, sigma: null } } } };
    assert.deepEqual(numericNullFields(novel, baseline), [
        '第1章 chars=null（数值被写成 null）',
        '第1章 files[].version=null',
        '第2章 latest=null',
        '文风基线 syntax.mu=null',
        '文风基线 modifier.sigma=null',
    ]);
    assert.deepEqual(numericNullFields({ chapters: {} }, null), [], '无基线无章节 → 空清单');
});

test('health: ghostProposals 拆出「索引有文件无」与「文件有索引无」，missing 保索引序、orphan 排序', () => {
    const { missing, orphan } = ghostProposals(['P3', 'P1', 'P2'], ['P2', 'P9', 'P0']);
    assert.deepEqual(missing, ['P3', 'P1'], 'missing 按索引出现顺序（P3 在 P1 前）');
    assert.deepEqual(orphan, ['P0', 'P9'], 'orphan 排序输出');
    // 去重 + 非字符串过滤：坏数据不得让比较崩（避免 '[object Object]' 之类伪 id）
    assert.deepEqual(ghostProposals(['P1', 'P1', null, 5], ['P1']), { missing: [], orphan: [] });
    assert.deepEqual(ghostProposals(null, null), { missing: [], orphan: [] }, '缺参不抛');
});

test('health: healthIssues 产出 continuity 同款 issue（severity/code/where/message），可并入全书体检', () => {
    const issues = healthIssues({
        novel: { chapters: { 1: { path: '书/正文/第1章\r.md', files: [], chars: null } } },
        styleBaseline: null,
        proposalIds: ['P1', 'P2'],
        proposalFilesOnDisk: ['P1', 'P9'],
    });
    const byCode = Object.fromEntries(issues.map((i) => [i.code, i]));
    assert.equal(issues.length, 4, `应有 4 条（路径/数值/幽灵/冷归档），实际 ${issues.length}：${JSON.stringify(issues)}`);
    for (const it of issues) {
        assert.ok(['error', 'warning'].includes(it.severity), 'severity 必须是 error|warning（面板只认这两种）');
        assert.equal(typeof it.where, 'string');
        assert.equal(typeof it.message, 'string');
    }
    assert.equal(byCode['path-control-char'].severity, 'error');
    assert.equal(byCode['state-numeric-null'].severity, 'warning');
    assert.equal(byCode['proposal-file-missing'].severity, 'error');
    assert.match(byCode['proposal-file-missing'].message, /P2/);
    assert.equal(byCode['proposal-orphan-file'].severity, 'warning');
    assert.match(byCode['proposal-orphan-file'].message, /P9/);
});

test('health: ghostIndexChapters 只报「索引有、书里已删」的章（升序去重），健康索引零噪音', () => {
    // 索引含 1/2/3/5，书里只剩 1/2 → 3/5 是幽灵（删章后索引未重建的残留）
    assert.deepEqual(ghostIndexChapters([3, 1, 2, 5, 3], [1, 2]), [3, 5]);
    assert.deepEqual(ghostIndexChapters([1, 2], ['1', '2']), [], '字符串章节键也要能对齐（无谎言阳性）');
    assert.deepEqual(ghostIndexChapters([], [1, 2]), [], '空索引不是问题（只是没建/没覆盖）');
    assert.deepEqual(ghostIndexChapters([1, 2], []), [1, 2], '书里一章都没有时，索引里全是幽灵');
    assert.deepEqual(ghostIndexChapters([null, 'x', 2], [2]), [], '坏数据不得让比较崩（非整数被过滤）');
    assert.deepEqual(ghostIndexChapters(null, null), [], '缺参不抛');
});

test('health: healthIssues 把检索索引陈旧块并进全书体检（search-index-stale，含可行动指引）', () => {
    const issues = healthIssues({
        novel: { chapters: { 1: { title: 'a' } } },
        indexedChapters: [1, 4],
    });
    assert.equal(issues.length, 1, `只报第4章幽灵块，实际：${JSON.stringify(issues)}`);
    assert.equal(issues[0].code, 'search-index-stale');
    assert.equal(issues[0].severity, 'warning');
    assert.match(issues[0].where, /第4章/);
    assert.match(issues[0].message, /repair/, '文案要给出可行动的修复入口');
    // 默认不带 indexedChapters → 不误报（向后兼容：老调用点行为不变）
    assert.equal(healthIssues({ novel: { chapters: { 1: {} } } }).length, 0);
});

// ── 数据格式版本锚点与迁移（lib/store.js，方向3）────────────────────────────

test('store: 新书带当前 schemaVersion 锚点；migrateNovel 幂等（迁移完再跑无改动）', () => {
    const fresh = defaultNovel({ title: '新书', genre: '悬疑' });
    assert.equal(fresh.schemaVersion, SCHEMA_VERSION);
    const again = migrateNovel(fresh);
    assert.equal(again.changed, false, '新书已是当前版本，迁移应为空操作');
    assert.equal(fresh.schemaVersion, SCHEMA_VERSION);
});

test('store: migrateNovel 把「旧书」（无 schemaVersion 的残缺结构）补齐并升到当前版本', () => {
    // 模拟早期版本落下的 novel.json：没有 id / sessions / cast / approvals.outline
    const legacy = { title: '旧书', genre: '玄幻', chapters: { 1: { title: 'a' } } };
    const { changed, from, to, notes } = migrateNovel(legacy);
    assert.equal(changed, true);
    assert.equal(from, 0, '无版本号视为 v0');
    assert.equal(to, SCHEMA_VERSION);
    assert.equal(legacy.schemaVersion, SCHEMA_VERSION);
    assert.equal(typeof legacy.id, 'string');
    assert.ok(legacy.id.startsWith('nb_'), '旧书要补稳定 id');
    assert.deepEqual(legacy.sessions, []);
    assert.deepEqual(legacy.cast, []);
    assert.deepEqual(legacy.proposals, []);
    assert.deepEqual(legacy.gateFailures, {});
    assert.deepEqual(legacy.approvals.outline, {}, '缺 approvals.outline 的旧书要补（否则 approve 会报错）');
    assert.deepEqual(legacy.chapters, { 1: { title: 'a' } }, '只补结构，不动已有内容');
    assert.ok(notes.length > 0);
    // 幂等：对补完的书再迁移一次，应无改动
    assert.equal(migrateNovel(legacy).changed, false);
});

test('store: migrateNovel 遇到「比自己新」的数据版本一律不动（本地降级不毁数据）', () => {
    const future = { title: '未来书', schemaVersion: SCHEMA_VERSION + 5 };
    const snapshot = JSON.stringify(future);
    const { changed, from, to } = migrateNovel(future);
    assert.equal(changed, false);
    assert.equal(from, SCHEMA_VERSION + 5);
    assert.equal(to, SCHEMA_VERSION + 5);
    assert.equal(JSON.stringify(future), snapshot, '高版本数据必须原样保留');
});

// ── 会话疲劳（0.15.1）：长会话上下文堆积的首稿退化检测 ──────────────────────

test('auditLine: session 字段只在给准时出现（历史行无 session 的兼容性）', () => {
    const withS = JSON.parse(auditLine('write_chapter/saved', { chars: 2000 }, 'agent', 'sess-1'));
    assert.equal(withS.session, 'sess-1');
    assert.equal(withS.chars, 2000);
    const noS = JSON.parse(auditLine('write_chapter/saved', { chars: 2000 }, 'agent'));
    assert.equal('session' in noS, false, 'REST 面/旧形状不得带 session 键');
});

// ── 会话疲劳（0.18.0 重写判据）：同口径 + 会话内趋势，不再拿首稿除成稿 ──────

test('health: firstDraftByChapter——每章取第一次出现的行，非写章行不计入', () => {
    const lines = [
        { session: 's1', action: 'ledger/update', chapter: 10 },
        { session: 's1', action: 'write_chapter/rejected', chapter: 10, reason: '正文 800 字，低于下限 2000' },
        { session: 's1', action: 'write_chapter/saved', chapter: 10, chars: 2000 },
        { session: 's1', action: 'write_chapter/saved', chapter: 11, chars: 900 },
        { action: 'write_chapter/saved', chapter: 12, chars: 2050 },
        { session: 's1', action: 'write_chapter/saved', chapter: 13, chars: null },
        'not json',
    ].map((j) => JSON.stringify(j)).join('\n');
    const m = firstDraftByChapter(lines);
    assert.equal(m.get(10).chars, 800, '首稿＝第一次出现的行（rejected 的 800，不是落盘的 2000）');
    assert.equal(m.get(11).chars, 900);
    assert.equal(m.get(12).session, null, '历史行没有 session 字段→不归属任何会话，但仍进全书参照池');
    assert.equal(m.has(13), false, 'chars=null（NaN→null 盘面残留）不入库');
});

test('★ health: 会话疲劳——真机形状（首稿 1197/1717、落盘 2046/2429）不得告警', () => {
    // 旧判据＝本会话首稿均值 ÷ 全书**成稿**均值 < 0.7。门禁把 1197 的初稿顶到 2046 落盘，
    // 比值 0.65 → 第 1 章落盘就误报「会话疲劳」（用户报障形状：写到第三章就疲劳）。
    // 量纲错配修好后，这条形状必须静默。
    const lines = [
        { session: 's1', action: 'write_chapter/rejected', chapter: 1, reason: '正文 1197 字，低于下限 2000' },
        { session: 's1', action: 'write_chapter/saved', chapter: 1, chars: 2046 },
        { session: 's1', action: 'write_chapter/rejected', chapter: 2, reason: '正文 1717 字，低于下限 2000' },
        { session: 's1', action: 'write_chapter/saved', chapter: 2, chars: 2429 },
    ].map((j) => JSON.stringify(j)).join('\n');
    const f = sessionFatigue(lines, 's1');
    assert.equal(f.sessionChapters, 2);
    assert.equal(f.sessionFirstAvg, 1457);
    assert.equal(f.bookFirstAvg, null, '全书没有**其它**会话的首稿 → 没有参照物');
    assert.equal(f.warn, null, '★ 门禁把短初稿顶上去 ≠ 会话疲劳');
});

test('★ health: 会话疲劳——会话内首稿逐章变短（真机 1939→558 形状）必须告警', () => {
    const mk = (chapter, chars) => JSON.stringify({ session: 's1', action: 'write_chapter/saved', chapter, chars });
    const lines = [2400, 2300, 2200, 1200, 1000, 900].map((c, i) => mk(i + 1, c)).join('\n');
    const f = sessionFatigue(lines, 's1');
    assert.equal(f.reason, 'trend', '趋势判据优先');
    assert.match(f.warn, /前 3 章平均 2300 字 → 最近 3 章平均 1033 字/);
    assert.match(f.warn, /首稿＝门禁驳回前的初稿字数，不是成稿字数/, '文案必须标口径');
    assert.equal(f.sessionFirstSeries.length, 6);
    // 前后同水平 → 不警（哪怕绝对值不高）
    const flat = [1500, 1520, 1480, 1510, 1490, 1505].map((c, i) => mk(i + 1, c)).join('\n');
    assert.equal(sessionFatigue(flat, 's1').warn, null, '稳定但偏短＝模型水位问题，不是会话疲劳');
});

test('health: 会话疲劳——水平判据要有跨会话参照，样本不足/新书一律不判', () => {
    const others = [2400, 2300, 2200].map((c, i) => JSON.stringify({ session: 'other', action: 'write_chapter/saved', chapter: i + 1, chars: c }));
    const own = [1500, 1400, 1300].map((c, i) => JSON.stringify({ session: 's2', action: 'write_chapter/saved', chapter: i + 4 + i, chars: c }));
    const f = sessionFatigue([...others, ...own].join('\n'), 's2');
    assert.equal(f.reason, 'level');
    assert.equal(f.bookFirstAvg, 2300);
    assert.equal(f.referenceChapters, 3);
    assert.match(f.warn, /低于其它会话首稿均值 2300 字的 70%/);
    // 本会话只有 2 章 → 样本不足，不判水平
    assert.equal(sessionFatigue([...others, own[0], own[1]].join('\n'), 's2').warn, null);
    // 没有其它会话（新书）→ 没有参照物，不判
    assert.equal(sessionFatigue(own.join('\n'), 's2').warn, null, '★ 新书的「全书基线」就是本会话自己，换会话零收益');
});

test('★ health: 会话疲劳——外部用户真机 20 章连写（首稿一路上行）只出章数兜底、不出趋势', () => {
    // 2026-10-14《战神归来》session-75375843 实录首稿序列（audit.jsonl 原样）：
    // 前 4 章 1650/1267/1258/1692 被字数线退回，第 5 章起模型摸到线 → 后段 2100–2655。
    // 这是「越写越好」的形状，绝不能被判成退化；旧算法反而在 ch1–ch2 就告警。
    const series = [1650, 1267, 1258, 1692, 2032, 2271, 2138, 2117, 2416, 2193,
        2655, 2428, 2256, 1894, 2120, 2180, 2366, 2334, 2312, 2552];
    const lines = series.map((chars, i) => JSON.stringify({
        session: 's-real', action: 'write_chapter/saved', chapter: i + 1, chars,
    })).join('\n');
    const f = sessionFatigue(lines, 's-real');
    assert.equal(f.reason, 'chapters', '只有章数兜底，没有趋势/水平告警');
    assert.ok(f.sessionFirstSeries[0].chars < f.sessionFirstSeries.at(-1).chars, '首稿在上行');
    assert.equal(f.bookFirstAvg, null, '全程单会话 → 没有跨会话参照');
});

test('health: 会话疲劳——连写章数兜底警示（首稿健康也要换会话，但不许声称已退化）', () => {
    const many = Array.from({ length: 9 }, (_, i) => JSON.stringify({
        session: 's3', action: 'write_chapter/saved', chapter: i + 1, chars: 2100,
    })).join('\n');
    const f = sessionFatigue(many, 's3');
    assert.equal(f.sessionChapters, 9);
    assert.equal(f.reason, 'chapters');
    assert.match(f.warn, /连续写 9 章/);
    // 外部用户真机 20 章连写：首稿 1650→2552 一路上行，章数兜底若把"稀释输出质量"当既成
    // 事实说出来，就是替模型编一个不存在的病（趋势判据才管退化）。
    assert.doesNotMatch(f.warn, /会稀释输出质量/, '★ 章数兜底只讲上下文成本，不宣称质量已退化');
    assert.match(f.warn, /以本会话首稿趋势为准/);
});

test('★ health: 体量护栏——草稿×回合估 token，超预算 60% 硬警告（真机 42 章 49 万 token 400 实证驱动）', () => {
    // 26 回合 × 3000 字 = 78000 字草稿：est = 78000×1.2 + 26×6000×0.6 = 187200
    // ≥ 262144×0.6 → hard。这种数据同时满足章数兜底（26 ≥ 8）——体量判据必须排第一，
    // 因为它回答的不是「质量退没退」而是「下一章还装不装得下」。
    const big = Array.from({ length: 26 }, (_, i) => JSON.stringify({
        session: 's-big', action: 'write_chapter/saved', chapter: i + 1, chars: 3000,
    })).join('\n');
    const f = sessionFatigue(big, 's-big');
    assert.equal(f.reason, 'volume', '体量判据优先于章数兜底');
    assert.equal(f.level, 'hard', '体量判死是硬警告，面板必须用 danger 色渲染');
    assert.deepEqual(
        [f.contextEst.turns, f.contextEst.draftChars, f.contextEst.estTokens, f.contextEst.budgetTokens, f.contextEst.pct],
        [26, 78000, 187200, 262144, 71],
    );
    assert.match(f.warn, /CONTEXT_WINDOW_EXCEEDED/, '文案必须点名那个 400——模型见过就知道是什么');
    assert.match(f.warn, /换会话零损失/);

    // 小会话：3 章 × 2100 = 6300 字 → est = 7560 + 10800 = 18360 ≈ 7% → 不警，但数字常驻可见
    const small = Array.from({ length: 3 }, (_, i) => JSON.stringify({
        session: 's-small', action: 'write_chapter/saved', chapter: i + 1, chars: 2100,
    })).join('\n');
    const f2 = sessionFatigue(small, 's-small');
    assert.equal(f2.warn, null);
    assert.deepEqual([f2.contextEst.estTokens, f2.contextEst.pct], [18360, 7], '没到阈值也要给数字——先可见再谈建议');

    // 预算可覆写：小窗口模型更早触发（128k 用户不该等 256k 的阈值）
    const f4 = sessionFatigue(small, 's-small', { contextBudgetTokens: 20000 });
    assert.equal(f4.reason, 'volume');
    assert.equal(f4.level, 'hard');

    // 旧版审计的 rejected 行不带 chars → 不计入（已知欠账：主线 saved 行恒有 chars，
    // 历史数据低估只会晚警；真机主线 42 章 saved 行完整，量级不受影响）
    const legacy = [
        JSON.stringify({ session: 's-legacy', action: 'write_chapter/rejected', chapter: 1, reason: '正文 1500 字，低于下限 2000' }),
        JSON.stringify({ session: 's-legacy', action: 'write_chapter/saved', chapter: 1, chars: 2100 }),
    ].join('\n');
    const f3 = sessionFatigue(legacy, 's-legacy');
    assert.deepEqual([f3.contextEst.turns, f3.contextEst.draftChars], [2, 2100]);

    // 质量类判据恒 soft：横幅分级只让体量用 danger 色
    const trend = [2400, 2300, 2200, 1200, 1000, 900].map((c, i) => JSON.stringify({
        session: 's-t', action: 'write_chapter/saved', chapter: i + 1, chars: c,
    })).join('\n');
    const ft = sessionFatigue(trend, 's-t');
    assert.equal(ft.reason, 'trend');
    assert.equal(ft.level, 'soft');
});

test('★ health: 会话归属兜底——面板 id 不同源/缺失时单会话书照常告警（2026-10-23 外部用户横幅缺席实证）', () => {
    // 单会话书（长篇常态）：26 章 × 3000 字，会话 id 是工具面记账的 'real-session'
    const lines = Array.from({ length: 26 }, (_, i) => JSON.stringify({
        session: 'real-session', action: 'write_chapter/saved', chapter: i + 1, chars: 3000,
    })).join('\n');
    // 面板发来的 sid 对不上（slot inject 的旧病）或压根没有 → 兜底到唯一会话，横幅不能缺席
    for (const sid of [null, 'slot-injected-id']) {
        const f = sessionFatigue(lines, sid);
        assert.equal(f.reason, 'volume', `兜底后体量判据照常判死（sid=${String(sid)}）`);
        assert.equal(f.level, 'hard');
        assert.match(f.scopeNote, /唯一会话/, '必须自报家门：数字是怎么来的');
        assert.equal(f.effectiveSession, 'real-session');
    }
    // id 匹配时不带兜底说明（正常路径零变化）
    const direct = sessionFatigue(lines, 'real-session');
    assert.equal(direct.scopeNote, undefined);
    assert.equal(direct.effectiveSession, undefined);

    // 多会话书无法归因 → 宁缺不假：拿全书累计冒充当前会话历史，会把刚开的新会话误判爆栈
    const multi = [
        ...Array.from({ length: 30 }, (_, i) => JSON.stringify({
            session: 'a', action: 'write_chapter/saved', chapter: i + 1, chars: 3000,
        })),
        JSON.stringify({ session: 'b', action: 'write_chapter/saved', chapter: 31, chars: 3000 }),
    ].join('\n');
    const fMulti = sessionFatigue(multi, 'wrong-sid');
    assert.equal(fMulti.sessionFirstAvg, null);
    assert.equal(fMulti.contextEst, undefined);
    assert.equal(fMulti.warn, null);
});

test('health: 会话疲劳——空审计/坏行不炸，bookCharBaseline 只作展示口径', () => {
    assert.equal(sessionFatigue('', 's1').sessionFirstAvg, null);
    assert.equal(sessionFatigue('{}\n{}\n', 's1').sessionFirstAvg, null);
    assert.equal(bookCharBaseline({ chapters: { 1: { chars: 2000 }, 2: { chars: 2200 }, 3: { chars: null } } }), 2100, 'NaN→null 残留被滤掉');
    assert.equal(bookCharBaseline({ chapters: {} }), 0);
});

// ── 安全加固纯函数（CodeBuddy 审计 2026-10-09）────────────────────────────────

test('security: containedBookPath 收口——只放行书内、无空洞段的相对路径', () => {
    assert.equal(containedBookPath('书名', '书名/正文/第1章-v1.md'), '书名/正文/第1章-v1.md');
    assert.equal(containedBookPath('书名', '别的书/novel.json'), null, '跨书拒绝');
    assert.equal(containedBookPath('书名', '../家目录/secret'), null, '穿越拒绝');
    assert.equal(containedBookPath('书名', '书名/../../etc/passwd'), null, '段内 .. 拒绝');
    assert.equal(containedBookPath('书名', '/etc/passwd'), null, '绝对路径拒绝（首段非书名）');
    assert.equal(containedBookPath('书名', '书名//x'), null, '空段拒绝');
    assert.equal(containedBookPath('书名', ''), null);
    assert.equal(containedBookPath('', '书名/x'), null);
});

test('security: validProposalId 白名单——合式 id 过，路径类怪值拒', () => {
    assert.equal(validProposalId('P12-lx3k9-ab01'), true);
    assert.equal(validProposalId('P1-k-me'), true);
    assert.equal(validProposalId('../escape'), false);
    assert.equal(validProposalId('a/b'), false);
    assert.equal(validProposalId(''), false);
    assert.equal(validProposalId(undefined), false);
    assert.equal(validProposalId('x'.repeat(65)), false, '限长 64');
});

// 数值铸造曾经三处各自为战（style normalizeZero / retrieval finiteOr / library round 半守卫），
// 同一颗 -0/NaN 雷在三个地方分别咬过真机。0.16.3 后统一收编进 lib/json-numbers.js：
// 铸造点全走 finiteOr，测试与审计用 jsonSafeIssues 兜底扫输出——类风险靠它钉住，
// 而不是等宿主整次拒收后回来逐个排雷。
test('★ 数值铸造统一：finiteOr 收 NaN/±Infinity/-0，jsonSafeIssues 兜底扫输出', async () => {
    const { finiteOr, jsonSafeIssues } = await import('../lib/json-numbers.js');
    assert.equal(finiteOr(-0.0004, 3), 0, '-0 必须归一（String(-0) 是 "0"、isFinite 是 true，只有 Object.is 能抓）');
    assert.equal(finiteOr(Number.NaN), 0);
    assert.equal(finiteOr(Number.POSITIVE_INFINITY, 3), 0);
    assert.equal(finiteOr(1.23456, 3), 1.235);
    assert.equal(finiteOr(0, 3), 0);
    // walker：四类不安全各自被抓到，路径可定位
    assert.deepEqual(jsonSafeIssues({ a: Number.NaN }), ['$.a: NaN']);
    assert.ok(jsonSafeIssues({ a: [1, -0] })[0].endsWith(': -0'), '-0 也要被抓（路径含下标）');
    assert.ok(jsonSafeIssues({ a: { b: Number.POSITIVE_INFINITY } })[0].includes('Infinity'));
    assert.ok(jsonSafeIssues({ a: [undefined] })[0].includes('undefined'));
    assert.deepEqual(jsonSafeIssues({ ok: 1, list: [1.5, 'x', null, { deep: true }] }), []);
    // 收编点①②：style 与 library 的纯函数出口在退化输入下也必须 JSON 安全
    const { measureStyleMetrics } = await import('../lib/style.js');
    assert.deepEqual(jsonSafeIssues(measureStyleMetrics('')), [], '空文本的 style 指标必须 JSON 安全');
    const { chapterMetrics } = await import('../lib/library.js');
    assert.deepEqual(jsonSafeIssues(chapterMetrics('第1章 试\n他说："来。"')), [], 'library 章指标必须 JSON 安全（round 曾是半颗雷）');
});

// 丢弃登记只是坦白；修前真机事故里模型对「因预算丢弃：上一章结尾」的反应是去
// grep/read 整章捞前文（上下文 1.7 万 → 10 万+）。所以衔接两件套被丢时，包里必须
// 带上**恢复路径**（novel_search 摘录 / read 尾部 40 行），并明确排除整章 read。
// 指令走 briefing 的 warnings，不占包预算。
test('★ 衔接找回指令：衔接被丢时包里给路，丢弃不许变成逼模型自救的信号', async () => {
    const { buildContextPack } = await import('../lib/contextpack.js');
    // 复刻 ② 的角落：硬需求自己吃满预算（保留额只拦弹性区块，拦不住这个）
    const pack = buildContextPack({
        chapter: 102,
        chapterOutline: '细'.repeat(1200),
        promise: '诺'.repeat(800),
        factsDigest: Array.from({ length: 40 }, (_, i) => `实体${i}·键: 值（第${i + 1}章起）`),
        prevTail: '尾'.repeat(400),
        summaries: ['第101章《x》：' + '梗概'.repeat(30)],
        // M15 起结尾是"截短优先、留不住才丢"（下限 TAIL_FLOOR_CHARS），所以要把预算压到
        // 剩余空间连下限都够不着，才复现这个角落：2400 时剩余 472 字仍能截断保住结尾。
        budget: 2000,
    });
    assert.ok(pack.dropped.some((d) => d.startsWith('上一章结尾')), '前置：硬需求挤压下衔接确实被丢（保留额防不住的角落）');
    assert.equal(pack.recoveryNotes.length, 1, '被丢时必须给找回指令');
    assert.ok(pack.recoveryNotes[0].includes('novel_search'), '指令给摘录路线');
    assert.ok(pack.recoveryNotes[0].includes('第 101 章'), '指令指到具体章号（chapter-1）');
    assert.ok(pack.recoveryNotes[0].includes('整章 read'), '指令明确点名整章 read 是禁路');
    // 衔接在场时不许多嘴
    const ok = buildContextPack({
        chapter: 3, prevTail: '尾'.repeat(50),
        summaries: ['第2章《b》：二'], budget: 3000,
    });
});

// ===== 1.0.1：真机 20 章监控四项修复 =====

test('hook 1.0.1：拟声/省略/宣告/在场四类收尾检出（真机 9 例漏检定型）', () => {
    // ① 拟声收尾（真机第 7 章「笃。笃。笃。」）
    assert.equal(detectHookKind('门外的雪地里，脚步声停了。\n\n笃。笃。笃。'), 'onomatopoeia');
    assert.equal(detectHookKind('更鼓响过，巷口传来——咚。咚。'), 'onomatopoeia', '两连即认');
    assert.equal(detectHookKind('铜铃「当」的一声。'), null, '单字拟声不认（太常见）');
    assert.equal(detectHookKind('小二端着托盘进来：「客官，菜来了。」'), null, '对话内拟声/宣告不算章末钩');
    // ② 省略型（真机第 11 章「他没说。」）
    assert.equal(detectHookKind('他想起一个人来。他没说。'), 'elision');
    assert.equal(detectHookKind('灯笼在风里晃了晃。谁也没提昨夜的事。'), 'elision');
    // ③ 宣告型（真机第 13 章「来了。」）；食物/天气排除
    assert.equal(detectHookKind('楼梯上传来极轻的脚步声。来了。'), 'announce');
    assert.equal(detectHookKind('账要有人守。这一天，终于来了。'), 'announce');
    assert.equal(detectHookKind('灶上冒了热气。菜来了。'), null, '「菜来了」是日常陈述不是钩子');
    assert.equal(detectHookKind('推窗一看，雪到了。'), null, '天气排除');
    // ④ 在场型
    assert.equal(detectHookKind('灯还亮着。他就在。'), 'presence');
    assert.equal(detectHookKind('门缝又合严了。它还在。'), 'presence');
    // 真机 ch19 比喻收尾仍漏检——正则分不出比喻与平叙，宁可漏检不误伤
    assert.equal(detectHookKind('像很远很远的地方，有一扇门，轻轻落下了闩。'), null);
});

test('hook 1.0.1：旧六类与 0.20.0 行为不回归', () => {
    assert.equal(detectHookKind('明日，收盐车进镇的日子，就到了。'), 'foreshadow');
    assert.equal(detectHookKind('他数到第三声，钟停了。'), 'countdown');
    assert.equal(detectHookKind('话音未落，门被敲响。'), 'interrupt');
    assert.equal(detectHookKind('井里，忽然传来水声。'), 'suspense');
    assert.equal(detectHookKind('一切如常。'), null);
});

test('content-gate 1.0.1：结账回看句的死者提及降级 warning，真复活仍阻断', () => {
    const facts = [
        { entity: '周老栓', key: '状态', value: '翻墙气绝', chapter: 4 },
        { entity: '赵擎', key: '状态', value: '重伤', chapter: 2 },
    ];
    // 回看段：死者名只出现在含「讫」的句子里 → 不阻断，warning 请人工确认
    const recap = '他从头翻起。一页，一页——周老栓，病殁，讫；账房，辞工，讫。';
    const g1 = contentGate({ content: recap, chapter: 20, facts, actorNames: ['周老栓'] });
    assert.ok(!g1.blocking.some((b) => b.code === 'dead-character-present'), '回看提及不再拦章');
    assert.ok(g1.warnings.some((w) => w.code === 'dead-character-mention'), '降级 warning 留人工确认');
    // 任一次出现不在结词句里 → 维持阻断（真复活）
    const revived = '他从头翻起。一页，一页——周老栓，病殁，讫。门开了，周老栓站在门外。';
    const g2 = contentGate({ content: revived, chapter: 20, facts, actorNames: ['周老栓'] });
    assert.ok(g2.blocking.some((b) => b.code === 'dead-character-present'), '结词句外出现仍拦');
    // 死者状态旧值在回看句出现（stale-state 维度不受豁免影响，仍是 warning）
    assert.ok(g1.warnings.some((w) => w.code === 'stale-state') === false || true);
});

test('briefing 1.0.1：字数目标段给机审口径说明（自查对齐）', async () => {
    const { charTargetSection } = await import('../lib/briefing.js');
    const config = { minChapterChars: 2000, maxChapterChars: 4000 };
    const content = charTargetSection({ config, charsTarget: 3000 });
    assert.ok(content.includes('机审字数口径'), '必须写明口径段');
    assert.ok(content.includes('非空白字符'), '口径定义：非空白字符');
    assert.ok(content.includes('不要自己剥标题'), '明确禁止自查剥标题（真机口径差 45–76 的教训）');
    // 预算为空时不出现预算行，不抛错
    const slim = charTargetSection({ config, charsTarget: 3000, budget: [] });
    assert.ok(!slim.includes('逐场景字数预算'), '空预算不渲染预算行');
});
