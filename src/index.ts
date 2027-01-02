import "dotenv/config";

import cors from "cors";
import express from "express";
import { toNodeHandler } from "better-auth/node";

import { connectDB } from "./config/db.js";
import adminRoutes from "./routes/adminRoutes.js";
import assistantRoutes from "./routes/assistantRoutes.js";
import bookingRoutes from "./routes/bookingRoutes.js";
import packageRoutes from "./routes/packageRoutes.js";
import paymentRoutes from "./routes/paymentRoutes.js";

const app = express();
const PORT = process.env.PORT || 5000;

const normalizeOrigin = (value: string) => value.trim().replace(/\/+$/, "");

const configuredOrigins = (
  process.env.CLIENT_URL || "https://cater-pro-client-kappa.vercel.app"
)
  .split(",")
  .map(normalizeOrigin)
  .filter(Boolean);

const corsOptions: cors.CorsOptions = {
  origin: (origin, callback) => {
    // Allow non-browser clients (no Origin header) and same-origin/server-to-server requests.
    if (!origin) {
      callback(null, true);
      return;
    }

    const normalized = normalizeOrigin(origin);
    const isAllowed = configuredOrigins.includes(normalized);

    if (isAllowed) {
      callback(null, true);
      return;
    }

    // In non-production environments, allow localhost origins for convenience.
    if (
      process.env.NODE_ENV !== "production" &&
      /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(normalized)
    ) {
      callback(null, true);
      return;
    }

    callback(null, false);
  },
  credentials: true,
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization"],
  optionsSuccessStatus: 204,
};

// CORS must run before auth handlers and all API routes (including preflight).
app.use(cors(corsOptions));
app.options("*", cors(corsOptions));

// Health check - does not wait for MongoDB
app.get("/api/health", (_req, res) => {
  res.status(200).json({
    success: true,
    message: "CaterPro server is healthy",
  });
});

let serverReady: Promise<void> | null = null;
let routesMounted = false;

const initializeServer = async () => {
  if (!serverReady) {
    serverReady = (async () => {
      await connectDB();

      if (!routesMounted) {
        const { auth } = await import("./lib/auth.js");

        // Better Auth handler must be mounted before express.json().
        app.all("/api/auth/*", toNodeHandler(auth));

        app.use(express.json());

        app.use("/api/admin", adminRoutes);
        app.use("/api/packages", packageRoutes);
        app.use("/api/payments", paymentRoutes);
        app.use("/api/bookings", bookingRoutes);
        app.use("/api/assistant", assistantRoutes);

        app.get("/", (_req, res) => {
          res.status(200).json({
            success: true,
            message: "CaterPro API is running!",
          });
        });

        routesMounted = true;
      }
    })().catch((error) => {
      // Allow a retry on the next request after a transient startup failure.
      serverReady = null;
      throw error;
    });
  }

  return serverReady;
};

const ensureServerReady = initializeServer();

app.use(async (_req, res, next) => {
  try {
    await ensureServerReady;
    next();
  } catch (error) {
    console.error("Server initialization failed:", error);

    // Retry initialization on subsequent requests.
    try {
      await initializeServer();
      next();
      return;
    } catch (retryError) {
      console.error("Server retry initialization failed:", retryError);
      res.status(500).json({
        success: false,
        message: "Server initialization failed",
      });
    }
  }
});

if (!process.env.VERCEL) {
  initializeServer()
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
