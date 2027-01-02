"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { sendAgentCommand } from "@/lib/agent-client";
import { nativeMcpConnectionIssue, type NativeMcpCommandIssue, type NativeMcpSignIn } from "@/lib/native-mcp/connection-controls";
import { useI18n } from "@/hooks/useI18n";
import styles from "./PluginsConfig.module.css";
import { SettingsDisclosure, SettingsPage, SettingsRow, SettingsSection, SettingsSegmented, SettingsSwitch } from "./settings/SettingsPrimitives";
import controls from "./settings/SettingsPrimitives.module.css";

interface Server {
  name: string; source: string; scope: "global" | "project" | "extension"; override?: string; globalSettings?: { enabled: boolean; exposure: string };
  enabled?: boolean; liveEndpoint?: string; configurationCurrent?: boolean; connectionAuthorized?: boolean; approvalRequired?: boolean; transport: string; endpoint: string; exposure: string; state: string;
  tools: Array<{ name: string; exposure: string }>; resources: boolean;
  signIn?: NativeMcpSignIn;
  commandIssue?: NativeMcpCommandIssue;
}
interface State {
  enabled: boolean; projectTrusted: boolean; owner: string; live: boolean; running?: boolean;
  reloadRequired: boolean; servers: Server[]; diagnostics: string[];
  paths?: { global: string; preferences: string; project?: string };
}
const exposures = ["direct", "deferred", "codemode", "hidden"];

