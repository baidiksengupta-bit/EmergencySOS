import Constants from 'expo-constants';
import type * as LocationTypes from 'expo-location';
import type * as SmsTypes from 'expo-sms';
import { requireOptionalNativeModule } from 'expo-modules-core';
import { Alert, Linking, PermissionsAndroid, Platform } from 'react-native';
import { apiService, LiveSessionResponse } from '../services/api';
import { EmergencyContact } from '../types';

export interface EmergencyCoordinates {
  latitude: number;
  longitude: number;
  accuracy?: number | null;
}

export interface TriggerEmergencyOptions {
  userId?: number;
  userName?: string;
  fallbackCoords?: EmergencyCoordinates | null;
}

export interface EmergencyDispatchResult {
  coords: EmergencyCoordinates | null;
  liveSession: LiveSessionResponse | null;
  smsMethod: 'silent_native' | 'expo_sms' | 'linking_fallback' | 'none';
  recipientCount: number;
}

export type OnLogSosCallback = (
  coords: EmergencyCoordinates | null,
  liveSession: LiveSessionResponse | null
) => Promise<void> | void;

const GPS_LOCK_TIMEOUT_MS = 4000;
const SINGLE_GSM_SMS_LIMIT = 155;

type SmsManagerModule = {
  isSupported?: () => boolean;
  sendSms: (
    phoneNumber: string,
    message: string,
    options?: {
      simSlot?: number;
      requestStatusReport?: boolean;
      checkSignal?: boolean;
      waitForDelivery?: boolean;
    }
  ) => Promise<{ messageId?: string; status?: string; sent?: string }>;
};

/**
 * Strips spaces, parentheses, hyphens, and non-digit characters while
 * preserving a leading '+' country-code prefix if present.
 */
function sanitizePhoneNumber(rawNumber: string): string {
  const trimmed = rawNumber.trim();
  if (!trimmed) return '';
  const hasLeadingPlus = trimmed.startsWith('+');
  const digitsOnly = trimmed.replace(/\D/g, '');
  if (!digitsOnly) return '';
  return hasLeadingPlus ? `+${digitsOnly}` : digitsOnly;
}

function getLocationModule(): typeof LocationTypes | null {
  try {
    if (Platform.OS !== 'web') {
      const nativeLoc = requireOptionalNativeModule('ExpoLocation');
      if (!nativeLoc) return null;
    }
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require('expo-location') as typeof LocationTypes;
  } catch (err) {
    console.warn('[emergencyDispatch] expo-location unavailable:', err);
    return null;
  }
}

function getExpoSmsModule(): typeof SmsTypes | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require('expo-sms') as typeof SmsTypes;
  } catch (err) {
    console.warn('[emergencyDispatch] expo-sms unavailable:', err);
    return null;
  }
}

/**
 * Detects whether the custom ExpoSmsManager native module is available on this Android build.
 * Returns null inside Expo Go (where custom native modules aren't bundled) or on non-Android platforms.
 */
function getSilentSmsManager(): SmsManagerModule | null {
  if (Platform.OS !== 'android') {
    return null;
  }

  try {
    const isExpoGo = Constants.appOwnership === 'expo';
    const nativeModule = requireOptionalNativeModule('ExpoSmsManager');
    if (isExpoGo || !nativeModule) {
      return null;
    }

    // Load the JS wrapper only after confirming the native module exists so Expo Go never throws
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const smsManager = require('expo-sms-manager') as SmsManagerModule;
    if (smsManager && typeof smsManager.sendSms === 'function') {
      return smsManager;
    }
  } catch (err) {
    console.warn('[emergencyDispatch] ExpoSmsManager unavailable, will use Expo Go SMS fallback:', err);
  }

  return null;
}

/**
 * Requests Android runtime SEND_SMS permission for silent background dispatch.
 */
