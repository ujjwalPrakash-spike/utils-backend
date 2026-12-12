import { z } from 'zod';
import { addDays, parseLocalDate, type LocalDate } from '../planning/date-utils';

export type HagenIntentKind =
  | 'weekly_review_past'
  | 'weekly_review_current'
  | 'date_completions'
  | 'readiness_check'
  | 'log_completion'
  | 'simulate_skip'
  | 'free_day'
  | 'reorder_chapters'
  | 'update_ce_targets'
  | 'pace_forecast'
  | 'select_proposal_option'
  | 'social_person_query'
  | 'general_advice'
  | 'clarify_ambiguous';

export interface InterpretedHagenIntent {
  intent: HagenIntentKind;
  targetDates: LocalDate[];
  dateRange: { from: LocalDate; to: LocalDate } | null;
  chapterQuery: string | null;
  firstTarget?: string | null;
  beforeTarget?: string | null;
  lectureCount?: number | null;
  problemCount?: number | null;
  dailyRate?: number | null;
  assignmentKind?: 'lectures' | 'practice' | 'revision' | null;
  oldResourceText?: string | null;
  itemRangeUpdate?: string | null;
  resourceNameUpdate?: string | null;
  observationNote: string | null;
  examQuery: 'ssc_je' | 'gate_psu' | 'ese' | null;
  optionIndex: number | null;
  personQuery: string | null;
  clarificationQuestion?: string | null;
  confidence: 'high' | 'medium';
}

export const llmIntentSchema = z.object({
  intent: z.enum([
    'weekly_review_past',
    'weekly_review_current',
    'date_completions',
    'readiness_check',
    'log_completion',
    'simulate_skip',
    'free_day',
    'reorder_chapters',
    'update_ce_targets',
    'pace_forecast',
    'select_proposal_option',
    'social_person_query',
    'general_advice',
    'clarify_ambiguous',
  ]),
  targetDates: z.array(z.string()).optional(),
  chapterQuery: z.string().nullable().optional(),
  firstTarget: z.string().nullable().optional(),
  beforeTarget: z.string().nullable().optional(),
  lectureCount: z.number().int().min(0).max(500).nullable().optional(),
  problemCount: z.number().int().min(0).max(2000).nullable().optional(),
  dailyRate: z.number().min(0.1).max(200).nullable().optional(),
  assignmentKind: z.enum(['lectures', 'practice', 'revision']).nullable().optional(),
  oldResourceText: z.string().nullable().optional(),
  itemRangeUpdate: z.string().nullable().optional(),
  resourceNameUpdate: z.string().nullable().optional(),
  observationNote: z.string().nullable().optional(),
  examQuery: z.enum(['ssc_je', 'gate_psu', 'ese']).nullable().optional(),
  optionIndex: z.number().int().min(0).max(5).nullable().optional(),
  personQuery: z.string().nullable().optional(),
  clarificationQuestion: z.string().nullable().optional(),
});

const WEEKDAY_NAMES: Record<string, number> = {
  sunday: 0,
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6,
};

export function getMondayOfWeek(date: LocalDate): LocalDate {
  const { year, month, day } = parseLocalDate(date);
  const dow = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  const offsetToMonday = dow === 0 ? -6 : 1 - dow;
  return addDays(date, offsetToMonday);
}

export function getLastCompletedWeekRange(asOfDate: LocalDate): {
  from: LocalDate;
  to: LocalDate;
} {
  const thisMonday = getMondayOfWeek(asOfDate);
  const lastMonday = addDays(thisMonday, -7);
  const lastSunday = addDays(thisMonday, -1);
  return { from: lastMonday, to: lastSunday };
}

export function getCurrentWeekRange(asOfDate: LocalDate): {
  from: LocalDate;
  to: LocalDate;
} {
  return { from: getMondayOfWeek(asOfDate), to: asOfDate };
}

/**
 * Resolves explicit ISO dates, "yesterday"/"today"/"tomorrow", and weekday names
 * in text without assuming a weekday automatically means "free this day".
 */
