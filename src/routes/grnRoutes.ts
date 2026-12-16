import { Router } from "express";
import { asyncHandler } from "../middleware/errorHandler";
import { grnUpload } from "../middleware/upload";
import {
  listGrns,
  exportGrns,
  listOpenPos,
  getPoReceipts,
  getNextGrnNumber,
  getGrn,
  createGrn,
  updateGrn,
  addGrnAttachments,
  deleteGrn,
  getGrnPdf,
} from "../controllers/grnController";

const router = Router();

// Export and meta routes come before "/:id" so they are not swallowed by it.
router.get("/export", asyncHandler(exportGrns));
router.get("/meta/open-pos", asyncHandler(listOpenPos));
router.get("/meta/po/:id", asyncHandler(getPoReceipts));
router.get("/meta/next-number", asyncHandler(getNextGrnNumber));

router.get("/", asyncHandler(listGrns));
router.post("/", grnUpload, asyncHandler(createGrn));

router.get("/:id", asyncHandler(getGrn));
router.put("/:id", grnUpload, asyncHandler(updateGrn));
router.delete("/:id", asyncHandler(deleteGrn));
router.post("/:id/attachments", grnUpload, asyncHandler(addGrnAttachments));
router.get("/:id/pdf", asyncHandler(getGrnPdf));

export default router;
