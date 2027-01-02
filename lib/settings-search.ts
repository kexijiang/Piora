import { filterFileEntries } from "./file-fuzzy.ts";
import { CHARACTER_THEMES, CHARACTER_THEME_GROUPS } from "./character-themes.ts";
import type { AliIconName } from "../components/AliIcon";

export type SettingsKey = "browser" | "laboratory" | "desktopExtensions" | "general" | "data" | "network" | "conversation" | "prompts" | "shortcuts" | "speech" | "automations" | "models" | "modelRuntime" | "shell" | "capabilities" | "tools" | "extensions" | "skills" | "plugins" | "mcp" | "appearance" | "companion" | "usage" | "archived" | "trash";

export interface SettingsPage {
  key: SettingsKey;
  labelKey: string;
  descriptionKey: string;
  icon: AliIconName;
}

export const SETTINGS_GROUPS: readonly { labelKey: string; pages: readonly SettingsPage[] }[] = [
  { labelKey: "settings.group.experience", pages: [
    { key: "general", labelKey: "settings.page.app", descriptionKey: "settings.page.appDescription", icon: "setting" },
    { key: "appearance", labelKey: "settings.page.appearance", descriptionKey: "settings.appearanceDescription", icon: "desktop" },
    { key: "conversation", labelKey: "settings.conversation", descriptionKey: "settings.conversationDescription", icon: "chat-bubble" },
    { key: "prompts", labelKey: "settings.page.prompts", descriptionKey: "settings.page.promptsDescription", icon: "layers" },
    { key: "shortcuts", labelKey: "settings.shortcuts", descriptionKey: "settings.shortcutsDescription", icon: "keyboard" },
  ] },
  { labelKey: "settings.group.modelWorkflow", pages: [
    { key: "models", labelKey: "settings.page.models", descriptionKey: "settings.modelsDescription", icon: "settings-cube" },
    { key: "shell", labelKey: "shell.title", descriptionKey: "shell.description", icon: "terminal-prompt" },
    { key: "browser", labelKey: "browserPreferences.title", descriptionKey: "browserPreferences.description", icon: "earth" },
    { key: "network", labelKey: "networkProxy.title", descriptionKey: "networkProxy.description", icon: "branch-network" },
    { key: "automations", labelKey: "automations.title", descriptionKey: "automations.description", icon: "settings-calendar" },
    { key: "speech", labelKey: "speech.title", descriptionKey: "speech.description", icon: "microphone" },
  ] },
  { labelKey: "settings.group.capabilities", pages: [
    { key: "tools", labelKey: "projectTools.title", descriptionKey: "projectTools.description", icon: "folder" },
    { key: "extensions", labelKey: "settings.extensions", descriptionKey: "settings.manageExtensionsDescription", icon: "settings-puzzle" },
    { key: "plugins", labelKey: "common.plugins", descriptionKey: "settings.pluginsDescription", icon: "plug" },
    { key: "mcp", labelKey: "nativeMcp.title", descriptionKey: "nativeMcp.description", icon: "branch-network" },
    { key: "skills", labelKey: "common.skills", descriptionKey: "settings.skillsDescription", icon: "zap" },
  ] },
  { labelKey: "settings.group.appData", pages: [
    { key: "companion", labelKey: "companion.settingsTitle", descriptionKey: "settings.companionDescription", icon: "settings-paw" },
    { key: "desktopExtensions", labelKey: "desktopExtensions.title", descriptionKey: "desktopExtensions.description", icon: "desktop" },
    { key: "usage", labelKey: "usage.title", descriptionKey: "usage.description", icon: "settings-usage" },
    { key: "archived", labelKey: "settings.page.history", descriptionKey: "settings.page.historyDescription", icon: "history" },
    { key: "data", labelKey: "settings.page.data", descriptionKey: "settings.page.dataDescription", icon: "database" },
    { key: "laboratory", labelKey: "laboratory.title", descriptionKey: "laboratory.description", icon: "flask" },
  ] },
];

export function normalizeSettingsKey(key: SettingsKey): SettingsKey {
  if (key === "modelRuntime") return "models";
  if (key === "trash") return "archived";
  return key;
}

export function resolveSettingsPage(key: SettingsKey): SettingsPage {
  return SETTINGS_GROUPS.flatMap((group) => group.pages)
    .find((page) => page.key === normalizeSettingsKey(key))!;
}

