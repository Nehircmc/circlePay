import type { Group } from './types';

// participantIds: eşit bölüşüm; shares: kişi başı tutar (toplam = amount)
export interface ExpensePayload {
  payerId: string;
  amount: number;
  description: string;
  participantIds?: string[];
  shares?: { memberId: string; amount: number }[];
}

export const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:3001';

export const PIN_RE = /^\d{6,12}$/;

// --- Grup erişim anahtarları (PIN girilince sunucunun verdiği token), cihazda saklanır ---
const tokenKey = (groupId: string) => `hp:token:${groupId}`;
export const getToken = (groupId: string) => localStorage.getItem(tokenKey(groupId));
export const clearToken = (groupId: string) => localStorage.removeItem(tokenKey(groupId));
function saveToken(groupId: string, token: string | null) {
  if (token) localStorage.setItem(tokenKey(groupId), token);
  else clearToken(groupId);
}

export class ApiError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// Grubun PIN'i istendi mi (anahtar yok/geçersiz)?
export const isPinRequired = (err: unknown) => err instanceof ApiError && err.code === 'PIN_REQUIRED';

export const errorMessage = (err: unknown) => (err instanceof Error ? err.message : 'Bir hata oluştu');

async function handle<T>(res: Response): Promise<T> {
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    // JSON olmayan yanıt (ör. proxy hata sayfası)
  }
  if (!res.ok || data === null) {
    const body = data as { error?: string; code?: string } | null;
    throw new ApiError(body?.error || `Sunucu hatası (${res.status})`, res.status, body?.code);
  }
  return data as T;
}

// Ağ hatasında (sunucu kapalı, internet yok) fetch TypeError fırlatır; anlaşılır mesaja çevir
async function request(url: string, init?: RequestInit) {
  try {
    return await fetch(url, init);
  } catch {
    throw new ApiError('Sunucuya ulaşılamadı. İnternet bağlantını kontrol et.', 0);
  }
}

// Bir grubun API'sine istek: o grubun anahtarı varsa otomatik eklenir
function groupRequest<T>(groupId: string, path: string, method = 'GET', body?: unknown) {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const token = getToken(groupId);
  if (token) headers['X-Group-Token'] = token;
  return request(`${API_URL}/api/groups/${groupId}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  }).then((r) => handle<T>(r));
}

export const api = {
  createGroup: async (name: string, memberNames: string[], pin: string) => {
    const res = await request(`${API_URL}/api/groups`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, memberNames, pin }),
    });
    const group = await handle<Group & { token: string }>(res);
    saveToken(group.id, group.token);
    return group;
  },

  unlock: async (groupId: string, pin: string) => {
    const { token } = await groupRequest<{ token: string | null }>(groupId, '/unlock', 'POST', { pin });
    saveToken(groupId, token);
  },

  setPin: async (groupId: string, pin: string) => {
    const group = await groupRequest<Group & { token: string }>(groupId, '/pin', 'PUT', { pin });
    saveToken(groupId, group.token);
    return group;
  },

  getGroup: (groupId: string) => groupRequest<Group>(groupId, ''),

  addMember: (groupId: string, name: string) => groupRequest<Group>(groupId, '/members', 'POST', { name }),

  renameMember: (groupId: string, memberId: string, name: string) =>
    groupRequest<Group>(groupId, `/members/${memberId}`, 'PATCH', { name }),

  deleteMember: (groupId: string, memberId: string) => groupRequest<Group>(groupId, `/members/${memberId}`, 'DELETE'),

  addExpense: (groupId: string, payload: ExpensePayload) => groupRequest<Group>(groupId, '/expenses', 'POST', payload),

  updateExpense: (groupId: string, expenseId: string, payload: ExpensePayload) =>
    groupRequest<Group>(groupId, `/expenses/${expenseId}`, 'PUT', payload),

  deleteExpense: (groupId: string, expenseId: string) => groupRequest<Group>(groupId, `/expenses/${expenseId}`, 'DELETE'),

  addSettlement: (groupId: string, payload: { fromId: string; toId: string; amount: number }) =>
    groupRequest<Group>(groupId, '/settlements', 'POST', payload),

  deleteSettlement: (groupId: string, settlementId: string) =>
    groupRequest<Group>(groupId, `/settlements/${settlementId}`, 'DELETE'),
};
