import type { Language } from "../../shared/contracts.js";
import { percent } from "../format";
import {
  isOver,
  type LibraryTask,
  type LibraryTasks,
  taskState,
} from "./libraryTasks";
import {
  announcement,
  baseName,
  phaseText,
  taskSubject,
  taskSummary,
  taskTitle,
  wholeSeconds,
} from "./libraryTaskText";

export interface LibraryTaskListProps {
  library: LibraryTasks;
  language: Language;
  onError: (error: unknown) => void;
}

/** Running, waiting and finished library tasks, the running ones first. */
export function LibraryTaskList({
  library,
  language,
  onError,
}: LibraryTaskListProps) {
  const zh = language === "zh-CN";
  const { tasks } = library;
  return (
    <>
      <div className="sr-only" role="status" aria-atomic="false">
        {tasks.map((task) => (
          <p key={task.id}>{announcement(task, language)}</p>
        ))}
      </div>
      {tasks.length > 0 && (
        <section
          className="sci-tasks"
          aria-label={zh ? "知识库任务" : "Library tasks"}
        >
          {tasks
            .filter((task) => !isOver(task))
            .map((task) => (
              <RunningTask
                key={task.id}
                task={task}
                language={language}
                onCancel={() => void library.cancel(task).catch(onError)}
              />
            ))}
          {library.unreachable && (
            <p className="sci-task-note">
              {zh
                ? "暂时读不到任务进度，正在重试。"
                : "The progress cannot be read at the moment. Trying again."}
            </p>
          )}
          {tasks.filter(isOver).map((task) => (
            <FinishedTask
              key={task.id}
              task={task}
              language={language}
              onRestart={() => task.request && void library.start(task.request)}
              onDismiss={() => library.dismiss(task)}
            />
          ))}
        </section>
      )}
    </>
  );
}

function RunningTask({
  task,
  language,
  onCancel,
}: {
  task: LibraryTask;
  language: Language;
  onCancel: () => void;
}) {
  const zh = language === "zh-CN";
  const title = taskTitle(task, language);
  const running = taskState(task) === "running";
  const { done, total, ingested, skipped, failed } = task.job?.progress ?? {};
  const share = running ? percent(done, total) : null;
  const number = (value: number | undefined) =>
    (value ?? 0).toLocaleString(language);
  const counts = [
    ...(ingested !== undefined
      ? [
          zh ? `已导入 ${number(ingested)}` : `${number(ingested)} imported`,
          zh
            ? `已在库中 ${number(skipped)}`
            : `${number(skipped)} already there`,
        ]
      : []),
    ...(failed !== undefined
      ? [zh ? `失败 ${number(failed)}` : `${number(failed)} failed`]
      : []),
  ];
  const amount = `${number(done)} / ${number(total)}`;
  return (
    <div className="sci-task" role="group" aria-label={title}>
      <TaskHead task={task} language={language}>
        <button
          type="button"
          className="sci-mini-btn"
          disabled={!task.job || task.job.cancel_requested}
          onClick={onCancel}
        >
          {zh ? "取消" : "Cancel"}
        </button>
      </TaskHead>
      <div className="sci-task-line">
        {running && <span className="spinner" aria-hidden="true" />}
        <span className="sci-task-phase">{phaseText(task, language)}</span>
        {running && <span>{wholeSeconds(task.job?.elapsed_ms)}</span>}
      </div>
      {share !== null && (
        <div
          className="sci-task-bar"
          role="progressbar"
          aria-label={title}
          aria-valuemin={0}
          aria-valuemax={total}
          aria-valuenow={done}
          aria-valuetext={amount}
        >
          <span style={{ width: `${share}%` }} />
        </div>
      )}
      {running && (share !== null || counts.length > 0) && (
        <div className="sci-task-line">
          <span className="sci-task-phase">{counts.join(" · ")}</span>
          {share !== null && <span>{amount}</span>}
        </div>
      )}
    </div>
  );
}

function FinishedTask({
  task,
  language,
  onRestart,
  onDismiss,
}: {
  task: LibraryTask;
  language: Language;
  onRestart: () => void;
  onDismiss: () => void;
}) {
  const summary = taskSummary(task, language);
  return (
    <div
      className={`sci-task ${summary.tone}`}
      role="group"
      aria-label={taskTitle(task, language)}
    >
      <TaskHead task={task} language={language}>
        <button
          type="button"
          className="sci-mini-btn"
          aria-label={language === "zh-CN" ? "关闭" : "Dismiss"}
          onClick={onDismiss}
        >
          ×
        </button>
      </TaskHead>
      <p className="sci-task-text">{summary.text}</p>
      {summary.lists?.map((list) => (
        <details key={list.label} className="sci-task-details">
          <summary>{list.label}</summary>
          <ul tabIndex={0} aria-label={list.label}>
            {list.items.map((item, index) => (
              <li key={index}>
                {item.source && <strong>{baseName(item.source)}</strong>}
                <span>{item.reason}</span>
                {item.source && <small>{item.source}</small>}
              </li>
            ))}
          </ul>
          {list.note && <p className="sci-task-note">{list.note}</p>}
        </details>
      ))}
      {summary.again && task.request && (
        <button
          type="button"
          className="sci-mini-btn primary"
          onClick={onRestart}
        >
          {summary.again}
        </button>
      )}
    </div>
  );
}

function TaskHead({
  task,
  language,
  children,
}: {
  task: LibraryTask;
  language: Language;
  children: React.ReactNode;
}) {
  const subject = taskSubject(task, language);
  return (
    <div className="sci-card-head">
      <div className="sci-task-title">
        <strong>{taskTitle(task, language)}</strong>
        {subject && <span title={subject}>{subject}</span>}
      </div>
      {children}
    </div>
  );
}
