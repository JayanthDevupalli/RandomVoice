export const USERNAME_MIN_LENGTH = 3;
export const USERNAME_MAX_LENGTH = 20;
export const USERNAME_REGEX = /^[a-zA-Z0-9_]{3,20}$/;

export const MAX_USERNAME_CHANGES_PER_MONTH = 3;
export const USERNAME_CHANGE_WINDOW_DAYS = 30;

export const RESERVED_USERNAMES = new Set([
  "me",
  "admin",
  "administrator",
  "super_admin",
  "superadmin",
  "mod",
  "moderator",
  "system",
  "support",
  "staff",
  "yapclub",
  "official",
  "root",
  "null",
  "undefined",
  "guest",
  "anonymous",
  "api",
  "auth",
  "login",
  "signup",
  "profile",
  "messages",
  "junctions",
  "guidelines",
  "privacy",
  "terms",
]);

export function sanitizeUsernameInput(value: string): string {
  return value.replace(/[^a-zA-Z0-9_]/g, "").slice(0, USERNAME_MAX_LENGTH);
}

export function validateUsernameFormat(rawUsername: string): {
  valid: boolean;
  clean: string;
  error?: string;
} {
  const clean = (rawUsername || "").trim();

  if (clean.length < USERNAME_MIN_LENGTH) {
    return {
      valid: false,
      clean,
      error: `Username must be at least ${USERNAME_MIN_LENGTH} characters.`,
    };
  }

  if (clean.length > USERNAME_MAX_LENGTH) {
    return {
      valid: false,
      clean,
      error: `Username cannot exceed ${USERNAME_MAX_LENGTH} characters.`,
    };
  }

  if (!USERNAME_REGEX.test(clean)) {
    return {
      valid: false,
      clean,
      error: "Use only letters, numbers, and underscores (_).",
    };
  }

  const lower = clean.toLowerCase();
  if (lower.startsWith("guest_") || RESERVED_USERNAMES.has(lower)) {
    return {
      valid: false,
      clean,
      error: "This username is reserved. Please choose another.",
    };
  }

  return { valid: true, clean };
}
