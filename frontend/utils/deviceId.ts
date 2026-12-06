import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Crypto from 'expo-crypto';

export const DEVICE_ID_STORAGE_KEY = '@emergencysos_device_id';

let cachedDeviceId: string | null = null;
let pendingDeviceIdPromise: Promise<string> | null = null;

/**
 * Generates an RFC-4122 UUID v4 using expo-crypto when available,
 * falling back to WebCrypto / Math.random only if the native module is unavailable.
 */
function generateUuidV4(): string {
  try {
    if (typeof Crypto?.randomUUID === 'function') {
      const uuid = Crypto.randomUUID();
      if (uuid && typeof uuid === 'string') {
        return uuid;
      }
    }
  } catch (err) {
    console.warn('[deviceId] Crypto.randomUUID unavailable, using fallback generator:', err);
  }

  try {
    const webCrypto = (globalThis as { crypto?: { randomUUID?: () => string; getRandomValues?: (arr: Uint8Array) => Uint8Array } }).crypto;
    if (typeof webCrypto?.randomUUID === 'function') {
      return webCrypto.randomUUID();
    }
    if (typeof webCrypto?.getRandomValues === 'function') {
      const bytes = new Uint8Array(16);
      webCrypto.getRandomValues(bytes);
      bytes[6] = (bytes[6] & 0x0f) | 0x40;
      bytes[8] = (bytes[8] & 0x3f) | 0x80;
      const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    }
  } catch {
    // Fall through to pure JS UUID v4 generator
  }

  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

/**
 * Retrieves this installation's permanent unique device_id from AsyncStorage,
 * generating and persisting a fresh UUID v4 on first launch.
 */
export async function getDeviceId(): Promise<string> {
  if (cachedDeviceId) {
    return cachedDeviceId;
  }

  if (pendingDeviceIdPromise) {
    return pendingDeviceIdPromise;
  }

  pendingDeviceIdPromise = (async () => {
    try {
      const existing = await AsyncStorage.getItem(DEVICE_ID_STORAGE_KEY);
      if (existing && existing.trim().length >= 8) {
        const cleanExisting = existing.trim();
        cachedDeviceId = cleanExisting;
        return cleanExisting;
      }
    } catch (readErr) {
      console.warn('[deviceId] Failed reading AsyncStorage device_id:', readErr);
    }

    const freshUuid = generateUuidV4();
    cachedDeviceId = freshUuid;

    try {
      await AsyncStorage.setItem(DEVICE_ID_STORAGE_KEY, freshUuid);
    } catch (writeErr) {
      console.warn('[deviceId] Failed persisting new device_id to AsyncStorage:', writeErr);
    }

    return freshUuid;
  })();

  try {
    return await pendingDeviceIdPromise;
  } finally {
    pendingDeviceIdPromise = null;
  }
}

export function clearCachedDeviceIdForTesting(): void {
  cachedDeviceId = null;
}
