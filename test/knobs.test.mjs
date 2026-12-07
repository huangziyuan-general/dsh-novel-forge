// test/knobs.test.mjs — 可控旋钮家底表（lib/knobs.js）回归钉。
//
// 病根（2026-12 用户点破）：一批可控项「没人知道存在 / 知道不知道怎么改 / 知道也不知道何时该改」
// ——22 本书实测 preferences 0 本用过、requireHuman* 0 开。解法是「旋钮 + 何时该动 + 在哪改」
// 收成一份家底表，喂痛信号文案 / status 回执 / 设置页三处，不抄第二份。本测试钉死这份表的语义。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { KNOB_CATALOG, HOST_DEFAULTS, readKnobs, platformOptions } from '../lib/knobs.js';

test('家底表是单一事实源：每个旋钮有 作用域/人话名/何时该动/在哪改', () => {
    assert.ok(KNOB_CATALOG.length >= 12, '旋钮数（host + book 两层）');
    for (const k of KNOB_CATALOG) {
        assert.ok(['host', 'book'].includes(k.scope), `scope 必须是 host/book：${k.key}`);
        assert.equal(typeof k.label, 'string');
        assert.equal(typeof k.hint, 'string', `${k.key} 必须说清「何时该动」（静默的病根之一）`);
        assert.equal(typeof k.where, 'string', `${k.key} 必须说清「在哪改」（静默的病根之二）`);
    }
});

test('readKnobs：host 旋钮缺省判 atDefault=true，显式给值才 atDefault=false', () => {
    const rows = readKnobs({}, null, { preferenceCount: 0 });
    const byKey = new Map(rows.map((r) => [r.key, r]));
    // 全缺省宿主配置：requireHuman* 未设 → 缺省档
    assert.equal(byKey.get('requireHumanApprove').atDefault, true, '没配 = 缺省档');
    assert.equal(byKey.get('contextBudgetChars').atDefault, true);
    assert.equal(byKey.get('contextBudgetChars').current, undefined, 'host 级没配就 current=undefined（不臆造值）');
    // 显式改一个：requireHumanApprove=true → 脱离缺省
    const on = readKnobs({ requireHumanApprove: true }, null, { preferenceCount: 0 });
    assert.equal(on.find((r) => r.key === 'requireHumanApprove').atDefault, false, '显式开 B 闸门 = 非缺省');
    assert.equal(on.find((r) => r.key === 'requireHumanApprove').current, true);
});

test('readKnobs：host 嵌套键（pacing.brake / consistencyReview.enabled）按点号取值', () => {
    const rows = readKnobs({ pacing: { brake: 'warning' }, consistencyReview: { enabled: true } }, null, { preferenceCount: 0 });
    const byKey = new Map(rows.map((r) => [r.key, r]));
    assert.equal(byKey.get('pacing.brake').current, 'warning');
    assert.equal(byKey.get('pacing.brake').atDefault, false, '默认是 blocking，改成 warning = 非缺省');
    assert.equal(byKey.get('consistencyReview.enabled').current, true);
    // 没配的嵌套键 → current undefined
    const bare = readKnobs({}, null, { preferenceCount: 0 });
    assert.equal(bare.find((r) => r.key === 'pacing.brake').current, undefined);
});

test('readKnobs：book 旋钮 charLimits/platform 读自 novel，且给「生效区间」', () => {
    const rows = readKnobs({}, { platform: 'fanqie', charLimits: { min: 2500, max: 3500 } }, { preferenceCount: 0 });
    const byKey = new Map(rows.map((r) => [r.key, r]));
    assert.equal(byKey.get('charLimits').current, '2500-3500', '自定义区间回显');
    assert.equal(byKey.get('charLimits').hasValue, true);
    assert.equal(byKey.get('platform').current, 'fanqie');
    // 无自定义 + 无平台 → charLimits 未设、走生效口径
    const bare = readKnobs({}, { charLimits: undefined, platform: undefined }, { preferenceCount: 0 });
    const b = new Map(bare.map((r) => [r.key, r]));
    assert.equal(b.get('charLimits').hasValue, false, '没设自定义 = 未设（不当成有值）');
});

test('readKnobs：preferences 未读（preferenceCount undefined）标 unknown，绝不误报「0 条」', () => {
    // 调用方没读台账（传 undefined）→ known:false，不臆造
    const unread = readKnobs({}, { platform: '' }, {});
    const p = unread.find((r) => r.key === 'preferences');
    assert.equal(p.known, false, '未读要如实标 unknown，否则面板把「没读」显示成「没设」');
    // 读了且为 0 → known:true, hasValue:false
    const read0 = readKnobs({}, { platform: '' }, { preferenceCount: 0 });
    assert.equal(read0.find((r) => r.key === 'preferences').known, true);
    assert.equal(read0.find((r) => r.key === 'preferences').hasValue, false);
    // 读了且有 2 条
    const read2 = readKnobs({}, { platform: '' }, { preferenceCount: 2 });
    const p2 = read2.find((r) => r.key === 'preferences');
    assert.equal(p2.hasValue, true, '有偏好 = 非缺省');
    assert.equal(p2.atDefault, false);
});

test('platformOptions 给出版本已知的平台清单（设置页「投放平台」格用）', () => {
    const ids = platformOptions();
    assert.ok(ids.length >= 5, '至少 5 个平台（起点/番茄/晋江/七猫/飞卢）');
    for (const id of ids) assert.equal(typeof id, 'string');
});

test('痛点焊旋钮的钩子：某痛信号应能定位到对应旋钮（charLimits 之于字数）', () => {
    // 这是「字数不够 → 区间可调」那条线的锚点：字数类痛该指到 charLimits
    const rows = readKnobs({}, { charLimits: null }, { preferenceCount: 0 });
    const cl = rows.find((r) => r.key === 'charLimits');
    assert.equal(cl.scope, 'book', '字数区间是书级（面板能改），痛信号要指到对的那层');
    assert.match(cl.hint, /字数/);
    assert.match(cl.where, /chars|本章字数/);
});

test('★ HOST_DEFAULTS 与 lib/index.js 的 Config 默认逐项一致（双处默认值不得漂移）', async () => {
    const { Config } = await import('../lib/index.js');
    const parsed = Config({}); // schemastery 的 schema 是可调用对象，不是 zod 的 .parse
    // 这两个键不在 zod schema（apply() 手工 fail-fast 校验，缺省当 false 用）——
    // schema 侧读出 undefined、家底表必须报 false（面板显示「关」）。
    const outOfSchema = new Set(['requireHumanApprove', 'requireHumanProject']);
    for (const key of outOfSchema) {
        assert.ok(key in HOST_DEFAULTS, `${key} 应在 HOST_DEFAULTS 里（键名写错会让豁免静默失效）`);
    }
    for (const [key, expected] of Object.entries(HOST_DEFAULTS)) {
        const actual = key.split('.').reduce((o, k) => (o == null ? undefined : o[k]), parsed);
        if (outOfSchema.has(key)) {
            assert.equal(actual, undefined, `${key} 已进 Config schema？把它从豁免名单挪走，改走逐项比对`);
            assert.equal(expected, false, `${key} 缺省必须是 false`);
        } else {
            assert.equal(actual, expected, `${key}：knobs.js 缺省与 Config 默认漂移（改默认值两处都要动）`);
        }
    }
});
