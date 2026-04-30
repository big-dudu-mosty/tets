import { Router } from "express";

import { UsersController } from "../controllers/usersController";
import { asyncHandler } from "../lib/http";

export function createUsersRouter(controller: UsersController) {
  const router = Router();

  router.post("/:id/deposit", asyncHandler(controller.deposit));

  return router;
}
