// lib/update-check.js — 更新检测的纯逻辑（语义化版本比较 / registry 响应解析 / 状态判定）。
//
// 纪律：只判断不安装。检测只读 npm registry 的 latest 版本号，给出「有没有新版本 +
// 升级命令」，安装动作留给作者自己在终端做（宿主环境各不相同，插件不越权改自身安装）。
// 网络在 lib/update-check-io.js，这里零 IO，node --test 可直测。

/** npm registry 上本包的 latest 文档地址（小体积，不是整份 packument）。 */
export const UPDATE_REGISTRY_URL = 'https://registry.npmjs.org/dsh-novel-forge/latest';
/** 升级命令（只展示，不执行）。 */
export const UPDATE_COMMAND = 'npm install -g dsh-novel-forge@latest';

const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

/**
 * 解析语义化版本号；非法返回 null。
 * @param {unknown} raw
 * @returns {{ major:number, minor:number, patch:number, prerelease:string|null }|null}
 */
export function parseSemver(raw) {
    if (typeof raw !== 'string') return null;
    const m = raw.trim().match(SEMVER_RE);
    if (m === null) return null;
    return {
        major: Number(m[1]),
        minor: Number(m[2]),
        patch: Number(m[3]),
        prerelease: m[4] ?? null,
    };
}

/**
 * 比较两个版本：a<b → -1，相等 → 0，a>b → 1；任一非法返回 null。
 * 预发布标识按 semver 规则：1.0.0-rc.1 < 1.0.0；标识按 . 分段，纯数字按数值比、
 * 数字标识小于非数字标识（rc.10 > rc.2，alpha.1 < alpha.beta，alpha < alpha.1）。
 */
export function compareSemver(a, b) {
    const pa = parseSemver(a);
    const pb = parseSemver(b);
    if (pa === null || pb === null) return null;
    for (const key of ['major', 'minor', 'patch']) {
        if (pa[key] !== pb[key]) return pa[key] < pb[key] ? -1 : 1;
    }
    if (pa.prerelease === pb.prerelease) return 0;
    if (pa.prerelease === null) return 1;
    if (pb.prerelease === null) return -1;
    const as = pa.prerelease.split('.');
    const bs = pb.prerelease.split('.');
    const n = Math.max(as.length, bs.length);
    for (let i = 0; i < n; i += 1) {
        if (i >= as.length) return -1;
        if (i >= bs.length) return 1;
        const x = as[i];
        const y = bs[i];
        if (x === y) continue;
        const xNum = /^\d+$/.test(x);
        const yNum = /^\d+$/.test(y);
        if (xNum && yNum) {
            const dx = Number(x);
            const dy = Number(y);
            return dx < dy ? -1 : 1;
        }
        if (xNum) return -1;
        if (yNum) return 1;
        return x < y ? -1 : 1;
    }
    return 0;
}

/** latest 是否严格新于 current（任一非法 → false）。 */
export function isNewerVersion(latest, current) {
    return compareSemver(latest, current) === 1;
}

/**
 * 解析 npm registry 的 `/latest` 响应。
 * @returns {{ ok:true, version:string, name:string, tarball:string|null } | { ok:false, error:string }}
 */
export function parseRegistryPayload(json) {
    if (json === null || typeof json !== 'object' || Array.isArray(json)) {
        return { ok: false, error: 'registry 响应不是 JSON 对象' };
    }
    const version = typeof json.version === 'string' ? json.version.trim() : '';
    if (parseSemver(version) === null) {
        return { ok: false, error: `registry 响应缺少合法 version（收到 ${JSON.stringify(json.version ?? null)}）` };
    }
    return {
        ok: true,
        version,
        name: typeof json.name === 'string' ? json.name : '',
        tarball: typeof json.dist?.tarball === 'string' ? json.dist.tarball : null,
    };
}

/**
 * 生成更新状态（纯函数）。
 * @param {string} current 当前版本
 * @param {string} latest registry 上的最新版本
 * @returns {{ current:string, latest:string, available:boolean, relation:'outdated'|'current'|'ahead'|'unknown', command:string, message:string }}
 */
export function buildUpdateStatus(current, latest) {
    const valid = parseSemver(current) !== null && parseSemver(latest) !== null;
    if (!valid) {
        return {
            current: String(current ?? ''), latest: String(latest ?? ''),
            available: false, relation: 'unknown', command: UPDATE_COMMAND,
            message: '版本号不合法，无法判断是否可更新。',
        };
    }
    const cmp = compareSemver(latest, current);
    if (cmp === 1) {
        return {
            current, latest, available: true, relation: 'outdated', command: UPDATE_COMMAND,
            message: `有新版本 v${latest} 可用（当前 v${current}）。在终端运行：${UPDATE_COMMAND}`,
        };
    }
    if (cmp === 0) {
        return {
            current, latest, available: false, relation: 'current', command: UPDATE_COMMAND,
            message: `已是最新版本（v${current}）。`,
        };
    }
    return {
        current, latest, available: false, relation: 'ahead', command: UPDATE_COMMAND,
        message: `当前 v${current} 比 registry 上的 v${latest} 更新（本地开发版或预发布）。`,
    };
}
