import { cn } from './lib/utils.js';

// shadcn new-york card.json (2026-08-18): keep its classes in the sole wire renderer.

interface ContentCardProps {
  readonly title?: string;
  readonly description?: string;
  readonly content?: string;
}

export function ContentCard({ title, description, content }: ContentCardProps) {
  return (
    <div className={cn({ inputs: ['jini-ui-content-card rounded-xl border bg-card text-card-foreground shadow'] })}>
      {title || description ? (
        <div className={cn({ inputs: ['flex flex-col space-y-1.5 p-6'] })}>
          {title ? <div className={cn({ inputs: ['font-semibold leading-none tracking-tight'] })}>{title}</div> : null}
          {description ? <div className={cn({ inputs: ['text-sm text-muted-foreground'] })}>{description}</div> : null}
        </div>
      ) : null}
      {content ? <div className={cn({ inputs: ['p-6 pt-0'] })}>{content}</div> : null}
    </div>
  );
}