async function ensureAndroidSendSmsPermission(): Promise<boolean> {
  if (Platform.OS !== 'android') return false;
  try {
    const permission = PermissionsAndroid.PERMISSIONS.SEND_SMS;
    const alreadyGranted = await PermissionsAndroid.check(permission);
    if (alreadyGranted) {
      return true;
    }

    const result = await PermissionsAndroid.request(permission, {
      title: 'Emergency SMS Permission',
      message:
        'Allow EmergencySOS to automatically send silent emergency SMS alerts in the background when SOS is triggered.',
      buttonPositive: 'Allow',
      buttonNegative: 'Cancel',
    });

    return result === PermissionsAndroid.RESULTS.GRANTED;
  } catch (err) {
    console.warn('[emergencyDispatch] SEND_SMS permission check failed:', err);
    return false;
  }
}

/**
 * Splits a message into <= 155-character ASCII chunks so Android's SmsManager.sendTextMessage
 * never rejects long messages or hangs waiting on multipart delivery broadcasts.
 */
function buildSilentSmsChunks(message: string): string[] {
  const normalized = message.replace(/\r\n/g, '\n').trim();
  if (normalized.length <= SINGLE_GSM_SMS_LIMIT) {
    return [normalized];
  }

  const lines = normalized.split('\n').map((l) => l.trim()).filter(Boolean);
  const chunks: string[] = [];
  let current = '';

  for (const line of lines) {
    const candidate = current ? `${current}\n${line}` : line;
    if (candidate.length <= SINGLE_GSM_SMS_LIMIT) {
      current = candidate;
    } else {
      if (current) {
        chunks.push(current);
        current = '';
      }
      if (line.length <= SINGLE_GSM_SMS_LIMIT) {
        current = line;
      } else {
        for (let i = 0; i < line.length; i += SINGLE_GSM_SMS_LIMIT) {
          chunks.push(line.slice(i, i + SINGLE_GSM_SMS_LIMIT));
        }
      }
    }
  }

  if (current) {
    chunks.push(current);
  }

  return chunks;
}

/**
 * Requests foreground location permission and retrieves the user's current GPS
 * coordinates with a 4-second timeout that falls back to the last known fix.
 */
export async function fetchEmergencyCoordinates(): Promise<EmergencyCoordinates | null> {
  const Location = getLocationModule();
  if (!Location) {
    return null;
  }

  let permissionGranted = false;

  try {
    const { status } = await Location.requestForegroundPermissionsAsync();
    permissionGranted = status === 'granted';
  } catch (err) {
    console.warn('[emergencyDispatch] Permission request error:', err);
  }

  if (!permissionGranted) {
    Alert.alert(
      'Location Permission Required',
      'Location access is needed to include your live GPS coordinates in the emergency SMS.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Open Settings', onPress: () => Linking.openSettings() },
      ]
    );
    return null;
  }

  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;

  try {
    const currentPosPromise = Location.getCurrentPositionAsync({
      accuracy: Location.Accuracy.High,
    });

    const timeoutPromise = new Promise<null>((resolve) => {
      timeoutHandle = setTimeout(() => resolve(null), GPS_LOCK_TIMEOUT_MS);
    });

    const livePosition = await Promise.race([currentPosPromise, timeoutPromise]);
    if (timeoutHandle) clearTimeout(timeoutHandle);

    if (livePosition && 'coords' in livePosition && livePosition.coords) {
      return {
        latitude: livePosition.coords.latitude,
        longitude: livePosition.coords.longitude,
        accuracy: livePosition.coords.accuracy ?? null,
      };
    }

    // Timeout fallback: use last known cached GPS fix so indoor locks never stall an emergency
    const lastKnown = await Location.getLastKnownPositionAsync();
    if (lastKnown?.coords) {
      return {
        latitude: lastKnown.coords.latitude,
        longitude: lastKnown.coords.longitude,
        accuracy: lastKnown.coords.accuracy ?? null,
      };
    }
  } catch (gpsErr) {
    if (timeoutHandle) clearTimeout(timeoutHandle);
    console.warn('[emergencyDispatch] High-accuracy GPS failed, falling back to last known position:', gpsErr);

    try {
      const lastKnown = await Location.getLastKnownPositionAsync();
      if (lastKnown?.coords) {
        return {
          latitude: lastKnown.coords.latitude,
          longitude: lastKnown.coords.longitude,
          accuracy: lastKnown.coords.accuracy ?? null,
        };
      }
    } catch (fallbackErr) {
      console.warn('[emergencyDispatch] Last known GPS fallback failed:', fallbackErr);
    }
  }

  return null;
}

