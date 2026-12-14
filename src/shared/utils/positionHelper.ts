export interface LatLng {
  latitude: number;
  longitude: number;
}

// Anything with a location: a position, a point of a track...
export interface Located {
  location: LatLng;
}

const toRad = (value: number) => (value * Math.PI) / 180;
const toDeg = (value: number) => (value * 180) / Math.PI;

// Distance in meters (null if one is missing)
export default function haversine(
  position1: Located | null | undefined,
  position2: Located | null | undefined,
): number | null {
  if (!position1 || !position2) { return null; }
  const lat1 = position1.location.latitude;
  const lon1 = position1.location.longitude;
  const lat2 = position2.location.latitude;
  const lon2 = position2.location.longitude;

  const R = 6371000; // Earth radius in m

  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);

  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(toRad(lat1))
    * Math.cos(toRad(lat2))
    * Math.sin(dLon / 2) ** 2;

  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

  return R * c;
}

// Initial bearing from position1 to position2, in degrees clockwise from north (0..360)
export function bearing(position1: Located, position2: Located): number {
  const lat1 = toRad(position1.location.latitude);
  const lat2 = toRad(position2.location.latitude);
  const dLon = toRad(position2.location.longitude - position1.location.longitude);

  const y = Math.sin(dLon) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);

  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}
