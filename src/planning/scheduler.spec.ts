import { computeSchedule, SchedulerDayCapacityInput } from './scheduler';

function buildDec2026Capacities(): SchedulerDayCapacityInput[] {
  const days: SchedulerDayCapacityInput[] = [];
  for (let d = 7; d <= 17; d++) {
    const date = `2026-12-${String(d).padStart(2, '0')}`;
    days.push({
      date,
      capacityUnits: 1,
      purpose: d === 15 ? 'contingency' : 'study',
    });
  }
  return days;
}

describe('computeSchedule (pure scheduler)', () => {
  it('forecasts the exact Dec 2026 A->B->C->D cascade and consumes 1 contingency day', () => {
    const output = computeSchedule({
      mode: 'forecast',
      goals: [
        {
          id: 'g-syllabus',
          title: 'CE Syllabus Finish',
          targetDate: '2026-12-20',
          isProtected: true,
        },
      ],
      milestones: [
        {
          id: 'm-a',
          code: 'A',
          title: 'Chapter A',
          goalId: 'g-syllabus',
          kind: 'study',
          status: 'completed',
          completedOn: '2026-12-09',
          startDate: '2026-12-07',
          dueDate: '2026-12-08',
          originalEstimateDays: 2,
          remainingEstimateDays: 0,
          policy: 'movable',
          allocatedDays: { '2026-12-07': 1, '2026-12-08': 1 },
        },
        {
          id: 'm-b',
          code: 'B',
          title: 'Chapter B',
          goalId: 'g-syllabus',
          kind: 'study',
          status: 'pending',
          completedOn: null,
          startDate: '2026-12-09',
          dueDate: '2026-12-12',
          originalEstimateDays: 4,
          remainingEstimateDays: 4,
          policy: 'movable',
          allocatedDays: {
            '2026-12-09': 1,
            '2026-12-10': 1,
            '2026-12-11': 1,
            '2026-12-12': 1,
          },
        },
        {
          id: 'm-c',
          code: 'C',
          title: 'Chapter C',
          goalId: 'g-syllabus',
          kind: 'study',
          status: 'pending',
          completedOn: null,
          startDate: '2026-12-13',
          dueDate: '2026-12-14',
          originalEstimateDays: 2,
          remainingEstimateDays: 2,
          policy: 'movable',
          allocatedDays: { '2026-12-13': 1, '2026-12-14': 1 },
        },
        {
          id: 'm-d',
          code: 'D',
          title: 'Chapter D',
          goalId: 'g-syllabus',
          kind: 'study',
          status: 'pending',
          completedOn: null,
          startDate: '2026-12-16',
          dueDate: '2026-12-16',
          originalEstimateDays: 1,
          remainingEstimateDays: 1,
          policy: 'movable',
          allocatedDays: { '2026-12-16': 1 },
        },
      ],
      dependencies: [
        { predecessorId: 'm-a', successorId: 'm-b' },
        { predecessorId: 'm-b', successorId: 'm-c' },
        { predecessorId: 'm-c', successorId: 'm-d' },
      ],
      capacities: buildDec2026Capacities(),
    });

    expect(output.ok).toBe(true);
    expect(output.conflicts).toHaveLength(0);
    expect(output.bufferDaysConsumed).toBe(1);
    expect(output.remainingBufferDays).toBe(0);
    expect(output.consumedContingencyDates).toEqual(['2026-12-15']);

    const byCode = new Map(output.milestones.map((m) => [m.code, m]));
    expect(byCode.get('B')).toMatchObject({
      startDate: '2026-12-10',
      dueDate: '2026-12-13',
      moved: true,
    });
    expect(byCode.get('C')).toMatchObject({
      startDate: '2026-12-14',
      dueDate: '2026-12-15',
      moved: true,
    });
    expect(byCode.get('D')).toMatchObject({
      startDate: '2026-12-16',
      dueDate: '2026-12-16',
      moved: false,
    });
  });

  it('supports half-day DSA batches sharing a single date without rounding up', () => {
    const output = computeSchedule({
      mode: 'forecast',
      goals: [
        {
          id: 'g-dsa',
          title: 'DSA',
          targetDate: '2026-12-15',
          isProtected: false,
        },
      ],
      milestones: [
        {
          id: 'm-1',
          code: 'CE-1',
          title: 'Half day CE',
          goalId: 'g-dsa',
          kind: 'study',
          status: 'pending',
          completedOn: null,
          startDate: '2026-12-10',
          dueDate: '2026-12-10',
          originalEstimateDays: 0.5,
          remainingEstimateDays: 0.5,
          policy: 'movable',
          allocatedDays: { '2026-12-10': 0.5 },
        },
        {
          id: 'm-2',
          code: 'DSA-1',
          title: 'Small DSA batch',
          goalId: 'g-dsa',
          kind: 'dsa_batch',
          status: 'pending',
          completedOn: null,
          startDate: '2026-12-10',
          dueDate: '2026-12-10',
          originalEstimateDays: 0.5,
          remainingEstimateDays: 0.5,
          policy: 'movable',
          allocatedDays: {},
        },
      ],
      dependencies: [],
      capacities: [{ date: '2026-12-10', capacityUnits: 1, purpose: 'study' }],
    });

    expect(output.ok).toBe(true);
    const dsa = output.milestones.find((m) => m.code === 'DSA-1');
    expect(dsa).toMatchObject({
      startDate: '2026-12-10',
      dueDate: '2026-12-10',
      allocatedDays: { '2026-12-10': 0.5 },
    });
  });

  it('detects dependency cycles and protected goal threats', () => {
    const cycleOutput = computeSchedule({
      mode: 'baseline',
      goals: [],
      milestones: [
        {
          id: 'a',
          code: 'A',
          title: 'A',
          goalId: 'g',
          kind: 'study',
          status: 'pending',
          completedOn: null,
          startDate: '2026-12-10',
          dueDate: '2026-12-10',
          originalEstimateDays: 1,
          remainingEstimateDays: 1,
          policy: 'movable',
          allocatedDays: {},
        },
        {
          id: 'b',
          code: 'B',
          title: 'B',
          goalId: 'g',
          kind: 'study',
          status: 'pending',
          completedOn: null,
          startDate: '2026-12-11',
          dueDate: '2026-12-11',
          originalEstimateDays: 1,
          remainingEstimateDays: 1,
          policy: 'movable',
          allocatedDays: {},
        },
      ],
      dependencies: [
        { predecessorId: 'a', successorId: 'b' },
        { predecessorId: 'b', successorId: 'a' },
      ],
      capacities: [
        { date: '2026-12-10', capacityUnits: 1, purpose: 'study' },
        { date: '2026-12-11', capacityUnits: 1, purpose: 'study' },
      ],
    });
    expect(cycleOutput.ok).toBe(false);
    expect(cycleOutput.conflicts[0].type).toBe('dependency_cycle');

    const threatenedOutput = computeSchedule({
      mode: 'forecast',
      goals: [
        {
          id: 'g-prot',
          title: 'Protected Syllabus',
          targetDate: '2026-12-11',
          isProtected: true,
        },
      ],
      milestones: [
        {
          id: 'm1',
          code: 'M1',
          title: 'M1',
          goalId: 'g-prot',
          kind: 'study',
          status: 'pending',
          completedOn: null,
          startDate: '2026-12-10',
          dueDate: '2026-12-11',
          originalEstimateDays: 3,
          remainingEstimateDays: 3,
          policy: 'movable',
          allocatedDays: {},
        },
      ],
      dependencies: [],
      capacities: [
        { date: '2026-12-10', capacityUnits: 1, purpose: 'study' },
        { date: '2026-12-11', capacityUnits: 1, purpose: 'study' },
        { date: '2026-12-12', capacityUnits: 1, purpose: 'study' },
      ],
    });
    expect(threatenedOutput.ok).toBe(false);
    expect(threatenedOutput.conflicts[0]).toMatchObject({
      type: 'protected_goal_threatened',
      runwayLostDays: 1,
    });
  });
});
