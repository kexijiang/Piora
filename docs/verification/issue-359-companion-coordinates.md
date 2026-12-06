# 桌宠坐标异常防护验证（#359）

## 核实范围

- 基于 main `f6be9a2b`，在独立工作区修改；主工作区的投屏修改和 PR #362 的模型修改未纳入本次变更。
- Windows 10.0.26340 / Node 24.5.0 / Electron 45.0.0。
- 原代码中 `place()`、50 ms 轮询、16 ms 自主移动回调及气泡原生写入缺少异常隔离；输入经过 `Math.min/Math.max/Math.round` 后仍可能为 NaN。
- 新增严格模拟 Electron int32 转换的回归后，修复前两项失败：非法输入和原生异常会逃出回调。真实 Electron 隐藏窗口也确认 `setPosition(100, NaN)` 和 `setPosition(100, 2147483648)` 抛出参数转换异常。
- 未复现报告者实际的显示器热插拔环境；不能据此断言 Windows/Electron 在热插拔时一定产生 NaN。异常工作区数据使用注入夹具。

## 修复行为

屏幕查询点与桌宠/气泡原生写入均先检查有限数值、int32 范围、正尺寸及矩形边界，再取整。非法几何保持原位置，不把未成功定位的轨迹点转交气泡。原生查询、定位、鼠标穿透和轮询异常被隔离，自主移动失败后清理定时器；有效输入恢复后允许再次移动。桌面日志每 5 秒最多记录一条相关错误，避免轮询刷屏。

## 验证

`node --test --test-concurrency=1 lib/companion-window-guard.test.mjs lib/companion-window-runtime.test.mjs lib/companion-motion.test.mjs lib/companion-bubble-position.test.mjs lib/companion-ui.test.mjs`

- 22/22 通过。覆盖 NaN、正负 Infinity、int32 越界、无效工作区尺寸、负坐标屏幕、小数坐标取整、DPI 尺寸漂移、有效帧恢复、原生读写失败、轮询/定时器异常、停止通知失败、拖动和气泡同步、日志限频。
- Windows 原生隐藏窗口使用临时 user-data 目录，验证防护拒绝注入的无效工作区且位置不变；100%、125%、150%、175%、200% 五种 DPI 下各 120 次气泡移动，尺寸与位置断言全部通过。未启动应用真实业务会话。
- 首次执行：沙箱内 Electron 退出码 2147483651；品牌文件未生成导致 UI 测试加载失败。执行 `node scripts/prepare-branding.mjs` 后，在沙箱外隔离目录复测通过。首次错误的 TypeScript 可执行路径未运行成功，随后使用仓库 `.bin/tsc.cmd` 执行。
- 桌面 TypeScript 检查、修改代码的 ESLint 和 `git diff --check` 结果记录于 PR。
- 本地未运行全量 CI、`next build` 或发布包构建，未做真实热插拔、投影切换、模型及硬件验收；远端完整 CI 单独跟踪。