/**
 * Formats the emergency SMS text including live tracking URL (when available) and GPS pin.
 */
export function buildEmergencySmsMessage(
  coords: EmergencyCoordinates | null,
  trackingUrl?: string | null,
  userName?: string
): string {
  const senderPrefix = userName && userName.trim() ? `${userName.trim()}: ` : '';
  if (coords) {
    const mapsUrl = `https://www.google.com/maps/search/?api=1&query=${coords.latitude},${coords.longitude}`;
    if (trackingUrl) {
      return (
        `EMERGENCY SOS! ${senderPrefix}I need immediate help.\n` +
        `Live Tracking: ${trackingUrl}\n` +
        `Map: ${mapsUrl}\n` +
        `Coords: ${coords.latitude.toFixed(5)}, ${coords.longitude.toFixed(5)}`
      );
    }
    return (
      `EMERGENCY SOS! ${senderPrefix}I need immediate help.\n` +
      `Live Location: ${mapsUrl}\n` +
      `Coordinates: ${coords.latitude.toFixed(6)}, ${coords.longitude.toFixed(6)}`
    );
  }

  if (trackingUrl) {
    return (
      `EMERGENCY SOS! ${senderPrefix}I need immediate help.\n` +
      `Live Tracking: ${trackingUrl}`
    );
  }

  return (
    `EMERGENCY SOS! ${senderPrefix}I need immediate help.\n` +
    `Location unavailable (GPS signal locked or permission denied). Please call or locate me immediately.`
  );
}

/**
 * Starts a live tracking session on the backend first (which also dispatches server-side WhatsApp alerts),
 * then sends silent background SMS on Android builds (falling back to expo-sms in Expo Go),
 * and executes onLogSos in parallel.
 */
