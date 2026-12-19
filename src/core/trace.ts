import type { VaultFilePort } from '../core/ports';
import type { Task } from '../domain/task';
import { normalizeVaultPath } from '../core/paths';

/** 行程时间轴契约类型（contracts/v0/timeline.schema.json）。 */
export interface TimelineItem {
  id: string;
  kind: string;
  start: string;
  end: string;
  title: string;
  summary: string;
  ref: string;
  confidence: 'high' | 'medium' | 'low' | string;
  important?: boolean;
  duration_minutes?: number;
  occurrences?: number;
  details?: string[];
  refs?: string[];
}

export interface TimelineGap {
  start: string;
  end: string;
  source: string;
  reason: string;
}

export interface TimelineDigestState {
  label: string;
  value: string;
}

export interface TimelineDigestBlock {
  period: string;
  range?: string;
  label?: string;
  text: string;
}

export interface TimelineDigestActivity {
  kind?: string;
  title: string;
  summary?: string;
  start?: string;
  end?: string;
}

export interface TimelineDigest {
  version?: number;
  headline?: string;
  brief?: string;
  states?: TimelineDigestState[];
  blocks?: TimelineDigestBlock[];
  activities?: TimelineDigestActivity[];
  inferences?: string[];
  context?: string[];
  patterns?: string[];
}

export interface TimelineSummary {
  sleep_minutes?: number | null;
  steps?: number | null;
  first_place?: string | null;
  last_place?: string | null;
  stay_minutes?: number;
  trip_minutes?: number;
  trip_modes?: string[];
  places_visited?: string[];
  voice_count?: number;
  voice_minutes?: number;
  tasks_done?: number | null;
  tasks_total?: number | null;
  workout_minutes?: number;
  reading_minutes?: number;
  pc_minutes?: number;
  phone_minutes?: number;
  notifications?: number;
  sources?: Record<string, string>;
  headline?: string;
  overview?: { label: string; text: string }[];
  digest?: TimelineDigest;
  aggregation_version?: number;
  [key: string]: unknown;
}

export interface TimelineData {
  date: string;
  schema_version?: number;
  generated_at: string;
  refresh_interval_minutes: number;
  next_refresh_at: string;
  stale: boolean;
  summary: TimelineSummary;
  items: TimelineItem[];
  gaps: TimelineGap[];
  error?: string;
}

export interface ParsedTraceArchive {
  date: string | null;
  generatedAt: string | null;
  source: string | null;
  facts: string[];
  items: TimelineItem[];
  gaps: TimelineGap[];
  userNotes: string;
  raw: string;
}

export const TRACE_SCHEMA_VERSION = 2;
export const TRACE_START_RE = /<!--\s*pfc:managed:start(?:\s+sha256=([0-9a-f]+))?\s*-->/;
export const TRACE_END_MARKER = '<!-- pfc:managed:end -->';
export const TRACE_DEFAULT_FOLDER = 'PFC/trace';

