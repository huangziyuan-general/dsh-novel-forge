#!/usr/bin/env node
// scripts/verify-release.mjs — 发布前验收（一键、离线、零模型调用）。
//
// 为什么要有：发版步骤散在 AGENTS.md 里靠人逐条执行，漏一条（忘 build / 忘同步
// 版本 / 改了源码没构建 / 隐私词混进发行面 / 样例书坏掉）都是**发出去才发现**。
// 这里把能机判的全收进一个命令，一条不过即退出码 1：
//   ① 版本四落点一致（package.json / PLUGIN_VERSION / server.json ×2）
//   ② 客户端产物存在、带自动生成标记、含当前版本，且不比 src/client/ 源码旧
//   ③ package.json files 清单每项在盘上真实存在
//   ④ CHANGELOG 有当前版本的段头
//   ⑤ 静态审计四件套（audit-static / audit-lib-calls / audit-preset / audit-pure-modules）全过
//   ⑥ 发行面隐私扫描（个人绝对路径 / 常见密钥形态）零命中
//   ⑦ 合成样例库结构自洽（novel.json 可解析、章节/细纲文件都在）
// 可选 --tests 连跑 node --test test/*.test.mjs（发版前完整回归；默认不做，
// 因为 CI / npm test 已经跑过，验收脚本要能 5 秒内给结论）。
//
// 用法：npm run verify-release [-- --tests] [-- --json]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** 发行面隐私扫描的目录 / 文件（相对仓库根；只扫随包发布的文本面）。 */
const PRIVACY_TARGETS = ['README.md', 'README.en.md', 'CHANGELOG.md', 'NOTICE', 'COMPATIBILITY.md', 'docs', 'lib', 'mcp', 'samples', 'skills', 'cordis.patch.yml'];
/** 扫描规则：个人绝对路径 + 常见密钥形态（false positive 成本高，只收高置信度形态）。 */
const PRIVACY_PATTERNS = [
    { name: '个人绝对路径', re: /(?:\/Users\/[A-Za-z0-9._-]+(?:\/|$)|[A-Za-z]:\\Users\\[A-Za-z0-9._-]+)/ },
    { name: '疑似 API Key（sk-xxx）', re: /\bsk-[A-Za-z0-9_-]{20,}\b/ },
    { name: '疑似 GitHub Token（ghp_xxx）', re: /\bghp_[A-Za-z0-9]{20,}\b/ },
    { name: '疑似 npm Token（npm_xxx）', re: /\bnpm_[A-Za-z0-9]{20,}\b/ },
];
/** 隐私扫描跳过的文件：构建产物是 esbuild 打包后的第三方/自身代码，可能含正则字面量样例。 */
const PRIVACY_SKIP = new Set(['lib/client.js']);

function walkFiles(root, rel, out = []) {
    const abs = path.join(root, rel);
    let stat;
    try { stat = fs.statSync(abs); } catch { return out; }
    if (stat.isFile()) { out.push(rel); return out; }
    if (!stat.isDirectory()) return out;
    for (const ent of fs.readdirSync(abs, { withFileTypes: true })) {
        if (ent.name === 'node_modules' || ent.name.startsWith('.')) continue;
        walkFiles(root, path.join(rel, ent.name), out);
    }
    return out;
}

function newestMtime(root, rel) {
    let max = 0;
    for (const f of walkFiles(root, rel)) {
        try { max = Math.max(max, fs.statSync(path.join(root, f)).mtimeMs); } catch { /* 忽略 */ }
    }
    return max;
}

/**
 * 跑全部发布验收项（纯本地、无副作用：不改盘、不建目录）。
 * @param {string} root 仓库根目录
 * @param {{ runTests?: boolean, audit?: boolean }} opts
 * @returns {{ ok: boolean, checks: { name: string, ok: boolean, detail: string }[] }}
 */
