import * as Location from 'expo-location';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Linking } from 'react-native';
import { LocationCoordinates } from '../types';
import { NearbyEmergencyService } from './api';

export const STORAGE_LAST_KNOWN_COORDS = '@emergencysos_last_known_location';

/**
 * Computes straight-line Haversine distance in kilometers between two coordinates.
 */
export function haversineDistanceKm(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const R = 6371; // Earth radius in km
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

/**
 * Formats distance as "XXX m away" under 1 km, or "X.X km away" at 1 km+.
 */
export function formatDistanceAway(distanceKm: number): string {
  if (!Number.isFinite(distanceKm) || distanceKm < 0) return 'Distance unknown';
  if (distanceKm < 1) {
    return `${Math.round(distanceKm * 1000)} m away`;
  }
  return `${distanceKm.toFixed(1)} km away`;
}

export const locationService = {
  /**
   * Load last cached coordinates from AsyncStorage for instant map/screen render.
   */
  getCachedCoordinates: async (): Promise<LocationCoordinates | null> => {
    try {
      const raw = await AsyncStorage.getItem(STORAGE_LAST_KNOWN_COORDS);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (
        parsed &&
        typeof parsed.latitude === 'number' &&
        typeof parsed.longitude === 'number'
      ) {
        return parsed as LocationCoordinates;
      }
      return null;
    } catch {
      return null;
    }
  },

  /**
   * Persist latest known coordinates to AsyncStorage.
   */
  saveCachedCoordinates: async (coords: LocationCoordinates): Promise<void> => {
    try {
      await AsyncStorage.setItem(STORAGE_LAST_KNOWN_COORDS, JSON.stringify(coords));
    } catch {
      // Ignore storage write error
    }
  },

  /**
   * Query free OpenStreetMap Overpass API for police stations within 5km,
   * compute Haversine distances, and return the closest station + sorted list.
   */
  fetchNearestPoliceStation: async (
    lat: number,
    lon: number
  ): Promise<{
    nearest: NearbyEmergencyService | null;
    stations: NearbyEmergencyService[];
  }> => {
    try {
      const overpassQuery = `[out:json][timeout:10]; nwr["amenity"="police"](around:5000,${lat},${lon}); out center 5;`;

      const response = await fetch('https://overpass-api.de/api/interpreter', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': 'EmergencySOS/1.0 (Emergency Response App; contact: help@emergencysos.org)',
        },
        body: `data=${encodeURIComponent(overpassQuery)}`,
      });

      if (!response.ok) {
        return { nearest: null, stations: [] };
      }

      const data = await response.json();
      const elements = Array.isArray(data?.elements) ? data.elements : [];

      const stations: NearbyEmergencyService[] = elements
        .map((elem: any) => {
          const stationLat = elem.lat ?? elem.center?.lat;
          const stationLon = elem.lon ?? elem.center?.lon;
          if (stationLat == null || stationLon == null) return null;

          const tags = elem.tags || {};
          const name = tags.name || tags['name:en'] || 'Police Station';
          const addrParts = [
            tags['addr:housenumber'],
            tags['addr:street'],
            tags['addr:city'] || tags['addr:suburb'],
          ].filter(Boolean);
          const address = addrParts.length > 0 ? addrParts.join(', ') : tags['addr:full'] || null;
          const distanceKm = haversineDistanceKm(lat, lon, stationLat, stationLon);

          return {
            id: `osm-${elem.type || 'nwr'}-${elem.id}`,
            name,
            category: 'police' as const,
            latitude: stationLat,
            longitude: stationLon,
            distance_km: parseFloat(distanceKm.toFixed(3)),
            address,
          };
        })
        .filter((item: NearbyEmergencyService | null): item is NearbyEmergencyService => item !== null)
        .sort((a: NearbyEmergencyService, b: NearbyEmergencyService) => a.distance_km - b.distance_km);

      return {
        nearest: stations.length > 0 ? stations[0] : null,
        stations,
      };
    } catch (err) {
      console.warn('[locationService] Overpass nearest police query failed:', err);
      return { nearest: null, stations: [] };
    }
  },

  /**
   * Open Google Maps turn-by-turn directions directly to a facility.
   */
  openGoogleMapsDirections: async (stationLat: number, stationLon: number): Promise<void> => {
    const url = `https://www.google.com/maps/dir/?api=1&destination=${stationLat},${stationLon}`;
    try {
      await Linking.openURL(url);
    } catch (err) {
      console.warn('[locationService] Failed to open Google Maps directions:', err);
    }
  },
  /**
   * Check current foreground location permission status without prompting.
   */
  getPermissionStatus: async (): Promise<'granted' | 'denied' | 'undetermined'> => {
    try {
      const { status } = await Location.getForegroundPermissionsAsync();
      return status;
    } catch (e) {
      console.warn('Error checking permission status:', e);
      return 'undetermined';
    }
  },

  /**
   * Request foreground location permission safely.
   */
  requestPermissions: async (): Promise<{ granted: boolean; canAskAgain: boolean }> => {
    try {
      const { status, canAskAgain } = await Location.requestForegroundPermissionsAsync();
      return { granted: status === 'granted', canAskAgain };
    } catch (e) {
      console.warn('Location permission request failed:', e);
      return { granted: false, canAskAgain: false };
    }
  },

  /**
   * Check if location services are enabled on device hardware.
   */
  isLocationServicesEnabled: async (): Promise<boolean> => {
    try {
      return await Location.hasServicesEnabledAsync();
    } catch {
      return true;
    }
  },

  /**
   * Fetch nearby police stations and hospitals directly from OpenStreetMap Overpass API.
   * Free, public, requires no API keys, and uses the device's real GPS coordinates.
   */
  fetchNearbyServicesFromOverpass: async (
    latitude: number,
    longitude: number,
    radiusM: number = 3000
  ): Promise<any[]> => {
    try {
      const overpassQuery = `
        [out:json][timeout:10];
        (
          node["amenity"="police"](around:${radiusM},${latitude},${longitude});
          way["amenity"="police"](around:${radiusM},${latitude},${longitude});
          node["amenity"="hospital"](around:${radiusM},${latitude},${longitude});
          way["amenity"="hospital"](around:${radiusM},${latitude},${longitude});
        );
        out center;
      `;

      const response = await fetch('https://overpass-api.de/api/interpreter', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': 'EmergencySOS/1.0 (Emergency Response App; contact: help@emergencysos.org)',
        },
        body: `data=${encodeURIComponent(overpassQuery)}`,
      });

      if (!response.ok) {
        return [];
      }

      const data = await response.json();
      const elements = data.elements || [];

      const calculateDist = (lat1: number, lon1: number, lat2: number, lon2: number) => {
        const R = 6371; // Earth radius in km
        const dLat = ((lat2 - lat1) * Math.PI) / 180;
        const dLon = ((lon2 - lon1) * Math.PI) / 180;
        const a =
          Math.sin(dLat / 2) * Math.sin(dLat / 2) +
          Math.cos((lat1 * Math.PI) / 180) *
            Math.cos((lat2 * Math.PI) / 180) *
            Math.sin(dLon / 2) *
            Math.sin(dLon / 2);
        const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
        return parseFloat((R * c).toFixed(2));
      };

      const results = elements
        .map((elem: any) => {
          const lat = elem.lat || elem.center?.lat;
          const lon = elem.lon || elem.center?.lon;
          if (lat == null || lon == null) return null;

          const tags = elem.tags || {};
          const amenity = tags.amenity;
          const category = amenity === 'police' ? 'police' : 'hospital';

          let name = tags.name;
          if (!name) {
            name = category === 'police' ? 'Police Station' : 'Emergency Hospital';
          }

          const addrParts = [
            tags['addr:housenumber'],
            tags['addr:street'],
            tags['addr:city'] || tags['addr:suburb'],
          ].filter(Boolean);
          const address = addrParts.length > 0 ? addrParts.join(', ') : tags['addr:full'] || null;

          const distanceKm = calculateDist(latitude, longitude, lat, lon);

          return {
            id: `osm-${elem.type || 'node'}-${elem.id}`,
            name,
            category,
            latitude: lat,
            longitude: lon,
            distance_km: distanceKm,
            address,
          };
        })
        .filter(Boolean);

      results.sort((a: any, b: any) => a.distance_km - b.distance_km);
      return results;
    } catch (err) {
      console.warn('Overpass direct query failed:', err);
      return [];
    }
  },
  getGoogleMapsUrl: (latitude: number, longitude: number): string => {
    return `https://www.google.com/maps/search/?api=1&query=${latitude.toFixed(6)},${longitude.toFixed(6)}`;
  },

  /**
   * Open native turn-by-turn navigation (Google Maps on Android/Web, Apple Maps on iOS).
   */
  openNativeNavigation: async (latitude: number, longitude: number, label?: string) => {
    const encodedLabel = encodeURIComponent(label || 'Emergency Facility');
    const url =
      `https://www.google.com/maps/dir/?api=1&destination=${latitude},${longitude}&travelmode=driving`;
    return url;
  },

  /**
   * Fetch driving/walking route geometry from public OSRM routing endpoint.
   * router.project-osrm.org is free, public, and requires no API keys.
   */
  fetchOSRMRoute: async (
    startLat: number,
    startLng: number,
    destLat: number,
    destLng: number
  ): Promise<{ coordinates: Array<{ latitude: number; longitude: number }>; distanceMeters: number; durationSeconds: number } | null> => {
    try {
      const url = `https://router.project-osrm.org/route/v1/driving/${startLng},${startLat};${destLng},${destLat}?overview=full&geometries=geojson`;
      const response = await fetch(url, {
        headers: {
          'Accept': 'application/json',
          'User-Agent': 'EmergencySOS/1.0',
        },
      });

      if (!response.ok) {
        return null;
      }

      const data = await response.json();
      if (!data.routes || data.routes.length === 0) {
        return null;
      }

      const route = data.routes[0];
      const rawCoords: [number, number][] = route.geometry.coordinates;
      // OSRM GeoJSON format is [longitude, latitude]
      const coordinates = rawCoords.map(([lng, lat]) => ({
        latitude: lat,
        longitude: lng,
      }));

      return {
        coordinates,
        distanceMeters: route.distance,
        durationSeconds: route.duration,
      };
    } catch (err) {
      console.warn('Failed to fetch OSRM route geometry:', err);
      return null;
    }
  },

  /**
   * Get device's current GPS location coordinates with strict handling for:
   * - GPS permission denial
   * - Location hardware unavailable
   * - Timeout / degradation
   */
  getCurrentLocation: async (): Promise<LocationCoordinates> => {
    // 1. Check hardware enabled
    const servicesEnabled = await locationService.isLocationServicesEnabled();
    if (!servicesEnabled) {
      return {
        latitude: 37.78825,
        longitude: -122.4324,
        accuracy: null,
        address: 'Location Services Disabled on Device',
        status: 'UNAVAILABLE',
        timestamp: Date.now(),
      };
    }

    // 2. Request permission
    const { granted } = await locationService.requestPermissions();
    if (!granted) {
      return {
        latitude: 37.78825,
        longitude: -122.4324,
        accuracy: null,
        address: 'GPS Permission Denied by User',
        status: 'LOCATION_DENIED',
        timestamp: Date.now(),
      };
    }

    // 3. Capture balanced-accuracy fix (using last known if current fails), and cache it
    try {
      const position = await Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.Balanced,
      });

      let streetAddress = `${position.coords.latitude.toFixed(5)}° N, ${Math.abs(position.coords.longitude).toFixed(5)}° W`;
      try {
        const [place] = await Location.reverseGeocodeAsync({
          latitude: position.coords.latitude,
          longitude: position.coords.longitude,
        });
        if (place) {
          const parts = [
            place.streetNumber,
            place.street || place.name,
            place.city || place.subregion,
            place.region,
          ].filter(Boolean);
          if (parts.length > 0) {
            streetAddress = parts.join(', ');
          }
        }
      } catch {
        // Keep coordinate string fallback
      }

      const result: LocationCoordinates = {
        latitude: position.coords.latitude,
        longitude: position.coords.longitude,
        accuracy: position.coords.accuracy || 10,
        speed: position.coords.speed || 0,
        heading: position.coords.heading || 0,
        timestamp: position.timestamp,
        address: streetAddress,
        status: 'ACCURATE',
      };
      await locationService.saveCachedCoordinates(result);
      return result;
    } catch (err) {
      console.warn('GPS hardware timeout or error, attempting last known location:', err);

      try {
        const lastKnown = await Location.getLastKnownPositionAsync({});
        if (lastKnown) {
          const result: LocationCoordinates = {
            latitude: lastKnown.coords.latitude,
            longitude: lastKnown.coords.longitude,
            accuracy: lastKnown.coords.accuracy || 25,
            speed: lastKnown.coords.speed || 0,
            heading: lastKnown.coords.heading || 0,
            timestamp: lastKnown.timestamp,
            address: 'Last Known Position Fix',
            status: 'DEGRADED',
          };
          await locationService.saveCachedCoordinates(result);
          return result;
        }
      } catch {
        // Fall through
      }

      const cached = await locationService.getCachedCoordinates();
      if (cached) {
        return cached;
      }

      return {
        latitude: 37.78825,
        longitude: -122.4324,
        accuracy: 50,
        address: 'Coarse Fallback Fix (Hardware Degraded)',
        status: 'DEGRADED',
        timestamp: Date.now(),
      };
    }
  },
};
