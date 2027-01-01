import assert from "node:assert/strict";
import test from "node:test";
import { filterSettingsSearchItems, resolveSettingsPage, SETTINGS_GROUPS, SETTINGS_SEARCH_ITEMS } from "./settings-search.ts";

const zh = new Map([
  ["settings.autoLaunch", "开机时自动启动 Piora"],
  ["settings.autoLaunchDescription", "登录这台电脑后自动启动 Piora。"],
  ["speech.packTitle", "语音识别包"],
  ["speech.packDescription", "包含多语言模型。"],
  ["common.plugins", "插件"],
  ["settings.pluginsDescription", "安装与管理包插件"],
  ["common.language", "语言"],
  ["networkProxy.title", "网络代理"],
  ["modelRetry.title", "模型请求超时与重试"],
  ["modelCompaction.title", "上下文自动压缩"],
  ["archive.title", "已归档会话"],
  ["laboratory.turnFlow", "工作流画布"],
]);
const translate = (key) => zh.get(key) ?? key;

test("character themes can be found by their group and artwork names in both languages", () => {
  for (const query of ["出画", "Chuhua", "指间日蚀", "Last Train of Paper Swallows", "春山出画"]) {
    assert.equal(filterSettingsSearchItems(query, translate)[0]?.id, "appearance.characters", query);
  }
});

test("the wallpaper library is discoverable with the slash command and common terms", () => {
  for (const query of ["/Theme", "Three.js", "生成主题", "动态主题", "generated themes"]) {
    assert.equal(filterSettingsSearchItems(query, translate)[0]?.id, "appearance.background", query);
  }
});

test("settings search catalog has stable unique ids and searchable leaf settings", () => {
  assert.equal(filterSettingsSearchItems("SFTP", translate)[0]?.id, "laboratory.sshWorkbench");
  assert.equal(filterSettingsSearchItems("小窗", translate, { hasDesktop: false })[0]?.id, "laboratory.browserPreview");
  assert.equal(new Set(SETTINGS_SEARCH_ITEMS.map((item) => item.id)).size, SETTINGS_SEARCH_ITEMS.length);
  assert.equal(filterSettingsSearchItems("开机", translate, { hasProject: true, hasDesktop: true })[0]?.id, "general.autoLaunch");
  assert.ok(filterSettingsSearchItems("onnx", translate, { hasProject: true }).some((item) => item.section === "speech"));
  assert.ok(filterSettingsSearchItems("语音", translate).some((item) => item.id === "shortcuts.voice"));
  assert.ok(filterSettingsSearchItems("鸿蒙 截图 快捷键", translate).some((item) => item.id === "shortcuts.deviceScreenshot"));
  assert.equal(SETTINGS_SEARCH_ITEMS.some((item) => item.id === "general.browser"), false);
  assert.equal(SETTINGS_SEARCH_ITEMS.some((item) => item.id === "conversation.compactProcess"), false);
  assert.equal(SETTINGS_SEARCH_ITEMS.some((item) => item.id === "conversation.steerShortcut"), false);
  assert.equal(SETTINGS_SEARCH_ITEMS.some((item) => item.id === "general.portability"), false);
  assert.ok(filterSettingsSearchItems("自动登录", translate, { hasDesktop: true }).some(item => item.id === "data.websiteAccounts"));
  assert.equal(filterSettingsSearchItems("自动登录", translate, { hasDesktop: false }).some(item => item.id === "data.websiteAccounts"), false);
  for (const query of ["backup", "备份", "导入", "导出", "凭据库"]) {
    assert.ok(filterSettingsSearchItems(query, translate, { hasDesktop: true }).some((item) => item.id === "data.credentialVault"), `${query} finds the credential manager`);
  }
  assert.ok(filterSettingsSearchItems("http", translate, { hasDesktop: true }).some(item => item.id === "data.credentialWhitelist"));
  assert.ok(filterSettingsSearchItems("sso", translate, { hasDesktop: true }).some(item => item.id === "data.credentialSso"));
  assert.equal(filterSettingsSearchItems("组织使用统计", translate, { hasDesktop: true }).some((item) => item.section === "data"), false);
  assert.ok(filterSettingsSearchItems("换行 快捷键", translate).some((item) => item.id === "conversation.newlineShortcut" && item.section === "shortcuts"));
});

test("browser search excludes controls only available in the desktop app", () => {
  assert.equal(filterSettingsSearchItems("开机", translate, { hasDesktop: false }).some((item) => item.id === "general.autoLaunch"), false);
  for (const item of SETTINGS_SEARCH_ITEMS.filter((item) => item.requiresDesktop)) {
    assert.equal(filterSettingsSearchItems(item.labelKey, (key) => key, { hasDesktop: false, limit: 100 }).some((result) => result.id === item.id), false);
  }
});

test("project-only settings are omitted until a project is available", () => {
  assert.equal(filterSettingsSearchItems("插件", translate, { hasProject: false }).some((item) => item.id === "plugins"), false);
  assert.equal(filterSettingsSearchItems("插件", translate, { hasProject: true })[0]?.id, "plugins");
});

test("empty unified search shows only section shortcuts", () => {
  const results = filterSettingsSearchItems("", translate, { hasProject: true, limit: 20 });
  assert.ok(results.length > 0);
  assert.ok(results.every((item) => item.id === item.section));
});

