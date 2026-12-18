// test/preset-shadow.test.mjs — 预设遮蔽与部署物完整性探测（0.24.x）。
//
// 口径：模块零 IO（fs 注入，与 lib/host-config.js 同口径），只读不写。
// 探测两类失效：① 用户 composition 声明了同名 preset（宿主按 scope 压过插件 roster，
// 模型看不见）；② 部署目录无清单 / 清单 digest 对不上。宁漏勿误报——解析不到
// config.id 的声明按未声明处理，registry 行不算 preset 声明。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import { probePresetShadow as probePure, findPresetDeclarations } from '../lib/preset-shadow.js';
import { PRESET_ID } from '../lib/preset-deploy.js';

/** 纯模块 probePresetShadow 的测试入口：presetId 恒传本插件的（模拟宿主面封装层行为）。 */
const probe = (env) => probePure({ presetId: PRESET_ID, ...env });

const sha = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

const PRESET_YML = 'name: 小说锻炉\norder: 5\n';
const AGENT_YML = 'persona 行\n';
const DEPLOY = '/home/.agent-presets/novel-forge';

/** 内存假 fs：files 是绝对路径 → 文本 的 Map；dirs 是目录路径 Set。 */
function makeFakeFs({ files = new Map(), dirs = new Set() } = {}) {
    return {
        existsSync: (p) => files.has(p) || dirs.has(p),
        readdirSync: (p) => {
            const prefix = p.replace(/\/$/, '') + '/';
            const names = new Set();
            for (const k of [...files.keys(), ...dirs]) if (k.startsWith(prefix)) names.add(k.slice(prefix.length));
            return [...names];
        },
        readFileSync: (p) => {
            if (files.has(p)) return files.get(p);
            const err = new Error(`ENOENT ${p}`);
            err.code = 'ENOENT';
            throw err;
        },
        statSync: (p) => ({ isDirectory: () => dirs.has(p) }),
    };
}

/** 一份「部署物与清单 digest 全部一致」的干净家底。 */
function cleanHome(extra = {}) {
    const manifest = JSON.stringify({
        version: '1.15.10',
        files: { 'preset.yml': sha(PRESET_YML), 'agent.cordis.yml': sha(AGENT_YML) },
    });
    const files = new Map([
        [`${DEPLOY}/preset.yml`, PRESET_YML],
        [`${DEPLOY}/agent.cordis.yml`, AGENT_YML],
        [`${DEPLOY}/.deploy.json`, manifest],
        ...(extra.files ? [...extra.files.entries()] : []),
    ]);
    const dirs = new Set([DEPLOY, ...(extra.dirs ? [...extra.dirs] : [])]);
    return makeFakeFs({ files, dirs });
}

test('探测：部署物完整且无同名 preset → ok', () => {
    const r = probe({ fs: cleanHome(), dshHome: '/home' });
    assert.equal(r.ok, true, r.message);
    assert.deepEqual(r.findings, []);
    assert.equal(r.deployedPreset, DEPLOY);
});

test('探测：未指定 DSH home 直接跳过（不摸盘）', () => {
    const r = probe({ fs: makeFakeFs(), dshHome: '' });
    assert.equal(r.ok, true);
    assert.deepEqual(r.findings, []);
});

test('探测：缺 fs 注入 fail-loud（不给「悄悄没探测」的绿灯）', () => {
    const r = probe({ dshHome: '/home' });
    assert.equal(r.ok, false);
    assert.match(r.message, /需要注入 fs/);
});

test('探测：部署目录存在但无 .deploy.json → no-manifest（纪律来源不明）', () => {
    const files = new Map([[`${DEPLOY}/preset.yml`, PRESET_YML]]);
    const r = probe({ fs: makeFakeFs({ files, dirs: new Set([DEPLOY]) }), dshHome: '/home' });
    assert.equal(r.ok, false);
    assert.ok(r.findings.some((f) => f.kind === 'no-manifest'));
});

