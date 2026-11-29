import { ContextHelp } from "../../components/ContextHelp.tsx";
import type { ChangeAttentionReason } from "../../domain/changeCoordination.ts";
import type { RemoteChange } from "../../services/changes.ts";
import { useI18n } from "../../i18n/index.ts";

/** Presentation of recorded values. State, eligibility and next action are
 * supplied by the existing Changes page; no coordination is performed here. */
export function ChangeCoordinationBrief({
  change,
  nextAction,
  authoring,
  archived,
  timeZone,
}: {
  change: RemoteChange;
  nextAction: ChangeAttentionReason | "follow-through";
  authoring: boolean;
  archived: boolean;
  timeZone: string;
}) {
  const { t, formatDateTime } = useI18n(timeZone);
  return (
    <section
      className="change-coordination"
      aria-labelledby="change-coordination-title"
    >
      <header className="change-coordination__heading">
        <h2 id="change-coordination-title">{t("change.coordination")} <ContextHelp topic="planB" /></h2>
        <p className="change-help">{t("change.coordination.help")}</p>
      </header>
      <div className="change-primary-response">
        <section
          className="change-decision-record"
          data-recorded={change.decision !== null}
          aria-labelledby="change-decision-title"
          aria-describedby="change-decision-description"
        >
          <h3 id="change-decision-title">{t("change.decision")}</h3>
          <p className="change-help" id="change-decision-description">
            {t("change.decision.description")}
          </p>
          <p
            className={change.decision ? "change-authored-text" : "change-help"}
          >
            {change.decision?.text ?? t("change.decision.empty")}
          </p>
          {change.decision && (
            <dl className="change-metadata">
              <div>
                <dt>{t("change.decision.author")}</dt>
                <dd>{change.decision.authoredBy.name}</dd>
              </div>
              <div>
                <dt>{t("change.updated")}</dt>
                <dd>
                  <time dateTime={change.decision.updatedAt}>
                    {formatDateTime(change.decision.updatedAt)}
                  </time>
                </dd>
              </div>
            </dl>
          )}
        </section>
        <div className="change-routing">
          <section
            className="change-response"
            aria-labelledby="change-owner-title"
            aria-describedby="change-owner-description"
          >
            <h3 id="change-owner-title">{t("change.owner")}</h3>
            <p className="change-response__name">
              {change.responseOwner?.name ?? t("change.noOwner")}
            </p>
            <p id="change-owner-description">{t("change.owner.help")}</p>
          </section>
          <section className="change-next" aria-labelledby="change-next-title">
            <h3 id="change-next-title">{t("change.next.title")}</h3>
            <p>{t(`change.next.${nextAction}`)}</p>
            {archived ? (
              <p className="change-help">{t("change.next.archived")}</p>
            ) : !authoring && nextAction !== "follow-through" ? (
              <p className="change-help">{t("change.next.organizer")}</p>
            ) : null}
          </section>
        </div>
        <section
          className="change-recorded-response"
          data-recorded={change.response !== null}
          aria-labelledby="change-response-title"
          aria-describedby="change-response-description"
        >
          <h3 id="change-response-title">{t("change.response")}</h3>
          <p className="change-help" id="change-response-description">
            {t("change.response.description")}
          </p>
          <p
            className={change.response ? "change-authored-text" : "change-help"}
          >
            {change.response ?? t("change.response.empty")}
          </p>
        </section>
        <section
          className="change-fallback"
          data-recorded={change.planB !== null}
          aria-labelledby="change-planB-title"
          aria-describedby="change-planB-description"
        >
          <h3 id="change-planB-title">{t("change.planB")}</h3>
          <p className="change-help" id="change-planB-description">
            {t("change.planB.description")}
          </p>
          <p className="change-help change-fallback__state">
            {t(change.planB ? "change.planB.recorded" : "change.planB.empty")}
          </p>
          {change.planB && (
            <p className="change-authored-text">{change.planB}</p>
          )}
        </section>
      </div>
    </section>
  );
}

export function ChangeRegisterSummary({ change }: { change: RemoteChange }) {
  const { t } = useI18n();
  return (
    <div className="change-register__coordination">
      <div data-recorded={change.decision !== null}>
        <span>{t("change.decision")}</span>
        <p>{change.decision?.text ?? t("change.decision.empty")}</p>
      </div>
      <div data-recorded={change.response !== null}>
        <span>{t("change.response")}</span>
        <p>{change.response ?? t("change.response.empty")}</p>
      </div>
      <p className="change-register__fallback">
        <span>{t("change.planB")}</span>
        {t(change.planB ? "change.planB.recorded" : "change.planB.empty")}
      </p>
    </div>
  );
}
