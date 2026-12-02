import { useMemo } from "react";
import type { DesktopSession, SessionEvent } from "./TaskDetail";

export interface ModelCallRow {
  phase: string;
  model: string;
  input_tokens: number;
  output_tokens: number;
  cost_usd: number;
  cache_hit?: boolean | number;
  cached_tokens?: number;
  cost_savings_usd?: number;
}

interface CostBreakdownProps {
  session: DesktopSession;
  events: SessionEvent[];
  modelCalls?: ModelCallRow[];
}

interface PhaseCostRow {
  phase: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  cacheHit: boolean;
  cachedTokens: number;
  costSavingsUsd: number;
  downgraded: boolean;
}

const PHASE_ORDER = ["analyze", "plan", "implement", "test", "review"] as const;

function formatPhaseLabel(phase: string): string {
  return phase.charAt(0).toUpperCase() + phase.slice(1);
}

function formatTokens(count: number): string {
  if (count === 0) return "0";
  if (count >= 1000) return `${(count / 1000).toFixed(1)}k`;
  return String(count);
}

function formatUsd(amount: number): string {
  if (amount === 0) return "$0.0000";
  if (amount < 0.01) return `$${amount.toFixed(5)}`;
  return `$${amount.toFixed(4)}`;
}

export function CostBreakdown({ session, events, modelCalls }: CostBreakdownProps) {
  const rows = useMemo<PhaseCostRow[]>(() => {
    const byPhase = new Map<string, PhaseCostRow>();

    const ensurePhase = (phase: string): PhaseCostRow => {
      const key = phase.toLowerCase();
      let existing = byPhase.get(key);
      if (!existing) {
        existing = {
          phase: key,
          model: session.model && session.model !== "unspecified" ? session.model : "—",
          inputTokens: 0,
          outputTokens: 0,
          costUsd: 0,
          cacheHit: false,
          cachedTokens: 0,
          costSavingsUsd: 0,
          downgraded: false,
        };
        byPhase.set(key, existing);
      }
      return existing;
    };

    // 1. Seed initial routed models from task.claimed or default phases
    for (const p of PHASE_ORDER) {
      ensurePhase(p);
    }

    if (modelCalls && modelCalls.length > 0) {
      for (const call of modelCalls) {
        const row = ensurePhase(call.phase || "implement");
        row.model = call.model || row.model;
        row.inputTokens += call.input_tokens || 0;
        row.outputTokens += call.output_tokens || 0;
        row.costUsd += call.cost_usd || 0;
        if (call.cache_hit) row.cacheHit = true;
        row.cachedTokens += call.cached_tokens || 0;
        row.costSavingsUsd += call.cost_savings_usd || 0;
      }
    } else {
      // 2. Reconstruct per-phase routing and costs from daemon events
      for (const event of events) {
        const payload = event.payload as Record<string, any>;
        if (!payload) continue;

        if (event.eventType === "task.claimed" && payload.modelsByPhase) {
          for (const [phase, modelId] of Object.entries(payload.modelsByPhase)) {
            if (typeof modelId === "string") {
              ensurePhase(phase).model = modelId;
            }
          }
        }

        if (event.eventType === "router.downgraded" && payload.phase && payload.toModel) {
          const row = ensurePhase(String(payload.phase));
          row.model = String(payload.toModel);
          row.downgraded = true;
        }

        if (event.eventType === "cost.recorded") {
          const phase = String(payload.phase || "implement");
          const row = ensurePhase(phase);
          if (payload.modelId || payload.model) {
            row.model = String(payload.modelId || payload.model);
          }
          const tokens = payload.tokens as Record<string, number> | undefined;
          if (tokens) {
            row.inputTokens += Number(tokens.input ?? 0);
            row.outputTokens += Number(tokens.outputTokens ?? tokens.output ?? 0);
          }
          const cost = Number(payload.costUsd ?? payload.costAmount ?? 0);
          row.costUsd += cost;
          if (payload.cacheHit) row.cacheHit = true;
          row.cachedTokens += Number(payload.cachedTokens ?? tokens?.cacheRead ?? 0);
          row.costSavingsUsd += Number(payload.costSavingsUsd ?? 0);
        }
      }
    }

    const ordered: PhaseCostRow[] = [];
    for (const p of PHASE_ORDER) {
      const r = byPhase.get(p);
      if (r) ordered.push(r);
    }
    for (const [key, r] of byPhase.entries()) {
      if (!(PHASE_ORDER as readonly string[]).includes(key)) {
        ordered.push(r);
      }
    }
    return ordered;
  }, [session.model, events, modelCalls]);

  const totals = useMemo(() => {
    const input = rows.reduce((sum, r) => sum + r.inputTokens, 0);
    const output = rows.reduce((sum, r) => sum + r.outputTokens, 0);
    const costFromRows = rows.reduce((sum, r) => sum + r.costUsd, 0);
    const savedUsd = rows.reduce((sum, r) => sum + r.costSavingsUsd, 0);
    const cachedCount = rows.filter((r) => r.cacheHit).length;
    const totalCost = costFromRows > 0 ? costFromRows : session.costUsd || 0;

    return { input, output, totalCost, savedUsd, cachedCount };
  }, [rows, session.costUsd]);

  return (
    <section className="workspace-tab-panel cost-breakdown-panel" role="tabpanel">
      <div className="panel-heading">
        <div>
          <h2>Per-Phase Cost Breakdown</h2>
          <p>Model routing, token usage, and prompt cache savings recorded by the daemon</p>
        </div>
        <div className="cost-summary-pills">
          {totals.savedUsd > 0 && (
            <span className="cost-cache-pill">
              Cache saved {formatUsd(totals.savedUsd)}
            </span>
          )}
          <span className="event-count">Total {formatUsd(totals.totalCost)}</span>
        </div>
      </div>

      <div className="cost-table-wrap">
        <table className="cost-table">
          <thead>
            <tr>
              <th>Phase</th>
              <th>Model</th>
              <th className="num">Input</th>
              <th className="num">Output</th>
              <th className="num">Cost</th>
              <th>Cached</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.phase}>
                <td>
                  <strong>{formatPhaseLabel(row.phase)}</strong>
                </td>
                <td>
                  <code className="cost-model-id">{row.model}</code>
                  {row.downgraded && (
                    <span className="cost-downgrade-badge" title="Downgraded by budget-aware router">
                      Budget fallback
                    </span>
                  )}
                </td>
                <td className="num" title={`${row.inputTokens.toLocaleString()} input tokens`}>
                  {formatTokens(row.inputTokens)}
                </td>
                <td className="num" title={`${row.outputTokens.toLocaleString()} output tokens`}>
                  {formatTokens(row.outputTokens)}
                </td>
                <td className="num">
                  <strong>{formatUsd(row.costUsd)}</strong>
                </td>
                <td>
                  {row.cacheHit ? (
                    <span
                      className="cost-cache-badge"
                      title={`${row.cachedTokens.toLocaleString()} cached tokens (${formatUsd(row.costSavingsUsd)} saved)`}
                    >
                      Cached
                    </span>
                  ) : (
                    <span className="cost-cache-miss">—</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td colSpan={2}>
                <strong>Session Total</strong>
              </td>
              <td className="num">
                <strong>{formatTokens(totals.input)}</strong>
              </td>
              <td className="num">
                <strong>{formatTokens(totals.output)}</strong>
              </td>
              <td className="num">
                <strong>{formatUsd(totals.totalCost)}</strong>
              </td>
              <td>
                <span className="cost-cache-summary">
                  {totals.cachedCount > 0 ? `${totals.cachedCount} phase(s)` : "—"}
                </span>
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
    </section>
  );
}
