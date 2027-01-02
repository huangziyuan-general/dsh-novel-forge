// 静态审计④：纯逻辑模块名单对账（AGENTS.md 不变量 2）。
//
// 名单在 scripts/pure-modules.json：登记的模块必须存在，且不得沾 IO——
//   · node:fs（含 node:fs/promises 等子路径——**前缀**算，不只字面等于 node:fs）
//   · lib/fsio.js（书稿 IO 收口层）
//   · lib/tools/*（工具层）
//   · lib/*-io.js（自带 IO 的中间层：备份/回收站/章节/阶段/抽取/标注…）
//
// 四种 import 形态都要抓（少抓一种就是留后门）：
//   ① 静态 import：import x from '…' / import '…'（副作用）
//   ② 动态 import：await import('…')
//   ③ require('…')
//   ④ 任意位置的 from '…'
//
// 剥注释：块注释整段抹掉；行注释只在「// 前不是 :」时才算注释起点——
// 否则 'https://x' 里的 // 会把它后面的整行（含 import）一起抹掉，给检测留后门。
import { readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const { modules } = JSON.parse(readFileSync(join(root, 'scripts/pure-modules.json'), 'utf8'));

const stripComments = (s) => s
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:])\/\/[^\n]*/g, (m, p1) => p1 + ' '.repeat(m.length - p1.length));

/**
 * 这个 import 说明符是不是 IO 入口。
 * 判据只认**结构**（node: 前缀 / 路径约定），不认具体文件名——新增一个 io 层
 * 只要守住命名约定就会被抓住，不必回来改这张表。
 */
const isIoSpec = (spec) => {
    if (typeof spec !== 'string' || spec === '') return false;
    // node:fs 与它的所有子路径（node:fs/promises 是最常见的一条绕过）
    if (spec === 'node:fs' || spec.startsWith('node:fs/')) return true;
    // 书稿 IO 收口层
    if (spec.endsWith('/fsio.js') || spec.endsWith('/fsio.mjs')) return true;
    // 工具层
    if (spec.includes('/tools/')) return true;
    // 自带 IO 的中间层（lib/*-io.js 命名约定）
    if (/(^|\/)[a-z0-9-]+-io\.(js|mjs)$/.test(spec)) return true;
    return false;
};

/** 抽出源码里所有 import/require 的模块说明符（四种形态一起抓）。 */
const specifiersOf = (src) => {
    const out = [];
    for (const m of src.matchAll(/(?:from|import|require)\s*\(?\s*['"]([^'"]+)['"]/g)) out.push(m[1]);
    return out;
};

let failures = 0;
for (const name of modules) {
    const file = join(root, 'lib', `${name}.js`);
    if (!existsSync(file)) {
        console.error(`纯模块名单失效：lib/${name}.js 不存在（改名/删除后同步 scripts/pure-modules.json）`);
        failures += 1;
        continue;
    }
    const src = stripComments(readFileSync(file, 'utf8'));
    for (const spec of specifiersOf(src)) {
        if (isIoSpec(spec)) {
            console.error(`纯模块混入 IO：lib/${name}.js import ${spec}（判定逻辑保持纯函数，io 走 fsio/工具层）`);
            failures += 1;
        }
    }
}
if (failures > 0) process.exit(1);
console.log(`audit-pure-modules: ${modules.length} 个纯模块名单对账通过（零 IO import）`);
