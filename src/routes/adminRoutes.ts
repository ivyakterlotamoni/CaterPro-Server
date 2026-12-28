import { Router } from "express";
import {
  verifyToken,
  adminOnly,
} from "../middleware/authMiddleware.js";

const router = Router();

// Admin-only test route
router.get("/dashboard", verifyToken, adminOnly, (_req, res) => {
  res.status(200).json({
    success: true,
    message: "Welcome to CaterPro Admin Dashboard!",
  });
});

export default router;