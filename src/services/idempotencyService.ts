import { IdempotencyKey, IdempotencyStatus, Prisma } from "@prisma/client";

import { AppError } from "../lib/errors";
import { hashRequest } from "../lib/hash";

type StoredResponse<T> = {
  code: number;
  body: T;
  replayed: true;
};

type FreshExecution<T> = {
  release: (response: { code: number; body: T }) => Promise<void>;
  replayed: false;
};

type AcquireResult<T> = StoredResponse<T> | FreshExecution<T>;

export async function acquireIdempotency<T>(
  tx: Prisma.TransactionClient,
  input: {
    scope: string;
    key: string;
    payload: unknown;
  },
): Promise<AcquireResult<T>> {
  const requestHash = hashRequest(input.payload);

  try {
    await tx.idempotencyKey.create({
      data: {
        scope: input.scope,
        key: input.key,
        requestHash,
        status: IdempotencyStatus.PENDING,
      },
    });
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      const existing = await tx.idempotencyKey.findUnique({
        where: {
          scope_key: {
            scope: input.scope,
            key: input.key,
          },
        },
      });

      if (!existing) {
        throw new AppError(409, "Idempotent request is still processing");
      }

      return resolveExistingIdempotency<T>(existing, requestHash);
    }

    throw error;
  }

  return {
    replayed: false,
    release: async (response) => {
      await tx.idempotencyKey.update({
        where: {
          scope_key: {
            scope: input.scope,
            key: input.key,
          },
        },
        data: {
          status: IdempotencyStatus.COMPLETED,
          responseCode: response.code,
          responseBody: JSON.stringify(response.body),
        },
      });
    },
  };
}

function resolveExistingIdempotency<T>(
  existing: IdempotencyKey,
  requestHash: string,
): StoredResponse<T> {
  if (existing.requestHash !== requestHash) {
    throw new AppError(409, "Idempotency key conflict: request payload changed");
  }

  if (
    existing.status !== IdempotencyStatus.COMPLETED ||
    existing.responseCode == null ||
    existing.responseBody == null
  ) {
    throw new AppError(409, "Idempotent request is still processing");
  }

  return {
    code: existing.responseCode,
    body: JSON.parse(existing.responseBody) as T,
    replayed: true,
  };
}
