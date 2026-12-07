// test/host-config.test.mjs — 面板宿主旋钮写回 profile patch 的回归钉。
// 三条命门：① 校验只收白名单旋钮+正确类型；② 写回是整体 config（不能丢 bundle 必需项）；
// ③ 只改 dsh-novel-forge 那一段，profile patch 里别人的 !!js / 注释 / 条目逐字不动。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
    HOST_KNOB_KEYS, BASE_KEYS, validateKnobValue, validateKnobValues,
    buildConfig, applyPatchText, readExistingConfig, writeHostConfig, probeUnmodeled,
} from '../lib/host-config.js';
import { KNOB_CATALOG, HOST_DEFAULTS } from '../lib/knobs.js';

test('宿主旋钮白名单与 HOME_DEFAULTS 对齐：11 个旋钮都有可编辑类型', () => {
    const host = KNOB_CATALOG.filter((k) => k.scope === 'host');
    assert.equal(HOST_KNOB_KEYS.length, host.length);
    for (const k of host) {
        assert.ok(['bool', 'int', 'enum'].includes(k.type), `${k.key} 必须声明控件类型`);
        assert.ok(k.key in HOST_DEFAULTS, `${k.key} 必须在缺省表里`);
    }
});

test('validateKnobValue：类型/边界/枚举逐一校验，未知 key 拒绝', () => {
    assert.equal(validateKnobValue('requireHumanApprove', true), null);
    assert.match(validateKnobValue('requireHumanApprove', 'true'), /开关/);
    assert.equal(validateKnobValue('repetitionWindow', 10), null);
    assert.match(validateKnobValue('repetitionWindow', 0), /不能小于/);
    assert.match(validateKnobValue('repetitionWindow', 999), /不能大于/);
    assert.match(validateKnobValue('repetitionWindow', 1.5), /整数/);
    assert.equal(validateKnobValue('quoteStyle', 'warn'), null);
    assert.match(validateKnobValue('quoteStyle', 'wat'), /block/);
    assert.match(validateKnobValue('not-a-knob', 1), /未知旋钮/);
    assert.match(validateKnobValues({}), /没有要保存/);
    assert.match(validateKnobValues([]), /对象/);
});

test('buildConfig：基础键 + 既有自定义键 + 本次改动，点号路径写成嵌套', () => {
    const cfg = buildConfig(
        { minChapterChars: 2000, maxChapterChars: 4000 },
        { repetitionWindow: 15, 'pacing.brake': 'warning' },
        { allowedHosts: ['example.com'], engine: { retries: 3 } },
    );
    assert.equal(cfg.minChapterChars, 2000);
    assert.equal(cfg.maxChapterChars, 4000);
    assert.equal(cfg.repetitionWindow, 15);
    assert.equal(cfg.pacing.brake, 'warning');
    assert.deepEqual(cfg.allowedHosts, ['example.com']);
    assert.deepEqual(cfg.engine, { retries: 3 });
    // 用户改的值最后写，胜出
    const over = buildConfig({ repetitionWindow: 99 }, { repetitionWindow: 7 }, { repetitionWindow: 11 });
    assert.equal(over.repetitionWindow, 7);
});

test('applyPatchText：只替换 dsh-novel-forge 段，其他条目/!!js/注释逐字保留', () => {
    const original = [
        '# 我的配置注释',
        '- id: sandbox-policy',
        '  config:',
        '    mode: !!js process.env.DSH_PERMISSION_MODE ?? "workspace-write"',
        '    workspaceRoot: /Users/me/Documents',
        '- id: dsh-novel-forge',
        '  name: dsh-novel-forge',
        '  config:',
        '    minChapterChars: 2000',
        '    repetitionWindow: 10',
        '- id: other-plugin',
        '  config:',
        "    url: 'https://example.com'",
        '',
    ].join('\n');
    const out = applyPatchText(original, buildConfig({}, { repetitionWindow: 15 }));
    assert.ok(out.includes('mode: !!js process.env.DSH_PERMISSION_MODE ?? "workspace-write"'), '!!js 原样保留');
    assert.ok(out.includes('# 我的配置注释'));
    assert.ok(out.includes("- id: other-plugin\n  config:\n    url: 'https://example.com'"), '别的条目不动');
    assert.ok(out.includes('repetitionWindow: 15'));
    assert.ok(out.includes('minChapterChars: 2000'), 'bundle 必需项必须写全');
    assert.equal(out.split('- id: dsh-novel-forge').length - 1, 1, '只出现一个该条目');
    assert.equal(readExistingConfig(out).repetitionWindow, 15);
});

