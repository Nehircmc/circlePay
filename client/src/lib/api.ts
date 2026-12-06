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

async function handle<T>(res: Response): Promise<T> {
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    // JSON olmayan yanıt (ör. proxy hata sayfası)
  }
  if (!res.ok || data === null) {
    const msg = (data as { error?: string } | null)?.error;
    throw new Error(msg || `Sunucu hatası (${res.status})`);
  }
  return data as T;
}

// Ağ hatasında (sunucu kapalı, internet yok) fetch TypeError fırlatır; anlaşılır mesaja çevir
async function request(url: string, init?: RequestInit) {
  try {
    return await fetch(url, init);
  } catch {
    throw new Error('Sunucuya ulaşılamadı. İnternet bağlantını kontrol et.');
  }
}

export const api = {
  createGroup: (name: string, memberNames: string[]) =>
    request(`${API_URL}/api/groups`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, memberNames }),
    }).then((r) => handle<Group>(r)),

  getGroup: (groupId: string) =>
    request(`${API_URL}/api/groups/${groupId}`).then((r) => handle<Group>(r)),

  addMember: (groupId: string, name: string) =>
    request(`${API_URL}/api/groups/${groupId}/members`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    }).then((r) => handle<Group>(r)),

  renameMember: (groupId: string, memberId: string, name: string) =>
    request(`${API_URL}/api/groups/${groupId}/members/${memberId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    }).then((r) => handle<Group>(r)),

  deleteMember: (groupId: string, memberId: string) =>
    request(`${API_URL}/api/groups/${groupId}/members/${memberId}`, {
      method: 'DELETE',
    }).then((r) => handle<Group>(r)),

  addExpense: (
    groupId: string,
    payload: ExpensePayload
  ) =>
    request(`${API_URL}/api/groups/${groupId}/expenses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }).then((r) => handle<Group>(r)),

  updateExpense: (groupId: string, expenseId: string, payload: ExpensePayload) =>
    request(`${API_URL}/api/groups/${groupId}/expenses/${expenseId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }).then((r) => handle<Group>(r)),

  deleteExpense: (groupId: string, expenseId: string) =>
    request(`${API_URL}/api/groups/${groupId}/expenses/${expenseId}`, {
      method: 'DELETE',
    }).then((r) => handle<Group>(r)),

  addSettlement: (groupId: string, payload: { fromId: string; toId: string; amount: number }) =>
    request(`${API_URL}/api/groups/${groupId}/settlements`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }).then((r) => handle<Group>(r)),

  deleteSettlement: (groupId: string, settlementId: string) =>
    request(`${API_URL}/api/groups/${groupId}/settlements/${settlementId}`, {
      method: 'DELETE',
    }).then((r) => handle<Group>(r)),
};
