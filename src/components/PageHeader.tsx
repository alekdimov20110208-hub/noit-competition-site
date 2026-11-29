import type { ReactNode } from "react";
import { ContextHelp } from "./ContextHelp.tsx";
import type { HelpTopic } from "./helpContent.ts";

interface PageHeaderProps {
  eyebrow?: string;
  title: string;
  description: string;
  actions?: ReactNode;
  help?: HelpTopic;
}

export function PageHeader({
  eyebrow,
  title,
  description,
  actions,
  help,
}: PageHeaderProps) {
  return (
    <header className="page-header">
      <div>
        {eyebrow && <p className="eyebrow">{eyebrow}</p>}
        <h1 aria-label={title}>
          {title}
          {help && <ContextHelp topic={help} />}
        </h1>
        <p className="page-header__description">{description}</p>
      </div>
      {actions && <div className="page-header__actions">{actions}</div>}
    </header>
  );
}
