# PS01 API и авторизация

Всички endpoints са под `/api/events/:eventId/seminar`. Better Auth session е единственият източник на account identity. Всяка операция проверява активен User и активен Event membership, role ORGANIZER и неархивирано Event вътре в транзакцията. MEMBER няма seminar read/write достъп. Нечлен: 404; Member: 403; без session: 401. Всички записи и read set са event-scoped. Mutations изискват доверен Origin и отказват `Sec-Fetch-Site: cross-site`. Няма client role/owner/actor override.

| Метод и suffix | Тяло / резултат |
|---|---|
| GET `/` | `{enabled:false}` за ordinary event; иначе authoritative view |
| POST `/enable` | `{}`; изрично включва празен семинар, съществуващият връща текущия view |
| POST `/entities/:collection` | `{expectedRevision,entity}`; server UUID |
| PUT `/entities/:collection/:entityId` | `{expectedRevision,entity}`; пълни authored fields |
| DELETE `/entities/:collection/:entityId` | `{expectedRevision}`; отказ при останали връзки/response history |
| PUT `/policy` | `{expectedRevision,policy}`; пет buffer полета, цели минути 0–1440 |
| POST/DELETE `/task-links` | `{expectedRevision,sessionId,taskId}`; само реални задачи от същото Event |
| PUT `/task-dependencies` | `{expectedRevision,edges:[{prerequisiteTaskId,dependentTaskId}]}`; явен DAG, до 100 edges |
| POST `/proposals` | `{expectedRevision,instructorId,startLocal,endLocal}`; persist unavailability, authoritative impact и proposal |
| POST `/proposals/:id/consent` | binding + `{sessionId,decision,note}`; decision accepted/declined/unknown |
| POST `/proposals/:id/approve` | binding + `{approve:true}`; exact reviewed proposal |
| POST `/proposals/:id/apply` | binding + `{approvalId,approvalDigest,operationKey}`; атомичен запис и durable receipt |

Binding е `{expectedRevision,expectedResponseVersion,proposalDigest}`. Това е optimistic concurrency evidence, не авторизация. UI не показва техническите стойности. API отхвърля непознати полета; не приема изчислен impact, избрана identity, role, fake consent actor или approval state. Domain core преизчислява и проверява plan/consent/approval срещу записаното състояние. Промяна на действителните task данни също инвалидира proposal, дори program revision да е същата.

Колекции и authored fields:

- `clubs`: `label`, `confirmation` (pending/confirmed/declined).
- `groups`: `label`, `expectedHeadcount`, `clubId|null`, `compositionConfirmed`.
- `instructors`: `label`, `practiceTypes[]`, `groupIds[]`, `capabilityConfirmed`, `availability[]`.
- `zones`: `label`, `configuredCapacity`, `availability[]`.
- `equipmentPools`: `label`, `equipmentType` (jo/bokken), `totalUnits`, `unavailableUnits`.
- `sessions`: `title`, `practiceType` (tai-jutsu/jo/bokken), `startLocal`, `endLocal`, `instructorId|null`, `groupIds[]`, `zoneId|null`, `equipment:[{poolId,quantity}]`, `assignmentConfirmed`.

`availability` entries са `{startLocal,endLocal,state}`. Местните времена са `YYYY-MM-DDTHH:mm` в **event.timezone**, не timezone на компютъра. Невъзможни/двусмислени DST времена се отхвърлят. UI предлага налични интервали за площите; инструкторите имат available/unavailable/unknown. При запис на неналичност известните available интервали се разделят около нея; тази неналичност остава в програмата и не може да бъде забравена при следващо предложение.

Създаване на Event: съществуващият POST `/api/events` приема допълнително optional `eventType:'general'|'seminar'`. При seminar Event + празната конфигурация се записват в една транзакция. Default е general. Historical events нямат автоматична конфигурация.

View съдържа Event, aggregate revision, program, server validation, actual tasks, explicit links, response cases и append-only history (най-новите 200 записи). Непълните сесии са explicit drafts; response operations са blocked докато програмата не може да бъде admitted. Empty program е UNKNOWN, никога ready. Конфликтите могат да се запазват; структурните грешки се отхвърлят.

Apply receipt key е `(event_id,actor_member_id,operation_key)`. SHA-256 fingerprint включва точния response ID и request body. Точен retry след текуща авторизация връща същия receipt с `replayed:true`, включително след процесен restart; различно съдържание със същия key е 409. Program, response journal, decision audit и receipt commit-ват заедно. Две едновременни writes се сериализират по Event lock. Stale/expired/approval conflicts са 409. Invalid structural input е 400. Error envelope следва `{status:'error',code,...fields?}`; raw PostgreSQL errors/credentials не се изпращат.

History и receipts нямат runtime UPDATE/DELETE права и имат append-only triggers. PostgreSQL FKs пазят Event/member/task границите. JSON aggregate relationships се проверяват от server admission и accepted structural validator в същата транзакция. Runtime role не е database owner, superuser или BYPASSRLS; browser database roles нямат direct table access.

Unavailability и proposal са една изрична Organizer операция в това MVP; consent, approval и apply са отделни mutations. Consent е **Organizer-recorded attestation** за външен разговор. Няма remote instructor authentication, portal, email или автоматична комуникация. Резултатът reviewTaskIds е задължение за преглед, не Task mutation.
