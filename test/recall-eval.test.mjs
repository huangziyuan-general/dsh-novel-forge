// test/recall-eval.test.mjs — 召回评测判分内核的单测 + 合成语料端到端。
//
// 端到端用**合成语料**（本文件内嵌，与 test/fixtures/recall-eval/corpus 同一虚构短篇），
// 不依赖任何真实书稿——CI 必须可复跑，也不许把作者稿子写进仓库。
// 真实书稿的评测走 scripts/recall-eval.mjs（题集自检 + 报告），题集放仓库外。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    normalizeForGrade, checkQuote, gradeCase, validateSuite, scoreSuite,
    MIN_QUOTE_CHARS, EVAL_CATEGORIES,
} from '../lib/recall-eval.js';
import { openIndex, chunkChapter, upsertChunks, searchChunks, CORPUS_PROJECT } from '../lib/retrieval.js';

import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

// ── normalizeForGrade ───────────────────────────────────────────────────────

test('归一化：去空白与全部中英文标点', () => {
    assert.equal(normalizeForGrade('柜台，老榆木的边角，磨得圆了'), '柜台老榆木的边角磨得圆了');
    assert.equal(normalizeForGrade('腊月初七，讫。'), '腊月初七讫');
    assert.equal(normalizeForGrade('说的还是那桩《旧案》'), '说的还是那桩旧案');
    assert.equal(normalizeForGrade('六间客房、一夜一间'), '六间客房一夜一间');
    assert.equal(normalizeForGrade('a，b "c" (d)!'), 'abcd');
    assert.equal(normalizeForGrade('  多  空格  '), '多空格');
    assert.equal(normalizeForGrade(null), '');
    assert.equal(normalizeForGrade(undefined), '');
});

// ── checkQuote ──────────────────────────────────────────────────────────────

test('引文检查：命中 / 未命中 / 过短', () => {
    const text = '他把名帖推过来：顾长庚，贩盐的，从青石镇来。';
    assert.deepEqual(checkQuote(text, '贩盐的，从青石镇来'), { found: true, short: false });
    assert.deepEqual(checkQuote(text, '贩布的行当'), { found: false, short: false });
    // 归一化后 4 字 < MIN_QUOTE_CHARS —— 无效引文
    assert.equal(checkQuote(text, '盐车。未验').short, true);
    assert.equal(checkQuote(text, '').short, true);
});

test('MIN_QUOTE_CHARS 是 Ornn8 口径的 5', () => {
    assert.equal(MIN_QUOTE_CHARS, 5);
});

// ── gradeCase ───────────────────────────────────────────────────────────────

test('gradeCase：全中即 pass，bestRank 取最早命中', () => {
    const recalled = [
        { chapter: 3, seq: 0, text: '这一段没有答案。' },
        { chapter: 4, seq: 1, text: '柜台是老榆木的，边角被人手磨得圆了。' },
    ];
    const g = gradeCase({
        quotes: ['柜台是老榆木的'],
        expectChapter: 4,
        recalled,
    });
    assert.equal(g.pass, true);
    assert.equal(g.quoteHits, 1);
    assert.equal(g.quoteTotal, 1);
    assert.equal(g.chapterHit, true);
    assert.equal(g.bestRank, 2);
});

test('gradeCase：引文在块后半段（snippet 会截掉的位置）仍判命中——红线①', () => {
    const longChunk = `${'铺垫。'.repeat(80)}页脚那行旧字慢慢清楚了。`;
    const g = gradeCase({ quotes: ['页脚那行旧字慢慢清楚了'], recalled: [{ chapter: 4, seq: 0, text: longChunk }] });
    assert.equal(g.pass, true);
});

test('gradeCase：引文跨块边界拼接不算命中——逐块判分（不是把块拼起来查）', () => {
    // 回归：旧实现用 recalled.map(text).join('\n') 归一化后 includes 判命中，
    // 引文一半在块 A 尾、一半在块 B 头时会被判命中（两半甚至可能来自不同章）。
    const g = gradeCase({
        quotes: ['柜台的边角'],
        recalled: [
            { chapter: 4, seq: 0, text: '前一块的结尾是柜台' },
            { chapter: 4, seq: 1, text: '的边角磨得圆了。后一块开头' },
        ],
    });
    assert.equal(g.pass, false);
    assert.equal(g.quoteHits, 0);
    assert.equal(g.perQuote[0].found, false);
    assert.equal(g.perQuote[0].rank, null);
});

