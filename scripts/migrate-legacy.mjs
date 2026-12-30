#!/usr/bin/env node
// scripts/migrate-legacy.mjs — 旧数据迁移工具（把旧版插件建的书升级到当前数据格式）。
//
// 存量书在工具读取时其实会走 requireBook 的 migrateNovel 就地升级，但那一步是
// 「读到哪本算哪本」。发版/换插件前想一次性把工作区里全部书目对账干净（知道每本
// 差在哪儿、落没落盘、有没有备份），就需要这个脚本：
//   · 默认 dry-run：只报告每本书的 schemaVersion 与将补的字段，不写任何文件；
//   · --apply：对每本需要迁移的书
//       ① 原 novel.json 备份到 `<书>/.novel/legacy-backup-<时间戳>.json`
//       ② 写回迁移后的 novel.json（迁移逻辑走 lib/store.js 的 migrateNovel——与运行期
//          读时迁移同一份实现，不抄第二份）
//       ③ 追加一条 `legacy/migrate` 审计行（带 from/to/notes/备份文件名）
//   · 高于当前支持版本的书（装过更新插件）不动，只报告（不降级）；
//   · 坏 JSON 只报告不覆盖（不替用户猜）。
//
// 用法：node scripts/migrate-legacy.mjs <工作区根目录> [--apply] [--json]
// 退出码：全部干净或迁移成功 = 0；有读不了的书 / 迁移失败 = 1。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrateNovel, SCHEMA_VERSION } from '../lib/store.js';
import { auditLine } from '../lib/fsio.js';

/** 工作区根下的书目目录（含 novel.json 的一级子目录，按名排序）。 */
export function findBookDirs(root) {
    if (typeof root !== 'string' || root === '' || !fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
        throw new Error(`工作区根目录不存在或不是目录：${String(root)}`);
    }
    return fs.readdirSync(root, { withFileTypes: true })
        .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
        .filter((d) => fs.existsSync(path.join(root, d.name, 'novel.json')))
        .map((d) => d.name)
        .sort();
}

/**
 * 只读扫描：每本书给出迁移计划（不写盘）。
 * @param {string} root 工作区根
 * @returns {{ root:string, schemaVersion:number, books: object[] }}
 */
export function planLegacyMigration(root) {
    const books = [];
    for (const name of findBookDirs(root)) {
        const metaPath = path.join(root, name, 'novel.json');
        let novel;
        try {
            const raw = fs.readFileSync(metaPath, 'utf8');
            if (raw.trim() === '') throw new Error('novel.json 是空文件（可能被面板软删除过）');
            novel = JSON.parse(raw);
            if (novel === null || typeof novel !== 'object' || Array.isArray(novel)) throw new Error('novel.json 顶层不是对象');
        } catch (error) {
            books.push({ name, path: metaPath, ok: false, changed: false, error: String(error?.message ?? error) });
            continue;
        }
        const from = Number.isInteger(novel.schemaVersion) ? novel.schemaVersion : 0;
        const ahead = from > SCHEMA_VERSION;
        const res = migrateNovel(novel);
        books.push({
            name, path: metaPath, ok: true,
            from: res.from, to: res.to, currentSchema: SCHEMA_VERSION,
            changed: res.changed === true && !ahead,
            ahead,
            notes: [...res.notes],
            novelAfter: res.novel,
        });
    }
    return { root, schemaVersion: SCHEMA_VERSION, books };
}

/**
 * 执行迁移（使用 planLegacyMigration 的判定；只对 changed 且非 ahead 的书落盘）。
 * @param {string} root
 * @param {{ now?: () => string }} opts now 可注入时钟（测试用），返回 ISO 时间字符串
 */
export function applyLegacyMigration(root, opts = {}) {
    const now = typeof opts.now === 'function' ? opts.now : () => new Date().toISOString();
    const plan = planLegacyMigration(root);
    const applied = [];
    for (const b of plan.books) {
        if (!b.ok || !b.changed || b.ahead) continue;
        const ts = now();
        const bookDir = path.dirname(b.path);
        const novelDir = path.join(bookDir, '.novel');
        fs.mkdirSync(novelDir, { recursive: true });
        const backupName = `legacy-backup-${ts.replace(/[:.]/g, '-')}.json`;
        const backupPath = path.join(novelDir, backupName);
        fs.copyFileSync(b.path, backupPath);
        fs.writeFileSync(b.path, `${JSON.stringify(b.novelAfter, null, 2)}\n`);
        try {
            fs.appendFileSync(path.join(novelDir, 'audit.jsonl'), `${auditLine('legacy/migrate', {
                from: b.from, to: b.to, notes: b.notes, backup: backupName,
            }, 'cli')}\n`);
        } catch { /* 审计行是旁证：写不进不阻断已完成的迁移 */ }
        applied.push({ name: b.name, from: b.from, to: b.to, notes: b.notes, backup: backupName });
    }
    // novelAfter 是中间产物，不回给调用方（--json 会把整本书的机器状态打出来）
    const books = plan.books.map(({ novelAfter, ...rest }) => rest);
    return { root: plan.root, schemaVersion: plan.schemaVersion, books, applied };
}

function main() {
    const argv = process.argv.slice(2);
    const json = argv.includes('--json');
    const apply = argv.includes('--apply');
    const help = argv.includes('--help') || argv.includes('-h');
    const rootArg = argv.find((a) => !a.startsWith('-'));
    if (help || !rootArg) {
        console.error('用法：node scripts/migrate-legacy.mjs <工作区根目录> [--apply] [--json]');
        process.exit(help ? 0 : 1);
    }
    const root = path.resolve(rootArg);
    let result;
    try {
        result = apply ? applyLegacyMigration(root) : planLegacyMigration(root);
    } catch (error) {
        console.error(`✗ 迁移失败：${String(error?.message ?? error)}`);
        process.exit(1);
    }
    const broken = result.books.filter((b) => !b.ok);
    if (json) {
        console.log(JSON.stringify({
            root: result.root, schemaVersion: result.schemaVersion, dryRun: !apply,
            books: result.books.map(({ novelAfter, ...rest }) => rest),
            applied: result.applied ?? [],
        }, null, 2));
    } else {
        console.log(`旧数据迁移（模式：${apply ? 'apply · 落盘' : 'dry-run · 只报告'}；当前数据格式 v${result.schemaVersion}）`);
        if (result.books.length === 0) console.log('工作区里没有找到任何书目（含 novel.json 的一级子目录）。');
        for (const b of result.books) {
            if (!b.ok) { console.log(`✗ ${b.name}：${b.error}（未处理）`); continue; }
            if (b.ahead) { console.log(`· ${b.name}：v${b.from} 高于当前支持 v${b.currentSchema}（不降级，跳过）`); continue; }
            if (!b.changed) { console.log(`✓ ${b.name}：已是 v${b.to}，无需迁移`); continue; }
            console.log(`${apply ? '✓ 已迁移' : '→ 待迁移'} ${b.name}：v${b.from} → v${b.to}｜${b.notes.join('；') || '无字段改动'}`);
        }
        if (apply) {
            for (const a of result.applied) console.log(`  ${a.name}：备份 .novel/${a.backup}`);
            if (result.applied.length === 0) console.log('没有需要落盘的书。');
        } else if (result.books.some((b) => b.ok && b.changed)) {
            console.log('\n加 --apply 执行落盘（每本先备份到 .novel/legacy-backup-<ts>.json 再写回）。');
        }
    }
    if (broken.length > 0) process.exit(1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    main();
}
