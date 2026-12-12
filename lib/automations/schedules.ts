export const SCHEDULES = [
  { id: "5m", rule: "RRULE:FREQ=MINUTELY;INTERVAL=5", labelKey: "automations.schedule.5m" },
  { id: "15m", rule: "RRULE:FREQ=MINUTELY;INTERVAL=15", labelKey: "automations.schedule.15m" },
  { id: "hourly", rule: "RRULE:FREQ=HOURLY;INTERVAL=1", labelKey: "automations.schedule.hourly" },
  { id: "daily", rule: "RRULE:FREQ=DAILY;INTERVAL=1;BYHOUR=9;BYMINUTE=0", labelKey: "automations.schedule.daily" },
  { id: "weekdays", rule: "RRULE:FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,TU,WE,TH,FR;BYHOUR=9;BYMINUTE=0", labelKey: "automations.schedule.weekdays" },
  { id: "weekly", rule: "RRULE:FREQ=WEEKLY;INTERVAL=1;BYDAY=MO;BYHOUR=9;BYMINUTE=0", labelKey: "automations.schedule.weekly" },
] as const;
