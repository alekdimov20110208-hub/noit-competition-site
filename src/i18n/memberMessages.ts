export const MEMBER_EN_MESSAGES = {
  "member.workspace": "Member workspace",
  "member.context": "Your event role",
  "member.eventScope": "Event-wide preparation",
  "member.scopeHelp":
    "Totals and priorities include the whole event, including other members’ work.",
  "member.tasksHelp":
    "Open your assigned tasks to accept them or update their status. Use the Owner filter in Tasks to narrow the list. Organizers manage assignments.",
  "member.archivedHelp":
    "This event is archived. Tasks and changes are available for reference; updates are closed.",
  "member.priorities": "Event priorities",
  "member.prioritiesHelp":
    "An event-wide queue. Assignment labels distinguish your work from the team’s context.",
  "member.own": "Assigned to you",
  "member.other": "Event task",
  "member.reviewTask": "Review task context",
  "member.reviewChange": "Review the recorded change",
  "member.changeHelp":
    "Recorded decisions and responses, with Plan B kept as a contingency. Organizers record and edit changes.",
} as const;
export const MEMBER_BG_MESSAGES = {
  "member.workspace": "Работно пространство за член",
  "member.context": "Вашата роля в събитието",
  "member.eventScope": "Подготовка на цялото събитие",
  "member.scopeHelp":
    "Общите стойности и приоритетите обхващат цялото събитие, включително работата на другите членове.",
  "member.tasksHelp":
    "Отворете възложените ви задачи, за да ги приемете или да обновите статуса им. Филтърът „Отговорник“ в Задачи ограничава списъка. Организаторите управляват възлагането.",
  "member.archivedHelp":
    "Това събитие е архивирано. Задачите и промените са достъпни за справка; редактирането е затворено.",
  "member.priorities": "Приоритети на събитието",
  "member.prioritiesHelp":
    "Списък за цялото събитие. Етикетите за възлагане отличават вашата работа от контекста на екипа.",
  "member.own": "Възложена на вас",
  "member.other": "Задача за събитието",
  "member.reviewTask": "Преглед на контекста на задачата",
  "member.reviewChange": "Преглед на записаната промяна",
  "member.changeHelp":
    "Записани решения и реакции, с План Б като резервен вариант. Организаторите записват и редактират промените.",
} satisfies Record<keyof typeof MEMBER_EN_MESSAGES, string>;
