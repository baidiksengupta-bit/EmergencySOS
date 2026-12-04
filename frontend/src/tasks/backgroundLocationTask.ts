import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import { Platform } from 'react-native';
import { apiService } from '../services/api';

export const EMERGENCY_SOS_LOCATION_TASK = 'EMERGENCY_SOS_LOCATION_TASK';
export const STORAGE_ACTIVE_LIVE_SESSION_ID = '@emergency_sos_active_live_session_id';
export const STORAGE_ACTIVE_TRACKING_URL = '@emergency_sos_active_tracking_url';

interface LocationTaskPayload {
  locations?: Location.LocationObject[];
}

/**
 * Top-level background task registered at module root level (outside any React component)
 * so Android/iOS can continue streaming live SOS GPS coordinates to POST /sos/live/{session_id}/update
 * even when the app is minimized or killed.
 */
if (Platform.OS !== 'web' && !TaskManager.isTaskDefined(EMERGENCY_SOS_LOCATION_TASK)) {
  TaskManager.defineTask<LocationTaskPayload>(
    EMERGENCY_SOS_LOCATION_TASK,
    async ({ data, error }) => {
      if (error) {
        console.warn('[backgroundLocationTask] Background location error:', error.message);
        return;
      }

      const locations = data?.locations;
      if (!locations || locations.length === 0) {
        return;
      }

      const latest = locations[locations.length - 1];
      if (!latest?.coords) {
        return;
      }

      try {
        const sessionId = await AsyncStorage.getItem(STORAGE_ACTIVE_LIVE_SESSION_ID);
        if (!sessionId) {
          return;
        }

        await apiService.updateLiveSession(sessionId, {
          lat: latest.coords.latitude,
          lon: latest.coords.longitude,
          accuracy: latest.coords.accuracy ?? undefined,
        });
      } catch (err) {
        console.warn('[backgroundLocationTask] Failed to push background live coordinate update:', err);
      }
    }
  );
}

/**
 * Persists the active live SOS session metadata and starts background GPS streaming
 * via Location.startLocationUpdatesAsync with an Android foreground service notification.
 */
export async function startBackgroundSosLocationUpdates(
  sessionId: string,
  trackingUrl?: string | null
): Promise<boolean> {
  try {
    await AsyncStorage.setItem(STORAGE_ACTIVE_LIVE_SESSION_ID, sessionId);
    if (trackingUrl) {
      await AsyncStorage.setItem(STORAGE_ACTIVE_TRACKING_URL, trackingUrl);
    }
  } catch (storageErr) {
    console.warn('[backgroundLocationTask] Could not persist active live session ID:', storageErr);
  }

  if (Platform.OS === 'web') {
    return false;
  }

  try {
    const taskManagerAvailable = await TaskManager.isAvailableAsync();
    if (!taskManagerAvailable) {
      return false;
    }

    let fgGranted = (await Location.getForegroundPermissionsAsync()).status === 'granted';
    if (!fgGranted) {
      fgGranted = (await Location.requestForegroundPermissionsAsync()).status === 'granted';
    }
    if (!fgGranted) {
      return false;
    }

    try {
      const bgExisting = await Location.getBackgroundPermissionsAsync();
      if (bgExisting.status !== 'granted') {
        await Location.requestBackgroundPermissionsAsync();
      }
    } catch (bgPermErr) {
      // Foreground service still supports location updates while app runs in custom builds;
      // Expo Go may disallow background permission prompt depending on host manifest.
      console.warn('[backgroundLocationTask] Background permission request skipped/denied:', bgPermErr);
    }

    const alreadyStarted = await Location.hasStartedLocationUpdatesAsync(
      EMERGENCY_SOS_LOCATION_TASK
    );
    if (alreadyStarted) {
      await Location.stopLocationUpdatesAsync(EMERGENCY_SOS_LOCATION_TASK);
    }

    await Location.startLocationUpdatesAsync(EMERGENCY_SOS_LOCATION_TASK, {
      accuracy: Location.Accuracy.High,
      timeInterval: 5000,
      distanceInterval: 5,
      pausesUpdatesAutomatically: false,
      showsBackgroundLocationIndicator: true,
      foregroundService: {
        notificationTitle: 'EmergencySOS Live Tracking Active',
        notificationBody: 'Sharing your live location with emergency contacts.',
        notificationColor: '#DC2626',
        killServiceOnDestroy: false,
      },
    });

    return true;
  } catch (startErr) {
    console.warn('[backgroundLocationTask] startLocationUpdatesAsync failed gracefully:', startErr);
    return false;
  }
}

/**
 * Clears the persisted active session ID and stops background Location.startLocationUpdatesAsync streaming.
 */
export async function stopBackgroundSosLocationUpdates(): Promise<void> {
  try {
    await AsyncStorage.multiRemove([
      STORAGE_ACTIVE_LIVE_SESSION_ID,
      STORAGE_ACTIVE_TRACKING_URL,
    ]);
  } catch (storageErr) {
    console.warn('[backgroundLocationTask] Could not clear persisted live session ID:', storageErr);
  }

  if (Platform.OS === 'web') {
    return;
  }

  try {
    const started = await Location.hasStartedLocationUpdatesAsync(
      EMERGENCY_SOS_LOCATION_TASK
    );
    if (started) {
      await Location.stopLocationUpdatesAsync(EMERGENCY_SOS_LOCATION_TASK);
    }
  } catch (stopErr) {
    console.warn('[backgroundLocationTask] stopLocationUpdatesAsync error:', stopErr);
  }
}

/**
 * Returns any active persisted live SOS session from AsyncStorage (for restoring UI after app restart).
 */
export async function getPersistedActiveLiveSession(): Promise<{
  sessionId: string | null;
  trackingUrl: string | null;
}> {
  try {
    const [sessionId, trackingUrl] = await Promise.all([
      AsyncStorage.getItem(STORAGE_ACTIVE_LIVE_SESSION_ID),
      AsyncStorage.getItem(STORAGE_ACTIVE_TRACKING_URL),
    ]);
    return { sessionId, trackingUrl };
  } catch {
    return { sessionId: null, trackingUrl: null };
  }
}
