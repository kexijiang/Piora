/* The phone is served from a separate, temporary origin. No cookies, remote assets or desktop APIs. */
(() => {
  "use strict";
  const zh = document.documentElement.lang === "zh-CN";
  const t = (cn, en) => zh ? cn : en;
  const main = document.querySelector("#main"), connection = document.querySelector("#connection");
  const disconnect = document.querySelector("#disconnect"), sheet = document.querySelector("#sheet");
  const toast = document.querySelector("#toast");
  const labels = {
    waiting: t("待回答", "Needs input"), running: t("运行中", "Running"), queued: t("排队中", "Queued"),
    failed: t("失败", "Failed"), interrupted: t("待核对", "Check"), paused: t("已暂停", "Paused"),
    completed: t("已完成", "Done"), cancelled: t("已停止", "Stopped"),
  };
  let token = "", claim = "", challenge = "", last = "", busy = false, timer, toastTimer, failures = 0, closed = false;
  let latest;
  let pages = {};
  const confirmTools = () => confirm(t("这项任务的智能体可以在电脑上使用工具，包括修改项目文件。是否继续？", "Agents may use desktop tools, including editing project files. Continue?"));
  try {
    token = sessionStorage.getItem("link") || "";
    claim = sessionStorage.getItem("claim") || "";
    challenge = sessionStorage.getItem("challenge") || "";
  } catch { /* memory-only mode */ }
  function remember() {
    try {
      sessionStorage.setItem("link", token);
      sessionStorage.setItem("claim", claim);
      sessionStorage.setItem("challenge", challenge);
    } catch { /* memory-only mode */ }
  }
  function el(tag, text, cls) {
    const item = document.createElement(tag);
    if (cls) item.className = cls;
    if (text !== undefined) item.textContent = text;
    return item;
  }
  function button(label, handler, cls) {
    const btn = el("button", label, cls);
    btn.type = "button";
    btn.onclick = handler;
    return btn;
  }
  function flash(message) {
    clearTimeout(toastTimer);
    toast.textContent = message;
    toast.hidden = false;
    toastTimer = setTimeout(() => { toast.hidden = true; }, 4000);
  }
  async function request(body) {
    const headers = { "Content-Type": "application/json" };
    if (token) headers.Authorization = "Bearer " + token;
    const response = await fetch("/link", { method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(9000) });
    const data = await response.json();
    if (!response.ok) {
      if (response.status === 403) end();
      throw new Error(response.status === 401 ? t("配对码不正确，请重新输入", "Incorrect pairing code") :
        response.status === 429 ? t("操作较频繁，请稍后再试", "Please wait a minute") :
        response.status === 409 ? t("状态已改变，请刷新后重试", "Status changed. Refresh and retry.") : data.error);
    }
    return data;
  }
  function intro(title, caption) {
    const section = el("section", undefined, "pair");
    const box = el("div", undefined, "pairGraphic");
    const graphic = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    graphic.setAttribute("viewBox", "0 0 44 44");
    graphic.setAttribute("width", "44");
    const path = document.createElementNS(graphic.namespaceURI, "path");
    path.setAttribute("d", "M18 29H6a3 3 0 0 1-3-3V9a3 3 0 0 1 3-3h25a3 3 0 0 1 3 3v3M10 35h8m-3-6v6m11-18h12a2 2 0 0 1 2 2v18a2 2 0 0 1-2 2H26a2 2 0 0 1-2-2V19a2 2 0 0 1 2-2M31 35h2");
    path.setAttribute("fill", "none"); path.setAttribute("stroke", "currentColor");
    path.setAttribute("stroke-width", "2.5"); path.setAttribute("stroke-linecap", "round");
    graphic.append(path); box.append(graphic);
    section.append(box, el("h1", title), el("p", caption));
    main.replaceChildren(section);
    return section;
  }
  function end() {
    closed = true;
    token = claim = challenge = last = "";
    latest = checked = undefined;
    clearTimeout(toastTimer);
    toast.textContent = "";
    toast.hidden = true;
    remember(); clearTimeout(timer);
    if (sheet.open) sheet.close();
    sheet.replaceChildren();
    disconnect.hidden = true;
    connection.className = "";
    connection.textContent = "";
    intro(t("已断开连接", "Link closed"), t("若要再次查看，请在电脑端重新配对。", "Pair again from your computer."));
  }
  function pair() {
    const section = intro(t("连接到电脑", "Link to your computer"),
      t("在 Piora 工作室打开「手机」，输入电脑显示的 8 位配对码。", "Open Phone in Piora Studio and enter the 8-digit code shown on your computer."));
    const form = el("form");
    const input = el("input");
    input.type = "text"; input.maxLength = 8; input.inputMode = "numeric"; input.required = true;
    input.pattern = "[0-9]{8}"; input.placeholder = "00000000"; input.autocomplete = "off";
    input.setAttribute("aria-label", t("配对码", "Pairing code"));
    const btn = el("button", t("请求配对", "Request pairing"), "wide primary");
    form.append(input, btn); section.append(form);
    form.onsubmit = async e => {
      e.preventDefault();
      if (btn.disabled) return;
      btn.disabled = true;
      try {
        const result = await request({ action: "pair", code: input.value });
        claim = result.claim; challenge = result.challenge; remember(); pending();
      } catch (error) { btn.disabled = false; flash(error.message); }
    };
  }
  function pending() {
    const section = intro(t("等待电脑确认", "Confirm on your computer"),
      t("请核对下方数字与电脑显示的一致，然后在电脑上允许连接。", "Check that the numbers match and allow this connection on your computer."));
    section.append(el("div", challenge, "challenge"), el("p", t("核对码", "Verification code")));
    poll();
  }
  function fieldInput(f) {
    const input = el(f.kind === "multiline" ? "textarea" : f.kind === "choice" ? "select" : "input");
    if (f.kind === "choice") {
      input.append(new Option("—", ""));
      for (const item of f.choices) input.append(new Option(item, item));
    } else if (f.kind === "number") {
      input.type = "number";
      input.step = f.whole ? "1" : "any";
      if (f.nonnegative) input.min = "0";
      if (f.whole && f.nonnegative) input.inputMode = "numeric";
    } else if (f.kind === "date") { input.type = f.kind; input.step = "any"; }
    if (f.hint) input.placeholder = f.hint;
    input.value = f.initial || "";
    input.required = !!f.required;
    input.autocomplete = "off";
    return input;
  }
  function startSheet() {
    const form = el("form"), fields = el("div"), selector = el("select"), warning = el("p");
    selector.setAttribute("aria-label", t("应用", "App"));
    latest.apps.forEach(app => selector.append(new Option(app.title, app.id)));
    const row = el("div", undefined, "row"), btn = el("button", t("开始运行", "Start"), "primary");
    const errorBox = el("p"); errorBox.setAttribute("role", "alert");
    row.append(button(t("返回", "Back"), () => sheet.close(), "muted"), btn);
    const heading = el("h2", t("发起任务", "Start a task"));
    heading.id = "launch-heading";
    sheet.setAttribute("aria-labelledby", heading.id);
    form.append(heading, selector, fields, warning, errorBox, row);
    const selectApp = () => {
      const app = latest.apps.find(a => a.id === selector.value);
      let submitted, key;
      const controls = [];
      fields.replaceChildren();
      for (const f of app.fields) {
        const input = fieldInput(f);
        input.id = "field" + controls.length;
        const label = el("label", f.name + (f.required ? " *" : ""));
        label.htmlFor = input.id;
        controls.push([f.name, input]); fields.append(label, input);
      }
      warning.textContent = app.tools ? t("这项任务会在电脑上调用智能体和项目工具。", "This task may use agent tools on your computer.") :
        app.ai ? t("将调用已配置的模型，可能产生费用。", "This uses a configured model and may incur charges.") : "";
      errorBox.textContent = "";
      form.onsubmit = async e => {
        e.preventDefault();
        if (busy || (app.tools && !confirmTools())) return;
        btn.disabled = busy = true;
        try {
          const inputs = Object.fromEntries(controls.map(([name, input]) => [name, input.value]));
          if (submitted !== JSON.stringify(inputs)) {
            key = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2,"0")).join("");
            submitted = JSON.stringify(inputs);
          }
          await request({ action: "run", appId: app.id, revision: app.revision, key, inputs, allowTools: app.tools });
          pages = {};
          sheet.close(); last = "";
        } catch (err) {
          errorBox.textContent = err.message
            .replace(/ · must be zero or more$/, t(" · 请填写 0 或正数", " · must be zero or more"))
            .replace(/ · must be an integer$/, t(" · 请填写整数", " · must be an integer"))
            .replace(/ · invalid number$/, t(" · 请填写普通数字", " · enter a decimal without an exponent"));
        }
        finally { btn.disabled = busy = false; poll(); }
      };
    };
    selector.onchange = selectApp; selectApp();
    sheet.replaceChildren(form); sheet.showModal();
  }
  async function act(run, action, answer) {
    if (busy) return;
    if (action === "cancel" && !confirm(t("停止这项任务？已完成的操作会保留。", "Stop this task? Completed actions will remain."))) return;
    if (run.tools && ["answer", "resume"].includes(action) && !confirmTools()) return;
    busy = true;
    try {
      await request({ action, id: run.id, revision: run.revision, answer, allowTools: run.tools });
      pages = {};
      last = "";
    } catch (err) { flash(err.message); }
    finally { busy = false; poll(); }
  }
  // Only complete report excerpts can opt into reading mode. Headings and
  // emphasis are text nodes. No HTML, link handling or resource fetching.
  function appendReport(box, text) {
    const lines = text.split(/\r?\n/);
    for (const [index, line] of lines.entries()) {
      if (index) box.append("\n");
      const heading = /^#{1,4} +(.+)$/.exec(line);
      const parent = heading ? el("strong", undefined, "report-title") : box;
      const content = heading ? heading[1] : line;
      let offset = 0;
      for (const match of content.matchAll(/\*\*([^*\n]+)\*\*/g)) {
        parent.append(content.slice(offset, match.index), el("strong", match[1]));
        offset = match.index + match[0].length;
      }
      parent.append(content.slice(offset));
      if (heading) box.append(parent);
    }
  }
  function preview(run, prior, article) {
    const box = el("div", undefined, "preview");
    box.tabIndex = 0;
    box.setAttribute("role", "region");
    box.setAttribute("aria-label", run.title + " · " + (run.state === "waiting" ?
      t("待答复内容", "Question") : t("任务结果", "Task result")));
    const text = run.preview;
    if (run.report && !text.includes("\x60") && !text.includes("~~~") && /(?:^#{1,4} +.+|\*\*[^*\n]+\*\*)/m.test(text)) {
      const toggle = button("", () => {
        render(box.dataset.raw !== "true");
        box.scrollTop = 0;
      }, "muted report-mode");
      function render(raw) {
        box.dataset.raw = String(raw);
        toggle.textContent = raw ? t("阅读报告", "Read report") : t("查看原文", "View original");
        box.replaceChildren();
        if (raw) box.textContent = text;
        else appendReport(box, text);
      }
      render(prior?.querySelector(".preview")?.dataset.raw === "true");
      article.append(toggle);
    } else box.textContent = text;
    article.append(box);
    const previous = prior?.querySelector(".preview");
    if (previous && prior.dataset.state === run.state) {
      const focused = previous === document.activeElement;
      const top = previous.scrollTop;
      if (top || focused) requestAnimationFrame(() => {
        if (!box.isConnected) return;
        box.scrollTop = top;
        if (focused && document.activeElement === document.body) box.focus({ preventScroll: true });
      });
    }
  }
  function card(run, prior) {
    const article = el("article"), row = el("div", undefined, "row");
    article.dataset.run = run.id;
    article.dataset.state = run.state;
    row.append(el("h3", run.title), el("span", labels[run.state], "badge " + (run.state === "completed" ? "done" : run.state)));
    const meta = new Date(run.updated).toLocaleString(zh ? "zh-CN" : "en", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
    article.append(row, el("div", run.cursor + "/" + run.total + " · " + meta, "meta"));
    const track = el("div", undefined, "track");
    run.steps.forEach((_, i) => track.append(el("span", "", run.skipped.includes(i) ? "" : i < run.cursor ? "past" : i === run.cursor ? "current" : "")));
    article.append(track);
    if (run.step) article.append(el("strong", run.step));
    if (run.preview) preview(run, prior, article);
    if (run.truncated) article.append(el("p", t("内容较长，请在电脑上查看全文或答复。", "Open your computer to read the full text or reply.")));
    const details = el("details"), list = el("ol");
    details.open = !!prior?.querySelector("details")?.open;
    run.steps.forEach((step, i) => list.append(run.skipped.includes(i) ?
      el("li", step + t(" · 已跳过", " · Skipped")) : el("li", step, i < run.cursor ? "ok" : "")));
    details.append(el("summary", t("查看步骤", "View steps")), list);
    article.append(details);
    if (run.reason === "budget") article.append(el("p", t("已达到 AI 步数上限。请在电脑上检查。", "AI step limit reached. Review on the desktop.")));
    if (["failed", "interrupted"].includes(run.state)) article.append(el("p", t("请在电脑上核对后重试。", "Review and retry from the desktop.")));
    if (!latest.control || ["completed", "cancelled"].includes(run.state)) return article;
    const actions = el("div", undefined, "row actions");
    actions.append(button(t("停止", "Stop"), () => act(run, "cancel"), "muted"));
    if (run.state === "waiting" && !run.truncated) {
      const answer = el("textarea");
      answer.maxLength = 4000; answer.placeholder = t("输入回复", "Your answer"); answer.setAttribute("aria-label", answer.placeholder);
      answer.value = prior?.querySelector("textarea")?.value || "";
      const send = () => {
        if (!answer.value.trim()) { answer.focus(); return; }
        act(run, "answer", answer.value);
      };
      article.append(answer);
      actions.append(button(t("回复并继续", "Reply and continue"), send, "primary"));
    } else if (run.canResume) actions.append(button(t("继续", "Resume"), () => act(run, "resume"), "primary"));
    else if (["running","queued"].includes(run.state)) actions.append(button(t("暂停", "Pause"), () => act(run, "pause")));
    article.append(actions);
    return article;
  }
  let checked;
  async function changeAgenda(action,row) {
    if (closed || busy) return;
    busy=true;
    if (sheet.open) sheet.querySelectorAll("button").forEach(b=>{b.disabled=true;});
    try {
      const result=await request({ action,appId:row.appId,id:row.id,revision:row.revision,permit:row.permit });
      if (closed) return;
      if (action==="complete") checked={appId:row.appId,permit:result.undo,title:row.title};
      else {
        checked=undefined;
        flash(t("已撤销勾选","Check-off undone"));
      }
    } catch (error) {
      if (!closed) {
        if (action==="undo") checked=undefined;
        flash(error.name==="Error" ? error.message : t("未收到回执，请核对清单。","No receipt. Check the list."));
      }
    } finally {
      busy=false;
      if (sheet.open) sheet.close();
      sheet.replaceChildren();
      if (!closed) { last=""; await poll(); }
    }
  }
  function checkOff(row) {
    if (busy || !row.permit || sheet.open || closed) return;
    const heading=el("h2",t("确认完成这件事？","Mark this as done?"));
    heading.id="agenda-heading";
    const panel=el("div",undefined,"confirm-item");
    const label=row.status || t("未选择","No status");
    panel.append(el("p",row.app+" · "+row.day),el("strong",row.title),el("p",label+" → "+row.done));
    const actions=el("div",undefined,"row");
    actions.append(button(t("取消","Cancel"),()=>sheet.close()),
      button(t("确认完成","Mark as done"),()=>changeAgenda("complete",row),"primary"));
    sheet.replaceChildren(heading,panel,el("p",t("会同步修改电脑上的进度，替换这份清单的上一次撤销记录。",
      "This updates progress on your computer and replaces the last undo in this list.")),actions);
    sheet.setAttribute("aria-labelledby",heading.id);
    sheet.showModal();
  }
  function drawAgenda(data) {
    const editable=data.agenda==="complete";
    const top=el("div",undefined,"top agenda-top"),title=el("div");
    title.append(el("h1",t("我的日程","My agenda")),
      el("p",t("电脑日期","Computer date")+" · "+data.today));
    top.append(title,el("span",editable ? t("可勾选","Check-off") : t("只读","View only"),editable ? "badge done" : "badge"));
    const periods=el("div",undefined,"periods");
    periods.setAttribute("role","group");
    periods.setAttribute("aria-label",t("选择日期范围","Select period"));
    pages={period:data.active,offset:data.offset};
    const go=async(period,offset=0)=>{
      if (busy) return;
      pages={period,offset};
      await poll();
      main.scrollIntoView({block:"start"});
    };
    for (const [key,label] of [["late",t("逾期","Overdue")],["today",t("今天","Today")],["week",t("未来 7 天","Next 7 days")]]) {
      const tab=button(label,()=>go(key));
      tab.setAttribute("aria-pressed",String(data.active===key));
      tab.dataset.period=key;
      tab.append(el("span",String(data.counts[key])));
      periods.append(tab);
    }
    const nodes=[top,periods];
    if (checked) {
      const receipt=el("div",undefined,"checked");
      const text=el("div");
      text.setAttribute("role","status");
      text.append(el("strong",t("已同步到电脑","Saved on computer")),el("p",checked.title));
      receipt.append(text,button(t("撤销","Undo"),()=>changeAgenda("undo",checked)));
      nodes.push(receipt);
    }
    for (const row of data.rows) {
      const item=el("article",undefined,"agenda-item");
      const content=el("div");
      const info=el("div",undefined,"agenda-info");
      info.append(el("span",row.day,data.active==="late" ? "overdue" : undefined),el("span",row.app));
      const text=(row.title || t("未指定标题","Untitled")) + (row.clipped ? "…" : "");
      content.append(info,el("h2",text));
      if (row.status) content.append(el("span",row.status,"badge"));
      item.append(content);
      if (row.permit) {
        const done=button(t("完成","Done"),()=>checkOff(row),"finish");
        done.setAttribute("aria-label",t("完成","Done")+" · "+row.title);
        item.append(done);
      } else if (editable) content.append(el("p",t("请在电脑上核对完整标题。","Check the full title on your computer."),"meta"));
      nodes.push(item);
    }
    if (!data.rows.length) nodes.push(el("div",t("这个时间段没有待办。","Nothing due in this period."),"empty"));
    if (data.counts[data.active]>data.limit) {
      const bar=el("div",undefined,"row paging");
      bar.append(el("p",String(Math.floor(data.offset/data.limit)+1)+" / "+Math.ceil(data.counts[data.active]/data.limit)));
      if (data.offset) bar.append(button(t("上一页","Previous"),()=>go(data.active,data.offset-data.limit),"muted"));
      if (data.offset+data.limit<data.counts[data.active]) bar.append(button(t("下一页","Next"),()=>go(data.active,data.offset+data.limit),"muted"));
      nodes.push(bar);
    }
    main.replaceChildren(...nodes);
  }
  function overview(data) {
    latest = data;
    const signature = JSON.stringify(data);
    if (signature === last || sheet.open || main.querySelector("textarea:focus")) return;
    last = signature;
    disconnect.hidden = false;
    disconnect.textContent = t("断开", "Disconnect");
    disconnect.onclick = async () => {
      try { await request({action:"leave"}); } catch { /* The computer may have closed the link first. */ }
      finally { end(); }
    };
    if (data.agenda) return drawAgenda(data);
    const top = el("div", undefined, "top"), title = el("div");
    title.append(el("h1", t("我的任务", "My tasks")),
      el("p", zh ? "已连接 " + data.apps.length + " 个应用" :
        data.apps.length === 1 ? "1 app connected" : data.apps.length + " apps connected"));
    top.append(title);
    if (data.launch) top.append(button(t("发起任务", "New task"), startSheet, "primary"));
    const nodes = [top];
    const group = (key, heading, states) => {
      const items = data.runs.filter(run => states.includes(run.state));
      if (!items.length) return;
      const { page, count, more } = data.paging[key];
      const bar = el("div",undefined,"row paging");
      bar.dataset.section = key;
      bar.append(el("h2", heading + "  " + count));
      const go = async index => {
        pages[key] = index;
        await poll();
        main.querySelector('[data-section="' + key + '"]')?.scrollIntoView({ block: "start" });
      };
      if (page) bar.append(button(t("上一页","Previous"),() => go(page-1),"muted"));
      if (more) bar.append(button(t("下一页","Next"),() => go(page+1),"muted"));
      nodes.push(bar);
      for (const run of items) nodes.push(card(run, main.querySelector('article[data-run="' + run.id + '"]')));
    };
    group("review", t("需要处理", "Your turn"), ["waiting","paused","failed","interrupted"]);
    group("active", t("正在进行", "In progress"), ["running","queued"]);
    group("recent", t("最近结束", "Recent"), ["completed","cancelled"]);
    if (!data.runs.length) nodes.push(el("div", t("还没有任务", "No tasks yet"), "empty"));
    main.replaceChildren(...nodes);
  }
  let epoch = 0;
  async function poll() {
    const tick = ++epoch;
    clearTimeout(timer);
    if (closed) return;
    try {
      if (busy) return;
      if (claim && !token) {
        const result = await request({ action: "claim", claim });
        if (!result.token || closed) return;
        token = result.token; claim = challenge = ""; remember();
      }
      const result = await request({ action: "overview", pages });
      if (tick !== epoch || closed || busy) return;
      failures = 0; connection.textContent = t("已连接", "Online"); connection.className = "live";
      overview(result);
    } catch {
      if (closed || tick !== epoch) return;
      connection.textContent = t("重连中", "Reconnecting"); connection.className = "";
      if (++failures >= 3) end();
    } finally {
      if (tick === epoch && !closed) timer = setTimeout(poll, claim ? 1000 : 2500);
    }
  }
  document.addEventListener("visibilitychange", () => { if (!document.hidden && (token || claim)) poll(); });
  if (token) poll(); else if (claim) pending(); else pair();
})();
