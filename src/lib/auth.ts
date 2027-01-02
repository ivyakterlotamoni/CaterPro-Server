import { betterAuth } from "better-auth";
import { mongodbAdapter } from "@better-auth/mongo-adapter";
import { jwt } from "better-auth/plugins";
import { getDB } from "../config/db.js";

const normalizeOrigin = (value: string) =>
  value
    .trim()
    .replace(/^["']|["']$/g, "")
    .replace(/\/+$/, "");

const baseURL = process.env.BETTER_AUTH_URL
  ? normalizeOrigin(process.env.BETTER_AUTH_URL)
  : undefined;
const secret = process.env.BETTER_AUTH_SECRET;

if (!baseURL) {
  throw new Error("BETTER_AUTH_URL is missing in environment variables");
}

if (!secret) {
  throw new Error("BETTER_AUTH_SECRET is missing in environment variables");
}

const trustedOrigins = (
  process.env.CLIENT_URL ||
  (process.env.NODE_ENV === "production"
    ? "https://cater-pro-client-kappa.vercel.app"
    : "http://localhost:3000")
)
  .split(",")
  .map(normalizeOrigin)
  .filter(Boolean);

const useSecureCookies =
  baseURL.startsWith("https://") || process.env.NODE_ENV === "production";

export const auth = betterAuth({
  appName: "CaterPro",

  baseURL,
  secret,

  database: mongodbAdapter(getDB()),

  trustedOrigins,

  advanced: {
    defaultCookieAttributes: {
      sameSite: useSecureCookies ? "none" : "lax",
      secure: useSecureCookies,
    },
  },

  emailAndPassword: {
    enabled: true,
    minPasswordLength: 8,
  },

  user: {
    additionalFields: {
      role: {
        type: "string",
        required: true,
        defaultValue: "customer",
        input: false,
      },
    },
  },

  plugins: [
    jwt({
      jwt: {
        definePayload: ({ user }) => ({
          sub: user.id,
          email: user.email,
          role: user.role,
        }),
      },
    }),
  ],
});