test('探测：部署文件被手工改过 → digest-mismatch', () => {
    const fs = cleanHome({
        files: new Map([[`${DEPLOY}/agent.cordis.yml`, '用户改了一行\n']]),
    });
    const r = probe({ fs, dshHome: '/home' });
    assert.equal(r.ok, false);
    const hit = r.findings.find((f) => f.kind === 'digest-mismatch');
    assert.ok(hit, r.message);
    assert.match(hit.detail, /agent\.cordis\.yml/);
});

test('探测：部署目录里出现清单外文件 → foreign-file（.user.bak 不算）', () => {
    const r = probe({
        fs: cleanHome({
            files: new Map([
                [`${DEPLOY}/agent.cordis.yml.user.bak`, '本插件自己的备份，不算外来'],
                [`${DEPLOY}/rogue.md`, '外来文件'],
            ]),
        }),
        dshHome: '/home',
    });
    assert.equal(r.ok, false);
    assert.ok(r.findings.some((f) => f.kind === 'foreign-file' && f.detail.includes('rogue.md')));
    assert.ok(!r.findings.some((f) => f.detail.includes('.user.bak')), '本插件备份不得误报');
});

test('探测：用户 composition 声明同名 preset → same-id-shadow', () => {
    const shadowYaml = [
        '# 用户自己的一条 preset 行（宿主按 scope 压过插件 roster）',
        '- id: preset-novel-forge',
        '  name: "@deepseek-ai/dsh-agent-preset"',
        '  config:',
        '    id: novel-forge',
        '    plugins: []',
    ].join('\n');
    const r = probe({
        fs: cleanHome({ files: new Map([['/home/profiles/web/cordis.patch.yml', shadowYaml]]), dirs: new Set(['/home/profiles/web']) }),
        dshHome: '/home',
    });
    const shadow = r.findings.filter((f) => f.kind === 'same-id-shadow');
    assert.equal(shadow.length, 1, r.message);
    assert.match(shadow[0].detail, /web/);
    assert.match(shadow[0].detail, /cordis\.patch\.yml/);
});

test('探测：同插件不同 id / registry 行 → 不报', () => {
    const yaml = [
        '- id: agent-preset-registry',
        '  name: "@deepseek-ai/dsh-agent-preset-registry"',
        '  config:',
        '    default: standard',
        '',
        '- id: preset-data-agent',
        '  name: "@deepseek-ai/dsh-agent-preset"',
        '  config:',
        '    id: data-agent',
        '    plugins: []',
    ].join('\n');
    const r = probe({
        fs: cleanHome({ files: new Map([['/home/profiles/web/cordis.yml', yaml]]), dirs: new Set(['/home/profiles/web']) }),
        dshHome: '/home',
    });
    assert.ok(!r.findings.some((f) => f.kind === 'same-id-shadow'), r.message);
    assert.equal(r.ok, true, '没有部署物异常时 registry/异 id 行不应让探测变红');
});

// ── findPresetDeclarations 行式解析单测 ─────────────────────────────────────

test('findPresetDeclarations：解析出 config.id，registry 行不误认', () => {
    const yaml = [
        '- id: preset-a',
        '  name: "@deepseek-ai/dsh-agent-preset"',
        '  config:',
        '    id: novel-forge',
        '    plugins:',
        '      - tools',
        '- id: agent-preset-registry',
        '  name: "@deepseek-ai/dsh-agent-preset-registry"',
        '  config:',
        '    default: standard',
    ].join('\n');
    const decls = findPresetDeclarations(yaml);
    assert.equal(decls.length, 1, '只应有一条（registry 行不算 preset 声明）');
    assert.equal(decls[0].presetId, 'novel-forge');
});

test('findPresetDeclarations：空文本 / 无 preset 行 → 空', () => {
    assert.deepEqual(findPresetDeclarations(''), []);
    assert.deepEqual(findPresetDeclarations('# just a comment\n- id: x\n  name: "other-plugin"\n'), []);
});

test('PRESET_ID 常量导出（对账用）', () => {
    assert.equal(PRESET_ID, 'novel-forge');
});
