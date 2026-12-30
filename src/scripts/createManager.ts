import "dotenv/config";
import { connectDB, getDB } from "../config/db.js";

const createManager = async () => {
  try {
    const name = process.env.MANAGER_NAME;
    const email = process.env.MANAGER_EMAIL?.toLowerCase();
    const password = process.env.MANAGER_PASSWORD;

    if (!name || !email || !password) {
      throw new Error("Manager environment variables are missing");
    }

    await connectDB();

    const { auth } = await import("../lib/auth.js");

    const existingUser = await getDB()
      .collection("user")
      .findOne({ email });

    if (existingUser) {
      throw new Error("This email already exists");
    }

    await auth.api.signUpEmail({
      body: { name, email, password },
    });

    const result = await getDB()
      .collection("user")
      .updateOne(
        { email },
        { $set: { role: "manager" } }
      );

    if (result.modifiedCount !== 1) {
      throw new Error("Could not assign manager role");
    }

    console.log("Manager account created successfully!");
    console.log(`Manager email: ${email}`);
  } catch (error) {
    console.error("Manager creation failed:", error);
    process.exitCode = 1;
  }
};

createManager();