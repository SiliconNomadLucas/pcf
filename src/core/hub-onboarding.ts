/**
 * 新用户连接 PFC Hub 的核心逻辑：
 * - 测试当前 Hub 地址与设备 Token 是否可用（GET /api/v1/auth/me）
 * - 由已配对的 Obsidian 主人设备生成 6 位一次性配对码（POST /api/v1/pair/codes），
 *   让 Windows 桌面端 / Android App 无需命令行或 admin 令牌即可接入。
 *
 * 不读取、不打印、不持久化任何令牌；错误信息只保留服务端返回的安全文本。
 */

export interface HubConnectionInfo {
  hubUrl: string;
  role: string;
  deviceId: string;
  deviceName: string;
  source: string;
}

export interface PairCodeResult {
  code: string;
  expiresAt: string;
}

type FetchLike = typeof fetch;

function hubBase(hubUrl: string): string {
  return String(hubUrl || '').trim().replace(/\/+$/, '');
}

function requireHubInput(hubUrl: string, token: string): { base: string; token: string } {
  const base = hubBase(hubUrl);
  const trimmed = String(token || '').trim();
  if (!base) throw new Error('请先填写 Hub 地址（例如 http://127.0.0.1:8765 或 https://your-hub/pfc）');
  if (!trimmed) throw new Error('请先填写设备 Token（在部署 Hub 或运行 pfcctl install-plugin 时获得）');
  return { base, token: trimmed };
}

async function requestJson<T>(
  base: string,
  token: string,
  path: string,
  init: { method?: string; body?: unknown; timeoutMs?: number } = {},
  fetchFn?: FetchLike,
): Promise<T> {
  const fn = fetchFn ?? (globalThis as unknown as { fetch?: FetchLike }).fetch;
  if (typeof fn !== 'function') throw new Error('当前环境不支持网络请求');
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), init.timeoutMs ?? 8000) : null;
  try {
    const headers: Record<string, string> = {
      Accept: 'application/json',
      Authorization: `Bearer ${token}`,
    };
    if (init.body !== undefined) headers['Content-Type'] = 'application/json';
    const resp = await fn(`${base}${path}`, {
      method: init.method || 'GET',
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: controller?.signal,
    });
    const data = (await resp.json().catch(() => ({}))) as unknown;
    if (!resp.ok) {
      const err = (data as { error?: { message?: string; code?: string } })?.error;
      throw new Error(err?.message || `Hub 请求失败（HTTP ${resp.status}）`);
    }
    return data as T;
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') throw new Error('连接 Hub 超时，请检查地址与网络');
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** 解析 /api/v1/auth/me 返回的 auth 对象；字段缺失时保留安全默认值。 */
export function parseHubConnectionInfo(hubUrl: string, raw: unknown): HubConnectionInfo {
  const auth = (raw as { auth?: Record<string, unknown> } | null)?.auth;
  const obj = auth && typeof auth === 'object' ? auth : {};
  const role = typeof obj.role === 'string' ? obj.role.trim() : '';
  if (!role) throw new Error('Hub 返回格式异常：缺少认证信息');
  return {
    hubUrl: hubBase(hubUrl),
    role,
    deviceId: typeof obj.device_id === 'string' ? obj.device_id : '',
    deviceName: typeof obj.device_name === 'string' ? obj.device_name : '',
    source: typeof obj.source === 'string' ? obj.source : '',
  };
}

/** 将连接信息转为设置页可读的一行摘要（不包含令牌）。 */
export function describeHubConnection(info: HubConnectionInfo): string {
  if (info.role === 'admin') return '连接成功 · 管理员令牌（可管理设备与云端数据）';
  if (info.role === 'device') {
    const name = info.deviceName || '未命名设备';
    const source = info.source ? ` · ${info.source}` : '';
    const canPair = info.source === 'obsidian' ? ' · 可生成配对码' : ' · 仅可查看/上报';
    return `连接成功 · 设备「${name}」${source}${canPair}`;
  }
  if (info.role === 'web') return '连接成功 · 网页登录会话（只读）';
  if (info.role === 'agent') return '连接成功 · 外部 Agent 专用令牌（仅 Agent 接口）';
  return `连接成功 · ${info.role}`;
}

/** 测试 Hub 地址 + 设备 Token：成功返回设备身份摘要，失败抛出可读错误。 */
export async function testHubConnection(
  hubUrl: string,
  token: string,
  fetchFn?: FetchLike,
): Promise<HubConnectionInfo> {
  const { base, token: tok } = requireHubInput(hubUrl, token);
  const data = await requestJson<unknown>(base, tok, '/api/v1/auth/me', { timeoutMs: 8000 }, fetchFn);
  return parseHubConnectionInfo(base, data);
}

/** 解析配对码响应；必须为 6 位数字且带有效期时间。 */
export function parsePairCodeResponse(raw: unknown): PairCodeResult {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const code = typeof obj.code === 'string' ? obj.code.trim() : String(obj.code ?? '').trim();
  const expiresAt = typeof obj.expires_at === 'string' ? obj.expires_at.trim() : '';
  if (!/^\d{6}$/.test(code)) throw new Error('Hub 返回格式异常：配对码应为 6 位数字');
  if (!expiresAt) throw new Error('Hub 返回格式异常：缺少配对码有效期');
  return { code, expiresAt };
}

/** 生成一次性 6 位配对码；仅 admin 或已配对的 Obsidian 插件设备令牌可用。 */
export async function createPairingCode(
  hubUrl: string,
  token: string,
  fetchFn?: FetchLike,
): Promise<PairCodeResult> {
  const { base, token: tok } = requireHubInput(hubUrl, token);
  const data = await requestJson<unknown>(
    base,
    tok,
    '/api/v1/pair/codes',
    { method: 'POST', body: {}, timeoutMs: 8000 },
    fetchFn,
  );
  return parsePairCodeResponse(data);
}

/** 把过期时间转为本地 HH:mm；无法解析时回退原始文本。 */
export function formatPairCodeExpiry(expiresAt: string): string {
  const time = Date.parse(expiresAt);
  if (!Number.isFinite(time)) return expiresAt;
  const d = new Date(time);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}