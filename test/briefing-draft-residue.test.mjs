// test/briefing-draft-residue.test.mjs — 书根 .draft-* 残留告警。
//
// 实证：模型爱先用宿主 write 在书根写 `.draft-ch1.md`，写完再「搬」进
// novel_write_chapter——那一步绕过了门禁、版本记录与账本联动，搬完还常常不删
// （新书《某历史本》的 .draft-ch1.md 至今还在书根）。
//
// 这条告警的定位是**行为纠正**（别再往书根写），不是让模型去删文件——
// 它手上没有删除工具，让它删只会制造它做不到的动作。

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildBriefing } from '../lib/briefing.js';

const CONFIG = { contextBudgetChars: 6000, minChapterChars: 2000, maxChapterChars: 4000 };

/** 内存 io（与 clone 测试同款最小接口子集）。 */
function memIo(files) {
    return {
        async readJson(p) { const t = files.get(p); return t === undefined ? null : JSON.parse(t); },
        async readText(p) { return files.get(p) ?? null; },
        async writeText(p, text) { files.set(p, text); return { version: 1 }; },
        async writeJson(p, v) { files.set(p, JSON.stringify(v, null, 2) + '\n'); return { version: 1 }; },
        async listNames(p) { return [...files.keys()].filter((k) => k.startsWith(`${p}/`)).map((k) => k.slice(p.length + 1)); },
        async appendLine(p, line) { files.set(p, (files.get(p) ?? '') + line + '\n'); },
    };
}

function baseFiles(overrides = []) {
    const files = new Map();
    files.set('书/novel.json', JSON.stringify({
        title: '书', genre: '古言', logline: '一句话',
        chapters: {}, cast: [], proposals: [], sessions: ['sess-1'],
    }, null, 2));
    files.set('书/大纲/细纲/第1章.md', '## 本章必写场景\n- 场景甲\n\n## 本章禁止偏离项\n- 不写乙');
    for (const [k, v] of overrides) files.set(k, v);
    return files;
}

const NOVEL = { title: '书', chapters: {}, cast: [], logline: '一句话' };

test('★ 书根有 .draft 残留 → 简报警告，且措辞指向行为（别再往书根写）', async () => {
    const files = baseFiles([['书/.draft-ch1.md', '草稿正文']]);
    const r = await buildBriefing({
        config: CONFIG, io: memIo(files), book: '书', novel: NOVEL, n: 1, audience: 'session',
    });
    const warn = (r.warnings ?? []).find((w) => w.includes('草稿残留'));
    assert.ok(warn, `必须报草稿残留，实得：${JSON.stringify(r.warnings)}`);
    assert.ok(warn.includes('novel_write_chapter'), '必须指回正确落盘通道，光说「有残留」模型不知道该怎么办');
    assert.ok(warn.includes('宿主 write'), '必须点名错误动作（宿主 write），否则模型不会改习惯');
});

test('书根干净 → 不报（不制造噪音）', async () => {
    const files = baseFiles();
    const r = await buildBriefing({
        config: CONFIG, io: memIo(files), book: '书', novel: NOVEL, n: 1, audience: 'session',
    });
    assert.equal((r.warnings ?? []).filter((w) => w.includes('草稿残留')).length, 0, '干净的书根不许报警');
});

test('只认书根的 .draft 前缀：正文/细纲里的同名文件不算残留', async () => {
    const files = baseFiles([
        ['书/正文/.draft-tmp.md', '正文目录里的临时文件（不该被当成书根残留）'],
    ]);
    const r = await buildBriefing({
        config: CONFIG, io: memIo(files), book: '书', novel: NOVEL, n: 1, audience: 'session',
    });
    assert.equal((r.warnings ?? []).filter((w) => w.includes('草稿残留')).length, 0,
        '扫描范围是书根一层，子目录里的文件不该误报');
});

test('io 没有 listNames（老 io 实现）时不崩、不误报', async () => {
    const io = memIo(baseFiles([['书/.draft-ch1.md', '草稿']]));
    delete io.listNames; // 模拟接口缺失
    const r = await buildBriefing({ config: CONFIG, io, book: '书', novel: NOVEL, n: 1, audience: 'session' });
    assert.ok(r, 'listNames 缺失只影响这条旁证，绝不能拖垮整份简报');
    assert.equal((r.warnings ?? []).filter((w) => w.includes('草稿残留')).length, 0);
});

