import { useMemo } from "react";
import { accessTokenProviders } from "../../access-token-providers.js";
import type { AccessTokensArgs } from "./use-access-tokens.hooks.js";

export function useAccessTokenQueries({ port, locale, hooks, deps }: AccessTokensArgs, _optional = {}) {
  const { useFetchQuery } = hooks;
  const { localizePublishTargets, localizeSourceControlProviders, sourceControlProviderInfoFromDescriptor, ACCESS_TOKEN_PROVIDER_COPY } = deps;
  const publishQuery = useFetchQuery({ key: ["security", "publish-credentials"], fetch: () => port.publish.list() });
  const sourceControlQuery = useFetchQuery({ key: ["security", "source-control-credentials"], fetch: () => port.sourceControl.list() });
  const customQuery = useFetchQuery({ key: ["security", "custom-credentials"], fetch: () => port.custom.list() });
  // The deploy hosts are data from the deploy registry. A failed load leaves only source-control
  // and custom providers named; saved publish rows still list, under their own ids.
  const publishTargetsQuery = useFetchQuery({ key: ["security", "publish-targets"], fetch: () => port.publishTargets.list() });
  // The source-control hosts come from plugins the same way; a failed load names none of them.
  const sourceControlProvidersQuery = useFetchQuery({ key: ["security", "source-control-providers"], fetch: () => port.sourceControlProviders.list() });
  const { providers, worksForOptions } = useMemo(() => {
    const publishTargets = localizePublishTargets({ targets: publishTargetsQuery.data, locale });
    const sourceControlProviders = localizeSourceControlProviders({ providers: sourceControlProvidersQuery.data ?? [], locale });
    const providers = accessTokenProviders(
      { publishTargets, copy: ACCESS_TOKEN_PROVIDER_COPY, sourceControlProviderInfo: descriptor => sourceControlProviderInfoFromDescriptor({ descriptor }) },
      // An absent catalog keeps the provider builder's fallback; chips still start with an empty list.
      sourceControlProvidersQuery.data === undefined ? {} : { sourceControlProviders }
    );
    // Catalog order and Map replacement keep the last label without moving the first insertion.
    const worksForOptions = Array.from(new Map([
      ...(publishTargets ?? []).map(target => [target.id, { value: target.id, label: target.label }] as const),
      ...sourceControlProviders.map(provider => [provider.id, { value: provider.id, label: provider.label }] as const),
    ]).values());
    return { providers, worksForOptions };
  }, [publishTargetsQuery.data, sourceControlProvidersQuery.data, locale]);
  const publishTargetsSettled = publishTargetsQuery.status !== "loading" && sourceControlProvidersQuery.status !== "loading";
  return { publishQuery, sourceControlQuery, customQuery, providers, worksForOptions, publishTargetsSettled };
}
