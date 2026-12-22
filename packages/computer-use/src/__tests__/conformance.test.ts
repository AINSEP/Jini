import { it } from 'vitest';
import { createFakeComputerDriver, runComputerUseDriverConformance } from '../testing/index.js';

runComputerUseDriverConformance(it, { makeDriver: () => createFakeComputerDriver(), target: { app: 'editor', window: 'main' } });