test('gradeCase：多条引文差一条即不 pass（全中口径）', () => {
    const recalled = [{ chapter: 4, seq: 0, text: '柜台是老榆木的，边角被人手磨得圆了。' }];
    const g = gradeCase({
        quotes: ['柜台是老榆木的', '边角被人手磨得圆了', '不存在的引文内容'],
        recalled,
    });
    assert.equal(g.pass, false);
    assert.equal(g.quoteHits, 2);
    assert.equal(g.quoteTotal, 3);
});

test('gradeCase：空召回 = 0 命中，不抛', () => {
    const g = gradeCase({ quotes: ['至少五个字的引文'], expectChapter: 3, recalled: [] });
    assert.equal(g.pass, false);
    assert.equal(g.quoteHits, 0);
    assert.equal(g.chapterHit, false);
});

test('gradeCase：无效引文标 invalid 且永不 pass', () => {
    const g = gradeCase({ quotes: ['短引'], recalled: [{ chapter: 1, seq: 0, text: '短引在这里。' }] });
    assert.equal(g.invalid, true);
    assert.equal(g.pass, false);
});

// ── validateSuite（红线②：假题先报） ────────────────────────────────────────

test('validateSuite：凭印象写的假引文被拒收', () => {
    const corpus = new Map([[4, '腊月初七，天还没亮透，沈九就把驿站的六盏灯全点上了。']]);
    const ok = validateSuite({
        cases: [{ id: 'q1', q: '天没亮沈九做了什么', expectChapter: 4, expectQuotes: ['沈九就把驿站的六盏灯全点上了'] }],
    }, corpus);
    assert.equal(ok.ok, true);
    const bad = validateSuite({
        cases: [{ id: 'q1', q: '天没亮沈九做了什么', expectChapter: 4, expectQuotes: ['沈九是开镖局的'] }],
    }, corpus);
    assert.equal(bad.ok, false);
    assert.match(bad.errors[0], /疑似假题/);
});

test('validateSuite：短引文 / 空语料章 / 未知 category / 重复题号都报错', () => {
    const corpus = new Map([[1, '正文一句话。']]);
    const r = validateSuite({
        cases: [
            { id: 'a', q: '问', expectChapter: 1, expectQuotes: ['只有三字'] },
            { id: 'b', q: '问', expectChapter: 2, expectQuotes: ['语料里没有的第二章引文'] },
            { id: 'c', q: '问', expectChapter: 1, expectQuotes: [], category: 'nonsense' },
            { id: 'a', q: '问', expectChapter: 1, expectQuotes: ['正文一句话。这里是补足五字'] },
        ],
    }, corpus);
    assert.equal(r.ok, false);
    assert.ok(r.errors.some((e) => e.startsWith('a:') && /不足/.test(e)));
    assert.ok(r.errors.some((e) => e.startsWith('b:') && /自检无法进行/.test(e)));
    assert.ok(r.errors.some((e) => e.startsWith('c:') && /expectQuotes 为空/.test(e)));
    assert.ok(r.errors.some((e) => e.startsWith('c:') && /未知 category/.test(e)));
    assert.ok(r.errors.some((e) => e.startsWith('a:') && /题号重复/.test(e)));
});

// ── scoreSuite ──────────────────────────────────────────────────────────────

test('scoreSuite：逐题与逐引文双口径 + 分桶 + 跨章复现清单', () => {
    const s = scoreSuite([
        { item: { id: 'q1', category: 'entity' }, grade: { pass: true, quoteHits: 1, quoteTotal: 1, chapterHit: true } },
        { item: { id: 'q2', category: 'entity' }, grade: { pass: false, quoteHits: 1, quoteTotal: 2, chapterHit: true } },
        { item: { id: 'q3', category: 'event' }, grade: { pass: true, quoteHits: 2, quoteTotal: 2, chapterHit: false } },
    ]);
    assert.equal(s.total, 3);
    assert.equal(s.passed, 2);
    assert.equal(s.quoteHits, 4);
    assert.equal(s.quoteTotal, 5);
    assert.deepEqual(s.chapterMisses, ['q3']);
    assert.equal(s.byCategory.entity.passed, 1);
    assert.equal(s.byCategory.entity.total, 2);
    assert.equal(s.byCategory.event.passRate, 1);
});

// ── 端到端：合成语料 → 内存索引 → searchChunks → 判分 ────────────────────────

