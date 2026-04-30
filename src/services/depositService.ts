import { LedgerType, PrismaClient } from "@prisma/client";

import { AppError } from "../lib/errors";
import { appendLedgerEntry } from "./ledgerService";
import { acquireIdempotency } from "./idempotencyService";
import { getUserOrThrow } from "./userService";

export type DepositResponse = {
  userId: number;
  balance: number;
  ledgerEntryId: number;
};

export async function depositFunds(
  prisma: PrismaClient,
  input: {
    userId: number;
    amount: number;
    idempotencyKey: string;
  },
): Promise<DepositResponse> {
  if (!Number.isInteger(input.amount) || input.amount <= 0) {
    throw new AppError(400, "Deposit amount must be a positive integer");
  }

  return prisma.$transaction(async (tx) => {
    const scope = `deposit:user:${input.userId}`;

    const claim = await acquireIdempotency<DepositResponse>(tx, {
      scope,
      key: input.idempotencyKey,
      payload: {
        userId: input.userId,
        amount: input.amount,
      },
    });

    if (claim.replayed) {
      return claim.body;
    }

    const user = await getUserOrThrow(tx, input.userId);

    const ledgerEntry = await appendLedgerEntry(tx, {
      userId: input.userId,
      type: LedgerType.DEPOSIT,
      amount: input.amount,
    });

    const updatedUser = await tx.user.findUniqueOrThrow({
      where: { id: user.id },
    });

    const response: DepositResponse = {
      userId: updatedUser.id,
      balance: updatedUser.balance,
      ledgerEntryId: ledgerEntry.id,
    };

    await claim.release({
      code: 200,
      body: response,
    });

    return response;
  });
}
