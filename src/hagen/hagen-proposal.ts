import type { LocalDate } from '../planning/date-utils';
import type { SchedulerOutput } from '../planning/scheduler';

export interface HagenOptionSummary {
  optionId: string;
  label: string;
  kind: 'apply_schedule' | 'keep_current';
  datesFreed: LocalDate[];
  bufferDaysConsumed: number;
  remainingBufferDays: number;
  protectedConflicts: string[];
  movedMilestones: Array<{
    code: string;
    fromStart: LocalDate;
    fromDue: LocalDate;
    toStart: LocalDate;
    toDue: LocalDate;
  }>;
  schedulerOutput?: SchedulerOutput;
}