export interface SettingsSearchItem {
  id: string;
  section: SettingsKey;
  labelKey: string;
  descriptionKey?: string;
  keywords?: string[];
  requiresProject?: boolean;
  requiresDesktop?: boolean;
}

export const SETTINGS_SEARCH_ITEMS: readonly SettingsSearchItem[] = [
  { id: "laboratory", section: "laboratory", labelKey: "laboratory.title", descriptionKey: "laboratory.description", keywords: ["labs", "experimental", "实验室", "实验"] },
  { id: "laboratory.planGoal", section: "laboratory", labelKey: "laboratory.planGoal", descriptionKey: "laboratory.planGoalDescription", keywords: ["plan", "goal", "mode", "计划", "目标", "模式", "实验室"] },
  { id: "laboratory.turnFlow", section: "laboratory", labelKey: "laboratory.turnFlow", descriptionKey: "laboratory.turnFlowDescription", keywords: ["workflow", "canvas", "flowchart", "execution graph", "工作流", "流程图", "画布", "执行图", "工具调用"] },
  { id: "laboratory.sshWorkbench", section: "laboratory", labelKey: "ssh.lab", descriptionKey: "ssh.labDescription", keywords: ["SSH", "SFTP", "terminal", "远程", "分屏", "端口映射", "终端"] },
  { id: "laboratory.browserPreview", section: "laboratory", labelKey: "browserPreview.setting", descriptionKey: "browserPreview.settingDescription", keywords: ["browser", "preview", "card", "take over", "浏览器", "预览", "小窗", "卡片", "接管"] },
  { id: "laboratory.designToHarmony", section: "laboratory", labelKey: "workspace.design", descriptionKey: "laboratory.designToHarmonyDescription", keywords: ["design to harmony", "设计转鸿蒙", "右侧面板"] },
  { id: "laboratory.sideChat", section: "laboratory", labelKey: "laboratory.sideChat", descriptionKey: "laboratory.sideChatDescription", keywords: ["side", "side chat", "parallel", "follow up", "侧边", "侧边对话", "并行", "追问", "实验室"] },
  { id: "laboratory.subagents", section: "laboratory", labelKey: "subagent.title", descriptionKey: "subagent.description", keywords: ["subagent", "agent", "parallel", "profile", "template", "reviewer", "explore", "子代理", "委派", "并行", "后台", "自定义代理", "模板"] },
  { id: "desktopExtensions", section: "desktopExtensions", labelKey: "desktopExtensions.title", descriptionKey: "desktopExtensions.description", keywords: ["dsh-pet", "dsh-meme", "desktop", "桌宠", "表情包", "桌面扩展"] },
  { id: "shell", section: "shell", labelKey: "shell.title", descriptionKey: "shell.description", keywords: ["terminal", "shell", "PowerShell", "终端", "命令"] },
  { id: "shell.history", section: "shell", labelKey: "shell.history", descriptionKey: "shell.nativeHistoryHint", keywords: ["history", "PowerShell", "PSReadLine", "历史", "提示", "补全"] },
  { id: "shell.defaultShell", section: "shell", labelKey: "shell.defaultShell", descriptionKey: "shell.nativeProfileHint", keywords: ["bash", "powershell", "cmd", "wsl", "zsh", "shell", "终端", "切换", "默认"] },
  { id: "shell.agentTimeout", section: "shell", labelKey: "shell.agentTimeoutTitle", descriptionKey: "shell.agentTimeoutDescription", keywords: ["bash", "powershell", "timeout", "duration", "命令", "超时", "时长"] },
  { id: "shortcuts.voice", section: "shortcuts", labelKey: "commands.voiceInput", descriptionKey: "shortcuts.voiceInputDescription", keywords: ["voice", "dictation", "microphone", "shortcut", "语音", "听写", "麦克风", "快捷键"] },
  { id: "shortcuts.deviceScreenshot", section: "shortcuts", labelKey: "shortcuts.deviceScreenshot", descriptionKey: "shortcuts.deviceScreenshotDescription", keywords: ["harmony", "device", "screenshot", "alt shift s", "鸿蒙", "设备", "手机", "截图", "快捷键"] },
  { id: "general.updateSource", section: "general", requiresDesktop: true, labelKey: "settings.updateSource", descriptionKey: "settings.updateSourceDescription", keywords: ["update", "source", "github", "internal", "更新", "来源", "内源", "渠道"] },
  { id: "general.updateSchedule", section: "general", requiresDesktop: true, labelKey: "settings.updateSchedule", descriptionKey: "settings.updateScheduleDescription", keywords: ["update", "schedule", "silent", "更新", "静默", "安装", "定时"] },
  { id: "general", section: "general", labelKey: "settings.general", descriptionKey: "settings.generalDescription", keywords: ["preferences", "偏好"] },
  { id: "browser.tabs", section: "browser", requiresDesktop: true, labelKey: "browserPreferences.tabGroup", descriptionKey: "browserPreferences.residentHelp", keywords: ["browser", "tabs", "memory", "sleep", "标签页", "常驻", "休眠", "智能体", "最近关闭", "内存"] },
  { id: "browser.downloads", section: "browser", requiresDesktop: true, labelKey: "browserPreferences.directory", descriptionKey: "browserPreferences.description", keywords: ["browser", "download", "zoom", "浏览器", "下载", "目录", "缩放"] },
  { id: "data", section: "data", requiresDesktop: true, labelKey: "settings.page.data", descriptionKey: "settings.page.dataDescription", keywords: ["storage", "data", "logs", "存储", "数据", "日志"] },
  { id: "conversation.runningSendMode", section: "conversation", labelKey: "settings.runningSendMode", descriptionKey: "settings.runningSendModeHelp", keywords: ["interrupt", "stop & send", "background", "steer", "queue", "打断发送", "终止并发送", "后台任务", "引导", "排队"] },
  { id: "conversation.interruptPreserveBackground", section: "conversation", labelKey: "settings.interruptPreserveBackground", descriptionKey: "settings.interruptPreserveBackgroundHelp", keywords: ["interrupt", "stop & send", "background", "keep background tasks", "subagent", "打断", "打断发送", "打断时保留后台任务", "终止并发送", "后台任务", "保留后台", "子代理"] },
  { id: "general.onboarding", section: "general", labelKey: "settings.firstRunGuideTitle", descriptionKey: "settings.firstRunGuideDescription", keywords: ["welcome", "guide", "新手", "引导"] },
  { id: "network", section: "network", labelKey: "networkProxy.title", descriptionKey: "networkProxy.description", keywords: ["http", "https", "network", "代理", "网络"] },
  { id: "general.proxy", section: "network", labelKey: "networkProxy.title", descriptionKey: "networkProxy.description", keywords: ["http", "https", "network", "代理", "网络"] },
  { id: "general.runningStatusLabel", section: "conversation", labelKey: "settings.runningStatusLabel", descriptionKey: "settings.runningStatusLabelHint", keywords: ["thinking", "status", "random", "generate", "style", "prompt", "50", "凝思求解中", "文案", "随机", "生成", "风格", "提示词"] },
  { id: "general.modelRetry", section: "models", labelKey: "modelRetry.title", descriptionKey: "modelRetry.description", keywords: ["retry", "timeout", "backoff", "retries", "重试", "超时", "退避", "卡住"] },
  { id: "models.compaction", section: "models", labelKey: "modelCompaction.title", descriptionKey: "modelCompaction.description", keywords: ["context", "compaction", "compression", "threshold", "reserve tokens", "上下文", "压缩", "阈值", "预留"] },
  { id: "general.autoLaunch", section: "general", requiresDesktop: true, labelKey: "settings.autoLaunch", descriptionKey: "settings.autoLaunchDescription", keywords: ["startup", "boot", "login", "开机", "启动"] },
  { id: "general.runtimeLog", section: "data", requiresDesktop: true, labelKey: "settings.runtimeLog.title", descriptionKey: "settings.runtimeLog.description", keywords: ["log", "logs", "diagnostics", "path", "日志", "诊断", "路径", "文件夹"] },
  { id: "data.websiteAccounts", section: "browser", requiresDesktop: true, labelKey: "settings.websiteAccounts", descriptionKey: "settings.websiteAccountsDescription", keywords: ["browser", "login", "password", "accounts", "网页登录", "自动登录", "账户", "密码"] },
  { id: "data.credentialVault", section: "browser", requiresDesktop: true, labelKey: "settings.credentialVault", descriptionKey: "settings.credentialVaultDescription", keywords: ["credential", "vault", "backup", "import", "export", "凭据库", "备份", "导入", "导出", "主密码"] },
  { id: "data.credentialWhitelist", section: "browser", requiresDesktop: true, labelKey: "settings.credentialWhitelist", descriptionKey: "settings.credentialWhitelistDescription", keywords: ["http", "allowlist", "intranet", "白名单", "内网"] },
  { id: "data.credentialSso", section: "browser", requiresDesktop: true, labelKey: "settings.credentialSso", descriptionKey: "settings.credentialSsoDescription", keywords: ["sso", "oauth", "cookie", "回跳", "统一登录"] },
  { id: "general.globalShortcut", section: "shortcuts", requiresDesktop: true, labelKey: "settings.globalShortcut", descriptionKey: "settings.globalShortcutDescription", keywords: ["hotkey", "keyboard", "快捷键"] },

  { id: "conversation", section: "conversation", labelKey: "settings.conversation", descriptionKey: "settings.conversationDescription", keywords: ["chat", "session", "聊天", "会话"] },
  { id: "conversation.answerLinks", section: "conversation", labelKey: "settings.answerLinks", descriptionKey: "settings.answerLinksHelp", keywords: ["link", "browser", "链接", "浏览器", "打开方式"] },
  { id: "conversation.inputPrediction", section: "conversation", labelKey: "prediction.title", descriptionKey: "prediction.description", keywords: ["predict", "ghost text", "Tab", "输入预测", "回复预测"] },
  { id: "conversation.replySuggestions", section: "conversation", labelKey: "reply.title", descriptionKey: "reply.description", keywords: ["chips", "quick replies", "提取", "快捷回复", "选项", "提示词"] },
  { id: "conversation.sendShortcut", section: "shortcuts", labelKey: "settings.sendShortcut", descriptionKey: "settings.sendShortcutDescription", keywords: ["enter", "ctrl enter", "发送", "换行"] },
  { id: "conversation.newlineShortcut", section: "shortcuts", labelKey: "settings.newlineShortcut", descriptionKey: "settings.newlineShortcutDescription", keywords: ["newline", "shift enter", "换行", "快捷键"] },
  { id: "conversation.chatColumnMargins", section: "conversation", labelKey: "settings.chatColumnMargins", descriptionKey: "settings.chatColumnMarginsDescription", keywords: ["width", "margins", "群聊", "留白", "宽度", "铺满"] },
  { id: "conversation.autoScroll", section: "conversation", labelKey: "settings.liveOutputAutoScroll", descriptionKey: "settings.liveOutputAutoScrollDescription", keywords: ["scroll", "follow", "滚动", "跟随"] },
  { id: "conversation.notifications", section: "conversation", labelKey: "taskControls.notifications", descriptionKey: "taskControls.notificationsDescription", keywords: ["notify", "notification", "通知", "完成"] },
  { id: "prompts", section: "prompts", labelKey: "settings.page.prompts", descriptionKey: "settings.page.promptsDescription", keywords: ["prompt", "system", "title", "optimizer", "instructions", "提示词", "指令", "标题"] },
  { id: "conversation.promptOptimizer", section: "prompts", labelKey: "settings.promptOptimizerTitle", descriptionKey: "settings.promptOptimizerDescription", keywords: ["prompt", "rewrite", "提示词", "优化"] },
  { id: "conversation.titleModel", section: "prompts", labelKey: "settings.sessionTitleModelTitle", descriptionKey: "settings.sessionTitleModelDescription", keywords: ["title", "model", "标题", "模型"] },
  { id: "conversation.systemPrompt", section: "prompts", labelKey: "system.prompt", descriptionKey: "system.description", keywords: ["system prompt", "instruction", "系统提示词", "指令"] },
  {
    id: "conversation.runtimePrompt",
    section: "prompts",
    labelKey: "runtimePrompt.title",
    descriptionKey: "runtimePrompt.description",
    keywords: ["extension", "prompt", "cli", "merge", "compact", "compaction", "guidance", "rules", "budget", "agents", "skills", "truncate", "扩展", "说明", "合并", "压缩", "对齐", "冲突", "提示词", "预算", "截断", "技能", "项目指令"],
  },
  {
    id: "conversation.promptBudget",
    section: "prompts",
    labelKey: "runtimePrompt.budget.title",
    descriptionKey: "runtimePrompt.budget.description",
    keywords: ["budget", "agents", "AGENTS.md", "skills", "system prompt", "truncate", "limit", "预算", "上限", "精简", "截断", "项目指令", "技能列表", "系统提示词"],
  },

  { id: "shortcuts", section: "shortcuts", labelKey: "settings.shortcuts", descriptionKey: "settings.shortcutsDescription", keywords: ["keyboard", "hotkey", "键盘", "快捷键"] },
  { id: "shortcuts.palette", section: "shortcuts", labelKey: "shortcuts.commandPalette", descriptionKey: "shortcuts.commandPaletteDescription", keywords: ["ctrl k", "command", "命令面板"] },
  { id: "shortcuts.search", section: "shortcuts", labelKey: "commands.searchChats", descriptionKey: "shortcuts.searchChatsDescription", keywords: ["find", "search", "搜索", "聊天记录"] },

  { id: "speech", section: "speech", labelKey: "speech.title", descriptionKey: "speech.description", keywords: ["voice", "dictation", "speech", "语音", "识别"] },
  { id: "speech.toggle", section: "speech", labelKey: "speech.toggle", descriptionKey: "speech.toggleDescription", keywords: ["enable", "microphone", "开启", "麦克风"] },
  { id: "speech.pack", section: "speech", labelKey: "speech.packTitle", descriptionKey: "speech.packDescription", keywords: ["onnx", "model", "download", "模型", "下载"] },
  { id: "speech.manual", section: "speech", labelKey: "speech.manualTitle", descriptionKey: "speech.manualDescription", keywords: ["onnx", "drag", "offline", "手动", "拖入", "导入"] },
  { id: "speech.location", section: "speech", labelKey: "speech.locationTitle", descriptionKey: "speech.locationDescription", keywords: ["folder", "storage", "路径", "文件夹"] },

  { id: "automations", section: "automations", labelKey: "automations.title", descriptionKey: "automations.description", keywords: ["schedule", "cron", "rrule", "定时", "计划"] },
  { id: "capabilities", section: "capabilities", labelKey: "capCenter.title", descriptionKey: "capCenter.desc", keywords: ["mcp", "global", "capabilities", "能力面板", "全局", "跨会话", "连接器", "知识库"] },
  { id: "automations.new", section: "automations", labelKey: "automations.new", descriptionKey: "automations.description", keywords: ["create", "repeat", "新建", "重复"] },
  { id: "automations.notifications", section: "automations", labelKey: "automations.notifications", descriptionKey: "automations.description", keywords: ["notify", "failed", "通知", "失败"] },

  { id: "models", section: "models", labelKey: "common.models", descriptionKey: "settings.modelsDescription", keywords: ["provider", "api key", "oauth", "模型", "登录", "密钥"] },
  { id: "permission.settings", section: "conversation", labelKey: "permission.settings.title", descriptionKey: "permission.settings.description", keywords: ["permission", "approval", "权限", "审批", "批准"] },
  { id: "models.fallback", section: "models", labelKey: "models.fallback.title", descriptionKey: "models.fallback.description", keywords: ["fallback", "回退", "备用模型"] },
  { id: "tools", section: "tools", labelKey: "projectTools.title", descriptionKey: "projectTools.description", keywords: ["tools", "project", "harmony", "工具", "项目", "鸿蒙"], requiresProject: true },
  { id: "extensions", section: "extensions", labelKey: "settings.extensions", descriptionKey: "settings.manageExtensionsDescription", keywords: ["extension", "tools", "扩展", "工具"], requiresProject: true },
  { id: "skills", section: "skills", labelKey: "common.skills", descriptionKey: "settings.skillsDescription", keywords: ["skill", "instruction", "技能", "说明"], requiresProject: true },
  { id: "plugins", section: "plugins", labelKey: "common.plugins", descriptionKey: "settings.pluginsDescription", keywords: ["plugin", "package", "marketplace", "插件", "包"], requiresProject: true },
  { id: "mcp", section: "mcp", labelKey: "nativeMcp.title", descriptionKey: "nativeMcp.description", keywords: ["mcp", "stdio", "http", "server", "原生", "服务器"] },

  { id: "appearance", section: "appearance", labelKey: "appearance.title", descriptionKey: "appearance.description", keywords: ["ui", "style", "界面", "外观"] },
  { id: "appearance.theme", section: "appearance", labelKey: "appearance.theme", descriptionKey: "appearance.themeHint", keywords: ["light", "dark", "亮色", "深色", "主题"] },
  { id: "appearance.looks", section: "appearance", labelKey: "appearance.looks", descriptionKey: "appearance.looksHint", keywords: ["style", "preset", "风格", "配色"] },
  {
    id: "appearance.characters", section: "appearance",
    labelKey: "appearance.characters.title", descriptionKey: "appearance.characters.hint",
    keywords: [
      "角色主题", "动漫壁纸", "character themes",
      ...CHARACTER_THEME_GROUPS.flatMap(({ zh, en }) => [zh, en]),
      ...CHARACTER_THEMES.flatMap(({ nameZh, nameEn }) => [nameZh, nameEn]),
    ],
  },
  { id: "appearance.font", section: "appearance", labelKey: "appearance.font.title", descriptionKey: "appearance.font.hint", keywords: ["size", "code", "diff", "family", "weight", "bold", "字体", "字号", "代码字号", "代码字体", "粗细", "加粗"] },
  { id: "appearance.background", section: "appearance", labelKey: "background.title", descriptionKey: "settings.appearanceDescription", keywords: ["wallpaper", "image", "背景", "图片", "动态背景", "/Theme", "Three.js", "我的主题", "生成主题", "动态主题", "generated themes"] },
  { id: "appearance.transparency", section: "appearance", labelKey: "appearance.transparency.title", descriptionKey: "appearance.transparency.hint", keywords: ["transparency", "opacity", "glass", "透明", "毛玻璃", "输入框", "搜索框", "浮层"] },
  { id: "language", section: "appearance", labelKey: "common.language", descriptionKey: "settings.languageDescription", keywords: ["locale", "english", "chinese", "语言", "中文", "英文"] },

  { id: "companion", section: "companion", labelKey: "companion.settingsTitle", descriptionKey: "companion.settingsDescription", keywords: ["pet", "desktop pet", "宠物", "桌宠"] },
  { id: "companion.show", section: "companion", labelKey: "companion.showCompanion", descriptionKey: "companion.showCompanionDescription", keywords: ["show", "hide", "显示", "隐藏"] },
  { id: "companion.alwaysOnTop", section: "companion", labelKey: "companion.alwaysOnTop", descriptionKey: "companion.alwaysOnTopDescription", keywords: ["topmost", "置顶"] },
  { id: "companion.appearance", section: "companion", labelKey: "companion.petAppearance", descriptionKey: "companion.petAppearanceDescription", keywords: ["sprite", "avatar", "精灵图", "外观"] },
  { id: "companion.desktop", section: "companion", labelKey: "companion.desktopMode", descriptionKey: "companion.desktopModeDescription", keywords: ["window", "transparent", "独立窗口", "桌面"] },
  { id: "companion.idle", section: "companion", labelKey: "companion.idleTricks", descriptionKey: "companion.idleTricksDescription", keywords: ["hover", "idle", "悬浮", "挂机", "闲聊"] },
  { id: "companion.model", section: "companion", labelKey: "companion.model.title", descriptionKey: "companion.model.description", keywords: ["interaction", "model", "互动", "模型"] },

  { id: "usage", section: "usage", labelKey: "usage.title", descriptionKey: "usage.description", keywords: ["token", "statistics", "usage", "monthly", "daily", "dashboard", "用量", "统计", "月度", "每日", "看板"] },
  { id: "trash", section: "archived", labelKey: "trash.title", descriptionKey: "trash.description", keywords: ["deleted", "restore", "回收站", "删除", "恢复"] },
  { id: "archived", section: "archived", labelKey: "settings.page.history", descriptionKey: "settings.page.historyDescription", keywords: ["history", "restore", "archive", "归档", "恢复"] },
];

export function filterSettingsSearchItems(
  query: string,
  translate: (key: string) => string,
  options: { hasProject?: boolean; hasDesktop?: boolean; limit?: number } = {},
): SettingsSearchItem[] {
  const available = SETTINGS_SEARCH_ITEMS.filter((item) => (!item.requiresProject || options.hasProject)
    && (!item.requiresDesktop || options.hasDesktop));
  const normalized = query.trim();
  if (!normalized) {
    const pageKeys = new Set(SETTINGS_GROUPS.flatMap((group) => group.pages.map((page) => page.key)));
    return available.filter((item) => item.id === item.section && pageKeys.has(item.section)).slice(0, options.limit ?? 6);
  }
  const indexed = available.map((item, index) => ({
    path: [translate(item.labelKey), item.descriptionKey ? translate(item.descriptionKey) : "", ...(item.keywords ?? [])].join(" "),
    isDir: false,
    index,
  }));
  return filterFileEntries(indexed, normalized, options.limit ?? 12)
    .map((match) => available[(match as typeof indexed[number]).index]);
}