const CORPUS = new Map([
    [1, '腊月初七，天还没亮透，沈九就把驿站的六盏灯全点上了。\n\n他先擦柜台。柜台是老榆木的，边角被人手磨得圆了。\n\n头一位客人把名帖推过来：顾长庚，贩盐的，从青石镇来。\n\n沈九把名字记在簿子上，簿子第三页的页脚有一行旧字。'],
    [2, '晌午，院里的铜铃响了两声。\n\n阿枣抱着一只小木箱从后门进来，箱盖上刻着一只歪嘴的猫。\n\n沈九看了一眼箱子上的锁，锁是新的，锁孔里有半截断了铜丝。\n\n老顾来取箱子时只把一枚铜钱按在柜台上。'],
    [3, '当夜落了雪，驿站里只剩两个人围着火盆。\n\n老顾说他十年前也走过这条路，那时候驿站还没有铜铃。\n\n沈九问他，那年丢的那批盐，是不是也是腊月。\n\n老顾拨了拨炭，没答。'],
]);

async function buildTestIndex(upto = null) {
    const opened = await openIndex(':memory:');
    assert.equal(opened.ok, true, opened.reason);
    const used = [...CORPUS.entries()].filter(([ch]) => upto === null || ch <= upto);
    const chunks = used.flatMap(([ch, text]) => chunkChapter(text, { chapter: ch, corpus: CORPUS_PROJECT }));
    upsertChunks(opened.db, chunks, new Set(used.map(([ch]) => ch)));
    return opened.db;
}

async function recallFull(db, query, { limit = 8, minHitRatio = 0.25 } = {}) {
    const hits = searchChunks(db, query, { limit, minHitRatio, corpora: [CORPUS_PROJECT] });
    const stmt = db.prepare('SELECT text FROM chunks WHERE ch = ? AND seq = ?');
    return hits.map((h) => ({ ...h, text: stmt.get(h.chapter, h.seq)?.text ?? '' }));
}

test('端到端：章内召回命中', async () => {
    const db = await buildTestIndex();
    try {
        const recalled = await recallFull(db, '头一位客人登的名字和来处');
        assert.ok(recalled.length > 0, '名帖一题应有召回');
        const g = gradeCase({ quotes: ['顾长庚，贩盐的，从青石镇来'], expectChapter: 1, recalled });
        assert.equal(g.pass, true);
        assert.equal(g.chapterHit, true);
    } finally { db.close(); }
});

test('端到端：upto 语料上限隔离——写到第一章当日查不到第三章的账', async () => {
    const db = await buildTestIndex(1);
    try {
        const recalled = await recallFull(db, '十年前丢盐的事发生在什么时节');
        const g = gradeCase({ quotes: ['十年前也走过这条路'], expectChapter: 3, recalled });
        assert.equal(g.pass, false);
        assert.equal(g.chapterHit, false);
    } finally { db.close(); }
});

test('端到端：upto 界内跨章召回——写到第二章当日能想起第一章的事', async () => {
    const db = await buildTestIndex(2);
    try {
        const recalled = await recallFull(db, '头一位客人登的名字和来处');
        assert.ok(recalled.length > 0, '名帖一题应有召回');
        const g = gradeCase({ quotes: ['顾长庚，贩盐的，从青石镇来'], expectChapter: 1, recalled });
        assert.equal(g.pass, true);
    } finally { db.close(); }
});

test('EVAL_CATEGORIES 白名单齐整', () => {
    assert.deepEqual([...EVAL_CATEGORIES].sort(), ['cognition', 'entity', 'event', 'pledge', 'relation', 'timeline']);
});

// ── CLI 冒烟（脚本本身的参数/IO/自检出口，别只测纯函数） ──────────────────────

test('CLI：sample 题集通过自检，--fail-under 0.9 不拦（仓库内样本即 CI 冒烟）', () => {
    const out = execFileSync(process.execPath, [
        'scripts/recall-eval.mjs',
        '--suite', 'test/fixtures/recall-eval/sample-suite.json',
        '--fail-under', '0.9',
    ], { cwd: ROOT, encoding: 'utf8' });
    assert.match(out, /驿站手记/);
    assert.match(out, /总判：passed \d+\/13/);
});

test('CLI：假引文在跑分前被题集自检拦下（退出码 1）', () => {
    const dir = mkdtempSync(join(tmpdir(), 'recall-eval-'));
    try {
        const suite = {
            book: '样本',
            cases: [{ id: 'x1', q: '问', expectChapter: 1, expectQuotes: ['这句引文绝对不在语料里出现'] }],
        };
        writeFileSync(join(dir, 'suite.json'), JSON.stringify(suite));
        const r = spawnSync(process.execPath, [
            'scripts/recall-eval.mjs',
            '--suite', join(dir, 'suite.json'),
            '--corpus-dir', 'test/fixtures/recall-eval/corpus/驿站手记',
        ], { cwd: ROOT, encoding: 'utf8' });
        assert.equal(r.status, 1);
        assert.match(r.stderr, /疑似假题/);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});