export function verifyRelease(root, opts = {}) {
    const checks = [];
    const add = (name, ok, detail = '') => checks.push({ name, ok: Boolean(ok), detail });

    // ① 版本四落点
    let pkg = null;
    try { pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')); }
    catch (error) { add('版本四落点一致', false, `package.json 读不了：${error.message}`); }
    if (pkg) {
        const version = String(pkg.version ?? '');
        const entry = fs.readFileSync(path.join(root, 'src/client/index.js'), 'utf8');
        const pv = entry.match(/PLUGIN_VERSION\s*=\s*['"]([^'"]+)['"]/)?.[1] ?? '';
        let server = null;
        try { server = JSON.parse(fs.readFileSync(path.join(root, 'server.json'), 'utf8')); } catch { /* 下面统一报 */ }
        const sv = server?.version ?? '';
        const spv = server?.packages?.[0]?.version ?? '';
        const all = { package: version, PLUGIN_VERSION: pv, 'server.json': sv, 'packages[0].version': spv };
        const bad = Object.entries(all).filter(([, v]) => v !== version).map(([k, v]) => `${k}=${JSON.stringify(v)}`);
        add('版本四落点一致', version !== '' && bad.length === 0,
            bad.length === 0 ? `v${version}` : `package.json=${version}，不一致：${bad.join('；')}`);

        // ② 客户端产物
        const bundlePath = path.join(root, 'lib/client.js');
        if (!fs.existsSync(bundlePath)) {
            add('客户端产物就绪', false, 'lib/client.js 不存在——先 npm run build');
        } else {
            const bundle = fs.readFileSync(bundlePath, 'utf8');
            const marker = bundle.includes('自动生成，请勿直接编辑');
            const hasVersion = version !== '' && bundle.includes(version);
            const srcMtime = newestMtime(root, 'src/client');
            const outMtime = fs.statSync(bundlePath).mtimeMs;
            const stale = outMtime + 1 < srcMtime;
            const detail = [
                marker ? '' : '缺自动生成标记',
                hasVersion ? '' : `产物未含版本 ${version}`,
                stale ? '产物比 src/client/ 旧，需 npm run build' : '',
            ].filter(Boolean).join('；');
            add('客户端产物就绪', marker && hasVersion && !stale, detail || `v${version}`);
        }

        // ③ files 清单
        const files = Array.isArray(pkg.files) ? pkg.files : [];
        const missing = files.filter((f) => !fs.existsSync(path.join(root, f)));
        add('package.json files 清单存在', missing.length === 0,
            missing.length === 0 ? `${files.length} 项齐全` : `缺失：${missing.join('、')}`);

        // ④ CHANGELOG 段头
        let changelog = '';
        try { changelog = fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8'); } catch { /* 报错走下面 */ }
        const hasSection = new RegExp(`^##\\s+v?${version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'm').test(changelog);
        add('CHANGELOG 含当前版本段头', hasSection, hasSection ? `## v${version}` : `找不到 ## v${version} 段头`);
    }

    // ⑤ 静态审计四件套
    if (opts.audit !== false) {
        for (const script of ['audit-static.mjs', 'audit-lib-calls.mjs', 'audit-preset.mjs', 'audit-pure-modules.mjs']) {
            try {
                execFileSync(process.execPath, [path.join(root, 'scripts', script)], { cwd: root, encoding: 'utf8', stdio: 'pipe' });
                add(`审计脚本 ${script}`, true, '');
            } catch (error) {
                const out = `${error.stdout ?? ''}\n${error.stderr ?? ''}`.trim().split('\n').slice(-4).join(' | ');
                add(`审计脚本 ${script}`, false, out || `退出码 ${error.status}`);
            }
        }
    }

    // ⑥ 隐私扫描
    const hits = [];
    let scanned = 0;
    for (const target of PRIVACY_TARGETS) {
        for (const rel of walkFiles(root, target)) {
            if (PRIVACY_SKIP.has(rel)) continue;
            let text;
            try { text = fs.readFileSync(path.join(root, rel), 'utf8'); } catch { continue; }
            scanned += 1;
            const lines = text.split('\n');
            for (let i = 0; i < lines.length; i += 1) {
                for (const p of PRIVACY_PATTERNS) {
                    if (p.re.test(lines[i])) hits.push(`${rel}:${i + 1} ${p.name}`);
                }
            }
        }
    }
    add('发行面隐私扫描零命中', hits.length === 0,
        hits.length === 0 ? `扫描 ${scanned} 个文件` : `${hits.length} 处命中：${hits.slice(0, 5).join('；')}${hits.length > 5 ? '…' : ''}`);

    // ⑦ 合成样例库结构
    const samplesDir = path.join(root, 'samples');
    const sampleIssues = [];
    let sampleCount = 0;
    if (!fs.existsSync(samplesDir)) {
        sampleIssues.push('samples/ 目录不存在');
    } else {
        for (const ent of fs.readdirSync(samplesDir, { withFileTypes: true })) {
            if (!ent.isDirectory()) continue;
            sampleCount += 1;
            const book = ent.name;
            let novel = null;
            try { novel = JSON.parse(fs.readFileSync(path.join(samplesDir, book, 'novel.json'), 'utf8')); }
            catch (error) { sampleIssues.push(`${book}/novel.json 读不了：${error.message}`); continue; }
            for (const [no, rec] of Object.entries(novel.chapters ?? {})) {
                const rel = rec?.path;
                if (typeof rel !== 'string' || !fs.existsSync(path.join(samplesDir, rel))) {
                    sampleIssues.push(`${book} 第${no}章正文缺失（${rel ?? '无 path'}）`);
                }
                const outline = path.join(samplesDir, book, '大纲', '细纲', `第${no}章.md`);
                if (!fs.existsSync(outline)) sampleIssues.push(`${book} 第${no}章细纲缺失`);
            }
            if (!Array.isArray(novel.sessions) || novel.sessions.length > 0) {
                sampleIssues.push(`${book}/novel.json sessions 应为空（样例书 = 未认领）`);
            }
        }
    }
    add('合成样例库结构自洽', sampleCount > 0 && sampleIssues.length === 0,
        sampleIssues.length === 0 ? `${sampleCount} 本样例` : sampleIssues.slice(0, 5).join('；'));

    // ⑧ 可选：完整测试
    if (opts.runTests === true) {
        try {
            execFileSync(process.execPath, ['--test', ...fs.readdirSync(path.join(root, 'test')).filter((f) => f.endsWith('.test.mjs')).map((f) => path.join('test', f))],
                { cwd: root, encoding: 'utf8', stdio: 'pipe' });
            add('完整测试套件', true, '');
        } catch (error) {
            const out = `${error.stdout ?? ''}\n${error.stderr ?? ''}`.trim().split('\n').slice(-4).join(' | ');
            add('完整测试套件', false, out || `退出码 ${error.status}`);
        }
    }

    return { ok: checks.every((c) => c.ok), checks };
}

function main() {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const argv = process.argv.slice(2);
    const json = argv.includes('--json');
    const runTests = argv.includes('--tests');
    const result = verifyRelease(root, { runTests });
    if (json) {
        console.log(JSON.stringify(result, null, 2));
    } else {
        console.log(`发布验收（v${JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version}）`);
        for (const c of result.checks) {
            console.log(`${c.ok ? '✓' : '✗'} ${c.name}${c.detail ? ` — ${c.detail}` : ''}`);
        }
        console.log(result.ok ? '\n全部通过，可以发版。' : '\n有未通过项，先修再发。');
    }
    if (!result.ok) process.exit(1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    main();
}
