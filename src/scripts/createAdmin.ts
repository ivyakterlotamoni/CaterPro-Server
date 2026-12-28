
import dotenv from "dotenv";

dotenv.config();

import { connectDB, getDB } from "../config/db.js";

const createAdmin = async () => {
  try {
    const name = process.env.ADMIN_NAME;
    const email = process.env.ADMIN_EMAIL?.toLowerCase();
    const password = process.env.ADMIN_PASSWORD;

    if (!name || !email || !password) {
      throw new Error("Admin environment variables are missing");
    }

    await connectDB();

    const { auth } = await import("../lib/auth.js");

    const existingUser = await getDB()
      .collection("user")
      .findOne({ email });

    if (existingUser) {
      throw new Error(
        "This email already exists. Use a new email for Admin setup."
      );
    }

    await auth.api.signUpEmail({
      body: {
        name,
        email,
        password,
      },
    });

    const result = await getDB()
      .collection("user")
      .updateOne(
        { email },
        { $set: { role: "admin" } }
      );

    if (result.modifiedCount !== 1) {
      throw new Error("Could not assign admin role");
    }

    console.log("Admin account created successfully!");
    console.log(`Admin email: ${email}`);
  } catch (error) {
    console.error("Admin creation failed:", error);
    process.exitCode = 1;
  }
};

createAdmin();
