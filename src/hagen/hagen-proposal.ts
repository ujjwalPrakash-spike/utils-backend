import type { LocalDate } from '../planning/date-utils';
import type { SchedulerOutput } from '../planning/scheduler';
import type { PlacementCadence } from '../planning/placement-cadence';

export interface HagenOptionSummary {
  optionId: string;
  label: string;
  kind: 'apply_schedule' | 'keep_current';
  datesFreed: LocalDate[];
  openedDates?: { date: LocalDate; capacityUnits: number }[];
  placementCadence?: PlacementCadence;
  bufferDaysConsumed: number;
  bufferDaysBefore?: number;
  remainingBufferDays: number;
  protectedConflicts: string[];
  chapterSchedule?: {
    name: string;
    previousDeadline: LocalDate;
    requestedDeadline: LocalDate;
    approvedDeadline: LocalDate | null;
    forecastFinish: LocalDate;
  };
  chapterScope?: { deadlineMilestoneId: string | null; milestoneIds: string[] };
  bulkScope?:
    | { milestoneIds: string[]; finishBy: string }
    | { milestoneIds: string[]; exactDeadlines: Record<string, string> };
  movedMilestones: Array<{
    code: string;
    title?: string;
    fromStart: LocalDate;
    fromDue: LocalDate;
    toStart: LocalDate;
    toDue: LocalDate;
  }>;
  schedulerOutput?: SchedulerOutput;
}
