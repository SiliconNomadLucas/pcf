import { addDays, formatDateWithWeekday } from './sp-views';
import { taskEstimate, type Task } from './task';

/**
 * v0.1.x 视图扩展纯逻辑（V010-14~18）：规划表列 / 日程数据 / 看板列 / 艾森豪威尔矩阵。
 * 不依赖 Obsidian / DOM / IO；输入任务数组与日期，输出可直接渲染的分组；不修改入参。
 */

const WEEKDAYS_SHORT = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

export function parseYmd(dateStr: string): [number, number, number] {
  const [y, m, d] = dateStr.split('-').map(Number);
  return [y, m, d];
}

export function weekdayIndex(dateStr: string): number {
  const [y, m, d] = parseYmd(dateStr);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function weekdayShort(dateStr: string): string {
  return WEEKDAYS_SHORT[weekdayIndex(dateStr)] ?? '';
}

export function formatDateCN(dateStr: string): string {
  const [y, m, d] = parseYmd(dateStr);
  return `${y}年${m}月${d}日 ${weekdayShort(dateStr)}`;
}

export function isDateString(value: string | null | undefined): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

// ---------------------------------------------------------------------------
// V010-14 规划表：按天列 + 每日容量
// ---------------------------------------------------------------------------

export interface PlannerColumn {
  date: string;
  label: string;
  weekday: string;
  plannedMinutes: number;
  capacityMinutes: number;
  tasks: Task[];
}

/** 任务在规划表中的归属日期：优先计划日期（>=今天），否则截止日期（>=今天）。 */
export function plannerDateOf(task: Task, today: string): string | null {
  if (task.scheduled && task.scheduled >= today) return task.scheduled;
  if (task.due && task.due >= today) return task.due;
  return null;
}

export function buildPlannerColumns(
  tasks: readonly Task[],
  today: string,
  capacityMinutes: number,
  baseDays = 7,
): PlannerColumn[] {
  const top = tasks.filter((t) => t.parent === null && !t.done);
  const byDate = new Map<string, Task[]>();
  for (const task of top) {
    const date = plannerDateOf(task, today);
    if (!date) continue;
    const list = byDate.get(date) ?? [];
    list.push(task);
    byDate.set(date, list);
  }
  const dates = new Set<string>();
  for (let i = 0; i < baseDays; i += 1) dates.add(addDays(today, i));
  for (const date of byDate.keys()) dates.add(date);
  return [...dates]
    .sort()
    .map((date) => {
      const list = byDate.get(date) ?? [];
      return {
        date,
        label: formatDateWithWeekday(date),
        weekday: weekdayShort(date),
        plannedMinutes: list.reduce((sum, t) => sum + taskEstimate(t), 0),
        capacityMinutes,
        tasks: list,
      };
    });
}

// ---------------------------------------------------------------------------
// V010-15 日程：日/周/月数据
// ---------------------------------------------------------------------------

export interface ScheduleEvent {
  task: Task;
  time: string | null;
  minutes: number | null;
  /** 该事件由计划时间还是截止时间落在当前日期：拖拽时修改对应字段。 */
  anchor?: 'scheduled' | 'due';
}

export interface ScheduleDay {
  date: string;
  allDay: ScheduleEvent[];
  timed: ScheduleEvent[];
}

function minutesOfTime(time: string | null): number | null {
  if (!time || !/^([01]\d|2[0-3]):([0-5]\d)$/.test(time)) return null;
  const [h, m] = time.split(':').map(Number);
  return h * 60 + m;
}

/** 某天日程：顶层未完成任务按 scheduled/due 归日；带时刻者按时刻排序，否则进全天区。 */
export function buildScheduleDay(tasks: readonly Task[], date: string): ScheduleDay {
  const allDay: ScheduleEvent[] = [];
  const timed: ScheduleEvent[] = [];
  for (const task of tasks) {
    if (task.parent !== null || task.done) continue;
    const onScheduled = task.scheduled === date;
    const onDue = task.due === date;
    if (!onScheduled && !onDue) continue;
    const time = onScheduled ? (task.scheduledTime ?? null) : (task.dueTime ?? null);
    const ev: ScheduleEvent = { task, time, minutes: minutesOfTime(time), anchor: onScheduled ? 'scheduled' : 'due' };
    if (ev.minutes !== null) timed.push(ev);
    else allDay.push(ev);
  }
  timed.sort((a, b) => (a.minutes ?? 0) - (b.minutes ?? 0));
  return { date, allDay, timed };
}

/** 以 date 所在周的周一为起点，返回 7 天。 */
export function weekDatesOf(date: string, weekStartsOn: 0 | 1 = 1): string[] {
  const wd = weekdayIndex(date); // 0=Sun
  let offset: number;
  if (weekStartsOn === 0) offset = -wd;
  else offset = wd === 0 ? -6 : 1 - wd;
  const start = addDays(date, offset);
  return Array.from({ length: 7 }, (_, i) => addDays(start, i));
}

/** 周列标题顺序（周日开头或周一开头）。 */
export function weekDayHeaders(weekStartsOn: 0 | 1 = 1): string[] {
  const names = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const start = weekStartsOn === 0 ? 0 : 1;
  return Array.from({ length: 7 }, (_, i) => names[(start + i) % 7]);
}

export interface MonthCell {
  date: string;
  inMonth: boolean;
}

/** 6x7 月历网格（42 天）；默认以周一为首列，weekStartsOn=0 时以周日为首列。 */
export function buildMonthGrid(date: string, weekStartsOn: 0 | 1 = 1): MonthCell[] {
  const [y, m] = parseYmd(date);
  const first = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-01`;
  const firstWd = weekdayIndex(first);
  const startOffset = weekStartsOn === 0 ? -firstWd : firstWd === 0 ? -6 : 1 - firstWd;
  const start = addDays(first, startOffset);
  return Array.from({ length: 42 }, (_, i) => {
    const d = addDays(start, i);
    const [dy, dm] = parseYmd(d);
    return { date: d, inMonth: dy === y && dm === m };
  });
}

export function monthTitleOf(date: string): string {
  const [y, m] = parseYmd(date);
  return `${y}年${m}月`;
}
