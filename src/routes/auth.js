import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import express from 'express';
import mongoose from 'mongoose';
import { Chunk } from '../models/Chunk.js';
import { Document } from '../models/Document.js';
import { User } from '../models/User.js';
import { clearAuthCookie, issueAuthCookie, requireAuth } from '../middleware/auth.js';
import { UPLOADS_DIR } from './upload.js';

const router = express.Router();
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function safeUnlinkUploadedFile(filename) {
  if (!filename) return;
  const safeName = path.basename(filename);
  const resolved = path.resolve(UPLOADS_DIR, safeName);
  if (!resolved.startsWith(UPLOADS_DIR + path.sep)) return;
  try {
    await fs.unlink(resolved);
  } catch (err) {
    if (err.code !== 'ENOENT') {
      console.warn(`[Auth] Could not delete file ${safeName}:`, err.message);
    }
  }
}

function serializeUser(user) {
  return {
    id: String(user._id),
    name: user.name,
    email: user.email,
    isGuest: Boolean(user.isGuest),
  };
}

/**
 * POST /api/auth/register
 * Creates a private account with bcrypt password hashing and issues an HttpOnly session cookie.
 */
router.post('/register', async (req, res) => {
  try {
    const name = String(req.body?.name || '').trim();
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');

    if (name.length < 2 || name.length > 80) {
      return res.status(400).json({ error: 'Name must be between 2 and 80 characters.' });
    }
    if (!EMAIL_REGEX.test(email)) {
      return res.status(400).json({ error: 'Please enter a valid email address.' });
    }
    if (password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters long.' });
    }

    const existing = await User.findOne({ email }).lean();
    if (existing) {
      return res.status(409).json({
        error: 'An account with this email already exists. Please use Sign In instead.',
      });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const user = await User.create({
      name,
      email,
      passwordHash,
      isGuest: false,
    });

    issueAuthCookie(req, res, user);
    return res.status(201).json({ user: serializeUser(user) });
  } catch (err) {
    console.error('[Auth] Register error:', err);
    if (err.code === 11000) {
      return res.status(409).json({
        error: 'An account with this email already exists. Please use Sign In instead.',
      });
    }
    return res.status(500).json({ error: 'Failed to create account.' });
  }
});

/**
 * POST /api/auth/login
 * Authenticates an existing user and issues an HttpOnly session cookie.
 */
router.post('/login', async (req, res) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');

    if (!EMAIL_REGEX.test(email) || !password) {
      return res.status(400).json({ error: 'Please enter your email and password.' });
    }

    const user = await User.findOne({ email, isGuest: false });
    if (!user) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    const valid = await bcrypt.compare(password, user.passwordHash);
    if (!valid) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    issueAuthCookie(req, res, user);
    return res.json({ user: serializeUser(user) });
  } catch (err) {
    console.error('[Auth] Login error:', err);
    return res.status(500).json({ error: 'Failed to sign in.' });
  }
});

/**
 * POST /api/auth/guest
 * Creates a unique, isolated anonymous guest workspace so visitors can try the app
 * without ever seeing anyone else's PDFs.
 */
router.post('/guest', async (req, res) => {
  try {
    const suffix = crypto.randomBytes(6).toString('hex');
    const passwordHash = await bcrypt.hash(crypto.randomBytes(16).toString('hex'), 6);
    const user = await User.create({
      name: 'Guest Workspace',
      email: `guest-${suffix}@private.local`,
      passwordHash,
      isGuest: true,
    });

    issueAuthCookie(req, res, user);
    return res.status(201).json({ user: serializeUser(user) });
  } catch (err) {
    console.error('[Auth] Guest session error:', err);
    return res.status(500).json({ error: 'Failed to create private guest workspace.' });
  }
});

/**
 * POST /api/auth/logout
 * Sign out only — clears session cookie while keeping the account and PDFs intact.
 */
router.post('/logout', (req, res) => {
  clearAuthCookie(req, res);
  return res.json({ message: 'Signed out successfully.' });
});

/**
 * DELETE /api/auth/account
 * Log out & permanently delete the user's account, all Documents, Chunks, and PDF files.
 * To use the app again, the user must register a new account.
 */
router.delete('/account', requireAuth, async (req, res) => {
  try {
    const userObjectId = new mongoose.Types.ObjectId(req.user.id);
    const docs = await Document.find({ userId: userObjectId }, { filename: 1 }).lean();

    await Promise.all([
      Chunk.deleteMany({ userId: userObjectId }),
      Document.deleteMany({ userId: userObjectId }),
      ...docs.map((doc) => safeUnlinkUploadedFile(doc.filename)),
    ]);

    await User.deleteOne({ _id: userObjectId });
    clearAuthCookie(req, res);

    return res.json({
      message: 'Account and all uploaded documents permanently deleted.',
      deletedDocuments: docs.length,
    });
  } catch (err) {
    console.error('[Auth] Delete account error:', err);
    return res.status(500).json({ error: 'Failed to permanently delete account.' });
  }
});

/**
 * GET /api/auth/me
 */
router.get('/me', requireAuth, (req, res) => {
  return res.json({ user: req.user });
});

export default router;
