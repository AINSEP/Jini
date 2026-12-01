import { z } from 'zod/v3';
import { shadcnRadioGroupPropsSchema } from './radio-group-field.manifest.js';
import type { InteractiveComponentManifest } from '../../types.js';

export const shadcnSelectPropsSchema = z
  .object({
    options: shadcnRadioGroupPropsSchema.shape.options,
    value: z.string().optional(),
    placeholder: z.string().optional(),
    disabled: z.boolean().optional(),
  })
  .passthrough();

export const shadcnSelectManifest: InteractiveComponentManifest = {
  id: 'shadcn.select',
  provider: 'shadcn',
  capabilities: ['select', 'dropdown', 'form-field'],
  propsSchema: shadcnSelectPropsSchema,
  description: 'shadcn/ui Select (real CLI-pulled source): a dropdown chosen from a fixed option list.',
};
