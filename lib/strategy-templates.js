// 题材/平台战略模板（纯数据 + 纯函数，零 IO、零模型调用）。
//
// 定位：给战略蓝图提供**经验起点**，不是规则。节奏参数/卷长/节点章位都是
// 网文连载的常见量级（启发式），作者按本书改；模板只在蓝图生成/检查时
// 提供默认值与偏离警告，永远不阻断、不覆盖作者已填内容。
// 题材键与 reader-promises 的承诺书模板共用 genreKey；平台 id 与
// store.PLATFORM_PROFILES 共用——同一本书在承诺书/审稿/蓝图三处口径一致。

import { genreKey } from './reader-promises.js';
import { PLATFORM_PROFILES, parsePlatform } from './store.js';

const GENRE_TEMPLATES = {
    general: {
        label: '通用',
        rhythm: { climaxEvery: 5, maxFlatRun: 6 },
        volumeChapters: [50, 80],
        payoffTypes: ['阶段目标达成', '关系转折', '真相揭示'],
        arcDimensions: ['能力', '关系', '认知'],
    },
    xuanhuan: {
        label: '玄幻 / 仙侠',
        rhythm: { climaxEvery: 4, maxFlatRun: 5 },
        volumeChapters: [60, 100],
        payoffTypes: ['境界突破', '越级打脸', '夺宝得机缘', '大比/试炼夺冠', '地图升级换舞台'],
        arcDimensions: ['境界', '心境', '势力'],
    },
    suspense: {
        label: '悬疑 / 推理',
        rhythm: { climaxEvery: 3, maxFlatRun: 4 },
        volumeChapters: [30, 50],
        payoffTypes: ['线索回收', '反转揭示', '真凶现形', '旧案翻案'],
        arcDimensions: ['认知', '关系', '创伤'],
    },
    romance: {
        label: '言情 / 情感',
        rhythm: { climaxEvery: 4, maxFlatRun: 6 },
        volumeChapters: [40, 60],
        payoffTypes: ['情感确认', '误会解除', '关系公开', '虐点回收'],
        arcDimensions: ['亲密', '信任', '自我'],
    },
    urban: {
        label: '都市 / 现实',
        rhythm: { climaxEvery: 3, maxFlatRun: 4 },
        volumeChapters: [40, 70],
        payoffTypes: ['当众打脸', '财富跃升', '地位逆转', '关键项目拿下'],
        arcDimensions: ['财富', '地位', '人脉'],
    },
    scifi: {
        label: '科幻 / 末日',
        rhythm: { climaxEvery: 4, maxFlatRun: 5 },
        volumeChapters: [50, 80],
        payoffTypes: ['科技/能力突破', '危机解除', '世界真相揭示', '阵营决战'],
        arcDimensions: ['能力', '认知', '阵营'],
    },
    history: {
        label: '历史 / 架空',
        rhythm: { climaxEvery: 5, maxFlatRun: 6 },
        volumeChapters: [60, 100],
        payoffTypes: ['权谋得手', '身份跃升', '版图/势力扩张', '朝堂决胜'],
        arcDimensions: ['权位', '势力', '名望'],
    },
};

