import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, clearToken, errorMessage, getToken, isPinRequired, PIN_RE, type ExpensePayload } from '../lib/api';
import { socket } from '../lib/socket';
import { formatTL, isEvenSplit, parseCents } from '../lib/money';
import type { Expense, Group, Transaction } from '../lib/types';

type SplitMode = 'equal' | 'custom';

function myMemberKey(groupId: string) {
  return `hp:myMember:${groupId}`;
}

const RING_PALETTE = ['#8fa4d6', '#9fc9a8', '#e0b989', '#d391a8', '#8fcad0', '#c3a6e0', '#e0a6a6'];

function computePaidMap(group: Group) {
  const map = new Map<string, number>();
  for (const exp of group.expenses) {
    map.set(exp.payerId, (map.get(exp.payerId) || 0) + exp.amount);
  }
  return map;
}

function buildRing(group: Group, paidMap: Map<string, number>) {
  const total = group.expenses.reduce((sum, e) => sum + e.amount, 0);
  const segments: { name: string; color: string; percent: number }[] = [];

  if (total > 0) {
    let idx = 0;
    for (const m of group.members) {
      const paid = paidMap.get(m.id) || 0;
      if (paid <= 0) continue;
      segments.push({ name: m.name, color: RING_PALETTE[idx % RING_PALETTE.length], percent: (paid / total) * 100 });
      idx++;
    }
  }

  let acc = 0;
  const stops = segments.map((s) => {
    const start = acc;
    acc += s.percent;
    return `${s.color} ${start}% ${acc}%`;
  });

  const gradient = stops.length > 0 ? `conic-gradient(${stops.join(', ')})` : 'var(--shadow-dark)';
  return { gradient, segments, total };
}

