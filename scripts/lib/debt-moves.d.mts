export function moveSizeDebt<T extends { file: string }>(base: readonly T[]): T[];
export function moveKyselyDebt(base: Readonly<Record<string, number>>): Record<string, number>;
export function moveInjectionDebt<T extends { file: string; spec: string }>(base: readonly T[]): T[];
