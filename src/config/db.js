import mongoose from 'mongoose';

/**
 * Connects to MongoDB Atlas using MONGO_URI from the environment.
 * Throws a clear error if MONGO_URI is missing or connection fails.
 */
export async function connectDB() {
  const mongoUri = process.env.MONGO_URI?.trim();

  if (!mongoUri) {
    throw new Error(
      'MONGO_URI is not set. Please copy .env.example to .env and configure your MongoDB Atlas connection string.'
    );
  }

  mongoose.set('strictQuery', true);

  await mongoose.connect(mongoUri, {
    serverSelectionTimeoutMS: 10000,
  });

  const dbName = mongoose.connection.name || '(default)';
  console.log(`[MongoDB] Connected successfully to database: ${dbName}`);
}

export function isDBConnected() {
  return mongoose.connection.readyState === 1;
}
