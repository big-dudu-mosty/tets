import { BetResult, PrismaClient } from "@prisma/client";
import { Request, Response } from "express";
import { z } from "zod";

import { requireIdempotencyKey } from "../lib/http";
import { cancelBet, placeBet, settleBet } from "../services/betService";

const createBetSchema = z.object({
  userId: z.number().int().positive(),
  gameId: z.string().min(1),
  amount: z.number().int().positive(),
});

const betIdSchema = z.object({
  id: z.coerce.number().int().positive(),
});

const settleSchema = z.object({
  result: z.nativeEnum(BetResult),
});

export class BetsController {
  constructor(private readonly prisma: PrismaClient) {}

  place = async (req: Request, res: Response) => {
    const body = createBetSchema.parse(req.body);
    const idempotencyKey = requireIdempotencyKey(req.headers);

    const result = await placeBet(this.prisma, {
      userId: body.userId,
      gameId: body.gameId,
      amount: body.amount,
      idempotencyKey,
    });

    return res.status(201).json(result);
  };

  settle = async (req: Request, res: Response) => {
    const params = betIdSchema.parse(req.params);
    const body = settleSchema.parse(req.body);

    const result = await settleBet(this.prisma, {
      betId: params.id,
      result: body.result,
    });

    return res.status(200).json(result);
  };

  cancel = async (req: Request, res: Response) => {
    const params = betIdSchema.parse(req.params);

    const result = await cancelBet(this.prisma, {
      betId: params.id,
    });

    return res.status(200).json(result);
  };
}
