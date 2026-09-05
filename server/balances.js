const db = require('./db');

function round2(n) {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

// Net balance per member: positive = alacaklı (para alacak), negative = borçlu
function computeNetBalances(groupId) {
  const members = db.prepare('SELECT id, name FROM members WHERE group_id = ?').all(groupId);

  const paid = db.prepare(`
    SELECT payer_id AS memberId, SUM(amount) AS total
    FROM expenses WHERE group_id = ?
    GROUP BY payer_id
  `).all(groupId);

  const owed = db.prepare(`
    SELECT es.member_id AS memberId, SUM(es.amount) AS total
    FROM expense_shares es
    JOIN expenses e ON e.id = es.expense_id
    WHERE e.group_id = ?
    GROUP BY es.member_id
  `).all(groupId);

  const paidMap = new Map(paid.map((p) => [p.memberId, p.total]));
  const owedMap = new Map(owed.map((o) => [o.memberId, o.total]));

  return members.map((m) => {
    const totalPaid = paidMap.get(m.id) || 0;
    const totalOwed = owedMap.get(m.id) || 0;
    return {
      memberId: m.id,
      name: m.name,
      paid: round2(totalPaid),
      owed: round2(totalOwed),
      balance: round2(totalPaid - totalOwed),
    };
  });
}

// Minimum işlem sayısıyla borç sadeleştirme (greedy en büyük alacaklı - en büyük borçlu eşleştirmesi)
function simplifyDebts(netBalances) {
  const creditors = netBalances
    .filter((b) => b.balance > 0.005)
    .map((b) => ({ memberId: b.memberId, name: b.name, amount: b.balance }))
    .sort((a, b) => b.amount - a.amount);

  const debtors = netBalances
    .filter((b) => b.balance < -0.005)
    .map((b) => ({ memberId: b.memberId, name: b.name, amount: -b.balance }))
    .sort((a, b) => b.amount - a.amount);

  const transactions = [];
  let i = 0;
  let j = 0;

  while (i < debtors.length && j < creditors.length) {
    const debtor = debtors[i];
    const creditor = creditors[j];
    const amount = round2(Math.min(debtor.amount, creditor.amount));

    if (amount > 0.005) {
      transactions.push({
        fromId: debtor.memberId,
        fromName: debtor.name,
        toId: creditor.memberId,
        toName: creditor.name,
        amount,
      });
    }

    debtor.amount = round2(debtor.amount - amount);
    creditor.amount = round2(creditor.amount - amount);

    if (debtor.amount <= 0.005) i++;
    if (creditor.amount <= 0.005) j++;
  }

  return transactions;
}

// İkili (pairwise) borçlar: her harcamadan doğan borcu, sadece o iki kişi arasında
// netleştirir (global sadeleştirme yapmaz). "Kim kimden, hangi harcamadan borçlu
// kaldı" sorusuna, minimum işlem sayısına indirgemeden cevap verir.
function computePairwiseDebts(groupId) {
  const members = db.prepare('SELECT id, name FROM members WHERE group_id = ?').all(groupId);
  const nameById = new Map(members.map((m) => [m.id, m.name]));

  const rows = db.prepare(`
    SELECT e.payer_id AS payerId, es.member_id AS memberId, es.amount AS amount
    FROM expense_shares es
    JOIN expenses e ON e.id = es.expense_id
    WHERE e.group_id = ? AND es.member_id != e.payer_id
  `).all(groupId);

  // owed[debtor][creditor] = debtor'ın creditor'a toplam borcu (netleşmemiş)
  const owed = new Map();
  for (const { payerId, memberId, amount } of rows) {
    if (!owed.has(memberId)) owed.set(memberId, new Map());
    const m = owed.get(memberId);
    m.set(payerId, round2((m.get(payerId) || 0) + amount));
  }

  const seen = new Set();
  const debts = [];
  for (const [debtorId, creditorMap] of owed) {
    for (const creditorId of creditorMap.keys()) {
      const pairKey = [debtorId, creditorId].sort().join('|');
      if (seen.has(pairKey)) continue;
      seen.add(pairKey);

      const aOwesB = owed.get(debtorId)?.get(creditorId) || 0;
      const bOwesA = owed.get(creditorId)?.get(debtorId) || 0;
      const net = round2(aOwesB - bOwesA);

      if (net > 0.005) {
        debts.push({ fromId: debtorId, fromName: nameById.get(debtorId), toId: creditorId, toName: nameById.get(creditorId), amount: net });
      } else if (net < -0.005) {
        debts.push({ fromId: creditorId, fromName: nameById.get(creditorId), toId: debtorId, toName: nameById.get(debtorId), amount: round2(-net) });
      }
    }
  }

  debts.sort((a, b) => b.amount - a.amount);
  return debts;
}

function getGroupSummary(groupId) {
  const netBalances = computeNetBalances(groupId);
  const transactions = simplifyDebts(netBalances);
  const detailedDebts = computePairwiseDebts(groupId);
  return { balances: netBalances, transactions, detailedDebts };
}

module.exports = { computeNetBalances, simplifyDebts, computePairwiseDebts, getGroupSummary, round2 };
