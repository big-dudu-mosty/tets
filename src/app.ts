import express from "express";
import { PrismaClient } from "@prisma/client";

import { AdminController } from "./controllers/adminController";
import { BetsController } from "./controllers/betsController";
import { UsersController } from "./controllers/usersController";
import { errorHandler } from "./lib/http";
import { prisma as defaultPrisma } from "./lib/prisma";
import { createAdminRouter } from "./routes/admin";
import { createBetsRouter } from "./routes/bets";
import { createUsersRouter } from "./routes/users";

export function createApp(prisma: PrismaClient = defaultPrisma) {
  const app = express();

  app.use(express.json());

  app.get("/health", (_req, res) => {
    res.status(200).json({ ok: true });
  });

  app.use("/api/users", createUsersRouter(new UsersController(prisma)));
  app.use("/api/bets", createBetsRouter(new BetsController(prisma)));
  app.use("/api/admin", createAdminRouter(new AdminController(prisma)));

  app.use(errorHandler);

  return app;
}
