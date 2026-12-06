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

  const settlements = db.prepare('SELECT from_id AS fromId, to_id AS toId, amount FROM settlements WHERE group_id = ?').all(groupId);

  const paidMap = new Map(paid.map((p) => [p.memberId, p.total]));
  const owedMap = new Map(owed.map((o) => [o.memberId, o.total]));

  // Ödeme yapan borcunu kapatır (bakiyesi artar), ödemeyi alan alacağını tahsil eder (bakiyesi azalır)
  const settledMap = new Map();
  for (const { fromId, toId, amount } of settlements) {
    settledMap.set(fromId, (settledMap.get(fromId) || 0) + amount);
    settledMap.set(toId, (settledMap.get(toId) || 0) - amount);
  }

  // paid/owed sadece harcamaları gösterir; balance ödemeleri de içerir
  return members.map((m) => {
    const totalPaid = paidMap.get(m.id) || 0;
    const totalOwed = owedMap.get(m.id) || 0;
    const settled = settledMap.get(m.id) || 0;
    return {
      memberId: m.id,
      name: m.name,
      paid: round2(totalPaid),
      owed: round2(totalOwed),
      balance: round2(totalPaid - totalOwed + settled),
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

  // A'nın B'ye ödemesi, ikili netleştirmede "A, B'nin yerine ödedi" gibi sayılır
  // (B'nin A'ya borcu); böylece A'nın B'ye olan borcundan düşer
  const settlementRows = db.prepare(`
    SELECT from_id AS payerId, to_id AS memberId, amount FROM settlements WHERE group_id = ?
  `).all(groupId);
  rows.push(...settlementRows);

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

  const result = cancelCycles(debts).filter((d) => d.amount > 0.005);
  result.sort((a, b) => b.amount - a.amount);
  return result;
}

// A→B→C→A gibi borç döngülerinde döngüdeki en küçük tutarı tüm kenarlardan düşer.
// Kimsenin net bakiyesi değişmez; ödemelerden sonra kalan "hayalet" borçlar temizlenir.
function cancelCycles(debts) {
  const edges = debts.map((d) => ({ ...d }));

  function findCycle() {
    const out = new Map();
    for (const e of edges) {
      if (e.amount <= 0.005) continue;
      if (!out.has(e.fromId)) out.set(e.fromId, []);
      out.get(e.fromId).push(e);
    }
    const state = new Map(); // 1: ziyaret ediliyor, 2: bitti
    const path = [];
    function dfs(node) {
      state.set(node, 1);
      for (const e of out.get(node) || []) {
        if (state.get(e.toId) === 1) {
          const start = path.findIndex((p) => p.fromId === e.toId);
          return [...path.slice(start === -1 ? path.length : start), e];
        }
        if (!state.has(e.toId)) {
          path.push(e);
          const c = dfs(e.toId);
          if (c) return c;
          path.pop();
        }
      }
      state.set(node, 2);
      return null;
    }
    for (const node of out.keys()) {
      if (!state.has(node)) {
        const c = dfs(node);
        if (c) return c;
      }
    }
    return null;
  }

  let cycle;
  while ((cycle = findCycle())) {
    const min = Math.min(...cycle.map((e) => e.amount));
    for (const e of cycle) e.amount = round2(e.amount - min);
  }
  return edges;
}

function getGroupSummary(groupId) {
  const netBalances = computeNetBalances(groupId);
  const transactions = simplifyDebts(netBalances);
  const detailedDebts = computePairwiseDebts(groupId);
  return { balances: netBalances, transactions, detailedDebts };
}

module.exports = { computeNetBalances, simplifyDebts, computePairwiseDebts, getGroupSummary, round2 };
