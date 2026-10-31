import { Router } from "express";
import { asyncHandler } from "../middleware/errorHandler";
import {
  listGatePasses,
  getGatePass,
  createGatePass,
  updateGatePass,
  deleteGatePass,
  recordGatePassReturn,
  getGatePassSummary,
  getNextPassNumber,
} from "../controllers/gatePassController";

const router = Router();

// Meta routes come before "/:id" so they are not swallowed by it.
router.get("/meta/summary", asyncHandler(getGatePassSummary));
router.get("/meta/next-number", asyncHandler(getNextPassNumber));

router.get("/", asyncHandler(listGatePasses));
router.post("/", asyncHandler(createGatePass));

router.get("/:id", asyncHandler(getGatePass));
router.put("/:id", asyncHandler(updateGatePass));
router.delete("/:id", asyncHandler(deleteGatePass));

router.post("/:id/return", asyncHandler(recordGatePassReturn));

export default router;
