# Piora 桌面扩展

如需在主窗口的左侧栏添加面板，参见[侧栏客户端插件](sidebar-plugins.md)。

在「设置 → 桌面扩展」安装和管理 DSH Pet、DSH Meme。两款扩展各自使用专用适配器，可独立启停、设置随 Piora 启动或卸载并保留数据。

- DSH Pet 提供独立桌宠和可选的任务状态联动。[使用说明](dsh-pet.md)
- DSH Meme 提供图库管理、导入导出和识图。[使用说明](dsh-meme.md)

开发桌面可用 `node scripts/run-desktop-e2e.mjs --scenario desktop-extensions` 验证设置页与两款适配器的生命周期。
