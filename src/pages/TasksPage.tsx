import { ContextHelp } from "../components/ContextHelp.tsx";
import {
  Check,
  ChevronRight,
  Circle,
  Columns3,
  Layers3,
  List,
  ListFilter,
  Plus,
  RotateCcw,
  Search,
  Tag,
  UserRound,
} from "lucide-react";
import { useEffect, useMemo, useState, useRef, useCallback } from "react";
import {
  TaskAuthoringForm,
  type TaskAuthoringFormProps,
} from "../components/TaskAuthoringForm.tsx";
import { taskAuthoringAllowed } from "../services/taskAuthoring.ts";
import { AppLink } from "../components/AppLink.tsx";
import {
  BudoSelect,
  type BudoSelectOption,
} from "../components/BudoSelect.tsx";
import { EmptyState } from "../components/EmptyState.tsx";
import { PageHeader } from "../components/PageHeader.tsx";
import { StatusBadge } from "../components/StatusBadge.tsx";
import { TaskDrawer } from "../components/TaskDrawer.tsx";
import { RemovedTaskNotice } from "../components/RemovedTaskNotice.tsx";
import {
  TASK_PRIORITY_MESSAGE_KEYS,
  TASK_STATUS_MESSAGE_KEYS,
} from "../domain/labels.ts";
import type { Task, TaskStatus, TeamMember, Event } from "../domain/types.ts";
import type { TaskReadState } from "../services/taskReadState.ts";
import type { TaskAction } from "../services/RemoteWorkspaceService.ts";
import { taskAffordances } from "../services/taskAffordances.ts";
import { getTaskCounts, isTaskOverdue } from "../domain/workspace.ts";
import { useI18n } from "../i18n/index.ts";
import { createTaskHref, type TaskView } from "../routes.ts";
import { getInitials } from "../utils/format.ts";
import { getTaskStatusTone } from "../utils/statusTone.ts";
import {
  filterTasks,
  getTaskCategories,
  hasActiveTaskFilters,
  TASK_STATUSES,
  type TaskFilters,
} from "./tasks/helpers.ts";
import { TaskBoard } from "./tasks/TaskBoard.tsx";
import "./tasks/tasks-workspace.css";

interface TasksPageProps {
  now: Date;
  state: {
    currentEventId: string;
    events: (Pick<Event, "id" | "name"> & { timezone?: string })[];
    tasks: Task[];
    teamMembers: Pick<TeamMember, "id" | "name" | "role">[];
  };
  view: TaskView;
  onViewChange: (view: TaskView) => void;
  selectedTaskId: string | null;
  invalidTaskId: string | null;
  onOpenTask: (taskId: string) => void;
  onCloseTask: () => void;
  onNavigate?: (href: string) => void;
  onStatusChange?: (taskId: string, status: TaskStatus) => void;
  onToggleAcknowledgement?: (taskId: string) => void;
  readState?: TaskReadState;
  onRetry?: () => void;
  onTaskAction?: (taskId: string, action: TaskAction) => void;
  taskAuthoring?: Pick<TaskAuthoringFormProps, "onSave" | "onReload">;
  onAuthoringOpenChange?: (open: boolean) => void;
}

interface TaskListProps {
  now: Date;
  tasks: Task[];
  members: Pick<TeamMember, "id" | "name" | "role">[];
  timeZone?: string;
  selectedTaskId: string | null;
  onOpen: (taskId: string) => void;
}

