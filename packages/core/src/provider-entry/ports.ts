import type { ProviderResult } from '../provider-registry.js';

/** A constraint on concrete domain methods. Each method keeps its own parameters and result. */
export type OperationPort<Method extends string> = {
  [Name in Method]: (...args: never[]) => Promise<ProviderResult<unknown>>;
};

export interface ResourceHandle<Update> {
  update(input: Update): void | Promise<void>;
  destroy(): void;
}

export interface ResourceMountOptions {
  /** Report failures after the synchronous mount has returned its handle. */
  readonly onError: (error: unknown) => void;
}

export interface ResourcePort<Mount, Update = Mount> {
  mount(input: Mount, options: ResourceMountOptions): ResourceHandle<Update>;
}

export const resourceMethods = Object.freeze(['mount'] as const);
export const resourcePort = Object.freeze({ kind: 'resource', methods: resourceMethods } as const);

export type PortDescriptor =
  | { readonly kind: 'operation'; readonly methods: readonly string[] }
  | typeof resourcePort;

/** Link the exported list to the concrete interface without erasing method signatures. */
export type DescriptorFor<Port> = Port extends ResourcePort<never, never>
  ? typeof resourcePort
  : Required<Port> extends OperationPort<keyof Port & string>
    ? { readonly kind: 'operation'; readonly methods: readonly (keyof Port & string)[] }
    : never;
