import { Injectable } from '@nestjs/common';
import { LocalDate, todayInKolkata } from '../planning/date-utils';

@Injectable()
export class ClockService {
  now(): Date {
    return new Date();
  }

  todayKolkata(): LocalDate {
    return todayInKolkata();
  }
}
