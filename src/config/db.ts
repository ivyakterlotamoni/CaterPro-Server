import { Db, MongoClient } from "mongodb";

const dbName = process.env.DB_NAME || "caterpro_db";

declare global {
  // eslint-disable-next-line no-var
  var __caterproMongoClientPromise: Promise<MongoClient> | undefined;
  // eslint-disable-next-line no-var
  var __caterproDb: Db | undefined;
}

let database: Db | undefined = globalThis.__caterproDb;

export const connectDB = async (): Promise<Db> => {
  if (database) return database;

  const uri = process.env.MONGODB_URI;
  if (!uri) {
    throw new Error("MONGODB_URI is missing in environment variables");
  }

  try {
    if (!globalThis.__caterproMongoClientPromise) {
      const client = new MongoClient(uri, {
        serverSelectionTimeoutMS: 10000,
      });
      globalThis.__caterproMongoClientPromise = client.connect();
    }

    const client = await globalThis.__caterproMongoClientPromise;
    database = client.db(dbName);

    globalThis.__caterproDb = database;

    if (process.env.NODE_ENV !== "production") {
      console.log(`MongoDB connected: ${dbName}`);
    }

    return database;
  } catch (error) {
    // Allow retries on the next request if the initial connect fails.
    globalThis.__caterproMongoClientPromise = undefined;
    globalThis.__caterproDb = undefined;
    database = undefined;

    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      `MongoDB connection failed: ${message}. Check MONGODB_URI credentials/authSource and Atlas Database Access/IP Access settings.`
    );
  }
};

export const getDB = (): Db => {
  const db = database ?? globalThis.__caterproDb;
  if (!db) {
    throw new Error("Database is not connected yet");
  }
  return db;
};
