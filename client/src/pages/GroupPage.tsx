import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../lib/api';
import { socket } from '../lib/socket';
import type { Group } from '../lib/types';

function formatTL(n: number) {
  return n.toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' TL';
}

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

  const [myMemberId, setMyMemberId] = useState<string | null>(
    groupId ? localStorage.getItem(myMemberKey(groupId)) : null
  );
  const [newMemberName, setNewMemberName] = useState('');

  const [expAmount, setExpAmount] = useState('');
  const [expDesc, setExpDesc] = useState('');
  const [expPayerId, setExpPayerId] = useState('');
  const [expParticipants, setExpParticipants] = useState<string[]>([]);
  const [addingExpense, setAddingExpense] = useState(false);

  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!groupId) return;

    let cancelled = false;

    api
      .getGroup(groupId)
      .then((g) => {
        if (cancelled) return;
        setGroup(g);
        setExpParticipants(g.members.map((m) => m.id));
      })
      .catch(() => !cancelled && setNotFound(true))
      .finally(() => !cancelled && setLoading(false));

    socket.connect();
    socket.emit('group:join', groupId);
    const onUpdate = (g: Group) => setGroup(g);
    socket.on('group:update', onUpdate);

    return () => {
      cancelled = true;
      socket.off('group:update', onUpdate);
      socket.disconnect();
    };
  }, [groupId]);

  useEffect(() => {
    if (group && !expPayerId && myMemberId) {
      setExpPayerId(myMemberId);
    }
  }, [group, expPayerId, myMemberId]);

  if (loading) return <div className="center">Yükleniyor...</div>;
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
      setError(err instanceof Error ? err.message : 'Bir hata oluştu');
    }
  }

  async function handleAddExpense(e: React.FormEvent) {
    e.preventDefault();
    setError('');

    const amount = Number(expAmount.replace(',', '.'));
    if (!amount || amount <= 0) {
      setError('Geçerli bir tutar girin');
      return;
    }
    if (!expPayerId) {
      setError('Ödeyen kişiyi seçin');
      return;
    }
    if (expParticipants.length === 0) {
      setError('En az bir katılımcı seçin');
      return;
    }

    setAddingExpense(true);
    try {
      const updated = await api.addExpense(groupId!, {
        payerId: expPayerId,
        amount,
        description: expDesc.trim() || 'Harcama',
        participantIds: expParticipants,
      });
      setGroup(updated);
      setExpAmount('');
      setExpDesc('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Bir hata oluştu');
    } finally {
      setAddingExpense(false);
    }
  }

  async function handleDeleteExpense(expenseId: string) {
    try {
      const updated = await api.deleteExpense(groupId!, expenseId);
      setGroup(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Bir hata oluştu');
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
        <span className="expense-meta">
          Sen: <strong>{me.name}</strong>
        </span>
      </div>

      <h1>{group.name}</h1>

      <div className="card">
        <h2>Grubu paylaş</h2>
        <div className="link-box">
          <span style={{ flex: 1 }}>{shareLink}</span>
          <button type="button" className="btn-icon" onClick={handleCopyLink}>
            {copied ? '✓ Kopyalandı' : 'Kopyala'}
          </button>
        </div>
      </div>

      {error && <div className="error">{error}</div>}

      <div className="card ring-card">
        <h2>Harcama dağılımı</h2>
        {ring.total > 0 ? (
          <>
            <div className="ring">
              <div className="ring-fill" style={{ background: ring.gradient }} />
              <div className="ring-center">
                <strong>{formatTL(ring.total)}</strong>
                <span>toplam harcama</span>
              </div>
            </div>
            <div className="ring-legend">
              {ring.segments.map((s) => (
                <span className="ring-legend-item" key={s.name}>
                  <span className="ring-dot" style={{ background: s.color }} />
                  {s.name} · %{Math.round(s.percent)}
                </span>
              ))}
            </div>
          </>
        ) : (
          <p className="empty">Henüz harcama eklenmedi.</p>
        )}
      </div>

      <div className="card">
        <h2>Kim kime ne kadar borçlu</h2>
        {group.transactions.length === 0 ? (
          <p className="empty">Henüz borç yok, harika! 🎉</p>
        ) : (
          group.transactions.map((tx, i) => (
            <div className="tx-row" key={i}>
              <span className="tx-text">
                <strong>{tx.fromName}</strong>, <strong>{tx.toName}</strong>'e borçlu
              </span>
              <span className="tx-amount">{formatTL(tx.amount)}</span>
            </div>
          ))
        )}
      </div>

      <div className="card">
        <h2>Harcama ekle</h2>
        <form onSubmit={handleAddExpense}>
          <div className="row">
            <div className="field" style={{ flex: 2 }}>
              <label>Açıklama</label>
              <input
                type="text"
                placeholder="Örn: Taksi"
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

          <button type="submit" className="btn" disabled={addingExpense}>
            {addingExpense ? 'Ekleniyor...' : 'Harcamayı ekle'}
          </button>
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
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span className="amount">{formatTL(exp.amount)}</span>
                  <button type="button" className="btn-icon" onClick={() => handleDeleteExpense(exp.id)}>
                    Sil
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
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span>
                  {m.name}
                  {m.id === myMemberId && <span className="you-badge">SEN</span>}
                </span>
                <span className="expense-meta">{formatTL(paid)} ödedi</span>
              </div>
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
              value={newMemberName}
              onChange={(e) => setNewMemberName(e.target.value)}
            />
            <button type="submit" className="btn-secondary" style={{ flex: '0 0 auto', width: 80 }}>
              Ekle
            </button>
          </div>
        </form>
      </div>
    </>
  );
}
