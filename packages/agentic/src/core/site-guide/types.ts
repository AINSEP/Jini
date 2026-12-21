import type { GuideWorkflow, GuideTopic } from '@jini-ai/core/contracts/site/agentic-core';
import type { AppMap, AppMapPointer } from './app-map.js';

/** Read-only learning contracts. Hosts supply facts; plugins supply prose, never read effects. */
export interface GuideCaller { readonly principalId: string }
export interface GuideContribution { readonly pluginId: string; readonly topics: readonly GuideTopic[] }
export interface GuideContributionResult {
  readonly items: readonly GuideContribution[];
  /** Host-local diagnostics; never expose arbitrary loader messages to the model. */
  readonly refusals: readonly string[];
}
export type GuideFact =
  | { readonly status: 'ok'; readonly data: unknown; readonly truncated?: boolean }
  | { readonly status: 'forbidden' | 'unavailable' };
/** Only a permission-scoped, explicitly projected DTO may leave the host adapter. */
export interface SiteFactsPort {
  read(input: { readonly caller: GuideCaller; readonly topics: readonly string[] }, options?: Record<string, never>): Promise<Readonly<Record<string, GuideFact>>>;
}
export interface SiteGuidePorts {
  readonly facts: SiteFactsPort;
  readonly authorize: (input: { readonly caller: GuideCaller; readonly permission: string }, options?: Record<string, never>) => Promise<boolean>;
  readonly loadContributions?: (input: { readonly caller: GuideCaller }, options?: Record<string, never>) => Promise<GuideContributionResult>;
  readonly builtInTopics?: readonly GuideTopic[];
  /** Live host topics, loaded per request. Supply only caller-visible navigation and descriptors. */
  readonly appMap?: AppMap;
}
export interface GuideTopicView {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly explanation?: string;
  readonly pointers?: readonly Omit<AppMapPointer, 'permissions'>[];
  readonly workflows?: readonly Omit<GuideWorkflow, 'permissions'>[];
  readonly source: string;
}
export interface GuideResult {
  readonly operation: 'overview' | 'explain';
  readonly topics: readonly GuideTopicView[];
  readonly facts: Readonly<Record<string, GuideFact>>;
  readonly enrichment: 'ok' | 'unavailable' | 'partial';
}
export interface SiteGuide {
  run(input: { readonly caller: GuideCaller; readonly operation: 'overview' | 'explain'; readonly topic?: string }, options?: Record<string, never>): Promise<GuideResult>;
}
