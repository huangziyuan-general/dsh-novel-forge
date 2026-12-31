// test/update-migrate.test.mjs — 更新检测（纯逻辑 + io + 客户端设置页动作）与旧数据迁移 CLI。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDom, loadClient } from './helpers/dom.mjs';
import {
    parseSemver, compareSemver, isNewerVersion, parseRegistryPayload, buildUpdateStatus, UPDATE_COMMAND,
} from '../lib/update-check.js';
import { checkForUpdate } from '../lib/update-check-io.js';
import { findBookDirs, planLegacyMigration, applyLegacyMigration } from '../scripts/migrate-legacy.mjs';
import { SCHEMA_VERSION } from '../lib/store.js';

const BUNDLE = new URL('../lib/client.js', import.meta.url);

test('semver：解析/比较/预发布排序/非法值', () => {
    assert.deepEqual(parseSemver('v1.2.3'), { major: 1, minor: 2, patch: 3, prerelease: null });
    assert.deepEqual(parseSemver('1.2.3-rc.1+build'), { major: 1, minor: 2, patch: 3, prerelease: 'rc.1' });
    assert.equal(parseSemver('1.2'), null);
    assert.equal(parseSemver('abc'), null);
    assert.equal(parseSemver(null), null);
    assert.equal(compareSemver('1.2.3', '1.2.3'), 0);
    assert.equal(compareSemver('1.2.4', '1.2.3'), 1);
    assert.equal(compareSemver('1.10.0', '1.9.9'), 1);
    assert.equal(compareSemver('1.0.0-rc.1', '1.0.0'), -1, '预发布低于正式版');
    assert.equal(compareSemver('1.0.0', '1.0.0-rc.1'), 1);
    assert.equal(compareSemver('1.0.0-rc.10', '1.0.0-rc.2'), 1, '纯数字标识按数值比较');
    assert.equal(compareSemver('1.0.0-alpha.beta', '1.0.0-alpha.1'), 1, '非数字标识大于数字标识');
    assert.equal(compareSemver('1.0.0-alpha', '1.0.0-alpha.1'), -1, '标识少者更小');
    assert.equal(compareSemver('1.0.0-1', '1.0.0-alpha'), -1);
    assert.equal(isNewerVersion('1.0.0-rc.10', '1.0.0-rc.2'), true);
    assert.equal(compareSemver('bad', '1.0.0'), null);
    assert.equal(isNewerVersion('1.16.1', '1.16.0'), true);
    assert.equal(isNewerVersion('1.16.0', '1.16.0'), false);
    assert.equal(isNewerVersion('1.15.9', '1.16.0'), false);
});

test('registry 响应解析：合法/缺 version/非对象', () => {
    const ok = parseRegistryPayload({ name: 'dsh-novel-forge', version: '1.17.0', dist: { tarball: 'https://x/y.tgz' } });
    assert.deepEqual(ok, { ok: true, version: '1.17.0', name: 'dsh-novel-forge', tarball: 'https://x/y.tgz' });
    assert.equal(parseRegistryPayload({ name: 'x' }).ok, false);
    assert.equal(parseRegistryPayload({ version: 'not-semver' }).ok, false);
    assert.equal(parseRegistryPayload(null).ok, false);
    assert.equal(parseRegistryPayload([]).ok, false);
});

test('buildUpdateStatus：落后/相同/超前/非法', () => {
    const outdated = buildUpdateStatus('1.16.0', '1.17.0');
    assert.equal(outdated.available, true);
    assert.equal(outdated.relation, 'outdated');
    assert.ok(outdated.message.includes('1.17.0') && outdated.message.includes(UPDATE_COMMAND));
    const current = buildUpdateStatus('1.16.0', '1.16.0');
    assert.equal(current.available, false);
    assert.equal(current.relation, 'current');
    const ahead = buildUpdateStatus('1.18.0', '1.16.0');
    assert.equal(ahead.available, false);
    assert.equal(ahead.relation, 'ahead');
    const bad = buildUpdateStatus('nope', '1.16.0');
    assert.equal(bad.relation, 'unknown');
});

