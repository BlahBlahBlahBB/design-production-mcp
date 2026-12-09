# Phase R5-A3 — 最终定点复核与冻结验收

## 结论

`READY_FOR_R5_A_FREEZE=YES`。R5-A2成果保留；A3定位到并最小修复了 `get_effects` 的目标查找歧义，实际生产 MCP handler + 生产 JSX 路径的受控 DOM fixture 覆盖通过，JeV 1.14.0 六项独立复核全部为 `adequate`。完整自动化回归 `384/384` 通过，公开工具数 97、Schema 无变化。

## UUID handler/JSX 定点测试

测试使用真实 `createDesignProductionMcpServer`、MCP client/server in-memory protocol、生产 `executeJsx`/文件传输和运行时生成 JSX；隔离 osascript shim 将生成的生产脚本放入受控 Illustrator DOM fixture 执行。它不是 Illustrator GUI 实机验收。十个读取 handler 均通过真实生产 handler+JSX 路径执行，覆盖原生 UUID、legacy note UUID 和 UUID 缺失对象；note setter 被 fixture 监视，未发生写入尝试。`null` 身份对象仍被读取并返回，不阻断其他对象结果。

目标查找定点测试证明：`get_effects` 原先调用 `findItemByUUID`，该辅助索引只扫描 note，并在重复 legacy UUID 时保留第一个对象，可能错误返回。现改用既有 `makeReadIdentityLookup`：原生 UUID 先走公开 DOM 查询；legacy fallback 对唯一 note UUID 匹配；重复 note UUID 返回 `AMBIGUOUS_LEGACY_UUID`；未知目标返回 `IDENTITY_UNAVAILABLE_OR_NOT_FOUND`。测试实际调用 `get_effects` handler/JSX 覆盖 native、唯一 legacy、重复 legacy 和不存在目标，并确认无 note setter 调用。没有改动写入工具仍使用的 `findItemByUUID`。

十个 handler 的代表性模式覆盖：自动对比、颜色/mesh 查询、选区与目标外观、嵌套组、置入/栅格图像、含对象层、overprint、selection-only path、selection 读取和 symbol instance。可选参数组合并未穷举；没有证据时不会推断所有输入分支都相同。

## UNKNOWN 准入复核

A2 增加的十个白名单工具均有静态调用路径核查、A2 两轮真实 Illustrator 读调用及状态快照证据，A3 又通过 production-handler/JSX fixture 覆盖其身份分支。没有发现这十个入口中条件性文档写入路径。`find_objects.set_properties` 仍为写入并拒绝；`capture_preview`、`switch_document` 不因本轮而扩大准入。读操作不清除 pending UNKNOWN。R4-C既有白名单条目未改。

## Jev 独立复核

接口格式复用 R4-C 成功结构：每题 `{type:"choice", instructions, criteria}`，固定端点返回 `model=jev-1.14.0`。脱敏提交六个检查：隐藏写入、UUID身份边界、UNKNOWN准入、选区异常结论、安全/兼容性、实现范围。六项答案均 `adequate`；置信度为 0.89、0.97、0.98、1.00、0.91、1.00。完整脱敏应答见 `jev-review.json`。

## 自动化、兼容性及并行保护

- 完整测试：`384 passed, 0 failed, 0 skipped`；完整日志见 `automated-regression.log`。
- MCP 工具：97；Schema diff：无。
- Production 变化只包含 R5-A2 的十个只读身份替换、十项 UNKNOWN allowlist、`get_effects` 目标 resolver 调整；没有其他业务 handler 被改。新增/扩展的测试走实际 Runtime handler 和 JSX fixture。
- R3-A执行机制、MASTER保护、正式 App、发布 Runtime、MCP配置均未修改。
- 工作在 `codex/r5-a-read-only-hardening` 隔离 worktree；根工作树中的 smart-text-auto-flow 文件保持原状态。
- 未运行 compatibility:check，未运行 Illustrator实机，也未重新创建样件或复做20次MCP测试。

## 保留限制

1. 原生 UUID 缺失与重复 legacy UUID 在真实 Illustrator 实机中不能安全制造；A3 对这两种边界使用生产 handler+JSX 的受控 DOM fixture。A2 的真实对象都暴露原生 UUID。
2. R4-C 历史选区异常此前有限复验未重现，根因仍 UNKNOWN；不能宣称已解决。
3. 字体嵌入弹窗触发步骤与历史 Native Stall 原因仍 UNKNOWN；Pathfinder 提示已定位到旧 compatibility 脚本的直接菜单命令路径，本轮未重跑该脚本。
4. 97 项中未逐项审计的其他读取候选和扩展工具不加入 UNKNOWN 白名单。
5. 本轮不重复真实 Illustrator 验收；A2 真实快照证据继续作为本次准入边界依据。

冻结提交与 source/tree SHA 由 `freeze-receipt.json` 记录。