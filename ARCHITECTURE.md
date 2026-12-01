# deepagentsjs 架构分析

> 基于 v1.17.1 源码分析（2026-12-01，main @ 9bd1bc4）。

## 1. 项目定位

这是 **LangChain 官方 `deepagents` 库的 TypeScript 实现**（从 Python deep-agents 1:1 移植），用于基于 **LangGraph / LangChain 1.x** 构建可控的"深度代理"——即自带文件系统、任务规划、子代理委托、上下文压缩等生产级运行时的 AI Agent 框架。

## 2. 仓库布局（pnpm monorepo）

```
deepagentsjs/
├── libs/
│   ├── deepagents/        # 核心库（主包）
│   ├── acp/               # ACP (Agent Client Protocol) 服务器，供 Zed/JetBrains 等 IDE 接入
│   └── standard-tests/    # @langchain/sandbox-standard-tests，沙箱后端的标准化测试套件
├── internal/eval-harness/ # 评测公共工具
├── evals/                 # 按维度拆分的评测包：todos / subagents / memory / summarization /
│                          #   tool-selection / hitl / skills / tau2-airline / oolong 等约 17 个
├── examples/              # 示例：research / sandbox / repl / hierarchical / async-subagents / streaming…
├── scripts/
└── .changeset/            # changesets 发版流程
```

工程化：`tsdown` 构建（ESM+CJS+类型）、`vitest` 测试（区分 unit/int）、`oxlint`+`oxfmt`、TypeScript 7；依赖安全版本钉死在 `pnpm-workspace.yaml` 的 overrides 中。

## 3. 核心包 `libs/deepagents` 的分层

```
入口层    index.ts ── node.ts（全量导出）
                └── browser.ts（裁剪版：去掉 FS backend、skills loader、config 等 Node API）
                        │
编排层    agent.ts  createDeepAgent()  ← 唯一主入口，627 行组装管线
                        │
中间件层  middleware/  ← 全部功能以 AgentMiddleware 形式挂载（LangChain 1.x 机制）
                        │
抽象层    backends/    ← 可插拔"虚拟文件系统 + 沙箱"协议（v1/v2 双版本）
                        │
支撑层    profiles/ permissions/ skills/ values.ts config.ts compat.ts errors.ts
```

### 3.1 编排层：`src/agent.ts`（`createDeepAgent`）

整个框架的心脏，职责是把一堆中间件**按确定性顺序**组装成 LangChain `createAgent` 的栈：

- **Harness Profile 解析**：根据 `model`（如 `"anthropic:claude-sonnet-4-6"`，`agent.ts:178`）从 `profiles/` 解析出该模型的画像——排除哪些工具/中间件、工具描述覆盖、基础系统提示词、额外中间件。
- **中间件栈三分结构**（`agent.ts:519-553`）：
  - `coreMiddleware`：ParentNotifier → Filesystem → SubAgent → Summarization → PatchToolCalls →（可选 AsyncSubAgent）
  - `customMiddleware`：用户传入的中间件，通过 `mergeMiddlewareStack` 按名字替换/插入
  - `tailMiddleware`：Profile 额外中间件 → Skills → Anthropic/Bedrock 缓存 → Memory → HITL（`interruptOn`）→ Refusal
- **子代理递归构建**：每个声明式 `SubAgent` 的中间件栈由同一套函数（`buildSubagentMiddleware`，`agent.ts:348`）重建——子代理天然继承文件系统、摘要、缓存等能力；另有 `fork` 模式（镜像父代理的 custom middleware）和 `CompiledSubAgent`（直接传编译好的图）。默认注入一个 `general-purpose` 子代理。
- **状态 Schema 合成**：`deepAgentStateSchema()`（`values.ts:54`）把用户 zod schema 与 LangGraph `DeltaValue` messages 通道（每 50 步做全量快照，优化 checkpoint 回放）合并；`filesValue` 提供并发安全的文件 reducer。
- **类型体操**：7 个泛型参数做端到端推断（`DeepAgentTypeConfig`、`FlattenSubAgentMiddleware` 等），使 `invoke` 结果、子代理流式事件都有完整类型。

### 3.2 中间件层：`src/middleware/`（约 20 个模块）

