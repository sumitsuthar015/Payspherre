const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
};

export const firebaseConfigured = Object.values(firebaseConfig).every(Boolean);
let sdkPromise;
let phoneVerifier;

async function getFirebaseAuth() {
  if (!firebaseConfigured) throw new Error('Firebase Phone Auth is not configured');
  if (!sdkPromise) sdkPromise = Promise.all([
    import(/* @vite-ignore */ 'https://www.gstatic.com/firebasejs/11.0.0/firebase-app.js'),
    import(/* @vite-ignore */ 'https://www.gstatic.com/firebasejs/11.0.0/firebase-auth.js'),
  ]).then(([appSdk, authSdk]) => {
    const app = appSdk.getApps()[0] || appSdk.initializeApp(firebaseConfig);
    return { auth: authSdk.getAuth(app), ...authSdk };
  });
  return sdkPromise;
}

export async function sendPhoneCode(mobile) {
  const { auth, RecaptchaVerifier, signInWithPhoneNumber } = await getFirebaseAuth();
  if (!phoneVerifier) phoneVerifier = new RecaptchaVerifier(auth, 'recaptcha-container', { size: 'invisible' });
  try {
    return await signInWithPhoneNumber(auth, `+91${mobile}`, phoneVerifier);
  } catch (error) {
    clearPhoneVerifier();
    throw error;
  }
}

export async function confirmPhoneCode(confirmation, code) {
  const credential = await confirmation.confirm(code);
  clearPhoneVerifier();
  return credential.user.getIdToken();
}

export function clearPhoneVerifier() {
  const verifier = phoneVerifier;
  phoneVerifier = null;
  try { verifier?.clear(); } catch { /* The widget may already have been removed with the login form. */ }
}