test('checkForUpdate：伪造 fetch 覆盖成功/失败路径（不真连网）', async () => {
    const fetchOk = async (url, init) => {
        assert.match(url, /registry\.npmjs\.org\/dsh-novel-forge\/latest/);
        assert.equal(init.method, 'GET');
        return { ok: true, status: 200, json: async () => ({ version: '1.17.0' }) };
    };
    const r = await checkForUpdate('1.16.0', { fetchImpl: fetchOk, now: () => Date.UTC(2026, 0, 2) });
    assert.equal(r.available, true);
    assert.equal(r.latest, '1.17.0');
    assert.equal(r.checkedAt, '2026-01-02T00:00:00.000Z');
    assert.equal(r.source, 'https://registry.npmjs.org/dsh-novel-forge/latest');

    await assert.rejects(() => checkForUpdate('bad', { fetchImpl: fetchOk }), /版本号不合法/);
    await assert.rejects(
        () => checkForUpdate('1.16.0', { fetchImpl: async () => { throw new Error('ENOTFOUND registry.npmjs.org'); } }),
        /检测更新失败：无法连接 npm registry.*ENOTFOUND/,
    );
    await assert.rejects(
        () => checkForUpdate('1.16.0', { fetchImpl: async () => ({ ok: false, status: 502, json: async () => ({}) }) }),
        /HTTP 502/,
    );
    await assert.rejects(
        () => checkForUpdate('1.16.0', { fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ name: 'x' }) }) }),
        /缺少合法 version/,
    );
    await assert.rejects(
        () => checkForUpdate('1.16.0', { fetchImpl: async () => ({ ok: true, status: 200, json: async () => { throw new Error('bad json'); } }) }),
        /不是合法 JSON/,
    );
});

test('checkForUpdate：超时覆盖响应体读取（响应头已到但 JSON 卡住时按超时返回）', async () => {
    let abortedOnce = 0;
    const fetchSlowBody = async (url, init) => {
        const signal = init.signal;
        return {
            ok: true, status: 200,
            json: () => new Promise((_, reject) => {
                const fail = () => {
                    abortedOnce += 1;
                    const error = new Error('aborted');
                    error.name = 'AbortError';
                    reject(error);
                };
                if (signal?.aborted) fail();
                else if (signal) signal.addEventListener('abort', fail, { once: true });
            }),
        };
    };
    const started = Date.now();
    await assert.rejects(
        () => checkForUpdate('1.16.0', { fetchImpl: fetchSlowBody, timeoutMs: 40 }),
        /检测更新失败：请求 npm registry 超时/,
    );
    const elapsed = Date.now() - started;
    assert.equal(abortedOnce, 1, '响应体读取阶段应被 abort 中断');
    assert.ok(elapsed < 1000, `应在超时附近返回（实际 ${elapsed}ms）`);
});

test('客户端设置页：check-update 带当前版本请求 /update-check，结果与错误都可见', async () => {
    const requests = [];
    const VERSION = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
    let reply = { ok: true, value: {
        current: VERSION, latest: '1.17.0', available: true, relation: 'outdated',
        command: UPDATE_COMMAND, message: '有新版本 v1.17.0 可用', checkedAt: '2026-01-01T00:00:00.000Z',
    } };
    const fetch = (url) => {
        requests.push(String(url));
        if (reply.reject) return Promise.reject(new Error(reply.reject));
        if (reply.error) return Promise.resolve({ json: () => Promise.resolve({ ok: false, error: reply.error }) });
        return Promise.resolve({ json: () => Promise.resolve(reply) });
    };
    const dom = createDom();
    const mod = loadClient(dom, BUNDLE, { fetch });
    assert.equal(mod.exports.PLUGIN_VERSION, VERSION, '产物与源码版本应一致');
    const controller = mod.exports.__internals.createForgeController({ sessionId: 's1' });
    controller.state.version = VERSION;

    await controller.handleAction('check-update', { dataset: {} });
    const u = requests.find((x) => x.includes('/update-check'));
    assert.ok(u, `必须请求 /update-check，实际：${requests.join(', ')}`);
    assert.ok(u.includes(`current=${VERSION}`), `必须带当前版本：${u}`);
    assert.equal(controller.state.updateInfo.available, true);
    assert.equal(controller.state.updateChecking, false);
    assert.equal(controller.state.updateError, '');

    reply = { error: { code: 'UPDATE_CHECK_FAILED', message: '检测更新失败：HTTP 503' } };
    await controller.handleAction('check-update', { dataset: {} });
    assert.equal(controller.state.updateInfo, null, '检测失败不许保留旧的新版本提示');
    assert.match(controller.state.updateError, /HTTP 503/);
    assert.equal(controller.state.updateChecking, false);

    // state.version 为空时回落到 window 上的面板版本号（apply 写入）
    const before = requests.length;
    controller.state.version = '';
    await controller.handleAction('check-update', { dataset: {} });
    assert.equal(requests.length, before + 1, '应从 window 回退读版本号');
    assert.ok(requests[requests.length - 1].includes(`current=${VERSION}`));

    // 两处都拿不到版本号 → 直接报错、不发无效请求
    delete mod.sandbox.window.__NOVEL_FORGE_VERSION__;
    const before2 = requests.length;
    controller.state.version = '';
    await controller.handleAction('check-update', { dataset: {} });
    assert.equal(requests.length, before2, '版本未知时不发无效请求');
    assert.match(controller.state.updateError, /读不到当前面板版本号/);
});

