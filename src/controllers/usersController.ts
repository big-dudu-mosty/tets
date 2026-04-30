import { PrismaClient } from "@prisma/client";
import { Request, Response } from "express";
import { z } from "zod";

import { requireIdempotencyKey } from "../lib/http";
import { depositFunds } from "../services/depositService";

const paramsSchema = z.object({
  id: z.coerce.number().int().positive(),
});

const bodySchema = z.object({
  amount: z.number().int().positive(),
});

export class UsersController {
  constructor(private readonly prisma: PrismaClient) {}

  deposit = async (req: Request, res: Response) => {
    const params = paramsSchema.parse(req.params);
    const body = bodySchema.parse(req.body);
    const idempotencyKey = requireIdempotencyKey(req.headers);

    const result = await depositFunds(this.prisma, {
      userId: params.id,
      amount: body.amount,
      idempotencyKey,
    });

    return res.status(200).json(result);
  };
}
