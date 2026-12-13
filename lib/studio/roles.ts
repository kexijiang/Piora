import type { Binding, Blueprint, ModelChoice, Step } from "./types.ts";

export function rolesOf(spec:Blueprint) {
  return [...new Set(spec.steps.flatMap(s => (s.kind === "prompt" || s.kind === "agent") && s.role?.trim() ? [s.role.trim()] : []))];
}

/** A named override has its own model and memory scope. A generic reviewer
 * must not accidentally inherit the author's private assistant context. */
export function resolveRole(binding:Binding, step:Step):Binding {
  const override = binding.roles?.find(entry=>entry.name === step.role);
  if (!override) return binding;
  return {...binding,identity:override.identity,model:override.model,strategy:override.strategy};
}
export function choiceFor(binding:Binding):ModelChoice {
  return {identity:binding.identity,model:binding.model,strategy:binding.strategy};
}
export function relevantRoles(spec:Blueprint,binding:Binding):Binding {
  if (!binding.roles) return binding;
  const labels = rolesOf(spec);
  const roles = binding.roles.filter(role=>labels.includes(role.name));
  const clean = {...binding};
  if (roles.length) clean.roles=roles;
  else delete clean.roles;
  return clean;
}
