
import { MongoClient, Db } from "mongodb";

const dbName = process.env.DB_NAME || "caterpro_db";

let database: Db;

export const connectDB = async (): Promise<Db> => {
  const uri = process.env.MONGODB_URI;

  if (!uri) {
    throw new Error("MONGODB_URI is missing in .env file");
  }

  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 10000 });

  try {
    await client.connect();
    database = client.db(dbName);
    console.log(`MongoDB connected: ${dbName}`);
    return database;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      `MongoDB connection failed: ${message}. Check MONGODB_URI credentials/authSource and Atlas Database Access/IP Access settings.`
    );
  }
};

export const getDB = (): Db => {
  if (!database) {
    throw new Error("Database is not connected yet");
  }

  return database;
};
