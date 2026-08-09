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

function getGroupSummary(groupId) {
  const netBalances = computeNetBalances(groupId);
  const transactions = simplifyDebts(netBalances);
  return { balances: netBalances, transactions };
}

module.exports = { computeNetBalances, simplifyDebts, getGroupSummary, round2 };
