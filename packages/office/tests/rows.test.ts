import { describe, expect, it } from 'vitest';
import { createMemoryUnitOfWork, testRevisionedStoreConformance } from '../src/testing.js';

testRevisionedStoreConformance({ describe, expect, it }, createMemoryUnitOfWork);
