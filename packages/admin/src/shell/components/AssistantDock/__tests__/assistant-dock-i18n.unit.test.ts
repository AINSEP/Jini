import { describe, expect, it } from "vitest";

import { ADMIN_COMMON_I18N } from "../../../../core/i18n-common.js";
import { ASSISTANT_DOCK_DICT, createChatI18nAdapter, t } from "../assistant-dock-i18n.js";

/**
 * @file The dock dictionaries were split into per-locale-group modules and the product-naming
 * entries moved out to the host. These tests pin that the split kept every neutral locale and key in
 * its original order, and that the host's injected copy (product overlay, settings-dialog copy) is
 * what fills the gaps — nothing is hard-wired here.
 */

const LOCALES = ["es", "id", "de", "zh-CN", "zh-TW", "pt-BR", "ru", "fa", "ar", "ja", "ko", "pl", "hu", "fr", "uk", "tr", "th", "it", "hi", "ur", "bn"];
const NO_HOST = { hostDictionary: {} };
const SETTINGS = { settingsDialogKeys: ["Secret hidden"], settingsDialogDictionaries: { es: { "Secret hidden": "Secreto oculto", "Other": "Otro" } } };

describe("ASSISTANT_DOCK_DICT after the locale-group split", () => {
  it("keeps all 21 locales in the original order, each with the same neutral key set", () => {
    expect(Object.keys(ASSISTANT_DOCK_DICT)).toEqual(LOCALES);
    const esKeys = Object.keys(ASSISTANT_DOCK_DICT.es!).sort();
    // w2-028 A02/A03 retired Workspace chat and Close assistant; Close AI chat survives.
    expect(esKeys).toHaveLength(40);
    expect(esKeys).not.toContain("Workspace chat");
    expect(esKeys).not.toContain("Close assistant");
    expect(ASSISTANT_DOCK_DICT.es!["Close AI chat"]).toBe("Cerrar chat de IA");
    for (const locale of LOCALES) expect(Object.keys(ASSISTANT_DOCK_DICT[locale]!).sort()).toEqual(esKeys);
  });

  it("keeps spot values from the first, middle and last group byte-for-byte", () => {
    expect(ASSISTANT_DOCK_DICT.es!["More settings…"]).toBe("Más ajustes…");
    expect(ASSISTANT_DOCK_DICT.de!["Starting assistant…"]).toBe("Assistent wird gestartet…");
    expect(ASSISTANT_DOCK_DICT.ru!["More settings…"]).toBe("Другие настройки…");
    expect(ASSISTANT_DOCK_DICT.bn!["Prefer subagents"]).toBe("সাবএজেন্টকে অগ্রাধিকার দিন");
  });
});

describe("t", () => {
  it("resolves the dock's own copy, then the common dictionary, then the key itself", () => {
    expect(t({ locale: "es", key: "Reply length", ...NO_HOST })).toBe("Longitud de respuesta");
    expect(ASSISTANT_DOCK_DICT.de!.Cancel).toBeUndefined();
    expect(t({ locale: "de", key: "Cancel", ...NO_HOST })).toBe(ADMIN_COMMON_I18N.de!.Cancel);
    expect(t({ locale: "en", key: "Reply length", ...NO_HOST })).toBe("Reply length");
  });

  it("reads the host's copy first and ignores inherited names in it", () => {
    const hostDictionary = { es: { "Host title": "Título del anfitrión", "Reply length": "Largo" } };
    expect(t({ locale: "es", key: "Host title", hostDictionary })).toBe("Título del anfitrión");
    expect(t({ locale: "es", key: "Reply length", hostDictionary })).toBe("Largo");
    expect(t({ locale: "fr", key: "Host title", hostDictionary })).toBe("Host title");
    expect(t({ locale: "es", key: "constructor", hostDictionary })).toBe("constructor");
  });
});

