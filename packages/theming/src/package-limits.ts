export const maxManifestBytes = 1_048_576;
export const maxThemeCssBytes = 1_048_576;
export const maxPackageFonts = 128;
export const maxPackageFontBytes = 8_388_608;
export const maxPackageTotalFontBytes = 33_554_432;
export const maxPackageImageBytes = 2_097_152;

/** Host budgets for a single design-system package. Byte limits apply before decoding. */
export interface ThemePackageLimits {
  readonly maxManifestBytes: number;
  readonly maxThemeCssBytes: number;
  readonly maxPackageFonts: number;
  readonly maxPackageFontBytes: number;
  readonly maxPackageTotalFontBytes: number;
  /** Per backdrop picture; a theme has at most two. */
  readonly maxPackageImageBytes: number;
  readonly maxZipBytes: number;
}

export function resolveThemePackageLimits(overrides: Partial<ThemePackageLimits> = {}): ThemePackageLimits {
  const {
    maxManifestBytes: manifestBytes = maxManifestBytes,
    maxThemeCssBytes: cssBytes = maxThemeCssBytes,
    maxPackageFonts: fontCount = maxPackageFonts,
    maxPackageFontBytes: fontBytes = maxPackageFontBytes,
    maxPackageTotalFontBytes: totalFontBytes = maxPackageTotalFontBytes,
    maxPackageImageBytes: imageBytes = maxPackageImageBytes,
    maxZipBytes = manifestBytes + cssBytes + totalFontBytes + 2 * imageBytes + 65_536,
  } = overrides;
  const resolved = {
    maxManifestBytes: manifestBytes, maxThemeCssBytes: cssBytes, maxPackageFonts: fontCount,
    maxPackageFontBytes: fontBytes, maxPackageTotalFontBytes: totalFontBytes, maxPackageImageBytes: imageBytes, maxZipBytes,
  };
  validateLimits(resolved);
  return resolved;
}

function validateLimits(resolved: ThemePackageLimits): void {
  // Invalid numeric budgets must never silently disable a size check.
  for (const [key, value] of Object.entries(resolved)) {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw Object.assign(new RangeError(`Theme package limit ${key} must be a nonnegative safe integer.`), {
        code: 'THEME_PACKAGE_LIMIT_INVALID',
      });
    }
  }
}

export const manifestSizeError = (limit: number): string => `manifest.json can be up to ${limit} bytes.`;
export const cssSizeError = (limit: number): string => `Theme CSS can be up to ${limit} bytes.`;
export const fontCountError = (limit: number): string => `A design system can bring up to ${limit} font files.`;
export const fontSizeError = (limit: number): string => `Each font file can be up to ${limit} bytes.`;
export const totalFontSizeError = (limit: number): string => `Font files can use up to ${limit} bytes per package.`;
export const imageSizeError = (limit: number): string => `Each backdrop picture can be up to ${limit} bytes.`;
