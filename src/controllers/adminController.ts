import { PrismaClient } from "@prisma/client";
import { Request, Response } from "express";
import { z } from "zod";

import { reconcileUser } from "../services/adminService";

const querySchema = z.object({
  userId: z.coerce.number().int().positive(),
});

export class AdminController {
  constructor(private readonly prisma: PrismaClient) {}

  reconcile = async (req: Request, res: Response) => {
    const query = querySchema.parse(req.query);

    const result = await reconcileUser(this.prisma, query.userId);

    return res.status(200).json(result);
  };
}