export async function triggerEmergencySMS(
  contacts: Array<Pick<EmergencyContact, 'phone_number'> & { name?: string }>,
  onLogSos?: OnLogSosCallback,
  options?: TriggerEmergencyOptions
): Promise<EmergencyDispatchResult> {
  const rawCoords = await fetchEmergencyCoordinates();
  const coords = rawCoords || options?.fallbackCoords || null;

  // 1. Start live tracking session FIRST so tracking_url is embedded in SMS and WhatsApp alerts
  let liveSession: LiveSessionResponse | null = null;
  if (coords) {
    try {
      liveSession = await apiService.startLiveSession({
        lat: coords.latitude,
        lon: coords.longitude,
        accuracy: coords.accuracy ?? undefined,
        ...(options?.userId ? { user_id: options.userId } : {}),
        ...(options?.userName ? { user_name: options.userName } : {}),
      });
    } catch (liveErr) {
      console.warn('[emergencyDispatch] POST /sos/live/start unreachable, continuing with SMS & local fallback:', liveErr);
    }
  }

  // 2. Execute backend/local SOS logging in parallel with SMS dispatch
  const logPromise = onLogSos
    ? Promise.resolve()
        .then(() => onLogSos(coords, liveSession))
        .catch((err) => {
          console.warn('[emergencyDispatch] Parallel onLogSos callback failed:', err);
        })
    : Promise.resolve();

  const messageBody = buildEmergencySmsMessage(
    coords,
    liveSession?.tracking_url,
    options?.userName
  );

  const sanitizedNumbers = Array.from(
    new Set(
      (contacts || [])
        .map((contact) => sanitizePhoneNumber(contact.phone_number || ''))
        .filter((num) => num.length > 0)
    )
  );

  let smsMethod: EmergencyDispatchResult['smsMethod'] = 'none';

  const smsPromise = (async () => {
    if (sanitizedNumbers.length === 0) {
      Alert.alert(
        'No Emergency Contacts',
        'No saved emergency contact phone numbers were found. Please add an emergency contact in the Contacts tab.'
      );
      return;
    }

    // 3a. Preferred on Android custom/production builds: silent background SMS via ExpoSmsManager
    const silentSmsManager = getSilentSmsManager();
    if (silentSmsManager) {
      const hasSendPermission = await ensureAndroidSendSmsPermission();
      if (hasSendPermission) {
        try {
          const chunks = buildSilentSmsChunks(messageBody);
          const sendTasks: Promise<unknown>[] = [];

          for (const number of sanitizedNumbers) {
            for (const chunk of chunks) {
              sendTasks.push(
                silentSmsManager.sendSms(number, chunk, {
                  requestStatusReport: false,
                  checkSignal: false,
                })
              );
            }
          }

          const results = await Promise.allSettled(sendTasks);
          const succeeded = results.filter((r) => r.status === 'fulfilled').length;
          if (succeeded > 0) {
            smsMethod = 'silent_native';
            return;
          }
          console.warn('[emergencyDispatch] Silent SmsManager failed for all recipients, falling back to expo-sms');
        } catch (silentErr) {
          console.warn('[emergencyDispatch] Silent SmsManager threw error, falling back to expo-sms:', silentErr);
        }
      }
    }

    // 3b. Automatic fallback: expo-sms (used inside Expo Go, iOS, or if SEND_SMS permission is denied)
    try {
      const SMS = getExpoSmsModule();
      if (SMS) {
        const smsAvailable = await SMS.isAvailableAsync();
        if (smsAvailable) {
          await SMS.sendSMSAsync(sanitizedNumbers, messageBody);
          smsMethod = 'expo_sms';
          return;
        }
      }
    } catch (expoSmsErr) {
      console.warn('[emergencyDispatch] expo-sms failed, falling back to sms: Linking URL:', expoSmsErr);
    }

    // 3c. Final Linking fallback (e.g., simulator/emulators without SMS capability)
    const separator = Platform.OS === 'ios' ? ';' : ',';
    const recipients = sanitizedNumbers.join(separator);
    const bodyDelimiter = Platform.OS === 'ios' ? '&' : '?';
    const smsUrl = `sms:${recipients}${bodyDelimiter}body=${encodeURIComponent(messageBody)}`;

    try {
      await Linking.openURL(smsUrl);
      smsMethod = 'linking_fallback';
    } catch (err) {
      console.warn('[emergencyDispatch] Failed to open native SMS composer:', err);
      Alert.alert(
        'SMS App Unavailable',
        'Could not send SMS or open the native messaging app on this device.'
      );
    }
  })();

  await Promise.all([logPromise, smsPromise]);

  return {
    coords,
    liveSession,
    smsMethod,
    recipientCount: sanitizedNumbers.length,
  };
}

/**
 * Opens the native phone dialer pre-filled with the emergency helpline number 112.
 */
export async function callEmergency112(): Promise<void> {
  try {
    await Linking.openURL('tel:112');
  } catch (err) {
    console.warn('[emergencyDispatch] Failed to open phone dialer for 112:', err);
    Alert.alert(
      'Dialer Unavailable',
      'Could not open the phone dialer on this device. Please dial 112 manually.'
    );
  }
}

/**
 * Prompts a quick confirmation alert and dials Police Emergency (100) so it is never triggered accidentally.
 */
export function callPolice100(): void {
  Alert.alert(
    'Call Police (100)?',
    'This will open your phone dialer to call Police Emergency Services (100).',
    [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Call 100',
        style: 'destructive',
        onPress: async () => {
          try {
            await Linking.openURL('tel:100');
          } catch (err) {
            console.warn('[emergencyDispatch] Failed to open phone dialer for 100:', err);
            Alert.alert(
              'Dialer Unavailable',
              'Could not open the phone dialer on this device. Please dial 100 manually.'
            );
          }
        },
      },
    ]
  );
}