export default function GroupPage() {
  const { groupId } = useParams<{ groupId: string }>();
  const [group, setGroup] = useState<Group | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState('');
  // PIN kilidi: anahtar yok/geçersizse true. authVersion artınca grup ve socket yeniden yüklenir.
  const [locked, setLocked] = useState(false);
  const [authVersion, setAuthVersion] = useState(0);
  const [pinInput, setPinInput] = useState('');
  const [unlocking, setUnlocking] = useState(false);
  const [newPin, setNewPin] = useState('');
  const [pinMessage, setPinMessage] = useState('');

  const [myMemberId, setMyMemberId] = useState<string | null>(
    groupId ? localStorage.getItem(myMemberKey(groupId)) : null
  );
  const [newMemberName, setNewMemberName] = useState('');

  const [expAmount, setExpAmount] = useState('');
  const [expDesc, setExpDesc] = useState('');
  const [expPayerId, setExpPayerId] = useState('');
  const [expParticipants, setExpParticipants] = useState<string[]>([]);
  const [splitMode, setSplitMode] = useState<SplitMode>('equal');
  const [customShares, setCustomShares] = useState<Record<string, string>>({});
  const [addingExpense, setAddingExpense] = useState(false);
  const [editingExpenseId, setEditingExpenseId] = useState<string | null>(null);
  const expenseFormRef = useRef<HTMLDivElement>(null);

  const [copied, setCopied] = useState(false);
  const [showDetailedDebts, setShowDetailedDebts] = useState(false);
  const [settlingKey, setSettlingKey] = useState<string | null>(null);
  // İki aşamalı silme onayı: ilk tıklamada "Emin misin?" olur (ör. 'expense:abc', 'member:xyz')
  const [confirmKey, setConfirmKey] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');

  useEffect(() => {
    if (!groupId) return;

    let cancelled = false;

    api
      .getGroup(groupId)
      .then((g) => {
        if (cancelled) return;
        setGroup(g);
        setLocked(false);
        setNotFound(false);
        setExpParticipants(g.members.map((m) => m.id));
      })
      .catch((err) => {
        if (cancelled) return;
        if (isPinRequired(err)) {
          clearToken(groupId);
          setGroup(null);
          setLocked(true);
        } else {
          setNotFound(true);
        }
      })
      .finally(() => !cancelled && setLoading(false));

    const join = () => socket.emit('group:join', { groupId, token: getToken(groupId) }, () => {});
    const onUpdate = (g: Group) => setGroup(g);
    // PIN başka bir cihazdan değiştirildi: elimizdeki anahtarla yeniden dene (bizim değiştirdiysek yenisi kayıtlı)
    const onLocked = (id: string) => id === groupId && setAuthVersion((v) => v + 1);
    socket.on('connect', join); // bağlantı kopup gelince odaya yeniden katıl
    socket.on('group:update', onUpdate);
    socket.on('group:locked', onLocked);
    socket.connect();
    if (socket.connected) join();

    return () => {
      cancelled = true;
      socket.off('connect', join);
      socket.off('group:update', onUpdate);
      socket.off('group:locked', onLocked);
      socket.disconnect();
    };
  }, [groupId, authVersion]);

  useEffect(() => {
    if (group && !expPayerId && myMemberId) {
      setExpPayerId(myMemberId);
    }
  }, [group, expPayerId, myMemberId]);

  // Düzenlenen harcama başka bir cihazdan silinirse düzenleme modundan çık
  useEffect(() => {
    if (group && editingExpenseId && !group.expenses.some((e) => e.id === editingExpenseId)) {
      setEditingExpenseId(null);
      setExpAmount('');
      setExpDesc('');
      setCustomShares({});
      setSplitMode('equal');
      setError('Düzenlediğin harcama silindi.');
    }
  }, [group, editingExpenseId]);

  async function handleUnlock(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    if (!PIN_RE.test(pinInput)) {
      setError('PIN 6-12 haneli bir sayı olmalı');
      return;
    }
    setUnlocking(true);
    try {
      await api.unlock(groupId!, pinInput);
      setPinInput('');
      setLoading(true);
      setAuthVersion((v) => v + 1);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setUnlocking(false);
    }
  }

  if (loading) return <div className="center">Yükleniyor...</div>;

  if (locked && groupId) {
    return (
      <>
        <div className="top-bar">
          <Link to="/" className="back-link">
            ← Ana sayfa
          </Link>
        </div>
        <h1>🔒 PIN gerekli</h1>
        <p className="subtitle">Bu grup PIN ile korunuyor. PIN'i grubu kuran kişiden öğrenebilirsin.</p>
        {error && <div className="error">{error}</div>}
        <div className="card">
          <form onSubmit={handleUnlock}>
            <div className="row">
              <input
                type="password"
                inputMode="numeric"
                autoComplete="current-password"
                placeholder="Grup PIN'i"
                maxLength={12}
                autoFocus
                value={pinInput}
                onChange={(e) => setPinInput(e.target.value.replace(/\D/g, ''))}
              />
              <button type="submit" className="btn" style={{ flex: '0 0 auto', width: 100 }} disabled={unlocking}>
                {unlocking ? '...' : 'Gir'}
              </button>
            </div>
          </form>
        </div>
      </>
    );
  }

  if (notFound || !group || !groupId) {
    return (
      <div className="center">
        <p>Grup bulunamadı.</p>
        <Link to="/" className="back-link">
          ← Ana sayfaya dön
        </Link>
      </div>
    );
  }

  const me = group.members.find((m) => m.id === myMemberId);
  const shareLink = `${window.location.origin}/grup/${group.id}`;
  const paidMap = computePaidMap(group);
  const ring = buildRing(group, paidMap);
  const maxPaid = Math.max(0, ...group.members.map((m) => paidMap.get(m.id) || 0));
  const topPaid = [...group.members]
    .sort((a, b) => (paidMap.get(b.id) || 0) - (paidMap.get(a.id) || 0))
    .slice(0, 3);
  const myBalance = group.balances.find((b) => b.memberId === myMemberId)?.balance ?? 0;

  // Anahtar geçersiz olduysa (PIN değişti) kilit ekranına dön; değilse hatayı göster
  function handleError(err: unknown) {
    if (isPinRequired(err)) {
      clearToken(groupId!);
      setGroup(null);
      setLocked(true);
      setError('PIN değişmiş olabilir, lütfen tekrar gir.');
      return;
    }
    setError(errorMessage(err));
  }

  async function handleSetPin(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setPinMessage('');
    if (!PIN_RE.test(newPin)) {
      setError('PIN 6-12 haneli bir sayı olmalı');
      return;
    }
    try {
      const updated = await api.setPin(groupId!, newPin);
      setGroup(updated);
      setNewPin('');
      setPinMessage('PIN kaydedildi. Diğer cihazlar yeni PIN ile tekrar giriş yapmalı.');
      setAuthVersion((v) => v + 1); // socket'e yeni anahtarla yeniden katıl
    } catch (err) {
      handleError(err);
    }
  }

  async function handlePickMember(id: string) {
    localStorage.setItem(myMemberKey(groupId!), id);
    setMyMemberId(id);
  }

  async function handleAddMember(e: React.FormEvent) {
    e.preventDefault();
    if (!newMemberName.trim()) return;
    setError('');
    try {
      const updated = await api.addMember(groupId!, newMemberName.trim());
      setGroup(updated);
      const created = updated.members[updated.members.length - 1];
      localStorage.setItem(myMemberKey(groupId!), created.id);
      setMyMemberId(created.id);
      setNewMemberName('');
      setExpParticipants(updated.members.map((m) => m.id));
    } catch (err) {
      handleError(err);
    }
  }

  function resetExpenseForm() {
    setEditingExpenseId(null);
    setExpAmount('');
    setExpDesc('');
    setCustomShares({});
    setSplitMode('equal');
    setExpParticipants(group!.members.map((m) => m.id));
    if (myMemberId) setExpPayerId(myMemberId);
  }

  function handleStartEdit(exp: Expense) {
    setError('');
    setEditingExpenseId(exp.id);
    setExpAmount(String(exp.amount));
    setExpDesc(exp.description);
    setExpPayerId(exp.payerId);
    const even = isEvenSplit(exp.shares.map((s) => s.amount));
    setSplitMode(even ? 'equal' : 'custom');
    setExpParticipants(exp.shares.map((s) => s.memberId));
    setCustomShares(even ? {} : Object.fromEntries(exp.shares.map((s) => [s.memberId, String(s.amount)])));
    expenseFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  async function handleSubmitExpense(e: React.FormEvent) {
    e.preventDefault();
    setError('');

    const amountCents = parseCents(expAmount);
    if (!amountCents) {
      setError('Geçerli bir tutar girin (en fazla 2 ondalık)');
      return;
    }
    if (!expPayerId || !group!.members.some((m) => m.id === expPayerId)) {
      setError('Ödeyen kişiyi seçin');
      return;
    }

    const payload: ExpensePayload = {
      payerId: expPayerId,
      amount: amountCents / 100,
      description: expDesc.trim() || 'Harcama',
    };

    if (splitMode === 'equal') {
      // Üye sırasını koru (kuruş farkı hep aynı kişilere düşsün)
      const participants = group!.members.map((m) => m.id).filter((id) => expParticipants.includes(id));
      if (participants.length === 0) {
        setError('En az bir katılımcı seçin');
        return;
      }
      payload.participantIds = participants;
    } else {
      const shares: { memberId: string; amount: number }[] = [];
      for (const m of group!.members) {
        const raw = (customShares[m.id] || '').trim();
        if (!raw) continue;
        const c = parseCents(raw);
        if (!c) {
          setError(`${m.name} için geçerli bir tutar girin`);
          return;
        }
        shares.push({ memberId: m.id, amount: c / 100 });
      }
      if (shares.length === 0) {
        setError('En az bir kişinin payını girin');
        return;
      }
      const sum = shares.reduce((a, s) => a + Math.round(s.amount * 100), 0);
      if (sum !== amountCents) {
        setError(`Payların toplamı (${formatTL(sum / 100)}) tutara (${formatTL(amountCents / 100)}) eşit olmalı`);
        return;
      }
      payload.shares = shares;
    }

    setAddingExpense(true);
    try {
      const updated = editingExpenseId
        ? await api.updateExpense(groupId!, editingExpenseId, payload)
        : await api.addExpense(groupId!, payload);
      setGroup(updated);
      if (editingExpenseId) {
        resetExpenseForm();
      } else {
        setExpAmount('');
        setExpDesc('');
        setCustomShares({});
      }
    } catch (err) {
      handleError(err);
    } finally {
      setAddingExpense(false);
    }
  }

  function needsConfirm(key: string) {
    if (confirmKey === key) {
      setConfirmKey(null);
      return false;
    }
    setConfirmKey(key);
    return true;
  }

  async function handleRenameMember(e: React.FormEvent) {
    e.preventDefault();
    if (!renamingId) return;
    setError('');
    try {
      const updated = await api.renameMember(groupId!, renamingId, renameValue);
      setGroup(updated);
      setRenamingId(null);
    } catch (err) {
      handleError(err);
    }
  }

  async function handleDeleteMember(memberId: string) {
    if (needsConfirm(`member:${memberId}`)) return;
    setError('');
    try {
      const updated = await api.deleteMember(groupId!, memberId);
      setGroup(updated);
      setExpParticipants((prev) => prev.filter((id) => id !== memberId));
      if (expPayerId === memberId) setExpPayerId('');
      if (memberId === myMemberId) {
        localStorage.removeItem(myMemberKey(groupId!));
        setMyMemberId(null);
      }
    } catch (err) {
      handleError(err);
    }
  }

  async function handleDeleteExpense(expenseId: string) {
    if (needsConfirm(`expense:${expenseId}`)) return;
    try {
      const updated = await api.deleteExpense(groupId!, expenseId);
      if (expenseId === editingExpenseId) resetExpenseForm();
      setGroup(updated);
    } catch (err) {
      handleError(err);
    }
  }

  async function handleSettle(tx: Transaction) {
    const key = `${tx.fromId}|${tx.toId}`;
    setError('');
    setSettlingKey(key);
    try {
      const updated = await api.addSettlement(groupId!, { fromId: tx.fromId, toId: tx.toId, amount: tx.amount });
      setGroup(updated);
    } catch (err) {
      handleError(err);
    } finally {
      setSettlingKey(null);
    }
  }

  async function handleDeleteSettlement(settlementId: string) {
    try {
      const updated = await api.deleteSettlement(groupId!, settlementId);
      setGroup(updated);
    } catch (err) {
      handleError(err);
    }
  }

  function toggleParticipant(id: string) {
    setExpParticipants((prev) => (prev.includes(id) ? prev.filter((p) => p !== id) : [...prev, id]));
  }

  async function handleCopyLink() {
    await navigator.clipboard.writeText(shareLink);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  // Kimlik seçilmemişse önce "sen kimsin" ekranı göster
  if (!me) {
    return (
      <>
        <div className="top-bar">
          <Link to="/" className="back-link">
            ← Ana sayfa
          </Link>
        </div>
        <h1>{group.name}</h1>
        <p className="subtitle">Devam etmek için gruptaki kendi ismini seç, ya da yoksa kendini ekle.</p>

        {error && <div className="error">{error}</div>}

        {group.members.length > 0 && (
          <div className="card">
            <h2>Sen kimsin?</h2>
            <div className="pill-row">
              {group.members.map((m) => (
                <button key={m.id} type="button" className="pill" onClick={() => handlePickMember(m.id)}>
                  {m.name}
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="card">
          <h2>Listede yoksan, kendini ekle</h2>
          <form onSubmit={handleAddMember}>
            <div className="row">
              <input
                type="text"
                placeholder="İsmin"
                maxLength={40}
                value={newMemberName}
                onChange={(e) => setNewMemberName(e.target.value)}
              />
              <button type="submit" className="btn" style={{ flex: '0 0 auto', width: 100 }}>
                Ekle
              </button>
            </div>
          </form>
        </div>
      </>
    );
  }

  return (
    <>
      <div className="top-bar">
        <Link to="/" className="back-link">
          ← Ana sayfa
        </Link>
      </div>

      {error && <div className="error">{error}</div>}

      <div className="bento">
        <div className="cell cell-hero">
          <span className="cell-eyebrow">Grup</span>
          <h1 className="cell-headline">{group.name}</h1>
          <p className="cell-sub">
            Sen: <strong>{me.name}</strong> · {group.members.length} kişi
          </p>
        </div>

        <div className="cell cell-stat">
          <span className="cell-label">Toplam harcama</span>
          <strong className="cell-number">{formatTL(ring.total)}</strong>
        </div>

        <div className="cell cell-gradient">
          <div className="cell-gradient-fill" style={{ background: ring.gradient || 'var(--accent)' }} />
          <div className="cell-gradient-body">
            <span className="cell-label">Dağılım</span>
            {ring.total > 0 ? (
              <span className="cell-gradient-total">
                {ring.segments.length} kişi arasında
              </span>
            ) : (
              <span className="cell-gradient-total">Henüz yok</span>
            )}
          </div>
        </div>

        <div className="cell cell-battery">
          <span className="cell-label">Kim ne kadar ödedi</span>
          {topPaid.length > 0 ? (
            topPaid.map((m) => {
              const paid = paidMap.get(m.id) || 0;
              const pct = maxPaid > 0 ? (paid / maxPaid) * 100 : 0;
              return (
                <div className="battery-row" key={m.id}>
                  <span className="battery-name">
                    {m.name} · {formatTL(paid)}
                  </span>
                  <div className="battery-track">
                    <div className="battery-fill" style={{ width: `${pct}%` }} />
                  </div>
                </div>
              );
            })
          ) : (
            <p className="empty">Henüz yok</p>
          )}
        </div>

        <div className="cell cell-privacy">
          <span className="cell-label">Grubu paylaş</span>
          <span className="cell-link">{shareLink}</span>
          <button type="button" className="cell-action" onClick={handleCopyLink}>
            {copied ? '✓ Kopyalandı' : 'Linki kopyala'}
          </button>
          {group.hasPin && <span className="cell-sub">PIN'i ayrıca ilet</span>}
        </div>

        <div className="cell cell-price">
          <span className="cell-label">Bakiyen</span>
          <strong
            className="cell-number-sm"
            style={{ color: myBalance >= 0 ? 'var(--positive)' : 'var(--danger)' }}
          >
            {myBalance > 0 ? '+' : ''}
            {formatTL(myBalance)}
          </strong>
          <span className="cell-sub">{myBalance >= 0 ? 'alacaklısın' : 'borçlusun'}</span>
        </div>
      </div>

      <div className="card">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <h2 style={{ margin: 0 }}>Kim kime ne kadar borçlu</h2>
          <button
            type="button"
            className="btn-icon"
            onClick={() => setShowDetailedDebts((v) => !v)}
          >
            {showDetailedDebts ? 'Sadeleştirilmiş' : 'Detaylı döküm'}
          </button>
        </div>

        {showDetailedDebts && (
          <p className="cell-sub" style={{ marginTop: 4 }}>
            Her ikili arasındaki net borç, harcamalar bazında (işlem sayısı en aza indirilmez).
          </p>
        )}

        {(showDetailedDebts ? group.detailedDebts : group.transactions).length === 0 ? (
          <p className="empty">Henüz borç yok, harika! 🎉</p>
        ) : (
          (showDetailedDebts ? group.detailedDebts : group.transactions).map((tx, i) => (
            <div className="tx-row" key={i}>
              <span className="tx-text">
                <strong>{tx.fromName}</strong>, <strong>{tx.toName}</strong>'e borçlu
              </span>
              <div className="tx-actions">
                <span className="tx-amount">{formatTL(tx.amount)}</span>
                <button
                  type="button"
                  className="btn-settle"
                  disabled={settlingKey !== null}
                  onClick={() => handleSettle(tx)}
                >
                  {settlingKey === `${tx.fromId}|${tx.toId}` ? '...' : 'Ödendi'}
                </button>
              </div>
            </div>
          ))
        )}
      </div>

      {group.settlements.length > 0 && (
        <div className="card">
          <h2>Ödemeler</h2>
          {group.settlements.map((st) => {
            const from = group.members.find((m) => m.id === st.fromId);
            const to = group.members.find((m) => m.id === st.toId);
            return (
              <div className="expense-item" key={st.id}>
                <div>
                  <div className="expense-desc">
                    {from?.name ?? '?'} → {to?.name ?? '?'}
                  </div>
                  <div className="expense-meta">Borç kapatma</div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span className="amount">{formatTL(st.amount)}</span>
                  <button type="button" className="btn-icon" onClick={() => handleDeleteSettlement(st.id)}>
                    Geri al
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <div className="card" ref={expenseFormRef}>
        <h2>{editingExpenseId ? 'Harcamayı düzenle' : 'Harcama ekle'}</h2>
        <form onSubmit={handleSubmitExpense}>
          <div className="row">
            <div className="field" style={{ flex: 2 }}>
              <label>Açıklama</label>
              <input
                type="text"
                placeholder="Örn: Taksi"
                maxLength={100}
                value={expDesc}
                onChange={(e) => setExpDesc(e.target.value)}
              />
            </div>
            <div className="field" style={{ flex: 1 }}>
              <label>Tutar (TL)</label>
              <input
                type="number"
                inputMode="decimal"
                placeholder="0"
                value={expAmount}
                onChange={(e) => setExpAmount(e.target.value)}
              />
            </div>
          </div>

          <div className="field">
            <label>Kim ödedi?</label>
            <div className="pill-row">
              {group.members.map((m) => (
                <button
                  type="button"
                  key={m.id}
                  className={`pill ${expPayerId === m.id ? 'active' : ''}`}
                  onClick={() => setExpPayerId(m.id)}
                >
                  {m.name}
                </button>
              ))}
            </div>
          </div>

          <div className="field">
            <label>Nasıl bölüşülecek?</label>
            <div className="pill-row">
              <button
                type="button"
                className={`pill ${splitMode === 'equal' ? 'active' : ''}`}
                onClick={() => setSplitMode('equal')}
              >
                Eşit
              </button>
              <button
                type="button"
                className={`pill ${splitMode === 'custom' ? 'active' : ''}`}
                onClick={() => setSplitMode('custom')}
              >
                Tutarla
              </button>
            </div>
          </div>

          {splitMode === 'equal' ? (
            <div className="field">
              <label>Kimler arasında bölüşülecek?</label>
              <div className="pill-row">
                {group.members.map((m) => (
                  <button
                    type="button"
                    key={m.id}
                    className={`pill ${expParticipants.includes(m.id) ? 'active' : ''}`}
                    onClick={() => toggleParticipant(m.id)}
                  >
                    {m.name}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="field">
              <label>Kim ne kadar payına düşüyor? (boş = pay yok)</label>
              {group.members.map((m) => (
                <div className="share-row" key={m.id}>
                  <span className="share-name">{m.name}</span>
                  <input
                    type="text"
                    inputMode="decimal"
                    placeholder="0"
                    value={customShares[m.id] || ''}
                    onChange={(e) => setCustomShares((prev) => ({ ...prev, [m.id]: e.target.value }))}
                  />
                </div>
              ))}
              {(() => {
                const total = parseCents(expAmount) || 0;
                const sum = group.members.reduce((a, m) => a + (parseCents(customShares[m.id] || '') || 0), 0);
                const diff = total - sum;
                return (
                  <p className="share-summary" style={{ color: diff === 0 && total > 0 ? 'var(--positive)' : 'var(--danger)' }}>
                    Dağıtılan {formatTL(sum / 100)} / {formatTL(total / 100)}
                    {diff !== 0 && ` · ${diff > 0 ? 'kalan' : 'fazla'} ${formatTL(Math.abs(diff) / 100)}`}
                  </p>
                );
              })()}
            </div>
          )}

          <button type="submit" className="btn" disabled={addingExpense}>
            {addingExpense ? 'Kaydediliyor...' : editingExpenseId ? 'Değişiklikleri kaydet' : 'Harcamayı ekle'}
          </button>
          {editingExpenseId && (
            <button type="button" className="btn-secondary" style={{ marginTop: 8, width: '100%' }} onClick={resetExpenseForm}>
              Vazgeç
            </button>
          )}
        </form>
      </div>

      <div className="card">
        <h2>Harcamalar</h2>
        {group.expenses.length === 0 ? (
          <p className="empty">Henüz harcama eklenmedi.</p>
        ) : (
          group.expenses.map((exp) => {
            const payer = group.members.find((m) => m.id === exp.payerId);
            return (
              <div className="expense-item" key={exp.id}>
                <div>
                  <div className="expense-desc">{exp.description}</div>
                  <div className="expense-meta">
                    {payer?.name ?? '?'} ödedi · {exp.shares.length} kişi arasında
                    {isEvenSplit(exp.shares.map((s) => s.amount)) ? '' : ' (özel bölüşüm)'}
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span className="amount">{formatTL(exp.amount)}</span>
                  <button type="button" className="btn-icon" onClick={() => handleStartEdit(exp)}>
                    Düzenle
                  </button>
                  <button
                    type="button"
                    className={`btn-icon ${confirmKey === `expense:${exp.id}` ? 'btn-confirm' : ''}`}
                    onClick={() => handleDeleteExpense(exp.id)}
                    onBlur={() => setConfirmKey((k) => (k === `expense:${exp.id}` ? null : k))}
                  >
                    {confirmKey === `expense:${exp.id}` ? 'Emin misin?' : 'Sil'}
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>

      <div className="card">
        <h2>Üyeler</h2>
        {group.members.map((m) => {
          const paid = paidMap.get(m.id) || 0;
          const pct = maxPaid > 0 ? (paid / maxPaid) * 100 : 0;
          return (
            <div className="member-row" style={{ display: 'block' }} key={m.id}>
              {renamingId === m.id ? (
                <form onSubmit={handleRenameMember} className="row" style={{ alignItems: 'center' }}>
                  <input
                    type="text"
                    value={renameValue}
                    maxLength={40}
                    autoFocus
                    onChange={(e) => setRenameValue(e.target.value)}
                  />
                  <button type="submit" className="btn-icon">
                    Kaydet
                  </button>
                  <button type="button" className="btn-icon" onClick={() => setRenamingId(null)}>
                    Vazgeç
                  </button>
                </form>
              ) : (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span>
                    {m.name}
                    {m.id === myMemberId && <span className="you-badge">SEN</span>}
                  </span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span className="expense-meta">{formatTL(paid)} ödedi</span>
                    <button
                      type="button"
                      className="btn-icon"
                      onClick={() => {
                        setRenamingId(m.id);
                        setRenameValue(m.name);
                      }}
                    >
                      Düzenle
                    </button>
                    <button
                      type="button"
                      className={`btn-icon ${confirmKey === `member:${m.id}` ? 'btn-confirm' : ''}`}
                      onClick={() => handleDeleteMember(m.id)}
                      onBlur={() => setConfirmKey((k) => (k === `member:${m.id}` ? null : k))}
                    >
                      {confirmKey === `member:${m.id}` ? 'Emin misin?' : 'Sil'}
                    </button>
                  </div>
                </div>
              )}
              <div className="track">
                <div className="track-fill" style={{ width: `${pct}%` }} />
              </div>
            </div>
          );
        })}
        <form onSubmit={handleAddMember} style={{ marginTop: 12 }}>
          <div className="row">
            <input
              type="text"
              placeholder="Yeni kişi ekle"
              maxLength={40}
              value={newMemberName}
              onChange={(e) => setNewMemberName(e.target.value)}
            />
            <button type="submit" className="btn-secondary" style={{ flex: '0 0 auto', width: 80 }}>
              Ekle
            </button>
          </div>
        </form>
      </div>

      <div className="card">
        <h2>Grup PIN'i</h2>
        {!group.hasPin && (
          <div className="notice">
            ⚠️ Bu grubun PIN'i yok: linki bilen herkes harcamaları görebilir ve değiştirebilir. Bir PIN belirle.
          </div>
        )}
        {group.hasPin && (
          <p className="cell-sub" style={{ marginTop: 0 }}>
            PIN'i değiştirirsen bu cihaz dışındaki herkes yeni PIN'i girmek zorunda kalır. Grubu linki ele geçiren
            birinden korumak için kullanabilirsin.
          </p>
        )}
        <form onSubmit={handleSetPin}>
          <div className="row">
            <input
              type="password"
              inputMode="numeric"
              autoComplete="new-password"
              placeholder={group.hasPin ? 'Yeni PIN (6-12 hane)' : 'PIN (6-12 hane)'}
              maxLength={12}
              value={newPin}
              onChange={(e) => setNewPin(e.target.value.replace(/\D/g, ''))}
            />
            <button type="submit" className="btn-secondary" style={{ flex: '0 0 auto', width: 130 }}>
              {group.hasPin ? "PIN'i değiştir" : 'PIN belirle'}
            </button>
          </div>
        </form>
        {pinMessage && <p className="success">{pinMessage}</p>}
      </div>
    </>
  );
}
