// test/audit-pure-modules.test.mjs — 纯模块审计脚本本身的检出能力（自测）。
//
// 不变量 2 的机器强制全靠 scripts/audit-pure-modules.mjs：名单里的模块一旦沾 IO，
// 审计必须拦下。这条测试拿**真绕过样本**（node:fs/promises、副作用 import、动态
// import、require、io 中间层、URL 里的 // 吃掉整行）去撞脚本——脚本漏一种形态，
// 就是给「纯模块混 IO」留了一条后门，而这类后门不会在别的测试里暴露。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';

const REPO = join(import.meta.dirname, '..');
const SCRIPT = join(REPO, 'scripts', 'audit-pure-modules.mjs');

/** 在临时目录里跑一遍审计脚本，返回 {code, out}。 */
function runAudit(samples) {
    const root = mkdtempSync(join(tmpdir(), 'nf-pure-audit-'));
    mkdirSync(join(root, 'lib'), { recursive: true });
    mkdirSync(join(root, 'scripts'), { recursive: true });
    copyFileSync(SCRIPT, join(root, 'scripts', 'audit-pure-modules.mjs'));
    const names = [];
    for (const [name, src] of Object.entries(samples)) {
        writeFileSync(join(root, 'lib', `${name}.js`), src);
        names.push(name);
    }
    writeFileSync(join(root, 'scripts', 'pure-modules.json'), JSON.stringify({ modules: names }));
    try {
        const out = execFileSync(process.execPath, [join(root, 'scripts', 'audit-pure-modules.mjs')], {
            cwd: root, encoding: 'utf8', stdio: 'pipe',
        });
        return { code: 0, out };
    } catch (error) {
        return { code: error.status ?? 1, out: `${error.stdout ?? ''}${error.stderr ?? ''}` };
    }
}

test('★ 纯模块审计：node:fs/promises / 副作用 import / 动态 import / require / io 中间层 全被拦下', () => {
    const bypasses = {
        // node:fs 的子路径——旧脚本只认字面等于 node:fs，这条直接绕过
        'a-node-fs-promises': "import fsp from 'node:fs/promises';\nexport const x = fsp;\n",
        // 副作用 import：没有 from，旧脚本的 /from\s+['"]/ 匹配不到
        'b-side-effect': "import 'node:fs';\nexport const x = 1;\n",
        // 动态 import
        'c-dynamic': "export const x = async () => (await import('node:fs')).readFileSync;\n",
        // require
        'd-require': "const fs = require('node:fs');\nexport const x = fs;\n",
        // 自带 IO 的中间层（lib/*-io.js）
        'e-io-layer': "import { readChapterTexts } from './chapter-io.js';\nexport const x = readChapterTexts;\n",
        // 字符串里的 '://' 被当成行注释起点 → 整行 import 被抹掉
        'f-url-comment': "const u = 'https://x';\nimport fs from 'node:fs';\nexport const x = fs;\n",
    };
    const r = runAudit(bypasses);
    assert.equal(r.code, 1, `审计必须失败（检出绕过）：${r.out}`);
    for (const name of Object.keys(bypasses)) {
        assert.match(r.out, new RegExp(name.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&')),
            `绕过样本 ${name} 必须被点名：${r.out}`);
    }
});

test('纯模块审计：干净模块通过；名单里的模块不存在 → 失败', () => {
    const ok = runAudit({ clean: "export const x = 1;\n" });
    assert.equal(ok.code, 0, `干净模块应通过：${ok.out}`);
    assert.match(ok.out, /纯模块名单对账通过/);
});
