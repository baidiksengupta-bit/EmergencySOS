import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  StatusBar,
  ScrollView,
  TouchableOpacity,
  Alert,
  Platform,
  Dimensions,
  Vibration,
  Animated,
  ActivityIndicator,
  Share,
  Linking,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { Colors } from '../../src/constants/Colors';
import { Config } from '../../src/constants/Config';
import { locationService } from '../../src/services/location';
import { apiService, API_BASE_URL, NearbyEmergencyService } from '../../src/services/api';
import { LocationCoordinates, EmergencyContact, EmergencyHistoryItem } from '../../src/types';
import { useAudioPlayer, setAudioModeAsync } from 'expo-audio';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Location from 'expo-location';
import { CountdownModal } from '../../src/components/sos/CountdownModal';
import { AlertConfirmationModal } from '../../src/components/sos/AlertConfirmationModal';
import { EmergencyPlanSection } from '../../src/components/plan/EmergencyPlanSection';
import { NearestPoliceCard } from '../../src/components/location/NearestPoliceCard';
import { useSOS, STORAGE_DELETED_CONTACTS } from '../../src/context/SOSContext';
import { useAuth } from '../../src/context/AuthContext';
import { triggerEmergencySMS, callEmergency112, callPolice100, EmergencyCoordinates } from '../../src/utils/emergencyDispatch';
import { getResolvedUserName } from '../../src/utils/userDisplay';
import {
  startBackgroundSosLocationUpdates,
  stopBackgroundSosLocationUpdates,
  getPersistedActiveLiveSession,
} from '../../src/tasks/backgroundLocationTask';

// Bundled Siren Sound Asset (Original high-intensity emergency audio)
const sirenSoundAsset = require('../../assets/sounds/sos-siren.mp3');

const { width } = Dimensions.get('window');

