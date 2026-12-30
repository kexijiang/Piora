import { configureHttpDispatcher } from "@/lib/http-dispatcher";
import { bootstrapTeamRuntime } from "@/lib/team-bootstrap";

export function registerNodeInstrumentation(): void {
  configureHttpDispatcher();
  const agentApiConfig = process.env.PIORA_AGENT_API_CONFIG;
  if (agentApiConfig) {
    void import("@/lib/agent-api/start").then(({ startAgentApi }) => startAgentApi(agentApiConfig))
      .catch(() => console.error("[piora-agent-api] Check the local Agent API configuration"));
  }
  void Promise.all([import("@/lib/analytics-telemetry"), import("@/lib/session-control-store")])
    .then(([analytics, { SessionControlStore }]) => analytics.startAnalyticsJournalReconciliation(new SessionControlStore().root))
    .catch(() => { /* Organization statistics remain optional and never block startup. */ });
  // Keep the automation/session runtime out of the instrumentation entry's
  // synchronous dependency graph. Bundling it here pulls the full agent SDK
  // into Next's startup compiler and can stall development startup. The
  // dynamic import still starts recovery as soon as the Node runtime is ready.
  void import("@/lib/automation-runtime")
    .then(({ startAutomationRuntime }) => startAutomationRuntime())
    .catch((error) => {
      console.error("[piora-automations] startup failed:", error instanceof Error ? error.message : String(error));
    });
  void bootstrapTeamRuntime().catch((error) => {
    console.error("[piora-team] startup recovery failed:", error instanceof Error ? error.message : String(error));
  });
  void import("@/lib/rpc/runtime-warmup")
    .then(({ scheduleRuntimeWarmup }) => scheduleRuntimeWarmup())
    .catch(() => { /* Background runtime warmup is best-effort and never blocks startup. */ });
}
