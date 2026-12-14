import { customType } from 'drizzle-orm/pg-core';
import wkx from 'wkx';

import type { LatLng } from '../../utils/positionHelper';

// PostGIS point as { latitude, longitude }
const geographyPoint = customType<{ data: LatLng; driverData: string }>({
  dataType() {
    return 'geography(Point,4326)';
  },

  // The driver gives the point as hex EWKB
  fromDriver(value) {
    // drizzle skips nulls; one given directly stays null
    if (!value) return null as unknown as LatLng;

    const geoJSON = wkx.Geometry.parse(Buffer.from(value, 'hex')).toGeoJSON() as {
      coordinates: [number, number];
    };

    return {
      latitude: geoJSON.coordinates[1],
      longitude: geoJSON.coordinates[0],
    };
  },

  toDriver(value) {
    if (!value) return null as unknown as string;

    return `SRID=4326;POINT(${value.longitude} ${value.latitude})`;
  },
});

export default geographyPoint;