| 中间件 | 职责 |
|---|---|
| `fs.ts`（2912 行，最大模块） | 注入 `ls/read_file/write_file/edit_file/glob/grep` 等工具，blob offload、文件淘汰、并行合并 |
| `subagents.ts`（1180 行） | `task` 工具 + 子代理编译/调度，权限继承 |
| `async_subagents.ts` | 后台异步子代理（`graphId` 识别），`AsyncTask` 状态与事件 |
| `summarization.ts` | 逼近 token 上限时自动压缩历史（可卸载到 backend） |
| `skills.ts` + `../skills/loader.ts` | Agent Skills 加载（SKILL.md 元数据、大小限制、pin 机制） |
| `memory.ts` / `agent-memory.ts` | 长期记忆注入 |
| `cache.ts` | 缓存断点管理 |
| `patch_tool_calls.ts` / `unsupportedContent.ts` / `refusal.ts` | 跨 provider 兼容性修补 |
| `parent_notifier.ts` / `completion_callback.ts` | 异步子代理完成时唤醒父代理 |
| `hitl`（复用 langchain 的 `humanInTheLoopMiddleware`） | 工具调用人工审批中断 |

### 3.3 抽象层：`src/backends/` —— 关键解耦点

定义了**可插拔存储协议**（`protocol.ts`），让同一套文件系统工具跑在不同介质上：

- **协议版本化**：`v1/`（deprecated，行数组存储）与 `v2/`（当前，支持二进制），`utils.ts` 提供 v1→v2 适配器（`adaptBackendProtocol`）。
- **操作面**：`ls/read/readRaw/glob/grep/write/edit/delete` + 沙箱 `execute/upload/download`。
- **实现**：
  - `StateBackend` —— 默认，文件存在 LangGraph 图状态里（可 checkpoint、可在并行子代理间合并）
  - `StoreBackend` —— 存 LangGraph Store（跨线程长期存储，支持 namespace 工厂）
  - `FilesystemBackend` —— 真实本地磁盘（仅 Node）
  - `CompositeBackend` / `ContextHubBackend` —— 组合路由、上下文枢纽
  - `LangSmithSandbox` / `BaseSandbox` + `LocalShellBackend` —— 代码执行沙箱（`SandboxBackendProtocol` 单独成协议）

### 3.4 支撑层

- `permissions/`：`FilesystemPermission` 声明式权限（路径模式 + 操作 + mode），父代理权限默认被子代理继承（`agent.ts:308`）。
- `profiles/`：Harness Profile 注册/序列化机制，`REQUIRED_MIDDLEWARE_NAMES` 保证定制配置不破坏核心栈。
- `config.ts`：Node 侧项目级 settings 发现（`createSettings`/`findProjectRoot`）。
- `compat.ts`：与 Python 版对齐的常量提示词（`BASE_AGENT_PROMPT`、`TASK_SYSTEM_PROMPT` 等）。

## 4. 请求执行数据流

```
agent.invoke({messages})
  → LangChain createAgent (LangGraph Pregel)
  → 中间件栈 wrapModelCall / wrapToolCall 洋葱式包裹
  → 模型决定调用工具（task / read_file / write_file …）
  → 工具经 BackendProtocol 读写（状态/Store/磁盘/沙箱）
  → 写入经 StateSchema reducer 合并（messages 用 delta 通道，files 支持并发合并）
  → SummarizationMiddleware 检测 token 超限 → 压缩历史到 backend
  → checkpointer 落盘，recursionLimit 10_000（agent.ts:588）
```

## 5. 架构特点总结

1. **中间件即功能**：核心 `agent.ts` 几乎不含业务逻辑，所有能力（文件、子代理、摘要、记忆、技能、HITL、缓存）都是可替换的中间件，通过按名合并实现用户覆盖。
2. **Backend 抽象是第二轴心**：文件操作与存储介质完全解耦，这是它区别于普通 agent 框架的核心——"虚拟文件系统"既是工具的操作对象，也是摘要卸载、技能加载、记忆的统一载体。
3. **子代理是递归的组合单元**：子代理中间件栈由父代理同一构建函数生成，支持 fork 模式和异步后台执行，形成层级代理树。
4. **Profile 驱动的模型适配**：工具裁剪、提示词、缓存策略都随 model 自动调整，跨 provider（Anthropic/Bedrock/OpenAI）兼容由专门中间件兜底。
5. **强类型优先**：从子代理到响应格式全链路泛型推断，配套 `standard-tests` + 17 个维度的 evals 保证行为一致性（与 Python 版对齐）。
