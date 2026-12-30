// test/samples-library.test.mjs — 合成样例库 + 发布验收脚本（scripts/verify-release.mjs）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bootPlugin } from './helpers/plugin.mjs';
import { verifyRelease } from '../scripts/verify-release.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SAMPLE = '灯下归客';

test('合成样例库：真工具链加载零硬伤，简报/机审/质量体检全通', async () => {
    const boot = await bootPlugin();
    try {
        fs.cpSync(path.join(REPO, 'samples', SAMPLE), path.join(boot.root, SAMPLE), { recursive: true });
        const t = (name) => boot.tool(name);
        const exec = boot.exec;

        const check = await t('novel_project').execute({ action: 'check', book: SAMPLE }, exec);
        assert.equal(check.continuity.errors, 0, `样例书一致性硬伤：${JSON.stringify(check.continuity.issues)}`);
        assert.equal(check.continuity.warnings, 0, `样例书一致性应有零告警：${JSON.stringify(check.continuity.issues)}`);

        const brief = await t('novel_briefing').execute({ book: SAMPLE, chapter: 2 }, exec);
        assert.ok(brief.sections.length > 0, '简报要有分段');
        assert.ok(brief.rendered.includes('第2章'), '简报全文应含本章细纲');
        assert.ok(!brief.warnings.some((w) => w.includes('细纲不存在')), `第2章细纲应在：${brief.warnings.join(' | ')}`);

        for (const chapter of [1, 2]) {
            const audit = await t('novel_audit').execute({ book: SAMPLE, chapter }, exec);
            assert.equal(audit.verdict.ok, true, `第${chapter}章机审应通过：${audit.verdict.problems?.join('；')}`);
            assert.equal(audit.endingHook.detected, true, `第${chapter}章章末应有钩子`);
            assert.deepEqual(audit.coverage.missing, [], `第${chapter}章细纲要素应全部覆盖`);
        }

        const quality = await t('novel_quality').execute({ action: 'check', book: SAMPLE }, exec);
        assert.equal(quality.check.ok, true, `样例书静态体检应通过：${JSON.stringify(quality.check)}`);
        assert.equal(quality.total, 0, '样例书不应带质量债');

        const status = await t('novel_project').execute({ action: 'status', book: SAMPLE }, exec);
        assert.equal(status.chapterCount ?? Object.keys(status.chapters ?? {}).length, 2, '样例应有两章');
    } finally {
        boot.cleanup();
    }
});

test('发布验收：真实仓库通过；版本漂移 / 隐私泄漏 / 缺产物 / 缺文件都能拦住', () => {
    const real = verifyRelease(REPO, { audit: false });
    assert.equal(real.ok, true, `真实仓库验收未过：${real.checks.filter((c) => !c.ok).map((c) => `${c.name}(${c.detail})`).join('；')}`);

    // 最小假仓库：逐项篡改验证脚本真的在判（不是恒绿）
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-verify-'));
    try {
        const write = (rel, text) => {
            const abs = path.join(root, rel);
            fs.mkdirSync(path.dirname(abs), { recursive: true });
            fs.writeFileSync(abs, text);
        };
        const reset = () => {
            fs.rmSync(root, { recursive: true, force: true });
            const pkg = {
                name: 'x', version: '9.9.9', files: ['README.md', 'lib'],
            };
            write('package.json', JSON.stringify(pkg, null, 2));
            write('src/client/index.js', "export const PLUGIN_VERSION = '9.9.9';\n");
            write('server.json', JSON.stringify({ version: '9.9.9', packages: [{ version: '9.9.9' }] }, null, 2));
            write('lib/client.js', '// ⚠️ 自动生成，请勿直接编辑\nconst v = "9.9.9";\n');
            write('CHANGELOG.md', '# Changelog\n\n## v9.9.9 (2026-01-01)\n\n- x\n');
            write('README.md', 'ok\n');
            write('lib/index.js', 'export {};\n');
            write('samples/样书/novel.json', JSON.stringify({
                title: '样书', sessions: [],
                chapters: { 1: { path: '样书/正文/第1章-v1.md' } },
            }));
            write('samples/样书/大纲/细纲/第1章.md', '细纲\n');
            write('samples/样书/正文/第1章-v1.md', '正文\n');
        };
        const failed = (r, name) => r.checks.find((c) => c.name === name)?.ok === false;

        reset();
        assert.equal(verifyRelease(root, { audit: false }).ok, true, '基线夹具应当全过');

        reset(); write('server.json', JSON.stringify({ version: '1.0.0', packages: [{ version: '9.9.9' }] }));
        assert.ok(failed(verifyRelease(root, { audit: false }), '版本四落点一致'), 'server.json 版本漂移要拦');

        reset(); write('README.md', '联系 /Users/alice/work/novel\n');
        assert.ok(failed(verifyRelease(root, { audit: false }), '发行面隐私扫描零命中'), '个人绝对路径要拦');

        reset(); write('README.md', 'key=sk-abcdefghijklmnopqrstuvwx\n');
        assert.ok(failed(verifyRelease(root, { audit: false }), '发行面隐私扫描零命中'), '疑似密钥要拦');

        reset(); write('lib/client.js', 'const v = "9.9.9";\n');
        assert.ok(failed(verifyRelease(root, { audit: false }), '客户端产物就绪'), '缺自动生成标记要拦');

        reset(); fs.rmSync(path.join(root, 'README.md'));
        assert.ok(failed(verifyRelease(root, { audit: false }), 'package.json files 清单存在'), 'files 缺文件要拦');

        reset(); write('CHANGELOG.md', '# Changelog\n\n## v9.9.8\n\n- old\n');
        assert.ok(failed(verifyRelease(root, { audit: false }), 'CHANGELOG 含当前版本段头'), '缺当前版本段头要拦');

        reset(); fs.rmSync(path.join(root, 'samples/样书/正文/第1章-v1.md'));
        assert.ok(failed(verifyRelease(root, { audit: false }), '合成样例库结构自洽'), '样例缺正文要拦');

        reset(); write('samples/样书/novel.json', JSON.stringify({
            title: '样书', sessions: ['sess-x'],
            chapters: { 1: { path: '样书/正文/第1章-v1.md' } },
        }));
        assert.ok(failed(verifyRelease(root, { audit: false }), '合成样例库结构自洽'), '样例带会话归属要拦');
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});
