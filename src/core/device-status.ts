/** Hub /api/v1/status 响应类型（只含安全字段，不含令牌哈希）。 */
export interface HubDeviceStatus {
  id: string;
  name: string;
  source: string;
  category: 'phone' | 'computer' | 'plugin' | 'other' | string;
  activity: 'online' | 'recent' | 'offline' | string;
  online: boolean;
  last_seen_at: string | null;
  created_at?: string;
  is_current?: boolean;
}

export interface HubStatusResponse {
  server: { status: string; time?: string; api_version?: string };
  online_window_seconds?: number;
  recent_window_seconds?: number;
  viewer?: { role?: string; device_id?: string | null; source?: string };
  devices: HubDeviceStatus[];
}

export type DeviceSlotKey = 'server' | 'computer' | 'phone';
export type DeviceSlotActivity = 'online' | 'recent' | 'offline' | 'unknown';

export interface DeviceStatusSlot {
  key: DeviceSlotKey;
  label: string;
  activity: DeviceSlotActivity;
  stateText: string;
  detail: string;
  isCurrent?: boolean;
}

export type CallerCategory = 'plugin' | 'computer' | 'phone';

function activityScore(activity: string): number {
  if (activity === 'online') return 3;
  if (activity === 'recent') return 2;
  if (activity === 'offline') return 1;
  return 0;
}

function timestampScore(value: string | null | undefined): number {
  if (!value) return 0;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : 0;
}

export function formatRelativeSeen(value: string | null | undefined, nowMs: number = Date.now()): string {
  if (!value) return '从未上线';
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return '时间未知';
  const diff = Math.max(0, nowMs - ms);
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return '刚刚活跃';
  if (minutes < 60) return `${minutes} 分钟前活跃`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前活跃`;
  return `${Math.floor(hours / 24)} 天前活跃`;
}

function pickDevice(pool: HubDeviceStatus[], desiredCategory: 'computer' | 'phone'): HubDeviceStatus | null {
  if (pool.length === 0) return null;
  const ranked = [...pool].sort((a, b) => {
    const score = (d: HubDeviceStatus) =>
      activityScore(d.activity) * 100 +
      (d.category === desiredCategory ? 50 : 0) +
      (d.is_current ? 20 : 0) +
      (d.online ? 5 : 0);
    const diff = score(b) - score(a);
    if (diff !== 0) return diff;
    return timestampScore(b.last_seen_at) - timestampScore(a.last_seen_at);
  });
  return ranked[0];
}

function slotFromDevice(
  key: 'computer' | 'phone',
  label: string,
  device: HubDeviceStatus | null,
  nowMs: number,
): DeviceStatusSlot {
  if (!device) {
    return { key, label, activity: 'unknown', stateText: '未绑定', detail: '未找到已配对设备' };
  }
  const activity: DeviceSlotActivity =
    device.activity === 'online' || device.online
      ? 'online'
      : device.activity === 'recent'
        ? 'recent'
        : 'offline';
  const stateText = activity === 'online' ? '在线' : activity === 'recent' ? '最近在线' : '离线';
  const seen = activity === 'online' ? '当前在线' : formatRelativeSeen(device.last_seen_at, nowMs);
  const suffix = device.is_current ? ' · 本机' : '';
  const origin = device.category === 'plugin' ? 'Obsidian 插件' : device.name;
  return {
    key,
    label,
    activity,
    stateText,
    detail: `${origin}${suffix} · ${seen}`,
    isCurrent: Boolean(device.is_current),
  };
}

/**
 * 将 Hub 状态响应收敛为固定的三项：服务器 / 电脑 / 手机。
 * 电脑状态合并桌面程序与 Obsidian 插件（同为电脑上的在线端），优先展示当前端或在线端。
 */
export function summarizeDeviceStatus(
  data: HubStatusResponse | null,
  caller: CallerCategory,
  options: { failed?: boolean; unconfigured?: boolean; nowMs?: number } = {},
): DeviceStatusSlot[] {
  const nowMs = options.nowMs ?? Date.now();
  if (options.unconfigured) {
    const detail = '请先在设置中连接 Hub';
    return [
      { key: 'server', label: '服务器', activity: 'unknown', stateText: '未连接', detail },
      { key: 'computer', label: '电脑', activity: 'unknown', stateText: '未连接', detail },
      { key: 'phone', label: '手机', activity: 'unknown', stateText: '未连接', detail },
    ];
  }
  if (!data || options.failed || data.server?.status !== 'online') {
    const reason = '无法连接 Hub';
    return [
      { key: 'server', label: '服务器', activity: 'offline', stateText: '离线', detail: reason },
      { key: 'computer', label: '电脑', activity: 'unknown', stateText: '未知', detail: reason },
      { key: 'phone', label: '手机', activity: 'unknown', stateText: '未知', detail: reason },
    ];
  }
  const devices = Array.isArray(data.devices) ? data.devices : [];
  const computerPool = devices.filter((d) => d.category === 'computer' || d.category === 'plugin');
  const phonePool = devices.filter((d) => d.category === 'phone');
  const serverDetail = data.server.api_version ? `Hub 服务正常 · API ${data.server.api_version}` : 'Hub 服务正常';
  return [
    { key: 'server', label: '服务器', activity: 'online', stateText: '在线', detail: serverDetail },
    slotFromDevice('computer', '电脑', pickDevice(computerPool, 'computer'), nowMs),
    slotFromDevice('phone', '手机', pickDevice(phonePool, 'phone'), nowMs),
  ];
}

/** 从 Hub 拉取设备在线状态（短超时，适合侧栏/设置页心跳）。 */
export async function requestHubStatus(
  hubUrl: string,
  hubToken: string,
  timeoutMs = 6000,
): Promise<HubStatusResponse> {
  const fetchFn = (globalThis as unknown as { fetch?: typeof fetch }).fetch;
  if (typeof fetchFn !== 'function') throw new Error('当前环境不支持网络请求');
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const resp = await fetchFn(`${hubUrl.replace(/\/+$/, '')}/api/v1/status`, {
      headers: { Accept: 'application/json', Authorization: `Bearer ${hubToken}` },
      signal: controller?.signal,
    });
    const raw = (await resp.json().catch(() => ({}))) as unknown;
    if (!resp.ok) {
      const msg = (raw as { error?: { message?: string } })?.error?.message;
      throw new Error(msg || `Hub 状态请求失败（HTTP ${resp.status}）`);
    }
    return raw as HubStatusResponse;
  } finally {
    if (timer) clearTimeout(timer);
  }
}