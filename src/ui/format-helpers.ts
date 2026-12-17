// 纯格式化/日期辅助函数（不依赖 Obsidian 与 DOM，可直接做单元测试）。
import { TaskValidationError } from '../domain/errors';
import { getTodayDate } from '../domain/sp-views';
import { weekDatesOf } from '../domain/views-extra';
import type { AddChips } from './view-types';

const MONTH_NAMES_CN = [
  '一月', '二月', '三月', '四月', '五月', '六月',
  '七月', '八月', '九月', '十月', '十一月', '十二月',
];

export function isoWeekNumber(dateStr: string): number {
  const [y, m, d] = dateStr.split('-').map(Number);
  const target = new Date(Date.UTC(y, m - 1, d));
  const dayNr = target.getUTCDay() || 7;
  target.setUTCDate(target.getUTCDate() + 4 - dayNr);
  const yearStart = new Date(Date.UTC(target.getUTCFullYear(), 0, 1));
  return Math.ceil(((target.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
}

export function scheduleWeekTitle(dateStr: string, weekStartsOn: 0 | 1 = 1): string {
  const days = weekDatesOf(dateStr, weekStartsOn);
  const [y1, m1, d1] = days[0].split('-').map(Number);
  const [, m2, d2] = days[6].split('-').map(Number);
  const weekNo = isoWeekNumber(weekStartsOn === 0 ? days[1] : days[0]);
  const range = m1 === m2 ? `${m1}月 ${d1} – ${d2}` : `${m1}月 ${d1} – ${m2}月 ${d2}`;
  return `第 ${weekNo} 周 · ${range}`;
}

export function scheduleMonthTitle(dateStr: string): string {
  const [y, m] = dateStr.split('-').map(Number);
  return `${MONTH_NAMES_CN[m - 1] ?? `${m}月`} ${y}`;
}

export function emptyChips(): AddChips {
  return { project: null, scheduled: null, due: null, priority: null, tags: [], timeEstimate: null, repeat: null };
}

export function mergeTags(base: string[], extra: string[]): string[] {
  const out: string[] = [];
  for (const raw of [...base, ...extra]) {
    const tag = raw.trim().replace(/^#+/, '');
    if (tag && !out.includes(tag)) out.push(tag);
  }
  return out;
}

export function formatMinutes(minutes: number): string {
  if (!minutes || minutes <= 0) return '0m';
  const total = Math.round(minutes * 60) / 60;
  const h = Math.floor(total / 60);
  const m = Math.round((total - h * 60) * 100) / 100;
  if (h > 0 && m > 0) return `${h}h${m}m`;
  if (h > 0) return `${h}h`;
  return `${m}m`;
}

export function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** 把一天中的分钟数格式化为 HH:mm（用于日程时间轴拖拽）。 */
export function formatMinutesAsTime(minutes: number): string {
  const clamped = Math.max(0, Math.min(23 * 60 + 55, Math.round(minutes)));
  return `${pad2(Math.floor(clamped / 60))}:${pad2(clamped % 60)}`;
}

export function formatReminder(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function toDateTimeLocalValue(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function parseDateTimeLocalToIso(raw: string): string {
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) {
    throw new TaskValidationError(`提醒时间不合法：${raw}`);
  }
  return d.toISOString();
}

export function newLocalId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export function formatElapsedMs(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0 ? `${h}:${pad2(m)}:${pad2(s)}` : `${pad2(m)}:${pad2(s)}`;
}

export function localDateOfIso(iso: string | null | undefined, boundary = '04:00'): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return getTodayDate(d, boundary);
}

export function shiftMonth(dateStr: string, delta: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const total = y * 12 + (m - 1) + delta;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  const lastDay = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  const nd = Math.min(d, lastDay);
  return `${String(ny).padStart(4, '0')}-${pad2(nm)}-${pad2(nd)}`;
}

export function formatCreated(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}