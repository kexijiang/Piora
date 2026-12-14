/** Serializable contracts shared by the studio, mobile companion and runner. */
export const appIcons = ["book", "code", "chart", "device", "list", "pen", "files", "spark", "branch", "team", "calendar", "story"] as const;
export type AppIcon = typeof appIcons[number];
export const fieldTypes = ["text", "multiline", "number", "date", "choice"] as const;
export type FieldKind = typeof fieldTypes[number];
export interface Field {
  name: string;
  kind: FieldKind;
  required?: boolean;
  hint?: string;
  initial?: string;
  choices?: string[];
  /** Numeric fields such as unit prices can opt out of totals. */
  total?: boolean;
  /** Optional input restrictions. Existing numeric fields stay unrestricted. */
  whole?: boolean;
  nonnegative?: boolean;
}
export type Values = Record<string, string>;
export const stepTypes = ["text", "search", "record", "confirm", "prompt", "agent", "check", "harmony", "calculate", "report"] as const;
export type StepKind = typeof stepTypes[number];
export const comparisons = ["eq", "neq", "contains", "excludes", "empty", "present", "gt", "gte", "lt", "lte"] as const;
export interface Condition {
  /** One named input, a prior step output, @last, @event, or @date. No scripts. */
  slot: string;
  op: typeof comparisons[number];
  value?: string;
}
export interface Step {
  kind: StepKind;
  title: string;
  /** Template. For check steps this is a relative file path. */
  text: string;
  /** Required final foreground checks in the admitted agent session. */
  checks?: string[];
  /** Optional literal substring in the checked file. */
  contains?: string;
  /** Optional named numeric column evaluated from form fields before a record is saved. */
  column?: string;
  when?: Condition;
  /** A label, e.g. "editor". Real identities and model bindings stay on this computer. */
  role?: string;
}
/** No project root, credential, memory grant, trigger or record may be imported from a blueprint. */
export interface Blueprint {
  title: string;
  description: string;
  icon: AppIcon;
  fields: Field[];
  steps: Step[];
}
export interface ModelChoice {
  identity?: string;
  /** Empty selects the assistant or project default. */
  model?: string;
  strategy: "default" | "economy" | "context";
}
export interface RecentScope {
  limit:number;
  fields:string[];
  note:boolean;
}
export interface Binding extends ModelChoice {
  /** Local opt-in. Without it the recent record slot is always []. */
  recent?:RecentScope;
  project?: string;
  roles?: (ModelChoice & { name: string })[];
  /** Limits admission of model steps, including retries. One tool-using step can span many calls. */
  budget: number;
  sources: string[];
  sourceSession?: string;
  language: "zh-CN" | "en";
}
export interface AppVersion {
  id: string;
  spec: Blueprint;
  binding: Binding;
  revision: number;
  updated: number;
}
export interface Agenda {
  date: string;
  title?: string;
  status?: string;
  done?: string;
}
export type AgendaPeriod = "late" | "today" | "week";
export interface AgendaPage {
  today: string;
  active: AgendaPeriod;
  counts: Record<AgendaPeriod,number>;
  offset: number;
  limit: number;
  rows: {
    appId: string; id: string; title: string; day: string; status?: string;
    appRevision: number; agendaRevision: number; entryRevision: number; clipped?: boolean;
  }[];
}
export interface CalendarDay { day: string; count: number; title: string }
export interface StudioApp extends AppVersion {
  /** A recovered app starts archived and receives no previous grants. */
  restoredAt?: number;
  /** Home preferences are local. A separate temporary phone grant can expose a narrow agenda projection. */
  agenda?: Agenda;
  agendaRevision?: number;
  insight?: import("./insight-options.ts").InsightSettings;
  insightRevision?: number;
  pinned: boolean;
  archived: boolean;
  /** Archiving invalidates an active mobile grant even when the same version is restored. */
  shareEpoch?: number;
}
/** Plain link to a row in a completed Studio result. Never a tool receipt. */
export interface TableOrigin {
  runId: string;
  table: number;
  row: number;
  edited?: true;
}
export interface Entry {
  fromTable?: TableOrigin;
  id: string;
  appId: string;
  revision: number;
  created: number;
  updated: number;
  values: Values;
  note: string;
  runId?: string;
}
export interface EntryPage {
  days?: CalendarDay[];
  rows: Entry[];
  count: number;
  snapshot: number;
  totals: { name: string; sum: number|string; count: number; mean?: string }[];
  invalidTotals?: string[];
  groups: { label: string; count: number }[];
  undo?: TableAction;
}
export interface TableAction {
  key: string;
  type: "create" | "edit" | "delete" | "import" | "move" | "phone";
  count: number;
  at: number;
}
export interface IncomingEntry { values: Values; note?: string; created?: number }
export interface ImportPreview {
  token?: string;
  recovered?: boolean;
  snapshot: number;
  count: number;
  duplicates: number;
  invalid: number;
  errors: { row: number; message: string }[];
  sample: IncomingEntry[];
}
export type ProofKind = "local" | "model" | "command" | "source" | "device" | "human";
export interface Proof {
  kind: ProofKind;
  label: string;
  detail?: string;
  sourceId?: string;
  /** Position of this exact excerpt in its search step output. Numbers are unique within one run. */
  citation?: { number: number; start: number; length: number };
  /** Stable reference to the observed version, never a path to open on trust. */
  digest?: string;
  at?: number;
}
export interface Citations {
  /** Offsets refer to this attempt's plain-text output, in UTF-16 code units. */
  spans: { at: number; number: number }[];
  unmatched?: number[];
  unnumbered?: boolean;
  overflow?: boolean;
}
export interface Usage {
  model: string;
  tokens: number;
  /** One agent attempt may include multiple model responses. */
  partialTokens?: boolean;
  /** Known subtotal only, never a replacement for a complete cost. */
  partialCost?: number;
  cost?: number;
}
export type UsageKind = "design" | "research" | "extract" | "prompt" | "agent";
export interface UsageTotals {
  records:number;
  tokens:number;
  unreported:number;
  unpriced:number;
  estimated?:number;
}
export interface UsageReport {
  totals: UsageTotals;
  daily: (UsageTotals & {date:string})[];
  models: (UsageTotals & {model:string})[];
  sources: (UsageTotals & {kind:UsageKind;appId?:string})[];
  latest: (Usage & {kind:UsageKind;at:number;runId?:string;appId?:string;index?:number})[];
}
export interface Attempt {
  verification?: import("./verification/checks.ts").Verification;
  index: number;
  state: "running" | "waiting" | "done" | "failed" | "interrupted" | "cancelled" | "skipped";
  started: number;
  ended?: number;
  output: string;
  error?: string;
  proofs: Proof[];
  citations?: Citations;
  sessionId?: string;
  commandId?: string;
  usage?: Usage;
}
export type RunState = "queued" | "running" | "paused" | "waiting" | "failed" | "interrupted" | "completed" | "cancelled";
export type Origin = "manual" | "trigger" | "mobile";
export interface Relay {
  field: string;
  sourceRevision: number;
  mode: "review" | "local";
  mobileInput?: boolean;
  reviewedAt?: number;
  edited?: boolean;
}
export interface Run {
  batch?: import("./batches/contracts.ts").BatchTag;
  /** Kept on the child even when the original receipt is later removed. */
  relay?: Relay;
  /** An answer to a normal desktop run may also come from a paired phone. */
  mobileInput?: boolean;
  id: string;
  app: AppVersion;
  inputs: Values;
  origin: Origin;
  ruleId?: string;
  event?: string;
  state: RunState;
  cursor: number;
  revision: number;
  started: number;
  updated: number;
  attempts: Attempt[];
  pauseRequested?: boolean;
  /** Budget extensions apply to this run alone. */
  extraBudget?: number;
  reason?: string;
}
export interface RunSummary extends Pick<Run, "id" | "state" | "origin" | "cursor" | "started" | "updated" | "revision" | "reason" | "ruleId" | "batch"> {
  appId: string;
  /** Read projection for an unstarted row behind a release gate or another task. */
  batchBlocked?: boolean;
  skipped?: number[];
  relay?: boolean;
  /** Correlate an active chat with its owning Studio run on the desktop only. */
  agentSession?: string;
  title: string;
  icon: AppIcon;
  step: string;
  total: number;
  preview: string;
  tokens: number;
  cost?: number;
}
export type Control = "pause" | "resume" | "cancel" | "answer" | "retry" | "extend" | "approve";
export type SourceType = "note" | "file" | "chat" | "upload";
export interface Source {
  id: string;
  kind: SourceType;
  title: string;
  revision: number;
  updated: number;
  size: number;
  digest: string;
  fileDigest?: string;
  project?: string;
  path?: string;
  sessionId?: string;
}
export interface Passage {
  sourceId: string;
  title: string;
  digest: string;
  offset: number;
  text: string;
}
export type Trigger = {
  kind: "time";
  frequency: "hourly" | "daily" | "weekdays" | "weekly";
  time: string;
  timezone: string;
} | {
  kind: "file";
  path: string;
} | {
  kind: "source";
  sourceId: string;
} | {
  kind: "entries";
  appId: string;
} | {
  kind: "completed";
  appId: string;
  sourceRevision: number;
  field: string;
  mode: Relay["mode"];
} | {
  kind: "git" | "harmony";
};
export interface Rule {
  id: string;
  appId: string;
  appRevision: number;
  revision: number;
  name: string;
  enabled: boolean;
  inputs: Values;
  trigger: Trigger;
  created: number;
  next?: number;
  last?: number;
  dayLimit: number;
  observed?: string;
  /** Server-derived journal routing and completion-time high-water mark. */
  scenario?: { fields: string[]; through: number };
  issue?: string;
}
export type CompletionTrigger = Extract<Trigger,{kind:"completed"}>;
export interface RuleView extends Rule {
  pending?: { count: number; runId: string; problem?: string };
  inFlight?: string;
}
export interface RemovalImpact {
  versions: number;
  entries: number;
  tasks: number;
  unfinished: number;
  rules: number;
  watchers: number;
  token: string;
}
export interface StudioState {
  batchReview?: { count:number; recent:import("./batches/contracts.ts").BatchHeader[] };
  apps: StudioApp[];
  sources: Source[];
  runs: RunSummary[];
  open: RunSummary[];
  rules: RuleView[];
  desktop: boolean;
  phone?: "off" | "pairing" | "pending" | "active";
  identities: { id: string; name: string; specialty: string }[];
  today: UsageTotals & { date: string; count: number; completed: number; attention: number; hasUsage:boolean };
}
export interface ContextSeed {
  text: string;
  reply?: string;
  sessionId?: string;
  project?: string;
  title?: string;
}
export interface Handoff {
  runId: string;
  revision: number;
  field: string;
}
export interface RelatedRun extends Pick<RunSummary,"id" | "title" | "state" | "started"> {
  field: string;
  verbatim: boolean;
}
export interface RunDetail extends Run {
  batchBlocked?: boolean;
  parent?: RelatedRun;
  children?: RelatedRun[];
  moreChildren?: boolean;
}
export interface RunRequest {
  handoff?: Handoff;
  appId: string;
  revision: number;
  key: string;
  inputs: Values;
}
export const modelStep = (kind: StepKind) => kind === "prompt" || kind === "agent";
export const terminal = (state: RunState) => state === "completed" || state === "cancelled";
export const needsAttention = (state: RunState) => ["waiting", "interrupted", "failed", "paused"].includes(state);