export function NativeMcpConfig({ cwd, sessionId, onReloaded, onOpenProjectTools }: { cwd: string; sessionId: string | null; onReloaded?: () => void; onOpenProjectTools?: (server: { name: string; toolNames: string[] }) => void }) {
  const { t, locale } = useI18n();
  const zh = locale === "zh-CN";
  const [data, setData] = useState<State | null>(null), [error, setError] = useState<string | null>(null);
  const [editScopes, setEditScopes] = useState<Record<string, "global" | "project">>({});
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState(""), [scope, setScope] = useState<"global" | "project">("global"), [definition, setDefinition] = useState("");
  const [transport, setTransport] = useState<"stdio" | "http">("stdio");
  const [commandInput, setCommandInput] = useState("");
  const [argsInput, setArgsInput] = useState("");
  const [envInput, setEnvInput] = useState("");
  const [urlInput, setUrlInput] = useState("");
  const [useRawJson, setUseRawJson] = useState(false);
  const sequence = useRef(0), busyRef = useRef(false), mounted = useRef(false), lifetime = useRef(0);
  const load = useCallback(async (signal?: AbortSignal) => {
    const id = ++sequence.current;
    try {
      const params = new URLSearchParams({ cwd, ...(sessionId ? { sessionId } : {}) });
      const response = await fetch(`/api/mcp?${params}`, { signal });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? `HTTP ${response.status}`);
      if (mounted.current && sequence.current === id) { setData(result); setError(null); }
    } catch (error) { if (!signal?.aborted && mounted.current && sequence.current === id) setError(error instanceof Error ? error.message : "MCP status unavailable"); }
  }, [cwd, sessionId]);
  const invalidate = useCallback(() => { mounted.current = false; ++lifetime.current; ++sequence.current; }, []);
  useEffect(() => {
    mounted.current = true; ++lifetime.current; busyRef.current = false; setBusy(false); setData(null); setEditScopes({});
    const controller = new AbortController();
    void load(controller.signal);
    const interval = sessionId ? setInterval(() => { if (!busyRef.current) void load(controller.signal); }, 3000) : undefined;
    return () => { invalidate(); controller.abort(); if (interval) clearInterval(interval); };
  }, [load, sessionId, invalidate]);
  const mutate = async (operation: Record<string, unknown>) => {
    if (busyRef.current) return false;
    const generation = lifetime.current;
    const id = ++sequence.current; busyRef.current = true; setBusy(true); setError(null);
    try {
      const response = await fetch("/api/mcp", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ cwd, sessionId, ...operation }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? `HTTP ${response.status}`);
      if (mounted.current && sequence.current === id) { setData(result); return true; } return false;
    } catch (error) { if (mounted.current && sequence.current === id) setError(error instanceof Error ? error.message : "MCP configuration failed"); return false; }
    finally { if (mounted.current && lifetime.current === generation) { busyRef.current = false; setBusy(false); } }
  };
  const command = async (message: string) => {
    if (!sessionId || busyRef.current) return;
    const generation = lifetime.current, id = ++sequence.current;
    busyRef.current = true; setBusy(true); setError(null);
    try { await sendAgentCommand(sessionId, { type: "prompt", message }); if (mounted.current && lifetime.current === generation && sequence.current === id) await load(); }
    catch (error) { if (mounted.current && lifetime.current === generation) setError(error instanceof Error ? error.message : "MCP command failed"); }
    finally { if (mounted.current && lifetime.current === generation) { busyRef.current = false; setBusy(false); } }
  };
  const reload = async () => {
    if (!sessionId || busyRef.current) return;
    const generation = lifetime.current, id = ++sequence.current;
    busyRef.current = true; setBusy(true); setError(null);
    try { await sendAgentCommand(sessionId, { type: "reload" }); if (mounted.current && lifetime.current === generation && sequence.current === id) { await load(); if (mounted.current && lifetime.current === generation) onReloaded?.(); } }
    catch (error) { if (mounted.current && lifetime.current === generation) setError(error instanceof Error ? error.message : "Session reload failed"); }
    finally { if (mounted.current && lifetime.current === generation) { busyRef.current = false; setBusy(false); } }
  };
  const notLoaded = data?.live && data.enabled && data.owner !== "native";
  const canReload = sessionId && data?.live && (data.reloadRequired || notLoaded || data.servers.some(server =>
    server.configurationCurrent === false || server.state === "closed"
    || (data.enabled && server.enabled !== false && server.scope !== "extension" && server.connectionAuthorized === false)));
  return (
    <div className={styles.nativePanel} data-native-mcp-settings>
      <SettingsPage title={t("nativeMcp.title")} description={zh ? "连接外部工具或服务，让 AI 直接调用它们。" : "Connect external tools and services for the AI to use."} actions={data && (
        <button type="button" className={controls.button} disabled={busy} onClick={() => { if (!busyRef.current) void load(); }}>
          {t("nativeMcp.refresh")}
        </button>
      )}>
        {error && <p className={controls.statusError} role="alert">{error}</p>}
        {!data ? <p className={styles.nativeHint}>{t("i18n.loading")}</p> : <>
          <SettingsSection title={zh ? "常规" : "General"}>
            <SettingsRow title={zh ? "启用 MCP" : "Enable MCP"} description={zh ? "开启后，已启用的 MCP 服务器会提供额外工具给 AI 调用。" : "Allow enabled MCP servers to provide extra tools."}>
              <SettingsSwitch checked={data.enabled} label={t("nativeMcp.enable")} disabled={busy}
                onToggle={() => { void mutate({ action: "integration", enabled: !data.enabled }); }} />
            </SettingsRow>
            {!data.live && <p className={styles.nativeHint}>{t("nativeMcp.noLiveSession")}</p>}
            <p className={styles.nativeHint}>{t("nativeMcp.permissions")}</p>
            {canReload && <SettingsRow title={t("nativeMcp.reloadHint")}
              description={data.running ? t("nativeMcp.block.running") : notLoaded ? t("nativeMcp.replacementHint") : undefined}>
              <button type="button" className={controls.button} disabled={busy || data.running} onClick={() => { void reload(); }}>{t("i18n.reloadSession")}</button>
            </SettingsRow>}
            {data.paths && <SettingsDisclosure summary={t("nativeMcp.configFiles")}>
              <div className={styles.nativeServerDetails}>
                <p>{t("nativeMcp.owner", { owner: t(data.owner === "native" ? "nativeMcp.native" : data.owner === "replacement" ? "nativeMcp.replacement" : "nativeMcp.notStarted") })}</p>
                <p>{t("nativeMcp.global")} · <code>{data.paths.global}</code></p>
                {data.paths.project && <p>{t("nativeMcp.project")} · <code>{data.paths.project}</code></p>}
                <p>{t("nativeMcp.connectionsSection")} · <code>{data.paths.preferences}</code></p>
              </div>
            </SettingsDisclosure>}
          </SettingsSection>

          <SettingsSection title={t("nativeMcp.serversSection")}>
            <div className={styles.nativeServerList}>
              {data.servers.length === 0 ? <p>{t("nativeMcp.empty")}</p> : data.servers.map(server => {
                const editScope = server.scope === "global" ? editScopes[server.name] ?? (server.override ? "project" : "global") : "project";
                const editing = editScope === "global" ? server.globalSettings ?? server : server;
                const exposedToolCount = server.tools.filter(tool => tool.exposure !== "hidden").length;
                const approvalRequired = server.approvalRequired ?? server.state === "approval-required";
                const issue = nativeMcpConnectionIssue(data, server, !!sessionId, busy);
                const blocked = issue && t("nativeMcp.block." + issue);
                const showLogin = server.transport === "http" && (server.signIn === "oauth"
                  || (server.signIn === "discover" && server.state === "needs-auth"));
                return (
                  <SettingsDisclosure key={server.scope + ":" + server.name} defaultOpen summary={server.name} meta={
                    <span className={styles.nativeMeta}>
                      <span>{server.transport}</span>
                      <span className={styles.statusBadge}>{t(server.state === "needs-auth" && !showLogin ? "nativeMcp.checkCredentials" : "nativeMcp.state." + server.state)}</span>
                      <span className={controls.rowBadge}>{t("nativeMcp.liveTools", { count: exposedToolCount })}</span>
                    </span>
                  }>
                    <div className={styles.nativeServerDetails}>
                      <p>{server.endpoint}</p>
                      {server.configurationCurrent === false && <p>{t("nativeMcp.pendingConfiguration")} {server.liveEndpoint ? t("nativeMcp.liveEndpoint", { endpoint: server.liveEndpoint }) : ""}</p>}
                      <p>{t("nativeMcp.source", { source: server.source })}</p>
                      {server.override && <p>{t("nativeMcp.override", { path: server.override })}</p>}
                      <p>{t("nativeMcp.effective", {
                        enabled: t(server.enabled !== false ? "nativeMcp.on" : "nativeMcp.off"),
                        exposure: t("nativeMcp.exposure." + server.exposure),
                        scope: t(server.scope === "extension" ? "nativeMcp.extension" : server.override || server.scope === "project" ? "nativeMcp.project" : "nativeMcp.global"),
                      })}</p>
                    </div>
                    {server.scope === "extension" ? <div className={styles.nativeActions}>
                      <button type="button" className={controls.button} disabled={busy || !sessionId}
                        onClick={() => { void mutate({ action: "approve-registered", name: server.name, enabled: approvalRequired }); }}>
                        {t(approvalRequired ? "nativeMcp.approve" : "nativeMcp.revoke")}
                      </button>
                    </div> : <>
                      {server.scope === "global" ? <SettingsRow title={t("nativeMcp.editScope")} description={t(editScope === "project" ? "nativeMcp.projectEditHint" : "nativeMcp.globalEditHint")}>
                        <SettingsSegmented
                          value={editScope} disabled={busy} ariaLabel={server.name + " " + t("nativeMcp.editScope")}
                          options={[
                            { value: "global", label: t("nativeMcp.allProjects") },
                            { value: "project", label: t("nativeMcp.onlyProject"), disabled: !data.projectTrusted },
                          ]}
                          onChange={value => setEditScopes(current => ({ ...current, [server.name]: value }))}
                        />
                        {server.override
                          ? <button type="button" className={controls.button} disabled={busy || !data.projectTrusted} onClick={() => { void mutate({ action: "server", scope: "project", name: server.name, restoreInheritance: true }); }}>{t("nativeMcp.restoreInheritance")}</button>
                          : <button type="button" className={controls.button} disabled={busy || !data.projectTrusted} onClick={() => { void mutate({ action: "server", scope: "project", name: server.name, enabled: server.enabled !== false, exposure: server.exposure }).then(ok => { if (ok) setEditScopes(current => ({ ...current, [server.name]: "project" })); }); }}>{t("nativeMcp.createOverride")}</button>}
                      </SettingsRow> : <p>{t("nativeMcp.fullProjectDefinition")}</p>}
                      <SettingsRow title={t("nativeMcp.serverEnabled")}>
                        <SettingsSwitch checked={editing.enabled !== false} label={server.name + " " + t("nativeMcp.serverEnabled")} disabled={busy}
                          onToggle={() => { void mutate({ action: "server", scope: editScope, name: server.name, enabled: editing.enabled === false }); }} />
                      </SettingsRow>
                      <SettingsRow title={t("nativeMcp.exposure")} description={t("nativeMcp.discoveryHint")}>
                        <SettingsSegmented
                          value={editing.exposure} disabled={busy} ariaLabel={server.name + " " + t("nativeMcp.exposure")}
                          options={exposures.map(exposure => ({ value: exposure, label: t("nativeMcp.exposure." + exposure) }))}
                          onChange={exposure => { void mutate({ action: "server", scope: editScope, name: server.name, exposure }); }}
                        />
                      </SettingsRow>
                    </>}
                    {server.tools.length ? <ul className={styles.toolList}>{server.tools.map(tool => <li key={tool.name}><code>{tool.name}</code> · {tool.exposure}</li>)}</ul> : null}
                    {server.resources && <p>{t("nativeMcp.resources")}</p>}
                    {server.signIn && server.signIn !== "oauth" && (server.signIn !== "discover" || showLogin)
                      ? <small className={styles.nativeHint}>{t("nativeMcp.signIn." + server.signIn)}</small> : null}
                    {blocked && <small className={styles.nativeHint} role="status">{blocked}</small>}
                    {server.commandIssue && <small className={styles.nativeHint} role="alert">{t("nativeMcp.command." + server.commandIssue)}</small>}
                    <div className={styles.nativeActions}>
                      <button type="button" className={controls.button} disabled={!!issue} title={blocked} onClick={() => { void command("/mcp reconnect " + server.name); }}>{t("nativeMcp.reconnect")}</button>
                      {showLogin && <button type="button" className={controls.button} disabled={!!issue} title={blocked} onClick={() => { void command("/mcp login " + server.name); }}>{t(server.signIn === "discover" ? "nativeMcp.discoverLogin" : "nativeMcp.login")}</button>}
                      {onOpenProjectTools && <button type="button" className={controls.button} onClick={() => onOpenProjectTools({ name: server.name, toolNames: server.tools.map(tool => tool.name) })}>{t("nativeMcp.openProjectTools")}</button>}
                    </div>
                  </SettingsDisclosure>
                );
              })}
            </div>
          </SettingsSection>
          {data.diagnostics.length ? <ul role="status">{data.diagnostics.map((diagnostic, index) => <li key={index}>{diagnostic}</li>)}</ul> : null}

          <form onSubmit={event => {
            event.preventDefault();
            let config: unknown;
            if (useRawJson) {
              try { config = JSON.parse(definition); } catch { setError(t("nativeMcp.invalidJson")); return; }
            } else if (transport === "http") {
              const url = urlInput.trim();
              if (!url) { setError(zh ? "请输入服务地址。" : "Please enter a server URL."); return; }
              config = { url, enabled: true };
            } else {
              const cmd = commandInput.trim();
              if (!cmd) { setError(zh ? "请输入启动命令。" : "Please enter a command."); return; }
              const args = argsInput.trim() ? argsInput.trim().split(/\s+/) : [];
              const env: Record<string, string> = {};
              for (const line of envInput.split(/\r?\n/)) {
                const trimmed = line.trim();
                if (!trimmed) continue;
                const idx = trimmed.indexOf("=");
                if (idx <= 0) { setError(zh ? "环境变量格式应为 KEY=VALUE，每行一个。" : "Env vars must be KEY=VALUE, one per line."); return; }
                env[trimmed.slice(0, idx).trim()] = trimmed.slice(idx + 1).trim();
              }
              config = { command: cmd, ...(args.length ? { args } : {}), ...(Object.keys(env).length ? { env } : {}), enabled: true };
            }
            void mutate({ action: "server", name: name.trim(), scope, config }).then(ok => {
              if (ok) {
                setName("");
                setCommandInput("");
                setArgsInput("");
                setEnvInput("");
                setUrlInput("");
                setDefinition("");
              }
            });
          }}>
            <SettingsSection title={zh ? "添加服务器" : "Add server"}>
              <SettingsRow title={zh ? "名称" : "Name"}>
                <input className={controls.input} aria-label={t("nativeMcp.name")} value={name} required maxLength={100} disabled={busy}
                  placeholder={zh ? "例如：filesystem" : "e.g. filesystem"}
                  onChange={event => setName(event.target.value)} />
              </SettingsRow>
              <SettingsRow title={zh ? "连接方式" : "Transport"}>
                <SettingsSegmented
                  ariaLabel={zh ? "连接方式" : "Transport"}
                  value={transport}
                  disabled={busy || useRawJson}
                  options={[
                    { value: "stdio", label: zh ? "本地命令" : "Command" },
                    { value: "http", label: zh ? "远程地址" : "URL" },
                  ]}
                  onChange={setTransport}
                />
              </SettingsRow>
              {!useRawJson && (transport === "stdio" ? <>
                <SettingsRow title={zh ? "命令" : "Command"} description={zh ? "如 npx、node、python 或可执行文件路径" : "e.g. npx, node, python"}>
                  <input className={controls.input} aria-label={zh ? "命令" : "Command"} value={commandInput} disabled={busy}
                    placeholder="npx"
                    onChange={event => setCommandInput(event.target.value)} />
                </SettingsRow>
                <SettingsRow title={zh ? "参数" : "Arguments"} description={zh ? "多个参数用空格分隔" : "Separate arguments with spaces"}>
                  <input className={controls.input} aria-label={zh ? "参数" : "Arguments"} value={argsInput} disabled={busy}
                    placeholder="-y @modelcontextprotocol/server-filesystem D:\notes"
                    onChange={event => setArgsInput(event.target.value)} />
                </SettingsRow>
                <SettingsDisclosure summary={zh ? "环境变量（可选）" : "Environment variables (optional)"}>
                  <label className={styles.nativeDefinition}>
                    <textarea className={controls.input} aria-label={zh ? "环境变量" : "Environment variables"} value={envInput} spellCheck={false} disabled={busy} rows={3}
                      onChange={event => setEnvInput(event.target.value)} placeholder={"API_KEY=your-key\nDEBUG=1"} />
                  </label>
                </SettingsDisclosure>
              </> : (
                <SettingsRow title={zh ? "服务地址" : "Server URL"}>
                  <input className={controls.input} type="url" aria-label={zh ? "服务地址" : "Server URL"} value={urlInput} disabled={busy}
                    placeholder="https://example.com/mcp"
                    onChange={event => setUrlInput(event.target.value)} />
                </SettingsRow>
              ))}
              <SettingsRow title={zh ? "适用范围" : "Scope"} description={!data.projectTrusted ? t("nativeMcp.projectTrust") : undefined}>
                <SettingsSegmented
                  ariaLabel={t("nativeMcp.scope")} value={scope} disabled={busy}
                  options={[{ value: "global", label: zh ? "所有项目" : "All projects" }, { value: "project", label: zh ? "仅当前项目" : "Current project", disabled: !data.projectTrusted }]}
                  onChange={setScope}
                />
              </SettingsRow>
              <SettingsDisclosure summary={zh ? "高级：直接编辑 JSON" : "Advanced: raw JSON"}>
                <SettingsRow title={zh ? "使用 JSON 配置提交" : "Submit raw JSON"}>
                  <SettingsSwitch checked={useRawJson} label={zh ? "使用 JSON 配置提交" : "Submit raw JSON"} disabled={busy} onToggle={() => setUseRawJson(v => !v)} />
                </SettingsRow>
                {useRawJson && (
                  <label className={styles.nativeDefinition}>
                    <textarea className={controls.input} aria-label={t("nativeMcp.definition")} value={definition} required={useRawJson} spellCheck={false} disabled={busy} rows={6}
                      onChange={event => setDefinition(event.target.value)} placeholder={'{"command":"node","args":["/path/to/server.mjs"],"enabled":true}'} />
                  </label>
                )}
              </SettingsDisclosure>
              <SettingsRow title={zh ? "密钥仅本地私有保存，不会在页面回显。" : "Secrets are stored privately on disk."}>
                <button type="submit" className={controls.buttonPrimary} disabled={busy || !name.trim() || (useRawJson ? !definition.trim() : transport === "http" ? !urlInput.trim() : !commandInput.trim())}>{t("i18n.save")}</button>
              </SettingsRow>
            </SettingsSection>
          </form>
        </>}
      </SettingsPage>
    </div>
  );
}