describe("createChatI18nAdapter", () => {
  it("translates and interpolates its own dictionary, passing unknown keys through", () => {
    const adapter = createChatI18nAdapter({ locale: "es", ...NO_HOST, ...SETTINGS });
    expect(adapter.locale).toBe("es");
    expect(adapter.t("Choose a folder")).toBe("Elegir una carpeta");
    expect(adapter.t("Folders ({count})", { count: 3 })).toBe("Carpetas (3)");
    expect(adapter.t("Not a key {x}", {})).toBe("Not a key {x}");
  });

  it("uses the injected settings-dialog copy only for the keys the host names", () => {
    const adapter = createChatI18nAdapter({ locale: "es", ...NO_HOST, ...SETTINGS });
    expect(adapter.t("Secret hidden")).toBe("Secreto oculto");
    expect(adapter.t("Other")).toBe("Other");
    expect(createChatI18nAdapter({ locale: "de", ...NO_HOST, ...SETTINGS }).t("Secret hidden")).toBe("Secret hidden");
  });

  it("reads the host's copy before its own dictionary", () => {
    const hostDictionary = { es: { "Host notice": "Aviso del anfitrión", "Choose a folder": "Carpeta" } };
    const adapter = createChatI18nAdapter({ locale: "es", hostDictionary, ...SETTINGS });
    expect(adapter.t("Host notice")).toBe("Aviso del anfitrión");
    expect(adapter.t("Choose a folder")).toBe("Carpeta");
  });
});

describe("the conversation row's pin tooltip", () => {
  it("translates desktop/site ownership labels in every dock locale", () => {
    const keys = ["Desktop chat", "Site chat"];
    for (const locale of LOCALES) {
      const adapter = createChatI18nAdapter({ locale, ...NO_HOST, ...SETTINGS });
      for (const key of keys) {
        expect(adapter.t(key), `${locale}:${key}`).not.toBe(key);
        expect(adapter.t(key).trim().length).toBeGreaterThan(0);
      }
    }
    const es = createChatI18nAdapter({ locale: "es", ...NO_HOST, ...SETTINGS });
    expect(keys.map(key => es.t(key))).toEqual(["Chat de escritorio", "Chat del sitio"]);
  });

  it("is translated in every dock locale, so the icon's hover text is never English-only", () => {
    for (const locale of LOCALES) {
      const adapter = createChatI18nAdapter({ locale, ...NO_HOST, ...SETTINGS });
      expect(adapter.t("Pin"), locale).not.toBe("Pin");
      expect(adapter.t("Unpin"), locale).not.toBe("Unpin");
    }
    expect(createChatI18nAdapter({ locale: "fr", ...NO_HOST, ...SETTINGS }).t("Unpin")).toBe("Désépingler");
  });
});

// Folder labels belong to the chat adapter, including its English key fallback.
describe("folder chip copy", () => {
  it("keeps translated, nonempty path/count templates in every chat locale", () => {
    const keys = ["Folders ({count})", "Copy folder path: {path}", "Remove folder: {path}"];
    for (const locale of ["en", ...LOCALES]) {
      const adapter = createChatI18nAdapter({ locale, ...NO_HOST, ...SETTINGS });
      for (const key of keys) {
        const text = adapter.t(key);
        expect(text, `${locale}: ${key}`).toBeTruthy();
        expect(text).toContain(key.includes("{count}") ? "{count}" : "{path}");
        if (locale !== "en") expect(text).not.toBe(key);
        const translated = adapter.t(key, { count: 3, path: "/workspace/folder" });
        expect(translated).toContain(key.includes("{count}") ? "3" : "/workspace/folder");
        expect(translated).not.toMatch(/\{(?:count|path)\}/);
      }
    }
  });
});

describe("reference-only folder confirmations", () => {
  it.each(LOCALES)("translates and interpolates both notices in %s", (locale) => {
    const { t: translate } = createChatI18nAdapter({ locale, ...NO_HOST, ...SETTINGS });
    const single = translate("Folder referenced for the assistant: {path}. No filesystem access was granted.", { path: "Site" });
    const multiple = translate("Folders referenced for the assistant: {paths}. No filesystem access was granted.", { paths: "Site, Assets" });
    expect(single).not.toBe("Folder referenced for the assistant: Site. No filesystem access was granted.");
    expect(multiple).not.toBe("Folders referenced for the assistant: Site, Assets. No filesystem access was granted.");
    expect(single).toContain("Site");
    expect(multiple).toContain("Site, Assets");
    expect(single + multiple).not.toMatch(/\{paths?\}/);
  });
});

it("translates the save warning and interpolates the storage reason in every dock locale", () => {
  const key = "Couldn't save this message";
  for (const locale of LOCALES) {
    const { t: translate } = createChatI18nAdapter({ locale, ...NO_HOST, ...SETTINGS });
    expect(translate(key), locale).not.toBe(key);
    const withReason = translate("Couldn't save this message: {reason}", { reason: "HTTP 503" });
    expect(withReason, locale).toContain("HTTP 503");
    expect(withReason, locale).not.toBe("Couldn't save this message: HTTP 503");
  }
});
