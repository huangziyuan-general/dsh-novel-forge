> 本文从 [主 README](../../README.md) 拆出，内容保持原样。
> 需要安装请看 [安装方式](INSTALL.md)，需要工具清单看 [TOOLS.md](TOOLS.md)。

## 安装方式

小说锻炉支持两种接入方式，先选路线再看对应小节：

- **DSH 用户**：作为 DeepSeek Harness 插件安装，获得完整写作面板 → [方式 A](#方式-a)
- **Claude Desktop / Cursor / 任意 MCP 客户端**：无需 DSH，直接挂载 MCP Server，在对话中调用 `novel_*` 工具 → [方式 B](#方式-b)

如果你只是想在 Cursor 或 Claude Desktop 里让 AI 写长篇时受约束，走方式 B 即可。

### 方式 A：DSH 插件安装
<a id="方式-a"></a>

**前提**：已安装 [DeepSeek Harness](https://github.com/deepseek-ai)（DSH）并跑通模型；Node ≥ 22（22.19+ / 24+ 可启用检索索引，否则自动降级，不影响其他功能）。

**第 1 步 · 安装插件**（任选其一）：

*手动安装*：

```bash
dsh plugin --profile web add npm:dsh-novel-forge
```

*交给 Agent 安装*（复制整段发给 dsh 会话，模型会自动跑完 1–4 步并给你回执）：

> ```text
> 请帮我在本机安装 dsh-novel-forge 插件并建第一本书：
> 1. 核对 dsh 已安装且模型已跑通；Node ≥ 22。
> 2. 执行 dsh plugin --profile web add npm:dsh-novel-forge，然后 dsh web 重启。
> 3. 右侧栏应出现「锻炉」tab；在会话里让模型执行 novel_project init 建一本新书，
>    一句话立意你来定（例如「废柴觉醒了不该属于他的力量」）。
> 4. 装完不要自动写章——按九阶段看板逐步推进，写章前先 novel_outline approve 细纲。
> ```

**第 2 步 · 重启 DSH web，然后浏览器硬刷新**（客户端 bundle 在进程启动时快照，不重启等于没装）。

**第 3 步 · 验证安装**：右侧栏出现「🔨 锻炉」独立 tab；在会话里让模型「列出小说工具」，应能看到 24 个 `novel_*` 工具。同时 agent 预设「小说锻炉」已自动部署到 `~/.dsh/.agent-presets/novel-forge/`（已存在则跳过，永不覆盖；`DSH_NOVEL_FORGE_REDEPLOY=1` 强制重铺，`DSH_NOVEL_FORGE_SKIP_DEPLOY=1` 关闭）。

装完想立刻开写？三步走：

<details>
<summary>第 4–6 步 · 建书 → 九阶段 → 面板收结果</summary>

**第 4 步 · 建第一本书**：在会话里直接对模型说，例如：

> 用 novel_project init 建一本玄幻书《示例书名》，一句话立意是「废柴觉醒了不该属于他的力量」。

**第 5 步 · 跟着九阶段走**：模型会按 立意→设定→人物→大纲→分卷→细纲→正文 的顺序引导，每个阶段缺什么、插件会直接列出来。写章前必须先 `novel_outline approve` 批准该章细纲——这是设计，不是故障。

**第 6 步 · 到面板收结果**：右侧栏「锻炉」tab 里阅读/听书、点润色/校对（产物是**提案**，你在面板点「应用」才生效）、跑全书体检、导出整本。

</details>

宿主版本要求与依赖面清单见 [COMPATIBILITY.md](../../COMPATIBILITY.md)。

### 方式 B：MCP 客户端安装
<a id="方式-b"></a>

无需安装 DSH（Node ≥ 20）。把下面配置放进客户端的 MCP 设置，即可在对话中调用全部 `novel_*` 工具：

```json
{
  "mcpServers": {
    "novel-forge": {
      "command": "npx",
      "args": ["-y", "dsh-novel-forge@latest"],
      "env": { "NOVEL_FORGE_ROOT": "/你的小说工作区" }
    }
  }
}
```

- **Claude Desktop**：写入 `~/Library/Application Support/Claude/claude_desktop_config.json`（Windows：`%APPDATA%\Claude\claude_desktop_config.json`）后重启。
- **Cursor**：写入 `~/.cursor/mcp.json` 后重启。
- **Claude Code**：一行接入——`claude mcp add novel-forge -e NOVEL_FORGE_ROOT=/你的小说工作区 -- npx -y dsh-novel-forge@latest`（加 `-s user` 所有项目可用；命令里必须带 `@latest`——npm 11 对裸包名的直跑解析有缺陷，会报 command not found / 连接关闭）。

`NOVEL_FORGE_ROOT` = 小说工作区根目录（一本小说 = 工作区里的一个目录），GUI 客户端的 cwd 不可控，务必显式设置。

**交给 Agent 装 MCP**（复制整段发给任意支持 MCP 的客户端会话——Claude Code / Cursor / Codex / 通用 stdio 客户端）：

> ```text
> 请帮我在本机接入 novel-forge MCP server（dsh-novel-forge 插件的 MCP 通道）：
> 1. 核对 Node ≥ 20 且 npx 可用；确认我的小说工作区根目录（一本小说 = 一个目录），把路径填进 NOVEL_FORGE_ROOT。
> 2. 按客户端类型落配置：
>    - Claude Code：claude mcp add novel-forge -s user -e NOVEL_FORGE_ROOT=<工作区> -- npx -y dsh-novel-forge@latest
>    - Claude Desktop：写入 ~/Library/Application Support/Claude/claude_desktop_config.json 的 mcpServers.novel-forge（command=npx，args=["-y","dsh-novel-forge@latest"]，env.NOVEL_FORGE_ROOT=<工作区>），然后重启。
>    - Cursor：写入 ~/.cursor/mcp.json 的同名 mcpServers 块，然后重启。
>    - Codex / 其它 stdio：在 mcp server 列表里注册同名条目。
> 3. 接入后在会话里发一句「列出 novel_* 工具」，应能看到 24 个工具；建书走 novel_project init（九阶段看板引导）。
> 4. 装完不要自动写章——写章前先 novel_outline approve 细纲。
> ```

Codex / 任意 stdio 客户端的接入、全局安装与源码路径变体、环境变量说明与常见问题见 **[INSTALL-MCP.md](INSTALL-MCP.md)**。

---

[← 返回主 README](../../README.md)
