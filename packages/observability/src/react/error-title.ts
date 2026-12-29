/** @file Plain words for the dotted ids that name errors and stages, such as a job name. Only what is
 * shown changes: what was recorded keeps its id, and the id stays in a `title` attribute. */
import { createContext } from 'react';

export type ErrorTitle = (errorType: string) => string | undefined;

/** The host's own titles; absent leaves every title to be derived from the id. */
export const ErrorTitleContext = createContext<ErrorTitle | undefined>(undefined);

/** Two or more parts joined by dots. A class name such as `TypeError` is already what people search for. */
const DOTTED = /^[a-z][\w-]*(\.[\w-]+)+$/i;

export function readableName(id: string): string {
  if (!DOTTED.test(id)) return id;
  const words = id.replace(/([a-z])([A-Z])/g, '$1 $2').split(/[._\s-]+/).join(' ').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function errorName(type: string, errorTitle?: ErrorTitle): string {
  const given = errorTitle?.(type);
  if (given) return given;
  if (!DOTTED.test(type)) return type;
  const name = readableName(type);
  return /\b(failed|failure|error)$/.test(name) ? name : `${name} failed`;
}
