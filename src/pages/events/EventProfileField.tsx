// SPDX-License-Identifier: GPL-3.0-only
import {
  domainProfiles,
  resolveProfile,
  type ProfileBinding,
} from "../../../server/src/events/domain-profiles.ts";
import { BudoSelect } from "../../components/BudoSelect.tsx";
import { useI18n, type MessageKey } from "../../i18n/index.ts";
import type { TaskEvent } from "../../services/RemoteWorkspaceService.ts";
import { eventProfileLabel } from "./listing.ts";

type FieldProps = {
  source?: TaskEvent;
  copying: boolean;
  profile?: ProfileBinding;
  disabled: boolean;
  invalid: boolean;
  onSelect: (binding?: ProfileBinding) => void;
};

export function EventProfileField({
  source,
  copying,
  profile,
  disabled,
  invalid,
  onSelect,
}: FieldProps) {
  const i18n = useI18n();
  const { t, language } = i18n;
  const binding = source?.profile ?? profile;
  const definition = resolveProfile(binding);
  let help: MessageKey;
  if (binding && !definition) help = "events.profile.unavailable";
  else if (source && !copying)
    help = source.seminarEnabled
      ? "events.profile.active"
      : "events.profile.inactive";
  else if (copying)
    help = binding ? "events.profile.inactive" : "events.profile.generalHelp";
  else
    help = binding ? "events.profile.aikidoHelp" : "events.profile.generalHelp";

  return (
    <div className="event-field event-profile">
      {source ? (
        <div className="event-profile__saved">
          <span>{t("events.profile.label")}</span>
          <strong>
            {eventProfileLabel(
              copying ? { profile: source.profile } : source,
              i18n,
            )}
          </strong>
        </div>
      ) : (
        <BudoSelect
          id="event-type"
          label={t("events.profile.label")}
          value={binding?.key ?? "general"}
          options={[
            { value: "general", label: t("events.profile.general") },
            ...domainProfiles.map(({ key, name }) => ({
              value: key,
              label: name[language],
            })),
          ]}
          onChange={(value) => {
            if (value === "general") return onSelect();
            const selected = domainProfiles.find((item) => item.key === value);
            if (selected)
              onSelect({ key: selected.key, version: selected.version });
          }}
          disabled={disabled}
          invalid={invalid}
          describedBy={
            invalid
              ? "event-profile-help event-profile-error"
              : "event-profile-help"
          }
        />
      )}
      <div className="event-field__help" id="event-profile-help">
        <span aria-live="polite" aria-atomic="true">
          {t(help)}
        </span>
        {!source && <> {t("events.profile.fixed")}</>}
      </div>
      {invalid && (
        <span className="event-field__error" id="event-profile-error">
          {t("events.validation.profile")}
        </span>
      )}
    </div>
  );
}
