
import "dotenv/config";

import express from "express";
import cors from "cors";
import { toNodeHandler } from "better-auth/node";

import { connectDB } from "./config/db.js";
import adminRoutes from "./routes/adminRoutes.js";
import packageRoutes from "./routes/packageRoutes.js";
import bookingRoutes from "./routes/bookingRoutes.js";
import paymentRoutes from "./routes/paymentRoutes.js";

const app = express();
const PORT = process.env.PORT || 5000;

app.use(
  cors({
    origin: process.env.CLIENT_URL || "http://localhost:3000",
    credentials: true,
  })
);

const initializeServer = async () => {
  await connectDB();

  const { auth } = await import("./lib/auth.js");

  // BetterAuth must be registered before express.json()
  app.all("/api/auth/*", toNodeHandler(auth));

  app.use(express.json());

  app.use("/api/admin", adminRoutes);
  app.use("/api/packages", packageRoutes);
  app.use("/api/payments", paymentRoutes);
  app.use("/api/bookings", bookingRoutes);

  app.get("/", (_req, res) => {
    res.status(200).json({
      success: true,
      message: "CaterPro API is running!",
    });
  });

  app.get("/api/health", (_req, res) => {
    res.status(200).json({
      success: true,
      message: "CaterPro server is healthy",
    });
  });
};

const serverReady = initializeServer();

// Wait for database and routes before handling requests
app.use(async (_req, res, next) => {
  try {
    await serverReady;
    next();
  } catch (error) {
    console.error("Server initialization failed:", error);

    res.status(500).json({
      success: false,
      message: "Server initialization failed",
    });
  }
});

// Run locally; Vercel handles requests itself
if (!process.env.VERCEL) {
  serverReady
    .then(() => {
      app.listen(PORT, () => {
        console.log(`CaterPro server running on port ${PORT}`);
      });
    })
    .catch((error) => {
      console.error("Server startup failed:", error);
      process.exit(1);
    });
}

export default app;
