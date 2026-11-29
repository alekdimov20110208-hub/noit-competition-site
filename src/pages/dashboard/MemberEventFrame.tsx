import type { ReactNode } from "react";
import type { DisplayMember } from "../../services/workspaceViews.ts";
import { useI18n } from "../../i18n/index.ts";

export function MemberEventFrame({
  member,
  archived,
  children,
}: {
  member?: DisplayMember;
  archived: boolean;
  children: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <section className="member-event-frame" aria-label={t("member.workspace")}>
      <div className="member-event-frame__orientation">
        <p>{t("member.workspace")}</p>
        <div className="member-event-frame__identity">
          <span>{t("member.context")}</span>
          <strong>{member?.name ?? t("events.role.member")}</strong>
          {member?.role && <span>{member.role}</span>}
        </div>
      </div>
      {children}
      <div className="member-event-frame__scope">
        <div>
          <strong>{t("member.eventScope")}</strong>
          <p>{t("member.scopeHelp")}</p>
        </div>
        <p>{t(archived ? "member.archivedHelp" : "member.tasksHelp")}</p>
      </div>
    </section>
  );
}
