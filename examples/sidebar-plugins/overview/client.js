export default function activate({ React, register, sessions, session, events, theme, i18n }) {
  const h = React.createElement;
  let expanded = false;
  events.on("session.changed", () => { expanded = false; });

  register("sidebar.section", {
    id: "overview",
    title: () => i18n.t({ "zh-CN": "会话概览", en: "Session overview" }),
    order: 10,
    visible: () => sessions.list().length > 0,
    render() {
      const current = session.current();
      const label = current?.name || i18n.t({ "zh-CN": "未选择命名会话", en: "No named session selected" });
      return h("div", null,
        h("button", { onClick: () => { expanded = !expanded; } }, label),
        expanded && h("p", { style: { color: theme.muted } },
          i18n.t({ "zh-CN": "会话数", en: "Sessions" }), " · ", sessions.list().length),
      );
    },
  });
}
