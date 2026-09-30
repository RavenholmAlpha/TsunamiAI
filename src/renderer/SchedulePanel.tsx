import { useState } from "react";
import type { ScheduleSummary } from "../shared/contracts.js";
import { GoalScheduleFormDialog } from "./GoalScheduleFormDialog.js";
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
  cancel?: string;
}

export const defaultSchedulePanelCopy = {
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
  cancel: "Cancel",
} satisfies SchedulePanelCopy;

/** Scheduler mutations are routed through the Host request API. */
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
  const [editing, setEditing] = useState<ScheduleSummary>();
  const mutate = async (
    method: "toggleSchedule" | "deleteSchedule",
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
      method === "toggleSchedule"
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
      {editing && onRequest && (
        <GoalScheduleFormDialog
          title={text.edit}
          cancelLabel={text.cancel ?? defaultSchedulePanelCopy.cancel}
          fields={[
            {
              name: "name",
              label: text.scheduleName,
              value: editing.name,
            },
            {
              name: "template",
              label: text.template,
              value: editing.template,
              multiline: true,
            },
          ]}
          onClose={() => setEditing(undefined)}
          onSave={async (values) => {
            await onRequest("updateSchedule", {
              scheduleId: editing.id,
              name: values.name,
              template: values.template,
              intervalMs: editing.intervalMs,
            });
            await onChanged?.();
          }}
        />
      )}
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
                {text.runNow}
              </button>
              <button
                disabled={!onRequest}
                onClick={() => setEditing(schedule)}
              >
                {text.edit}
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
                {text.delete}
              </button>
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}
