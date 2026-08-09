# Hesap Paylaşım

Arkadaş grubundaki ortak harcamaları (taksi, yemek, kira vb.) kaydedin; uygulama kimin kime ne kadar borçlu olduğunu otomatik ve minimum işlemle hesaplar. Para gönderme/tahsilat özelliği yoktur — sadece hesaplama yapar.

## Özellikler

- Grup oluşturma ve paylaşılabilir link ile davet etme
- Herkesin kendi cihazından harcama ekleyebilmesi
- Harcamanın kimler arasında bölüşüleceğini seçme
- Borç sadeleştirme algoritması (minimum sayıda "kim kime ne kadar" işlemi)
- Socket.io ile tüm katılımcılar arasında anlık senkronizasyon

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

Frontend varsayılan olarak `http://localhost:3001` adresindeki backend'e bağlanır. Farklı bir adres kullanmak için `client/.env` içine `VITE_API_URL=https://...` ekleyin.

## Proje yapısı

```
hesap-paylasim/
├── server/   # Express API + SQLite + Socket.io
└── client/   # React + Vite frontend
```
