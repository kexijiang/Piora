# README 实拍截图清单

首批截图拍摄于 2026-11-10 至 11 日（Asia/Shanghai），来自 Windows x64 Piora 0.5.10-beta.18 与升级后的 0.5.10-beta.21。全部 12 个 SVG 占位已替换为 PNG，补充 5 张首次使用步骤图及 1 张合并设置实拍，共 18 张。

01、02、08、11–17 来自当时打开的 Beta.18 安装版。03、04、07、09、10 使用同一 Beta.18 可执行文件，在隔离配置中通过 Playwright/CDP 操作真实界面拍摄。05、18 在升级后的 Beta.21 中以相同方式重拍。隔离配置只复制本任务实际生成的练习会话历史，不复制认证或用户配置，不伪造模型回复，也没有再次发送模型请求。部分图片按内容裁剪，未改画产品界面。

06 于 2026-12-14 在 0.7.1-beta.4 发布前重新拍摄。Windows 开发桌面使用独立测试资料，运行 `identity-agents` 场景得到 `roster.png`。截图展示本地选人步骤，尚未向模型发送消息。

19–23 拍摄于 2026-12-14，基于工作室开发分支和合成数据。19–21 来自 Windows 隔离开发桌面的 `studio-fill` 和 `studio-insight`，22–23 来自 USB 连接的 Android 14 手机，使用 `studio-android-calendar` 和 `studio-android-picker`。手机图保留 Chrome 页面内容，未包含浏览器地址栏。

练习项目名为 Piora-Demo。17 是本任务真实模型调用的结果；03、04 展示相同真实历史。04 的清单勾选由拍摄准备修改，仅说明 Git 差异，不归因于模型操作。06、07 是尚未保存的表单；09 是设备设置表单，不作为投屏或真机控制验收证据；10 未启动计时；11 未创建凭据库；12 如实展示 Beta 手动更新限制。

三个设置入口现已合并为“对话与任务”，见第 18 张实拍；Beta.18 画面中仍出现的旧设置导航名称以正文新路径为准。

| 编号 | 实拍图片 | 内容与入口 |
| --- | --- | --- |
| 01 | [项目工作区：聊天与文件预览](images/readme/01-workspace.png) | 左侧选择项目和聊天，中间阅读回复，右侧打开 README 原文。 |
| 02 | [模型配置：连接、模型列表和测试入口](images/readme/02-models.png) | 实拍为已保存的 DeepSeek 连接，密钥保持遮盖；连接测试会实际调用服务。 |
| 03 | [任务过程：展开读取文件记录](images/readme/03-chat-permissions.png) | 点击“处理结束”展开本轮过程，核对读取了哪些文件、是否成功以及用时。 |
| 04 | [Git 审阅：练习清单的增删差异](images/readme/04-files-git.png) | 右侧绿色为新增、红色为删除。这里只展示练习目录的本地差异，未暂存、提交或推送。 |
| 05 | [内置浏览器：首次打开与书签导入](images/readme/05-browser.png) | Beta.21 重拍：欢迎页提供导入书签或暂不导入；标签栏保留新增与单标签关闭。 |
| 06 | [新建群聊时选择成员](images/readme/06-rooms.png) | 从「智能体」进入「新建群聊」，新建小满并选中阿码和小审，准备发起群聊。 |
| 07 | [新建定时任务：运行范围、周期与通知](images/readme/07-schedules.png) | 进入“设置 → 定时任务 → 新建”，填写名称和任务说明，再选择运行范围、周期与通知。图中尚未保存，不会自动运行。 |
| 08 | [技能市场：发现公开技能](images/readme/08-skills.png) | 进入“设置 → 技能”浏览来源和技能；点击安装前先了解用途与所需权限。 |
| 09 | [鸿蒙设备设置](images/readme/09-harmony.png) | 右侧工具菜单 → 鸿蒙设备 → 设备操作菜单 → 设备设置；查看连接工具与截图、录屏保存路径。未启动媒体或操控。 |
| 10 | [随身舱：专注时钟](images/readme/10-companion.png) | 按 Ctrl+Space 打开随身舱，选择专注时钟。图中为未启动的 25 分钟专注计时。 |
| 11 | [旧版本地凭据库：首次设置入口](images/readme/11-vault.png) | 历史截图。该设置入口现已移除，README 不再展示此图；拍摄时尚未创建凭据库，没有输入或展示任何账户密码。 |
| 12 | [应用行为：当前版本与更新资格](images/readme/12-updates.png) | 实拍为 0.5.10-beta.18 安装版；Beta 需要手动下载安装，自动更新控件会说明不可用原因。 |
| 13 | [添加供应商](images/readme/13-add-provider.png) | 在模型配置中点击“添加供应商”，选择服务商或创建自定义供应商。 |
| 14 | [自定义供应商表单](images/readme/14-custom-provider.png) | 未保存的表单示例；api.example.com 是示例地址，不能直接调用模型。 |
| 15 | [选择项目文件夹](images/readme/15-project-folder.png) | Windows 原生文件夹选择器，演示项目 Piora-Demo。 |
| 16 | [发送第一条消息](images/readme/16-first-message.png) | 确认项目与模型，写清只读限制，然后点击发送。 |
| 17 | [第一条消息的实际回复](images/readme/17-first-result.png) | 真实调用 deepseek-flash，读取 README.md 与 tasks.md 后返回三点说明；未执行命令、未修改文件。 |
| 18 | [合并后的对话与任务设置](images/readme/18-conversation-settings.png) | Beta.21 实拍：单一设置入口，按消息输入与阅读、回复辅助、任务运行、系统提示词与优化、自动标题排序；继续下滚查看其余分组。 |
| 19 | [工作室的「今天」](images/readme/19-studio.png) | 左侧工作室入口，首次打开可从表格、填空模板或三个本地应用开始。 |
| 20 | [用通知做填空模板](images/readme/20-studio-fill.png) | 将两处相同的书名一起替换，核对试填后的正文。 |
| 21 | [按作品和日期统计字数](images/readme/21-studio-chart.png) | 8 条合成记录共 13,600 字，月目标 16,000 字。 |
| 22 | [在手机上确认日程](images/readme/22-studio-agenda.png) | Android Chrome 中核对事项和状态，尚未点确认。 |
| 23 | [在手机处理每日复盘](images/readme/23-studio-phone.png) | Android Chrome 里等待答复的一步，未展示配对码。 |

后续维护时从对应版本安装包重拍，保留真实状态，不把空表单当作执行成功。检查图中密钥、接口地址、账户、私有文件、设备序列号和通知；保留版本、日期与说明。README 仅展示功能和使用步骤，拍摄版本、表单状态及验证边界统一保存在本清单。

## 历史补充截图

- [SSH 多主机终端与 SFTP](assets/ssh-multihost-wide.png)：回环地址上的历史测试环境，不作为本次安装包连接验收结果。
- [DSH Pet 设置](images/dsh-pet/settings.png)：拍摄早于 DSH Meme 加入，保留作维护参考。
