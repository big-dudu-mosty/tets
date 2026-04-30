import { BetResult, BetStatus, LedgerType, PrismaClient } from "@prisma/client";

import { AppError } from "../lib/errors";
import { computeLedgerBalance } from "./ledgerService";

export async function reconcileUser(prisma: PrismaClient, userId: number) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
  });

  if (!user) {
    throw new AppError(404, `User ${userId} not found`);
  }

  const [computedBalance, bets, ledger] = await Promise.all([
    computeLedgerBalance(prisma, userId),
    prisma.bet.findMany({
      where: { userId },
      include: {
        ledger: true,
      },
    }),
    prisma.ledgerEntry.findMany({
      where: { userId },
      orderBy: { createdAt: "asc" },
    }),
  ]);

  const statusCounts = {
    placed: bets.filter((bet) => bet.status === BetStatus.PLACED).length,
    settled: bets.filter((bet) => bet.status === BetStatus.SETTLED).length,
    cancelled: bets.filter((bet) => bet.status === BetStatus.CANCELLED).length,
  };

  const anomalies = bets.flatMap((bet) => {
    const betDebitCount = bet.ledger.filter(
      (entry) => entry.type === LedgerType.BET_DEBIT && entry.amount === -bet.amount,
    ).length;
    const refundCount = bet.ledger.filter(
      (entry) => entry.type === LedgerType.BET_REFUND && entry.amount === bet.amount,
    ).length;
    const winCreditCount = bet.ledger.filter(
      (entry) =>
        entry.type === LedgerType.BET_CREDIT && entry.amount === bet.amount * 2,
    ).length;

    const issues: Array<{ betId: number; type: string; message: string }> = [];

    if (betDebitCount !== 1) {
      issues.push({
        betId: bet.id,
        type: "MISSING_OR_DUPLICATE_DEBIT",
        message: `Expected 1 BET_DEBIT, found ${betDebitCount}`,
      });
    }

    if (bet.status === BetStatus.CANCELLED && refundCount !== 1) {
      issues.push({
        betId: bet.id,
        type: refundCount === 0 ? "MISSING_REFUND" : "DUPLICATE_REFUND",
        message: `Cancelled bet should have exactly 1 refund, found ${refundCount}`,
      });
    }

    if (bet.status === BetStatus.SETTLED && bet.settledResult === BetResult.WIN) {
      if (winCreditCount !== 1) {
        issues.push({
          betId: bet.id,
          type: winCreditCount === 0 ? "MISSING_WIN_CREDIT" : "DUPLICATE_SETTLEMENT",
          message: `Winning bet should have exactly 1 credit, found ${winCreditCount}`,
        });
      }
    }

    if (bet.status === BetStatus.SETTLED && bet.settledResult === BetResult.LOSE) {
      if (winCreditCount !== 0) {
        issues.push({
          betId: bet.id,
          type: "INVALID_LOSE_CREDIT",
          message: `Losing bet should not have credit entries, found ${winCreditCount}`,
        });
      }
    }

    return issues;
  });

  return {
    userId,
    recordedBalance: user.balance,
    computedBalance,
    balanceMatches: user.balance === computedBalance,
    betStatusCounts: statusCounts,
    ledgerEntryCount: ledger.length,
    anomalies,
  };
}
