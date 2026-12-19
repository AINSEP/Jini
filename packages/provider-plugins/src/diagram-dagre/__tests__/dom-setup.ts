/** DOM test setup for the diagram provider's jsdom tests (vitest.config.ts routes `src/diagram-*` to
 * jsdom). Imported first by each DOM test file rather than as a package-wide setup file. */
import { afterEach } from 'vitest';

afterEach(() => { document.body.replaceChildren(); });
