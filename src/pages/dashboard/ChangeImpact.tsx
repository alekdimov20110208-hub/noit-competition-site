import { ArrowRight } from "lucide-react";
import { useState } from "react";
import { AppLink } from "../../components/AppLink.tsx";
import { EmptyState } from "../../components/EmptyState.tsx";
import { getChangeCoordinationState } from "../../domain/changeCoordination.ts";
import { TASK_STATUS_MESSAGE_KEYS } from "../../domain/labels.ts";
import { getDeadlineTiming } from "../../domain/taskTiming.ts";
import { useI18n } from "../../i18n/index.ts";
import { changeHref, createTaskHref, eventHref } from "../../routes.ts";
import type {
  RemoteChange,
  ChangeError,
  ChangeImpactTask,
} from "../../services/changes.ts";
import type { TaskEvent } from "../../services/RemoteWorkspaceService.ts";
import { ChangeReadNotice } from "./ChangeReadNotice.tsx";

const CHANGE_PREVIEW_LIMIT = 1;

export function ChangeImpact({
  memberView,
  changes,
  error,
  event,
  now,
  onNavigate,
  onOpenTask,
  onRefresh,
}: {
  memberView?: boolean;
  changes: RemoteChange[] | null;
  error: ChangeError | null;
  event: TaskEvent;
  now: Date;
  onNavigate: (path: string) => void;
  onOpenTask: (taskId: string) => void;
  onRefresh: () => void;
}) {
  const {
    t,
    plural,
    formatNumber,
    formatTaskDeadline,
    formatDateTime,
    formatRelativeDate,
  } = useI18n(event.timezone);
  const [expanded, setExpanded] = useState(false);
  const preview = changes?.slice(0, CHANGE_PREVIEW_LIMIT) ?? [];
  const overflow = changes?.slice(CHANGE_PREVIEW_LIMIT) ?? [];
  const readState = error
    ? "error"
    : changes === null
      ? "loading"
      : changes.length
        ? "populated"
        : "empty";

  function renderAffectedTask(task: ChangeImpactTask, change: RemoteChange) {
    return (
      <li key={task.id}>
        <AppLink
          href={createTaskHref(task.id, event.id)}
          onNavigate={() => onOpenTask(task.id)}
          className="change-impact__task"
          data-affected-task-id={task.id}
          data-task-focus-key={`change:${change.id}:affected:${task.id}`}
        >
          <span>
            <strong>{task.title}</strong>
            <small>
              {task.assignedMember?.name ?? t("common.unassigned")}
              {" · "}
              <span data-status={task.status}>
                {t(TASK_STATUS_MESSAGE_KEYS[task.status])}
              </span>
            </small>
          </span>
          <ArrowRight size={16} aria-hidden="true" />
        </AppLink>
      </li>
    );
  }

  function renderChange(change: RemoteChange) {
    // Overflow records already have a disclosure. A single closed ancestor lets
    // App's existing remount focus fallback reach a visible summary.
    const compactWork = change.id === preview[0]?.id;
    const datedTasks = change.affectedTasks.filter(
      (task) => task.status !== "completed" && task.deadline !== null,
    );
    const checkpoint =
      datedTasks.find(
        (task) => getDeadlineTiming(task.deadline!, now) !== "overdue",
      ) ?? datedTasks[0];
    return (
      <article
        className="change-impact__entry"
        key={change.id}
        data-change-id={change.id}
      >
        <header className="change-impact__change-heading">
          <div className="change-impact__identity">
            <h3>
              <AppLink
                className="change-impact__title-link"
                href={changeHref(event.id, change.id)}
                onNavigate={onNavigate}
              >
                {change.title}
              </AppLink>
            </h3>
            <span className="change-impact__state">
              {t(`change.state.${getChangeCoordinationState(change)}`)}
            </span>
          </div>
          {change.context && (
            <p className="change-impact__excerpt">{change.context}</p>
          )}
        </header>
        <div className="change-impact__details">
          <section
            className="change-impact__decision"
            data-recorded={change.decision !== null}
          >
            <strong>{t("change.decision")}</strong>
            <p className="change-impact__excerpt">
              {change.decision?.text ?? t("change.decision.empty")}
            </p>
          </section>
          <div className="change-impact__assignment">
            <div className="change-impact__meta">
              <span>{t("change.owner")}</span>
              <strong>
                {change.responseOwner?.name ?? t("change.noOwner")}
              </strong>
              <span className="change-impact__updated">
                {t("change.updated")}:{" "}
                <time dateTime={change.updatedAt}>
                  {formatDateTime(change.updatedAt)}
                </time>
              </span>
            </div>
            {checkpoint && (
              <AppLink
                href={createTaskHref(checkpoint.id, event.id)}
                onNavigate={() => onOpenTask(checkpoint.id)}
                className="change-impact__checkpoint"
                data-task-focus-key={`change:${change.id}:checkpoint:${checkpoint.id}`}
              >
                <span>{t("dashboard.changes.nextCheckpoint")}</span>
                <strong>{checkpoint.title}</strong>
                <time dateTime={checkpoint.deadline!}>
                  {formatRelativeDate(checkpoint.deadline!, now)} ·{" "}
                  {formatTaskDeadline(
                    checkpoint.deadline!,
                    checkpoint.deadlineTime,
                  )}
                </time>
              </AppLink>
            )}
          </div>
          <section className="change-impact__response">
            <strong>{t("change.response")}</strong>
            <p className="change-impact__excerpt">
              {change.response ?? t("change.response.empty")}
            </p>
          </section>
          <section className="change-impact__work">
            <div className="change-impact__work-heading">
              <strong>{t("changes.affectedWork")}</strong>
              <span className="change-impact__affected">
                {plural(change.impact.taskCount, {
                  one: "dashboard.changes.affectedTasks.one",
                  other: "dashboard.changes.affectedTasks.other",
                })}
              </span>
            </div>
            {change.affectedTasks.length > 0 && (
              <ul className="change-impact__tasks">
                {(compactWork
                  ? change.affectedTasks.slice(0, 3)
                  : change.affectedTasks
                ).map((task) => renderAffectedTask(task, change))}
              </ul>
            )}
            {compactWork && change.affectedTasks.length > 3 && (
              <details className="change-impact__more-tasks">
                <summary>
                  <span className="change-impact__show-more">
                    {t("dashboard.attention.showMore")}
                  </span>
                  <span className="change-impact__show-less">
                    {t("dashboard.attention.showLess")}
                  </span>
                  {" · "}
                  {formatNumber(change.affectedTasks.length - 3)}
                  <span className="sr-only"> {t("changes.affectedWork")}</span>
                </summary>
                <ul className="change-impact__tasks">
                  {change.affectedTasks
                    .slice(3)
                    .map((task) => renderAffectedTask(task, change))}
                </ul>
              </details>
            )}
          </section>
          <section className="change-impact__plan-b">
            <strong>{t("change.planB")}</strong>
            <span className="change-impact__fallback-note">
              {t("change.planB.description")}
            </span>
            <p className="change-impact__excerpt">
              {change.planB ?? t("change.planB.empty")}
            </p>
          </section>
        </div>
      </article>
    );
  }
  return (
    <section
      className="change-impact"
      data-brief-state={readState}
      aria-labelledby="change-impact-title"
      aria-busy={(changes === null && !error) || undefined}
    >
      <header className="dashboard-section-heading dashboard-section-heading--action">
        <div>
          <p className="change-impact__eyebrow">
            {t("dashboard.changes.eyebrow")}
          </p>
          <h2 id="change-impact-title">{t("dashboard.changes.title")}</h2>
        </div>
        <button
          className="text-button"
          type="button"
          onClick={() => onNavigate(eventHref(event.id, "/changes"))}
        >
          {t("dashboard.changes.open")}
          <ArrowRight size={15} aria-hidden="true" />
        </button>
      </header>
      <div className="change-impact__body">
        {memberView && (
          <p className="member-change-help">{t("member.changeHelp")}</p>
        )}
        {error || changes === null ? (
          <div className="change-impact__read-state">
            <ChangeReadNotice error={error} onRetry={onRefresh} />
            {!error && (
              <div className="change-impact__skeleton" aria-hidden="true">
                <span />
                <span />
                <span />
              </div>
            )}
          </div>
        ) : !changes.length ? (
          <EmptyState
            title={t("dashboard.changes.empty.title")}
            description={t("dashboard.changes.empty.description")}
          />
        ) : (
          <div className="change-impact__list">
            {preview.map(renderChange)}
            {overflow.length > 0 && (
              <details
                className="dashboard-overflow"
                open={expanded}
                onToggle={(event) => setExpanded(event.currentTarget.open)}
              >
                <summary className="dashboard-overflow__summary">
                  {expanded
                    ? t("dashboard.changes.collapse")
                    : plural(overflow.length, {
                        one: "dashboard.changes.expand.one",
                        other: "dashboard.changes.expand.other",
                      })}
                </summary>
                <div className="dashboard-overflow__content">
                  {overflow.map(renderChange)}
                </div>
              </details>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
