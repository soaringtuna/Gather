export const DRIVE_FILE_SCOPE = "https://www.googleapis.com/auth/drive.file";
export const IDENTITY_SCOPE = "openid email profile";
export const DRIVE_ACCESS_SCOPE = `${IDENTITY_SCOPE} ${DRIVE_FILE_SCOPE}`;

export function scopeParts(scope = "") {
  return String(scope || "").split(/\s+/).filter(Boolean);
}

export function hasDriveAccess(scope = "") {
  return scopeParts(scope).some((part) => part === DRIVE_FILE_SCOPE || part.endsWith("/auth/drive"));
}

export function requestedDriveScope() {
  return DRIVE_ACCESS_SCOPE;
}
