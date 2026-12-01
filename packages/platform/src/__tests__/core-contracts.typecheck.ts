import type { RuntimePlatform } from "@jini-ai/core/contracts/runtime";

type Mutual<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;
export const platformUnionInSync: Mutual<RuntimePlatform, NodeJS.Platform> = true;
