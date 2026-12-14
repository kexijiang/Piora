"use client";
import { useId, type RefObject } from "react";
import { useStudio } from "../state";
import { s } from "../UI";

export function Password({input, disabled, onChange, confirm = false, unlock = false}:{
  input: RefObject<HTMLInputElement | null>;
  disabled:boolean;
  onChange:()=>void;
  confirm?: boolean;
  unlock?: boolean;
}) {
  const { c } = useStudio();
  const id = useId();
  return <label className={s.field} htmlFor={id}>
    {confirm ? c("再次输入密码","Confirm password") : c("备份密码","Backup password")}
    <input type="password" id={id} ref={input} autoComplete={unlock ? "off" : "new-password"}
      minLength={10} maxLength={256} required disabled={disabled} spellCheck={false}
      onChange={onChange} />
  </label>;
}

export function Scope() {
  const {c}=useStudio();
  return <div className={s.hint}>
    {c("包含各版本的步骤、默认值、记录与备注、日程设置和统计目标。包括已从表单移除的列，文字中可能含有私密内容。",
       "Includes version history, steps, defaults, entries, notes, calendar settings and goals. Retired columns and private text may be present.")}
    {" "}{c("不携带密钥配置、项目连接、模型与角色绑定、授权、自动规则、聊天和任务历史。",
       "Excludes account keys, project, model and role bindings, permissions, triggers, chats and task history.")}
  </div>;
}