test('旧数据迁移：dry-run 不写盘；--apply 备份+迁移+审计行；坏书/超前书不碰', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-migrate-'));
    try {
        const writeBook = (name, novel) => {
            const dir = path.join(root, name);
            fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(path.join(dir, 'novel.json'), typeof novel === 'string' ? novel : `${JSON.stringify(novel, null, 2)}\n`);
            return dir;
        };
        const legacy = { title: '旧书甲', genre: '悬疑', chapters: {}, cast: ['甲'] }; // 缺 schemaVersion/sessions/approvals/id/gateFailures/proposals
        const modern = { id: 'nb_x', schemaVersion: SCHEMA_VERSION, title: '新书乙', sessions: [], cast: [], proposals: [], chapters: {}, gateFailures: {}, approvals: { outline: {} } };
        const ahead = { schemaVersion: SCHEMA_VERSION + 5, title: '未来书丙' };
        const dirA = writeBook('旧书甲', legacy);
        const dirB = writeBook('新书乙', modern);
        writeBook('坏书丁', '{ not json');
        writeBook('未来书丙', ahead);
        fs.mkdirSync(path.join(root, '空目录'), { recursive: true });
        const beforeA = fs.readFileSync(path.join(dirA, 'novel.json'), 'utf8');

        assert.deepEqual(findBookDirs(root), ['坏书丁', '未来书丙', '旧书甲', '新书乙'].sort());

        // dry-run：只报告，不写盘
        const plan = planLegacyMigration(root);
        const pa = plan.books.find((b) => b.name === '旧书甲');
        assert.equal(pa.ok, true);
        assert.equal(pa.changed, true);
        assert.equal(pa.from, 0);
        assert.equal(pa.to, SCHEMA_VERSION);
        assert.ok(pa.notes.length > 0);
        assert.equal(fs.readFileSync(path.join(dirA, 'novel.json'), 'utf8'), beforeA, 'dry-run 不得改盘');
        assert.equal(fs.existsSync(path.join(dirA, '.novel')), false, 'dry-run 不得建 .novel');
        assert.equal(plan.books.find((b) => b.name === '新书乙').changed, false);
        assert.equal(plan.books.find((b) => b.name === '坏书丁').ok, false);
        assert.equal(plan.books.find((b) => b.name === '未来书丙').ahead, true);
        assert.equal(plan.books.find((b) => b.name === '未来书丙').changed, false);

        // apply
        const applied = applyLegacyMigration(root, { now: () => '2026-12-30T00:00:00.000Z' });
        assert.equal(applied.applied.length, 1);
        assert.equal(applied.applied[0].name, '旧书甲');
        assert.equal(applied.applied[0].backup, 'legacy-backup-2026-12-30T00-00-00-000Z.json');
        const migrated = JSON.parse(fs.readFileSync(path.join(dirA, 'novel.json'), 'utf8'));
        assert.equal(migrated.schemaVersion, SCHEMA_VERSION);
        assert.deepEqual(migrated.sessions, []);
        assert.deepEqual(migrated.approvals, { outline: {} });
        assert.ok(typeof migrated.id === 'string' && migrated.id !== '');
        const backup = fs.readFileSync(path.join(dirA, '.novel', applied.applied[0].backup), 'utf8');
        assert.equal(backup, beforeA, '备份必须是迁移前原文');
        const audit = fs.readFileSync(path.join(dirA, '.novel', 'audit.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
        assert.equal(audit.length, 1);
        assert.equal(audit[0].action, 'legacy/migrate');
        assert.equal(audit[0].from, 0);
        assert.equal(audit[0].to, SCHEMA_VERSION);
        assert.equal(audit[0].actor, 'cli');

        // 重复 apply 幂等：没有需要迁移的书、不再写备份
        const again = applyLegacyMigration(root);
        assert.equal(again.applied.length, 0);
        // 坏书/未来书原样不动、不建 .novel
        assert.equal(fs.existsSync(path.join(root, '坏书丁', '.novel')), false);
        assert.equal(JSON.parse(fs.readFileSync(path.join(root, '未来书丙', 'novel.json'), 'utf8')).schemaVersion, SCHEMA_VERSION + 5);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});
