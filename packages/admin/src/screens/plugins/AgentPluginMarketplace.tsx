import { createConsoleLogger } from "@jini-ai/core/primitives";
import { useEffect, useRef, useState } from "react";
import type { AgentPluginInstallPort } from "../integrations/agent-plugin-ports.js";
import type { AgentPluginsController } from "./AgentPlugins.js";

const logger = createConsoleLogger({ prefix: "[plugin-marketplace]" });

export interface MarketplaceListing {
  readonly publisherIdentity: string;
  readonly version: string;
  readonly description: string;
  readonly sha256: string;
}

/** The host supplies a catalog of pinned ZIPs. The upload endpoint still authorizes the install. */
export interface AgentPluginMarketplacePort {
  list(required: { signal: AbortSignal }): Promise<readonly MarketplaceListing[]>;
  download(required: Pick<MarketplaceListing, "publisherIdentity" | "version" | "sha256">): Promise<File>;
}

type CatalogState =
  | { status: "loading" | "error" }
  | { status: "ready"; listings: readonly MarketplaceListing[] };

function useCatalog(port: AgentPluginMarketplacePort) {
  const [catalog, setCatalog] = useState<CatalogState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const request = new AbortController();
    setCatalog({ status: "loading" });
    void Promise.resolve().then(() => port.list({ signal: request.signal })).then(
      listings => { if (!request.signal.aborted) setCatalog({ status: "ready", listings }); },
      () => { if (!request.signal.aborted) setCatalog({ status: "error" }); },
    );
    return () => request.abort();
  }, [port, attempt]);
  return { catalog, retry: () => setAttempt(value => value + 1) };
}

export async function installMarketplaceListing(
  { listing, port, installer }: { listing: MarketplaceListing; port: AgentPluginMarketplacePort; installer: AgentPluginInstallPort },
) {
  const { publisherIdentity, version, sha256 } = listing;
  // Bind the artifact to the selected revision even if the catalog changes during download.
  if (!/^[a-f0-9]{64}$/.test(sha256)) throw new Error("Invalid catalog archive digest");
  const file = await port.download({ publisherIdentity, version, sha256 });
  // Verify before uploading to avoid sending unexpected catalog bytes to the server.
  if (await installer.sha256({ file }) !== sha256) throw new Error("Catalog archive digest mismatch");
  return installer.installZip({ file, sha256 });
}

function useMarketplaceInstall({ port, installer, onInstalled }: MarketplaceProps) {
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<"installed" | "error" | null>(null);
  async function install(listing: MarketplaceListing) {
    // A second click can arrive before React has disabled the controls.
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setFeedback(null);
    try {
      const result = await installMarketplaceListing({ listing, port, installer });
      if (result.agentPlugin) onInstalled(result.agentPlugin);
      setFeedback("installed");
    } catch (error) {
      logger.warn({ message: "Could not install the marketplace plugin." }, { error });
      setFeedback("error");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return { busy, feedback, install };
}

interface MarketplaceProps extends Pick<AgentPluginsController, "t" | "onInstalled"> {
  port: AgentPluginMarketplacePort;
  installer: AgentPluginInstallPort;
}

export function AgentPluginMarketplace({
  useCatalogHook = useCatalog, useMarketplaceInstallHook = useMarketplaceInstall, ...props
}: MarketplaceProps & { useCatalogHook?: typeof useCatalog; useMarketplaceInstallHook?: typeof useMarketplaceInstall }) {
  const { t, port } = props;
  const { catalog, retry } = useCatalogHook(port);
  const { busy, feedback, install } = useMarketplaceInstallHook(props);
  if (catalog.status === "loading") return <p role="status">{t("Loading marketplace…")}</p>;
  if (catalog.status !== "ready") return (
    <div role="alert">
      <p>{t("The marketplace could not be loaded.")}</p>
      <button type="button" onClick={retry}>{t("Try again")}</button>
    </div>
  );
  return (
    <section className="jini-settings-section" aria-label={t("Agent Plugin Marketplace")}>
      {feedback === "installed" && <p role="status">{t("Plugin installed.")}</p>}
      {feedback === "error" && <p role="alert">{t("The plugin could not be installed.")}</p>}
      {catalog.listings.length === 0 && <p>{t("No plugins are available in this catalog.")}</p>}
      <ul>
        {catalog.listings.map(listing => (
          <li key={JSON.stringify([listing.publisherIdentity, listing.version])}>
            <strong>{listing.publisherIdentity}</strong> {listing.version}
            <p>{listing.description}</p>
            <button type="button" disabled={busy} onClick={() => { void install(listing); }}>
              {t("Install")}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
