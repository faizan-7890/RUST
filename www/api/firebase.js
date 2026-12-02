import { initializeApp } from "firebase/app";
import {
  connectAuthEmulator,
  createUserWithEmailAndPassword,
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
} from "firebase/auth";
import {
  connectStorageEmulator,
  getBytes,
  getDownloadURL,
  getStorage,
  ref,
  uploadBytes,
} from "firebase/storage";
import { StudioApiClient } from "./client.js";

function readViteEnv() {
  try {
    return import.meta?.env || {};
  } catch {
    return {};
  }
}

const env = readViteEnv();

const firebaseConfig = {
  apiKey: env.VITE_FIREBASE_API_KEY || "",
  authDomain: env.VITE_FIREBASE_AUTH_DOMAIN || "",
  projectId: env.VITE_FIREBASE_PROJECT_ID || "",
  storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET || "",
  appId: env.VITE_FIREBASE_APP_ID || "",
};

const isConfigured = Boolean(
  firebaseConfig.apiKey &&
    firebaseConfig.projectId &&
    firebaseConfig.appId &&
    !firebaseConfig.projectId.includes("your-firebase-project-id")
);

const useEmulators = env.VITE_USE_FIREBASE_EMULATORS === "true";

let app = null;
let auth = null;
let storage = null;

if (isConfigured) {
  app = initializeApp(firebaseConfig);
  auth = getAuth(app);
  storage = getStorage(app);

  if (useEmulators) {
    connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
    connectStorageEmulator(storage, "127.0.0.1", 9199);
  }
}

export const apiClient = new StudioApiClient({
  getToken: async () => (auth?.currentUser ? auth.currentUser.getIdToken() : null),
});

export function getFirebaseStatus() {
  return {
    configured: isConfigured,
    emulators: useEmulators,
    user: auth?.currentUser || null,
  };
}

export function onAuthChanged(callback) {
  if (!auth) {
    callback(null);
    return () => {};
  }
  return onAuthStateChanged(auth, callback);
}

export async function signInWithGoogle() {
  if (!auth) throw new Error("Firebase is not configured. Add VITE_FIREBASE_* keys to www/.env.local.");
  const provider = new GoogleAuthProvider();
  return signInWithPopup(auth, provider);
}

export async function signInWithEmail(email, password) {
  if (!auth) throw new Error("Firebase is not configured. Add VITE_FIREBASE_* keys to www/.env.local.");
  return signInWithEmailAndPassword(auth, email, password);
}

export async function signUpWithEmail(email, password) {
  if (!auth) throw new Error("Firebase is not configured. Add VITE_FIREBASE_* keys to www/.env.local.");
  return createUserWithEmailAndPassword(auth, email, password);
}

export async function signOutUser() {
  if (!auth) return;
  return signOut(auth);
}

/**
 * Uploads binary project bytes (source image or mask) to Firebase Cloud Storage
 * under users/{uid}/projects/{projectId}/{fileName}.
 */
export async function uploadProjectAsset(projectId, fileName, data, contentType) {
  if (!storage || !auth?.currentUser) {
    throw new Error("Sign in to Firebase before uploading cloud project assets.");
  }
  const path = `users/${auth.currentUser.uid}/projects/${projectId}/${fileName}`;
  const storageRef = ref(storage, path);
  await uploadBytes(storageRef, data, { contentType });
  return path;
}

/**
 * Uploads a custom .cube 3D LUT file to Firebase Cloud Storage
 * under users/{uid}/luts/{fileName}.
 */
export async function uploadLutAsset(fileName, textContent) {
  if (!storage || !auth?.currentUser) {
    throw new Error("Sign in to Firebase before uploading LUT files.");
  }
  const safeName = fileName.endsWith(".cube") ? fileName : `${fileName}.cube`;
  const path = `users/${auth.currentUser.uid}/luts/${Date.now()}-${safeName}`;
  const storageRef = ref(storage, path);
  const bytes = new TextEncoder().encode(textContent);
  await uploadBytes(storageRef, bytes, { contentType: "text/plain" });
  return { path, fileBytes: bytes.byteLength };
}

/**
 * Downloads a stored image/mask asset as a Blob or download URL from Firebase Storage.
 */
export async function fetchStorageBlob(storagePath) {
  if (!storage) {
    throw new Error("Firebase Storage is not configured.");
  }
  const storageRef = ref(storage, storagePath);
  const bytes = await getBytes(storageRef);
  return new Blob([bytes]);
}

export async function getStorageAssetUrl(storagePath) {
  if (!storage) {
    throw new Error("Firebase Storage is not configured.");
  }
  return getDownloadURL(ref(storage, storagePath));
}
