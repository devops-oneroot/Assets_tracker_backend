import { Router } from "express";
import { asyncHandler } from "../middleware/errorHandler";
import { indentUpload, pdfExtractUpload } from "../middleware/upload";
import {
  listIndents,
  exportIndents,
  getIndentOptions,
  getNextIndentNumber,
  extractIndent,
  getIndent,
  createIndent,
  updateIndent,
  setIndentStatus,
  deleteIndent,
  getIndentPdf,
} from "../controllers/indentController";

const router = Router();

// Export and meta routes come before "/:id" so they are not swallowed by it.
router.get("/export", asyncHandler(exportIndents));
router.get("/meta/options", asyncHandler(getIndentOptions));
router.get("/meta/next-number", asyncHandler(getNextIndentNumber));
router.post("/meta/extract", pdfExtractUpload, asyncHandler(extractIndent));

router.get("/", asyncHandler(listIndents));
router.post("/", indentUpload, asyncHandler(createIndent));

router.get("/:id", asyncHandler(getIndent));
router.put("/:id", indentUpload, asyncHandler(updateIndent));
router.patch("/:id/status", asyncHandler(setIndentStatus));
router.delete("/:id", asyncHandler(deleteIndent));
router.get("/:id/pdf", asyncHandler(getIndentPdf));

export default router;
