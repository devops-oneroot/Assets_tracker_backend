import { Router } from "express";
import { asyncHandler } from "../middleware/errorHandler";
import {
  listStoreItems,
  getStoreItem,
  createStoreItem,
  updateStoreItem,
  deleteStoreItem,
  addStockMovement,
  listStockMovements,
  getStoreSummary,
  getStoreOptions,
  getNextItemCode,
} from "../controllers/storeController";

const router = Router();

// Meta routes come before "/items/:id" so they are not swallowed by it.
router.get("/meta/summary", asyncHandler(getStoreSummary));
router.get("/meta/options", asyncHandler(getStoreOptions));
router.get("/meta/next-code", asyncHandler(getNextItemCode));
router.get("/movements", asyncHandler(listStockMovements));

router.get("/items", asyncHandler(listStoreItems));
router.post("/items", asyncHandler(createStoreItem));

router.get("/items/:id", asyncHandler(getStoreItem));
router.put("/items/:id", asyncHandler(updateStoreItem));
router.delete("/items/:id", asyncHandler(deleteStoreItem));

router.post("/items/:id/movements", asyncHandler(addStockMovement));

export default router;
