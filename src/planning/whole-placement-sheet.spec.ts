import { addDays } from './date-utils';
import type { SchedulerInput } from './scheduler';
import { planWholePlacementSheet } from './whole-placement-sheet';

const today = '2026-12-15';
const deadline = addDays(today, 118);
const goal = {
  id: 'ordered',
  title: 'Pattern Wise',
  targetDate: '2027-06-30',
  isProtected: true,
};
const sheet = { id: 'pattern', title: goal.title };
const questions = Array.from({ length: 355 }, (_, index) => ({
  id: `q${index}`,
  title: `Question ${index + 1}`,
  milestoneId: `m${index}`,
}));
const input: SchedulerInput = {
  mode: 'forecast',
  goals: [goal],
  dependencies: [],
  capacities: [
    ...Array.from({ length: 118 }, (_, index) => ({
      date: addDays(today, index),
      capacityUnits: 1,
      purpose: 'study' as const,
    })),
    { date: deadline, capacityUnits: 2, purpose: 'contingency' },
  ],
  milestones: [
    ...questions.map((question) => ({
      id: question.milestoneId,
      code: question.id,
      title: question.title,
      goalId: goal.id,
      kind: 'dsa_question',
      status: 'pending' as const,
      completedOn: null,
      startDate: today,
      dueDate: today,
      originalEstimateDays: 0.5,
      remainingEstimateDays: 0.5,
      policy: 'movable' as const,
      allocatedDays: { [today]: 0.5 },
    })),
    {
      id: 'ce',
      code: 'CE',
      title: 'Civil lecture',
      goalId: 'ce',
      kind: 'study',
      status: 'pending',
      completedOn: null,
      startDate: today,
      dueDate: today,
      originalEstimateDays: 1,
      remainingEstimateDays: 1,
      policy: 'fixed',
      allocatedDays: { [today]: 1 },
    },
  ],
};

describe('whole placement sheet', () => {
  it('schedules all questions in one preview with the smallest pace change', () => {
    const result = planWholePlacementSheet(input, sheet, questions, {
      today,
      from: today,
      to: deadline,
      perDay: 3,
    });
    expect(result.cadence?.days.flatMap((day) => day.questions)).toEqual(
      questions.map((question) => question.title),
    );
    expect(
      result.cadence?.days.filter((day) => day.questions.length > 3),
    ).toEqual([
      {
        date: addDays(deadline, -1),
        questions: questions.slice(-4).map((question) => question.title),
      },
    ]);
    expect(result.output?.consumedContingencyDates).toEqual([]);
    expect(result.output?.milestones.at(-1)).toMatchObject({
      moved: false,
      allocatedDays: { [today]: 1 },
    });
  });

  it('honors a hard cap and reports the actual shortfall', () => {
    const result = planWholePlacementSheet(input, sheet, questions, {
      today,
      from: today,
      to: deadline,
      perDay: 3,
      strictPace: true,
    });
    expect(result.cadence).toBeNull();
    expect(result.maxByDeadline).toBe(354);
    expect(result.conflicts[0]).toContain('354 of 355');
  });
});