test('applyPatchText：profile patch 里没有该条目时追加，不动原文', () => {
    const original = '- id: other\n  config:\n    x: 1\n';
    const out = applyPatchText(original, buildConfig({}, { requireHumanApprove: true }));
    assert.ok(out.startsWith(original), '原文逐字在前');
    assert.ok(out.includes('- id: dsh-novel-forge'));
    assert.ok(out.includes('requireHumanApprove: true'));
});

test('writeHostConfig：原子写 + 备份 + 幂等（同值二次写不动盘）', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-hostcfg-'));
    const patch = path.join(dir, 'cordis.patch.yml');
    fs.writeFileSync(patch, `- id: sandbox-policy\n  config:\n    mode: !!js 1 + 1\n`, 'utf8');
    const before = fs.readFileSync(patch, 'utf8');

    const r1 = writeHostConfig({ patchPath: patch, currentConfig: {}, values: { repetitionWindow: 12 }, fs });
    assert.deepEqual(r1.changed, ['repetitionWindow']);
    assert.ok(r1.backup && fs.existsSync(r1.backup), '写前留备份');
    assert.equal(fs.readFileSync(r1.backup, 'utf8'), before, '备份是原文');
    const after = fs.readFileSync(patch, 'utf8');
    assert.ok(after.includes('mode: !!js 1 + 1'));
    assert.ok(after.includes('repetitionWindow: 12'));

    const r2 = writeHostConfig({ patchPath: patch, currentConfig: {}, values: { repetitionWindow: 12 }, fs });
    assert.deepEqual(r2.changed, []);
    assert.equal(r2.backup, null, '幂等不备份');
    assert.equal(fs.readFileSync(patch, 'utf8'), after, '幂等不改盘');
});

test('writeHostConfig：非法值抛错且不写盘；缺 patchPath 明确报错', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-hostcfg-'));
    const patch = path.join(dir, 'cordis.patch.yml');
    fs.writeFileSync(patch, 'x: 1\n', 'utf8');
    assert.throws(() => writeHostConfig({ patchPath: patch, values: { quoteStyle: 'bad' }, fs }), /block/);
    assert.equal(fs.readFileSync(patch, 'utf8'), 'x: 1\n');
    assert.throws(() => writeHostConfig({ patchPath: '', values: { quoteStyle: 'warn' }, fs }), /profile patch/);
});