test("four settings groups expose every page directly", () => {
  assert.deepEqual(SETTINGS_GROUPS.map((group) => group.pages.length), [5, 6, 5, 6]);
  assert.equal(resolveSettingsPage("capabilities"), undefined);
  assert.equal(filterSettingsSearchItems("能力面板", translate)[0]?.section, "capabilities");
  assert.equal(resolveSettingsPage("browser").key, "browser");
  assert.equal(SETTINGS_SEARCH_ITEMS.find(item => item.id === "browser.downloads").requiresDesktop, true);
  assert.equal(resolveSettingsPage("desktopExtensions").key, "desktopExtensions");
  assert.equal(filterSettingsSearchItems("dsh-pet", translate, { hasProject: false })[0]?.section, "desktopExtensions");
  assert.equal(resolveSettingsPage("plugins").key, "plugins");
  assert.equal(resolveSettingsPage("mcp").key, "mcp");
  assert.equal(resolveSettingsPage("tools").key, "tools");
  assert.equal(resolveSettingsPage("trash").key, "archived");
  assert.equal(resolveSettingsPage("modelRuntime").key, "models");
  assert.equal(resolveSettingsPage("prompts").key, "prompts");
  assert.equal(resolveSettingsPage("harmony"), undefined);
  assert.equal(resolveSettingsPage("remote"), undefined);
  assert.equal(SETTINGS_SEARCH_ITEMS.some(item => item.section === "remote"), false);
  assert.equal(filterSettingsSearchItems("远程 令牌", translate, { hasDesktop: true }).length, 0);
  assert.equal(SETTINGS_SEARCH_ITEMS.some(item => item.section === "harmony"), false);
  assert.equal(SETTINGS_GROUPS.flatMap(group => group.pages).some(page => ["trash", "modelRuntime", "harmony"].includes(page.key)), false);
  assert.equal(SETTINGS_GROUPS.flatMap((group) => group.pages).some((page) => page.key === "language"), false);
});

test("settings navigation keeps the reviewed outline glyph for every destination", () => {
  const icons = Object.fromEntries(SETTINGS_GROUPS.flatMap(({ pages }) => pages.map(({ key, icon }) => [key, icon])));
  assert.deepEqual(icons, {
    general: "setting", appearance: "desktop", conversation: "chat-bubble", prompts: "layers", shortcuts: "keyboard",
    models: "settings-cube", shell: "terminal-prompt", browser: "earth", network: "branch-network", automations: "settings-calendar", speech: "microphone",
    tools: "folder", extensions: "settings-puzzle", plugins: "plug", mcp: "branch-network", skills: "zap",
    companion: "settings-paw", desktopExtensions: "desktop", usage: "settings-usage", archived: "history", data: "database", laboratory: "flask",
  });
});

test("laboratory and Plan/Goal are discoverable without project or desktop requirements", () => {
  assert.equal(resolveSettingsPage("laboratory").key, "laboratory");
  for (const query of ["Plan", "Goal", "计划", "目标"]) {
    assert.ok(filterSettingsSearchItems(query, translate).some(item => item.id === "laboratory.planGoal"));
  }
  assert.ok(filterSettingsSearchItems("实验室", translate).some(item => item.section === "laboratory"));
  for (const query of ["设计转鸿蒙", "design to harmony"]) {
    assert.equal(filterSettingsSearchItems(query, translate).find(item => item.id === "laboratory.designToHarmony")?.section, "laboratory");
  }
});

test("workflow canvas searches target its Laboratory switch", () => {
  for (const query of ["工作流", "流程图", "工作流画布", "workflow canvas", "execution graph"]) {
    assert.equal(filterSettingsSearchItems(query, translate).find(item => item.id === "laboratory.turnFlow")?.section, "laboratory", query);
  }
});

test("search targets follow settings moved into purpose-specific pages", () => {
  const find = (query) => filterSettingsSearchItems(query, translate, { hasProject: true, hasDesktop: true, limit: 100 });
  for (const query of ["排队", "引导", "打断发送", "终止并发送", "interrupt", "stop & send"]) {
    assert.equal(find(query).find((item) => item.id === "conversation.runningSendMode")?.section, "conversation", query);
  }
  for (const query of ["打断时保留后台任务", "保留后台", "后台任务", "keep background tasks"]) {
    assert.equal(find(query).find((item) => item.id === "conversation.interruptPreserveBackground")?.section, "conversation", query);
  }
  assert.equal(find("语言").find((item) => item.id === "language")?.section, "appearance");
  assert.equal(find("代理").find((item) => item.id === "general.proxy")?.section, "network");
  assert.equal(find("模型请求超时").find((item) => item.id === "general.modelRetry")?.section, "models");
  assert.equal(find("压缩阈值").find((item) => item.id === "models.compaction")?.section, "models");
  assert.equal(find("回退").find((item) => item.id === "models.fallback")?.section, "models");
  assert.equal(find("提示词 优化").find((item) => item.id === "conversation.promptOptimizer")?.section, "prompts");
  assert.equal(find("扩展 说明").find((item) => item.id === "conversation.runtimePrompt")?.section, "prompts");
  assert.equal(find("对齐").find((item) => item.id === "conversation.runtimePrompt")?.section, "prompts");
  assert.equal(find("插件").find((item) => item.id === "plugins")?.section, "plugins");
  assert.equal(find("归档").find((item) => item.id === "archived")?.section, "archived");
});


test("capability bundles have no menu, search result or deep-link target", () => {
  assert.equal(SETTINGS_GROUPS.flatMap(group => group.pages).some(page => page.key === "capabilityBundles"), false);
  assert.equal(SETTINGS_SEARCH_ITEMS.some(item => item.section === "capabilityBundles"), false);
  assert.equal(filterSettingsSearchItems("能力包", translate, { hasProject: true }).some(item => item.section === "capabilityBundles"), false);
  assert.equal(resolveSettingsPage("capabilityBundles"), undefined);
});
