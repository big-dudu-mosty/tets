import { Prisma } from "@prisma/client";

import { AppError } from "../lib/errors";

type UserReader = Prisma.TransactionClient;

export async function getUserOrThrow(db: UserReader, userId: number) {
  const user = await db.user.findUnique({
    where: { id: userId },
  });

  if (!user) {
    throw new AppError(404, `User ${userId} not found`);
  }

  return user;
}
