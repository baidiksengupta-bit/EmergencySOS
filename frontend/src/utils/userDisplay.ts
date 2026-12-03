/**
 * Utilities for safely resolving display names and Unicode-safe avatar initials.
 */

const LEGACY_PLACEHOLDER_NAMES = new Set(['alex morgan', 'alex']);

function cleanName(raw?: string | null): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return '';
  if (LEGACY_PLACEHOLDER_NAMES.has(trimmed.toLowerCase())) return '';
  return trimmed;
}

/**
 * Extracts up to 2 avatar initials safely using Unicode code-point iteration
 * (Array.from) so emoji or multi-byte characters never split into replacement diamonds.
 */
export function getSafeAvatarInitials(name?: string | null, fallback = 'U'): string {
  const trimmed = (name || '').trim();
  if (!trimmed) return fallback;

  const words = trimmed.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    const firstChar = Array.from(words[0])[0] || '';
    const secondChar = Array.from(words[1])[0] || '';
    if (!firstChar) return fallback;
    // If first grapheme is non-ASCII (e.g., emoji), display just that single grapheme cleanly
    if (/[^\x00-\x7F]/.test(firstChar)) {
      return firstChar;
    }
    return `${firstChar}${secondChar}`.toUpperCase();
  }

  const firstGrapheme = Array.from(trimmed)[0];
  if (!firstGrapheme) return fallback;
  return /[^\x00-\x7F]/.test(firstGrapheme) ? firstGrapheme : firstGrapheme.toUpperCase();
}

/**
 * Resolves the user's real display name from saved local Profile or backend Auth user,
 * falling back to email prefix or "User" when no display name has been saved yet.
 */
export function getResolvedUserName(
  localProfile?: { full_name?: string; is_completed?: boolean } | null,
  authUser?: { full_name?: string; email?: string } | null
): string {
  const savedLocalName =
    localProfile?.is_completed !== false ? cleanName(localProfile?.full_name) : '';
  const authName = cleanName(authUser?.full_name);
  const anyLocalName = cleanName(localProfile?.full_name);

  if (savedLocalName && savedLocalName.toLowerCase() !== 'user') {
    return savedLocalName;
  }
  if (authName && authName.toLowerCase() !== 'user') {
    return authName;
  }
  if (anyLocalName && anyLocalName.toLowerCase() !== 'user') {
    return anyLocalName;
  }

  const email = (authUser?.email || '').trim();
  if (email && email.includes('@')) {
    const prefix = email.split('@')[0].trim();
    if (prefix) return prefix;
  }

  return 'User';
}
