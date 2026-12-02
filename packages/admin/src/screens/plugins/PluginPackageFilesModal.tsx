import type { AdminPluginDto } from "@jini-ai/core/contracts/site/cms-plugins";
import { PackageFilesModal } from "./PackageFilesModal.js";
import type { PluginPackageFilesController } from "./hooks/use-plugin-package-files.hooks.js";

/**
 * @file The Plugins screen's read-only package-files viewer — the same `PackageFilesModal` the Agent
 * Plugins screen opens, fed by the server's `PLUGIN_FILES` listing rather than a build-time catalog
 * (a `host-format plugin package` lands in the install directory at runtime, so no catalog could know its files).
 * Opened from a row's eye button on the Installed and Downloaded tabs (`PluginRow`'s `onInspect`).
 */

interface PluginPackageFilesModalProps {
  readonly plugin: Pick<AdminPluginDto, "id" | "name">;
  readonly onClose: () => void;
  /** The host-bound listing hook (its request, locale and error describer); a test passes a fake. */
  readonly useFiles: (required: { pluginId: string }, optional?: Record<string, never>) => PluginPackageFilesController;
}

export function PluginPackageFilesModal({ plugin, onClose, useFiles }: PluginPackageFilesModalProps) {
  const { files, selectedFile, selectFile, status, listNotice, t } = useFiles({ pluginId: plugin.id });

  return (
    <PackageFilesModal
      title={`${plugin.name} ${t("package files")}`}
      files={files}
      selectedFile={selectedFile}
      onSelectFile={selectFile}
      status={status}
      listNotice={listNotice}
      handlePrefix="plugin-file"
      t={t}
      onClose={onClose}
    />
  );
}
