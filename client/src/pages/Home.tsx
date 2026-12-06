import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../lib/api';

export default function Home() {
  const navigate = useNavigate();
  const [groupName, setGroupName] = useState('');
  const [memberNames, setMemberNames] = useState(['', '']);
  const [joinCode, setJoinCode] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  function updateMemberName(index: number, value: string) {
    setMemberNames((prev) => prev.map((m, i) => (i === index ? value : m)));
  }

  function addMemberField() {
    setMemberNames((prev) => [...prev, '']);
  }

  function removeMemberField(index: number) {
    setMemberNames((prev) => prev.filter((_, i) => i !== index));
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setError('');

    if (!groupName.trim()) {
      setError('Grup adı gerekli');
      return;
    }

    setLoading(true);
    try {
      const names = memberNames.map((m) => m.trim()).filter(Boolean);
      const group = await api.createGroup(groupName.trim(), names);
      navigate(`/grup/${group.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Bir hata oluştu');
    } finally {
      setLoading(false);
    }
  }

  function handleJoin(e: React.FormEvent) {
    e.preventDefault();
    const code = joinCode.trim().replace(/^.*\/grup\//, '');
    if (!code) {
      setError('Grup kodu veya linki gerekli');
      return;
    }
    navigate(`/grup/${code}`);
  }

  return (
    <>
      <div className="hero">
        <div className="hero-icon">💸</div>
        <h1>Hesap Paylaşım</h1>
        <p className="subtitle" style={{ marginBottom: 0 }}>
          Arkadaş grubunda kim ne kadar harcadı, kim kime ne kadar borçlu — otomatik hesapla.
        </p>
      </div>

      {error && <div className="error">{error}</div>}

      <div className="card">
        <h2>Yeni grup oluştur</h2>
        <form onSubmit={handleCreate}>
          <div className="field">
            <label>Grup adı</label>
            <input
              type="text"
              placeholder="Örn: Kapadokya Gezisi"
              maxLength={60}
              value={groupName}
              onChange={(e) => setGroupName(e.target.value)}
            />
          </div>

          <div className="field">
            <label>Katılımcılar (isteğe bağlı, sonra da eklenebilir)</label>
            {memberNames.map((name, i) => (
              <div className="row" key={i} style={{ marginBottom: 8 }}>
                <input
                  type="text"
                  placeholder={`Kişi ${i + 1}`}
                  maxLength={40}
                  value={name}
                  onChange={(e) => updateMemberName(i, e.target.value)}
                />
                {memberNames.length > 1 && (
                  <button type="button" className="btn-icon" onClick={() => removeMemberField(i)}>
                    ✕
                  </button>
                )}
              </div>
            ))}
            <button type="button" className="btn-secondary" onClick={addMemberField}>
              + Kişi ekle
            </button>
          </div>

          <button type="submit" className="btn" disabled={loading}>
            {loading ? 'Oluşturuluyor...' : 'Grubu oluştur'}
          </button>
        </form>
      </div>

      <div className="card">
        <h2>Mevcut bir gruba katıl</h2>
        <form onSubmit={handleJoin}>
          <div className="field">
            <label>Grup kodu veya linki</label>
            <input
              type="text"
              placeholder="Örn: FNC8-tkh veya link"
              value={joinCode}
              onChange={(e) => setJoinCode(e.target.value)}
            />
          </div>
          <button type="submit" className="btn-secondary" style={{ width: '100%' }}>
            Gruba git
          </button>
        </form>
      </div>
    </>
  );
}
