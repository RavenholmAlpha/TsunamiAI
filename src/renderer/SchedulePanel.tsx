import { useState } from "react";
import type { ProviderConfig, ScheduleSummary } from "../shared/contracts.js";
import { formatClock, formatDateTime, formatDuration } from "./format.js";
import { GoalScheduleFormDialog } from "./GoalScheduleFormDialog.js";
import { Button, EmptyState, StatusBadge, useConfirm } from "./ui/index.js";

export function getDisabledScheduleActions(): readonly string[] {
  return [];
}

/** Permission modes are enums; the UI never prints the raw value. */
function permissionModeLabel(mode: string | undefined, zh: boolean): string {
  const labels: Record<string, [string, string]> = {
    ask: ["每次询问", "Ask every time"],
    auto: ["自动放行", "Auto allow"],
    full: ["完全访问", "Full access"],
    yolo: ["免确认", "Unrestricted"],
  };
  if (!mode) return zh ? "权限未知" : "Unknown permission";
  return labels[mode]?.[zh ? 0 : 1] ?? (zh ? "权限未知" : "Unknown permission");
}

/** "20 步 · 100k tokens · 15m · 2 并发" for a set of execution limits. */
function limitsSummary(
  limits:
    | { steps?: number; tokens?: number; timeMs?: number; concurrency?: number }
    | undefined,
  zh: boolean,
): string {
  if (!limits) return zh ? "未声明限制" : "No declared limits";
  const parts: string[] = [];
  if (typeof limits.steps === "number")
    parts.push(zh ? `${limits.steps} 步` : `${limits.steps} steps`);
  if (typeof limits.tokens === "number")
    parts.push(
      `${limits.tokens >= 1000 ? `${Math.round(limits.tokens / 1000)}k` : limits.tokens} tokens`,
    );
  if (typeof limits.timeMs === "number")
    parts.push(formatDuration(limits.timeMs));
  if (typeof limits.concurrency === "number")
    parts.push(
      zh ? `${limits.concurrency} 并发` : `${limits.concurrency} parallel`,
    );
  return parts.length > 0
    ? parts.join(" · ")
    : zh
      ? "未声明限制"
      : "No declared limits";
}

const WEEKDAYS: Record<string, [string, string]> = {
  "0": ["周日", "Sunday"],
  "1": ["周一", "Monday"],
  "2": ["周二", "Tuesday"],
  "3": ["周三", "Wednesday"],
  "4": ["周四", "Thursday"],
  "5": ["周五", "Friday"],
  "6": ["周六", "Saturday"],
};

/** One plain-language sentence for the common five-field cron shapes. */
function describeCron(expression: string, zh: boolean): string {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) return "";
  const [minute, hour, dayOfMonth, month, dayOfWeek] = fields as [
    string,
    string,
    string,
    string,
    string,
  ];
  const step = (value: string) => /^\*\/(\d+)$/.exec(value)?.[1];
  const minuteStep = step(minute);
  const hourStep = step(hour);
  const at = (m: string, h: string) =>
    `${h.padStart(2, "0")}:${m.padStart(2, "0")}`;
  if (
    minuteStep &&
    hour === "*" &&
    dayOfMonth === "*" &&
    month === "*" &&
    dayOfWeek === "*"
  )
    return zh ? `每 ${minuteStep} 分钟` : `every ${minuteStep} minutes`;
  if (
    hourStep &&
    minute !== "*" &&
    dayOfMonth === "*" &&
    month === "*" &&
    dayOfWeek === "*"
  )
    return zh
      ? `每 ${hourStep} 小时，第 ${minute} 分`
      : `every ${hourStep} hours at :${minute.padStart(2, "0")}`;
  if (minute === "*" || hour === "*") return "";
  if (dayOfMonth === "*" && month === "*" && dayOfWeek === "*")
    return zh ? `每天 ${at(minute, hour)}` : `daily at ${at(minute, hour)}`;
  if (dayOfMonth === "*" && month === "*" && dayOfWeek === "1-5")
    return zh
      ? `工作日 ${at(minute, hour)}`
      : `weekdays at ${at(minute, hour)}`;
  if (dayOfMonth === "*" && month === "*" && /^[0-6]$/.test(dayOfWeek)) {
    const weekday = WEEKDAYS[dayOfWeek];
    return weekday
      ? zh
        ? `每${weekday[0]} ${at(minute, hour)}`
        : `${weekday[1]}s at ${at(minute, hour)}`
      : "";
  }
  if (month === "*" && dayOfWeek === "*" && /^\d{1,2}$/.test(dayOfMonth))
    return zh
      ? `每月 ${dayOfMonth} 日 ${at(minute, hour)}`
      : `monthly on day ${dayOfMonth} at ${at(minute, hour)}`;
  return "";
}

