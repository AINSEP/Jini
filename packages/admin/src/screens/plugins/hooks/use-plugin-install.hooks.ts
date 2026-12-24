import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";

import type { PluginInstallPort, PluginInstallPreview, PluginInstallSource } from "./plugin-install-port.hooks.js";
import type { PluginRules } from "../rules.js";
import { useZipDrop } from "../../../shell/components/InstallTabCard/use-zip-drop.hooks.js";
import { useFolderUpload, type FolderZipPort } from "../../../shell/components/InstallTabCard/use-folder-upload.hooks.js";
import { formatByteSize } from "@jini-ai/core/text";
import { publisherChangeNotice } from "../publisher-change.js";
import { withErrorCode } from "../../../core/load-error.js";

import { type Translate } from '@jini-ai/core/text';
const ZIP_MAX_BYTES = 32 * 1024 * 1024;
const TOO_LARGE = "ZIP exceeds the upload or expanded package size limit.";

/** Server refusal code → dictionary key. */
const ERROR_CODE_KEYS: Readonly<Record<string, string>> = {
  PLUGIN_CHANGED_SINCE_PREVIEW: "Package changed. Review it again before installing.",
  PLUGIN_LOCAL_INSTALL_DISABLED: "Local folder installs are disabled on this server.",
  PLUGIN_IN_TRASH: "This plugin is already in the Trash. Restore or delete it there first.",
  PLUGIN_ENABLED: "Turn this plugin off in every workspace before installing.",
  PLUGIN_PACKAGE_TOO_LARGE: TOO_LARGE,
};
/** HTTP status → dictionary key, for a refusal without a known code. */
const ERROR_STATUS_KEYS: Readonly<Record<number, string>> = {
  413: TOO_LARGE,
  409: "Installation conflicts with an existing plugin. Check its version and replacement option.",
  400: "Invalid plugin package. Check its manifest, integrity and folder.",
};

/** The slice of the host's API error class this hook reads: the server's refusal code, its own words and the HTTP status. */
interface InstallApiError { readonly code?: string | undefined; readonly status: number; readonly message?: string | undefined }

/** The host's own error-class test (an `instanceof` over its request layer's error), injected because this package never imports the host's request layer. */
export type IsInstallApiError = (error: unknown) => error is InstallApiError;

/** The line to show for a failed run: our translation of a known code; else, for any other server
 *  code, the server's own reason (a status-wide line would hide what to do next) followed by the
 *  code, so the person can quote it. Only an API error is quoted: any other exception may carry
 *  private values and keeps the fallback. */
function errorText({ error, fallback, isApiError, t }: { error: unknown; fallback: string; isApiError: IsInstallApiError; t: Translate }, _optional = {}): string {
  if (!isApiError(error)) return t(fallback);
  const { code, message, status } = error;
  if (code && Object.hasOwn(ERROR_CODE_KEYS, code)) return t(ERROR_CODE_KEYS[code]!);
  const text = code && message ? message : t(ERROR_STATUS_KEYS[status] ?? fallback);
  return withErrorCode({ text, e: error });
}

/**
 * The Plugins "Add a plugin" tab's state: a server folder or one uploaded `.zip` (picker, drop, or a
 * picked folder zipped in the browser), the replace option, the preview (trust review) and the
 * install it unlocks. Changing any input invalidates the preview, so an install always matches what
 * was reviewed.
 */