// 平台模板：节奏以平台为准（平台读者的耐心决定平淡上限，题材决定爽点类型）；
// milestones 是经验节点（非平台官方规则），进蓝图后由简报到期义务提醒。
const PLATFORM_TEMPLATES = {
    qidian: {
        rhythm: { climaxEvery: 5, maxFlatRun: 6 },
        milestones: [
            { chapter: 3, label: '黄金三章：主线钩子与金手指立住' },
            { chapter: 30, label: '上架/首订节点参考：首个大高潮兑现' },
            { chapter: 100, label: '结构复盘：均订走势与卷规划对账' },
        ],
        note: '起点吃长线结构与均订：节奏可慢于免费流，但章末钩子与信息密度不能松',
    },
    fanqie: {
        rhythm: { climaxEvery: 2, maxFlatRun: 3 },
        milestones: [
            { chapter: 3, label: '黄金三章：前 1000 字给爽点' },
            { chapter: 10, label: '完读率观察窗：憋屈不过夜' },
            { chapter: 50, label: '推荐流量节点参考：阶段大爽点兑现' },
        ],
        note: '番茄吃完读率：平淡章上限压到 3，爽点密度优先于长线铺垫',
    },
    jjwxc: {
        rhythm: { climaxEvery: 4, maxFlatRun: 6 },
        milestones: [
            { chapter: 3, label: '开篇立人设：忌虐、忌慢热无钩子' },
            { chapter: 30, label: '入 V 节点参考：情感阶段确认' },
        ],
        note: '晋江订阅制按字数计费：单章字数足额，情感推进要有阶段事件',
    },
    qimao: {
        rhythm: { climaxEvery: 2, maxFlatRun: 3 },
        milestones: [
            { chapter: 3, label: '强情绪开篇：冲突前置' },
            { chapter: 10, label: '完读观察窗：章末钩子不断' },
        ],
        note: '七猫免费流吃强情绪与完读：节奏同番茄档，情绪峰值要密',
    },
    feilu: {
        rhythm: { climaxEvery: 2, maxFlatRun: 2 },
        milestones: [
            { chapter: 1, label: '金手指/系统前置：第一章亮牌' },
            { chapter: 3, label: '黄金三章：爽点连发' },
            { chapter: 20, label: '上架节点参考：阶段大爆发' },
        ],
        note: '飞卢极快节奏：连续平淡上限 2 章，铺垫必须带爽点推进',
    },
};

/**
 * 合并题材+平台模板（纯函数）。
 * @param genre 本书题材原文（任意写法，genreKey 归一）
 * @param platform 平台 id（非法/未设按无平台处理，只用题材档）
 */
export function resolveStrategyTemplate({ genre = '', platform = '' } = {}) {
    const gKey = genreKey(genre);
    const g = GENRE_TEMPLATES[gKey];
    const pId = parsePlatform(platform);
    const p = pId !== null && pId !== '' ? PLATFORM_TEMPLATES[pId] : null;
    return {
        genre: gKey,
        genreLabel: g.label,
        platform: p !== null ? pId : '',
        platformLabel: p !== null ? PLATFORM_PROFILES[pId].name : '',
        // 平台节奏覆盖题材节奏：读者耐心由平台决定。
        rhythm: { ...(p?.rhythm ?? g.rhythm) },
        rhythmSource: p !== null ? 'platform' : 'genre',
        volumeChapters: [...g.volumeChapters],
        payoffTypes: [...g.payoffTypes],
        arcDimensions: [...g.arcDimensions],
        milestones: p !== null ? p.milestones.map((m) => ({ ...m })) : [],
        notes: [
            ...(p !== null ? [p.note] : []),
            '模板数值是连载经验量级（启发式），不是平台官方规则；按本书实际改，改完以蓝图为准',
        ],
    };
}

/**
 * 按模板卷长给预计总章数排建议卷表（纯函数）：卷数 = round(total/中位卷长)，
 * 章位均分连续覆盖。只排章位与占位卷名，战略字段留空。
 */
export function suggestVolumeSplit(totalChapters, template) {
    const total = Number(totalChapters);
    if (!Number.isInteger(total) || total <= 0) return [];
    const [lo, hi] = template?.volumeChapters ?? [50, 80];
    const mid = Math.max(1, Math.round((lo + hi) / 2));
    const count = Math.max(1, Math.round(total / mid));
    const volumes = [];
    let from = 1;
    for (let i = 0; i < count; i += 1) {
        const remaining = total - from + 1;
        const slots = count - i;
        const len = i === count - 1 ? remaining : Math.round(remaining / slots);
        volumes.push({
            name: `第${i + 1}卷`, from, to: from + len - 1,
            goal: '', opponent: '', map: '', payoffType: '', climax: '',
            protagonistFrom: '', protagonistTo: '',
        });
        from += len;
    }
    return volumes;
}
