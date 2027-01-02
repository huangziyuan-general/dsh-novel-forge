// test/ledger-sync.test.mjs — P3「改稿与批量路径同步账本」。
//
// 旧行为：提案 apply 只跑门禁看 notice，正文落盘、账本不动——把「某人死了」改成「没死」，
// 账本仍是死的，下一章内容门禁按旧世界线拦人，且没有任何机制自愈。批量起草同理（默认关）。
// 本文件钉住新契约：
//   ① apply 带 ledger 入参时，事实/认知账本真的落行（证据逐字校验、冲突拒绝、失败降级不诈败）；
//   ② 不带入参时**有话可说**（回执 warning 点名「账本可能停在旧世界线」），不是默默跳过；
//   ③ 批量起草的账本抽取默认开（关闭要显式 enabled:false）——已有 batch5 用例覆盖。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyProposal } from '../lib/proposals.js';
import { pathsFor } from '../lib/store.js';
import { parseFactLines, parseFactEvidence } from '../lib/ledger.js';
import { parseCognitionLines } from '../lib/cognition.js';

const BOOK = '账本同步书';

/** 内存 io：够 applyProposal 跑完整条链（版本守卫写 + 账本 json + 正文读）。 */
function memIo(initial = {}) {
    const files = new Map(Object.entries(initial));
    const versions = new Map();
    let seq = 0;
    const bump = (k) => { seq += 1; versions.set(k, `v${seq}`); };
    // 预置文件也要有版本号：updateJson 的读侧拿的是「读那一刻」的 version，
    // 缺版本会被当成「文件不存在」→ 守卫写按 createIfAbsent 撞车（假的 stale）。
    for (const k of files.keys()) bump(k);
    const stale = (m) => Object.assign(new Error(m), { code: 'FS_STALE_VERSION' });
    return {
        files,
        async readText(p) { return files.has(p) ? files.get(p) : null; },
        async writeText(p, text, mode) {
            if (mode === 'create' && files.has(p)) throw stale(`${p} 已存在`);
            files.set(p, text); bump(p); return { version: versions.get(p) };
        },
        async readJson(p) { return files.has(p) ? JSON.parse(files.get(p)) : null; },
        async readJsonWithVersion(p) {
            return files.has(p)
                ? { value: JSON.parse(files.get(p)), version: versions.get(p) }
                : { value: null, version: null };
        },
        async writeJson(p, v) { files.set(p, JSON.stringify(v)); bump(p); },
        async writeJsonAtVersion(p, v, version) {
            const exists = files.has(p);
            if (version === null || version === undefined) { if (exists) throw stale('已存在'); }
            else if (!exists || versions.get(p) !== version) throw stale('版本不符');
            files.set(p, JSON.stringify(v)); bump(p);
        },
        async appendLine(p, line) {
            files.set(p, `${files.get(p) ?? ''}${line}\n`); bump(p);
        },
        async listNames(dir) {
            const prefix = `${dir}/`;
            return [...files.keys()].filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length));
        },
    };
}

function seed({ facts = [], cognition = [], body = '他在阵前报出境界：筑基三层。' } = {}) {
    const p = pathsFor(BOOK);
    const ios = memIo({
        [p.meta]: JSON.stringify({
            title: BOOK, genre: '仙侠', logline: '', stage: 'revising', phases: {},
            approvals: { outline: { 1: true } },
            chapters: {
                '1': {
                    title: '雪夜', versions: [1], latest: 1, chars: body.length, summary: 's',
                    files: [{ version: 1, file: `${BOOK}/正文/第1章-雪夜-v1.md` }],
                    path: `${BOOK}/正文/第1章-雪夜-v1.md`,
                },
            },
            cast: [], proposals: [{
                id: 'P1-abc', chapter: 1, status: 'pending', createdAt: '2026-01-01T00:00:00.000Z', baseVersion: 1,
            }],
        }),
        [p.facts]: JSON.stringify(facts),
        [p.cognition]: JSON.stringify(cognition),
        [p.proposal('P1-abc')]: JSON.stringify({
            id: 'P1-abc', chapter: 1, status: 'pending', baseVersion: 1, content: body,
        }),
        [`${BOOK}/正文/第1章-雪夜-v1.md`]: `${body}\n`,
        [p.writingRules]: JSON.stringify([]),
    });
    return { io: ios, p };
}

