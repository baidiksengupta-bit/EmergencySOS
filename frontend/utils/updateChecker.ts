import Constants from 'expo-constants';

export const GITHUB_LATEST_RELEASE_API =
  'https://api.github.com/repos/baidiksengupta-bit/EmergencySOS/releases/latest';

export interface ReleaseUpdateInfo {
  hasUpdate: boolean;
  currentVersion: string;
  latestVersion: string;
  releaseNotes: string;
  apkUrl: string;
}

/**
 * Returns the currently installed app version from Expo config (e.g. "1.1.3"),
 * stripping any accidental leading "v".
 */
export function getInstalledVersion(): string {
  const raw = Constants.expoConfig?.version;
  if (typeof raw === 'string' && raw.trim().length > 0) {
    return raw.trim().replace(/^v/i, '');
  }
  return '1.1.3';
}

/**
 * Compares two semantic version strings (major.minor.patch).
 * Returns > 0 if `a > b`, 0 if equal, < 0 if `a < b`.
 */
export function compareVersions(a: string, b: string): number {
  const parseParts = (ver: string): [number, number, number] => {
    const clean = ver.trim().replace(/^v/i, '').split('-')[0];
    const parts = clean.split('.').map((p) => {
      const digits = p.replace(/[^0-9].*$/, '');
      const num = parseInt(digits, 10);
      return Number.isFinite(num) ? num : 0;
    });
    return [parts[0] || 0, parts[1] || 0, parts[2] || 0];
  };

  const [aMaj, aMin, aPatch] = parseParts(a);
  const [bMaj, bMin, bPatch] = parseParts(b);

  if (aMaj !== bMaj) return aMaj - bMaj;
  if (aMin !== bMin) return aMin - bMin;
  return aPatch - bPatch;
}

/**
 * Queries GitHub Releases for the latest EmergencySOS release with a 6s timeout,
 * compares semver against getInstalledVersion(), and extracts the .apk download URL.
 */
export async function checkLatestRelease(): Promise<ReleaseUpdateInfo> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 6000);

  try {
    const response = await fetch(GITHUB_LATEST_RELEASE_API, {
      method: 'GET',
      headers: {
        Accept: 'application/vnd.github+json',
      },
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new Error(`GitHub API returned status ${response.status}`);
    }

    const data = await response.json();
    const currentVersion = getInstalledVersion();
    const latestVersion =
      typeof data?.tag_name === 'string'
        ? data.tag_name.trim().replace(/^v/i, '')
        : currentVersion;

    const assets = Array.isArray(data?.assets) ? data.assets : [];
    const apkAsset = assets.find(
      (asset: any) =>
        typeof asset?.name === 'string' &&
        asset.name.toLowerCase().endsWith('.apk') &&
        typeof asset?.browser_download_url === 'string'
    );

    const apkUrl: string =
      apkAsset?.browser_download_url ||
      (typeof data?.html_url === 'string' && data.html_url) ||
      'https://github.com/baidiksengupta-bit/EmergencySOS/releases/latest';

    const releaseNotes =
      typeof data?.body === 'string' && data.body.trim().length > 0
        ? data.body.trim()
        : 'Performance improvements, bug fixes, and reliability enhancements.';

    const hasUpdate = Boolean(
      latestVersion && compareVersions(latestVersion, currentVersion) > 0
    );

    return {
      hasUpdate,
      currentVersion,
      latestVersion: latestVersion || currentVersion,
      releaseNotes,
      apkUrl,
    };
  } finally {
    clearTimeout(timeoutId);
  }
}
