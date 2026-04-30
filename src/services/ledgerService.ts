import { LedgerEntry, LedgerType, Prisma, PrismaClient } from "@prisma/client";

export async function appendLedgerEntry(
  tx: Prisma.TransactionClient | PrismaClient,
  input: {
    userId: number;
    betId?: number;
    type: LedgerType;
    amount: number;
  },
): Promise<LedgerEntry> {
  const entry = await tx.ledgerEntry.create({
    data: {
      userId: input.userId,
      betId: input.betId,
      type: input.type,
      amount: input.amount,
    },
  });

  await tx.user.update({
    where: { id: input.userId },
    data: {
      balance: {
        increment: input.amount,
      },
    },
  });

  return entry;
}

export async function computeLedgerBalance(
  tx: Prisma.TransactionClient | PrismaClient,
  userId: number,
) {
  const aggregate = await tx.ledgerEntry.aggregate({
    where: { userId },
    _sum: {
      amount: true,
    },
  });

  return aggregate._sum.amount ?? 0;
}
