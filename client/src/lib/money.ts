// İstemci tarafı para yardımcıları. Toplama/karşılaştırma kuruş (tam sayı) ile yapılır.

export function formatTL(n: number) {
  return n.toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' TL';
}

// "12,5" / "12.50" -> 1250. Boş, sıfır/negatif veya 2'den fazla ondalıklıysa null.
export function parseCents(input: string): number | null {
  const s = input.trim().replace(',', '.');
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const cents = Math.round(Number(s) * 100);
  return cents > 0 ? cents : null;
}

export function toCents(tl: number) {
  return Math.round(tl * 100);
}

// Paylar eşit bölüşümle mi oluşmuş? (kuruş farkı en fazla 1)
export function isEvenSplit(amounts: number[]) {
  if (amounts.length === 0) return true;
  const cents = amounts.map(toCents);
  return Math.max(...cents) - Math.min(...cents) <= 1;
}
