import { BetResult, BetStatus, LedgerType, PrismaClient } from "@prisma/client";

import { AppError } from "../lib/errors";
import { appendLedgerEntry } from "./ledgerService";
import { acquireIdempotency } from "./idempotencyService";
import { getUserOrThrow } from "./userService";

const WIN_MULTIPLIER = 2;

export type BetResponse = {
  betId: number;
  userId: number;
  status: BetStatus;
  balance: number;
};

export async function placeBet(
  prisma: PrismaClient,
  input: {
    userId: number;
    gameId: string;
    amount: number;
    idempotencyKey: string;
  },
): Promise<BetResponse> {
  if (!Number.isInteger(input.amount) || input.amount <= 0) {
    throw new AppError(400, "Bet amount must be a positive integer");
  }

  if (!input.gameId.trim()) {
    throw new AppError(400, "gameId is required");
  }

  return prisma.$transaction(async (tx) => {
    const claim = await acquireIdempotency<BetResponse>(tx, {
      scope: "bet",
      key: input.idempotencyKey,
      payload: {
        userId: input.userId,
        gameId: input.gameId,
        amount: input.amount,
      },
    });

    if (claim.replayed) {
      return claim.body;
    }

    const user = await getUserOrThrow(tx, input.userId);

    if (user.balance < input.amount) {
      throw new AppError(409, "Insufficient balance");
    }

    const bet = await tx.bet.create({
      data: {
        userId: input.userId,
        gameId: input.gameId,
        amount: input.amount,
        status: BetStatus.PLACED,
      },
    });

    await appendLedgerEntry(tx, {
      userId: input.userId,
      betId: bet.id,
      type: LedgerType.BET_DEBIT,
      amount: -input.amount,
    });

    const updatedUser = await tx.user.findUniqueOrThrow({
      where: { id: input.userId },
    });

    const response: BetResponse = {
      betId: bet.id,
      userId: input.userId,
      status: bet.status,
      balance: updatedUser.balance,
    };

    await claim.release({
      code: 201,
      body: response,
    });

    return response;
  });
}

export async function settleBet(
  prisma: PrismaClient,
  input: {
    betId: number;
    result: BetResult;
  },
) {
  return prisma.$transaction(async (tx) => {
    const bet = await tx.bet.findUnique({
      where: { id: input.betId },
      include: { user: true },
    });

    if (!bet) {
      throw new AppError(404, `Bet ${input.betId} not found`);
    }

    if (bet.status !== BetStatus.PLACED) {
      throw new AppError(409, `Bet ${bet.id} is already ${bet.status}`);
    }

    if (input.result === BetResult.WIN) {
      await appendLedgerEntry(tx, {
        userId: bet.userId,
        betId: bet.id,
        type: LedgerType.BET_CREDIT,
        amount: bet.amount * WIN_MULTIPLIER,
      });
    }

    const updatedBet = await tx.bet.update({
      where: { id: bet.id },
      data: {
        status: BetStatus.SETTLED,
        settledResult: input.result,
      },
    });

    const user = await tx.user.findUniqueOrThrow({
      where: { id: bet.userId },
    });

    return {
      betId: updatedBet.id,
      status: updatedBet.status,
      result: updatedBet.settledResult,
      balance: user.balance,
    };
  });
}

export async function cancelBet(
  prisma: PrismaClient,
  input: {
    betId: number;
  },
) {
  return prisma.$transaction(async (tx) => {
    const bet = await tx.bet.findUnique({
      where: { id: input.betId },
    });

    if (!bet) {
      throw new AppError(404, `Bet ${input.betId} not found`);
    }

    if (bet.status !== BetStatus.PLACED) {
      throw new AppError(409, `Bet ${bet.id} is already ${bet.status}`);
    }

    await appendLedgerEntry(tx, {
      userId: bet.userId,
      betId: bet.id,
      type: LedgerType.BET_REFUND,
      amount: bet.amount,
    });

    const updatedBet = await tx.bet.update({
      where: { id: bet.id },
      data: {
        status: BetStatus.CANCELLED,
      },
    });

    const user = await tx.user.findUniqueOrThrow({
      where: { id: bet.userId },
    });

    return {
      betId: updatedBet.id,
      status: updatedBet.status,
      balance: user.balance,
    };
  });
}
