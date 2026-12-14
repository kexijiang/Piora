"use client";

import { useState } from "react";
import { useRequest, useStudio } from "../state";
import { Empty, Switcher, Title, s } from "../UI";
import { Backup } from "./Backup";
import { Restore } from "./Restore";

export type TransferRequest=ReturnType<typeof useRequest>;

export function TransferPage() {
  const { c, state, suspended } = useStudio();
  const [mode, change] = useState<"backup" | "restore">(state.apps.length ? "backup" : "restore");
  const request = useRequest();
  if (!state.desktop) return <Empty icon="archive" title={c("请在 Piora 桌面端打开","Open Piora desktop")} />;
  if (suspended) return null;
  return <div className={s.section}>
    <Title title={c("加密备份", "Encrypted backup")}
      subtitle={c("将应用和记录存为本地文件。恢复时创建副本，保留原来的数据。",
        "Save apps and entries to a local file. Restoring creates new copies and keeps your originals.")}
      actions={<Switcher label={c("备份操作","Backup actions")} value={mode} disabled={request.busy}
        onChange={value => {request.setError(""); change(value);}}
        items={[["backup",c("创建备份","Back up")],["restore",c("从文件恢复","Restore from file")]]} />} />
    {mode === "backup" ? <Backup request={request} /> : <Restore request={request} />}
  </div>;
}
