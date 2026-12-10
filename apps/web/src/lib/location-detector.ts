/**
 * Browser-side location detection (ported from v1 site/utils/locationDetector.js).
 *
 * The result is POSTed to /api/v1/me/location. The server stores region, city,
 * timezone and language from this, but resolves the COUNTRY itself from the
 * request IP (the country sent here is ignored in production), because the
 * country decides the payment provider (India → Razorpay, else Stripe).
 */

export interface DetectedLocation {
  country: string | null;
  region: string | null;
  city: string | null;
  timezone: string | null;
  language: string | null;
}

const IP_LOOKUP_URL = "https://ipapi.co/json/";
const IP_LOOKUP_TIMEOUT_MS = 5000;

export async function detectUserLocation(): Promise<DetectedLocation> {
  const location: DetectedLocation = {
    country: null,
    region: null,
    city: null,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || null,
    language: navigator.language || null,
  };

  try {
    const res = await fetch(IP_LOOKUP_URL, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(IP_LOOKUP_TIMEOUT_MS),
    });
    if (res.ok) {
      const data = await res.json();
      // v1 stored the country name ("India"); keep that, fall back to the code.
      location.country = data.country_name || data.country_code || data.country || null;
      location.region = data.region || data.region_code || null;
      location.city = data.city || null;
      location.timezone = data.timezone || location.timezone;
    }
  } catch (err) {
    console.warn("[LOCATION] IP geolocation failed:", err);
  }

  return location;
}
