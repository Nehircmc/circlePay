// API sınırında TL (ör. 12.5) <-> kuruş (1250) dönüşümü. İçeride her şey kuruş (tam sayı).

const MAX_CENTS = 100_000_000_00; // 100 milyon TL

// Geçersizse null döner. En fazla 2 ondalık basamak kabul edilir (12.345 reddedilir).
function toCents(value) {
  if (typeof value === 'string') value = value.trim().replace(',', '.');
  if (value === '' || value === null || value === undefined || typeof value === 'boolean') return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  const cents = Math.round(n * 100);
  if (Math.abs(n * 100 - cents) > 1e-6) return null;
  if (cents <= 0 || cents > MAX_CENTS) return null;
  return cents;
}

function fromCents(cents) {
  return cents / 100;
}

// Toplamı n kişiye kuruşu kuruşuna eşit böler; artan kuruşlar ilk kişilere birer birer dağıtılır.
function splitEvenly(totalCents, n) {
  const base = Math.floor(totalCents / n);
  const remainder = totalCents - base * n;
  return Array.from({ length: n }, (_, i) => base + (i < remainder ? 1 : 0));
}

module.exports = { toCents, fromCents, splitEvenly, MAX_CENTS };