// ── 静默丢键回归钉（2026-12 实测事故：改 A 旋钮把 B 旋钮/用户手写键悄悄洗掉）────
// 旧实现从文本粗解析拼基座 + 整块替换：嵌套块/数组/无引号标量/!!js 全被洗掉。
// 新纪律：建模不了的键一律**逐字保留原文行**；只有本次改的旋钮顶层才从活配置重建。
test('writeHostConfig：面板写的嵌套旋钮块，保存别的旋钮时逐字保留（不丢 pacing.brake）', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-hostcfg-'));
    const patch = path.join(dir, 'cordis.patch.yml');
    fs.writeFileSync(patch, [
        '- id: dsh-novel-forge',
        '  name: dsh-novel-forge',
        '  config:',
        '    minChapterChars: 2000',
        '    maxChapterChars: 4000',
        '    pacing:',
        "      brake: 'warning'",
        '    repetitionWindow: 10',
        '',
    ].join('\n'), 'utf8');
    // 活配置里 pacing.brake 还没重载进（模拟保存后 ~2s HMR 窗口）——
    // 即使活值缺，面板自己写的嵌套块也保得住（原文行保留，不赌 HMR）。
    const r = writeHostConfig({
        patchPath: patch,
        currentConfig: { minChapterChars: 2000, maxChapterChars: 4000, repetitionWindow: 10 },
        values: { repetitionWindow: 15 },
        fs,
    });
    assert.deepEqual(r.changed, ['repetitionWindow']);
    const after = fs.readFileSync(patch, 'utf8');
    assert.ok(after.includes("brake: 'warning'"), '★ 嵌套旋钮块必须逐字保留（旧实现在这里静默洗掉它）');
    assert.ok(after.includes('repetitionWindow: 15'), '本次改动生效');
    // 幂等：再存一遍同值——保留行在，块不再漂移
    const r2 = writeHostConfig({
        patchPath: patch,
        currentConfig: { minChapterChars: 2000, maxChapterChars: 4000, repetitionWindow: 15 },
        values: { repetitionWindow: 15 },
        fs,
    });
    assert.deepEqual(r2.changed, [], '保留行原样拼回 → 同值二次写不动盘');
});

test('writeHostConfig：用户手写的 !!js 表达式/数组/无引号标量/嵌套块，全逐字保留', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-hostcfg-'));
    const patch = path.join(dir, 'cordis.patch.yml');
    const original = [
        '- id: dsh-novel-forge',
        '  name: dsh-novel-forge',
        '  config:',
        '    minChapterChars: 2000',
        '    maxChapterChars: 4000',
        '    workspaceRoot: /Users/me/Drafts',
        '    allowedHosts: [a.com, b.com]',
        '    engine:',
        "      primary: 'deepseek'",
        '    skipPresetDeploy: !!js false',
        '    repetitionWindow: 10',
        '',
    ].join('\n');
    fs.writeFileSync(patch, original, 'utf8');
    writeHostConfig({
        patchPath: patch,
        currentConfig: { minChapterChars: 2000, maxChapterChars: 4000, contextBudgetChars: 6000 },
        values: { contextBudgetChars: 8000 },
        fs,
    });
    const after = fs.readFileSync(patch, 'utf8');
    for (const probe of ['workspaceRoot: /Users/me/Drafts', 'allowedHosts: [a.com, b.com]', "engine:\n      primary: 'deepseek'", 'skipPresetDeploy: !!js false']) {
        assert.ok(after.includes(probe), `★ 用户资产必须逐字保留：${probe.split('\n')[0]}`);
    }
    assert.ok(after.includes('contextBudgetChars: 8000'), '本次改动生效');
    assert.equal(after.split('- id: dsh-novel-forge').length - 1, 1, '只出现一个该条目');
});

test('writeHostConfig：条目被裹在 - insert: 等外层（嵌套形态）→ 拒写不赌宿主形状', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-hostcfg-'));
    const patch = path.join(dir, 'cordis.patch.yml');
    fs.writeFileSync(patch, [
        '- insert:',
        '    - id: dsh-novel-forge',
        '      name: dsh-novel-forge',
        '      config:',
        '        minChapterChars: 2000',
        '',
    ].join('\n'), 'utf8');
    assert.throws(
        () => writeHostConfig({ patchPath: patch, currentConfig: {}, values: { repetitionWindow: 12 }, fs }),
        /insert|外层|手工核对/, '嵌套形态序列化形状未知——fail-loud，写出去可能是坏 YAML');
});

