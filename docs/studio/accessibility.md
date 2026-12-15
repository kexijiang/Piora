# 工作室无障碍回归

[设计与实现规格](./README.md) · [页面与键盘交互](./interactions.md) · [分次验收记录](./acceptance.md)

在没有其他开发桌面占用此检出的前提下，按[工作室验证指南](./verification.md)运行独立的桌面环境。Windows PowerShell 示例先查出所有问题，再严格复测。只需要已有的本机测试依赖和 Chromium，检查不会上传页面。

```powershell
$env:PIORA_STUDIO_A11Y="report"
npm run test:desktop:e2e -- --scenario studio-interface --step-timeout-ms 90000
$env:PIORA_STUDIO_A11Y="strict"
npm run test:desktop:e2e -- --scenario studio-interface --step-timeout-ms 90000
Remove-Item Env:PIORA_STUDIO_A11Y
```

通过 `captureStudio` 或 `studioPage.capture` 采集的工作室视图会先保存原图，再按需在当前工作室对话框中运行 axe-core。包含 `studio-start` 的首次启动和重启。每张受检截图旁边会有同名的 `access-*.json`。按 WCAG 2.0、2.1 和 2.2 的 A 与 AA 规则标签检查当前渲染状态，不检查其他窗口、手机或对话框外的页面。没有设置变量时不加载检查器。

- `report` 模式记录每一页的结果，便于先定位所有问题。场景通过只代表功能操作按预期完成。一定要另查报告里的 `violations`。
- `strict` 模式下，遇到任意自动检查失败就终止当前场景。检查器没有成功运行也会报错。
- `passedRules` 列出自动通过的规则。`manual` 列出检查器不能确定的内容。要结合截图、控件上下文与实际键盘操作核对，尤其是透明度、背景图、弹层和遮挡。

报告中的 `contrast` 还会从实际页面读取颜色和字号，逐层合成常规 CSS 背景，单独核对文字与可见提示语。此项用于排查顶层对话框遮挡导致的误判，不改写检查器的结果。带图像、滤镜或透明底的情况会单列为 `unresolved`。另外可使用 `studio-themes`，它通过设置页面切换全部内置主题，核对首页与写作台账的输入页。建议为整轮主题切换给出 `--timeout-ms 900000`。

复测建议覆盖 `studio-interface`（中英文、明暗主题、键盘和窄屏）、`studio-calendar`（日期及方向键）、`studio-find`（查找和定位）、`studio-data`（表单、结果和表格）与本次修改涉及的其他页面。检查首个焦点、Tab 顺序、焦点可见性、菜单展开、Esc 关闭与返回焦点。自动报告不能替代真实屏幕阅读器、放大软件和辅助输入设备体验。
