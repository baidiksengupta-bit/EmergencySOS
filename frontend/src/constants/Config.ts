const DEFAULT_API_BASE_URL = 'https://emergencysos-api.onrender.com';

const rawEnvUrl = process.env.EXPO_PUBLIC_API_BASE_URL;

export const Config = {
  API_BASE_URL:
    rawEnvUrl && rawEnvUrl.trim().length > 0
      ? rawEnvUrl.trim()
      : DEFAULT_API_BASE_URL,
  DEFAULT_TIMEOUT_MS: 5000,
  GPS_POLL_INTERVAL_MS: 5000,
  APP_NAME: 'EmergencySOS',
};
