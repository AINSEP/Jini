import type { CommerceBindings } from "./binding.js";
import type { CommerceParts } from "./parts.js";
import type { CommerceCatalogReader, CommerceReadiness } from "./types.js";

export function createCommerceCatalogReader(
  { parts, bindings }: { parts: CommerceParts; bindings: CommerceBindings },
): CommerceCatalogReader {
  const available = async (readiness: CommerceReadiness | undefined): Promise<boolean> => {
    if (readiness) return readiness.active && readiness.ready;
    if (!await parts.isActive()) return false;
    const current = await bindings.resolve();
    return current !== null && (await current.server.status()).ready;
  };
  const guarded = async <Result>(
    { readiness, read, empty }: { readiness: CommerceReadiness | undefined; read: () => Promise<Result>; empty: Result },
  ): Promise<Result> => {
    try {
      return await available(readiness) ? await read() : empty;
    } catch (error) {
      parts.logger.warn({ message: "The catalog is unavailable; the rest of the site remains online." }, { error });
      return empty;
    }
  };
  return {
    listProducts: (_required = {}, options = {}) => guarded({ readiness: options.readiness, read: () => parts.catalog.listProducts(), empty: [] }),
    findProduct: (required, options = {}) => guarded({ readiness: options.readiness, read: () => parts.catalog.findProduct(required), empty: null }),
  };
}