export function usePluginInstall(required: { port: PluginInstallPort; t: Translate; onInstalled: () => Promise<void>; isApiError: IsInstallApiError; folderZip: FolderZipPort; rules: Pick<PluginRules, "pluginInstallPreviewDisplay"> }, _optional = {}) {
  const [folder, setFolder] = useState("");
  const [zipFile, setZipFile] = useState<File | null>(null);
  const zipInputRef = useRef<HTMLInputElement | null>(null);
  const [replace, setReplace] = useState(false);
  const [preview, setPreview] = useState<PluginInstallPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [installed, setInstalled] = useState<Pick<PluginInstallPreview, "name" | "publisherChange"> | null>(null);
  const sequence = useRef(0);
  const locked = useRef(false);
  useEffect(() => () => { sequence.current++; }, []);
  function invalidate() { sequence.current++; setPreview(null); setError(null); setInstalled(null); }
  function clearZipInput() { if (zipInputRef.current) zipInputRef.current.value = ""; }
  function chooseZip({ file }: { file: File | null }, _optional = {}) {
    invalidate(); setFolder(""); clearZipInput();
    if (file && file.size > ZIP_MAX_BYTES) { setZipFile(null); setError(required.t(TOO_LARGE)); }
    else setZipFile(file);
  }
  function chooseFolder({ value }: { value: string }, _optional = {}) { invalidate(); setFolder(value); setZipFile(null); clearZipInput(); }
  function chooseReplace({ value }: { value: boolean }, _optional = {}) { invalidate(); setReplace(value); }
  function hasSource() { return folder.trim() !== "" || zipFile !== null; }
  function canRun({ install }: { install: boolean }, _optional = {}) { return !locked.current && hasSource() && (!install || preview !== null); }
  /** Runs one preview or install under the lock; a result is dropped if the inputs changed meanwhile. */
  async function perform({ install }: { install: boolean }, _optional = {}) {
    if (!canRun({ install })) return;
    locked.current = true; setBusy(true); setError(null); setInstalled(null);
    sequence.current += 1;
    const generation = sequence.current;
    const source: PluginInstallSource = { source: zipFile ? { kind: "zip", file: zipFile } : { kind: "folder", path: folder.trim() }, replace };
    try {
      if (install) await installReviewed({ source, reviewed: requireReviewedPreview({ preview }), generation });
      else await reviewSource({ source, generation });
    } catch (e) {
      // A failure of a superseded run is dropped; the current run clears its preview and says why.
      if (generation !== sequence.current) return;
      const fallback = install ? "Failed to install plugin." : "Failed to preview plugin.";
      setPreview(null); setError(errorText({ error: e, fallback, isApiError: required.isApiError, t: required.t }));
    } finally { locked.current = false; setBusy(false); }
  }
  async function reviewSource({ source, generation }: { source: PluginInstallSource; generation: number }, _optional = {}) {
    const result = await required.port.preview(source);
    if (generation === sequence.current) setPreview(result.plugin);
  }
  async function installReviewed({ source, reviewed, generation }: { source: PluginInstallSource; reviewed: PluginInstallPreview; generation: number }, _optional = {}) {
    const result = await required.port.install({ ...source, expectedDigest: reviewed.digest });
    if (generation !== sequence.current) return;
    await required.onInstalled();
    if (generation !== sequence.current) return;
    setInstalled({ ...result.plugin, name: reviewed.name }); setPreview(null); setFolder(""); setZipFile(null); setReplace(false); clearZipInput();
  }
  const drop = useZipDrop({ isLocked: () => locked.current, onDropFiles: ({ files }, _optional = {}) => chooseZip({ file: files[0] ?? null }) });
  // A picked folder becomes `<folder>.zip` and then IS the chosen zip: same limit, preview, install.
  const folderUpload = useFolderUpload({
    folderZip: required.folderZip, maxBytes: ZIP_MAX_BYTES, tooLarge: TOO_LARGE, isLocked: () => locked.current, onZipped: (file) => chooseZip({ file }),
    onError: ({ key }, _optional = {}) => { invalidate(); setZipFile(null); setError(required.t(key)); },
  });
  return {
    folder, zipFile, zipInputRef, replace, preview, error, drop, folderUpload, t: required.t,
    busy: busy || folderUpload.zipping,
    zipSizeLabel: zipFile ? formatByteSize({ bytes: zipFile.size }, { megabyteLabel: "MiB" }) : "",
    reviewDisabled: busy || folderUpload.zipping || !hasSource(),
    previewDisplay: preview ? required.rules.pluginInstallPreviewDisplay({ preview, translate: required.t }) : null,
    installedMessage: installed ? required.t("{name} is installed and switched off. Turn it on in Downloaded.").replace("{name}", () => installed.name) : null,
    installedPublisherNotice: publisherChangeNotice(installed?.publisherChange, required.t),
    setFolder: chooseFolder,
    onFolderChange: (event: ChangeEvent<HTMLInputElement>) => chooseFolder({ value: event.target.value }),
    onSubmitFolder: (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); void perform({ install: false }); },
    setZipFile: chooseZip,
    onChooseZip: () => zipInputRef.current?.click(),
    onZipChange: (event: ChangeEvent<HTMLInputElement>) => chooseZip({ file: event.target.files?.[0] ?? null }),
    setReplace: chooseReplace,
    onReplaceChange: (event: ChangeEvent<HTMLInputElement>) => chooseReplace({ value: event.target.checked }),
    cancelReview: () => { if (!locked.current) invalidate(); },
    review: () => perform({ install: false }), install: () => perform({ install: true }),
  };
}
function requireReviewedPreview({ preview }: { preview: PluginInstallPreview | null }, _optional = {}): PluginInstallPreview {
  if (!preview) throw new Error("plugin install has no reviewed preview");
  return preview;
}

export type PluginInstallController = ReturnType<typeof usePluginInstall>;
