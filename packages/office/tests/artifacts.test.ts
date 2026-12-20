import { describe, expect, it } from 'vitest';
import { createMemoryOffice, testOfficeArtifactsConformance } from '../src/testing.js';

testOfficeArtifactsConformance({ describe, expect, it }, createMemoryOffice);
