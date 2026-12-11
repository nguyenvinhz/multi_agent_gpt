import { createHash } from 'node:crypto';

export interface AuthCache {
  auth_mode?: string;
  OPENAI_API_KEY?: string | null;
  tokens: { id_token?: string; access_token: string; refresh_token: string; account_id: string; [key: string]: unknown };
  [key: string]: unknown;
}
export interface Identity { id: string; accountId: string; email: string; subject: string; plan: string }
export interface Profile { id: string; label: string; auth: string }
export interface Vault { version: 1; profiles: Profile[]; backup?: string }
export interface LimitWindow { usedPercent: number; windowDurationMins: number | null; resetsAt: number | null }
export interface LimitSnapshot {
  limitId?: string | null; limitName?: string | null;
  primary: LimitWindow | null; secondary: LimitWindow | null;
  credits?: { hasCredits: boolean; unlimited: boolean; balance: string | null } | null;
  planType?: string | null; rateLimitReachedType?: string | null; spendControlReached?: boolean | null;
}
export interface LimitsResponse {
  rateLimits?: LimitSnapshot | null;
  rateLimitsByLimitId?: Record<string, LimitSnapshot | null> | null;
  accountId?: string | null; ordinaryUsageAllowed?: boolean | null;
}
export interface UsageResponse {
  summary: { lifetimeTokens?: number | null; peakDailyTokens?: number | null };
  dailyUsageBuckets?: { startDate: string; tokens: number }[] | null;
}
export interface ProfileUsage {
  limits?: LimitsResponse; tokens?: UsageResponse; updatedAt?: number;
  error?: string; usageUnavailable?: boolean;
}
export interface ProfileView extends Identity, ProfileUsage { label: string; active: boolean }
export interface DashboardState {
  profiles: ProfileView[]; busy: boolean; intervalSeconds: number;
  autoRefresh: boolean; pendingReload: boolean; error?: string;
}

function claims(token: unknown): Record<string, unknown> {
  if (typeof token !== 'string') { return {}; }
  try {
    const parsed: unknown = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
    return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : {};
  } catch { return {}; }
}

export function parseAuth(raw: string): AuthCache {
  let value: AuthCache;
  try { value = JSON.parse(raw) as AuthCache; } catch { throw new Error('Tệp phiên đăng nhập không phải JSON hợp lệ.'); }
  if (!value || typeof value !== 'object' || !value.tokens ||
    !['access_token', 'refresh_token', 'account_id'].every(key => typeof value.tokens[key] === 'string' && (value.tokens[key] as string).length > 0) ||
    value.OPENAI_API_KEY || (value.auth_mode && value.auth_mode !== 'chatgpt')) {
    throw new Error('Cần phiên đăng nhập ChatGPT của Codex. API key không có quota thuê bao ChatGPT.');
  }
  return value;
}

export function identity(raw: string): Identity {
  const auth = parseAuth(raw);
  const payload = { ...claims(auth.tokens.access_token), ...claims(auth.tokens.id_token) };
  const account = payload['https://api.openai.com/auth'] as Record<string, unknown> | undefined;
  const profile = payload['https://api.openai.com/profile'] as Record<string, unknown> | undefined;
  const email = typeof payload.email === 'string' ? payload.email : typeof profile?.email === 'string' ? profile.email : '';
  const subject = typeof payload.sub === 'string' ? payload.sub : email;
  if (!subject) { throw new Error('Phiên ChatGPT thiếu định danh người dùng; hãy đăng nhập lại bằng Codex.'); }
  const accountId = auth.tokens.account_id;
  return {
    id: createHash('sha256').update(JSON.stringify([accountId, subject])).digest('hex').slice(0, 24),
    accountId, subject, email, plan: typeof account?.chatgpt_plan_type === 'string' ? account.chatgpt_plan_type : 'unknown'
  };
}

export function upsertProfile(vault: Vault, raw: string, label?: string): Profile {
  const who = identity(raw);
  let saved = vault.profiles.find(item => item.id === who.id);
  if (!saved) {
    if (vault.profiles.length >= 5) { throw new Error('Đã đủ 5 tài khoản. Hãy xóa một tài khoản trước khi thêm.'); }
    saved = { id: who.id, label: label?.trim() || who.email || `Tài khoản ${vault.profiles.length + 1}`, auth: raw };
    vault.profiles.push(saved);
  } else { saved.auth = raw; if (label?.trim()) { saved.label = label.trim(); } }
  // Rollback must follow token rotation too; an old refresh token may be invalidated.
  if (vault.backup && identity(vault.backup).id === who.id) { vault.backup = raw; }
  return saved;
}

export function parseVault(raw: string | undefined): Vault {
  if (!raw) { return { version: 1, profiles: [] }; }
  let value: unknown;
  try { value = JSON.parse(raw); } catch { throw new Error('Kho tài khoản không hợp lệ. Không thể ghi đè dữ liệu đã lưu.'); }
  if (!value || typeof value !== 'object' || (value as Vault).version !== 1 || !Array.isArray((value as Vault).profiles)) {
    throw new Error('Kho tài khoản không hợp lệ. Không thể ghi đè dữ liệu đã lưu.');
  }
  const vault = value as Vault;
  if (vault.profiles.length > 5) { throw new Error('Kho tài khoản vượt quá 5 tài khoản.'); }
  const seen = new Set<string>();
  for (const item of vault.profiles) {
    if (!item || typeof item.label !== 'string' || typeof item.auth !== 'string' || identity(item.auth).id !== item.id || seen.has(item.id)) {
      throw new Error('Kho tài khoản có định danh không hợp lệ hoặc trùng lặp.');
    }
    seen.add(item.id);
  }
  if (vault.backup !== undefined) { parseAuth(vault.backup); }
  return vault;
}

export function limitBuckets(response?: LimitsResponse): [string, LimitSnapshot][] {
  if (!response) { return []; }
  const buckets = Object.entries(response.rateLimitsByLimitId ?? {}).filter((entry): entry is [string, LimitSnapshot] => !!entry[1]);
  if (!buckets.length && response.rateLimits) { buckets.push([response.rateLimits.limitId || 'codex', response.rateLimits]); }
  return buckets;
}

export function usedPercent(window: LimitWindow | null | undefined): number | undefined {
  return window && Number.isFinite(window.usedPercent) ? Math.max(0, Math.min(100, window.usedPercent)) : undefined;
}

export function publicProfile(profile: Profile, activeId: string | undefined, usage: ProfileUsage = {}): ProfileView {
  // Only this allowlist may cross into the webview. Never spread a stored Profile.
  const who = identity(profile.auth);
  return { ...who, label: profile.label, active: who.id === activeId, ...usage };
}

export function safeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]*)?/g, '[đã ẩn token]')
    .replace(/\b(?:sk-|rt_)[A-Za-z0-9_\-]+/g, '[đã ẩn token]').slice(0, 350);
}
