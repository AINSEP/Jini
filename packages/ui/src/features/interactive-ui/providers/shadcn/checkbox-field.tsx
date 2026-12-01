import { useId } from 'react';
import { agentHandleProps } from '@jini-ai/core/agent-handles';
import { useAgentHandle, type AgentControlProps } from '../../../../react/hooks/useAgentHandle.js';
import * as CheckboxPrimitive from '@radix-ui/react-checkbox';
import { Check } from './icons.js';
import { cn } from './lib/utils.js';
import { Label } from './label.js';

// shadcn new-york checkbox.json (2026-08-18), retaining the Radix root and indicator.
/** Host-wired `onCheckedChange`, not part of the agent-facing wire schema — see checkbox-field.manifest.ts. */
interface CheckboxFieldProps extends AgentControlProps {
  readonly label?: string;
  readonly checked?: boolean;
  readonly disabled?: boolean;
  readonly onCheckedChange?: (checked: boolean) => void;
  useAgentHandleHook?: typeof useAgentHandle;
}

export function CheckboxField({ label, checked, disabled, onCheckedChange, useAgentHandleHook = useAgentHandle, ...agentProps }: CheckboxFieldProps) {
  const id = useId();
  const base = useAgentHandleHook(agentProps);
  return (
    <div className="jini-ui-checkbox-field">
      {/* Radix's own prop types are exact-optional (no explicit `| undefined`), so an omitted
          wire prop must not appear on this element at all — conditional spread instead of
          passing `checked={undefined}`. */}
      <CheckboxPrimitive.Root
        className={cn({ inputs: [
          'grid place-content-center peer h-4 w-4 shrink-0 rounded-sm border border-primary shadow focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:bg-primary data-[state=checked]:text-primary-foreground',
        ] })}
        id={id}
        {...agentHandleProps({}, { base, role: 'field', ...(label === undefined ? {} : { label }) })}
        data-agent-private={agentProps['data-agent-private']} data-agent-page={agentProps['data-agent-page']}
        {...(checked !== undefined ? { checked } : {})}
        {...(disabled !== undefined ? { disabled } : {})}
        {...(onCheckedChange ? { onCheckedChange: (state: boolean | 'indeterminate') => onCheckedChange(state === true) } : {})}
      >
        <CheckboxPrimitive.Indicator className={cn({ inputs: ['grid place-content-center text-current'] })}>
          <Check className="h-4 w-4" />
        </CheckboxPrimitive.Indicator>
      </CheckboxPrimitive.Root>
      {label ? <Label htmlFor={id}>{label}</Label> : null}
    </div>
  );
}
