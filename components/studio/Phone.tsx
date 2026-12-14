"use client";
import { Summary } from "./recent/Scope";
import { useEffect, useMemo, useRef, useState } from "react";
import qrcode from "qrcode-generator";
import type { PhoneState, SharedApp } from "@/lib/studio/phone/types";
import { AliIcon } from "../AliIcon";
import { post } from "./client";
import { useRequest, useStudio } from "./state";
import { engine, stamp } from "./labels";
import { uses } from "./Forms";
import { Button, Choice, CopyButton, Empty, Glyph, Heading, Loading, Notice, Problem, Switcher, Title, s } from "./UI";
import p from "./phone.module.css";

function QR({ url, label }: { url: string; label: string }) {
  const { size, d } = useMemo(() => {
    const code = qrcode(0,"M");
    code.addData(url);
    code.make();
    const n = code.getModuleCount();
    let d = "";
    for (let y=0; y<n; y++) for (let x=0; x<n; x++) {
      if (code.isDark(y,x)) d += "M" + (x+4) + " " + (y+4) + "h1v1h-1Z";
    }
    return { size: n+8, d };
  }, [url]);
  return <svg className={p.qr} role="img" aria-label={label} viewBox={"0 0 " + size + " " + size} shapeRendering="crispEdges">
    <rect width={size} height={size} fill="white" />
    <path d={d} fill="black" />
  </svg>;
}

