type HelpCopy = readonly [
  title: string,
  meaningAndUse: string,
  example: string,
];
type LocalizedHelp = { bg: HelpCopy; en: HelpCopy };
export const HELP_CONTENT = {
  progress: {
    bg: [
      "Напредък по задачите",
      "Готовността е делът завършени задачи, закръглен до цяло число. Помага да следите работата; не удостоверява готовността или безопасността на семинара. При липса на задачи е 0%.",
      "От 10 задачи 6 са завършени: напредъкът е 60%.",
    ],
    en: [
      "Task progress",
      "Readiness is the share of completed tasks, rounded to a whole percent. It tracks work; it does not certify seminar readiness or safety. With no tasks it is 0%.",
      "6 of 10 tasks completed means 60% progress.",
    ],
  },
  metrics: {
    bg: [
      "Показатели на таблото",
      "Активни са незапочнатите и текущите задачи. Блокирани са отбелязаните с този статус. Просрочени са незавършените задачи с изтекъл срок; една задача може да присъства и в двата показателя.",
      "Блокирана задача с вчерашен срок се брои и като просрочена.",
    ],
    en: [
      "Dashboard metrics",
      "Active counts not-started and in-progress tasks. Blocked counts that status. Overdue counts unfinished tasks past their deadline; the counts can overlap.",
      "A blocked task due yesterday also counts as overdue.",
    ],
  },
  attention: {
    bg: [
      "Работа, която изисква внимание",
      "Тук се събират задачи с причина за внимание и промени с липсващ отговорник, решение или реакция. Отворете записа, за да прецените следващото действие.",
      "Промяна без отговорник ви насочва да определите кой ще я поеме.",
    ],
    en: [
      "Outstanding work",
      "This combines tasks needing attention and changes missing an owner, decision or response. Open a record to decide the next action.",
      "A change without an owner prompts you to choose who will handle it.",
    ],
  },
  statuses: {
    bg: [
      "Статуси на задачите",
      "Статусът показва етапа на работа: незапочната, в процес, блокирана или завършена. Блокирана означава, че е отбелязана пречка; причината се описва отделно.",
      "При забавена доставка отбележете задачата като блокирана и опишете какво чакате.",
    ],
    en: [
      "Task statuses",
      "Status records work as not started, in progress, blocked or completed. Blocked marks an obstacle; describe its reason separately.",
      "Mark a delayed delivery task as blocked and explain what you are waiting for.",
    ],
  },
  priorities: {
    bg: [
      "Приоритет",
      "Нормален, важен и критичен отличават значимостта на задачата. Приоритетът помага при прегледа и филтрирането; сам по себе си не променя срокове или статуси.",
      "Отбележете потвърждението на залата като критично, ако от него зависи събитието.",
    ],
    en: [
      "Priority",
      "Normal, important and critical distinguish task importance for review and filtering. Priority alone changes neither deadlines nor statuses.",
      "Mark venue confirmation as critical if the event depends on it.",
    ],
  },
  taskContext: {
    bg: [
      "Зависимости и пречки",
      "Полета като „Блокирана от“ и „Какво блокира“ са описателен контекст. Те не създават автоматично връзки в специализирания граф за въздействие на семинара.",
      "Текстът „Чакаме ключ за залата“ обяснява пречка; не премества други задачи.",
    ],
    en: [
      "Dependencies and obstacles",
      "Fields such as Blocked by and What this blocks are descriptive context. They do not automatically create edges in the specialized seminar impact graph.",
      "Waiting for the venue key explains an obstacle; it does not move other tasks.",
    ],
  },
  kanban: {
    bg: [
      "Преместване в Канбан",
      "Преместването в друга колона заявява промяна на статуса и се запазва след потвърждение от сървъра. Използвайте дръжката на картата или статуса в детайлите. Правата ви определят кои карти можете да местите.",
      "С клавиатура: фокусирайте дръжката, Space, стрелки до колоната и Space за пускане; Escape отменя.",
    ],
    en: [
      "Moving Kanban cards",
      "Dropping in another column requests a status change, saved after server confirmation. Use the card handle or its detail status control. Your permissions determine which cards can move.",
      "Keyboard: focus the handle, Space, arrow keys to a column, Space to drop; Escape cancels.",
    ],
  },
  roles: {
    bg: [
      "Организатор и член",
      "Организаторът управлява събитието, задачите, екипа, промените, шаблоните и семинара. Членът преглежда организационните данни, приема своите задачи и променя техния статус. Достъпът до семинарните операции е само за организатор.",
      "Член може да завърши своя задача, но не може да преназначи чужда.",
    ],
    en: [
      "Organizer and Member",
      "Organizers manage the event, tasks, team, changes, templates and seminar. Members review organizational data, accept their own tasks and update their status. Seminar operations are Organizer-only.",
      "A Member can complete their own task but cannot reassign someone else's.",
    ],
  },
  calendar: {
    bg: [
      "Организационен календар",
      "Календарът показва сроковете на задачите и контекста на избраното събитие. Тренировъчните сесии се планират отделно в „Семинар“ и не се добавят автоматично тук.",
      "Срокът за резервация на залата е задача; тренировката от 09:00 е в програмата на семинара.",
    ],
    en: [
      "Organizational calendar",
      "The calendar shows task deadlines and the selected event's context. Training sessions are scheduled separately in Seminar operations and are not automatically added here.",
      "Booking the venue has a task deadline; the 09:00 training belongs in the seminar program.",
    ],
  },
  changes: {
    bg: [
      "Промени и План Б",
      "Запишете какво се е променило, свържете засегнатите задачи и опишете варианти за реакция и решение. Това координира екипа; не прилага автоматично нов график или статуси.",
      "Залата отпада: свържете задачата за зала, опишете резервна зала и запишете избраното решение.",
    ],
    en: [
      "Changes and Plan B",
      "Record what changed, link affected tasks and describe response options and the decision. This coordinates the team; it does not automatically apply schedules or task statuses.",
      "Venue cancelled: link the venue task, describe a backup venue and record the chosen decision.",
    ],
  },
  changeTasks: {
    bg: [
      "Засегнати задачи",
      "Избирате кои задачи трябва да бъдат прегледани заради промяната. Това е изрична връзка за координация; не означава автоматично изчислена верига от последствия.",
      "При нов час на пристигане свържете задачите за транспорт и посрещане.",
    ],
    en: [
      "Affected tasks",
      "Choose the tasks to review because of this change. This is an explicit coordination link, not an automatically calculated chain of consequences.",
      "For a changed arrival time, link the transport and welcome tasks.",
    ],
  },
  planB: {
    bg: [
      "Варианти и решение",
      "План Б и реакцията са текст, записан от организатора. Опишете вариантите и посочете избора в решението, за да знае екипът как да продължи. Историята пази записаните действия.",
      "Опишете зали А и Б; в решението запишете „Избираме Б след разговор със собственика“.",
    ],
    en: [
      "Options and decision",
      "Plan B and response are Organizer-written text. Describe alternatives and record your choice in the decision so the team knows how to proceed. History retains recorded actions.",
      "Describe venues A and B; record 'Choose B after speaking to the owner' as the decision.",
    ],
  },
  templates: {
    bg: [
      "Избор на шаблон",
      "Шаблоните предлагат организационни задачи. Изберете подходящ шаблон и нужните задачи, после прегледайте конкретните срокове и събитието преди прилагане. Това не създава тренировъчна програма.",
      "Вземете само задачите за зала и регистрация, ако транспортът вече е уреден.",
    ],
    en: [
      "Choosing a template",
      "Templates suggest organizational tasks. Choose a template and relevant tasks, then review dates and the target event before applying. This does not create a training program.",
      "Select only venue and registration tasks if transport is already arranged.",
    ],
  },
  relativeDates: {
    bg: [
      "Относителни срокове",
      "Сроковете в шаблона са отмествания в дни спрямо началото на събитието. Прегледът ги превръща в конкретни дати. Часът, ако е зададен, е местен за събитието.",
      "При начало 20 юни задача с отместване −7 дни получава срок 13 юни.",
    ],
    en: [
      "Relative deadlines",
      "Template deadlines are day offsets from event start. Review turns them into actual dates. A specified time is local to the event.",
      "For a June 20 start, a −7 day task is due June 13.",
    ],
  },
  templateApply: {
    bg: [
      "Преглед и прилагане",
      "След преглед и изрично потвърждение се добавят избраните нови задачи. Съществуващите задачи не се заменят. При ново отделно прилагане могат да се добавят сходни задачи — прегледайте списъка първо.",
      "Прилагате 3 избрани задачи: те се добавят към наличните 5, а не ги изтриват.",
    ],
    en: [
      "Review and apply",
      "After review and explicit confirmation, selected new tasks are added. Existing tasks are not replaced. A separate new application can add similar tasks, so review your list first.",
      "Apply 3 selected tasks: they join the existing 5 rather than deleting them.",
    ],
  },
  history: {
    bg: [
      "История",
      "Историята показва записаните действия, автор и време, за да проследите решенията. Тя не удостоверява външни разговори и не връща автоматично предишно състояние.",
      "След смяна на инструктор прегледайте кой е записал одобрението и прилагането.",
    ],
    en: [
      "History",
      "History shows recorded actions, actor and time so decisions can be traced. It does not authenticate outside conversations or automatically restore earlier state.",
      "After replacing an instructor, review who recorded approval and application.",
    ],
  },
  program: {
    bg: [
      "Тренировъчна програма",
      "Добавете клубове, групи, инструктори, площи и оборудване, после свържете данните в тренировки. Проверяват се записаните условия; непълната тренировка остава чернова и изисква допълване.",
      "Създайте група от 12 души, наличен инструктор и тренировъчна площ, после ги изберете за тренировка.",
    ],
    en: [
      "Training program",
      "Add clubs, groups, instructors, spaces and equipment, then connect them in sessions. Checks use recorded conditions; incomplete sessions remain drafts needing completion.",
      "Create a group of 12, an available instructor and a training space, then select them for a session.",
    ],
  },
  availability: {
    bg: [
      "Наличност",
      "Интервалите описват кога човекът или площта е наличен. Празен списък и непокрито време означават неизвестност, а не свободно време. За инструктора се проверява и подготовката преди и почивката след тренировката; за площта — подготовката преди и след.",
      "За тренировка 09:00–10:00 с 15 минути почивка инструкторът трябва да е наличен поне до 10:15.",
    ],
    en: [
      "Availability",
      "Intervals record when a person or space is available. Empty lists and uncovered time mean unknown, not free. Instructor coverage includes setup before and rest after; space coverage includes setup before and turnaround after.",
      "A 09:00–10:00 session with 15 minutes of instructor rest requires availability through 10:15.",
    ],
  },
  capability: {
    bg: [
      "Заявена подготовка",
      "Изберете практиките и групите, които инструкторът може да води. Отметката записва проверка от организатора; не е професионална сертификация. Заместниците трябва да покриват всички групи и практиката.",
      "Инструктор, заявен само за начинаещи, не покрива автоматично групата за напреднали.",
    ],
    en: [
      "Declared teaching scope",
      "Select the practices and groups the instructor can teach. The checkbox records Organizer verification, not professional certification. Replacements must cover the practice and every group.",
      "An instructor declared only for beginners does not automatically cover the advanced group.",
    ],
  },
  clubs: {
    bg: [
      "Клубове и участие",
      "Клубът свързва група с нейния източник на участници. Участието е записано от организатора: непотвърдено, потвърдено или отказано. Отказът и неизвестността влияят на проверката на тренировките.",
      "Потвърдете участието на клуб след разговор с неговия представител.",
    ],
    en: [
      "Clubs and participation",
      "A club connects a group to its source of participants. Participation is Organizer-recorded as pending, confirmed or declined. Declines and unknowns affect session validation.",
      "Confirm a club's participation after speaking to its representative.",
    ],
  },
  groups: {
    bg: [
      "Групи и брой участници",
      "Групата има един клуб и очакван брой хора. Потвърждението означава, че организаторът е проверил броя и че групите не споделят участници. Без него капацитетът и нуждите от оборудване остават неизвестни.",
      "Две групи по 10 се броят като 20 души само ако са потвърдени и не се припокриват.",
    ],
    en: [
      "Groups and headcount",
      "A group has one club and an expected headcount. Confirmation records Organizer verification of count and disjoint membership. Without it, capacity and equipment demand remain unknown.",
      "Two groups of 10 count as 20 only when confirmed and disjoint.",
    ],
  },
  capacity: {
    bg: [
      "Капацитет на тренировъчната площ",
      "Зададеният капацитет се сравнява със сбора на потвърдените участници. Всяка площ е отделно изключително място: две едновременни тренировки там конфликтуват и при свободен капацитет. Това не е оценка за физическа безопасност.",
      "Група от 25 надвишава площ с капацитет 20.",
    ],
    en: [
      "Training-space capacity",
      "Configured capacity is compared with confirmed headcounts. Each space is exclusive: two simultaneous sessions conflict even with spare capacity. This is not a physical safety assessment.",
      "A group of 25 exceeds a space configured for 20.",
    ],
  },
  equipment: {
    bg: [
      "Налични бройки",
      "Наличните бройки са общият брой минус неналичните. Резервациите на едновременните разширени интервали се събират и сравняват с наличността. При айкидо за Джо и Бокен се изисква по една подходяща бройка на потвърден участник.",
      "20 общо и 3 неналични оставят 17; две застъпващи се резервации по 10 водят до недостиг 3.",
    ],
    en: [
      "Available equipment",
      "Available units equal total minus unavailable. Reservations across overlapping buffered intervals are added and compared with supply. In Aikido, Jo and Bokken require one compatible unit per confirmed participant.",
      "20 total minus 3 unavailable leaves 17; two overlapping reservations of 10 cause a shortage of 3.",
    ],
  },
  reservations: {
    bg: [
      "Резервирано оборудване",
      "Въведете бройките от всеки запас, отделени за тази тренировка. Нула не създава резервация. Резервацията заема оборудването и през зададената подготовка преди и след тренировката.",
      "При нужда от една станция за двама предвидете шест станции за 12 души.",
    ],
    en: [
      "Equipment reservations",
      "Enter units from each pool reserved for this session. Zero creates no reservation. Equipment stays occupied through configured setup before and turnaround after the session.",
      "If you need one station for two people, plan six stations for 12 people.",
    ],
  },
  assignment: {
    bg: [
      "Първоначално назначение",
      "Отметката записва потвърждението на организатора за избрания начален инструктор. Празната отметка оставя назначението непотвърдено. Това не изпраща покана и не удостоверява отговор от инструктора.",
      "След уговорка с инструктора потвърдете назначението му за 09:00.",
    ],
    en: [
      "Initial instructor assignment",
      "This checkbox records Organizer confirmation of the selected initial instructor. Leaving it unchecked keeps the assignment pending. It sends no invitation and authenticates no instructor response.",
      "After arranging the 09:00 session with the instructor, confirm the initial assignment.",
    ],
  },
  draft: {
    bg: [
      "Чернова на тренировка",
      "Тренировка без инструктор, група или площ се запазва като чернова. Тя не влиза в пълната проверка, програмата остава с неизвестни данни и изчисляването на замяна е блокирано до допълване.",
      "Запазете часа първо, после изберете група и място, за да завършите тренировката.",
    ],
    en: [
      "Draft session",
      "A session missing an instructor, group or space is saved as a draft. It is excluded from full validation, the program remains unknown and replacement analysis is blocked until completed.",
      "Save the time first, then choose a group and space to complete the session.",
    ],
  },
  setupMinutes: {
    bg: [
      "Подготовка преди тренировката",
      "Добавя минути преди началото за наличността на инструктора и заетостта на площта и резервираното оборудване. Не добавя време към груповата почивка. Нула не разширява началото. Конфликтите не пренареждат програмата.",
      "При начало 09:00 и подготовка 15 минути инструкторът, площта и оборудването са нужни от 08:45.",
    ],
    en: [
      "Setup before the session",
      "Adds minutes before the start for instructor availability and occupancy of the space and reserved equipment. It does not extend group rest. Zero adds no time before. Conflicts do not reschedule the program.",
      "A 09:00 start with 15 minutes of setup needs the instructor, space and equipment from 08:45.",
    ],
  },
  groupBreakMinutes: {
    bg: [
      "Почивка на групата",
      "Добавя време след края при сравнение на тренировки с една и съща група. Нула не изисква допълнителна почивка, но застъпването остава конфликт. Не добавя време преди тренировката и не мести часове.",
      "Групата приключва в 10:00; с 15 минути почивка следващо начало 10:10 е конфликт, а 10:15 е допустимо по това правило.",
    ],
    en: [
      "Group rest",
      "Adds time after the end when comparing sessions sharing a group. Zero requires no extra rest, but overlaps still conflict. It adds no time before and moves no sessions.",
      "The group finishes at 10:00: with 15 minutes of rest, 10:10 conflicts and 10:15 meets this rule.",
    ],
  },
  zoneTurnaroundMinutes: {
    bg: [
      "Подготовка на площта след тренировката",
      "Запазва площта заета след края и изисква наличност през това време. Подготовката преди началото се задава отделно. Нула не добавя време след края. Конфликтът не премества тренировките.",
      "След край 10:00 и 10 минути подготовка площта е заета до 10:10; следващата тренировка трябва да побере и своята подготовка преди началото.",
    ],
    en: [
      "Space turnaround after the session",
      "Keeps the space occupied after the end and requires availability through that time. Setup before the start is separate. Zero adds no time after. A conflict does not move sessions.",
      "A 10:00 finish with 10 minutes of turnaround occupies the space until 10:10; the next session must also allow its own setup before starting.",
    ],
  },
  instructorBreakMinutes: {
    bg: [
      "Почивка на инструктора",
      "Добавя време след края за наличността и за сравнение на тренировки със същия инструктор. Подготовката преди началото е отделна. Нула не добавя почивка; едновременните тренировки остават конфликт. Часовете не се местят автоматично.",
      "Инструкторът приключва в 10:00; при 15 минути почивка следващо начало 10:10 води до конфликт.",
    ],
    en: [
      "Instructor rest",
      "Adds time after the end for availability and comparison of sessions sharing the instructor. Setup before the start is separate. Zero adds no rest; simultaneous sessions still conflict. Times never move automatically.",
      "An instructor finishes at 10:00: with 15 minutes of rest, another session at 10:10 conflicts.",
    ],
  },
  equipmentTurnaroundMinutes: {
    bg: [
      "Подготовка на оборудването след тренировката",
      "Запазва резервираните бройки заети след края, преди да могат да се използват отново. Подготовката преди началото е отделна. Нула не удължава края на резервацията. Недостигът не пренарежда програмата.",
      "12 бройки, използвани до 10:00 с 10 минути подготовка, остават резервирани до 10:10.",
    ],
    en: [
      "Equipment turnaround after the session",
      "Keeps reserved units occupied after the end before reuse. Setup before the start is separate. Zero does not extend reservation end. Shortages do not reschedule the program.",
      "12 units used until 10:00 with 10 minutes of turnaround remain reserved until 10:10.",
    ],
  },
  conflicts: {
    bg: [
      "Проверка на програмата",
      "Проверката открива известни конфликти на хора, групи, площи и оборудване според записаните данни и буфери. „Нужна е още информация“ означава неизвестност. Липсата на известни конфликти не е сертификат за безопасност.",
      "Две тренировки със същия инструктор в 09:00 конфликтуват; добавянето им не променя автоматично часовете.",
    ],
    en: [
      "Program validation",
      "Checks find known conflicts for people, groups, spaces and equipment using saved data and buffers. More information needed means unknown. No known conflicts is not a safety certificate.",
      "Two 09:00 sessions with the same instructor conflict; adding them does not automatically change their times.",
    ],
  },
  impact: {
    bg: [
      "Оперативно въздействие",
      "Неналичността засяга пряко назначените тренировки и групите им. Изрично свързаните задачи изискват преглед, включително по зададените зависимости. Споделена площ или оборудване не разпространяват тази промяна.",
      "Неналичен инструктор → негова тренировка → свързана задача за посрещане → зависима задача за транспорт.",
    ],
    en: [
      "Operational impact",
      "Unavailability directly affects assigned sessions and their groups. Explicitly linked tasks require review, including through configured task dependencies. Shared spaces and equipment do not propagate this change.",
      "Unavailable instructor → assigned session → linked welcome task → dependent transport task.",
    ],
  },
  reviewLinks: {
    bg: [
      "Пряк и последващ преглед",
      "Връзката тренировка–задача задава пряк преглед при промяна. Зависимостта предходна–зависима задача разширява прегледа по веригата. Това не променя статуси и е отделно от описателния контекст в обикновена задача.",
      "Свържете тренировка с „Посрещане“, после задайте „Посрещане“ → „Транспорт“, ако и двете трябва да бъдат прегледани.",
    ],
    en: [
      "Direct and transitive review",
      "A session–task link requires direct review on change. A prerequisite–dependent task edge extends review along the chain. It changes no statuses and is separate from ordinary task description fields.",
      "Link a session to Welcome, then Welcome → Transport if both require review after a change.",
    ],
  },
  replacements: {
    bg: [
      "Предложение за заместник",
      "Системата търси заместници по записана подготовка, групи, наличност и условия на програмата. Предложението е за преглед; не потвърждава външно съгласие и не гарантира, че решение винаги съществува.",
      "Свободен инструктор може да отпадне, ако не покрива избраната група.",
    ],
    en: [
      "Replacement proposal",
      "Candidates are evaluated using recorded teaching scope, groups, availability and program constraints. A proposal needs review, establishes no external consent and may have no feasible solution.",
      "An available instructor may be excluded if their scope does not cover the selected group.",
    ],
  },
  consent: {
    bg: [
      "Съгласие, записано от организатора",
      "За всяко предложено назначение организаторът записва резултата от разговор извън BudoGraph и бележка. Това не е автоматичен отговор от инструктора. Липсващо или отказано съгласие блокира одобрението.",
      "След телефонен разговор запишете прието съгласие с бележка за конкретната тренировка.",
    ],
    en: [
      "Organizer-recorded consent",
      "For each proposed assignment, the Organizer records an outside conversation's outcome and a note. This is not an automatic instructor response. Missing or declined consent blocks approval.",
      "After a phone call, record accepted consent with a note for the specific session.",
    ],
  },
  approval: {
    bg: [
      "Изрично одобрение и прилагане",
      "Първо прегледайте точното предложение и съгласията, после одобрете и отделно приложете. Самото одобрение не променя програмата. Променени данни или изтекъл преглед изискват нов преглед; приложеното решение се пази в историята.",
      "След одобрение натиснете „Приложи“, за да се запише новият инструктор за предложените тренировки.",
    ],
    en: [
      "Explicit approval and application",
      "Review the exact proposal and consents, then approve and separately apply. Approval alone does not change the program. Changed data or an expired review require fresh review; applied decisions are retained in history.",
      "After approval, choose Apply to save the proposed instructor assignments.",
    ],
  },
  timezone: {
    bg: [
      "Местно време на събитието",
      "Избраната часова зона на събитието определя часовете, а не зоната на браузъра. При създаване браузърът само предлага начална стойност. За събитие в България изберете Europe/Sofia; за друго място изберете неговата зона. Съществуващата зона не се подменя автоматично.",
      "09:00 в събитие с Europe/Sofia означава 09:00 в София, дори да работите от Ню Йорк. Несъществуващи и двусмислени часове при смяна на времето се отхвърлят.",
    ],
    en: [
      "Event local time",
      "The event's selected timezone determines times, not the browser timezone. At creation the browser only suggests a starting value. Choose Europe/Sofia for Bulgaria and the local zone for other locations. Existing zones are never replaced automatically.",
      "09:00 in a Europe/Sofia event means 09:00 in Sofia even from New York. Nonexistent or ambiguous clock-change times are rejected.",
    ],
  },
  profile: {
    bg: [
      "Профил и предпочитания",
      "Профилът съдържа вашите лични настройки и предпочитания за интерфейса. Езикът и темата не променят часовата зона или програмата на избраното събитие.",
      "Можете да използвате български интерфейс за събитие в America/New_York.",
    ],
    en: [
      "Profile and preferences",
      "Your profile contains personal settings and interface preferences. Language and theme do not change the selected event's timezone or program.",
      "You can use a Bulgarian interface for an America/New_York event.",
    ],
  },
} satisfies Record<string, LocalizedHelp>;
export type HelpTopic = keyof typeof HELP_CONTENT;
