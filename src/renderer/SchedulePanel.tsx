import type { ScheduleSummary } from "../shared/contracts.js";
import { useConfirm } from "./ui/index.js";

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
  labels?: Partial<SchedulePanelCopy>;
  copy?: Partial<SchedulePanelCopy>;
}

export interface SchedulePanelCopy {
  ariaLabel: string;
  title: string;
  empty: string;
  local: string;
  every: string;
  minutes: string;
  enabled: string;
  disabled: string;
  next: string;
  runNow: string;
  edit: string;
  enable: string;
  disable: string;
  delete: string;
  deleteConfirm: (name: string) => string;
  scheduleName: string;
  template: string;
}

export const defaultSchedulePanelCopy: SchedulePanelCopy = {
  ariaLabel: "Scheduler",
  title: "Automations",
  empty: "No scheduled runs.",
  local: "local",
  every: "every",
  minutes: "min",
  enabled: "enabled",
  disabled: "disabled",
  next: "Next",
  runNow: "Run now",
  edit: "Edit",
  enable: "Enable",
  disable: "Disable",
  delete: "Delete",
  deleteConfirm: (name) => "Delete " + name + "?",
  scheduleName: "Schedule name",
  template: "Template",
};

/** Scheduler surface. Edit/toggle/delete remain explicit until Host methods exist. */
export function SchedulePanel({
  schedules,
  onRun,
  onRequest,
  onChanged,
  labels,
  copy,
}: SchedulePanelProps) {
  const text = { ...defaultSchedulePanelCopy, ...labels, ...copy };
  const { confirm, dialog: confirmDialog } = useConfirm();
  const mutate = async (
    method: "updateSchedule" | "toggleSchedule" | "deleteSchedule",
    schedule: ScheduleSummary,
  ) => {
    if (!onRequest) return;
    if (
      method === "deleteSchedule" &&
      !(await confirm({
        title: text.deleteConfirm(schedule.name),
        danger: true,
      }))
    )
      return;
    const params =
      method === "updateSchedule"
        ? {
            scheduleId: schedule.id,
            name:
              window.prompt(text.scheduleName, schedule.name)?.trim() ||
              schedule.name,
            template:
              window.prompt(text.template, schedule.template)?.trim() ||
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
    <section
      className="product-panel schedule-panel"
      aria-label={text.ariaLabel}
    >
      {confirmDialog}
      <div className="product-panel-head">
        <div>
          <span className="eyebrow">SCHEDULER</span>
          <h2>{text.title}</h2>
        </div>
      </div>
      {schedules.length === 0 && (
        <p className="panel-empty-text">{text.empty}</p>
      )}
      <div className="product-list">
        {schedules.map((schedule) => (
          <article className="product-row" key={schedule.id}>
            <div>
              <strong>{schedule.name}</strong>
              <small>
                {schedule.expression
                  ? `${schedule.expression} · ${schedule.timezone ?? text.local}`
                  : `${text.every} ${Math.round(schedule.intervalMs / 60000)} ${text.minutes}`}{" "}
                · {schedule.enabled ? text.enabled : text.disabled}
              </small>
              {schedule.nextRunAt && (
                <small>
                  {text.next}: {new Date(schedule.nextRunAt).toLocaleString()}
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
                {schedule.enabled ? text.disable : text.enable}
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
