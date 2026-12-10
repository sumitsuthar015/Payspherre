import { applicationDefault, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

export function firebaseAuth() {
  if (!process.env.FIREBASE_PROJECT_ID && !process.env.GOOGLE_APPLICATION_CREDENTIALS) {
    const error = new Error('Firebase Admin credentials are not configured');
    error.status = 503;
    throw error;
  }
  if (process.env.GOOGLE_APPLICATION_CREDENTIALS && !existsSync(resolve(process.env.GOOGLE_APPLICATION_CREDENTIALS))) {
    const error = new Error('Firebase Admin service-account file was not found. Check GOOGLE_APPLICATION_CREDENTIALS.');
    error.status = 503;
    throw error;
  }
  const app = getApps()[0] || initializeApp({
    credential: applicationDefault(),
    ...(process.env.FIREBASE_PROJECT_ID && { projectId: process.env.FIREBASE_PROJECT_ID }),
  });
  return getAuth(app);
}
