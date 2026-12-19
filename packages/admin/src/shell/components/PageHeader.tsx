import type { ReactNode } from 'react';

export interface PageHeaderProps {
  title: string;
  kicker?: string;
  description?: string;
  actions?: ReactNode;
}

/** Render the page heading and its optional context and controls. */
export function PageHeader({ title, kicker, description, actions }: PageHeaderProps) {
  return (
    <header className="jini-page-header">
      <div className="jini-page-header-text">
        {kicker ? <p className="jini-page-kicker">{kicker}</p> : null}
        <h1 className="jini-page-title">{title}</h1>
        {description ? <p className="jini-page-description">{description}</p> : null}
      </div>
      {actions}
    </header>
  );
}