test('目录列举抛错（权限/沙箱）时不崩', async () => {
    const io = memIo(baseFiles());
    io.listNames = async () => { throw new Error('readdir EACCES'); };
    const r = await buildBriefing({ config: CONFIG, io, book: '书', novel: NOVEL, n: 1, audience: 'session' });
    assert.ok(r, '列举失败一律当没有，旁证缺失不阻断简报');
});

test('★ listNames 存在但同步抛（非 async 实现）时不崩', async () => {
    // 这是旧写法 `?.(book).catch(...)` 唯一真正漏掉的形态：`.catch` 只能兜 async reject，
    // listNames 若**同步 throw**，异常在 `.catch` 挂上之前就冒出来了。try/catch 两种都收。
    const io = memIo(baseFiles());
    io.listNames = () => { throw new Error('sync boom'); };
    const r = await buildBriefing({ config: CONFIG, io, book: '书', novel: NOVEL, n: 1, audience: 'session' });
    assert.ok(r, '同步抛同样只影响这条旁证，不许拖垮简报');
    assert.equal((r.warnings ?? []).filter((w) => w.includes('草稿残留')).length, 0);
});

// ── 连续 N 章无钩拖账（欠账阻断 B-1 绕过路径的显性化）────────────────────────
//
// 欠账阻断只在「欠账未还 **且** 本章开新钩」触发（content-gate ②），无钩章只走 warning
// ——「无钩章可绕过欠账阻断」是事实（那边代码注释自认）。这条不改阻断口径，只把
// 「连续多章章末无钩 + 台账还有没回收的伏笔」变成写前简报里每章都看得见的信号。

const NO_HOOK_TAIL = '他把窗闩落好，又把油灯拨暗了一点，才转身回里屋。';

function hookTestFiles({ tail = NO_HOOK_TAIL, foreshadows = null } = {}) {
    const files = baseFiles();
    const chapters = {};
    for (const k of [1, 2, 3]) {
        chapters[String(k)] = { title: `第${k}章`, summary: '过渡', path: `书/正文/第${k}章.md` };
        files.set(`书/正文/第${k}章.md`, `第${k}章的正文写完了。${tail}`);
    }
    if (foreshadows !== null) files.set('书/账本/伏笔.json', JSON.stringify(foreshadows));
    return { files, novel: { title: '书', chapters, cast: [], logline: '一句话' } };
}

test('★ 连续 3 章章末无钩 + 台账有未回收伏笔 → 简报显性点名（欠账拖着没人接）', async () => {
    const { files, novel } = hookTestFiles({
        foreshadows: [{ id: 'F1', setup: '雨夜那双布鞋', chapter: 1, plan: 3, payoffChapter: null }],
    });
    const r = await buildBriefing({ config: CONFIG, io: memIo(files), book: '书', novel, n: 4, audience: 'session' });
    const warn = (r.warnings ?? []).find((w) => w.includes('连续 3 章章末未检出语义钩子'));
    assert.ok(warn, `必须点名，实得：${JSON.stringify(r.warnings)}`);
    assert.ok(warn.includes('F1'), '要点名欠着的伏笔 id，否则不知道欠的是哪笔');
    assert.ok(warn.includes('语义钩'), '要给出修法（本章末段用语义钩收尾）');
});

test('连续无钩但台账没有未回收伏笔 → 不点名（没欠账就不叫「拖账」）', async () => {
    const { files, novel } = hookTestFiles({ foreshadows: [] });
    const r = await buildBriefing({ config: CONFIG, io: memIo(files), book: '书', novel, n: 4, audience: 'session' });
    assert.equal((r.warnings ?? []).filter((w) => w.includes('连续 3 章章末未检出语义钩子')).length, 0,
        `空台账不许点名：${JSON.stringify(r.warnings)}`);
});

test('最近 3 章章末有钩 → 不点名（不冤枉正常节奏）', async () => {
    const { files, novel } = hookTestFiles({
        tail: '他把窗闩落好，才回头看向门外——是谁在这么晚敲门？',
        foreshadows: [{ id: 'F1', setup: '雨夜那双布鞋', chapter: 1, plan: 3, payoffChapter: null }],
    });
    const r = await buildBriefing({ config: CONFIG, io: memIo(files), book: '书', novel, n: 4, audience: 'session' });
    assert.equal((r.warnings ?? []).filter((w) => w.includes('连续 3 章章末未检出语义钩子')).length, 0,
        `有钩的章不许点名：${JSON.stringify(r.warnings)}`);
});
