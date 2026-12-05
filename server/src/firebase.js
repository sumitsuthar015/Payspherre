import { initializeApp, applicationDefault } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

// Reads the key file named in GOOGLE_APPLICATION_CREDENTIALS
const app = initializeApp({
  credential: applicationDefault(),
  projectId: process.env.FIREBASE_PROJECT_ID,
});
export const firebaseAuth = getAuth(app);
