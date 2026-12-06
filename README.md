# Hesap Paylaşım

Arkadaş grubundaki ortak harcamaları (taksi, yemek, kira vb.) kaydedin; uygulama kimin kime ne kadar borçlu olduğunu otomatik ve minimum işlemle hesaplar. Para gönderme/tahsilat özelliği yoktur — sadece hesaplama yapar.

## Özellikler

- Grup oluşturma ve paylaşılabilir link ile davet etme
- Grup PIN'i: linki bilen biri gruba girmek için PIN'i de bilmeli (yanlış denemeler sınırlı, PIN değişince tüm cihazlar yeniden giriş yapar)
- Herkesin kendi cihazından harcama ekleyebilmesi
- Harcamayı eşit ya da kişi başı tutarla bölüşme; harcama düzenleme ve silme
- Borç sadeleştirme algoritması (minimum sayıda "kim kime ne kadar" işlemi) ve ikili detaylı döküm
- Borç kapatma: yapılan ödemeleri kaydetme ve geri alma
- Üye ekleme, yeniden adlandırma ve (kaydı yoksa) silme
- Socket.io ile tüm katılımcılar arasında anlık senkronizasyon
- Tutarlar kuruş cinsinden tam sayı olarak saklanır (yuvarlama hatası yok)

## Teknolojiler

- **Backend**: Node.js, Express, SQLite (better-sqlite3), Socket.io
- **Frontend**: React, TypeScript, Vite, React Router

## Kurulum

```bash
# Backend
cd server
npm install
npm start        # http://localhost:3001

# Frontend (ayrı bir terminalde)
cd client
npm install
npm run dev       # http://localhost:5173
```

Testler:

```bash
cd server && npm test   # borç hesaplama, para, veritabanı göçü ve API testleri
cd client && npm test   # istemci tarafı para yardımcıları
```

### Ortam değişkenleri (backend)

| Değişken | Varsayılan | Açıklama |
|---|---|---|
| `PORT` | `3001` | Sunucu portu |
| `CORS_ORIGIN` | (boş) | İzin verilen frontend adresleri, virgülle ayrılmış (ör. `https://hesap.example.com`). Boşsa sadece `localhost` / `127.0.0.1` kabul edilir. **Canlıda mutlaka ayarlayın.** |
| `SESSION_SECRET` | (otomatik) | Erişim anahtarlarını imzalayan gizli değer. Boşsa bir kez üretilip veritabanında saklanır. Değiştirilirse tüm cihazlar PIN'i yeniden girer. |
| `TRUST_PROXY` | (kapalı) | Ters proxy arkasındaysa (ör. `1`) PIN deneme sınırı gerçek istemci IP'sine göre çalışır. |
| `DB_PATH` | `server/data.sqlite` | SQLite dosyası. Şema değişiklikleri açılışta otomatik uygulanır. |

> PIN deneme sınırı sunucu belleğinde tutulur; tek sunucu süreciyle çalıştırın (birden fazla kopya çalıştırılırsa sınır kopya başına uygulanır).

Frontend varsayılan olarak `http://localhost:3001` adresindeki backend'e bağlanır. Farklı bir adres kullanmak için `client/.env` içine `VITE_API_URL=https://...` ekleyin.

## Proje yapısı

```
hesap-paylasim/
├── server/   # Express API + SQLite + Socket.io
└── client/   # React + Vite frontend
```
