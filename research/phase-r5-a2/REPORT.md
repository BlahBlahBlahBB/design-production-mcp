# Phase R5-A2 — 原生弹窗归因与纯读取验收

## 结论

- `COMPATIBILITY_CHECK_STOPPED=YES`。本轮没有重跑 `compatibility:check`。
- `NATIVE_EXECUTION_STATE=STOPPED`：此前检查记录显示 compatibility 脚本、AppleEvent 子进程均已退出；Illustrator 测试样件后来经原生身份、未保存状态、对象数和标记对象核验后以 `DONOTSAVECHANGES` 关闭，随后退出隔离 Illustrator。隔离 Runtime 已停止，隔离 UNKNOWN 状态已通过原有 `recover-execution` 流程恢复，状态目录为空。
- `TEST_FIXTURE=OWNED_AND_CLOSED`：样件为本轮在 Illustrator 31.0.0 内创建的一个未保存文档；没有发现或清理其他文档。
- `FONT_EMBEDDING_DIALOG_TRIGGER=UNKNOWN`： compatibility 脚本包含文字创建/样式设置及 SVG 导出，实际字体弹窗没有与单一步骤的日志证据关联。不能据此归因其他 Native Stall。
- `PATHFINDER_DIALOG_TRIGGER=SUPPORTED`：脚本在 `finishJsx` 阶段先选择两个新建矩形，再直接调用 `app.executeMenuCommand('Live Pathfinder Add')` 和 `expandStyle`。这条测试路径可解释 Pathfinder 原生提示；这是兼容性脚本的直接 DOM/menu 调用路径，不是本轮读取 handler。没有证据把该提示归到某个生产 MCP handler。
- `NATIVE_STALL_RELATION=UNKNOWN`：两个弹窗都不能解释历史 Native Stall。

## 同账户隔离和实机结果

在同一 macOS 账户中使用独立 stdio MCP 子进程、端口/状态根、工作目录和 JSX 文件传输路径。正式 DPM 已停止；本轮未修改正式 MCP 配置或凭据。Illustrator 只有本轮创建的一个未保存样件。通过生产 Runtime 源码构建的隔离 Runtime 经真实 MCP `callTool` 协议调用这十项工具，各执行两次：

`check_contrast`, `get_colors`, `get_effects`, `get_groups`, `get_images`, `get_layers`, `get_overprint_info`, `get_path_items`, `get_selection`, `get_symbols`。

20/20 次调用成功。保存的单轮计时为 177–368 ms；各工具返回文本 JSON，实际字节量见 `read-evidence.json`。前后原生快照均为 5 个对象、一个选中对象；文档未保存状态、活动文档、活动画板、对象标识、对象备注、对象几何/可视边界、隐藏/锁定属性、层级及选区均相同。两次快照 SHA-256 相同：`8e2e9a2630fc6577330c13e2ff6bfa28602fa810e0b9f731287e1188f9cb7e91`。这两轮也构成 R4-C 选区异常的有限定点复验：非空选区保留，历史 2→0 事件未复现，根因仍为 UNKNOWN。

## UUID 和读取副作用

十个工具的调用路径中 `ensureUUID` 已替换为 `readItemIdentity`，未改变业务 handler、成功载荷或输入 Schema。该 helper 优先读取 Illustrator 原生 UUID；原生值不可用时仅读取既有 note UUID；两者都不可用时返回 `null/UNAVAILABLE`。独立 helper 测试覆盖原生优先（note setter 未触发）、旧版 note 读取、身份不可用。实机样件包含带旧式 UUID 文本的 note，但 Illustrator 31.0.0 同时提供该对象的原生 UUID，因此实际返回身份仍以原生 UUID 为准，note 未变。

`UUID_COMPATIBILITY=PARTIAL`：实机确认原生 UUID 优先和旧 note 不变；运行时无法安全构造原生 UUID 缺失对象，也未构造重复 legacy note，因此缺失/歧义分支是 helper/现有 resolver 级证据，不是 Illustrator 实机证据。部分目标查找工具仍有各自的旧查找路径；本轮没有扩展目标解析重构。

UNKNOWN 白名单只在十个入口逐项完成代表性实机调用后扩展，新增且仅新增上述十项。R4-C 基线已验收入口保留。`capture_preview`、`switch_document`、`create_rectangle` 未获本轮新增准入；`find_objects` 的 `set_properties` 写入模式仍受阻断。受保护写入在派发前被拒绝，pending 状态不变；读取成功不会清除 UNKNOWN 占位。

## 工具分类和兼容性

`tool-side-effects.csv` 按真实 `tools/list` 注册表列出全部 97 项及注册源码路径，保守区分：20 项已验收纯读取准入、9 项读取候选但未加入 UNKNOWN、3 项读取并生成外部文件、1 项条件读写、7 项文档/应用状态修改、37 项普通文档写入、3 项 Production 受管写入、17 项尚未充分验证。未逐项复核的工具没有因名称或 `readOnlyHint` 被放入白名单。

`PUBLIC_TOOL_COUNT=97`。本补丁没有改工具注册、名称或输入定义；`SCHEMA_DIFF=NONE`。`tool-inventory.json` 记录本分支运行时实际注册表。

## 自动化和安全

新增定向共享模块测试 3 项，覆盖十个路径不再调用 `ensureUUID`、helper 原生/旧版/不可用身份语义、UNKNOWN 白名单边界和 `find_objects` 查询/写入区分。完整生产 Runtime 构建及自动化回归：`382 passed, 0 failed`。Production MASTER 相关回归包含在完整套件中；本轮没有执行真实 MASTER 文件操作。R3-A UNKNOWN/恢复模块没有被修改，除协调器白名单增加十个读取名字外，执行时限、占位协议、生产保护代码均未改动。

第一次运行因新增测试对 TS 源文件的路径及名称断言不匹配而失败；修正测试后完整套件通过。没有为通过测试修改业务 handler。

## 独立复核

`JEV_REVIEW_STATUS=NOT_COMPLETED`。Jev 收到脱敏契约和统计后返回 `request_format_error / invalid_question_field`。根据固定 Jev 接口先前同类拒绝时“不重试、不伪造通过”的既有约束，本轮没有再次改变问题格式尝试。不得将本结果表述为独立复核通过。

## 变更范围和冻结状态

- 基线：`cc5c22c3ae3a8c1477a875267708c16a494bcd78`；当前候选仍在 `codex/r5-a-read-only-hardening`，本轮未提交、未冻结、未推送。
- 改动：十个读取 handler 中的 UUID 读取替换；共享执行协调器增加十个已验收读取白名单项；新增共享模块定向测试。
- 不修改正式 App、发布 Runtime、MCP 配置或凭据；不修改并行 smart-text-auto-flow；不重跑兼容性检查；不修改字体或 Pathfinder 写入行为。
- 97 项分类、脱敏快照、真实调用计时、完整补丁分别见本目录内的 CSV/JSON/PATCH 文件。

## 剩余限制

1. Jev 独立复核没有完成，因此当前不能给出 `READY_FOR_R5_A_FREEZE=YES`。
2. 字体嵌入弹窗触发步骤和 Pathfinder 弹窗与历史 Native Stall 的关系仍 UNKNOWN。
3. 历史选区异常没有复现，不能宣称已解决。
4. UUID 缺失及重复 legacy UUID 未能在真实 Illustrator 中安全造样；每个入口只覆盖代表性参数，不覆盖全部可选参数组合。
5. 工具分类中“候选/未验证”条目未完成逐项实机副作用验收，继续保持 UNKNOWN 写入期间拒绝。