function usePhone() {
  const { refresh: refreshState } = useStudio();
  const [link, set] = useState<PhoneState>();
  const [error, fail] = useState("");
  const request = useRequest();
  const tick = useRef(0);
  const [refresh, update] = useState(0);
  const previous = useRef<PhoneState["state"] | undefined>(undefined);
  useEffect(() => {
    if (!link || previous.current === link.state) return;
    previous.current = link.state;
    refreshState();
  },[link,refreshState]);
  useEffect(() => {
    const controller = new AbortController();
    let timer = 0;
    async function check() {
      if (document.hidden || controller.signal.aborted) return;
      const key = ++tick.current;
      try {
        const value = await post<PhoneState>("phone.status", {}, controller.signal);
        if (key === tick.current && !controller.signal.aborted) { set(value); fail(""); }
      } catch (err) {
        if (!controller.signal.aborted && key === tick.current) fail(err instanceof Error ? err.message : String(err));
      } finally {
        if (!controller.signal.aborted && key === tick.current) timer = window.setTimeout(check, link?.state === "off" ? 10000 : 1600);
      }
    }
    const visible = () => { window.clearTimeout(timer); void check(); };
    document.addEventListener("visibilitychange",visible);
    // React can mount and immediately release a new pane in development. Do not
    // start a POST until the pane stays mounted beyond the current turn.
    timer = window.setTimeout(check,0);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [refresh,link?.state]);
  const act = (action: string, args?: object, onSuccess?: () => void) => {
    ++tick.current;
    void request.execute(signal => post<PhoneState>("phone." + action,args,signal),
      next => { ++tick.current; set(next); fail(""); onSuccess?.(); }, false).finally(() => update(r => r+1));
  };
  return { link, act, busy: request.busy, error: request.error || error, refresh: () => update(r => r+1) };
}

function Connect() {
  const { c, state, lang, go } = useStudio();
  const { link, act, busy, error, refresh } = usePhone();
  const [grants, grant] = useState<SharedApp[]>([]);
  const [host, choose] = useState("127.0.0.1");
  const [section, chooseSection] = useState<"tasks"|"agenda">("tasks");
  const [complete, allowComplete] = useState(false);
  const [control, setControl] = useState(false);
  const [launch, setLaunch] = useState(false);
  const [tools, setTools] = useState(false);
  const [pickerError, setPickerError] = useState("");
  const active = link && link.state !== "off";
  const apps = state.apps.filter(a => !a.archived);
  const shared = active ? link.apps ?? [] : grants;
  const agenda = active ? !!link.agenda : section==="agenda";
  const available = agenda ? apps.filter(app=>app.agenda) : apps;
  const resolved = available.filter(a => shared.some(item => item.id === a.id && item.revision === a.revision &&
    (!agenda || item.agendaRevision===a.agendaRevision)));
  const missingFields = resolved.some(({agenda:a})=>!a?.title || !a.status || !a.done || a.status===a.title);
  const entryRules = state.rules.filter(rule=>rule.enabled && rule.trigger.kind==="entries")
    .filter(({trigger})=>trigger.kind==="entries" && resolved.some(a=>a.id===trigger.appId));
  const canComplete = !missingFields && !!resolved.length && !entryRules.length;
  function resetSelection() {
    grant([]); setTools(false); setLaunch(false); setControl(false); allowComplete(false);
  }
  const changed = resolved.length !== shared.length;
  const needsTools = !agenda && (control || launch) && resolved.some(a => uses(a.spec,"agent"));
  if (!link) return error ? <Problem error={error} retry={refresh} /> : <Loading />;
  if (!active && !apps.length) return <Empty icon="mobile" title={c("先创建一个可以在手机上使用的应用", "Create an app to use on your phone")}
    action={<Button variant="primary" icon="plus" onClick={() => go({ view: "new" })}>{c("新建应用", "New app")}</Button>}>
    {c("例如「每日复盘」，用手机填写进展，在电脑上看完整记录。", "Try Daily review. Enter progress on your phone and check the log on your computer.")}
  </Empty>;
  const usb = active ? !link.fingerprint : host === "127.0.0.1";
  const permission = link.agenda ? link.agenda==="complete" ?
    c("仅日程 · 查看、勾选和撤销最近一次勾选","Agenda only · View, complete and undo last check-off") :
    c("仅日程 · 只读","Agenda only · Read only") : [
    c("查看任务状态和结果摘要", "View task status and result excerpts"),
    link.control && c("答复、暂停、继续和停止", "Reply, pause, resume and stop"),
    link.launch && c("发起新任务", "Start new tasks"),
    link.tools && c("可继续调用电脑上的智能体", "Continue agents on this computer"),
  ].filter(Boolean).join(" · ");
  return <div className={s.stack}>
    <Problem error={pickerError || error} retry={() => { setPickerError(""); refresh(); }} />
    {changed && <Notice warning>{c("所选应用已变更，请重新选择并配对。", "The app selection changed. Select again and reconnect.")}
      {!active && <Button small onClick={resetSelection}>{c("重新选择", "Reset selection")}</Button>}
    </Notice>}
    {!active && <Switcher label={c("共享内容","Share")} value={section} disabled={busy}
      items={[["tasks",c("应用任务","App tasks")],["agenda",c("仅日程","Agenda only")]]}
      onChange={value=>{ if (value!==section) { resetSelection(); chooseSection(value); }}}/>}
    {active ? <div className={s.split} data-phone-state={link.state}>
      <div className={s.box + " " + s.stack}>
        {link.state === "pairing" && <>
          <Heading>{usb ? c("用 USB 连接 Android", "Connect Android over USB") : c("手机扫码打开", "Scan on your phone")}</Heading>
          {usb ? <>
            {link.forwarded ? <Notice>{c("手机页面已打开。若手机未自动跳转，可在浏览器中输入右侧本机地址。", "USB link ready. If the page did not open automatically, enter the local address in your phone browser.")}</Notice> : link.usb ? <>
              <p className={s.hint}>{c("用数据线连接一部已授权 USB 调试的 Android 手机，点击下方按钮打开浏览器。", "Connect one Android device authorized for USB debugging. Open the link in its browser.")}</p>
              <div><Button variant="primary" icon="mobile" data-usb-open="" disabled={busy} onClick={() => act("usb")}>{c("在手机上打开", "Open on phone")}</Button></div>
            </> : <Notice>{c("未找到 Android SDK。可配置 ANDROID_HOME 或 PIORA_STUDIO_ADB 后重启，也可以改用局域网。", "Android SDK unavailable. Configure ANDROID_HOME or PIORA_STUDIO_ADB and restart, or use a local network.")}</Notice>}
            {!link.forwarded && window.piDesktop?.studio && <div>
              <Button small icon="folder-open" data-usb-pick="" disabled={busy} onClick={async () => {
                setPickerError("");
                try {
                  const selection = await window.piDesktop?.studio?.selectAndroid();
                  if (selection) act("usb",{ selection });
                } catch { setPickerError(c("请选择可信 Android SDK 的 platform-tools 目录下的 adb。", "Select adb in a trusted Android SDK platform-tools directory.")); }
              }}>{c("选择本机 adb 并打开", "Choose adb and connect")}</Button>
            </div>}
          </> : link.url && <QR url={link.url} label={c("手机连接二维码", "Phone link QR code")} />}
          <div className={s.short}>
            <span className={s.hint}>{c("打开页面后输入 8 位配对码", "Enter this 8-digit code on your phone")}</span>
            <div className={p.digits} data-phone-pin="">{link.code}</div>
          </div>
          {!!link.fingerprint && <Notice warning>{c("这是本机临时证书。请在可信网络上核对证书指纹，无法核对时使用 USB。", "This is a temporary local certificate. Check its fingerprint on a trusted network or use USB.")}</Notice>}
        </>}
        {link.state === "pending" && <>
          <Heading>{c("两端显示的数字一致吗？", "Do both screens match?")}</Heading>
          <div className={p.digits} data-phone-challenge="">{link.challenge}</div>
          <p className={s.hint}>{c("只在自己手机上看到了完全相同的 6 位数字时，才允许访问。", "Approve only if these six digits match the ones shown on your phone.")}</p>
          <Button variant="primary" disabled={busy || changed} icon="check" data-approve-phone="" onClick={() => act("approve", { challenge: link.challenge })}>
            {c("数字一致，允许访问", "Codes match, allow access")}
          </Button>
        </>}
        {link.state === "active" && <>
          <div className={s.line}>
            <span className={p.connected}><AliIcon name="check-circle" size={24} /></span>
            <h2>{c("已授权手机", "Phone authorized")}</h2>
          </div>
          <p className={s.hint}>{c("保持 Piora 开启。关闭这个页面不会断开连接，退出桌面端或到期会自动断开。", "Keep Piora running. Closing this panel keeps the link open. It ends on desktop exit or expiry.")}</p>
        </>}
        <div className={s.hint}>{c("有效期至", "Expires")} · {link.expires && stamp(link.expires, lang)}</div>
        <div className={s.row}>
          <Button disabled={busy} variant="danger" icon="power" data-revoke-phone="" onClick={() => act("stop")}>
            {link.state === "active" ? c("立即断开", "Disconnect") : c("取消配对", "Cancel pairing")}
          </Button>
        </div>
      </div>
      <aside className={s.stack}>
        <Heading>{c("授权范围", "Access")}</Heading>
        {resolved.map(a => <div key={a.id} className={s.line}><Glyph icon={a.spec.icon} /><strong>{a.spec.title}</strong><span className={s.meta}>v{a.revision}</span></div>)}
        <p className={s.hint} data-phone-scope="">{permission}</p>
        {agenda && <Notice>{c("不共享任务、表单和记录备注。更改任一所选应用的日程显示列会断开连接。",
          "No runs, forms or entry notes. Changing the agenda columns disconnects this link.")}</Notice>}
        <div className={s.divider} />
        <div className={s.short}>
          <span className={s.meta}>{usb ? c("本机地址", "Local address") : c("局域网地址", "LAN address")}</span>
          <code data-mobile-url="">{link.url}</code>
          {link.url && <div><CopyButton text={link.url} label={c("复制地址", "Copy link")} /></div>}
          {link.fingerprint && <><span className={s.meta}>{c("证书指纹", "Certificate fingerprint")} · SHA-256</span><code>{link.fingerprint}</code></>}
        </div>
      </aside>
    </div> : <div className={s.split} data-phone-state="off">
      <div className={s.stack}>
        <Heading>{agenda ? c("选择共享的日程","Choose calendars") : c("选择共享的应用", "Choose apps")} · {grants.length}/8</Heading>
        {agenda && !available.length && <Empty icon="calendar" title={c("先把清单放到「今天」","Set up a list on Today first")}
          action={<Button small onClick={()=>go({view:"apps"})}>{c("我的应用","My apps")}</Button>}>
          {c("打开带日期的应用，在「记录 → 日历」选择日期、标题和完成条件，再开启「今天」显示。",
            "Open a dated app, go to Records → Calendar and choose which dates and titles to show on Today.")}
        </Empty>}
        <div className={s.list}>
          {available.map(app => {
            const checked = grants.some(item => item.id === app.id);
            return <div key={app.id} className={s.item}>
              <Choice checked={checked} disabled={!checked && grants.length >= 8} onChange={yes => {
                setTools(false); allowComplete(false);
                grant(yes ? [...grants,{ id: app.id, revision: app.revision,
                  ...(agenda && {agendaRevision:app.agendaRevision}) }] : grants.filter(g => g.id !== app.id));
              }}>
                <strong>{app.spec.title}</strong> <span className={s.meta}>v{app.revision}{!agenda && " · "+engine(app.spec,c)}</span>
                <span className={s.hint} style={{ display: "block" }}>{agenda && app.agenda ?
                  [app.agenda.title || c("不显示标题","Titles off"),app.agenda.date,app.agenda.status && app.agenda.status+" → "+app.agenda.done]
                    .filter(Boolean).join(" · ") : app.spec.description}</span>
              </Choice>
            </div>;
          })}
        </div>
        {agenda ? <Notice>{c("手机只看所选清单中的逾期、今天和未来七天。共享清单名、事项标题（前 140 字）、日期和进度，含之前的记录和以后新增的事项。不会共享其他列、任务和记录备注。请核对标题列。",
          "Share only selected overdue, today and next seven days. List names, titles (first 140 characters), dates and progress include existing and new entries. No other columns, tasks or entry notes. Check the title field.")}</Notice> :
        <Notice>{c("共享所选版本的任务状态和最终结果摘要，内容可能包含个人资料。允许答复后还会显示待回答的问题。编辑或归档任一共享应用都会断开本次连接。", "Shares task status and final result excerpts from these versions. These can contain personal data. Reply access also shows pending questions. Editing or archiving any shared app disconnects this link.")}</Notice>}
        {!agenda && resolved.some(app=>app.binding.recent) && <Notice warning>
          <p>{c("这些应用的最终结果或问题可能带有最近记录的内容。请核对共享范围。","Check the scope. These apps can include recent entries in shared results or questions.")}</p>
          {resolved.filter(app=>app.binding.recent).map(app=><div key={app.id}>
            <bdi>{app.spec.title}</bdi><Summary spec={app.spec} value={app.binding.recent}/>
          </div>)}
        </Notice>}
      </div>
      <aside className={s.box + " " + s.stack}>
        <Heading>{c("连接与权限", "Connection and access")}</Heading>
        <label className={s.field}>
          <span>{c("连接方式", "Connection")}</span>
          <select value={host} onChange={e => choose(e.target.value)}>
            {link.hosts.map(ip => <option key={ip} value={ip}>{ip === "127.0.0.1" ? c("本机 / Android USB", "Local / Android USB") : c("局域网 · ", "LAN · ") + ip}</option>)}
          </select>
        </label>
        <p className={s.meta}>{usb ? c("仅在本机临时开放，适合有线连接。", "Local only. Designed for a wired connection.") :
          c("只在所选局域网地址临时提供加密连接。请使用可信的私人网络。", "A temporary HTTPS link on this address. Use a trusted private network.")}</p>
        <div className={s.divider} />
        <h3>{c("默认只读，可另外允许", "Read-only by default")}</h3>
        {agenda ? <>
          <Choice checked={canComplete && complete} disabled={!canComplete || busy} onChange={allowComplete}>
            {c("允许勾选完成和撤销最近一次勾选","Allow check-off and undoing the latest check-off")}
          </Choice>
          {missingFields && <Notice>{c("请先在日历里分别选择标题和进度列，指定代表完成的选项。","Choose separate title and progress fields and a done value in Calendar.")}</Notice>}
          {!!entryRules.length && <Notice warning>{c("有规则会在记录变化时运行，只能以只读方式共享。","Entry rules are active. Read only for these calendars.")} {entryRules.map(r=>r.name).join("、")}</Notice>}
          {canComplete && complete && <Notice warning>{c("确认勾选后会修改这条记录的进度，并替换该清单上一次可撤销的操作。其他列不会改动。","A confirmed check-off changes only the progress field. It replaces the previous undo in that list.")}</Notice>}
        </> : <>
        <Choice checked={control} onChange={yes => { setControl(yes); setTools(false); }}>{c("答复、暂停、继续和停止任务", "Reply, pause, resume and stop tasks")}</Choice>
        <Choice checked={launch} onChange={yes => { setLaunch(yes); setTools(false); }}>{c("发起新任务", "Start new tasks")}</Choice>
        {launch && <Notice warning>{c("手机会看到所选应用的表单默认值。", "Your phone can see form defaults.")}</Notice>}
        {needsTools && <Notice warning>
          <Choice checked={tools} onChange={setTools}>{c("允许手机输入交给智能体。它能按桌面权限使用项目工具，包括修改文件。工具审批仍在电脑上处理。", "Allow mobile input to reach agents. Agents can use project tools, including file edits, subject to desktop permissions. Tool approvals stay on the computer.")}</Choice>
        </Notice>}
        </>}
        <Button variant="primary" icon="link" disabled={!grants.length || changed || busy || (needsTools && !tools)} data-start-phone=""
          onClick={() => act("start", { host, apps: grants, language: lang, ...(agenda ?
            {agenda:complete && canComplete ? "complete" : "view"} : {control,launch,tools:needsTools && tools}) },resetSelection)}>
          {c("开始配对", "Start pairing")}
        </Button>
      </aside>
    </div>}
  </div>;
}

export function Phone() {
  const { state, c } = useStudio();
  return <div className={s.section}>
    <Title title={c("连接手机", "Connect a phone")}
      subtitle={c("通过手机查看进度和处理待办，数据与任务留在这台电脑。", "Check progress and respond from your phone. Runs stay on this computer.")} />
    {state.desktop ? <Connect /> : <Empty icon="desktop" title={c("请从 Piora 桌面端配对", "Pair from Piora desktop")}>
      {c("在电脑上打开工作室，选择应用和权限后生成临时连接。", "Open Studio on your computer to choose apps and permissions and create a temporary link.")}
    </Empty>}
  </div>;
}
