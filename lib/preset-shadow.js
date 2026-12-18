// lib/preset-shadow.js — 预设遮蔽与部署物完整性探测（纯函数 + 注入 fs，可单测）。
//
// 为什么需要它（对照 zenstory oh-story-dsh 的 shadowed-skill-detection 教训）：
// 宿主 preset 的 roster 按 preset id 归并——用户在任何 profile 的 composition
// （cordis.yml / cordis.patch.yml）里自己声明一条 `@deepseek-ai/dsh-agent-preset`
// 行、且 `config.id` 等于本插件部署的 preset id（novel-forge）时，宿主按 scope
// 远近取用，用户侧那条会压过插件 roster 部署的那条，**且用户与模型都看不见**。
// 更常见的一种：`~/.dsh/.agent-presets/novel-forge/` 被手工改过/删过，磁盘与
// `.deploy.json` 清单 digest 对不上——宿主下次 boot 装载的是被改过的 preset，
// 写作纪律静默漂移。两条都是「靠模型自觉」管不到的失效，必须探测出来可见。
//
// 边界纪律：
//   ① 零 YAML 依赖（不变量 6）——composition 行式解析只看固定 roster 行形状；
//   ② 本模块零 IO（不变量 1）：fs 经 probePresetShadow({ fs }) 注入，node:fs
//      由宿主面调用方（lib/index.js 的 apply / lib/server-api.js 端点）传入，
//      与 lib/host-config.js 同一口径——MCP 独立通道（无宿主）不 import 本模块
//      就永远不会摸盘；
//   ③ 探测只读不写：发现只报不动，修复动作留给用户（改 patch / 删手工目录 /
//      DSH_NOVEL_FORGE_REDEPLOY=1 重新部署），绝不静默改用户盘。

import path from 'node:path';
import crypto from 'node:crypto';

// 刻意不 import preset-deploy.js（那里有 PRESET_ID 与 node:fs 白名单例外）——
// 保持本模块零 IO、零跨模块环：presetId 由宿主面调用方（lib/preset-deploy.js
// 的 probePresetShadow 封装）经 env 传入。

/** 宿主 preset roster 行的插件名（composition 里 `name:` 字段的值）。 */
export const HOST_PRESET_PLUGIN = '@deepseek-ai/dsh-agent-preset';

/** composition 文件名（profile 目录下逐个看，存在哪个查哪个，全部只读）。 */
const COMPOSITION_FILES = ['cordis.yml', 'cordis.patch.yml', 'base.cordis.yml', 'web.cordis.yml'];

