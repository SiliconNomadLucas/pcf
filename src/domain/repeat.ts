import type { RepeatCfg, RepeatRule, Task } from './task';
import { repeatCfgForRule } from './task';
import { addDays } from './sp-views';
import { nextLunarAnnualDate } from './lunar';

/** 重复任务日期推进（纯日期 UTC 计算，不依赖时区）。 */

function parts(dateStr: string): [number, number, number] {
  const [y, m, d] = dateStr.split('-').map(Number);
  return [y, m, d];
}

function fmt(y: number, m: number, d: number): string {
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export function weekdayOf(dateStr: string): number {
  const [y, m, d] = parts(dateStr);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function daysBetween(from: string, to: string): number {
  const [y1, m1, d1] = parts(from);
  const [y2, m2, d2] = parts(to);
  return Math.round(
    (Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86_400_000,
  );
}

export function nextRepeatDate(dateStr: string, rule: RepeatRule): string {
  const [y, m, d] = parts(dateStr);
  switch (rule) {
    case 'daily':
      return addDays(dateStr, 1);
    case 'weekdays': {
      let next = addDays(dateStr, 1);
      while (weekdayOf(next) === 0 || weekdayOf(next) === 6) next = addDays(next, 1);
      return next;
    }
    case 'weekly':
      return addDays(dateStr, 7);
    case 'monthly': {
      const total = y * 12 + (m - 1) + 1;
      const ny = Math.floor(total / 12);
      const nm = (total % 12) + 1;
      return fmt(ny, nm, Math.min(d, daysInMonth(ny, nm)));
    }
    case 'yearly': {
      const ny = y + 1;
      return fmt(ny, m, Math.min(d, daysInMonth(ny, m)));
    }
    case 'lunarYearly':
      return nextLunarAnnualDate(dateStr, 1);
    default:
      return dateStr;
  }
}

/** 目标月份第 n 个星期几（n=1-5）。 */
export function nthWeekdayOfMonth(year: number, month: number, weekday: number, nth: number): string {
  const firstDow = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  let day = 1 + ((weekday - firstDow + 7) % 7) + (Math.max(1, Math.min(5, nth)) - 1) * 7;
  if (day > daysInMonth(year, month)) day -= 7;
  return fmt(year, month, day);
}

function addMonths(dateStr: string, months: number): string {
  const [y, m, d] = parts(dateStr);
  const total = y * 12 + (m - 1) + months;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  return fmt(ny, nm, Math.min(d, daysInMonth(ny, nm)));
}

/** 按 SP RepeatCfg 计算下一次日期（不处理结束日期/暂停，仅推进）。 */
export function nextDateWithCfg(fromDate: string, cfg: RepeatCfg): string {
  const every = Math.max(1, Math.round(cfg.repeatEvery || 1));
  if (cfg.repeatCycle === 'day') return addDays(fromDate, every);
  if (cfg.repeatCycle === 'week') {
    const allowed = (cfg.weekdays ?? []).filter((d) => d >= 0 && d <= 6);
    if (allowed.length > 0) {
      let cursor = addDays(fromDate, 1);
      for (let guard = 0; guard < 370; guard += 1) {
        const diffWeeks = Math.floor(daysBetween(fromDate, cursor) / 7);
        if (allowed.includes(weekdayOf(cursor)) && diffWeeks < every) return cursor;
        cursor = addDays(cursor, 1);
      }
      return addDays(fromDate, 7 * every);
    }
    return addDays(fromDate, 7 * every);
  }
  if (cfg.repeatCycle === 'month') {
    if (cfg.monthlyWeekOfMonth != null && cfg.monthlyWeekday != null) {
      const [y, m] = parts(fromDate);
      const total = y * 12 + (m - 1) + every;
      const ny = Math.floor(total / 12);
      const nm = (total % 12) + 1;
      return nthWeekdayOfMonth(ny, nm, cfg.monthlyWeekday, cfg.monthlyWeekOfMonth);
    }
    return addMonths(fromDate, every);
  }
  if (cfg.repeatCycle === 'lunarYear') return nextLunarAnnualDate(fromDate, every);
  const [y, m, d] = parts(fromDate);
  const ny = y + every;
  return fmt(ny, m, Math.min(d, daysInMonth(ny, m)));
}

export function resolveRepeatCfg(task: Pick<Task, 'repeat' | 'repeatCfg'>): RepeatCfg | null {
  if (task.repeatCfg) return task.repeatCfg;
  return repeatCfgForRule(task.repeat ?? null);
}

/** V010-57：是否为「每日重复」（每 1 天），用于月视图显示开关判断。 */
export function isDailyRepeatTask(task: Pick<Task, 'repeat' | 'repeatCfg'>): boolean {
  const cfg = resolveRepeatCfg(task);
  return Boolean(cfg && cfg.repeatCycle === 'day' && cfg.repeatEvery === 1);
}

/** 重复当前是否生效（暂停/到结束日则跳过；resumeOnDay 到期自动恢复）。 */
export function isRepeatActive(task: Pick<Task, 'repeat' | 'repeatCfg'>, today: string): boolean {
  const cfg = resolveRepeatCfg(task);
  if (!cfg) return false;
  if (cfg.repeatUntilDay && today > cfg.repeatUntilDay) return false;
  if (cfg.startDate && today < cfg.startDate) return false;
  if (cfg.isPaused) {
    return Boolean(cfg.resumeOnDay && today >= cfg.resumeOnDay);
  }
  return true;
}

/** 按配置推进下一次计划/截止日期；保持原计划-截止间隔，支持 deadlineOffsetDays。 */
export function nextRepeatDatesWithCfg(
  task: Pick<Task, 'scheduled' | 'due' | 'repeat' | 'repeatCfg'>,
  today: string,
): { scheduled: string | null; due: string | null; skipped: boolean } {
  const cfg = resolveRepeatCfg(task);
  if (!cfg) return { scheduled: task.scheduled ?? null, due: task.due ?? null, skipped: true };
  if (cfg.repeatUntilDay && today > cfg.repeatUntilDay) {
    return { scheduled: null, due: null, skipped: true };
  }
  if (cfg.startDate && today < cfg.startDate) {
    return { scheduled: cfg.startDate, due: null, skipped: false };
  }

  if (task.scheduled || task.due) {
    const anchor = cfg.afterCompletion ? today : (task.scheduled ?? task.due ?? today);
    const gap = task.scheduled && task.due ? Math.max(0, daysBetween(task.scheduled, task.due)) : null;
    let next = nextDateWithCfg(anchor, cfg);
    if (cfg.fallBehind === 'LATEST' && next < today) {
      let guard = 0;
      while (next < today && guard < 400) {
        next = nextDateWithCfg(next, cfg);
        guard += 1;
      }
    }
    if (cfg.repeatUntilDay && next > cfg.repeatUntilDay) {
      return { scheduled: null, due: null, skipped: true };
    }
    if (task.scheduled) {
      return {
        scheduled: next,
        due:
          cfg.deadlineOffsetDays != null
            ? addDays(next, cfg.deadlineOffsetDays)
            : gap === null
              ? null
              : addDays(next, gap),
        skipped: false,
      };
    }
    return { scheduled: null, due: next, skipped: false };
  }
  const next = nextDateWithCfg(today, cfg);
  if (cfg.repeatUntilDay && next > cfg.repeatUntilDay) {
    return { scheduled: null, due: null, skipped: true };
  }
  return { scheduled: next, due: null, skipped: false };
}

/** 计算重复任务下一次出现的 scheduled / due（保持原计划-截止间隔）。 */
export function nextRepeatDates(
  task: Pick<Task, 'scheduled' | 'due' | 'repeat' | 'repeatCfg'>,
  today: string,
): { scheduled: string | null; due: string | null } {
  if (task.repeatCfg) {
    const res = nextRepeatDatesWithCfg(task, today);
    return { scheduled: res.scheduled, due: res.due };
  }
  const rule = task.repeat;
  if (!rule) return { scheduled: task.scheduled ?? null, due: task.due ?? null };
  if (task.scheduled) {
    const nextScheduled = nextRepeatDate(task.scheduled, rule);
    const gap = task.due ? daysBetween(task.scheduled, task.due) : null;
    const nextDue = gap === null ? null : addDays(nextScheduled, gap);
    return { scheduled: nextScheduled, due: nextDue };
  }
  if (task.due) {
    return { scheduled: null, due: nextRepeatDate(task.due, rule) };
  }
  return { scheduled: nextRepeatDate(today, rule), due: null };
}

/** 预生成实例的日期范围（单条重复任务最多预生成这么多条，防止无限循环）。 */
const REPEAT_PREVIEW_LIMIT = 64;

export interface RepeatOccurrence {
  date: string;
  scheduled: string | null;
  due: string | null;
}

/**
 * 参考 Plan-To-Day 的预生成思路：按重复配置列出 [fromDate, toDate] 区间内、基准任务之后的未来实例日期。
 * 仅做视图投影（不写回 Markdown），避免在 Todo.md 里复制大量重复行；完成后重复（afterCompletion）不预生成。
 */
export function listRepeatOccurrences(
  task: Pick<Task, 'scheduled' | 'due' | 'repeat' | 'repeatCfg'>,
  fromDate: string,
  toDate: string,
  limit = REPEAT_PREVIEW_LIMIT,
): RepeatOccurrence[] {
  const cfg = resolveRepeatCfg(task);
  if (!cfg || cfg.afterCompletion) return [];
  if (cfg.isPaused && !cfg.resumeOnDay) return [];
  const baseDate = task.scheduled ?? task.due;
  if (!baseDate) return [];
  const out: RepeatOccurrence[] = [];
  const gap = task.scheduled && task.due ? Math.max(0, daysBetween(task.scheduled, task.due)) : null;
  // 暂停后恢复的日期、配置里的开始日期：早于它们的实例不展示
  const lowerLimit = cfg.isPaused && cfg.resumeOnDay ? cfg.resumeOnDay : cfg.startDate ?? null;
  let cursor = baseDate;
  for (let guard = 0; guard < 1000 && out.length < limit; guard += 1) {
    let next = nextDateWithCfg(cursor, cfg);
    if (next <= cursor) break; // 防止无效配置导致死循环
    cursor = next;
    if (lowerLimit && next < lowerLimit) continue;
    if (cfg.repeatUntilDay && next > cfg.repeatUntilDay) break;
    if (next > toDate) break;
    if (next < fromDate) continue;
    const scheduled = task.scheduled ? next : null;
    const due = task.scheduled
      ? cfg.deadlineOffsetDays != null
        ? addDays(next, cfg.deadlineOffsetDays)
        : gap === null
          ? null
          : addDays(next, gap)
      : next;
    out.push({ date: next, scheduled, due });
  }
  return out;
}

/**
 * 把重复任务的未来实例投影进任务列表（仅用于规划表/日程等视图，返回新数组，不修改入参、不落盘）。
 * 虚拟实例与原任务共享 pfcId，带 repeatVirtual/repeatVirtualDate 标记，视图中只读展示并标注为重复预览。
 */
export function expandRepeatOccurrences(
  tasks: readonly Task[],
  fromDate: string,
  toDate: string,
): Task[] {
  const out: Task[] = [...tasks];
  for (const task of tasks) {
    if (task.done || task.archived || task.parent !== null) continue;
    const occurrences = listRepeatOccurrences(task, fromDate, toDate);
    for (const occ of occurrences) {
      out.push({
        ...task,
        tags: [...task.tags],
        scheduled: occ.scheduled,
        due: occ.due,
        repeatVirtual: true,
        repeatVirtualDate: occ.date,
      });
    }
  }
  return out;
}

/** 供 UI 展示：重复配置速览文案。 */
export function describeRepeat(task: Pick<Task, 'repeat' | 'repeatCfg'>): string {
  const cfg = resolveRepeatCfg(task);
  if (!cfg) return '不重复';
  if (cfg.isPaused) return cfg.resumeOnDay ? `已暂停（${cfg.resumeOnDay} 恢复）` : '已暂停';
  const weekNames = ['日', '一', '二', '三', '四', '五', '六'];
  const every = cfg.repeatEvery > 1 ? `每 ${cfg.repeatEvery} ` : '';
  let main: string;
  if (cfg.repeatCycle === 'day') main = cfg.repeatEvery > 1 ? `每 ${cfg.repeatEvery} 天` : '每天';
  else if (cfg.repeatCycle === 'week') {
    if (cfg.weekdays.length > 0) main = `${every}周 ${cfg.weekdays.map((d) => `周${weekNames[d] ?? d}`).join('、')}`;
    else main = cfg.repeatEvery > 1 ? `每 ${cfg.repeatEvery} 周` : '每周';
  } else if (cfg.repeatCycle === 'month') {
    if (cfg.monthlyWeekOfMonth && cfg.monthlyWeekday != null) {
      main = `${every}月第 ${cfg.monthlyWeekOfMonth} 个周${weekNames[cfg.monthlyWeekday] ?? cfg.monthlyWeekday}`;
    } else main = cfg.repeatEvery > 1 ? `每 ${cfg.repeatEvery} 个月` : '每月';
  } else if (cfg.repeatCycle === 'lunarYear') {
    main = cfg.repeatEvery > 1 ? `每 ${cfg.repeatEvery} 个农历年` : '农历每年';
  } else main = cfg.repeatEvery > 1 ? `每 ${cfg.repeatEvery} 年` : '每年';
  if (cfg.afterCompletion) main += '（完成后）';
  if (cfg.repeatUntilDay) main += ` · 至 ${cfg.repeatUntilDay}`;
  return main;
}