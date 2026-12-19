import { toolMetadataFor, type ToolMetadata, type ToolMetadataById } from '@jini-ai/core';

type DiscoveryMetadata = Required<Pick<ToolMetadata, 'title' | 'search'>>;

/** Keep a host's policy and presentation fields while supplying Jini's default search vocabulary. */
export function hostToolDiscovery(toolId: string, discovery: DiscoveryMetadata, metadata?: ToolMetadataById): ToolMetadata {
  const host = toolMetadataFor({ toolId, metadata });
  return {
    ...discovery,
    ...host,
    search: { ...discovery.search, ...host?.search },
  };
}