function digest(text) {
    return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * 从一份 YAML composition 文本里找「用户声明的 preset 行」（纯文本行式解析，零 YAML 依赖）。
 *
 * 宿主 roster 行固定形状（dsh-agent-preset 官方配置）：
 *   - id: <roster-id>
 *     name: "@deepseek-ai/dsh-agent-preset"
 *     config:
 *       id: <preset-id>          ← 这一行是 preset identity，与部署目录同名即遮蔽
 *       plugins: [...]
 * 只认「块起始处 name 命中插件名」的块；config.id 取块内第一个 `id:`（roster 行 id 不算，
 * 它是块起始行的字段）。匹配不到 config.id 的声明按未声明处理（宁漏勿误报）。
 *
 * @returns [{ line, presetId }]——presetId 为该行声明的 preset identity（可能非 novel-forge）
 */
export function findPresetDeclarations(yamlText) {
    const out = [];
    const lines = String(yamlText ?? '').split(/\r?\n/);
    let inBlock = false;
    let blockIndent = -1;
    for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        const indentMatch = /^[ \t]*/.exec(line);
        const indent = indentMatch[0].replace(/\t/g, '    ').length;
        const isBlank = line.trim() === '' || line.trim().startsWith('#');
        if (inBlock) {
            // 块结束：非空行且缩进不深于块起始
            if (!isBlank && indent <= blockIndent) { inBlock = false; continue; }
            // config.id：块内、缩进比块起始深、第一个 id: 行
            const idm = /^\s+id:\s*["']?([\w-]+)["']?\s*$/m.exec(line);
            if (idm) {
                out.push({ line: i + 1, presetId: idm[1] });
                inBlock = false;
            }
            continue;
        }
        // 块起始：roster 行 `- id:` 或 `id:` 开头 + 后续 name 命中宿主 preset 插件
        const listm = /^\s*-\s+id:/.test(line);
        if (listm || /^\s+id:/.test(line)) {
            const nameLine = lines[i + 1];
            const nameHit = nameLine && new RegExp(`name:\\s*["']?${HOST_PRESET_PLUGIN.replace(/[/\\.@]/g, (c) => `\\${c}`)}["']?\\s*$`).test(nameLine.trim());
            if (nameHit) { inBlock = true; blockIndent = listm ? 1 : indent; }
        }
    }
    return out;
}

/**
 * 探测结果（纯函数，fs 注入；所有读取失败按「未知」降级，不抛）。
 *
 * @param {object} env
 * @param {string} env.dshHome - DSH home（~/.dsh 或 DSH_HOME）
 * @param {string} [env.presetId] - 探测的 preset 身份（缺省由封装层传 PRESET_ID）
 * @param {object} [env.fs]    - fs 接口（本模块零 IO，必须注入）；需
 *   existsSync/readdirSync/readFileSync，有 statSync 更好（缺省用 existsSync 兜底）
 * @returns {{ ok:boolean, findings:Array, deployedPreset:string|null, presetId:string, message:string }}
 *   findings 每条 { kind, detail, path? }：
 *   · 'same-id-shadow'  用户 composition 声明了同名 preset（可能压过插件 roster 行）
 *   · 'digest-mismatch' 磁盘文件与 .deploy.json 清单 digest 对不上（被手工改动）
 *   · 'foreign-file'    部署目录里有清单外的文件（宿主会一并读走）
 *   · 'no-manifest'      目录存在但无部署清单（非本插件部署，纪律来源不明）
 */
export function probePresetShadow(env = {}) {
    // 本模块零 IO（不变量 1）：fs 必须经 env 注入（宿主面传 node:fs、测试传假 fs）。
    // 缺注入 = 调用方契约破坏，fail-loud——不给「悄悄没探测」的绿灯。
    const io = env.fs;
    if (io === undefined || typeof io !== 'object') {
        return { ok: false, findings: [], deployedPreset: null, presetId: env.presetId ?? '',
            message: 'probePresetShadow 需要注入 fs（与 lib/host-config.js 同口径）——宿主面漏传' };
    }
    const presetId = env.presetId ?? '';
    const dshHome = env.dshHome;
    const findings = [];
    const home = String(dshHome ?? '');
    if (home === '') {
        return { ok: true, findings, deployedPreset: null, presetId, message: '未指定 DSH home，跳过预设探测' };
    }
    // ① 部署物完整性：~/.dsh/.agent-presets/<preset>/ 磁盘 vs .deploy.json
    const deployDir = path.join(home, '.agent-presets', presetId);
    if (io.existsSync(deployDir)) {
        const manifestPath = path.join(deployDir, '.deploy.json');
        let manifest = null;
        try {
            const raw = io.readFileSync(manifestPath, 'utf8');
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object' && parsed.files) manifest = parsed;
        } catch { manifest = null; }
        if (manifest === null) {
            findings.push({ kind: 'no-manifest', detail: `预设目录 ${deployDir} 存在但没有 .deploy.json 部署清单（非本插件部署或清单丢失）——宿主装载的纪律来源不明`, path: deployDir });
        } else {
            let entries = [];
            try { entries = io.readdirSync(deployDir); } catch { entries = []; }
            for (const entry of entries) {
                if (entry === '.deploy.json') continue;
                if (entry.endsWith('.user.bak')) continue; // 本插件自己的备份，不算外来
                if (typeof manifest.files[entry] === 'string') {
                    let disk = null;
                    try { disk = io.readFileSync(path.join(deployDir, entry), 'utf8'); } catch { disk = null; }
                    if (disk === null) {
                        findings.push({ kind: 'digest-mismatch', detail: `预设 ${entry} 磁盘缺失（清单有、盘上没了）`, path: path.join(deployDir, entry) });
                    } else if (digest(disk) !== manifest.files[entry]) {
                        findings.push({ kind: 'digest-mismatch', detail: `预设 ${entry} 与部署清单 digest 对不上（被手工改过）——宿主装载的是改过的那份`, path: path.join(deployDir, entry) });
                    }
                } else {
                    findings.push({ kind: 'foreign-file', detail: `预设目录里出现清单外文件 ${entry}（宿主会一并读走）`, path: path.join(deployDir, entry) });
                }
            }
        }
    }
    // ② 同 preset id 遮蔽：profile composition 里用户声明的 roster 行
    const profilesDir = path.join(home, 'profiles');
    let profileNames = [];
    try { profileNames = io.readdirSync(profilesDir); } catch { profileNames = []; }
    for (const profile of profileNames) {
        const profileDir = path.join(profilesDir, profile);
        let isDir = false;
        try { isDir = io.statSync ? io.statSync(profileDir).isDirectory() : io.existsSync(profileDir); } catch { isDir = false; }
        if (!isDir) continue;
        for (const file of COMPOSITION_FILES) {
            const full = path.join(profileDir, file);
            let text = null;
            try { text = io.readFileSync(full, 'utf8'); } catch { text = null; }
            if (text === null) continue;
            for (const decl of findPresetDeclarations(text)) {
                if (decl.presetId === presetId) {
                    findings.push({
                        kind: 'same-id-shadow',
                        detail: `profile「${profile}」的 ${file}（第 ${decl.line} 行）声明了与本插件同名（${presetId}）的 preset 行——宿主按 scope 远近取用，这份会压过插件 roster 部署的那份，且模型不会知道`,
                        path: full,
                    });
                }
            }
        }
    }
    const ok = findings.length === 0;
    const message = ok
        ? '预设部署物完整，未发现同名 preset 遮蔽'
        : `预设探测发现 ${findings.length} 处异常：` + findings.map((f) => f.detail).join('；');
    return { ok, findings, deployedPreset: io.existsSync(deployDir) ? deployDir : null, presetId, message };
}