const CFG = { minChapterChars: 10, maxChapterChars: 9000, repetitionWindow: 10, scanTopK: 8 };

test('★ 提案 apply 带 ledger：事实行与认知行真的落进账本（含逐字证据）', async () => {
    const { io, p } = seed();
    const value = await applyProposal(io, BOOK, 'P1-abc', CFG, 'user', {
        ledger: {
            updates: parseFactLines('测试角色|境界|筑基三层'),
            evidences: parseFactEvidence('测试角色|境界|阵前报出境界：筑基三层'),
            cognitions: parseCognitionLines('读者|知道|主角已筑基'),
        },
    });
    assert.equal(value.ledger.facts, 1, '事实账本应落 1 行');
    assert.equal(value.ledger.cognition, 1, '认知账本应落 1 行');
    const facts = JSON.parse(io.files.get(p.facts));
    assert.equal(facts.length, 1);
    assert.equal(facts[0].entity, '测试角色');
    assert.equal(facts[0].key, '境界');
    assert.equal(facts[0].chapter, 1);
    assert.ok(String(facts[0].evidence ?? '').includes('筑基三层'), '证据随行落账，可回溯正文');
    const cog = JSON.parse(io.files.get(p.cognition));
    assert.equal(cog.length, 1);
    assert.equal(cog[0].subject, '读者');
});

test('★ 证据不逐字 → 账本不落、正文照常应用（降级不诈败）', async () => {
    const { io, p } = seed();
    const value = await applyProposal(io, BOOK, 'P1-abc', CFG, 'user', {
        ledger: {
            updates: parseFactLines('测试角色|境界|筑基三层'),
            // 正文里没有这句（编的）→ 证据校验必须拦
            evidences: parseFactEvidence('测试角色|境界|他已是无可争议的第一人'),
        },
    });
    assert.equal(value.status, 'applied', '★ 应用本身必须成功（账本失败不能拖垮改稿）');
    assert.equal(value.ledger.facts, 0);
    assert.ok(value.warnings.some((w) => w.includes('账本未回写')), '必须有一条可执行告警');
    assert.deepEqual(JSON.parse(io.files.get(p.facts)), [], '账本一行都不许伪造');
    // 证据校验不过 = 有意不回写：事务意图要么没写、要么写了也不带这些行
    // （意图里带了的话，下次恢复会绕过证据校验把被拒的行落进账本）。
    const journalRaw = io.files.get(p.commitJournal);
    const journal = journalRaw === undefined ? null : JSON.parse(journalRaw);
    assert.equal(journal, null, '证据校验不过 = 有意不回写，事务意图必须清掉（否则下次恢复会绕过证据校验落账）');
});

test('★ 同章改值冲突 → 账本不落并明确告警（与写章链同一判据）', async () => {
    const { io, p } = seed({
        facts: [{ entity: '测试角色', key: '境界', value: '炼气九层', chapter: 1, status: 'confirmed', ts: 't0' }],
    });
    const value = await applyProposal(io, BOOK, 'P1-abc', CFG, 'user', {
        ledger: { updates: parseFactLines('测试角色|境界|筑基三层') },
    });
    assert.equal(value.ledger.facts, 0);
    assert.ok(value.warnings.some((w) => w.includes('账本未回写') && w.includes('被拒绝')),
        `冲突必须当场说清（回执 warnings）：${JSON.stringify(value.warnings)}`);
    const facts = JSON.parse(io.files.get(p.facts));
    assert.equal(facts.length, 1, '旧行保留（版本化改稿不该抹掉历史）');
    assert.equal(facts[0].value, '炼气九层');
});

test('★ 不带账本入参时明说「账本可能停在旧世界线」（不静默）', async () => {
    const { io } = seed();
    const value = await applyProposal(io, BOOK, 'P1-abc', CFG, 'user');
    assert.equal(value.ledger.provided, false);
    assert.equal(value.ledger.facts, 0);
    assert.ok(value.warnings.some((w) => w.includes('未带账本更新')), '提示要有，但不阻断');
});