test('writeHostConfig：旋钮顶层被本次触碰时从活配置子对象重建（含同段其它子键）', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-hostcfg-'));
    const patch = path.join(dir, 'cordis.patch.yml');
    fs.writeFileSync(patch, [
        '- id: dsh-novel-forge',
        '  name: dsh-novel-forge',
        '  config:',
        '    minChapterChars: 2000',
        '    maxChapterChars: 4000',
        '    pacing:',
        "      brake: 'warning'",
        "      maxFastPerVolume: 3",
        '    repetitionWindow: 10',
        '',
    ].join('\n'), 'utf8');
    // 活配置里 pacing 两个子键都在（HMR 已重载完）
    writeHostConfig({
        patchPath: patch,
        currentConfig: {
            minChapterChars: 2000, maxChapterChars: 4000, repetitionWindow: 10,
            pacing: { brake: 'warning', maxFastPerVolume: 3 },
        },
        values: { 'pacing.brake': 'off' },
        fs,
    });
    const after = fs.readFileSync(patch, 'utf8');
    assert.ok(after.includes("brake: 'off'"), '本次改的旋钮生效');
    assert.ok(after.includes('maxFastPerVolume: 3'), '★ 同段其它子键不许丢（活配置子对象为基座）');
    assert.equal(after.split('pacing:').length - 1, 1, 'pacing 块只有一个头（保留行与重建行不能并存）');
});

// ── P1 回归钉：条目边界扫描必须只认 0 列 `- `，嵌套块里的 4/6 列 `- key: value` 不是边界 ──

test('★ applyPatchText：嵌套旋钮块里的列表项（4 空格 `- brake:`）不是条目边界，config 块不被截断', () => {
    // 模拟：dsh-novel-forge 的 config 里有 pacing 嵌套块（用户上轮保存过 pacing.brake），
    // 块里是 YAML 列表项（4 空格缩进 `- brake: warning`）。旧写法 /^\s*-\s+\S/ 把这个
    // 列表项当成条目边界，tail 从它后面开始，替换段丢了 pacing 块 → 写出去是截断 YAML。
    const original = [
        '- id: dsh-novel-forge',
        '  name: dsh-novel-forge',
        '  config:',
        '    minChapterChars: 2000',
        '    pacing:',
        '      - brake: warning',
        '      - maxFastPerVolume: 3',
        '- id: other-plugin',
        '  config:',
        "    url: 'https://example.com'",
        '',
    ].join('\n');

    const probe = probeUnmodeled(original);
    // pacing 是建模不了的嵌套块（raw === ''，后续深缩进行）→ 进 keptLines
    const pacingKept = probe.keptLines.find((k) => k.key === 'pacing');
    assert.ok(pacingKept, 'pacing 嵌套块必须被 probeUnmodeled 收进 keptLines');
    assert.ok(pacingKept.lines.some((l) => l.includes('brake')), 'pacing 块保留了列表项行（未被截断）');

    // 写另一个旋钮（repetitionWindow），验证 applyPatchText 不截断 pacing 块
    const out = applyPatchText(original, buildConfig({ repetitionWindow: 10 }, { repetitionWindow: 15 }, probe.modeled, new Set(['pacing'])), pacingKept ? [pacingKept] : []);
    assert.ok(out.includes('repetitionWindow: 15'), '本次改的旋钮生效');
    assert.ok(out.includes('pacing:'), 'pacing 块头还在（没被截断）');
    assert.ok(out.includes('brake: warning'), 'pacing 列表项还在（没被截断）');
    assert.ok(out.includes('maxFastPerVolume: 3'), 'pacing 第二个子键还在');
    assert.ok(out.includes("- id: other-plugin"), '下一个条目还在（边界识别正确）');
    // 幂等：二次写同值不动盘
    const probe2 = probeUnmodeled(out);
    const out2 = applyPatchText(out, buildConfig({ repetitionWindow: 15 }, { repetitionWindow: 15 }, probe2.modeled, new Set(['pacing'])), probe2.keptLines);
    assert.equal(out2, out, '同值二次写 = 幂等（内容不变不写盘）');
});


