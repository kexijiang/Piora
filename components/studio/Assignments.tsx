"use client";
import { useState } from "react";
import { choiceFor, rolesOf } from "@/lib/studio/roles";
import type { Binding, Blueprint, ModelChoice } from "@/lib/studio/types";
import { Choice, s } from "./UI";
import { useStudio } from "./state";
import { ModelSelect } from "./Forms";

interface Props {binding:Binding;spec:Blueprint;update:(change:Partial<Binding>)=>void}
export function Assignments({binding,spec,update}:Props) {
  const {c} = useStudio();
  const [selected,select] = useState("");
  const roles = rolesOf(spec);
  const name = roles.includes(selected) ? selected : "";
  const role = binding.roles?.find(entry=>entry.name===name);
  function change(value?:ModelChoice) {
    const others = (binding.roles ?? []).filter(entry=>entry.name!==name);
    update({roles:value ? [...others,{...value,name}] : others});
  }
  if (!roles.length) return <ModelSelect binding={binding} update={update} />;
  return <div className={s.shade+" "+s.stack}>
    <label className={s.field}>
      <span>{c("角色分工","Role assignments")}</span>
      <select aria-label={c("角色分工","Role assignments")} value={name} onChange={e=>select(e.target.value)}>
        <option value="">{c("应用默认设置","App defaults")}</option>
        {roles.map(item=><option key={item} value={item}>
          {item} · {binding.roles?.some(r=>r.name===item) ? c("单独设置","Custom") : c("跟随应用","Inherit")}
        </option>)}
      </select>
    </label>
    {!name ? <ModelSelect binding={binding} update={update} /> : <>
      <p className={s.meta}>{spec.steps.filter(step=>step.role?.trim()===name).map(s=>s.title).join(" · ")}</p>
      <Choice checked={!!role} onChange={enabled=>change(enabled ? choiceFor(binding) : undefined)}>
        {c("为此角色单独选择助手和模型","Choose an assistant and model for this role")}
      </Choice>
      {role && <ModelSelect binding={{...binding,identity:role.identity,model:role.model,strategy:role.strategy}}
        update={patch=>change(choiceFor({...binding,identity:role.identity,model:role.model,strategy:role.strategy,...patch}))} />}
    </>}
    <p className={s.meta}>{c("角色按步骤依次工作。每一步只引用选定的输入和前面的结果。选择助手后，也会使用该助手的专长和可用记忆。",
      "Roles work in order on referenced inputs and prior results. A chosen assistant can also use its specialty and available memory.")}</p>
  </div>;
}
