import { customType } from 'drizzle-orm/pg-core';
import wkx from 'wkx';

// [latitude, longitude]
export type Vertex = [number, number];

// Polygon as a list of [latitude, longitude] vertices, without repeating the first one
const geographyPolygon = customType<{ data: Vertex[]; driverData: string }>({
  dataType() {
    return 'geography(Polygon,4326)';
  },

  // The driver gives the polygon as hex EWKB
  fromDriver(value) {
    // drizzle skips nulls; one given directly stays null
    if (!value) return null as unknown as Vertex[];

    const geoJSON = wkx.Geometry.parse(Buffer.from(value, 'hex')).toGeoJSON() as {
      coordinates: Vertex[][];
    };

    const ring = geoJSON.coordinates[0].map(([lon, lat]): Vertex => [lat, lon]);

    return ring.slice(0, -1);
  },

  toDriver(value) {
    if (!value) return null as unknown as string;

    const ring = [...value, value[0]]
      .map(([lat, lon]) => `${lon} ${lat}`)
      .join(', ');

    return `SRID=4326;POLYGON((${ring}))`;
  },
});

export default geographyPolygon;