export default function HomeScreen() {
  const { settings, profile, contacts, history, addDemoAlertRecord, updateHistoryRecord, refreshPermissionStatus, themeColors } = useSOS();
  const { user, isAuthenticated } = useAuth();

  // Preloaded Audio Player using Expo's expo-audio
  const sirenPlayer = useAudioPlayer(sirenSoundAsset);

  // ============================================================================
  // State: Countdown, Simulation Mode, and Location Permission
  // ============================================================================
  const [isCountingDown, setIsCountingDown] = useState(false);
  const [countdownValue, setCountdownValue] = useState<number>(settings?.countdown_seconds || 5);
  const [isEmergencyActive, setIsEmergencyActive] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  // Demo Alert Confirmation Modal State
  const [createdAlertRecord, setCreatedAlertRecord] = useState<EmergencyHistoryItem | null>(null);
  const [isConfirmationModalVisible, setIsConfirmationModalVisible] = useState(false);

  // GPS / Location Permission & Nearest Police State
  const [permissionStatus, setPermissionStatus] = useState<'granted' | 'denied' | 'checking'>('checking');
  const [currentLocation, setCurrentLocation] = useState<LocationCoordinates | null>(null);
  const [nearestPolice, setNearestPolice] = useState<NearbyEmergencyService | null>(null);
  const [isLoadingNearestPolice, setIsLoadingNearestPolice] = useState(false);

  // Backend API Connection State
  const [backendStatus, setBackendStatus] = useState<'checking' | 'connected' | 'disconnected'>('checking');

  // Backend SOS Dispatch State & Live Tracking State
  const [isFetchingGps, setIsFetchingGps] = useState(false);
  const [isSubmittingAlert, setIsSubmittingAlert] = useState(false);
  const [activeBackendAlertId, setActiveBackendAlertId] = useState<number | null>(null);
  const [liveSessionId, setLiveSessionId] = useState<string | null>(null);
  const [liveTrackingUrl, setLiveTrackingUrl] = useState<string | null>(null);
  const [liveUpdatesCount, setLiveUpdatesCount] = useState<number>(0);
  const [dispatchSummary, setDispatchSummary] = useState<string | null>(null);
  const [backendContacts, setBackendContacts] = useState<EmergencyContact[]>([]);
  const isSubmittingRef = useRef(false);

  // Timers & Live GPS Watch Subscription Refs
  const countdownTimerRef = useRef<any>(null);
  const elapsedTimerRef = useRef<any>(null);
  const liveWatchSubRef = useRef<Location.LocationSubscription | null>(null);
  const liveHeartbeatTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const activeLiveSessionIdRef = useRef<string | null>(null);
  const lastLivePushAtRef = useRef<number>(0);
  const latestLiveCoordsRef = useRef<EmergencyCoordinates | null>(null);
  const activeLocalHistoryIdRef = useRef<string | null>(null);

  // Animated Rings for Tactile Pulsing during Simulation / Active SOS
  const pulseAnim = useRef(new Animated.Value(1)).current;
  const glowAnim = useRef(new Animated.Value(0.2)).current;

  useEffect(() => {
    if (isEmergencyActive) {
      const pulseLoop = Animated.loop(
        Animated.parallel([
          Animated.sequence([
            Animated.timing(pulseAnim, {
              toValue: 1.12,
              duration: 800,
              useNativeDriver: true,
            }),
            Animated.timing(pulseAnim, {
              toValue: 1,
              duration: 800,
              useNativeDriver: true,
            }),
          ]),
          Animated.sequence([
            Animated.timing(glowAnim, {
              toValue: 0.65,
              duration: 800,
              useNativeDriver: true,
            }),
            Animated.timing(glowAnim, {
              toValue: 0.2,
              duration: 800,
              useNativeDriver: true,
            }),
          ]),
        ])
      );
      pulseLoop.start();
      return () => pulseLoop.stop();
    } else {
      pulseAnim.setValue(1);
      glowAnim.setValue(0.2);
    }
  }, [isEmergencyActive]);

  // ============================================================================
  // 1. Check GPS & Backend Status on Mount, and Setup Audio Siren
  // ============================================================================
  useEffect(() => {
    checkGpsStatus();
    checkBackendHealth();

    // Restore active background SOS live session if user reopened the app
    const restoreActiveLiveSession = async () => {
      const { sessionId, trackingUrl } = await getPersistedActiveLiveSession();
      if (!sessionId) return;
      try {
        const statusRes = await apiService.getLiveSessionStatus(sessionId);
        if (!statusRes.is_active) {
          await stopBackgroundSosLocationUpdates();
          return;
        }
      } catch {
        // Offline when reopening — keep banner visible so user can still End SOS
      }

      setIsEmergencyActive(true);
      setLiveSessionId(sessionId);
      setLiveTrackingUrl(trackingUrl);
      setDispatchSummary('Background GPS tracking restored');
      startLiveLocationStreaming(
        sessionId,
        currentLocation
          ? {
              latitude: currentLocation.latitude,
              longitude: currentLocation.longitude,
              accuracy: currentLocation.accuracy ?? null,
            }
          : null,
        trackingUrl
      );
      if (elapsedTimerRef.current) clearInterval(elapsedTimerRef.current);
      elapsedTimerRef.current = setInterval(() => {
        setElapsedSeconds((prev) => prev + 1);
      }, 1000);
    };
    restoreActiveLiveSession();

    // Periodically poll backend health every 15 seconds
    const statusInterval = setInterval(() => {
      checkBackendHealth();
    }, 15000);

    // Configure audio mode to respect device mute switch & physical volume
    const setupAudio = async () => {
      try {
        await setAudioModeAsync({
          playsInSilentMode: true,
        });
      } catch (err) {
        console.warn('Could not configure audio mode:', err);
      }
    };
    setupAudio();

    return () => {
      clearInterval(statusInterval);
      stopSiren();
      clearAllTimers();
    };
  }, []);

  // Preload backend contacts if authenticated and local context contacts are empty
  useEffect(() => {
    const loadBackendContactsFallback = async () => {
      if (!isAuthenticated && !user?.id) return;
      try {
        let deletedIds = new Set<number>();
        const rawDeleted = await AsyncStorage.getItem(STORAGE_DELETED_CONTACTS);
        if (rawDeleted) {
          const parsed = JSON.parse(rawDeleted);
          if (Array.isArray(parsed)) {
            deletedIds = new Set(parsed);
          }
        }
        const data = await apiService.getContacts(user?.id);
        if (Array.isArray(data)) {
          setBackendContacts(data.filter((c) => !deletedIds.has(c.id)));
        }
      } catch {
        // Offline / unreachable; rely on local contacts
      }
    };
    loadBackendContactsFallback();
  }, [isAuthenticated, user?.id]);

  // Configure siren player for continuous looping at full app volume
  useEffect(() => {
    try {
      if (sirenPlayer) {
        sirenPlayer.loop = true;
        sirenPlayer.volume = 1.0;
      }
    } catch (err) {
      console.warn('Could not configure siren player properties:', err);
    }
  }, [sirenPlayer]);

  const startSiren = () => {
    try {
      if (sirenPlayer) {
        sirenPlayer.loop = true;
        sirenPlayer.volume = 1.0;
        sirenPlayer.seekTo(0);
        sirenPlayer.play();
      }
    } catch (err) {
      console.warn('Error starting SOS siren audio:', err);
    }
  };

  const stopSiren = () => {
    try {
      if (sirenPlayer) {
        sirenPlayer.pause();
        sirenPlayer.seekTo(0);
      }
    } catch (err) {
      console.warn('Error stopping SOS siren audio:', err);
    }
  };

  const checkBackendHealth = async () => {
    try {
      const res = await apiService.checkHealth();
      if (res && (res.status === 'ok' || res.status === 'online')) {
        setBackendStatus('connected');
      } else {
        setBackendStatus('disconnected');
      }
    } catch {
      setBackendStatus('disconnected');
    }
  };

  const loadNearestPolice = React.useCallback(async (lat: number, lon: number) => {
    setIsLoadingNearestPolice(true);
    try {
      const { nearest } = await locationService.fetchNearestPoliceStation(lat, lon);
      setNearestPolice(nearest);
    } catch {
      // Keep previous or null silently
    } finally {
      setIsLoadingNearestPolice(false);
    }
  }, []);

  const checkGpsStatus = async () => {
    try {
      setPermissionStatus('checking');

      // 1. Instant cached location hydration
      const cached = await locationService.getCachedCoordinates();
      if (cached) {
        setCurrentLocation(cached);
        loadNearestPolice(cached.latitude, cached.longitude);
      }

      const status = await refreshPermissionStatus();
      if (status === 'granted') {
        setPermissionStatus('granted');
        // 2. Fast OS last-known fix before balanced current-position refinement
        const lastKnown = await Location.getLastKnownPositionAsync({});
        if (lastKnown?.coords) {
          const fastLoc: LocationCoordinates = {
            latitude: lastKnown.coords.latitude,
            longitude: lastKnown.coords.longitude,
            accuracy: lastKnown.coords.accuracy ?? 25,
            timestamp: lastKnown.timestamp,
            status: 'DEGRADED',
          };
          setCurrentLocation(fastLoc);
          if (!cached) {
            loadNearestPolice(fastLoc.latitude, fastLoc.longitude);
          }
        }
        const loc = await locationService.getCurrentLocation();
        setCurrentLocation(loc);
        loadNearestPolice(loc.latitude, loc.longitude);
      } else {
        setPermissionStatus(status === 'denied' ? 'denied' : 'checking');
        if (!cached) {
          const loc = await locationService.getCurrentLocation();
          setCurrentLocation(loc);
        }
      }
    } catch {
      setPermissionStatus('denied');
    }
  };

  const handleRequestGpsPermission = async () => {
    const { granted } = await locationService.requestPermissions();
    await refreshPermissionStatus();
    if (granted) {
      setPermissionStatus('granted');
      const loc = await locationService.getCurrentLocation();
      setCurrentLocation(loc);
      loadNearestPolice(loc.latitude, loc.longitude);
      Alert.alert('GPS Connected', 'High precision GPS location is active and ready for emergency broadcasting.');
    } else {
      setPermissionStatus('denied');
      Alert.alert(
        'GPS Permission Required',
        'Location access was denied. In a real emergency, approximate network coordinates would be used.'
      );
    }
  };

  // ============================================================================
  // 2. Countdown Timer Logic (Window with Cancel & Haptic Vibration)
  // ============================================================================
  useEffect(() => {
    if (isCountingDown) {
      if (countdownValue > 0) {
        if (settings?.vibrate_enabled) {
          Vibration.vibrate(80);
        }
        countdownTimerRef.current = setTimeout(() => {
          setCountdownValue((prev) => prev - 1);
        }, 1000);
      } else {
        // Countdown reached 0 -> Trigger simulated emergency event
        setIsCountingDown(false);
        triggerSimulatedEmergency();
      }
    } else {
      if (countdownTimerRef.current) {
        clearTimeout(countdownTimerRef.current);
      }
    }
    return () => {
      if (countdownTimerRef.current) clearTimeout(countdownTimerRef.current);
    };
  }, [isCountingDown, countdownValue]);

  const stopLiveLocationStreaming = () => {
    activeLiveSessionIdRef.current = null;
    if (liveWatchSubRef.current) {
      try {
        liveWatchSubRef.current.remove();
      } catch (err) {
        console.warn('Error removing Location.watchPositionAsync subscription:', err);
      }
      liveWatchSubRef.current = null;
    }
    if (liveHeartbeatTimerRef.current) {
      clearInterval(liveHeartbeatTimerRef.current);
      liveHeartbeatTimerRef.current = null;
    }
  };

  const pushLiveCoordinateUpdate = async (
    sessionId: string,
    coords: EmergencyCoordinates
  ) => {
    if (activeLiveSessionIdRef.current !== sessionId) return;
    lastLivePushAtRef.current = Date.now();
    try {
      await apiService.updateLiveSession(sessionId, {
        lat: coords.latitude,
        lon: coords.longitude,
        accuracy: coords.accuracy ?? undefined,
      });
      if (activeLiveSessionIdRef.current === sessionId) {
        setLiveUpdatesCount((prev) => prev + 1);
      }
    } catch {
      // Transient connectivity issue; next 5s update will retry automatically
    }
  };

  const startLiveLocationStreaming = async (
    sessionId: string,
    initialCoords: EmergencyCoordinates | null,
    trackingUrl?: string | null
  ) => {
    stopLiveLocationStreaming();
    activeLiveSessionIdRef.current = sessionId;
    latestLiveCoordsRef.current = initialCoords;
    lastLivePushAtRef.current = Date.now();
    setLiveUpdatesCount(0);

    // Start background OS task + foreground service notification so streaming continues
    // even when the app is minimized or closed.
    startBackgroundSosLocationUpdates(sessionId, trackingUrl).catch((bgErr) => {
      console.warn('Could not start background SOS location updates:', bgErr);
    });

    try {
      const { status } = await Location.getForegroundPermissionsAsync();
      if (status === 'granted') {
        liveWatchSubRef.current = await Location.watchPositionAsync(
          {
            accuracy: Location.Accuracy.High,
            timeInterval: 5000,
            distanceInterval: 5,
          },
          (position) => {
            if (activeLiveSessionIdRef.current !== sessionId) return;
            const nextCoords: EmergencyCoordinates = {
              latitude: position.coords.latitude,
              longitude: position.coords.longitude,
              accuracy: position.coords.accuracy ?? null,
            };
            latestLiveCoordsRef.current = nextCoords;
            setCurrentLocation({
              latitude: nextCoords.latitude,
              longitude: nextCoords.longitude,
              accuracy: nextCoords.accuracy ?? undefined,
              address: `${nextCoords.latitude.toFixed(6)}, ${nextCoords.longitude.toFixed(6)}`,
            });

            if (Date.now() - lastLivePushAtRef.current >= 4500) {
              pushLiveCoordinateUpdate(sessionId, nextCoords);
            }
          }
        );
      }
    } catch (watchErr) {
      console.warn('Could not start Location.watchPositionAsync stream:', watchErr);
    }

    // 5-second heartbeat ensures updates still stream every 5s even when stationary
    liveHeartbeatTimerRef.current = setInterval(() => {
      if (activeLiveSessionIdRef.current !== sessionId) return;
      if (
        latestLiveCoordsRef.current &&
        Date.now() - lastLivePushAtRef.current >= 4800
      ) {
        pushLiveCoordinateUpdate(sessionId, latestLiveCoordsRef.current);
      }
    }, 5000);
  };

  const clearAllTimers = () => {
    stopSiren();
    stopLiveLocationStreaming();
    Vibration.cancel();
    if (countdownTimerRef.current) clearTimeout(countdownTimerRef.current);
    if (elapsedTimerRef.current) clearInterval(elapsedTimerRef.current);
  };

  // Starts the configured countdown (5s, 10s, or 15s)
  const handlePressSOS = () => {
    if (isEmergencyActive) {
      // If already active, tapping prompts to stand down
      handleCancelEmergency();
    } else {
      const initialCountdown = settings?.countdown_seconds || 5;
      setCountdownValue(initialCountdown);
      setIsCountingDown(true);
      if (settings?.vibrate_enabled) {
        Vibration.vibrate(150);
      }
    }
  };

  // Cancel Button action (Aborts countdown immediately & records Cancelled incident locally + on FastAPI)
  const handleCancelCountdown = useCallback(async () => {
    stopSiren();
    Vibration.cancel();
    if (countdownTimerRef.current) clearTimeout(countdownTimerRef.current);
    setIsCountingDown(false);
    setCountdownValue(settings?.countdown_seconds || 5);
    Alert.alert('Alert Aborted', 'Emergency countdown cancelled. You are safe in Standby Mode.');

    const locLat = currentLocation?.latitude ?? 37.78825;
    const locLon = currentLocation?.longitude ?? -122.4324;
    const locAcc = currentLocation?.accuracy ?? null;
    const locAddress =
      currentLocation?.address ||
      (currentLocation
        ? `${locLat.toFixed(5)}, ${locLon.toFixed(5)}`
        : 'Location unavailable');
    const targetUserId = user?.id ?? 1;
    const cancelReason = 'SOS countdown cancelled before dispatch';

    let localRecordId: string | null = null;
    try {
      const localCancelled = await addDemoAlertRecord({
        status: 'CANCELLED',
        latitude: currentLocation ? locLat : null,
        longitude: currentLocation ? locLon : null,
        accuracy: locAcc,
        address: locAddress,
        contacts_notified_count: 0,
        contactsNotified: 0,
        message: cancelReason,
        notes: cancelReason,
        resolved_at: new Date().toISOString(),
        google_maps_url: currentLocation
          ? `https://www.google.com/maps/search/?api=1&query=${locLat},${locLon}`
          : undefined,
      });
      localRecordId = localCancelled.id;
    } catch (storageErr) {
      console.warn('[HomeScreen] Could not save cancelled countdown locally:', storageErr);
    }

    try {
      const backendCancelled = await apiService.triggerSOS({
        user_id: targetUserId,
        latitude: locLat,
        longitude: locLon,
        accuracy: locAcc ?? undefined,
        address: locAddress,
        message: cancelReason,
        location_status: currentLocation ? 'ACCURATE' : 'UNAVAILABLE',
        status: 'CANCELLED',
        cancellation_reason: cancelReason,
        contacts_notified: 0,
        google_maps_url: `https://www.google.com/maps/search/?api=1&query=${locLat},${locLon}`,
      });
      if (localRecordId && backendCancelled?.id) {
        await updateHistoryRecord(localRecordId, {
          id: `ALERT-${backendCancelled.id}`,
          alert_id: backendCancelled.id,
          status: 'CANCELLED',
          resolved_at: backendCancelled.resolved_at || new Date().toISOString(),
        });
      }
    } catch (syncErr) {
      console.warn('[HomeScreen] Cancelled countdown saved locally (backend offline):', syncErr);
    }
  }, [settings?.countdown_seconds, currentLocation, user?.id, addDemoAlertRecord, updateHistoryRecord]);

  // Skip countdown and immediately trigger demo
  const handleInstantTrigger = () => {
    Vibration.cancel();
    setIsCountingDown(false);
    triggerSimulatedEmergency();
  };

  // ============================================================================
  // 3. UI Demonstration Emergency Mode, Native SMS Dispatch & FastAPI Backend SOS
  // ============================================================================
  const triggerSimulatedEmergency = async () => {
    // Prevent double-dispatching if user taps repeatedly
    if (isSubmittingRef.current) return;
    isSubmittingRef.current = true;

    setIsEmergencyActive(true);
    setElapsedSeconds(0);
    setIsFetchingGps(true);

    // Haptic vibration feedback
    if (settings?.vibrate_enabled) {
      Vibration.vibrate([0, 250, 150, 250]);
    }

    // Play loud looping SOS siren only after countdown finishes and alert becomes active
    if (settings?.sound_alarm_enabled !== false) {
      startSiren();
    }

    // Start elapsed active timer immediately
    if (elapsedTimerRef.current) clearInterval(elapsedTimerRef.current);
    elapsedTimerRef.current = setInterval(() => {
      setElapsedSeconds((prev) => prev + 1);
    }, 1000);

    // Resolve the user's currently loaded emergency contacts and display name
    const activeContacts = contacts.length > 0 ? contacts : backendContacts;
    const resolvedUserName = getResolvedUserName(profile, user);
    const fallbackCoords: EmergencyCoordinates | null = currentLocation
      ? {
          latitude: currentLocation.latitude,
          longitude: currentLocation.longitude,
          accuracy: currentLocation.accuracy ?? null,
        }
      : null;

    setDispatchSummary(null);
    setLiveSessionId(null);
    setLiveTrackingUrl(null);
    setLiveUpdatesCount(0);

    const targetUserId = user?.id ?? 1;
    const sosMessage =
      settings?.custom_emergency_message ||
      'EMERGENCY SOS: I need immediate assistance! My current location is attached.';

    // Save local incident immediately to AsyncStorage BEFORE/alongside SMS & backend calls
    const localIncidentId = `LOCAL-${Date.now()}`;
    activeLocalHistoryIdRef.current = localIncidentId;
    const initialHistoryRecord = await addDemoAlertRecord({
      id: localIncidentId,
      status: 'TRIGGERED',
      latitude: fallbackCoords?.latitude ?? null,
      longitude: fallbackCoords?.longitude ?? null,
      accuracy: fallbackCoords?.accuracy ?? null,
      address: currentLocation?.address || (fallbackCoords ? `${fallbackCoords.latitude.toFixed(5)}, ${fallbackCoords.longitude.toFixed(5)}` : 'Acquiring GPS fix...'),
      contacts_notified_count: activeContacts.length,
      contactsNotified: activeContacts.length,
      message: sosMessage,
      notes: 'Emergency SOS triggered • Dispatching SMS & live location...',
      google_maps_url: fallbackCoords
        ? `https://www.google.com/maps/search/?api=1&query=${fallbackCoords.latitude},${fallbackCoords.longitude}`
        : undefined,
    }).catch((err) => {
      console.warn('[HomeScreen] Initial local history save failed:', err);
      return null;
    });

    try {
      const dispatchResult = await triggerEmergencySMS(
        activeContacts,
        async (coords: EmergencyCoordinates | null, liveSession) => {
          setIsFetchingGps(false);

          if (liveSession?.session_id) {
            setLiveSessionId(liveSession.session_id);
            setLiveTrackingUrl(liveSession.tracking_url || null);
            startLiveLocationStreaming(
              liveSession.session_id,
              coords,
              liveSession.tracking_url
            );
          }

          // Determine latest coordinates & reverse-geocoded address
          let locAddress = 'Location unavailable';
          let locLat = 37.78825;
          let locLon = -122.43240;
          let locAccuracy: number | null = 10;
          let hasLiveGpsFix = false;

          if (coords) {
            hasLiveGpsFix = true;
            locLat = coords.latitude;
            locLon = coords.longitude;
            locAccuracy = coords.accuracy ?? 10;
            locAddress =
              currentLocation?.address &&
              Math.abs(currentLocation.latitude - coords.latitude) < 0.0005 &&
              Math.abs(currentLocation.longitude - coords.longitude) < 0.0005
                ? currentLocation.address
                : `${coords.latitude.toFixed(6)}, ${coords.longitude.toFixed(6)}`;
            setPermissionStatus('granted');
            setCurrentLocation({
              latitude: locLat,
              longitude: locLon,
              accuracy: locAccuracy ?? undefined,
              address: locAddress,
            });
          } else if (permissionStatus === 'granted' && currentLocation) {
            hasLiveGpsFix = true;
            locLat = currentLocation.latitude;
            locLon = currentLocation.longitude;
            locAccuracy = currentLocation.accuracy ?? 10;
            locAddress =
              currentLocation.address ||
              `${currentLocation.latitude.toFixed(6)}, ${currentLocation.longitude.toFixed(6)}`;
          } else {
            locAddress = 'Location unavailable';
          }

          const payload = {
            user_id: targetUserId,
            ...(liveSession?.session_id ? { live_session_id: liveSession.session_id } : {}),
            latitude: locLat,
            longitude: locLon,
            accuracy: locAccuracy || undefined,
            address: locAddress,
            message: sosMessage,
            location_status: hasLiveGpsFix ? 'ACCURATE' : 'DEGRADED',
            contacts_notified: activeContacts.length,
            google_maps_url: `https://www.google.com/maps/search/?api=1&query=${locLat},${locLon}`,
          };

          setIsSubmittingAlert(true);

          try {
            // Call POST /api/v1/sos/trigger on the FastAPI backend
            const backendAlert = await apiService.triggerSOS(payload);
            setActiveBackendAlertId(backendAlert.id);

            const waStatus = liveSession?.whatsapp_delivery?.delivery_status;
            const waNote =
              waStatus === 'ACCEPTED'
                ? ' WhatsApp alert sent.'
                : waStatus === 'UNCONFIGURED'
                ? ' WhatsApp provider not yet configured.'
                : '';

            const syncedNotes = `SOS #${backendAlert.id} active.${liveSession?.tracking_url ? ` Live map: ${liveSession.tracking_url}.` : ''}${waNote}`;
            const syncedMapsUrl = liveSession?.tracking_url || payload.google_maps_url;
            const syncedId = `ALERT-${backendAlert.id}`;

            // Reconcile immediate local record with backend alert ID
            if (activeLocalHistoryIdRef.current) {
              await updateHistoryRecord(activeLocalHistoryIdRef.current, {
                id: syncedId,
                alert_id: backendAlert.id,
                status: backendAlert.status || 'TRIGGERED',
                location_address: locAddress,
                latitude: locLat,
                longitude: locLon,
                accuracy: locAccuracy,
                contacts_notified_count: Math.max(
                  backendAlert.contacts_alerted_count || 0,
                  activeContacts.length
                ),
                google_maps_url: syncedMapsUrl,
                notes: syncedNotes,
              });
              activeLocalHistoryIdRef.current = syncedId;
            }

            const syncedRecord = {
              ...(initialHistoryRecord || {
                id: syncedId,
                timestamp: backendAlert.triggered_at || new Date().toISOString(),
              }),
              id: syncedId,
              alert_id: backendAlert.id,
              status: backendAlert.status || 'TRIGGERED',
              location_address: locAddress,
              latitude: locLat,
              longitude: locLon,
              accuracy: locAccuracy,
              contacts_notified_count: Math.max(
                backendAlert.contacts_alerted_count || 0,
                activeContacts.length
              ),
              google_maps_url: syncedMapsUrl,
              notes: syncedNotes,
            };

            setCreatedAlertRecord(syncedRecord);
            setIsConfirmationModalVisible(true);
          } catch (backendErr: any) {
            console.warn('Backend SOS trigger failed, preserving local record:', backendErr);

            const offlineNotes =
              'Saved on device (Backend offline: ' + (backendErr?.message || 'Network error') + ')';
            const offlineMapsUrl = liveSession?.tracking_url || payload.google_maps_url;

            if (activeLocalHistoryIdRef.current) {
              await updateHistoryRecord(activeLocalHistoryIdRef.current, {
                status: 'TRIGGERED',
                location_address: locAddress,
                latitude: hasLiveGpsFix ? locLat : null,
                longitude: hasLiveGpsFix ? locLon : null,
                accuracy: hasLiveGpsFix ? locAccuracy : null,
                google_maps_url: offlineMapsUrl,
                notes: offlineNotes,
              });
            }

            const fallbackRecord = {
              ...(initialHistoryRecord || {
                id: localIncidentId,
                timestamp: new Date().toISOString(),
              }),
              status: 'TRIGGERED',
              location_address: locAddress,
              latitude: hasLiveGpsFix ? locLat : null,
              longitude: hasLiveGpsFix ? locLon : null,
              accuracy: hasLiveGpsFix ? locAccuracy : null,
              google_maps_url: offlineMapsUrl,
              notes: offlineNotes,
            };

            setCreatedAlertRecord(fallbackRecord);

            // Show user-friendly error dialog with Retry option
            Alert.alert(
              'Backend Dispatch Offline',
              `Could not reach the FastAPI backend server (${Config.API_BASE_URL}). Your emergency alert has been securely preserved in your local incident history.`,
              [
                {
                  text: 'View Local Alert',
                  style: 'cancel',
                  onPress: () => setIsConfirmationModalVisible(true),
                },
                {
                  text: 'Retry Broadcast',
                  style: 'default',
                  onPress: async () => {
                    try {
                      setIsSubmittingAlert(true);
                      const retryAlert = await apiService.triggerSOS(payload);
                      setActiveBackendAlertId(retryAlert.id);
                      const retryId = `ALERT-${retryAlert.id}`;
                      if (activeLocalHistoryIdRef.current) {
                        await updateHistoryRecord(activeLocalHistoryIdRef.current, {
                          id: retryId,
                          alert_id: retryAlert.id,
                          status: retryAlert.status || 'TRIGGERED',
                        });
                        activeLocalHistoryIdRef.current = retryId;
                      }
                      setCreatedAlertRecord({ ...fallbackRecord, id: retryId, alert_id: retryAlert.id });
                      setIsConfirmationModalVisible(true);
                      Alert.alert('Broadcast Success', `Emergency Alert #${retryAlert.id} dispatched to backend!`);
                    } catch (retryErr: any) {
                      Alert.alert(
                        'Retry Failed',
                        retryErr?.message || 'Server still unreachable. Local record remains saved.'
                      );
                      setIsConfirmationModalVisible(true);
                    } finally {
                      setIsSubmittingAlert(false);
                    }
                  },
                },
              ]
            );
          } finally {
            setIsSubmittingAlert(false);
          }
        },
        {
          userId: targetUserId,
          userName: resolvedUserName,
          fallbackCoords,
        }
      );

      const smsLabel =
        dispatchResult.smsMethod === 'silent_native'
          ? `Silent SMS sent to ${dispatchResult.recipientCount} contact(s)`
          : dispatchResult.smsMethod === 'expo_sms'
          ? `SMS composer opened for ${dispatchResult.recipientCount} contact(s)`
          : dispatchResult.smsMethod === 'linking_fallback'
          ? `Messaging fallback launched for ${dispatchResult.recipientCount} contact(s)`
          : 'No SMS contacts notified';

      const waDelivery = dispatchResult.liveSession?.whatsapp_delivery;
      const waLabel =
        waDelivery?.delivery_status === 'ACCEPTED'
          ? ` • WhatsApp sent (${waDelivery.confirmed_count})`
          : '';

      setDispatchSummary(`${smsLabel}${waLabel}`);
    } finally {
      setIsFetchingGps(false);
      isSubmittingRef.current = false;
      setIsSubmittingAlert(false);
    }
  };

  const handleShareTrackingLink = async () => {
    if (!liveTrackingUrl) return;
    try {
      await Share.share({
        message: `LIVE SOS TRACKING: Follow my real-time location here: ${liveTrackingUrl}`,
        url: liveTrackingUrl,
      });
    } catch (err) {
      console.warn('Could not share live tracking URL:', err);
    }
  };

  const handleCancelEmergency = () => {
    Alert.alert(
      'End Live SOS?',
      'This will stop live GPS location streaming, silence the siren, and mark the active SOS session as ended.',
      [
        { text: 'Keep Active', style: 'cancel' },
        {
          text: 'End SOS',
          style: 'destructive',
          onPress: async () => {
            const sessionToStop = activeLiveSessionIdRef.current || liveSessionId;
            const alertToCancel = activeBackendAlertId;
            const localHistoryTarget =
              activeLocalHistoryIdRef.current ||
              (alertToCancel ? `ALERT-${alertToCancel}` : null);

            clearAllTimers();
            stopSiren();
            await stopBackgroundSosLocationUpdates();
            setIsEmergencyActive(false);
            setElapsedSeconds(0);
            setLiveSessionId(null);
            setLiveTrackingUrl(null);
            setLiveUpdatesCount(0);
            setDispatchSummary(null);
            setActiveBackendAlertId(null);
            activeLocalHistoryIdRef.current = null;

            if (localHistoryTarget) {
              try {
                await updateHistoryRecord(localHistoryTarget, {
                  status: 'CANCELLED',
                  resolved_at: new Date().toISOString(),
                  notes: 'User ended live SOS session',
                });
              } catch {}
            }

            if (sessionToStop) {
              try {
                await apiService.stopLiveSession(sessionToStop);
              } catch (e) {
                console.warn('Could not notify backend to stop live session:', e);
              }
            }

            if (alertToCancel) {
              try {
                await apiService.cancelSOS(alertToCancel, {
                  reason: 'User ended live SOS session',
                });
              } catch (e) {
                console.warn('Could not notify backend of cancellation:', e);
              }
            }
          },
        },
      ]
    );
  };

  const formatTimer = (totalSeconds: number) => {
    const mins = Math.floor(totalSeconds / 60);
    const secs = totalSeconds % 60;
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  };

  return (
    <SafeAreaView edges={['top', 'left', 'right']} style={[styles.safeContainer, { backgroundColor: themeColors.background }]}>
      <StatusBar barStyle={themeColors.statusBarStyle} />

      <ScrollView
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        {/* ==================================================================== */}
        {/* TOP BRANDING: EmergencySOS & Tagline                                 */}
        {/* ==================================================================== */}
        <View style={styles.brandContainer}>
          <View style={styles.brandTopRow}>
            <View style={styles.logoBadge}>
              <Ionicons name="shield-checkmark" size={20} color={Colors.white} />
            </View>
            <View style={styles.brandTextGroup}>
              <Text style={[styles.brandTitle, { color: themeColors.textPrimary }]}>
                Emergency<Text style={styles.brandAccent}>SOS</Text>
              </Text>
              <Text style={[styles.tagline, { color: themeColors.textSecondary }]}>Your Safety, One Tap Away.</Text>
            </View>
          </View>

          <View style={styles.demoModeBadge}>
            <View style={styles.demoDot} />
            <Text style={styles.demoModeText}>UI DEMO MODE</Text>
          </View>
        </View>

        {/* ==================================================================== */}
        {/* BACKEND CONNECTION STATUS INDICATOR                                  */}
        {/* ==================================================================== */}
        <TouchableOpacity
          activeOpacity={0.75}
          onPress={checkBackendHealth}
          style={[styles.backendStatusBar, { backgroundColor: themeColors.cardNavyBackground, borderColor: themeColors.cardBorder }]}
          accessible={true}
          accessibilityRole="button"
          accessibilityLabel={`Backend connection status: ${backendStatus === 'connected' ? 'Connected' : backendStatus === 'checking' ? 'Connecting' : 'Disconnected'}`}
          accessibilityHint="Tap to test connection to FastAPI backend"
        >
          <View style={styles.backendStatusLeft}>
            <Ionicons
              name={backendStatus === 'connected' ? 'cloud-done-outline' : 'cloud-offline-outline'}
              size={15}
              color={backendStatus === 'connected' ? Colors.success : Colors.slate400}
            />
            <Text style={[styles.backendStatusTitle, { color: themeColors.textPrimary }]}>FastAPI Backend</Text>
            <Text style={styles.backendUrlText} numberOfLines={1}>
              {API_BASE_URL.replace(/^https?:\/\//i, '').replace(/\/api\/v1$/i, '')}
            </Text>
          </View>

          <View
            style={[
              styles.backendStatusPill,
              backendStatus === 'connected'
                ? styles.backendPillConnected
                : styles.backendPillDisconnected,
            ]}
          >
            <View
              style={[
                styles.backendStatusDot,
                backendStatus === 'connected'
                  ? styles.backendDotConnected
                  : styles.backendDotDisconnected,
              ]}
            />
            <Text
              style={[
                styles.backendPillText,
                backendStatus === 'connected'
                  ? styles.backendTextConnected
                  : styles.backendTextDisconnected,
              ]}
              numberOfLines={1}
            >
              {backendStatus === 'connected'
                ? 'Connected'
                : backendStatus === 'checking'
                ? 'Connecting...'
                : 'Disconnected'}
            </Text>
          </View>
        </TouchableOpacity>

        {/* ==================================================================== */}
        {/* GPS / LOCATION PERMISSION STATUS                                     */}
        {/* ==================================================================== */}
        <TouchableOpacity
          activeOpacity={0.8}
          onPress={handleRequestGpsPermission}
          style={[styles.gpsStatusBar, { backgroundColor: themeColors.cardNavyBackground, borderColor: themeColors.cardBorder }]}
          accessible={true}
          accessibilityRole="button"
          accessibilityLabel={`GPS Location Status: ${permissionStatus === 'granted' ? 'Active' : 'Permission Required'}`}
          accessibilityHint="Tap to configure device location permissions"
        >
          <View style={[styles.gpsIconContainer, { backgroundColor: themeColors.isDark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(0, 0, 0, 0.06)' }]}>
            <Ionicons
              name={permissionStatus === 'granted' ? 'location' : 'location-outline'}
              size={18}
              color={permissionStatus === 'granted' ? Colors.success : Colors.warning}
            />
          </View>

          <View style={styles.gpsTextCol}>
            <View style={styles.gpsHeaderRow}>
              <Text style={[styles.gpsStatusLabel, { color: themeColors.textSecondary }]}>GPS LOCATION STATUS</Text>
              <View
                style={[
                  styles.permissionPill,
                  permissionStatus === 'granted'
                    ? styles.pillGranted
                    : styles.pillDenied,
                ]}
              >
                <Text
                  style={[
                    styles.permissionPillText,
                    permissionStatus === 'granted'
                      ? styles.pillTextGranted
                      : styles.pillTextDenied,
                  ]}
                  numberOfLines={1}
                >
                  {permissionStatus === 'granted' ? 'PERMISSION ACTIVE' : 'TAP TO ENABLE'}
                </Text>
              </View>
            </View>

            <Text style={[styles.gpsCoordsText, { color: themeColors.textPrimary }]} numberOfLines={1} ellipsizeMode="tail">
              {currentLocation
                ? `${currentLocation.latitude.toFixed(5)}° N, ${Math.abs(currentLocation.longitude).toFixed(5)}° W • ${currentLocation.address || 'San Francisco, CA'}`
                : '37.78825° N, 122.43240° W • San Francisco, CA'}
            </Text>
          </View>

          <View style={styles.gpsArrowBox}>
            <Ionicons name="chevron-forward" size={16} color={themeColors.textSecondary} />
          </View>
        </TouchableOpacity>

        {/* ==================================================================== */}
        {/* LIVE SOS TRACKING BANNER (Shown while SOS & GPS streaming active)    */}
        {/* ==================================================================== */}
        {isEmergencyActive && (
          <View style={styles.activeSimulationBanner}>
            <View style={styles.activeBannerTop}>
              <View style={styles.activeBannerTitleGroup}>
                <View style={styles.redPulseDot} />
                <Text style={styles.activeBannerTitle}>LIVE SOS TRACKING ACTIVE</Text>
              </View>
              <Text style={styles.activeTimerText}>{formatTimer(elapsedSeconds)}</Text>
            </View>

            {isFetchingGps ? (
              <View style={styles.submittingRow}>
                <ActivityIndicator size="small" color={Colors.white} />
                <Text style={styles.submittingText}>
                  Locking live GPS coordinates &amp; starting tracking link...
                </Text>
              </View>
            ) : isSubmittingAlert ? (
              <View style={styles.submittingRow}>
                <ActivityIndicator size="small" color={Colors.white} />
                <Text style={styles.submittingText}>
                  Broadcasting SOS alert &amp; live GPS stream...
                </Text>
              </View>
            ) : (
              <Text style={styles.activeBannerDesc}>
                {dispatchSummary ||
                  (activeBackendAlertId
                    ? `Active Backend Alert #${activeBackendAlertId} • Live GPS updates streaming every 5s.`
                    : 'Emergency alert active • Streaming live GPS updates every 5s.')}
              </Text>
            )}

            {liveTrackingUrl && (
              <View style={styles.trackingLinkBox}>
                <View style={styles.trackingLinkHeader}>
                  <Ionicons name="radio" size={14} color={Colors.success} />
                  <Text style={styles.trackingLinkLabel}>
                    Shareable Live Tracking Link
                    {liveUpdatesCount > 0 ? ` • ${liveUpdatesCount} GPS updates` : ''}
                  </Text>
                </View>
                <Text style={styles.trackingUrlText} selectable numberOfLines={2}>
                  {liveTrackingUrl}
                </Text>
                <View style={styles.trackingLinkActions}>
                  <TouchableOpacity
                    style={styles.trackingActionBtn}
                    onPress={handleShareTrackingLink}
                    activeOpacity={0.8}
                  >
                    <Ionicons name="share-social" size={14} color={Colors.white} />
                    <Text style={styles.trackingActionBtnText}>Share Link</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.trackingActionBtnSecondary}
                    onPress={() => Linking.openURL(liveTrackingUrl)}
                    activeOpacity={0.8}
                  >
                    <Ionicons name="map" size={14} color={Colors.white} />
                    <Text style={styles.trackingActionBtnText}>Open Live Map</Text>
                  </TouchableOpacity>
                </View>
              </View>
            )}

            <View style={styles.activeActionsRow}>
              <TouchableOpacity
                style={styles.standDownBtn}
                onPress={handleCancelEmergency}
                activeOpacity={0.8}
                accessibilityRole="button"
                accessibilityLabel="End SOS"
              >
                <Ionicons name="stop-circle" size={16} color={Colors.white} />
                <Text style={styles.standDownBtnText}>End SOS</Text>
              </TouchableOpacity>
            </View>
          </View>
        )}

        {/* ==================================================================== */}
        {/* CENTERPIECE: Large Glowing Red Circular SOS Button                    */}
        {/* ==================================================================== */}
        <View style={styles.centerpieceContainer}>
          {/* Concentric Glowing Outer Pulse Ring */}
          <Animated.View
            style={[
              styles.outerGlowRing,
              isEmergencyActive && styles.outerGlowRingActive,
              isEmergencyActive && {
                transform: [{ scale: pulseAnim }],
                opacity: glowAnim,
              },
            ]}
          />

          {/* Concentric Middle Radiant Ring */}
          <Animated.View
            style={[
              styles.middleGlowRing,
              isEmergencyActive && styles.middleGlowRingActive,
              isEmergencyActive && {
                transform: [
                  {
                    scale: pulseAnim.interpolate({
                      inputRange: [1, 1.12],
                      outputRange: [1, 1.06],
                    }),
                  },
                ],
              },
            ]}
          />

          {/* Touchable Glowing Red SOS Button */}
          <TouchableOpacity
            activeOpacity={0.82}
            onPress={handlePressSOS}
            style={[
              styles.sosCircleButton,
              isEmergencyActive && styles.sosCircleButtonActive,
            ]}
            accessible={true}
            accessibilityRole="button"
            accessibilityLabel={
              isEmergencyActive
                ? 'Simulated Emergency Active. Double tap to stand down.'
                : 'Emergency SOS Panic Button. Tap to initiate emergency broadcast countdown.'
            }
            accessibilityHint="Activates simulated emergency SOS broadcast"
          >
            <View style={styles.buttonInnerContent}>
              {isFetchingGps ? (
                <ActivityIndicator size="large" color={Colors.white} />
              ) : (
                <Ionicons
                  name={isEmergencyActive ? 'radio' : 'alert-circle'}
                  size={38}
                  color={Colors.white}
                />
              )}
              <Text
                style={[
                  styles.sosButtonText,
                  isEmergencyActive && styles.sosButtonTextActive,
                ]}
                numberOfLines={1}
                adjustsFontSizeToFit={true}
              >
                {isFetchingGps ? 'GPS...' : isEmergencyActive ? 'ACTIVE' : 'SOS'}
              </Text>
              <Text
                style={styles.sosButtonSub}
                numberOfLines={1}
                adjustsFontSizeToFit={true}
              >
                {isFetchingGps
                  ? 'LOCATING'
                  : isEmergencyActive
                  ? 'SIMULATING'
                  : 'TOUCH FOR HELP'}
              </Text>
            </View>
          </TouchableOpacity>
        </View>

        {/* ==================================================================== */}
        {/* PROMINENT TEXT: "Press for Emergency"                                */}
        {/* ==================================================================== */}
        <View style={styles.instructionBlock}>
          <Text style={[styles.pressForEmergencyText, { color: themeColors.textPrimary }]}>Press for Emergency</Text>
          <Text style={[styles.instructionSubtext, { color: themeColors.textSecondary }]}>
            {isFetchingGps
              ? 'Fetching live GPS location & preparing emergency SMS...'
              : isEmergencyActive
              ? 'Tap button to stand down simulation • You are safe'
              : 'Tap to initiate 5-second countdown • Sends SMS & logs SOS'}
          </Text>
        </View>

        {/* ==================================================================== */}
        {/* DIRECT EMERGENCY HELPLINE: Call 112                                  */}
        {/* ==================================================================== */}
        <TouchableOpacity
          activeOpacity={0.82}
          onPress={callEmergency112}
          style={[
            styles.call112Button,
            {
              backgroundColor: themeColors.isDark ? '#142042' : '#FEF2F2',
              borderColor: themeColors.emergencyPrimary,
            },
          ]}
          accessible={true}
          accessibilityRole="button"
          accessibilityLabel="Call 112 Emergency Helpline"
          accessibilityHint="Opens the native phone dialer pre-filled with 112"
        >
          <View style={styles.call112Left}>
            <View style={styles.call112IconBadge}>
              <Ionicons name="call" size={20} color={Colors.white} />
            </View>
            <View style={styles.call112TextGroup}>
              <Text style={[styles.call112Title, { color: themeColors.textPrimary }]}>
                Call 112 (Emergency Helpline)
              </Text>
              <Text style={[styles.call112Subtitle, { color: themeColors.textSecondary }]}>
                Direct dial national emergency services
              </Text>
            </View>
          </View>
          <View style={styles.call112DialPill}>
            <Text style={styles.call112DialPillText}>DIAL 112</Text>
          </View>
        </TouchableOpacity>

        {/* ==================================================================== */}
        {/* DIRECT POLICE EMERGENCY ACTION: Call Police (100)                    */}
        {/* ==================================================================== */}
        <TouchableOpacity
          activeOpacity={0.82}
          onPress={callPolice100}
          style={[
            styles.call100Button,
            {
              backgroundColor: themeColors.isDark ? '#101D3D' : '#FEF2F2',
              borderColor: themeColors.emergencyPrimary,
            },
          ]}
          accessible={true}
          accessibilityRole="button"
          accessibilityLabel="Call Police (100)"
          accessibilityHint="Prompts confirmation before opening the phone dialer for Police emergency 100"
        >
          <View style={styles.call100IconBadge}>
            <Ionicons name="shield-checkmark" size={18} color={Colors.white} />
          </View>
          <Text
            style={[styles.call100ButtonText, { color: themeColors.textPrimary }]}
            numberOfLines={1}
          >
            Call Police (100)
          </Text>
        </TouchableOpacity>

        {/* ==================================================================== */}
        {/* NEAREST POLICE STATION CARD (Overpass 5km + Haversine + Google Maps) */}
        {/* ==================================================================== */}
        {(nearestPolice || isLoadingNearestPolice) && (
          <NearestPoliceCard
            station={nearestPolice}
            isLoading={isLoadingNearestPolice}
            themeColors={themeColors}
            onRetry={
              currentLocation
                ? () => loadNearestPolice(currentLocation.latitude, currentLocation.longitude)
                : undefined
            }
          />
        )}

        {/* ==================================================================== */}
        {/* EMERGENCY PLAN: Setup Checklist & Readiness Status                   */}
        {/* ==================================================================== */}
        <EmergencyPlanSection />

        {/* ==================================================================== */}
        {/* SHORTCUTS: Emergency Contacts, Live Location, Alert History          */}
        {/* ==================================================================== */}
        <View style={styles.shortcutsSection}>
          <Text style={[styles.sectionHeaderTitle, { color: themeColors.textSecondary }]}>QUICK SAFETY SHORTCUTS</Text>

          <View style={styles.shortcutsGrid}>
            {/* Shortcut 1: Emergency Contacts */}
            <TouchableOpacity
              style={[styles.shortcutCard, { backgroundColor: themeColors.cardNavyBackground, borderColor: themeColors.cardBorder }]}
              activeOpacity={0.75}
              onPress={() => router.push('/(tabs)/contacts')}
              accessible={true}
              accessibilityRole="button"
              accessibilityLabel={`Emergency Contacts, ${contacts.length} contacts configured`}
            >
              <View style={[styles.shortcutIconBox, { backgroundColor: '#0D3B66' }]}>
                <Ionicons name="people" size={22} color={Colors.white} />
              </View>
              <View style={styles.shortcutTextCol}>
                <Text style={[styles.shortcutTitle, { color: themeColors.textPrimary }]}>Emergency Contacts</Text>
                <Text style={[styles.shortcutSub, { color: themeColors.textSecondary }]} numberOfLines={1}>
                  {contacts.length === 0
                    ? 'No Contacts Saved'
                    : `${contacts.length} Contact${contacts.length === 1 ? '' : 's'} Configured`}
                </Text>
              </View>
              <View style={styles.shortcutArrow}>
                <Ionicons name="chevron-forward" size={16} color={themeColors.textSecondary} />
              </View>
            </TouchableOpacity>

            {/* Shortcut 2: Live Location */}
            <TouchableOpacity
              style={[styles.shortcutCard, { backgroundColor: themeColors.cardNavyBackground, borderColor: themeColors.cardBorder }]}
              activeOpacity={0.75}
              onPress={() => router.push('/(tabs)/location')}
              accessible={true}
              accessibilityRole="button"
              accessibilityLabel="Live Location, Real-Time GPS Radar"
            >
              <View style={[styles.shortcutIconBox, { backgroundColor: '#034078' }]}>
                <Ionicons name="radio" size={22} color={Colors.white} />
              </View>
              <View style={styles.shortcutTextCol}>
                <Text style={[styles.shortcutTitle, { color: themeColors.textPrimary }]}>Live Location</Text>
                <Text style={[styles.shortcutSub, { color: themeColors.textSecondary }]} numberOfLines={1}>Real-Time GPS Radar</Text>
              </View>
              <View style={styles.shortcutArrow}>
                <Ionicons name="chevron-forward" size={16} color={themeColors.textSecondary} />
              </View>
            </TouchableOpacity>

            {/* Shortcut 3: Alert History */}
            <TouchableOpacity
              style={[styles.shortcutCard, { backgroundColor: themeColors.cardNavyBackground, borderColor: themeColors.cardBorder }]}
              activeOpacity={0.75}
              onPress={() => router.push('/(tabs)/history')}
              accessible={true}
              accessibilityRole="button"
              accessibilityLabel={`Alert History, ${history.length} records archived`}
            >
              <View style={[styles.shortcutIconBox, { backgroundColor: '#1E293B' }]}>
                <Ionicons name="time" size={22} color={Colors.white} />
              </View>
              <View style={styles.shortcutTextCol}>
                <Text style={[styles.shortcutTitle, { color: themeColors.textPrimary }]}>Alert History</Text>
                <Text style={[styles.shortcutSub, { color: themeColors.textSecondary }]} numberOfLines={1}>
                  {history.length === 0
                    ? 'No Incidents Logged'
                    : `${history.length} Record${history.length === 1 ? '' : 's'} Archived`}
                </Text>
              </View>
              <View style={styles.shortcutArrow}>
                <Ionicons name="chevron-forward" size={16} color={themeColors.textSecondary} />
              </View>
            </TouchableOpacity>
          </View>
        </View>

        {/* Footer Dispatch Notice */}
        <View style={styles.footerNoteBox}>
          <Ionicons name="information-circle-outline" size={16} color={Colors.slate400} />
          <Text style={styles.footerNoteText}>
            Live SOS Tracking • Emergency SMS, WhatsApp alerts &amp; 112 dialer ready.
          </Text>
        </View>
      </ScrollView>

      {/* ==================================================================== */}
      {/* 5-SECOND COUNTDOWN MODAL WITH CANCEL BUTTON                          */}
      {/* ==================================================================== */}
      <CountdownModal
        visible={isCountingDown}
        countdown={countdownValue}
        onCancel={handleCancelCountdown}
        onInstantTrigger={handleInstantTrigger}
      />

      {/* ==================================================================== */}
      {/* DEMO ALERT CONFIRMATION MODAL                                        */}
      {/* ==================================================================== */}
      <AlertConfirmationModal
        visible={isConfirmationModalVisible}
        alertRecord={createdAlertRecord}
        contactsCount={contacts.length}
        onViewHistory={() => {
          setIsConfirmationModalVisible(false);
          router.push('/(tabs)/history');
        }}
        onDismiss={() => {
          setIsConfirmationModalVisible(false);
        }}
      />
    </SafeAreaView>
  );
}

// ============================================================================
// Premium Dark Navy Theme Styles (Responsive for Android Phones)
// ============================================================================
const styles = StyleSheet.create({
  safeContainer: {
    flex: 1,
    backgroundColor: Colors.navy[900], // Premium Midnight Navy (#0A1128)
  },
  scrollContent: {
    paddingHorizontal: 20,
    paddingTop: Platform.OS === 'android' ? 14 : 10,
    paddingBottom: 130,
  },

  // 1. Branding Header
  brandContainer: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 16,
  },
  brandTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  logoBadge: {
    width: 40,
    height: 40,
    borderRadius: 12,
    backgroundColor: Colors.emergency.primary,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 10,
    shadowColor: Colors.emergency.primary,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.4,
    shadowRadius: 8,
    elevation: 4,
  },
  brandTextGroup: {
    justifyContent: 'center',
  },
  brandTitle: {
    fontSize: 22,
    fontWeight: '900',
    color: Colors.white,
    letterSpacing: -0.5,
  },
  brandAccent: {
    color: Colors.emergency.light,
  },
  tagline: {
    fontSize: 12,
    fontWeight: '600',
    color: Colors.slate400,
    marginTop: 1,
    letterSpacing: 0.2,
  },
  demoModeBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(56, 189, 248, 0.12)',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: 'rgba(56, 189, 248, 0.3)',
  },
  demoDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: '#38BDF8',
    marginRight: 5,
  },
  demoModeText: {
    fontSize: 9,
    fontWeight: '800',
    color: '#38BDF8',
    letterSpacing: 0.8,
  },

  // 1b. Backend Connection Status Bar
  backendStatusBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#0A173B',
    borderRadius: 12,
    paddingVertical: 8,
    paddingHorizontal: 12,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.07)',
    gap: 8,
  },
  backendStatusLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flex: 1,
    minWidth: 0,
  },
  backendStatusTitle: {
    fontSize: 11,
    fontWeight: '800',
    color: Colors.white,
  },
  backendUrlText: {
    fontSize: 10,
    color: Colors.slate400,
    fontFamily: Platform.OS === 'android' ? 'monospace' : 'Menlo',
    flexShrink: 1,
  },
  backendStatusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
    flexShrink: 0,
    gap: 5,
  },
  backendPillConnected: {
    backgroundColor: 'rgba(16, 185, 129, 0.15)',
    borderWidth: 1,
    borderColor: 'rgba(16, 185, 129, 0.3)',
  },
  backendPillDisconnected: {
    backgroundColor: 'rgba(239, 68, 68, 0.15)',
    borderWidth: 1,
    borderColor: 'rgba(239, 68, 68, 0.3)',
  },
  backendStatusDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  backendDotConnected: {
    backgroundColor: Colors.success,
  },
  backendDotDisconnected: {
    backgroundColor: Colors.emergency.primary,
  },
  backendPillText: {
    fontSize: 9,
    fontWeight: '800',
    letterSpacing: 0.4,
  },
  backendTextConnected: {
    color: Colors.success,
  },
  backendTextDisconnected: {
    color: Colors.emergency.light,
  },

  // 2. GPS Location Status Bar
  gpsStatusBar: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#0D1B3E',
    borderRadius: 14,
    padding: 12,
    marginBottom: 16,
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.08)',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.2,
    shadowRadius: 4,
    elevation: 2,
    gap: 8,
  },
  gpsIconContainer: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: 'rgba(255, 255, 255, 0.08)',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  gpsTextCol: {
    flex: 1,
    minWidth: 0,
  },
  gpsHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginBottom: 2,
  },
  gpsStatusLabel: {
    fontSize: 10,
    fontWeight: '800',
    color: Colors.slate400,
    letterSpacing: 0.6,
    flexShrink: 1,
  },
  permissionPill: {
    paddingHorizontal: 7,
    paddingVertical: 2.5,
    borderRadius: 6,
    flexShrink: 0,
  },
  pillGranted: {
    backgroundColor: 'rgba(16, 185, 129, 0.15)',
  },
  pillDenied: {
    backgroundColor: 'rgba(245, 158, 11, 0.15)',
  },
  permissionPillText: {
    fontSize: 9,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  pillTextGranted: {
    color: Colors.success,
  },
  pillTextDenied: {
    color: Colors.warning,
  },
  gpsCoordsText: {
    fontSize: 12,
    color: Colors.white,
    fontWeight: '600',
    marginTop: 1,
  },
  gpsArrowBox: {
    flexShrink: 0,
    marginLeft: 4,
  },

  // 3. Active Emergency Simulation Banner
  activeSimulationBanner: {
    width: '100%',
    backgroundColor: 'rgba(220, 38, 38, 0.16)',
    borderWidth: 1.5,
    borderColor: Colors.emergency.primary,
    borderRadius: 16,
    padding: 16,
    marginVertical: 12,
    gap: 10,
  },
  activeBannerTop: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  activeBannerTitleGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 1,
    minWidth: 0,
  },
  redPulseDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: Colors.emergency.primary,
    marginRight: 6,
    flexShrink: 0,
  },
  activeBannerTitle: {
    color: Colors.emergency.light,
    fontSize: 12,
    fontWeight: '900',
    letterSpacing: 0.5,
    lineHeight: 17,
    flexShrink: 1,
  },
  activeTimerText: {
    color: Colors.white,
    fontFamily: 'monospace',
    fontSize: 14,
    fontWeight: '900',
    flexShrink: 0,
  },
  activeBannerDesc: {
    color: Colors.slate200,
    fontSize: 12,
    lineHeight: 18,
    flexShrink: 1,
  },
  submittingRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 8,
    backgroundColor: 'rgba(255, 255, 255, 0.08)',
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 10,
  },
  submittingText: {
    fontSize: 12,
    fontWeight: '700',
    lineHeight: 17,
    color: Colors.white,
    flex: 1,
    flexShrink: 1,
  },
  activeActionsRow: {
    width: '100%',
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    marginTop: 2,
  },
  trackingLinkBox: {
    width: '100%',
    backgroundColor: 'rgba(15, 23, 42, 0.78)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.25)',
    borderRadius: 12,
    padding: 12,
    gap: 8,
  },
  trackingLinkHeader: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 6,
  },
  trackingLinkLabel: {
    color: '#CBD5E1',
    fontSize: 11,
    fontWeight: '700',
    lineHeight: 16,
    flexShrink: 1,
  },
  trackingUrlText: {
    color: '#38BDF8',
    fontSize: 12,
    fontWeight: '600',
    lineHeight: 17,
    flexShrink: 1,
  },
  trackingLinkActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 8,
  },
  trackingActionBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: '#0284C7',
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderRadius: 8,
  },
  trackingActionBtnSecondary: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: '#1E293B',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.35)',
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderRadius: 8,
  },
  trackingActionBtnText: {
    color: Colors.white,
    fontSize: 11,
    fontWeight: '700',
  },
  standDownBtn: {
    backgroundColor: Colors.emergency.primary,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'center',
    minWidth: 160,
    paddingVertical: 10,
    paddingHorizontal: 18,
    borderRadius: 10,
  },
  standDownBtnText: {
    color: Colors.white,
    fontSize: 11,
    fontWeight: '800',
    marginLeft: 6,
    letterSpacing: 0.5,
  },

  // 4. Centerpiece Glowing Red Circular SOS Button
  centerpieceContainer: {
    width: '100%',
    height: 260,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
    marginVertical: 12,
    overflow: 'hidden',
  },
  outerGlowRing: {
    position: 'absolute',
    width: 250,
    height: 250,
    borderRadius: 125,
    backgroundColor: 'rgba(220, 38, 38, 0.08)',
  },
  outerGlowRingActive: {
    backgroundColor: 'rgba(220, 38, 38, 0.2)',
  },
  middleGlowRing: {
    position: 'absolute',
    width: 216,
    height: 216,
    borderRadius: 108,
    backgroundColor: 'rgba(220, 38, 38, 0.16)',
  },
  middleGlowRingActive: {
    backgroundColor: 'rgba(220, 38, 38, 0.32)',
  },
  sosCircleButton: {
    width: 182,
    height: 182,
    borderRadius: 91,
    backgroundColor: Colors.emergency.primary, // #DC2626
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 4,
    borderColor: 'rgba(255, 255, 255, 0.3)',
    shadowColor: Colors.emergency.primary,
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.65,
    shadowRadius: 20,
    elevation: 12,
  },
  sosCircleButtonActive: {
    backgroundColor: Colors.emergency.dark,
    borderColor: Colors.emergency.light,
  },
  buttonInnerContent: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  sosButtonText: {
    fontSize: 42,
    fontWeight: '900',
    color: Colors.white,
    letterSpacing: 2,
    lineHeight: 46,
    marginTop: 2,
  },
  sosButtonTextActive: {
    fontSize: 26,
    letterSpacing: 1.5,
    lineHeight: 30,
  },
  sosButtonSub: {
    fontSize: 10,
    fontWeight: '800',
    color: 'rgba(255, 255, 255, 0.85)',
    letterSpacing: 0.8,
    marginTop: 2,
    paddingHorizontal: 8,
  },

  // 5. Text Below Button: "Press for Emergency"
  instructionBlock: {
    alignItems: 'center',
    marginBottom: 18,
  },
  pressForEmergencyText: {
    fontSize: 20,
    fontWeight: '800',
    color: Colors.white,
    letterSpacing: 0.5,
  },
  instructionSubtext: {
    fontSize: 12,
    color: Colors.slate400,
    marginTop: 4,
    lineHeight: 18,
    textAlign: 'center',
    flexShrink: 1,
    paddingHorizontal: 8,
  },

  // 5b. Call 112 (Emergency Helpline) & Call Police (100) Buttons
  call112Button: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#142042',
    borderWidth: 1.5,
    borderColor: Colors.emergency.light,
    borderRadius: 16,
    paddingVertical: 14,
    paddingHorizontal: 16,
    shadowColor: Colors.emergency.primary,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.25,
    shadowRadius: 8,
    elevation: 4,
  },
  call100Button: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#101D3D',
    borderWidth: 1.5,
    borderColor: Colors.emergency.primary,
    borderRadius: 16,
    paddingVertical: 14,
    paddingHorizontal: 20,
    marginTop: 12,
    marginBottom: 24,
    gap: 10,
    shadowColor: Colors.emergency.primary,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.22,
    shadowRadius: 8,
    elevation: 4,
  },
  call100IconBadge: {
    width: 32,
    height: 32,
    borderRadius: 10,
    backgroundColor: Colors.emergency.primary,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  call100ButtonText: {
    fontSize: 15,
    fontWeight: '800',
    color: Colors.white,
    letterSpacing: 0.3,
    textAlign: 'center',
    flexShrink: 1,
  },
  call112Left: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
    minWidth: 0,
    marginRight: 10,
  },
  call112IconBadge: {
    width: 42,
    height: 42,
    borderRadius: 12,
    backgroundColor: Colors.emergency.primary,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
    flexShrink: 0,
  },
  call112TextGroup: {
    flex: 1,
    minWidth: 0,
  },
  call112Title: {
    fontSize: 15,
    fontWeight: '800',
    color: Colors.white,
  },
  call112Subtitle: {
    fontSize: 11,
    fontWeight: '600',
    color: Colors.slate400,
    marginTop: 2,
  },
  call112DialPill: {
    backgroundColor: Colors.emergency.primary,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 10,
    flexShrink: 0,
  },
  call112DialPillText: {
    fontSize: 11,
    fontWeight: '900',
    color: Colors.white,
    letterSpacing: 0.6,
  },

  // 6. Safety Shortcuts Section
  shortcutsSection: {
    width: '100%',
    marginBottom: 16,
  },
  sectionHeaderTitle: {
    fontSize: 11,
    fontWeight: '800',
    color: Colors.slate400,
    letterSpacing: 0.8,
    marginBottom: 12,
  },
  shortcutsGrid: {
    gap: 10,
  },
  shortcutCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#0D1B3E', // elevated card background
    paddingVertical: 14,
    paddingHorizontal: 16,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.08)',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.15,
    shadowRadius: 6,
    elevation: 2,
  },
  shortcutIconBox: {
    width: 44,
    height: 44,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 14,
    flexShrink: 0,
  },
  shortcutTextCol: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'column',
    alignItems: 'flex-start',
    gap: 3,
    justifyContent: 'center',
  },
  shortcutTitle: {
    fontSize: 15,
    fontWeight: '800',
    color: Colors.white,
  },
  shortcutSub: {
    fontSize: 12,
    color: Colors.slate400,
  },
  shortcutArrow: {
    marginLeft: 12,
    flexShrink: 0,
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: 'rgba(255, 255, 255, 0.05)',
    alignItems: 'center',
    justifyContent: 'center',
  },

  // 7. Footer Note Box
  footerNoteBox: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 12,
    paddingHorizontal: 16,
    gap: 6,
  },
  footerNoteText: {
    fontSize: 11,
    color: Colors.slate400,
    lineHeight: 16,
    textAlign: 'center',
    flexShrink: 1,
  },
});
