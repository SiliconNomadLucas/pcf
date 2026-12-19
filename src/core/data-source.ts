/**
 * 数据源适配器客户端：小米运动健康（服务器端 mifit）与微信读书阅读记录（服务器端 weread）。
 *
 * 所有请求都带 Hub 设备 Token；登录二维码由 Hub 生成（PNG base64），插件只负责显示与轮询状态，
 * 不接触小米账号凭据，也不把二维码内容写入 Vault。微信读书 API Key 只提交到 Hub 服务器保存，
 * 插件 data.json 与 DOM 均不落 Key/不读取已保存 Key。
 */

export interface MifitInfo {
  available: boolean;
  adapter: string;
  logged_in: boolean;
  region?: string;
  pending?: boolean;
  pending_expires_at?: string | null;
  error?: string;
}

export interface XiaomiSourceInfo {
  configured: boolean;
  status: string;
  adapter: string;
  mifit?: MifitInfo;
  last_sync_at?: string | null;
  last_sync_detail?: string;
  latest_login?: { login_id?: string; status?: string; expires_at?: string } | null;
}

export interface WereadSourceInfo {
  configured: boolean;
  status: string;
  adapter: string;
  masked?: string;
  nickname?: string;
  last_sync_at?: string | null;
  last_sync_detail?: string;
  note?: string;
}

export interface WereadTestResult {
  ok: boolean;
  status: string;
  adapter?: string;
  message: string;
  nickname?: string;
  week_read_minutes?: number;
  week_read_days?: number;
}

export interface WereadSyncResult {
  ok: boolean;
  adapter?: string;
  days: number;
  events: number;
  accepted: number;
  days_read: number;
  total_minutes: number;
  range?: { start: string; end: string };
  message: string;
}

export interface SourcesResponse {
  sources: { source: string; status: string; detail?: string; last_event_at?: string | null; updated_at?: string }[];
  adapters: { xiaomi: XiaomiSourceInfo; weread?: WereadSourceInfo };
}

export interface XiaomiLoginSession {
  login_id: string;
  status: 'pending' | 'success' | 'expired' | 'failed' | string;
  expires_at: string;
  adapter?: string;
  qr_png_base64?: string;
  login_url?: string;
  guidance?: string;
  detail?: string;
}

export interface MifitSyncResult {
  ok: boolean;
  days: number;
  events: number;
  accepted: number;
  notes?: string[];
}

function hubBase(hubUrl: string): string {
  return hubUrl.replace(/\/+$/, '');
}

async function request<T>(
  hubUrl: string,
  hubToken: string,
  path: string,
  init: { method?: string; body?: unknown; timeoutMs?: number } = {},
): Promise<T> {
  const fetchFn = (globalThis as unknown as { fetch?: typeof fetch }).fetch;
  if (typeof fetchFn !== 'function') throw new Error('当前环境不支持网络请求');
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timeoutMs = init.timeoutMs ?? 8000;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (hubToken) headers.Authorization = `Bearer ${hubToken}`;
    if (init.body !== undefined) headers['Content-Type'] = 'application/json';
    const resp = await fetchFn(`${hubBase(hubUrl)}${path}`, {
      method: init.method || 'GET',
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: controller?.signal,
    });
    const data = (await resp.json().catch(() => ({}))) as unknown;
    if (!resp.ok) {
      const err = (data as { error?: { message?: string } })?.error;
      throw new Error(err?.message || `Hub 请求失败（HTTP ${resp.status}）`);
    }
    return data as T;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** 读取数据源状态（是否已连接、上次同步时间）。 */
export async function getSources(hubUrl: string, hubToken: string): Promise<SourcesResponse> {
  return request<SourcesResponse>(hubUrl, hubToken, '/api/v1/sources');
}

/** 发起小米扫码登录：返回二维码 PNG（base64）与登录会话 ID。 */
export async function startXiaomiLogin(hubUrl: string, hubToken: string): Promise<XiaomiLoginSession> {
  return request<XiaomiLoginSession>(hubUrl, hubToken, '/api/v1/sources/xiaomi/login/start', {
    method: 'POST',
    body: {},
    timeoutMs: 45000,
  });
}

/** 轮询扫码结果（服务端在后台长轮询小米，这里只读状态）。 */
export async function pollXiaomiLogin(
  hubUrl: string,
  hubToken: string,
  loginId: string,
): Promise<XiaomiLoginSession> {
  return request<XiaomiLoginSession>(
    hubUrl,
    hubToken,
    `/api/v1/sources/xiaomi/login/status?login_id=${encodeURIComponent(loginId)}`,
    { timeoutMs: 10000 },
  );
}

/** 立即拉取最近 N 天睡眠/运动并写入 Hub。 */
export async function syncXiaomi(hubUrl: string, hubToken: string, days = 3): Promise<MifitSyncResult> {
  return request<MifitSyncResult>(hubUrl, hubToken, '/api/v1/sources/xiaomi/sync', {
    method: 'POST',
    body: { days },
    timeoutMs: 120000,
  });
}

/** 保存微信读书 API Key（只进不出；Hub 仅返回 ***last4）。 */
export async function saveWereadKey(
  hubUrl: string,
  hubToken: string,
  apiKey: string,
): Promise<{ ok: boolean; configured: boolean; status?: string; masked?: string }> {
  return request(hubUrl, hubToken, '/api/v1/sources/weread/key', {
    method: 'PUT',
    body: { api_key: apiKey },
    timeoutMs: 12000,
  });
}

/** 测试微信读书连接：Hub 调官方 /user 与本周阅读统计，不回显 Key。 */
export async function testWeread(hubUrl: string, hubToken: string): Promise<WereadTestResult> {
  return request<WereadTestResult>(hubUrl, hubToken, '/api/v1/sources/weread/test', {
    method: 'POST',
    body: {},
    timeoutMs: 30000,
  });
}

/** 立即同步最近 N 天微信读书阅读时长到行程时间轴 reading 事件。 */
export async function syncWeread(hubUrl: string, hubToken: string, days = 7): Promise<WereadSyncResult> {
  return request<WereadSyncResult>(hubUrl, hubToken, '/api/v1/sources/weread/sync', {
    method: 'POST',
    body: { days },
    timeoutMs: 60000,
  });
}

export interface CloudResetResult {
  ok: boolean;
  scope: 'data' | 'full' | string;
  removed: Record<string, number>;
  reset_at?: string;
}

/**
 * 重置云端数据（不可撤销；Hub 仅允许 admin 或 Obsidian 插件设备令牌调用）。
 * - scope='data'：清空事件、时间轴、地图轨迹、快照、AI 草稿、提醒/计划摘要与数据源状态；保留设备与登录。
 * - scope='full'：在 data 基础上再吊销其它设备（保留当前插件）、吊销网页登录会话、退出小米健康。
 */
export async function resetCloudData(
  hubUrl: string,
  hubToken: string,
  scope: 'data' | 'full' = 'data',
): Promise<CloudResetResult> {
  return request<CloudResetResult>(hubUrl, hubToken, '/api/v1/admin/reset', {
    method: 'POST',
    body: { scope },
    timeoutMs: 30000,
  });
}