export default function activate(host) {
  const h = host.React.createElement;
  const t = host.i18n.t;
  host.register("sidebar.section", {
    id: "status",
    title: () => t({ "zh-CN": "本地状态", en: "Local status" }),
    render() {
      const timestamp = host.state?.refreshedAt;
      return h("div", null,
        h("p", null, timestamp || t({ "zh-CN": "尚未刷新", en: "Not refreshed yet" })),
        h("button", { onClick: () => ({ run: "refresh", payload: null }) },
          t({ "zh-CN": "刷新状态", en: "Refresh status" })),
      );
    },
  });
}
