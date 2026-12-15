/** Durable identity. A room's execution role, permissions and transcript never live here. */
export interface IdentityModel { provider: string; modelId: string }
export const identityTones = ["ocean", "mint", "amber", "iris", "rose", "graphite"] as const;
export type IdentityTone = typeof identityTones[number];
export interface IdentityDraft {
  name: string;
  specialty: string;
  tone: IdentityTone;
  model?: IdentityModel;
  learning?: boolean;
  autonomous?: boolean;
}
export interface Identity extends IdentityDraft {
  id: string;
  revision: number;
  createdAt: number;
  updatedAt: number;
  starter?: string;
  specialistKey?: string;
  archived?: boolean;
}
export type IdentityBadge = Pick<Identity, "id" | "name" | "tone" | "specialty" | "archived">;
export function identityBadge({ id, name, tone, specialty, archived }: Identity): IdentityBadge {
  return { id, name, tone, specialty: specialty.slice(0, 150), archived };
}
export interface IdentityOverrides {
  /** An explicit session choice differs from following the shared agent profile. */
  sessionModel?: true;
  name?: string;
  specialty?: string;
  model?: IdentityModel;
}
export interface IdentityLink {
  id: string;
  revision: number;
  tone: IdentityTone;
  overrides: IdentityOverrides;
}
export interface DirectBinding {
  sessionId: string;
  identityId: string;
  initialName?: string;
  manualModel?: boolean;
  memoryUpdatedAt?: number;
  observation?: { style: string; evidence: string; at: number };
  project: string;
  cwd: string;
  createdAt: number;
}
export type NoteScope = "user" | "identity" | "project" | "room" | "direct";
export interface IdentityNote {
  id: string;
  scope: NoteScope;
  key: string;
  text: string;
  source: "learned" | "manual" | "verified";
  origin?: string;
  category?: string;
  evidence?: string;
  revision: number;
  updatedAt: number;
}
export interface IdentityDirectory {
  version: 1;
  identities: Identity[];
  directs: DirectBinding[];
  notes: IdentityNote[];
  forgotten: string[];
}
export function starterIdentities(zh: boolean): (IdentityDraft & { starter: string })[] {
  return [
    { starter: "engineer", tone: "ocean", name: zh ? "阿码" : "Kai", specialty: zh ? "写代码、定位问题，验证修复" : "Build features, debug and verify fixes" },
    { starter: "research", tone: "mint", name: zh ? "小研" : "Ivy", specialty: zh ? "查资料、理清需求，比较方案" : "Research, clarify requirements and compare options" },
    { starter: "review", tone: "amber", name: zh ? "小审" : "Robin", specialty: zh ? "独立复核，找出风险和遗漏" : "Review work independently and identify risks" },
    { starter: "writer", tone: "iris", name: zh ? "小文" : "Alex", specialty: zh ? "起草文案、润色和整理长文" : "Draft, edit and organize long-form writing" },
  ];
}
export const identityKey = (item: Pick<Identity, "id"> | { starter: string }) =>
  "id" in item ? item.id : "starter:" + item.starter;
