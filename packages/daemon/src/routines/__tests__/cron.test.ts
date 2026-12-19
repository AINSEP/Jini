import { expect, it } from 'vitest';
import { parseCron } from '../cron.js';
import { RoutineScheduleError } from '../routine-errors.js';

it('keeps shared parser failures recognizable as daemon schedule errors', () => {
  expect(() => parseCron('0 0 31 FEB *')).toThrow(RoutineScheduleError);
});