export function resolveMentionedDates(
  text: string,
  asOfDate: LocalDate,
  preferPastForLogOrLookup = false,
): LocalDate[] {
  const dates = new Set<LocalDate>();
  const lower = text.toLowerCase();

  const isoMatches = text.match(/\b\d{4}-\d{2}-\d{2}\b/g) ?? [];
  for (const d of isoMatches) {
    try {
      parseLocalDate(d);
      dates.add(d);
    } catch {
      // ignore invalid ISO date strings
    }
  }

  if (/\byesterday\b/.test(lower)) {
    dates.add(addDays(asOfDate, -1));
  }
  if (/\btoday\b/.test(lower)) {
    dates.add(asOfDate);
  }
  if (/\btomorrow\b/.test(lower)) {
    dates.add(addDays(asOfDate, 1));
  }

  const { year, month, day } = parseLocalDate(asOfDate);
  const currentDow = new Date(Date.UTC(year, month - 1, day)).getUTCDay();

  const resolveDayOfMonthOnOrAfter = (dom: number, anchor: LocalDate): LocalDate | null => {
    if (dom < 1 || dom > 31) return null;
    const p = parseLocalDate(anchor);
    const candidateMonth = dom >= p.day ? p.month : (p.month % 12) + 1;
    const candidateYear = dom >= p.day || p.month < 12 ? p.year : p.year + 1;
    const iso = `${candidateYear}-${String(candidateMonth).padStart(2, '0')}-${String(dom).padStart(2, '0')}`;
    try {
      parseLocalDate(iso);
      return iso;
    } catch {
      return null;
    }
  };

  const fromToMatch =
    /\bfrom\s+(\d{1,2})(?:st|nd|rd|th)?\s+(?:to|till|until|through|-)\s+(\d{1,2})(?:st|nd|rd|th)?\b/i.exec(
      lower,
    );
  const tillMatch =
    /\b(?:till|until|through)\s+(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)?\b/i.exec(
      lower,
    );
  if (fromToMatch) {
    const startIso = resolveDayOfMonthOnOrAfter(Number(fromToMatch[1]), asOfDate);
    const endIso = startIso
      ? resolveDayOfMonthOnOrAfter(Number(fromToMatch[2]), startIso)
      : null;
    if (startIso && endIso) {
      let cur = startIso;
      for (let i = 0; i < 14 && cur <= endIso; i++) {
        dates.add(cur);
        cur = addDays(cur, 1);
      }
    }
  } else if (tillMatch) {
    const endIso = resolveDayOfMonthOnOrAfter(Number(tillMatch[1]), asOfDate);
    if (endIso) {
      let cur = asOfDate;
      for (let i = 0; i < 14 && cur <= endIso; i++) {
        dates.add(cur);
        cur = addDays(cur, 1);
      }
    }
  } else {
    const ordMatches = lower.match(/\b(\d{1,2})(?:st|nd|rd|th)\b/g) ?? [];
    for (const m of ordMatches) {
      const dom = Number(m.replace(/\D/g, ''));
      const iso = resolveDayOfMonthOnOrAfter(dom, asOfDate);
      if (iso) dates.add(iso);
    }
  }

  for (const [name, targetDow] of Object.entries(WEEKDAY_NAMES)) {
    if (new RegExp(`\\b${name}\\b`, 'i').test(lower)) {
      if (preferPastForLogOrLookup) {
        const backDelta = (currentDow - targetDow + 7) % 7;
        dates.add(addDays(asOfDate, -backDelta));
      } else {
        const forwardDelta = (targetDow - currentDow + 7) % 7;
        dates.add(addDays(asOfDate, forwardDelta));
      }
    }
  }

  return [...dates].sort();
}

