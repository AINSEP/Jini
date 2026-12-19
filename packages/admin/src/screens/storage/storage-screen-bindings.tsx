import { describeErrorForLog } from '@jini-ai/core';
import { recordFailureCopy, type ErrorReporter } from '@jini-ai/core/errors/reporter';
import type { ButtonHTMLAttributes, ComponentType, ReactNode } from "react";
import { StorageScreen, type StorageScreenProps } from "./StorageScreen.js";
import type { StorageLink } from "./hooks/use-storage.hooks.js";

/** Names the active page and restores the prior title when its screen unmounts. */
export function createStorageDocumentTitle({ document, titleSuffix }: {
  document: Pick<Document, "title">; titleSuffix: string;
}, _optional: Record<string, never> = {}) {
  return ({ title }: { title: string }, _optional: Record<string, never> = {}) => {
    const previousTitle = document.title;
    document.title = `${title}${titleSuffix}`;
    return () => { document.title = previousTitle; };
  };
}

/** The domain screens that own each category's data; labels are translated per locale. */
export function localizeStorageLinks({ locale, deps }: { locale: string; deps: {
  links: readonly { key: string; href: string; categories: readonly string[] }[];
  t: StorageScreenProps["t"];
} }, _optional = {}): StorageLink[] {
  return deps.links.map(({ key, href, categories }) => ({ label: deps.t({ locale, key }), href, categories }));
}

export function createStorageReporter({ deps }: { deps: {
  log: (message: string, error: unknown) => void;
  /** @deprecated Incidents are recorded by the reporter. */
  describeErrorForLog: (required: { err: unknown }) => unknown;
  /** @deprecated Storage failure display uses fixed copy. */
  describeApiError: (required: { e: unknown; fallback: string }) => string;
  reporter?: Pick<ErrorReporter, "record">;
  failureLog: string; failureCopy: string;
} }, _optional = {}) {
  return ({ error }: { error: unknown }, _optional = {}): string => {
    const message = recordFailureCopy({
      error, step: "Use storage controls", operation: "admin.storage", message: deps.failureCopy,
    }, { reporter: deps.reporter });
    deps.log(deps.failureLog, `${message} [${describeErrorForLog({ err: error })}]`);
    return message;
  };
}

export function bindStorageScreen({ hooks, kit, deps }: {
  hooks: Pick<StorageScreenProps, "useWiredStorageHook" | "useScreenshotCleanupHook">;
  kit: { Button: ComponentType<{ type: "button" | "submit"; disabled: boolean; onPress: () => void; children: ReactNode }> };
  deps: Omit<StorageScreenProps, "kit" | "links" | "copy" | "locale" | "useWiredStorageHook" | "useScreenshotCleanupHook"> & {
    links: Parameters<typeof localizeStorageLinks>[0]["deps"]["links"];
    copy: StorageScreenProps["copy"];
  };
}, _optional = {}) {
  const { Button } = kit;
  /** `StoragePanel`'s kit takes a DOM-shaped button (`onClick`); this admin's kit Button presses via `onPress`. */
  function KitButton({ onClick, children, type, disabled }: ButtonHTMLAttributes<HTMLButtonElement>) {
    return <Button type={type === "submit" ? "submit" : "button"} disabled={disabled === true} onPress={() => { onClick?.(undefined as never); }}>{children}</Button>;
  }
  function storageCopy({ locale }: { locale: string }) {
    const say = (key: string) => deps.t({ locale, key });
    return {
      automatic: say(deps.copy.automatic), yours: say(deps.copy.yours), shown: say(deps.copy.shown), dryRun: say(deps.copy.dryRun),
      confirm: say(deps.copy.confirm), clean: say(deps.copy.clean), lastAutomaticPass: say(deps.copy.lastAutomaticPass),
      freed: say(deps.copy.freed), failures: say(deps.copy.failures),
    };
  }
  return function BoundStorageScreen({ useAdminLocaleHook }: { useAdminLocaleHook: (required: Record<string, never>, optional: Record<string, never>) => string }, _optional = {}) {
    const locale = useAdminLocaleHook({}, {});
    return <StorageScreen {...deps} {...hooks} locale={locale} kit={{ Button: KitButton }} links={localizeStorageLinks({ locale, deps })} copy={storageCopy({ locale })} />;
  };
}
