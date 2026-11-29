# PS01.1 — покритие на контекстната помощ

39 теми: всички отворени с реалния browser на BG и EN. UX_BROWSER.json съдържа фактическите активации и маршрути; HELP_COVERAGE.json съдържа пълния локализиран текст и обосновката. Значение/полза и пример са проверени срещу видимия popover. Няма помощ до очевидно поле „Име“.

| Тема / BG заглавие | Източник на действителното поведение | Browser BG/EN |
|---|---|---|
| progress — Напредък по задачите | `src/domain/workspace.ts`; `src/domain/changeCoordination.ts` | PASS / PASS |
| metrics — Показатели на таблото | `src/domain/workspace.ts`; `src/domain/changeCoordination.ts` | PASS / PASS |
| attention — Работа, която изисква внимание | `src/domain/workspace.ts`; `src/domain/changeCoordination.ts` | PASS / PASS |
| statuses — Статуси на задачите | `src/domain/types.ts`; `src/components/TaskDrawer.tsx`; `src/services/RemoteWorkspaceService.ts`; `server/src/tasks/service.ts` | PASS / PASS |
| priorities — Приоритет | `src/domain/types.ts`; `src/components/TaskDrawer.tsx`; `src/services/RemoteWorkspaceService.ts`; `server/src/tasks/service.ts` | PASS / PASS |
| taskContext — Зависимости и пречки | `src/domain/types.ts`; `src/components/TaskDrawer.tsx`; `src/services/RemoteWorkspaceService.ts`; `server/src/tasks/service.ts` | PASS / PASS |
| kanban — Преместване в Канбан | `src/pages/tasks/TaskBoard.tsx`; `src/pages/tasks/boardDrag.ts` | PASS / PASS |
| roles — Организатор и член | `server/src/tasks/service.ts`; `server/src/events/service.ts`; `server/src/seminar/service.ts` | PASS / PASS |
| calendar — Организационен календар | `src/pages/CalendarPage.tsx`; `src/pages/calendar/month.ts`; `src/pages/calendar/views.ts` | PASS / PASS |
| changes — Промени и План Б | `src/pages/ChangesPage.tsx`; `src/pages/changes/ChangeCoordinationBrief.tsx`; `server/src/changes/service.ts`; `src/pages/EventHistoryPage.tsx` | PASS / PASS |
| changeTasks — Засегнати задачи | `src/pages/ChangesPage.tsx`; `src/pages/changes/ChangeCoordinationBrief.tsx`; `server/src/changes/service.ts`; `src/pages/EventHistoryPage.tsx` | PASS / PASS |
| planB — Варианти и решение | `src/pages/ChangesPage.tsx`; `src/pages/changes/ChangeCoordinationBrief.tsx`; `server/src/changes/service.ts`; `src/pages/EventHistoryPage.tsx` | PASS / PASS |
| templates — Избор на шаблон | `src/pages/StarterTemplatesPage.tsx`; `src/domain/templateDates.ts`; `src/pages/templates/TemplateApplicationPanel.tsx`; `src/services/templateApplications.ts` | PASS / PASS |
| relativeDates — Относителни срокове | `src/pages/StarterTemplatesPage.tsx`; `src/domain/templateDates.ts`; `src/pages/templates/TemplateApplicationPanel.tsx`; `src/services/templateApplications.ts` | PASS / PASS |
| templateApply — Преглед и прилагане | `src/pages/StarterTemplatesPage.tsx`; `src/domain/templateDates.ts`; `src/pages/templates/TemplateApplicationPanel.tsx`; `src/services/templateApplications.ts` | PASS / PASS |
| history — История | `src/pages/ChangesPage.tsx`; `src/pages/changes/ChangeCoordinationBrief.tsx`; `server/src/changes/service.ts`; `src/pages/EventHistoryPage.tsx` | PASS / PASS |
| program — Тренировъчна програма | `server/src/seminar/model.ts`; `server/src/seminar/snapshot.ts`; `server/src/seminar/domain/program-evaluate.ts` | PASS / PASS |
| availability — Наличност | `server/src/seminar/model.ts`; `server/src/seminar/snapshot.ts`; `server/src/seminar/domain/program-evaluate.ts` | PASS / PASS |
| capability — Заявена подготовка | `server/src/seminar/model.ts`; `server/src/seminar/snapshot.ts`; `server/src/seminar/domain/program-evaluate.ts` | PASS / PASS |
| clubs — Клубове и участие | `server/src/seminar/model.ts`; `server/src/seminar/snapshot.ts`; `server/src/seminar/domain/program-evaluate.ts` | PASS / PASS |
| groups — Групи и брой участници | `server/src/seminar/model.ts`; `server/src/seminar/snapshot.ts`; `server/src/seminar/domain/program-evaluate.ts` | PASS / PASS |
| capacity — Капацитет на тренировъчната площ | `server/src/seminar/model.ts`; `server/src/seminar/snapshot.ts`; `server/src/seminar/domain/program-evaluate.ts` | PASS / PASS |
| equipment — Налични бройки | `server/src/seminar/model.ts`; `server/src/seminar/snapshot.ts`; `server/src/seminar/domain/program-evaluate.ts` | PASS / PASS |
| reservations — Резервирано оборудване | `server/src/seminar/model.ts`; `server/src/seminar/snapshot.ts`; `server/src/seminar/domain/program-evaluate.ts` | PASS / PASS |
| assignment — Първоначално назначение | `server/src/seminar/model.ts`; `server/src/seminar/snapshot.ts`; `server/src/seminar/domain/program-evaluate.ts` | PASS / PASS |
| draft — Чернова на тренировка | `server/src/seminar/model.ts`; `server/src/seminar/snapshot.ts`; `server/src/seminar/domain/program-evaluate.ts` | PASS / PASS |
| setupMinutes — Подготовка преди тренировката | `server/src/seminar/domain/program-evaluate.ts`; `server/src/seminar/domain/program-arithmetic.ts` | PASS / PASS |
| groupBreakMinutes — Почивка на групата | `server/src/seminar/domain/program-evaluate.ts`; `server/src/seminar/domain/program-arithmetic.ts` | PASS / PASS |
| zoneTurnaroundMinutes — Подготовка на площта след тренировката | `server/src/seminar/domain/program-evaluate.ts`; `server/src/seminar/domain/program-arithmetic.ts` | PASS / PASS |
| instructorBreakMinutes — Почивка на инструктора | `server/src/seminar/domain/program-evaluate.ts`; `server/src/seminar/domain/program-arithmetic.ts` | PASS / PASS |
| equipmentTurnaroundMinutes — Подготовка на оборудването след тренировката | `server/src/seminar/domain/program-evaluate.ts`; `server/src/seminar/domain/program-arithmetic.ts` | PASS / PASS |
| conflicts — Проверка на програмата | `server/src/seminar/domain/program-evaluate.ts`; `server/src/seminar/domain/program-arithmetic.ts` | PASS / PASS |
| impact — Оперативно въздействие | `server/src/seminar/domain/impact-core.ts`; `server/src/seminar/snapshot.ts` | PASS / PASS |
| reviewLinks — Пряк и последващ преглед | `server/src/seminar/domain/impact-core.ts`; `server/src/seminar/snapshot.ts` | PASS / PASS |
| replacements — Предложение за заместник | `server/src/seminar/domain/response-core.ts`; `server/src/seminar/domain/response-session.ts`; `server/src/seminar/service.ts` | PASS / PASS |
| consent — Съгласие, записано от организатора | `server/src/seminar/domain/response-core.ts`; `server/src/seminar/domain/response-session.ts`; `server/src/seminar/service.ts` | PASS / PASS |
| approval — Изрично одобрение и прилагане | `server/src/seminar/domain/response-core.ts`; `server/src/seminar/domain/response-session.ts`; `server/src/seminar/service.ts` | PASS / PASS |
| timezone — Местно време на събитието | `src/pages/events/helpers.ts`; `src/pages/EventFormPage.tsx`; `server/src/seminar/model.ts` | PASS / PASS |
| profile — Профил и предпочитания | `src/pages/AccountPage.tsx`; `src/preferences/storage.ts` | PASS / PASS |

Общият компонент е `src/components/ContextHelp.tsx`. Проверени са activation, opening focus, Escape, връщане на фокус, клик извън, Tab изход, native top layer в dialog, viewport boundaries, touch, BG/EN, Light/Dark и reduced motion. Вижте 320–1440 матрицата и реалния 200% zoom в `UX_BROWSER.json`. Преглед със screen reader остава в човешкото приемане.

Петте буфера са обяснени индивидуално: нула, преди/след края, засегнат човек/ресурс, конкретен пример и липса на автоматично пренареждане. `_ps011/presentation.test.ts` проверява примерите срещу приетия двигател, включително допиращи се граници.

Описателният контекст на обикновени задачи е разграничен от изричните семинарни зависимости. Подготовката, клубното участие, началното назначение и външното съгласие се записват от организатора; не се представят като независимо удостоверяване. Изборът на План Б е записано текстово решение, не автоматично генериран или приложен график.

Съществуващите интерактивна обиколка, Help меню и учебна демонстрация са непроменени по хеш; общият регресионен сценарий проверява back/skip/restart/finish и липсата на странични промени. Нови образователни walkthrough материали: DEFERRED.