export function classifyHagenIntentDeterministic(params: {
  text: string;
  asOfDate: LocalDate;
  inheritedDates?: LocalDate[];
  hasPendingProposal?: boolean;
  knownPersonNames?: string[];
}): InterpretedHagenIntent {
  const { text, asOfDate } = params;
  const lower = text.toLowerCase().trim();

  // 1. Follow-up option selection ("Take the second option", "Choose option B")
  if (
    /\b(first|second|third|1st|2nd|3rd|option\s*[a-c1-3])\b/i.test(lower) &&
    (/\b(take|choose|pick|select|use|go with|approve)\b/i.test(lower) ||
      params.hasPendingProposal)
  ) {
    let optionIndex: number | null = null;
    if (/\b(first|1st|option\s*a|option\s*1)\b/i.test(lower)) optionIndex = 0;
    else if (/\b(second|2nd|option\s*b|option\s*2)\b/i.test(lower))
      optionIndex = 1;
    else if (/\b(third|3rd|option\s*c|option\s*3)\b/i.test(lower))
      optionIndex = 2;

    return {
      intent: 'select_proposal_option',
      targetDates: params.inheritedDates ?? [],
      dateRange: null,
      chapterQuery: null,
      observationNote: null,
      examQuery: null,
      optionIndex,
      personQuery: null,
      confidence: 'high',
    };
  }

  // 2. Weekly review (past completed week vs current week through today)
  if (
    /\bhow was (my|the|last) week\b/i.test(lower) ||
    /\blast week\b.*\b(summary|review|go|went|was)\b/i.test(lower)
  ) {
    return {
      intent: 'weekly_review_past',
      targetDates: [],
      dateRange: getLastCompletedWeekRange(asOfDate),
      chapterQuery: null,
      observationNote: null,
      examQuery: null,
      optionIndex: null,
      personQuery: null,
      confidence: 'high',
    };
  }

  if (
    /\bhow am i doing this week\b/i.test(lower) ||
    /\bthis week\b.*\b(summary|review|briefing|status|doing)\b/i.test(lower)
  ) {
    return {
      intent: 'weekly_review_current',
      targetDates: [],
      dateRange: getCurrentWeekRange(asOfDate),
      chapterQuery: null,
      observationNote: null,
      examQuery: null,
      optionIndex: null,
      personQuery: null,
      confidence: 'high',
    };
  }

  // 3. Readiness check ("Am I on track for SSC JE?")
  if (
    /\bon track\b|\breadiness\b|\bprepared for\b/i.test(lower) &&
    /\b(ssc\s*je|gate|psu|ese|upsc)\b/i.test(lower)
  ) {
    const examQuery = /ssc\s*je/i.test(lower)
      ? 'ssc_je'
      : /gate|psu/i.test(lower)
        ? 'gate_psu'
        : 'ese';
    return {
      intent: 'readiness_check',
      targetDates: [],
      dateRange: null,
      chapterQuery: null,
      observationNote: null,
      examQuery,
      optionIndex: null,
      personQuery: null,
      confidence: 'high',
    };
  }

  // 4. Date completions lookup ("What did I finish on Friday?")
  // Note: A weekday in a lookup question is NOT evidence to free that day.
  if (
    /\bwhat did i\b|\bwhat have i\b|\bcompleted on\b|\bfinished on\b/i.test(
      lower,
    )
  ) {
    const dates = resolveMentionedDates(text, asOfDate, true);
    return {
      intent: 'date_completions',
      targetDates: dates.length > 0 ? dates : (params.inheritedDates ?? []),
      dateRange: null,
      chapterQuery: null,
      observationNote: null,
      examQuery: null,
      optionIndex: null,
      personQuery: null,
      confidence: 'high',
    };
  }

  // 5. Conversational completion logging ("Finished Soil Mechanics yesterday. The sheet took longer than expected.")
  if (
    /^\s*(i\s+)?(finished|completed|done with)\b/i.test(lower) ||
    /\b(finished|completed)\b.+\b(yesterday|today)\b/i.test(lower)
  ) {
    const dates = resolveMentionedDates(text, asOfDate, true);
    const sentences = text
      .split(/[.!?]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const firstSentence = sentences[0] ?? text;
    const observationNote =
      sentences.length > 1 ? sentences.slice(1).join('. ') : null;
    const chapterMatch =
      /(?:finished|completed|done with)\s+(.+?)(?:\s+(?:yesterday|today|on\s+\w+|\d{4}-\d{2}-\d{2}))?$/i.exec(
        firstSentence,
      );
    const chapterQuery = chapterMatch?.[1]?.trim() ?? null;

    return {
      intent: 'log_completion',
      targetDates: dates.length > 0 ? dates : [asOfDate],
      dateRange: null,
      chapterQuery,
      observationNote,
      examQuery: null,
      optionIndex: null,
      personQuery: null,
      confidence: 'high',
    };
  }

  // 5b. Reorder chapters/topics ("can u make engineering dynamics before som topics")
  const reorderMatch =
    /\b(?:make|put|move|schedule|do)\s+(.+?)\s+(?:before|ahead of|first before)\s+(.+?)\s*(?:\?|$)/i.exec(
      lower,
    );
  if (reorderMatch) {
    return {
      intent: 'reorder_chapters',
      targetDates: [],
      dateRange: null,
      chapterQuery: null,
      firstTarget: reorderMatch[1].trim(),
      beforeTarget: reorderMatch[2].trim(),
      observationNote: null,
      examQuery: null,
      optionIndex: null,
      personQuery: null,
      confidence: 'high',
    };
  }

  // 5b-pace. Pace forecast ("if i complete 4 lectures a day when will i complete it")
  const paceMatch =
    /\b(\d+(?:\.\d+)?)\s+(lectures?|problems?|questions?|pyqs?|dpp)\s*(?:a|per|\/)\s*day\b/i.exec(
      lower,
    );
  if (
    paceMatch &&
    /\b(when|complete|finish|done|take|days|how long|by when)\b/i.test(lower)
  ) {
    const dailyRate = Number.parseFloat(paceMatch[1]);
    const unit = paceMatch[2].toLowerCase();
    const assignmentKind = unit.startsWith('lec') ? 'lectures' : 'practice';
    const forMatch = /\b(?:for|in|of)\s+([a-z0-9\s&-]+?)(?:\s+(?:when|if|at|\d+|please|$))/i.exec(
      text,
    );
    return {
      intent: 'pace_forecast',
      targetDates: [],
      dateRange: null,
      chapterQuery: forMatch?.[1]?.trim() || null,
      dailyRate,
      assignmentKind,
      observationNote: null,
      examQuery: null,
      optionIndex: null,
      personQuery: null,
      confidence: 'high',
    };
  }

  // 5c. Edit CE chapter lecture / problem target counts or resource names
  const renameResourceMatch =
    /\b(?:change|rename|edit|update|set|replace)\s+(?:(?:the\s+)?(?:name|resource|notes?|label|title)\s+(?:of\s+)?)?(.+?)\s+(?:to|with|as)\s+(.+?)(?:\s+(?:for|in)\s+([a-z0-9\s&-]+))?\s*$/i.exec(
      text,
    );
  if (
    renameResourceMatch &&
    !/^\s*\d+\s+(?:lectures?|problems?|questions?)/i.test(renameResourceMatch[2]) &&
    !/\b(friday|monday|tuesday|wednesday|thursday|saturday|sunday|\d{4}-\d{2}-\d{2})\b/i.test(
      lower,
    )
  ) {
    const oldText = renameResourceMatch[1].trim();
    const newText = renameResourceMatch[2].trim();
    const chap = renameResourceMatch[3]?.trim() || null;
    const assignmentKind = /\b(practice|dpp|pyq|workbook)\b/i.test(oldText)
      ? 'practice'
      : /\brevision\b/i.test(oldText)
        ? 'revision'
        : 'lectures';
    return {
      intent: 'update_ce_targets',
      targetDates: [],
      dateRange: null,
      chapterQuery: chap,
      assignmentKind,
      oldResourceText: oldText,
      itemRangeUpdate: newText,
      observationNote: null,
      examQuery: null,
      optionIndex: null,
      personQuery: null,
      confidence: 'high',
    };
  }

  // 5c-2. Natural source/provider update ("those lecture 38 were from nptel", "lectures are from NPTEL")
  const sourceFromMatch =
    /\b(?:those\s+)?(?:lectures?|practice|problems?|notes?|workbook)\s*(?:\d+\s*)?(?:are|were|is)\s+(?:from\s+)?([a-z0-9][a-z0-9\s.&+-]{1,60}?)(?:\s+(?:for|in)\s+([a-z0-9\s&-]+))?\s*$/i.exec(
      text,
    );
  if (
    sourceFromMatch &&
    !/\b(done|finished|completed|pending|remaining|left|due|scheduled)\b/i.test(
      lower,
    )
  ) {
    const newSource = sourceFromMatch[1].trim();
    const chap = sourceFromMatch[2]?.trim() || null;
    const assignmentKind = /\b(practice|problems?|workbook|dpp|pyq)\b/i.test(lower)
      ? 'practice'
      : 'lectures';
    return {
      intent: 'update_ce_targets',
      targetDates: [],
      dateRange: null,
      chapterQuery: chap,
      assignmentKind,
      itemRangeUpdate: newSource,
      observationNote: null,
      examQuery: null,
      optionIndex: null,
      personQuery: null,
      confidence: 'high',
    };
  }

  const lecMatch = /\b(\d+)\s+lectures?\b/i.exec(lower);
  const probMatch = /\b(\d+)\s+(?:problems?|questions?|pyqs?|dpp)\b/i.exec(lower);
  if (
    (lecMatch || probMatch) &&
    /\b(edit|change|update|set|make|have to do|need to do|got|total)\b/i.test(lower)
  ) {
    const lectureCount = lecMatch ? Number.parseInt(lecMatch[1], 10) : null;
    const problemCount = probMatch ? Number.parseInt(probMatch[1], 10) : null;
    const forMatch = /\b(?:for|in|on)\s+([a-z0-9\s&-]+?)(?:\s+(?:i\s+have|edit|change|update|set|make|to\s+\d+|\d+\s+lectures?|\d+\s+problems?|please|$))/i.exec(
      text,
    );
    const chapterQuery = forMatch?.[1]?.trim() || null;

    return {
      intent: 'update_ce_targets',
      targetDates: [],
      dateRange: null,
      chapterQuery,
      lectureCount,
      problemCount,
      observationNote: null,
      examQuery: null,
      optionIndex: null,
      personQuery: null,
      confidence: 'high',
    };
  }

  // 6. Explicit person query (only if a known person is explicitly named)
  if (params.knownPersonNames && params.knownPersonNames.length > 0) {
    const matchedPerson = params.knownPersonNames.find((name) =>
      new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(
        text,
      ),
    );
    if (
      matchedPerson &&
      !/\b(free|skip|move|reschedule|week)\b/i.test(lower)
    ) {
      return {
        intent: 'social_person_query',
        targetDates: [],
        dateRange: null,
        chapterQuery: null,
        observationNote: null,
        examQuery: null,
        optionIndex: null,
        personQuery: matchedPerson,
        confidence: 'high',
      };
    }
  }

  // 7. What-if skip simulation ("What happens if I skip Friday?")
  if (
    /\bwhat happens if\b|\bwhat if i skip\b|\bif i skip\b/i.test(lower)
  ) {
    const dates = resolveMentionedDates(text, asOfDate, false);
    return {
      intent: 'simulate_skip',
      targetDates: dates.length > 0 ? dates : (params.inheritedDates ?? []),
      dateRange: null,
      chapterQuery: null,
      observationNote: null,
      examQuery: null,
      optionIndex: null,
      personQuery: null,
      confidence: 'high',
    };
  }

  // 8. Free-day scheduling request ("Can I keep Friday free?", "keep 2026-12-11 off")
  if (
    /\b(keep|make|leave|have|take)\b.*\b(free|off)\b/i.test(lower) ||
    /\bday off\b/i.test(lower)
  ) {
    const dates = resolveMentionedDates(text, asOfDate, false);
    return {
      intent: 'free_day',
      targetDates: dates.length > 0 ? dates : (params.inheritedDates ?? []),
      dateRange: null,
      chapterQuery: null,
      observationNote: null,
      examQuery: null,
      optionIndex: null,
      personQuery: null,
      confidence: dates.length > 0 ? 'high' : 'medium',
    };
  }

  // Fallback: ambiguous request -> ask clarification or LLM intent fallback
  const fallbackDates = resolveMentionedDates(text, asOfDate, false);
  return {
    intent: fallbackDates.length > 0 ? 'free_day' : 'clarify_ambiguous',
    targetDates:
      fallbackDates.length > 0 ? fallbackDates : (params.inheritedDates ?? []),
    dateRange: null,
    chapterQuery: null,
    observationNote: null,
    examQuery: null,
    optionIndex: null,
    personQuery: null,
    confidence: 'medium',
  };
}
