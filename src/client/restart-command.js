// src/client/restart-command.js — 硬重启命令的单一来源。
// 设置页展示（卡片左侧命令文本）与复制按钮写剪贴板共用这一份，避免两处文案漂移。
// 不写死 profile 名：宿主可能用 --profile 或 DSH_PROFILE 启动，猜错等于把用户带进另一个 profile。
export const RESTART_COMMAND = 'pkill -f "dsh.*web" && dsh web   # 若用 --profile 启动，补上原来的 --profile 参数';