test('★ applyPatchText：条目级 2 列行（disabled / group / inject / 条目注释）逐字保留', () => {
    // 旧写法只留 id 行与紧邻的 name 行——`disabled: true` 会在一次保存后被静默洗掉，
    // 等于替用户把停用的插件重新启用。条目级行一律逐字保留，只重写 config 段。
    const original = [
        '- id: dsh-novel-forge',
        '  name: dsh-novel-forge',
        '  # 面板停用过一次，别偷偷打开',
        '  disabled: true',
        '  group: forge',
        '  inject: [subagents]',
        '  config:',
        '    minChapterChars: 2000',
        '    repetitionWindow: 10',
        '- id: other-plugin',
        '  config:',
        "    url: 'https://example.com'",
        '',
    ].join('\n');

    const out = applyPatchText(original, buildConfig({}, { repetitionWindow: 12 }));
    assert.ok(out.includes('  disabled: true'), 'disabled 必须保留（不许替用户启用）');
    assert.ok(out.includes('  # 面板停用过一次，别偷偷打开'), '条目注释必须保留');
    assert.ok(out.includes('  group: forge'), 'group 必须保留');
    assert.ok(out.includes('  inject: [subagents]'), 'inject 必须保留');
    assert.ok(out.includes('repetitionWindow: 12'), '本次改动生效');
    assert.ok(out.includes("- id: other-plugin"), '别的条目不动');
    // 条目级行不重复、幂等
    assert.equal(out.split('disabled: true').length - 1, 1, 'disabled 只出现一次');
    const probe2 = probeUnmodeled(out);
    const out2 = applyPatchText(out, buildConfig({ repetitionWindow: 12 }, { repetitionWindow: 12 }, probe2.modeled), probe2.keptLines);
    assert.equal(out2, out, '二次写同值 = 幂等');
});

test('★ probeUnmodeled：config 里的块式 YAML 列表不截断探测，列表之后的键/注释不丢', () => {
    // 旧边界 /^\s*-\s+\S/ 在任何列表项处收束探测 → allowedHosts 之后的 repetitionWindow
    // 既没进 modeled 也没进 keptLines，applyPatchText 的替换区把它整段丢掉（静默丢配置）。
    const original = [
        '- id: dsh-novel-forge',
        '  name: dsh-novel-forge',
        '  config:',
        '    minChapterChars: 2000',
        '    allowedHosts:',
        '      - localhost:3080',
        '      - 127.0.0.1',
        '    # 我手写的注释',
        '    repetitionWindow: 10',
        '- id: other-plugin',
        '  config:',
        "    url: 'https://example.com'",
        '',
    ].join('\n');

    const probe = probeUnmodeled(original);
    assert.equal(probe.modeled.repetitionWindow, 10, '列表之后的键必须继续被建模');
    const hosts = probe.keptLines.find((k) => k.key === 'allowedHosts');
    assert.ok(hosts, 'allowedHosts 块进 keptLines');
    assert.ok(hosts.lines.some((l) => l.includes('localhost:3080')), '块列表子项在 kept 块里');
    assert.ok(probe.keptLines.some((k) => k.lines.some((l) => l.includes('我手写的注释'))), 'config 内注释保留');

    const skip = new Set(probe.keptLines.map((k) => k.key));
    const out = applyPatchText(original, buildConfig({}, { scanTopK: 9 }, probe.modeled, skip), probe.keptLines);
    assert.ok(out.includes('scanTopK: 9'), '本次改动生效');
    assert.ok(out.includes('- localhost:3080') && out.includes('- 127.0.0.1'), '块列表子项不丢');
    assert.ok(out.includes('repetitionWindow: 10'), '列表之后的已有配置不丢');
    assert.ok(out.includes('# 我手写的注释'), 'config 内注释不丢');
    assert.ok(out.includes("- id: other-plugin"), '下一个条目还在');
});