function TaskList({
  tasks,
  members,
  selectedTaskId,
  onOpen,
  now,
  timeZone,
}: TaskListProps) {
  const { formatTaskDeadline, formatDateTime, t } = useI18n(timeZone);
  const memberById = new Map(members.map((member) => [member.id, member]));

  return (
    <div
      className="task-register"
      role="table"
      aria-label={t("tasks.table.label")}
    >
      <div className="task-register__header" role="row">
        <span role="columnheader">{t("tasks.table.task")}</span>
        <span role="columnheader">{t("tasks.table.responsibility")}</span>
        <span role="columnheader">{t("tasks.table.deadline")}</span>
        <span role="columnheader">{t("tasks.table.status")}</span>
      </div>

      {tasks.map((task) => {
        const owner = memberById.get(task.ownerId);
        const overdue = isTaskOverdue(task, now);
        const selected = selectedTaskId === task.id;

        return (
          <div
            className={`task-row ${overdue ? "task-row--overdue" : ""}`}
            data-status={task.status}
            data-priority={task.priority}
            data-selected={selected || undefined}
            role="row"
            key={task.id}
          >
            <div className="task-row__primary" role="cell">
              <AppLink
                className="task-row__link"
                href={createTaskHref(task.id)}
                onNavigate={() => onOpen(task.id)}
                data-task-focus-key={`task-list:${task.id}`}
                aria-current={selected ? "location" : undefined}
                aria-label={t("common.openTaskNamed", { title: task.title })}
              >
                {task.title}
              </AppLink>
              <div className="task-row__context">
                <span>{task.category}</span>
                {task.priority !== "normal" && (
                  <span
                    className={`task-priority task-priority--${task.priority}`}
                  >
                    {t(TASK_PRIORITY_MESSAGE_KEYS[task.priority])}
                  </span>
                )}
              </div>
            </div>

            <div className="task-responsibility" role="cell">
              <div className="task-owner">
                <span className="avatar avatar--tiny" aria-hidden="true">
                  {owner ? getInitials(owner.name) : "—"}
                </span>
                <span>{owner?.name ?? t("common.unassigned")}</span>
              </div>
              <span
                className={`task-acceptance ${task.acknowledged ? "task-acceptance--accepted" : ""}`}
              >
                {task.acknowledged ? (
                  <Check size={13} aria-hidden="true" />
                ) : (
                  <Circle size={12} aria-hidden="true" />
                )}
                {task.acknowledged
                  ? t("taskDetails.acknowledged")
                  : t("taskDetails.acknowledgementNeeded")}
              </span>
            </div>

            <div className="task-deadline" role="cell">
              <time dateTime={task.deadline}>
                {formatTaskDeadline(task.deadline, task.deadlineTime)}
              </time>
              <small className={overdue ? "task-deadline__overdue" : undefined}>
                {overdue
                  ? t("taskDetails.overdue")
                  : t("tasks.table.updated", {
                      date: formatDateTime(task.updatedAt),
                    })}
              </small>
            </div>

            <div className="task-row__status" role="cell">
              <StatusBadge
                compact
                tone={getTaskStatusTone(task.status)}
                label={t(TASK_STATUS_MESSAGE_KEYS[task.status])}
              />
            </div>

            <ChevronRight
              className="task-row__chevron"
              size={17}
              aria-hidden="true"
            />
          </div>
        );
      })}
    </div>
  );
}

