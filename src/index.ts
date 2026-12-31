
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

const startServer = async () => {
  try {
    // Connect MongoDB first
    await connectDB();

    // Load BetterAuth after database connection
    const { auth } = await import("./lib/auth.js");

    // BetterAuth handler (Express 4)
    // Must be before express.json()
    app.all("/api/auth/*", toNodeHandler(auth));

    // JSON middleware for other API routes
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

    app.listen(PORT, () => {
      console.log(`CaterPro server running on port ${PORT}`);
    });
  } catch (error) {
    console.error("Server startup failed:", error);
    process.exit(1);
  }
};

startServer();