/** The raw cron is kept; a plain-language hint sits next to it. */
function schedulePlan(
  schedule: ScheduleSummary,
  zh: boolean,
): { plan: string; hint: string } {
  if (schedule.expression)
    return {
      plan: `${schedule.expression} · ${schedule.timezone ?? (zh ? "本地时区" : "local time")}`,
      hint: describeCron(schedule.expression, zh),
    };
  return {
    plan: zh
      ? `每 ${formatDuration(schedule.intervalMs)} 运行一次`
      : `every ${formatDuration(schedule.intervalMs)}`,
    hint: "",
  };
}
export interface SchedulePanelProps {
  schedules: ScheduleSummary[];
  providers?: ProviderConfig[];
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
  providers = [],
  onRun,
  onRequest,
  onChanged,
  labels,
  copy,
}: SchedulePanelProps) {
  const text = { ...defaultSchedulePanelCopy, ...labels, ...copy };
  const zh = /[\u3400-\u9fff]/.test(text.title);
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<string>();
  const perform = async (id: string, action: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(id);
    setError(undefined);
    try {
      await action();
      await onChanged?.();
    } catch (error) {
      setError(String(error));
    } finally {
      setBusy(undefined);
    }
  };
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
    await perform(schedule.id, () => onRequest(method, params));
  };
  const now = Date.now();
  return (
    <section
      className="product-panel schedule-panel"
      aria-label={text.ariaLabel}
    >
      {confirmDialog}
      {error && <div role="alert">{error}</div>}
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
            {
              name: "permissionMode",
              label: zh
                ? "权限（受项目上限约束）"
                : "Permission (bounded by project)",
              value: editing.executionConfig?.permissionMode ?? "ask",
              options: ["ask", "auto", "full", "yolo"].map((value) => ({
                value,
                label: permissionModeLabel(value, zh),
              })),
            },
            {
              name: "providerId",
              label: zh ? "模型" : "Model",
              value: editing.executionConfig?.providerId ?? "__project__",
              options: [
                {
                  value: "__project__",
                  label: zh ? "继承项目" : "Inherit project",
                },
                ...providers.map((provider) => ({
                  value: provider.id,
                  label: provider.name + " / " + provider.modelId,
                })),
              ],
            },
            ...(["steps", "tokens", "timeMs", "concurrency"] as const).map(
              (name) => ({
                name,
                label: (
                  {
                    steps: zh ? "步骤上限" : "Step cap",
                    tokens: zh ? "Token 预算" : "Token budget",
                    timeMs: zh ? "时长上限（毫秒）" : "Time cap (ms)",
                    concurrency: zh ? "并发上限" : "Concurrency cap",
                  } as Record<string, string>
                )[name]!,
                type: "number" as const,
                value: String(
                  editing.executionConfig?.limits[name] ??
                    {
                      steps: 20,
                      tokens: 100000,
                      timeMs: 900000,
                      concurrency: 2,
                    }[name],
                ),
              }),
            ),
          ]}
          onClose={() => setEditing(undefined)}
          onSave={async (values) => {
            await onRequest("updateSchedule", {
              scheduleId: editing.id,
              name: values.name,
              template: values.template,
              intervalMs: editing.intervalMs,
              permissionMode: values.permissionMode,
              ...(values.providerId !== "__project__"
                ? { providerId: values.providerId }
                : {}),
              executionMode:
                editing.executionConfig?.executionMode ?? "trusted_local",
              limits: Object.fromEntries(
                ["steps", "tokens", "timeMs", "concurrency"].map((name) => [
                  name,
                  Number(values[name]),
                ]),
              ),
              // Editing keeps the current run state: the row's enable/disable
              // button is the only place that may stop an automation.
              enabled: editing.enabled,
            });
            await onChanged?.();
          }}
        />
      )}
      <header className="schedule-head">
        <div>
          <h2>{text.title}</h2>
          <p>
            {zh
              ? `${schedules.length} 个自动任务 · ${schedules.filter((item) => item.enabled).length} 个已启用`
              : `${schedules.length} automation${schedules.length === 1 ? "" : "s"} · ${schedules.filter((item) => item.enabled).length} enabled`}
          </p>
        </div>
      </header>
      {schedules.length === 0 && (
        <EmptyState
          className="schedule-empty"
          title={text.empty}
          description={
            zh
              ? "在上方填写要做的工作并保存。任务默认停用，确认配置后再启用。"
              : "Describe the work above and save it. Automations start disabled; enable one after review."
          }
        />
      )}
      <div className="schedule-list">
        {schedules.map((schedule) => {
          const plan = schedulePlan(schedule, zh);
          const config = schedule.executionConfig;
          const nextAt = schedule.nextRunAt
            ? Date.parse(schedule.nextRunAt)
            : Number.NaN;
          const remaining = nextAt - now;
          // Same gate as the disabled prop below; only the emphasis changes so a
          // blocked automation does not look like the primary action.
          const runnable =
            busy !== schedule.id &&
            schedule.configurationStatus !== "needs_configuration" &&
            Boolean(config) &&
            schedule.enabled &&
            Boolean(schedule.nextRunAt);
          return (
            <article className="schedule-row" key={schedule.id}>
              <div className="schedule-row-main">
                <div className="schedule-row-title">
                  <h3>{schedule.name}</h3>
                  <StatusBadge
                    status={schedule.enabled ? "success" : "idle"}
                    label={schedule.enabled ? text.enabled : text.disabled}
                  />
                </div>
                <p className="schedule-plan">
                  <code title={schedule.expression}>{plan.plan}</code>
                  {plan.hint && (
                    <span className="schedule-plan-hint">{plan.hint}</span>
                  )}
                </p>
                {schedule.nextRunAt && (
                  <p className="schedule-next">
                    <span>{text.next}</span>
                    <time
                      dateTime={schedule.nextRunAt}
                      title={formatDateTime(schedule.nextRunAt)}
                    >
                      {formatClock(schedule.nextRunAt)}
                    </time>
                    <span>
                      {Number.isFinite(remaining) && remaining > 0
                        ? zh
                          ? `${formatDuration(remaining)} 后`
                          : `in ${formatDuration(remaining)}`
                        : zh
                          ? "即将执行"
                          : "due now"}
                    </span>
                  </p>
                )}
                {schedule.configurationStatus === "needs_configuration" ? (
                  <p className="schedule-note warning">
                    {zh
                      ? "需要配置，不能自动运行"
                      : "Needs configuration; will not run"}
                  </p>
                ) : config ? (
                  <p className="schedule-config">
                    <span>
                      {config.model ?? (zh ? "项目默认模型" : "Project model")}
                    </span>
                    <span>
                      {permissionModeLabel(config.permissionMode, zh)}
                    </span>
                    <span>
                      {config.executionMode === "isolated"
                        ? zh
                          ? "隔离执行"
                          : "Isolated"
                        : zh
                          ? "可信本地"
                          : "Trusted local"}
                    </span>
                    <span>{limitsSummary(config.limits, zh)}</span>
                  </p>
                ) : (
                  <p className="schedule-note">
                    {zh
                      ? "执行配置未记录，启用前请核对"
                      : "Execution config not recorded; review before enabling"}
                  </p>
                )}
              </div>
              <div className="schedule-row-actions">
                <Button
                  type="button"
                  variant={runnable ? "primary" : "secondary"}
                  size="sm"
                  disabled={
                    busy === schedule.id ||
                    schedule.configurationStatus === "needs_configuration" ||
                    !schedule.executionConfig ||
                    !schedule.enabled ||
                    !schedule.nextRunAt
                  }
                  onClick={() =>
                    void perform(schedule.id, () => onRun(schedule.id))
                  }
                >
                  {text.runNow}
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={!onRequest}
                  onClick={() => setEditing(schedule)}
                >
                  {text.edit}
                </Button>
                <details className="schedule-more">
                  <summary aria-label={zh ? "更多操作" : "More actions"}>
                    ⋯
                  </summary>
                  <div className="schedule-more-menu" role="menu">
                    <button
                      type="button"
                      role="menuitem"
                      disabled={
                        !onRequest ||
                        busy === schedule.id ||
                        schedule.configurationStatus ===
                          "needs_configuration" ||
                        !schedule.executionConfig
                      }
                      onClick={() => void mutate("toggleSchedule", schedule)}
                    >
                      {schedule.enabled ? text.disable : text.enable}
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="danger"
                      disabled={!onRequest}
                      onClick={() => void mutate("deleteSchedule", schedule)}
                    >
                      {text.delete}
                    </button>
                  </div>
                </details>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
