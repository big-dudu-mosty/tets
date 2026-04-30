import { Router } from "express";

import { AdminController } from "../controllers/adminController";
import { asyncHandler } from "../lib/http";

export function createAdminRouter(controller: AdminController) {
  const router = Router();

  router.get("/reconcile", asyncHandler(controller.reconcile));

  return router;
}
