import mongoose from 'mongoose';

const documentSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
    },
    filename: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    filePath: {
      type: String,
      required: true,
      trim: true,
    },
    totalPages: {
      type: Number,
      required: true,
      min: 1,
    },
    status: {
      type: String,
      enum: ['processing', 'ready', 'failed'],
      default: 'processing',
      index: true,
    },
    errorMessage: {
      type: String,
      default: null,
    },
    uploadedAt: {
      type: Date,
      default: Date.now,
    },
  },
  {
    collection: 'documents',
    versionKey: false,
  }
);

export const Document = mongoose.model('Document', documentSchema);
