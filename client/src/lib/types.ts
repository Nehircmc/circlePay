export interface Member {
  id: string;
  name: string;
}

export interface ExpenseShare {
  memberId: string;
  amount: number;
}

export interface Expense {
  id: string;
  payerId: string;
  amount: number;
  description: string;
  createdAt: string;
  shares: ExpenseShare[];
}

export interface Balance {
  memberId: string;
  name: string;
  paid: number;
  owed: number;
  balance: number;
}

export interface Transaction {
  fromId: string;
  fromName: string;
  toId: string;
  toName: string;
  amount: number;
}

export interface Group {
  id: string;
  name: string;
  created_at: string;
  members: Member[];
  expenses: Expense[];
  balances: Balance[];
  transactions: Transaction[];
  detailedDebts: Transaction[];
}
