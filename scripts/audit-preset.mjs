#!/usr/bin/env node
// scripts/audit-preset.mjs — 静态审计③：预设引用的 novel_* 工具/动作 是否真实存在
// （发行漂移对账）。判定逻辑单一实现在 lib/preset-reconcile.js（test 共用），
// 本脚本只做 io：读工具源码、读预设 yml、数 index.js 的 register 计数。
//
// 为什么是硬故障（退出码 1）：工具/动作改名后预设文案不报错，模型照着叫落空——
// 与版本闸同类，必须在 `npm run audit`（pretest 自动跑）期拦下。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { toolRegistryFromSource, reconcilePreset } from '../lib/preset-reconcile.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_DIR = path.join(root, 'lib', 'tools');
const PRESET_DIR = path.join(root, 'lib', 'preset', 'novel-forge');

// ① 源码真值：每个工具源文件解析出 { 工具名 → Set(动作名) }
const registry = new Map();
for (const file of fs.readdirSync(TOOLS_DIR).filter((n) => n.endsWith('.js'))) {
    for (const [name, actions] of toolRegistryFromSource(fs.readFileSync(path.join(TOOLS_DIR, file), 'utf8'))) {
        const prev = registry.get(name) ?? new Set();
        for (const a of actions) prev.add(a);
        registry.set(name, prev);
    }
}

// ② 预设全文
const presetText = fs.readdirSync(PRESET_DIR).filter((n) => n.endsWith('.yml'))
    .map((n) => fs.readFileSync(path.join(PRESET_DIR, n), 'utf8'))
    .join('\n');

// ③ 覆盖哨兵：index.js 的 register 计数（工具定义了没注册 / 解析漏了都能钉住）
const indexSrc = fs.readFileSync(path.join(root, 'lib', 'index.js'), 'utf8');
const registerCount = (indexSrc.match(/ctx\.tools\.register\(/g) ?? []).length;

const { ok, findings } = reconcilePreset({ registry, presetText, registerCount });

if (ok) {
    console.log(`audit-preset: 预设对账通过（${registry.size} 个工具 × ${fs.readdirSync(PRESET_DIR).filter((n) => n.endsWith('.yml')).length} 份 yml，哨兵 ${registerCount}）`);
    process.exit(0);
}
for (const f of findings) console.log(`  ✗ ${f}`);
console.log(`audit-preset: 发行漂移 ${findings.length} 处`);
process.exit(1);
