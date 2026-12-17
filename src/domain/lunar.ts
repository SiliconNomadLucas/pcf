import { Lunar, LunarMonth, LunarYear, Solar } from 'lunar-typescript';

/** 允许显示的公历节日白名单 */
const SOLAR_FESTIVAL_WHITELIST = new Set([
  '元旦', '情人节', '妇女节', '劳动节', '青年节', '儿童节',
  '建党节', '建军节', '教师节', '国庆节', '万圣夜', '万圣节',
  '平安夜', '圣诞节', '母亲节', '父亲节',
]);

/**
 * 农历显示文本：农历节日 > 中元节 > 公历节日 > 节气 > 农历日期。
 * 初一显示月份名（如“正月”），其余显示日期（如“初八”）。
 */
export function getLunarDisplayText(year: number, month: number, day: number): string {
  try {
    const solar = Solar.fromYmd(year, month, day);
    const lunar = solar.getLunar();
    const lunarFestivals = lunar.getFestivals();
    if (lunarFestivals.length > 0) return lunarFestivals[0];
    if (lunar.getMonth() === 7 && lunar.getDay() === 15) {
      const other = lunar.getOtherFestivals();
      if (other.length > 0) return other[0];
    }
    const solarFestivals = solar.getFestivals().filter((f: string) => SOLAR_FESTIVAL_WHITELIST.has(f));
    if (solarFestivals.length > 0) return solarFestivals[0];
    const jieQi = lunar.getJieQi();
    if (jieQi) return jieQi;
    const lunarDay = lunar.getDay();
    if (lunarDay === 1) return `${lunar.getMonthInChinese()}月`;
    return lunar.getDayInChinese();
  } catch {
    return '';
  }
}

export function isLunarSpecialDay(year: number, month: number, day: number): boolean {
  try {
    const solar = Solar.fromYmd(year, month, day);
    const lunar = solar.getLunar();
    return lunar.getFestivals().length > 0
      || (lunar.getMonth() === 7 && lunar.getDay() === 15)
      || solar.getFestivals().filter((f: string) => SOLAR_FESTIVAL_WHITELIST.has(f)).length > 0
      || !!lunar.getJieQi();
  } catch {
    return false;
  }
}

export function lunarTextForDateKey(dateKey: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!m) return '';
  return getLunarDisplayText(Number(m[1]), Number(m[2]), Number(m[3]));
}

export function isLunarSpecialForDateKey(dateKey: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!m) return false;
  return isLunarSpecialDay(Number(m[1]), Number(m[2]), Number(m[3]));
}
/**
 * 农历按年重复：取 `fromDate` 对应的农历月/日，推进 `years` 个农历年并换算回公历 YYYY-MM-DD。
 * - 闰月生日：若目标农历年没有同闰月，则落回同名的平月；
 * - 小月（29 天）没有三十：自动收敛到当月最后一天。
 */
export function nextLunarAnnualDate(fromDate: string, years = 1): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(fromDate);
  if (!m) return fromDate;
  try {
    const lunar = Solar.fromYmd(Number(m[1]), Number(m[2]), Number(m[3])).getLunar();
    const targetYear = lunar.getYear() + Math.max(1, Math.round(years));
    let month = lunar.getMonth();
    if (month < 0) {
      const leapMonth = LunarYear.fromYear(targetYear).getLeapMonth();
      if (leapMonth !== Math.abs(month)) month = Math.abs(month);
    }
    const monthInfo = LunarMonth.fromYm(targetYear, month);
    const maxDay = monthInfo ? monthInfo.getDayCount() : 30;
    const day = Math.min(lunar.getDay(), maxDay);
    return Lunar.fromYmd(targetYear, month, day).getSolar().toYmd();
  } catch {
    return fromDate;
  }
}