import { Router } from "express";

import { BetsController } from "../controllers/betsController";
import { asyncHandler } from "../lib/http";

export function createBetsRouter(controller: BetsController) {
  const router = Router();

  router.post("/", asyncHandler(controller.place));
  router.post("/:id/settle", asyncHandler(controller.settle));
  router.post("/:id/cancel", asyncHandler(controller.cancel));

  return router;
}
