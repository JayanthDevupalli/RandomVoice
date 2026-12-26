"use client";

const STORAGE_KEY = "yapclub_device_token";
const BROWSER_TOKEN_KEY = "yapclub_browser_tok";
const IDB_NAME = "yapclub_device_store";
const IDB_STORE = "tokens";
const COOKIE_NAME = "yc_did";
const BROWSER_TOKEN_COOKIE = "yc_bt";

export interface DeviceSignals {
  deviceHash: string;
  deviceToken: string;
  hwHash: string;
}

let cachedFingerprint: string | null = null;
let cachedSignals: DeviceSignals | null = null;
let pendingSignalsPromise: Promise<DeviceSignals> | null = null;

function readCookie(name: string): string | null {
  if (typeof document === "undefined") return null;
  const match = document.cookie.match(new RegExp(`(?:^|; )${name}=([^;]*)`));
  return match ? decodeURIComponent(match[1]) : null;
}

function writeCookie(name: string, val: string) {
  if (typeof document === "undefined") return;
  try {
    const maxAge = 60 * 60 * 24 * 365 * 2; // 2 years
    document.cookie = `${name}=${encodeURIComponent(val)}; path=/; max-age=${maxAge}; SameSite=Lax`;
  } catch {}
}

function readIndexedDbKey(key: string): Promise<string | null> {
  return new Promise((resolve) => {
    if (typeof indexedDB === "undefined") return resolve(null);
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(IDB_STORE)) {
          req.result.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => {
        try {
          const tx = req.result.transaction(IDB_STORE, "readonly");
          const getReq = tx.objectStore(IDB_STORE).get(key);
          getReq.onsuccess = () => resolve(typeof getReq.result === "string" ? getReq.result : null);
          getReq.onerror = () => resolve(null);
        } catch {
          resolve(null);
        }
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function writeIndexedDbKey(key: string, val: string): Promise<void> {
  return new Promise((resolve) => {
    if (typeof indexedDB === "undefined") return resolve();
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(IDB_STORE)) {
          req.result.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => {
        try {
          const tx = req.result.transaction(IDB_STORE, "readwrite");
          tx.objectStore(IDB_STORE).put(val, key);
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
        } catch {
          resolve();
        }
      };
      req.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

function generateRandomBrowserToken(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
      const bytes = new Uint8Array(16);
      crypto.getRandomValues(bytes);
      return `tok_${Array.from(bytes)
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("")}`;
    }
  } catch {}
  return `tok_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
}

async function sha256Hex(input: string): Promise<string> {
  if (typeof crypto !== "undefined" && crypto.subtle) {
    const data = new TextEncoder().encode(input);
    const hashBuffer = await crypto.subtle.digest("SHA-256", data);
    return Array.from(new Uint8Array(hashBuffer))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }
  // Fallback deterministic FNV-1a hash
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `fnv_${(h >>> 0).toString(16)}`;
}

function collectHardwareSignals(): string {
  if (typeof window === "undefined") return "ssr";
  const parts: string[] = [
    navigator.platform || "",
    navigator.language || "",
    String(navigator.hardwareConcurrency || 0),
    String((navigator as any).deviceMemory || 0),
    String(screen?.width || 0),
    String(screen?.height || 0),
    String(screen?.colorDepth || 0),
    Intl.DateTimeFormat().resolvedOptions().timeZone || "",
  ];

  // Lightweight WebGL renderer string (survives incognito & localStorage clears)
  try {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl") || canvas.getContext("experimental-webgl");
    if (gl && "getParameter" in gl) {
      const webgl = gl as WebGLRenderingContext;
      const ext = webgl.getExtension("WEBGL_debug_renderer_info");
      if (ext) {
        parts.push(String(webgl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || ""));
        parts.push(String(webgl.getParameter(ext.UNMASKED_VENDOR_WEBGL) || ""));
      }
    }
  } catch {}

  return parts.join("|");
}

/**
 * Returns separated device signals for accurate anti-evasion and identity linking:
 * - `deviceHash`: backwards-compatible identifier used by ban evasion
 * - `deviceToken`: random browser-profile token persisted across localStorage/cookie/IDB (strongest signal)
 * - `hwHash`: coarse hardware/WebGL hash (survives Incognito on the same browser/device)
 */
export async function getDeviceSignals(): Promise<DeviceSignals> {
  if (typeof window === "undefined") {
    return { deviceHash: "", deviceToken: "", hwHash: "" };
  }
  if (cachedSignals) return cachedSignals;
  if (pendingSignalsPromise) return pendingSignalsPromise;

  pendingSignalsPromise = (async () => {
    try {
      // 1. Legacy/ban-evasion deviceHash (keep stable so existing bans stay enforced)
      let persistedLegacy: string | null = null;
      try {
        persistedLegacy = localStorage.getItem(STORAGE_KEY);
      } catch {}
      if (!persistedLegacy) {
        persistedLegacy = readCookie(COOKIE_NAME);
      }
      if (!persistedLegacy) {
        persistedLegacy = await readIndexedDbKey(STORAGE_KEY);
      }

      const rawHw = await sha256Hex(collectHardwareSignals());
      const hwHash = `hw_${rawHw.slice(0, 28)}`;
      const deviceHash = persistedLegacy || `dev_${rawHw.slice(0, 28)}`;

      try {
        localStorage.setItem(STORAGE_KEY, deviceHash);
      } catch {}
      writeCookie(COOKIE_NAME, deviceHash);
      await writeIndexedDbKey(STORAGE_KEY, deviceHash);

      // 2. Pure browser-instance token (only matches the SAME browser profile, never collides across identical phones)
      let deviceToken: string | null = null;
      try {
        deviceToken = localStorage.getItem(BROWSER_TOKEN_KEY);
      } catch {}
      if (!deviceToken) {
        deviceToken = readCookie(BROWSER_TOKEN_COOKIE);
      }
      if (!deviceToken) {
        deviceToken = await readIndexedDbKey(BROWSER_TOKEN_KEY);
      }
      if (!deviceToken) {
        deviceToken = generateRandomBrowserToken();
      }

      try {
        localStorage.setItem(BROWSER_TOKEN_KEY, deviceToken);
      } catch {}
      writeCookie(BROWSER_TOKEN_COOKIE, deviceToken);
      await writeIndexedDbKey(BROWSER_TOKEN_KEY, deviceToken);

      const signals: DeviceSignals = { deviceHash, deviceToken, hwHash };
      cachedSignals = signals;
      cachedFingerprint = deviceHash;
      return signals;
    } catch {
      return { deviceHash: "", deviceToken: "", hwHash: "" };
    } finally {
      pendingSignalsPromise = null;
    }
  })();

  return pendingSignalsPromise;
}

/**
 * Returns a stable device fingerprint hash that persists across
 * localStorage clears, IndexedDB, cookies, and Incognito sessions.
 */
export async function getDeviceFingerprint(): Promise<string> {
  if (cachedFingerprint) return cachedFingerprint;
  const sig = await getDeviceSignals();
  return sig.deviceHash;
}