/** PFC/trace/YYYYMMDD.md（用户约定的无连字符日期文件名）。 */
export function tracePathFor(folder: string, date: string): string {
  const dir = normalizeVaultPath(folder) || TRACE_DEFAULT_FOLDER;
  const compact = date.replace(/-/g, '');
  return `${dir}/${compact}.md`;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function hhmm(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '--:--';
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function fmtDur(min: number | null | undefined): string {
  if (min === null || min === undefined || !Number.isFinite(min)) return '无数据';
  const total = Math.max(0, Math.round(min));
  if (total < 60) return `${total} 分钟`;
  const h = Math.floor(total / 60);
  const m = total % 60;
  return m ? `${h} 小时 ${m} 分` : `${h} 小时`;
}

function cleanInline(value: unknown, limit = 300): string {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

/** 纯 TS SHA-256（同步，用于受管区块内容未变化检测，不依赖 Node/WebCrypto）。 */
export function sha256Hex(input: string): string {
  const utf8 = encodeURIComponent(input).replace(/%([0-9A-F]{2})/g, (_, h: string) =>
    String.fromCharCode(parseInt(h, 16)),
  );
  const bytes: number[] = [];
  for (let i = 0; i < utf8.length; i += 1) bytes.push(utf8.charCodeAt(i) & 0xff);
  const bitLen = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  const high = Math.floor(bitLen / 0x100000000);
  const low = bitLen >>> 0;
  bytes.push((high >>> 24) & 0xff, (high >>> 16) & 0xff, (high >>> 8) & 0xff, high & 0xff);
  bytes.push((low >>> 24) & 0xff, (low >>> 16) & 0xff, (low >>> 8) & 0xff, low & 0xff);
  const k = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];
  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
  const rotr = (x: number, n: number): number => (x >>> n) | (x << (32 - n));
  for (let off = 0; off < bytes.length; off += 64) {
    const w = new Array<number>(64).fill(0);
    for (let i = 0; i < 16; i += 1) {
      w[i] = ((bytes[off + i * 4] << 24) | (bytes[off + i * 4 + 1] << 16) | (bytes[off + i * 4 + 2] << 8) | bytes[off + i * 4 + 3]) >>> 0;
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + k[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0; d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7].map((n) => n.toString(16).padStart(8, '0')).join('');
}

function pickTasksForDate(tasks: readonly Task[] | undefined, date: string): { title: string; done: boolean }[] {
  if (!tasks || tasks.length === 0) return [];
  const result: { title: string; done: boolean }[] = [];
  const seen = new Set<string>();
  for (const t of tasks) {
    if (t.parent) continue;
    const completedToday = t.done && typeof t.completedAt === 'string' && t.completedAt.slice(0, 10) === date;
    const scheduledToday = (t.scheduled === date || t.due === date) && !t.done;
    if (!completedToday && !scheduledToday) continue;
    const key = `${t.done ? 'x' : 'o'}:${t.title}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({ title: t.title, done: t.done });
  }
  return result.sort((a, b) => Number(b.done) - Number(a.done));
}

/** 生成受管区块正文（Markdown，人类与 Agent 可直接阅读）。 */
export function renderTraceManagedBody(
  date: string,
  timeline: TimelineData,
  tasks?: readonly Task[],
): string {
  const s = timeline.summary ?? {};
  const lines: string[] = [];
  lines.push('## 当天总结');
  if (typeof s.headline === 'string' && s.headline.trim()) lines.push(`- 概览：${cleanInline(s.headline, 360)}`);
  if (Array.isArray(s.overview)) {
    for (const row of s.overview) {
      if (!row || typeof row.label !== 'string' || typeof row.text !== 'string') continue;
      const label = cleanInline(row.label, 12);
      const text = cleanInline(row.text, 260);
      if (label && text) lines.push(`- ${label}：${text}`);
    }
  }
  const digest = s.digest;
  if (digest && typeof digest === 'object') {
    if (Array.isArray(digest.states) && digest.states.length > 0) {
      const states = digest.states
        .filter((x) => x && x.label && x.value)
        .map((x) => `${cleanInline(x.label, 12)} ${cleanInline(x.value, 60)}`)
        .join(' · ');
      if (states) lines.push(`- 状态识别：${states}`);
    }
    if (Array.isArray(digest.blocks)) {
      for (const block of digest.blocks) {
        if (!block || typeof block.text !== 'string' || !block.text.trim()) continue;
        const period = cleanInline(block.period, 12);
        const range = block.range ? ` ${cleanInline(block.range, 24)}` : '';
        lines.push(`- ${period}${range}：${cleanInline(block.text, 260)}`);
      }
    }
    if (Array.isArray(digest.inferences) && digest.inferences.length > 0) {
      lines.push(`- 行为推断：${cleanInline(digest.inferences.join(' '), 360)}`);
    }
    if (Array.isArray(digest.context) && digest.context.length > 0) {
      lines.push(`- 情境理解：${cleanInline(digest.context.join('；'), 300)}`);
    }
    if (Array.isArray(digest.patterns) && digest.patterns.length > 0) {
      lines.push(`- 长期规律：${cleanInline(digest.patterns.join(' '), 360)}`);
    }
  }
  lines.push(`- 睡眠：${fmtDur(s.sleep_minutes)}`);
  const places = Array.isArray(s.places_visited) ? s.places_visited.filter(Boolean) : [];
  lines.push(`- 位置：${s.first_place || '无数据'} → ${s.last_place || '无数据'}${places.length ? `（到访：${places.join('、')}）` : ''}`);
  lines.push(`- 出行：${fmtDur(s.trip_minutes ?? 0)}${(s.trip_modes ?? []).length ? ` · ${(s.trip_modes ?? []).join('、')}` : ''}；停留 ${fmtDur(s.stay_minutes ?? 0)}`);
  lines.push(`- 设备使用：电脑 ${fmtDur(s.pc_minutes ?? 0)} · 手机 ${fmtDur(s.phone_minutes ?? 0)}`);
  lines.push(`- 录音：${s.voice_count ?? 0} 条 · ${fmtDur(s.voice_minutes ?? 0)}（音频保留在采集设备，此页仅摘要）`);
  const tasksForDate = pickTasksForDate(tasks, date);
  const localDone = tasksForDate.filter((t) => t.done).length;
  const taskText = tasksForDate.length
    ? `${localDone}/${tasksForDate.length}（来自 Obsidian 任务快照）`
    : s.tasks_total !== null && s.tasks_total !== undefined
      ? `${s.tasks_done ?? 0}/${s.tasks_total}`
      : '无任务数据';
  lines.push(`- 待办：${taskText}`);
  lines.push(`- 阅读 / 运动：${fmtDur(s.reading_minutes ?? 0)} / ${fmtDur(s.workout_minutes ?? 0)}`);
  lines.push(`- 通知：${s.notifications ?? 0} 条（仅白名单类别与脱敏摘要）`);
  const sources = s.sources ?? {};
  const sourceText = Object.entries(sources).map(([k, v]) => `${k}=${v}`).join('，');
  lines.push(`- 数据来源：${sourceText || '无数据'}`);
  if (timeline.stale) lines.push('- 状态：stale（最新聚合失败，本页为上次成功结果）');
  lines.push('');
  lines.push('## 时间轴');
  if (!timeline.items || timeline.items.length === 0) {
    lines.push('- 暂无事件');
  } else {
    for (const item of timeline.items) {
      const start = hhmm(item.start);
      const end = item.end && item.end !== item.start ? hhmm(item.end) : start;
      const ref = cleanInline(item.ref, 160).replace(/\s+/g, '');
      lines.push(
        `- **${start}–${end}** [${item.kind}] ${cleanInline(item.title, 120)} — ${cleanInline(item.summary, 260)} %% pfc:ref=${ref} %%`,
      );
    }
  }
  lines.push('');
  lines.push('## 数据缺口');
  if (!timeline.gaps || timeline.gaps.length === 0) {
    lines.push('- 无显著缺口');
  } else {
    for (const gap of timeline.gaps) {
      lines.push(`- ${hhmm(gap.start)}–${hhmm(gap.end)} ${cleanInline(gap.source, 40)}：${cleanInline(gap.reason, 160)}`);
    }
  }
  lines.push('');
  lines.push('## 待办完成情况');
  if (tasksForDate.length === 0) {
    lines.push('- 无当天待办记录');
  } else {
    for (const t of tasksForDate) lines.push(`- [${t.done ? 'x' : ' '}] ${cleanInline(t.title, 160)}`);
  }
  return `${lines.join('\n')}\n`;
}

function extractUserNotes(existing: string): string {
  const idx = existing.search(/^##\s*用户备注\s*$/m);
  if (idx >= 0) {
    const after = existing.slice(idx);
    const nl = after.indexOf('\n');
    return nl >= 0 ? after.slice(nl + 1).trim() : '';
  }
  // 旧版纯内容归档：整体保留到用户备注，避免丢内容。
  if (existing.trim() && !TRACE_START_RE.test(existing)) return existing.trim();
  return '';
}

function buildTraceFile(date: string, timeline: TimelineData, managedBody: string, hash: string, userNotes: string): string {
  const front = [
    '---',
    'type: trace',
    `pfc_schema: ${TRACE_SCHEMA_VERSION}`,
    `date: ${date}`,
    `generated_at: ${timeline.generated_at}`,
    `source: pfc-hub${timeline.stale ? ' (stale)' : ''}`,
    '---',
    '',
    `# ${date} 行程时间轴`,
    '',
    `<!-- pfc:managed:start sha256=${hash} -->`,
    managedBody.replace(/\n$/, ''),
    TRACE_END_MARKER,
    '',
    '## 用户备注',
    '',
    userNotes,
    '',
  ];
  return front.join('\n');
}

/** 写入受管区块但保留用户备注；哈希未变化时返回原内容且 changed=false。 */
export function upsertTraceMarkdown(
  existing: string | null,
  date: string,
  timeline: TimelineData,
  tasks?: readonly Task[],
): { content: string; changed: boolean; hash: string; pathHint: string } {
  const body = renderTraceManagedBody(date, timeline, tasks);
  const hash = sha256Hex(body);
  const pathHint = `PFC/trace/${date.replace(/-/g, '')}.md`;
  if (existing) {
    const m = TRACE_START_RE.exec(existing);
    const endIdx = existing.indexOf(TRACE_END_MARKER);
    if (m && endIdx > m.index && m[1] === hash) {
      return { content: existing, changed: false, hash, pathHint };
    }
  }
  const notes = existing ? extractUserNotes(existing) : '';
  return { content: buildTraceFile(date, timeline, body, hash, notes), changed: true, hash, pathHint };
}

/** 把 Hub 时间轴归档到 Vault：PFC/trace/YYYYMMDD.md。 */
export async function writeTraceArchive(
  vaultFiles: VaultFilePort,
  folder: string,
  date: string,
  timeline: TimelineData,
  tasks?: readonly Task[],
): Promise<{ path: string; changed: boolean; hash: string; content: string }> {
  const path = tracePathFor(folder, date);
  const existing = await vaultFiles.read(path);
  const result = upsertTraceMarkdown(existing, date, timeline, tasks);
  if (result.changed) {
    const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
    if (dir) await vaultFiles.ensureDir(dir);
    await vaultFiles.write(path, result.content);
  }
  return { path, changed: result.changed, hash: result.hash, content: result.content };
}

/** 解析归档 Markdown（Hub 不可达时的离线回退视图）。 */
export function parseTraceMarkdown(content: string, fallbackDate?: string): ParsedTraceArchive {
  const normalized = content.replace(/\r\n?/g, '\n');
  const fm = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(normalized);
  const scalar: Record<string, string> = {};
  if (fm) {
    for (const line of fm[1].split('\n')) {
      const m = /^([A-Za-z0-9_]+):\s*(.*)$/.exec(line.trim());
      if (m) scalar[m[1]] = m[2].trim();
    }
  }
  const date = scalar.date || fallbackDate || null;
  const bodyMatch = TRACE_START_RE.exec(normalized);
  const endIdx = normalized.indexOf(TRACE_END_MARKER);
  const managed = bodyMatch && endIdx > bodyMatch.index
    ? normalized.slice(bodyMatch.index + bodyMatch[0].length, endIdx)
    : normalized;
  const facts: string[] = [];
  const items: TimelineItem[] = [];
  const gaps: TimelineGap[] = [];
  let section = '';
  for (const rawLine of managed.split('\n')) {
    const line = rawLine.trim();
    if (line.startsWith('## ')) {
      section = line.slice(3).trim();
      continue;
    }
    if (!line.startsWith('- ')) continue;
    const text = line.slice(2).trim();
    if (section === '当天总结') {
      facts.push(text);
    } else if (section === '时间轴') {
      const m = /^\*\*(\d{2}):(\d{2})[–-](\d{2}):(\d{2})\*\*\s+\[([a-z_]+)\]\s+(.*?)\s+—\s+(.*?)(?:\s+%%\s*pfc:ref=(.*?)\s*%%)?$/.exec(text);
      if (m) {
        const base = date || fallbackDate || '';
        const start = `${base}T${m[1]}:${m[2]}:00`;
        const end = `${base}T${m[3]}:${m[4]}:00`;
        items.push({
          id: `archive-${items.length + 1}`,
          kind: m[5],
          start,
          end,
          title: m[6].trim(),
          summary: m[7].trim(),
          ref: m[8] || 'trace-archive',
          confidence: 'high',
          important: ['voice', 'task', 'sleep', 'workout'].includes(m[5]),
        });
      }
    } else if (section === '数据缺口') {
      const m = /^(\d{2}):(\d{2})[–-](\d{2}):(\d{2})\s+([a-z_]+)：(.*)$/.exec(text);
      if (m) {
        const base = date || fallbackDate || '';
        gaps.push({
          start: `${base}T${m[1]}:${m[2]}:00`,
          end: `${base}T${m[3]}:${m[4]}:00`,
          source: m[5],
          reason: m[6].trim(),
        });
      }
    }
  }
  const notes = extractUserNotes(normalized);
  return {
    date,
    generatedAt: scalar.generated_at || null,
    source: scalar.source || null,
    facts,
    items,
    gaps,
    userNotes: notes,
    raw: normalized,
  };
}

/** 从目录列表中找出最新归档日期（YYYYMMDD.md -> YYYY-MM-DD）。 */
export function latestTraceDateFromFiles(paths: readonly string[], folder: string): string | null {
  const dir = normalizeVaultPath(folder) || TRACE_DEFAULT_FOLDER;
  const prefix = `${dir}/`;
  const dates: string[] = [];
  for (const p of paths) {
    if (!p.startsWith(prefix)) continue;
    const name = p.slice(prefix.length);
    const m = /^(\d{4})(\d{2})(\d{2})\.md$/.exec(name);
    if (m) dates.push(`${m[1]}-${m[2]}-${m[3]}`);
  }
  return dates.sort().pop() ?? null;
}