export function TasksPage({
  now,
  state,
  view,
  onViewChange,
  selectedTaskId,
  invalidTaskId,
  onOpenTask,
  onCloseTask,
  onNavigate,
  onStatusChange,
  onToggleAcknowledgement,
  readState,
  onRetry,
  onTaskAction,
  taskAuthoring,
  onAuthoringOpenChange,
}: TasksPageProps) {
  const [authoring, setAuthoring] = useState<"create" | "edit" | null>(null);
  const [authoringPending, setAuthoringPending] = useState(false);
  const authoringTrigger = useRef<HTMLElement | null>(null);
  const cancelAuthoring = useCallback(() => {
    onAuthoringOpenChange?.(false);
    setAuthoring(null);
    setAuthoringPending(false);
    requestAnimationFrame(() => {
      if (authoringTrigger.current?.isConnected)
        authoringTrigger.current.focus();
    });
  }, [onAuthoringOpenChange]);
  useEffect(
    () => () => onAuthoringOpenChange?.(false),
    [onAuthoringOpenChange],
  );
  const closeDrawer = useCallback(() => {
    if (authoringPending) return;
    if (authoring) cancelAuthoring();
    else onCloseTask();
  }, [authoringPending, authoring, cancelAuthoring, onCloseTask]);
  function startAuthoring(mode: "create" | "edit") {
    onAuthoringOpenChange?.(true);
    authoringTrigger.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    setAuthoring(mode);
  }
  const timeZone = state.events.find(
    (event) => event.id === state.currentEventId,
  )?.timezone;
  const { formatNumber, plural, t } = useI18n(timeZone);
  const dataReady = !readState || readState.status === "ready";
  const remoteEmpty = readState?.status === "ready" && state.tasks.length === 0;
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<TaskStatus | "all">("all");
  const [ownerFilter, setOwnerFilter] = useState("all");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [groupByOwner, setGroupByOwner] = useState(false);
  const eventTasks = useMemo(
    () => state.tasks.filter((task) => task.eventId === state.currentEventId),
    [state.currentEventId, state.tasks],
  );
  const event = state.events.find((event) => event.id === state.currentEventId);
  const categories = useMemo(() => getTaskCategories(eventTasks), [eventTasks]);
  const filters = useMemo<TaskFilters>(
    () => ({
      search: searchQuery,
      status: statusFilter,
      ownerId: ownerFilter,
      category: categoryFilter,
    }),
    [categoryFilter, ownerFilter, searchQuery, statusFilter],
  );
  const filteredTasks = useMemo(
    () => filterTasks(eventTasks, state.teamMembers, filters, now),
    [eventTasks, filters, state.teamMembers, now],
  );
  const counts = useMemo(
    () => getTaskCounts(eventTasks, now),
    [eventTasks, now],
  );
  const selectedTask =
    eventTasks.find((task) => task.id === selectedTaskId) ?? null;
  const selectedOwner = state.teamMembers.find(
    (member) => member.id === selectedTask?.ownerId,
  );
  const remoteWorkspace = readState?.workspace;
  const remoteTask =
    remoteWorkspace?.tasks.find((task) => task.id === selectedTaskId) ?? null;
  const canAuthor =
    dataReady &&
    taskAuthoring &&
    taskAuthoringAllowed(remoteWorkspace?.events[0]);
  const affordances = taskAffordances(remoteWorkspace?.events[0], remoteTask);
  const mutation = readState?.mutation;
  const taskActionsBlocked = Boolean(
    mutation?.pending || mutation?.needsRefresh,
  );
  const movableTaskIds = new Set(
    view === "board" && onTaskAction
      ? remoteWorkspace?.tasks
          .filter(
            (task) => taskAffordances(remoteWorkspace.events[0], task).status,
          )
          .map((task) => task.id)
      : [],
  );
  const selectedMutation =
    mutation && (mutation.taskId === selectedTaskId || mutation.needsRefresh)
      ? mutation
      : null;
  const remoteControls =
    readState && onTaskAction
      ? {
          ...affordances,
          members: remoteWorkspace?.assignableMembers ?? [],
          disabled: taskActionsBlocked,
          mutation: selectedMutation,
          onAssign: (assignedMemberId: string | null) => {
            if (selectedTaskId)
              onTaskAction(selectedTaskId, {
                kind: "assignment",
                assignedMemberId,
              });
          },
          onRefresh: () => onRetry?.(),
        }
      : undefined;
  const knownMemberIds = new Set(state.teamMembers.map((member) => member.id));
  const groupedTasks =
    view === "list" && groupByOwner
      ? [
          ...state.teamMembers.map((member) => ({
            member,
            tasks: filteredTasks.filter((task) => task.ownerId === member.id),
          })),
          {
            member: null,
            tasks: filteredTasks.filter(
              (task) => !knownMemberIds.has(task.ownerId),
            ),
          },
        ].filter((group) => group.tasks.length > 0)
      : [];
  const filtersActive = hasActiveTaskFilters(filters);
  const statusOptions = useMemo<
    readonly BudoSelectOption<TaskStatus | "all">[]
  >(
    () => [
      { value: "all", label: t("tasks.filters.allStatuses") },
      ...TASK_STATUSES.map((status) => ({
        value: status,
        label: t(TASK_STATUS_MESSAGE_KEYS[status]),
      })),
    ],
    [t],
  );
  const ownerOptions = useMemo<readonly BudoSelectOption<string>[]>(
    () => [
      { value: "all", label: t("tasks.filters.allOwners") },
      ...state.teamMembers.map((member) => ({
        value: member.id,
        label: member.name,
      })),
    ],
    [state.teamMembers, t],
  );
  const categoryOptions = useMemo<readonly BudoSelectOption<string>[]>(
    () => [
      { value: "all", label: t("tasks.filters.allCategories") },
      ...categories.map((category) => ({
        value: category,
        label: category,
      })),
    ],
    [categories, t],
  );

  useEffect(() => {
    if (
      dataReady &&
      categoryFilter !== "all" &&
      !categories.includes(categoryFilter)
    ) {
      setCategoryFilter("all");
    }
  }, [categories, categoryFilter, dataReady]);

  useEffect(() => {
    if (
      dataReady &&
      ownerFilter !== "all" &&
      !state.teamMembers.some((member) => member.id === ownerFilter)
    )
      setOwnerFilter("all");
  }, [dataReady, ownerFilter, state.teamMembers]);

  function clearFilters() {
    setSearchQuery("");
    setStatusFilter("all");
    setOwnerFilter("all");
    setCategoryFilter("all");
  }

  const taskList = (
    <TaskList
      now={now}
      tasks={filteredTasks}
      members={state.teamMembers}
      selectedTaskId={selectedTaskId}
      onOpen={onOpenTask}
      timeZone={timeZone}
    />
  );

  return (
    <div
      className="page page--tasks"
      aria-busy={readState?.status === "loading" || undefined}
    >
      <div className="tasks-brief">
        {remoteWorkspace?.events[0] && (
          <p className="tasks-access">
            <span>{t("events.accessRole")}</span>
            <strong>
              {t(
                remoteWorkspace.events[0].membership.accessRole === "ORGANIZER"
                  ? "events.role.organizer"
                  : "events.role.member",
              )}
            </strong>
          </p>
        )}
        <PageHeader
          title={t("tasks.title")}
          help="statuses"
          description={
            event
              ? t("tasks.description", { event: event.name })
              : t("tasks.remote.context")
          }
          actions={
            canAuthor && (
              <button
                type="button"
                className="button button--primary"
                disabled={Boolean(mutation?.pending || mutation?.needsRefresh)}
                onClick={() => startAuthoring("create")}
              >
                <Plus size={18} aria-hidden="true" />
                {t("tasks.authoring.create")}
              </button>
            )
          }
        />
        <dl className="tasks-overview" aria-label={t("tasks.summary.label")}>
          <div>
            <dt>{t("tasks.summary.total")}</dt>
            <dd>{dataReady ? formatNumber(counts.total) : "—"}</dd>
          </div>
          <div>
            <dt>{t("tasks.summary.active")}</dt>
            <dd>{dataReady ? formatNumber(counts.active) : "—"}</dd>
          </div>
          <div>
            <dt>{t("tasks.summary.blocked")}</dt>
            <dd>{dataReady ? formatNumber(counts.blocked) : "—"}</dd>
          </div>
          <div className="tasks-overview__risk">
            <dt>{t("tasks.summary.overdue")}</dt>
            <dd>{dataReady ? formatNumber(counts.overdue) : "—"}</dd>
          </div>
        </dl>
      </div>

      {invalidTaskId && (
        <RemovedTaskNotice
          key={`${state.currentEventId}:${invalidTaskId}`}
          eventId={state.currentEventId}
          taskId={invalidTaskId}
          onClose={onCloseTask}
          onNavigate={onNavigate}
        />
      )}

      {mutation?.message && !selectedTask && (
        <div className="notice" role="alert">
          <span>{t(`tasks.actions.${mutation.message}`)}</span>
          {mutation.needsRefresh && (
            <button
              type="button"
              className="button button--secondary"
              onClick={onRetry}
            >
              {t("tasks.actions.refresh")}
            </button>
          )}
        </div>
      )}

      <div className="task-workspace">
        <section className="task-filters" aria-label={t("tasks.filters.label")}>
          <div className="task-toolbar">
            <div
              className="task-views"
              role="group"
              aria-label={t("tasks.views")}
            >
              {(["list", "board"] as const).map((option) => (
                <button
                  key={option}
                  type="button"
                  className={`button button--${view === option ? "primary" : "secondary"}`}
                  aria-pressed={view === option}
                  aria-controls="task-results"
                  onClick={() => {
                    if (view !== option) onViewChange(option);
                  }}
                >
                  {option === "list" ? (
                    <List size={17} aria-hidden="true" />
                  ) : (
                    <Columns3 size={17} aria-hidden="true" />
                  )}
                  {t(`tasks.view.${option}`)}
                </button>
              ))}
            </div>
            <ContextHelp topic="kanban" />
            <div className="task-search">
              <Search size={17} aria-hidden="true" />
              <label className="sr-only" htmlFor="task-search">
                {t("tasks.filters.search")}
              </label>
              <input
                id="task-search"
                type="search"
                value={searchQuery}
                placeholder={t("tasks.filters.searchPlaceholder")}
                autoComplete="off"
                onChange={(event) => setSearchQuery(event.target.value)}
              />
            </div>
          </div>

          <div className="task-filter-controls">
            <BudoSelect<TaskStatus | "all">
              id="status-filter"
              className={`task-filter-select ${statusFilter !== "all" ? "is-filtered" : ""}`}
              label={t("tasks.filters.status")}
              labelMode="sr-only"
              value={statusFilter}
              options={statusOptions}
              onChange={setStatusFilter}
              icon={<ListFilter size={15} aria-hidden="true" />}
              popupMinWidth={190}
            />

            <BudoSelect
              id="owner-filter"
              className={`task-filter-select task-filter-select--owner ${ownerFilter !== "all" ? "is-filtered" : ""}`}
              label={t("tasks.filters.owner")}
              labelMode="sr-only"
              value={ownerFilter}
              options={ownerOptions}
              onChange={setOwnerFilter}
              icon={<UserRound size={15} aria-hidden="true" />}
              popupMinWidth={220}
            />

            <BudoSelect
              id="category-filter"
              className={`task-filter-select task-filter-select--category ${categoryFilter !== "all" ? "is-filtered" : ""}`}
              label={t("tasks.filters.category")}
              labelMode="sr-only"
              value={categoryFilter}
              options={categoryOptions}
              onChange={setCategoryFilter}
              icon={<Tag size={15} aria-hidden="true" />}
              popupMinWidth={260}
            />

            {view === "list" && (
              <button
                type="button"
                className={`group-toggle ${groupByOwner ? "is-active" : ""}`}
                aria-pressed={groupByOwner}
                onClick={() => setGroupByOwner((current) => !current)}
              >
                <Layers3 size={15} aria-hidden="true" />{" "}
                {t("tasks.filters.groupByOwner")}
              </button>
            )}

            {filtersActive && (
              <button
                type="button"
                className="task-filters__clear"
                onClick={clearFilters}
              >
                <RotateCcw size={14} aria-hidden="true" />{" "}
                {t("tasks.filters.clear")}
              </button>
            )}
          </div>

          <div className="task-filters__result" aria-live="polite">
            {dataReady
              ? t("tasks.resultCount", {
                  visible: formatNumber(filteredTasks.length),
                  total: formatNumber(eventTasks.length),
                })
              : "—"}
          </div>
        </section>

        <div id="task-results">
          {!dataReady ? (
            <>
              {view === "list" && taskList}
              <div
                className="notice"
                role={readState?.status === "error" ? "alert" : "status"}
              >
                <span>
                  {t(
                    readState?.status === "error"
                      ? readState.error === "not-found"
                        ? "events.error.not-found"
                        : readState.error === "forbidden"
                          ? "tasks.remote.forbidden"
                          : "tasks.remote.error"
                      : "tasks.remote.loading",
                  )}
                </span>
                {readState?.status === "error" && (
                  <button
                    type="button"
                    className="button button--secondary"
                    onClick={onRetry}
                  >
                    {t("tasks.remote.retry")}
                  </button>
                )}
              </div>
            </>
          ) : view === "board" && event ? (
            <TaskBoard
              eventId={event.id}
              now={now}
              tasks={filteredTasks}
              members={state.teamMembers}
              timeZone={timeZone}
              selectedTaskId={selectedTaskId}
              onOpen={onOpenTask}
              movableTaskIds={movableTaskIds}
              moveDisabled={
                taskActionsBlocked || Boolean(selectedTask || authoring)
              }
              onMove={(taskId, status) =>
                onTaskAction?.(taskId, { kind: "status", status })
              }
            />
          ) : remoteEmpty ? (
            <EmptyState
              title={t(
                event
                  ? "tasks.remote.empty.title"
                  : "tasks.remote.noEvent.title",
              )}
              description={t(
                event
                  ? "tasks.remote.empty.description"
                  : "tasks.remote.noEvent.description",
              )}
              action={
                <button
                  type="button"
                  className="button button--secondary"
                  onClick={onRetry}
                >
                  {t("tasks.remote.retry")}
                </button>
              }
            />
          ) : filteredTasks.length === 0 ? (
            <EmptyState
              title={t("tasks.empty.title")}
              description={t("tasks.empty.description")}
              action={
                <button
                  className="button button--secondary"
                  onClick={clearFilters}
                >
                  <RotateCcw size={16} aria-hidden="true" />{" "}
                  {t("tasks.empty.clear")}
                </button>
              }
            />
          ) : groupByOwner ? (
            <div className="task-groups">
              {groupedTasks.map(({ member, tasks }) => (
                <section
                  className="task-group"
                  key={member?.id ?? "unassigned"}
                >
                  <header>
                    <span className="avatar" aria-hidden="true">
                      {member ? getInitials(member.name) : "—"}
                    </span>
                    <div>
                      <h2>{member?.name ?? t("common.unassigned")}</h2>
                      <p>
                        {plural(
                          tasks.length,
                          {
                            one: "tasks.group.assigned.one",
                            other: "tasks.group.assigned.other",
                          },
                          { role: member?.role ?? t("common.unassigned") },
                        )}
                      </p>
                    </div>
                  </header>
                  <TaskList
                    now={now}
                    tasks={tasks}
                    members={state.teamMembers}
                    selectedTaskId={selectedTaskId}
                    onOpen={onOpenTask}
                    timeZone={timeZone}
                  />
                </section>
              ))}
            </div>
          ) : (
            taskList
          )}
        </div>
        {view === "board" && !selectedTask && (
          <div
            role="status"
            className={mutation?.pending ? "notice" : "sr-only"}
          >
            {mutation?.pending
              ? t("tasks.actions.pending")
              : mutation && !mutation.message
                ? t("tasks.board.updated")
                : ""}
          </div>
        )}
      </div>

      <TaskDrawer
        now={now}
        task={selectedTask}
        owner={selectedOwner}
        onClose={closeDrawer}
        onEditDetails={
          canAuthor && remoteTask ? () => startAuthoring("edit") : undefined
        }
        authoring={
          canAuthor && authoring && (authoring === "create" || remoteTask) ? (
            <TaskAuthoringForm
              key={`${state.currentEventId}:${authoring}:${authoring === "edit" ? remoteTask?.id : "new"}`}
              task={authoring === "edit" ? remoteTask! : undefined}
              members={remoteWorkspace?.assignableMembers ?? []}
              blocked={Boolean(mutation?.needsRefresh)}
              onSave={taskAuthoring.onSave}
              onReload={taskAuthoring.onReload}
              onCancel={cancelAuthoring}
              onPending={setAuthoringPending}
              onSuccess={(task) => {
                clearFilters();
                cancelAuthoring();
                if (authoring === "create") onOpenTask(task.id);
              }}
            />
          ) : undefined
        }
        onStatusChange={
          onTaskAction
            ? (taskId, status) =>
                onTaskAction(taskId, { kind: "status", status })
            : onStatusChange
        }
        onToggleAcknowledgement={
          onTaskAction
            ? (taskId) =>
                onTaskAction(taskId, {
                  kind: "acceptance",
                  accepted: !selectedTask?.acknowledged,
                })
            : onToggleAcknowledgement
        }
        readOnly={Boolean(readState) && !remoteControls}
        remoteControls={remoteControls}
        timeZone={timeZone}
      />
    </div>
  );
}
