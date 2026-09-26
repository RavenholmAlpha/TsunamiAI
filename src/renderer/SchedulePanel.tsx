import type { ScheduleSummary } from "../shared/contracts.js";

export function getDisabledScheduleActions(): readonly string[] {
  return [];
}
export interface SchedulePanelProps {
  schedules: ScheduleSummary[];
  onRun: (scheduleId: string) => Promise<void>;
  onRequest?: (
    method: "updateSchedule" | "toggleSchedule" | "deleteSchedule",
    params: Record<string, unknown>,
  ) => Promise<unknown>;
  onChanged?: () => Promise<void>;
}

/** Scheduler surface. Edit/toggle/delete remain explicit until Host methods exist. */
export function SchedulePanel({
  schedules,
  onRun,
  onRequest,
  onChanged,
}: SchedulePanelProps) {
  const mutate = async (
    method: "updateSchedule" | "toggleSchedule" | "deleteSchedule",
    schedule: ScheduleSummary,
  ) => {
    if (!onRequest) return;
    if (
      method === "deleteSchedule" &&
      !window.confirm(`Delete ${schedule.name}?`)
    )
      return;
    const params =
      method === "updateSchedule"
        ? {
            scheduleId: schedule.id,
            name:
              window.prompt("Schedule name", schedule.name)?.trim() ||
              schedule.name,
            template:
              window.prompt("Template", schedule.template)?.trim() ||
              schedule.template,
            intervalMs: schedule.intervalMs,
          }
        : method === "toggleSchedule"
          ? { scheduleId: schedule.id, enabled: !schedule.enabled }
          : { scheduleId: schedule.id };
    await onRequest(method, params);
    await onChanged?.();
  };
  return (
    <section className="product-panel schedule-panel" aria-label="Scheduler">
      <div className="product-panel-head">
        <div>
          <span className="eyebrow">SCHEDULER</span>
          <h2>Automations</h2>
        </div>
      </div>
      {schedules.length === 0 && (
        <p className="panel-empty-text">No scheduled runs.</p>
      )}
      <div className="product-list">
        {schedules.map((schedule) => (
          <article className="product-row" key={schedule.id}>
            <div>
              <strong>{schedule.name}</strong>
              <small>
                {schedule.expression
                  ? `${schedule.expression} · ${schedule.timezone ?? "local"}`
                  : `every ${Math.round(schedule.intervalMs / 60000)} min`}{" "}
                · {schedule.enabled ? "enabled" : "disabled"}
              </small>
              {schedule.nextRunAt && (
                <small>
                  Next: {new Date(schedule.nextRunAt).toLocaleString()}
                </small>
              )}
            </div>
            <div className="product-row-actions">
              <button
                disabled={!schedule.enabled || !schedule.nextRunAt}
                onClick={() => void onRun(schedule.id)}
              >
                Run now
              </button>
              <button
                disabled={!onRequest}
                onClick={() => void mutate("updateSchedule", schedule)}
              >
                Edit
              </button>
              <button
                disabled={!onRequest}
                onClick={() => void mutate("toggleSchedule", schedule)}
              >
                {schedule.enabled ? "Disable" : "Enable"}
              </button>
              <button
                className="danger"
                disabled={!onRequest}
                onClick={() => void mutate("deleteSchedule", schedule)}
              >
                Delete
              </button>
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}
