import { useEffect, useRef, useState } from 'preact/hooks';
import {
  AttributionControl,
  LngLatBounds,
  Map as MapLibreMap,
  Marker,
  setWorkerUrl,
  type ErrorEvent,
  type GeoJSONSource,
  type SkySpecification,
  type StyleSpecification,
} from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import {
  buildFlightRouteGeoJson,
  buildHistoryRoutesGeoJson,
  getActiveRunwayHeading,
  getRunwayVectorEndpoints,
  haversineDistanceKm,
  initialBearingDeg,
  kmToNm,
} from '../engine/flightMath';
import { getAmbientTrafficSnapshot } from '../engine/npcTraffic';
import type {
  AircraftMarkerHandle,
  Airport,
  FlightMapProps,
  FlightPhase,
  MapStyleId,
  NpcFlight,
} from '../types';
import { createAircraftMarkerDom } from './aircraftIcons';
import './FlightMap.css';

if (typeof window !== 'undefined') {
  setWorkerUrl(maplibreWorkerUrl);
}

const ROUTE_GEOJSON_THROTTLE_MS = 4000; // 0.25 Hz cap for WebGL GeoJSON setData()
const MARKER_CRUISE_MS = 2000; // 0.5 Hz cap during CRUISE
const MARKER_DYNAMIC_MS = 500; // 2 Hz cap during TAXI/TAKEOFF_CLIMB/DESCENT/LANDING
const CAMERA_EASE_INTERVAL_MS = 5000; // >= 5s between follow camera eases in smooth mode
const CAMERA_EASE_INTERVAL_ECO_MS = 6000; // >= 6s between follow camera jumps in Eco Mode
const CAMERA_EASE_DURATION_MS = 650;
const CAMERA_EASE_DURATION_ECO_MS = 400;
const CAMERA_DRIFT_FRAC = 0.12; // > 12% viewport width/height drift triggers re-center
const CAMERA_ZOOM_DELTA_THRESHOLD = 0.35;
const HUB_VISIBLE_MAX_ZOOM = 6.0;
const NPC_UPDATE_MS = 4000; // 0.25 Hz cap for ambient traffic DOM markers
const NPC_UPDATE_ECO_MS = 5000; // 0.20 Hz cap in Eco Mode
const DEPARTURE_PHASES = new Set<FlightPhase>(['BOARDING', 'TAXI', 'TAKEOFF_CLIMB']);
const ARRIVAL_PHASES = new Set<FlightPhase>(['DESCENT', 'LANDING']);

function isRunwayPhase(phase: FlightPhase): boolean {
  return DEPARTURE_PHASES.has(phase) || ARRIVAL_PHASES.has(phase) || phase === 'ARRIVED';
}

function getMarkerIntervalMs(phase: FlightPhase): number {
  if (phase === 'BOARDING' || phase === 'ARRIVED') return Infinity; // 0 Hz when stationary
  if (phase === 'CRUISE') return MARKER_CRUISE_MS;
  return MARKER_DYNAMIC_MS;
}

const STYLE_OPTIONS: ReadonlyArray<{ id: MapStyleId; label: string }> = [
  { id: 'dark', label: 'DARK' },
  { id: 'fiord', label: 'FIORD' },
  { id: 'satellite', label: 'SAT' },
];

const REMOTE_STYLE_URLS: Record<'dark' | 'fiord', string> = {
  dark: 'https://tiles.openfreemap.org/styles/dark',
  fiord: 'https://tiles.openfreemap.org/styles/fiord',
};

const SATELLITE_STYLE: StyleSpecification = {
  version: 8,
  sources: {
    'esri-imagery': {
      type: 'raster',
      tiles: [
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      ],
      tileSize: 256,
      maxzoom: 19,
      attribution: 'Esri, Maxar, Earthstar Geographics',
    },
  },
  layers: [
    {
      id: 'ff-satellite-bg',
      type: 'background',
      paint: {
        'background-color': '#090B0E',
      },
    },
    {
      id: 'ff-satellite-imagery',
      type: 'raster',
      source: 'esri-imagery',
      paint: {
        'raster-saturation': -0.18,
        'raster-contrast': 0.08,
        'raster-brightness-max': 0.88,
        'raster-fade-duration': 150,
      },
    },
  ],
};

const OFFLINE_FALLBACK_STYLE: StyleSpecification = {
  version: 8,
  sources: {},
  layers: [
    {
      id: 'ff-offline-bg',
      type: 'background',
      paint: {
        'background-color': '#090B0E',
      },
    },
  ],
};

const SRC_COMPLETED = 'ff-route-completed';
const SRC_REMAINING = 'ff-route-remaining';
const SRC_RUNWAYS = 'ff-runways';
const SRC_WAYPOINTS = 'ff-waypoints';
const SRC_HISTORY_ROUTES = 'ff-history-routes';
const SRC_HISTORY_AIRPORTS = 'ff-history-airports';

const LYR_HISTORY_ROUTES = 'ff-layer-history-routes';
const LYR_HISTORY_AIRPORTS = 'ff-layer-history-airports';
const LYR_REMAINING = 'ff-layer-route-remaining';
const LYR_COMPLETED = 'ff-layer-route-completed';
const LYR_RUNWAYS = 'ff-layer-runways';
const LYR_WAYPOINTS_ICON = 'ff-layer-waypoints-icon';
const LYR_WAYPOINTS_LABEL = 'ff-layer-waypoints-label';

const IMG_WAYPOINT_TRI = 'ff-wpt-tri';

const EMPTY_FEATURE_COLLECTION = {
  type: 'FeatureCollection' as const,
  features: [],
};

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function getSkyForStyle(styleId: MapStyleId): SkySpecification {
  if (styleId === 'satellite') {
    return {
      'sky-color': '#06080C',
      'horizon-color': '#2B4058',
      'fog-color': '#090D14',
      'sky-horizon-blend': 0.42,
      'horizon-fog-blend': 0.48,
      'fog-ground-blend': 0.82,
      'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 0.85, 6, 0.3, 10, 0],
    };
  }
  if (styleId === 'fiord') {
    return {
      'sky-color': '#0A0D12',
      'horizon-color': '#283648',
      'fog-color': '#121821',
      'sky-horizon-blend': 0.4,
      'horizon-fog-blend': 0.5,
      'fog-ground-blend': 0.85,
      'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 0.78, 6, 0.28, 10, 0],
    };
  }
  return {
    'sky-color': '#090B0E',
    'horizon-color': '#1B2533',
    'fog-color': '#090B0E',
    'sky-horizon-blend': 0.36,
    'horizon-fog-blend': 0.45,
    'fog-ground-blend': 0.86,
    'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 0.74, 6, 0.24, 10, 0],
  };
}

function resolveStyleInput(styleId: MapStyleId, offline: boolean): string | StyleSpecification {
  if (styleId === 'satellite') {
    return offline ? OFFLINE_FALLBACK_STYLE : SATELLITE_STYLE;
  }
  return offline ? OFFLINE_FALLBACK_STYLE : REMOTE_STYLE_URLS[styleId];
}

function polishBaseStyle(map: MapLibreMap, styleId: MapStyleId): void {
  const style = map.getStyle();
  if (!style || !Array.isArray(style.layers)) return;

  for (const layer of style.layers) {
    const id = layer.id.toLowerCase();
    const srcLayer = String((layer as { 'source-layer'?: string })['source-layer'] ?? '').toLowerCase();

    // Disable heavy 3D building extrusions and building footprints on low-end GPUs
    if (
      layer.type === 'fill-extrusion' ||
      id.includes('building') ||
      srcLayer === 'building'
    ) {
      try {
        map.setLayoutProperty(layer.id, 'visibility', 'none');
      } catch {
        // Ignore immutable layers
      }
      continue;
    }

    // Hide heavy symbol-collision & vector detail layers on OpenFreeMap styles:
    // POIs, shop/amenity/transit/housenumber, road/highway/motorway/path/rail/aeroway-minor labels,
    // park labels, and minor place/village/suburb/hamlet/neighbourhood labels.
    // Keep country borders, coastlines, water, land, and major city/country labels.
    const isMajorPlace =
      id.includes('country') ||
      id.includes('continent') ||
      id.includes('capital') ||
      id.includes('city') ||
      id.includes('state');

    const isMinorPlace =
      !isMajorPlace &&
      (id.includes('village') ||
        id.includes('suburb') ||
        id.includes('hamlet') ||
        id.includes('neighbourhood') ||
        id.includes('neighborhood') ||
        id.includes('locality') ||
        id.includes('quarter') ||
        id.includes('isolated') ||
        id.includes('island') ||
        id.includes('town-minor') ||
        id.includes('place-other') ||
        id.includes('place_other') ||
        id.includes('place-minor'));

    const isNoiseSymbol =
      id.includes('poi') ||
      id.includes('shop') ||
      id.includes('amenity') ||
      id.includes('transit') ||
      id.includes('housenumber') ||
      id.includes('building-number') ||
      id.includes('park-label') ||
      id.includes('park_label') ||
      id.includes('water-name') ||
      id.includes('water_name') ||
      id.includes('waterway-label') ||
      id.includes('waterway_label') ||
      id.includes('mountain-peak') ||
      id.includes('mountain_peak') ||
      id.includes('road-label') ||
      id.includes('road_label') ||
      id.includes('road-name') ||
      id.includes('road_name') ||
      id.includes('road-shield') ||
      id.includes('road_shield') ||
      id.includes('highway-name') ||
      id.includes('highway_name') ||
      id.includes('highway-shield') ||
      id.includes('highway_shield') ||
      id.includes('motorway-name') ||
      id.includes('motorway_name') ||
      id.includes('path-label') ||
      id.includes('rail-label') ||
      id.includes('aeroway-label') ||
      id.includes('aeroway_label') ||
      id.includes('airport-label') ||
      srcLayer === 'poi' ||
      srcLayer === 'housenumber' ||
      srcLayer === 'transportation_name' ||
      srcLayer === 'mountain_peak' ||
      srcLayer === 'water_name' ||
      isMinorPlace;

    if (isNoiseSymbol && (layer.type === 'symbol' || layer.type === 'circle')) {
      try {
        map.setLayoutProperty(layer.id, 'visibility', 'none');
      } catch {
        // Ignore
      }
      continue;
    }

    // Hide minor vector roads/paths/rails/aeroway-minor lines to slash tile vertex work
    const isMinorVectorLine =
      layer.type === 'line' &&
      (id.includes('path') ||
        id.includes('rail') ||
        id.includes('track') ||
        id.includes('footway') ||
        id.includes('cycleway') ||
        id.includes('service') ||
        id.includes('minor') ||
        id.includes('aeroway-taxiway') ||
        id.includes('aeroway_taxiway') ||
        (srcLayer === 'aeroway' && !id.includes('runway')));

    if (isMinorVectorLine) {
      try {
        map.setLayoutProperty(layer.id, 'visibility', 'none');
      } catch {
        // Ignore
      }
      continue;
    }

    if (styleId !== 'dark') continue;

    try {
      if (layer.type === 'background') {
        map.setPaintProperty(layer.id, 'background-color', '#0E1218');
      } else if (layer.type === 'fill' && (id.includes('water') || srcLayer === 'water')) {
        map.setPaintProperty(layer.id, 'fill-color', '#0A0D12');
      } else if (
        layer.type === 'fill' &&
        (id.includes('landcover') || id.includes('landuse') || id.includes('park'))
      ) {
        map.setPaintProperty(layer.id, 'fill-color', '#141921');
      } else if (
        layer.type === 'line' &&
        (id.includes('boundary') || id.includes('admin') || srcLayer === 'boundary')
      ) {
        map.setPaintProperty(layer.id, 'line-color', '#2E3747');
      } else if (layer.type === 'line' && (id.includes('waterway') || srcLayer === 'waterway')) {
        map.setPaintProperty(layer.id, 'line-color', '#121822');
      } else if (layer.type === 'symbol' && (id.includes('city') || id.includes('place'))) {
        map.setPaintProperty(layer.id, 'text-color', '#949EAD');
        map.setPaintProperty(layer.id, 'text-halo-color', '#090B0E');
      }
    } catch {
      // Ignore paint properties incompatible with specific OpenFreeMap sublayers
    }
  }
}

function createWaypointTriangleImage(): { width: number; height: number; data: Uint8Array } {
  const size = 14;
  const data = new Uint8Array(size * size * 4);
  const r = 107; // #6B7280 muted slate
  const g = 114;
  const b = 128;
  // Crisp upward triangle inside 14x14 canvas (pixelRatio: 2 => 7x7 CSS px)
  for (let y = 2; y <= 11; y++) {
    const progress = (y - 2) / 9; // 0 at apex, 1 at base
    const halfW = progress * 5.2;
    const minX = Math.round(7 - halfW);
    const maxX = Math.round(7 + halfW);
    for (let x = minX; x <= maxX; x++) {
      if (x < 0 || x >= size) continue;
      const idx = (y * size + x) * 4;
      data[idx] = r;
      data[idx + 1] = g;
      data[idx + 2] = b;
      data[idx + 3] = 235;
    }
  }
  return { width: size, height: size, data };
}

function detectStyleTextFont(map: MapLibreMap): string[] | null {
  const style = map.getStyle();
  if (!style || !style.glyphs || !Array.isArray(style.layers)) return null;
  for (const layer of style.layers) {
    if (layer.type !== 'symbol') continue;
    const layout = (layer as { layout?: Record<string, unknown> }).layout;
    const tf = layout?.['text-font'];
    if (Array.isArray(tf) && tf.length > 0 && typeof tf[0] === 'string') {
      return tf as string[];
    }
  }
  return null;
}

function ensureCustomSourcesAndLayers(map: MapLibreMap, compact: boolean): void {
  const ensureGeoJsonSource = (id: string) => {
    if (!map.getSource(id)) {
      map.addSource(id, {
        type: 'geojson',
        data: EMPTY_FEATURE_COLLECTION,
      });
    }
  };

  ensureGeoJsonSource(SRC_HISTORY_ROUTES);
  ensureGeoJsonSource(SRC_HISTORY_AIRPORTS);
  ensureGeoJsonSource(SRC_REMAINING);
  ensureGeoJsonSource(SRC_COMPLETED);
  ensureGeoJsonSource(SRC_RUNWAYS);
  ensureGeoJsonSource(SRC_WAYPOINTS);

  if (!map.hasImage(IMG_WAYPOINT_TRI)) {
    try {
      map.addImage(IMG_WAYPOINT_TRI, createWaypointTriangleImage(), { pixelRatio: 2 });
    } catch {
      // Ignore image registration races during style swap
    }
  }

  if (!map.getLayer(LYR_HISTORY_ROUTES)) {
    map.addLayer({
      id: LYR_HISTORY_ROUTES,
      type: 'line',
      source: SRC_HISTORY_ROUTES,
      layout: {
        'line-cap': 'round',
        'line-join': 'round',
      },
      paint: {
        'line-color': '#F5C542',
        'line-width': [
          'interpolate',
          ['linear'],
          ['coalesce', ['get', 'count'], 1],
          1,
          compact ? 1.4 : 1.8,
          5,
          compact ? 2.2 : 3.2,
        ],
        'line-opacity': [
          'interpolate',
          ['linear'],
          ['coalesce', ['get', 'count'], 1],
          1,
          0.42,
          5,
          0.86,
        ],
      },
    });
  }

  if (!map.getLayer(LYR_HISTORY_AIRPORTS)) {
    map.addLayer({
      id: LYR_HISTORY_AIRPORTS,
      type: 'circle',
      source: SRC_HISTORY_AIRPORTS,
      paint: {
        'circle-radius': compact ? 2.5 : 3.5,
        'circle-color': '#F5C542',
        'circle-stroke-color': '#0D0F12',
        'circle-stroke-width': 1.2,
      },
    });
  }

  if (!map.getLayer(LYR_REMAINING)) {
    map.addLayer({
      id: LYR_REMAINING,
      type: 'line',
      source: SRC_REMAINING,
      layout: {
        'line-cap': 'butt',
        'line-join': 'round',
      },
      paint: {
        'line-color': '#EAECEF',
        'line-opacity': 0.45,
        'line-width': compact ? 1.5 : 2,
        'line-dasharray': [2, 2],
      },
    });
  }

  if (!map.getLayer(LYR_COMPLETED)) {
    map.addLayer({
      id: LYR_COMPLETED,
      type: 'line',
      source: SRC_COMPLETED,
      layout: {
        'line-cap': 'round',
        'line-join': 'round',
      },
      paint: {
        'line-color': '#F5C542',
        'line-width': compact ? 2.2 : 3,
        'line-opacity': 0.96,
      },
    });
  }

  if (!map.getLayer(LYR_RUNWAYS)) {
    map.addLayer({
      id: LYR_RUNWAYS,
      type: 'line',
      source: SRC_RUNWAYS,
      layout: {
        'line-cap': 'square',
      },
      paint: {
        'line-color': '#F5C542',
        'line-width': compact ? 1.6 : 2.2,
        'line-opacity': 0.85,
      },
    });
  }

  if (!map.getLayer(LYR_WAYPOINTS_ICON) && map.hasImage(IMG_WAYPOINT_TRI)) {
    map.addLayer({
      id: LYR_WAYPOINTS_ICON,
      type: 'symbol',
      source: SRC_WAYPOINTS,
      minzoom: compact ? 3.5 : 2.6,
      layout: {
        'icon-image': IMG_WAYPOINT_TRI,
        'icon-size': compact ? 0.78 : 0.95,
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
      },
      paint: {
        'icon-opacity': 0.88,
      },
    });
  }

  if (!compact && !map.getLayer(LYR_WAYPOINTS_LABEL)) {
    const textFont = detectStyleTextFont(map);
    if (textFont) {
      try {
        map.addLayer({
          id: LYR_WAYPOINTS_LABEL,
          type: 'symbol',
          source: SRC_WAYPOINTS,
          minzoom: 4.0,
          layout: {
            'text-field': ['get', 'code'],
            'text-font': textFont,
            'text-size': 9.5,
            'text-offset': [0, 1.0],
            'text-anchor': 'top',
            'text-letter-spacing': 0.08,
            'text-allow-overlap': false,
          },
          paint: {
            'text-color': '#8A93A2',
            'text-halo-color': '#0D0F12',
            'text-halo-width': 1.2,
          },
        });
      } catch {
        // Style without compatible glyphs — keep triangle markers only
      }
    }
  }
}

function createActiveAirportMarkerEl(iata: string, compact: boolean): HTMLDivElement {
  const root = document.createElement('div');
  root.className = `ff-ap-marker${compact ? ' ff-ap-marker--compact' : ''}`;

  const ring = document.createElement('span');
  ring.className = 'ff-ap-marker__ring';
  root.appendChild(ring);

  const dot = document.createElement('span');
  dot.className = 'ff-ap-marker__dot';
  root.appendChild(dot);

  const badge = document.createElement('span');
  badge.className = 'ff-ap-marker__badge';
  badge.textContent = iata;
  root.appendChild(badge);

  return root;
}

function createHubMarkerEl(iata: string, visited = false): HTMLDivElement {
  const root = document.createElement('div');
  root.className = `ff-hub-marker${visited ? ' ff-hub-marker--visited' : ''}`;

  const dot = document.createElement('span');
  dot.className = 'ff-hub-marker__dot';
  root.appendChild(dot);

  const label = document.createElement('span');
  label.textContent = iata;
  root.appendChild(label);

  return root;
}

function createNpcMarkerEl(flight: NpcFlight): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'ff-npc-marker';
  button.setAttribute('aria-label', `${flight.callsign} ${flight.originIata} to ${flight.destinationIata}`);
  button.innerHTML =
    '<svg class="ff-npc-marker__icon" viewBox="0 0 24 24" aria-hidden="true">' +
    '<path d="M12 2.5L13.6 9.2L20.5 13.4V15L13.6 12.9V17.8L15.8 19.6V20.9L12 19.7L8.2 20.9V19.6L10.4 17.8V12.9L3.5 15V13.4L10.4 9.2L12 2.5Z"/>' +
    '</svg>';
  return button;
}

function createFallbackAircraftMarkerHandle(): AircraftMarkerHandle {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'ff-aircraft-marker';
  button.setAttribute('aria-label', 'Aircraft telemetry');
  button.innerHTML =
    '<svg class="ff-aircraft-fallback" viewBox="0 0 24 24" aria-hidden="true">' +
    '<path d="M12 2L14 9L21 13V15L14 12.6V17.6L16.5 19.6V21L12 19.8L7.5 21V19.6L10 17.6V12.6L3 15V13L10 9L12 2Z" fill="#F5C542" stroke="#0D0F12" stroke-width="1"/>' +
    '</svg>';
  return {
    element: button,
    update: () => {
      // No-op for fallback icon
    },
  };
}

function computeCruiseZoom(distanceKm: number, compact: boolean): number {
  if (compact) {
    if (distanceKm < 900) return 4.1;
    if (distanceKm < 2200) return 3.3;
    if (distanceKm < 4800) return 2.5;
    return 1.9;
  }
  if (distanceKm < 900) return 5.5;
  if (distanceKm < 2200) return 4.8;
  if (distanceKm < 4800) return 4.25;
  return 3.85;
}

function computeDynamicFollowZoom(
  phase: FlightPhase,
  altitudeFt: number,
  distanceTotalKm: number,
  compact: boolean,
): number {
  const cruiseZoom = computeCruiseZoom(distanceTotalKm, compact);
  if (compact) {
    return cruiseZoom;
  }

  const groundZoom = 10.8;
  if (phase === 'BOARDING' || phase === 'TAXI' || phase === 'ARRIVED') {
    return groundZoom;
  }
  if (phase === 'TAKEOFF_CLIMB') {
    const t = clamp(altitudeFt / 24_000, 0, 1);
    return groundZoom + (cruiseZoom - groundZoom) * Math.pow(t, 0.72);
  }
  if (phase === 'LANDING') {
    const t = clamp(altitudeFt / 6_000, 0, 1);
    return 10.4 - t * 2.2;
  }
  if (phase === 'DESCENT') {
    if (altitudeFt < 20_000) {
      const t = clamp(altitudeFt / 20_000, 0, 1);
      return 9.2 + (cruiseZoom - 9.2) * t;
    }
    return cruiseZoom;
  }
  return cruiseZoom;
}

function buildRunwayFeatures(
  origin: Airport,
  destination: Airport,
  phase: FlightPhase,
) {
  const features: Array<{
    type: 'Feature';
    properties: { role: string };
    geometry: { type: 'LineString'; coordinates: [number, number][] };
  }> = [];

  if (DEPARTURE_PHASES.has(phase)) {
    const depBearing = initialBearingDeg(origin, destination);
    const depRunway = getActiveRunwayHeading(origin, depBearing);
    const [p1, p2] = getRunwayVectorEndpoints(origin, depRunway.headingDeg, 4.5);
    features.push({
      type: 'Feature',
      properties: { role: 'departure' },
      geometry: {
        type: 'LineString',
        coordinates: [
          [p1.lon, p1.lat],
          [p2.lon, p2.lat],
        ],
      },
    });
  }

  if (ARRIVAL_PHASES.has(phase) || phase === 'ARRIVED') {
    const arrBearing = (initialBearingDeg(destination, origin) + 180) % 360;
    const arrRunway = getActiveRunwayHeading(destination, arrBearing);
    const [p1, p2] = getRunwayVectorEndpoints(destination, arrRunway.headingDeg, 4.5);
    features.push({
      type: 'Feature',
      properties: { role: 'arrival' },
      geometry: {
        type: 'LineString',
        coordinates: [
          [p1.lon, p1.lat],
          [p2.lon, p2.lat],
        ],
      },
    });
  }

  return {
    type: 'FeatureCollection' as const,
    features,
  };
}

function fitStaticPoints(
  map: MapLibreMap,
  points: Array<[number, number]>,
  compact: boolean,
): void {
  if (points.length === 0) {
    map.jumpTo({ center: [20, 20], zoom: compact ? 1.0 : 1.5, pitch: 0, bearing: 0 });
    return;
  }

  if (points.length === 1) {
    map.jumpTo({ center: points[0], zoom: 4.5, pitch: 0, bearing: 0 });
    return;
  }

  // Detect wide antimeridian spans and avoid stretching across the entire map.
  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  for (const [lon, lat] of points) {
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }

  if (maxLon - minLon > 180) {
    // Compute circular mean center for trans-oceanic / global sets.
    let x = 0;
    let y = 0;
    let z = 0;
    for (const [lonDeg, latDeg] of points) {
      const lat = (latDeg * Math.PI) / 180;
      const lon = (lonDeg * Math.PI) / 180;
      x += Math.cos(lat) * Math.cos(lon);
      y += Math.cos(lat) * Math.sin(lon);
      z += Math.sin(lat);
    }
    const centerLon = (Math.atan2(y, x) * 180) / Math.PI;
    const centerLat = (Math.atan2(z, Math.hypot(x, y)) * 180) / Math.PI;
    map.jumpTo({
      center: [centerLon, centerLat],
      zoom: compact ? 1.1 : 1.75,
      pitch: 0,
      bearing: 0,
    });
    return;
  }

  const bounds = new LngLatBounds([minLon, minLat], [maxLon, maxLat]);
  const pad = compact ? 24 : 56;
  map.fitBounds(bounds, {
    padding: pad,
    maxZoom: compact ? 4.8 : 6.2,
    duration: 0,
    pitch: 0,
    bearing: 0,
  });
}

function setGeoJsonData(map: MapLibreMap, sourceId: string, data: unknown): void {
  const source = map.getSource(sourceId) as GeoJSONSource | undefined;
  if (source && typeof source.setData === 'function') {
    source.setData(data as Parameters<GeoJSONSource['setData']>[0]);
  }
}

export function FlightMap({
  origin,
  destination,
  aircraft,
  flightNumber,
  registration,
  airports = [],
  telemetry = null,
  mode,
  onModeChange,
  mapStyle,
  onMapStyleChange,
  compact = false,
  ecoMode = true,
  showTraffic,
  onToggleTraffic,
  historyRoutes,
  interactive = true,
  className = '',
}: FlightMapProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapHostRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const styleReadyRef = useRef(false);
  const styleEffectMountedRef = useRef(false);
  const currentStyleIdRef = useRef<MapStyleId | null>(null);
  const offlineFallbackActiveRef = useRef(false);

  const aircraftMarkerRef = useRef<Marker | null>(null);
  const aircraftHandleRef = useRef<AircraftMarkerHandle | null>(null);
  const aircraftIdRef = useRef<string | null>(null);
  const endpointMarkersRef = useRef<Map<string, Marker>>(new Map());
  const hubMarkersRef = useRef<Map<string, Marker>>(new Map());
  const npcMarkersRef = useRef<Map<string, Marker>>(new Map());
  const npcFlightsRef = useRef<Map<string, NpcFlight>>(new Map());
  const npcTimerRef = useRef<number | null>(null);
  const selectedNpcIdRef = useRef<string | null>(null);

  const lastRouteDataMsRef = useRef(0);
  const lastMarkerUpdateMsRef = useRef(0);
  const lastCameraEaseMsRef = useRef(0);
  const lastCameraZoomRef = useRef<number | null>(null);
  const lastCameraPitchRef = useRef<number | null>(null);
  const lastMarkersRouteKeyRef = useRef('');
  const lastPhaseRef = useRef<FlightPhase | null>(null);
  const pendingRouteTimerRef = useRef<number | null>(null);
  const pendingMarkerTimerRef = useRef<number | null>(null);
  const hasFittedStaticRef = useRef(false);
  const followRef = useRef(true);
  const initialCameraAppliedRef = useRef(false);

  const [internalStyle, setInternalStyle] = useState<MapStyleId>('dark');
  const activeStyle: MapStyleId = mapStyle ?? internalStyle;

  const [internalShowTraffic, setInternalShowTraffic] = useState(true);
  const effectiveShowTraffic = showTraffic ?? internalShowTraffic;

  const [isFollowing, setIsFollowing] = useState(true);
  const [transponderOpen, setTransponderOpen] = useState(false);
  const [selectedNpc, setSelectedNpc] = useState<NpcFlight | null>(null);
  const [webglError, setWebglError] = useState<string | null>(null);
  const [isOffline, setIsOffline] = useState(
    () => typeof navigator !== 'undefined' && navigator.onLine === false,
  );

  // Fresh prop snapshot ref so MapLibre callbacks never capture stale closures.
  const propsRef = useRef({
    origin,
    destination,
    aircraft,
    flightNumber,
    airports,
    telemetry,
    mode,
    compact,
    ecoMode,
    effectiveShowTraffic,
    historyRoutes,
    interactive,
    activeStyle,
    isOffline,
  });
  propsRef.current = {
    origin,
    destination,
    aircraft,
    flightNumber,
    airports,
    telemetry,
    mode,
    compact,
    ecoMode,
    effectiveShowTraffic,
    historyRoutes,
    interactive,
    activeStyle,
    isOffline,
  };

  function clearNpcTimer(): void {
    if (npcTimerRef.current !== null) {
      window.clearInterval(npcTimerRef.current);
      npcTimerRef.current = null;
    }
  }

  function clearNpcMarkers(): void {
    for (const marker of npcMarkersRef.current.values()) {
      marker.remove();
    }
    npcMarkersRef.current.clear();
    npcFlightsRef.current.clear();
    if (selectedNpcIdRef.current !== null) {
      selectedNpcIdRef.current = null;
      setSelectedNpc(null);
    }
  }

  function syncNpcTrafficSelectionClasses(): void {
    const activeId = selectedNpcIdRef.current;
    for (const [id, marker] of npcMarkersRef.current.entries()) {
      marker.getElement().classList.toggle('ff-npc-marker--selected', id === activeId);
    }
  }

  function updateNpcTrafficMarkers(): void {
    const map = mapRef.current;
    const p = propsRef.current;
    const isHistory = Boolean(p.historyRoutes && p.historyRoutes.length > 0 && !(p.origin && p.destination));

    if (!map || p.compact || isHistory || !p.effectiveShowTraffic) {
      clearNpcMarkers();
      return;
    }

    const excludeRoute =
      p.origin && p.destination
        ? { originIata: p.origin.iata, destinationIata: p.destination.iata }
        : undefined;
    const flights = getAmbientTrafficSnapshot(Date.now(), excludeRoute);
    const activeIds = new Set<string>();
    const nextFlightMap = new Map<string, NpcFlight>();

    for (const flight of flights) {
      activeIds.add(flight.id);
      nextFlightMap.set(flight.id, flight);

      const existing = npcMarkersRef.current.get(flight.id);
      if (existing) {
        existing.setLngLat([flight.position.lon, flight.position.lat]);
        existing.setRotation(flight.headingDeg);
      } else {
        const el = createNpcMarkerEl(flight);
        if (flight.id === selectedNpcIdRef.current) {
          el.classList.add('ff-npc-marker--selected');
        }
        el.addEventListener('click', (ev) => {
          ev.stopPropagation();
          if (propsRef.current.compact) return;
          const latest = npcFlightsRef.current.get(flight.id);
          if (!latest) return;
          setTransponderOpen(false);
          if (selectedNpcIdRef.current === flight.id) {
            selectedNpcIdRef.current = null;
            setSelectedNpc(null);
          } else {
            selectedNpcIdRef.current = flight.id;
            setSelectedNpc(latest);
          }
          syncNpcTrafficSelectionClasses();
        });

        const marker = new Marker({
          element: el,
          anchor: 'center',
          rotationAlignment: 'map',
          pitchAlignment: 'map',
          opacityWhenCovered: '0',
        })
          .setLngLat([flight.position.lon, flight.position.lat])
          .setRotation(flight.headingDeg)
          .addTo(map);

        npcMarkersRef.current.set(flight.id, marker);
      }
    }

    npcFlightsRef.current = nextFlightMap;

    for (const [id, marker] of npcMarkersRef.current.entries()) {
      if (!activeIds.has(id)) {
        marker.remove();
        npcMarkersRef.current.delete(id);
      }
    }

    if (selectedNpcIdRef.current !== null) {
      const updatedSelected = nextFlightMap.get(selectedNpcIdRef.current) ?? null;
      if (!updatedSelected) {
        selectedNpcIdRef.current = null;
      }
      setSelectedNpc(updatedSelected);
    }
  }

  function reconcileNpcTrafficTimer(): void {
    clearNpcTimer();
    const map = mapRef.current;
    const p = propsRef.current;
    const isHistory = Boolean(p.historyRoutes && p.historyRoutes.length > 0 && !(p.origin && p.destination));

    if (!map || p.compact || isHistory || !p.effectiveShowTraffic) {
      clearNpcMarkers();
      return;
    }

    if (document.hidden) {
      return;
    }

    updateNpcTrafficMarkers();
    const intervalMs = p.ecoMode ? NPC_UPDATE_ECO_MS : NPC_UPDATE_MS;
    npcTimerRef.current = window.setInterval(() => {
      if (document.hidden) {
        clearNpcTimer();
        return;
      }
      updateNpcTrafficMarkers();
    }, intervalMs);
  }

  function syncHubVisibility(map: MapLibreMap): void {
    const showHubs = !propsRef.current.compact && map.getZoom() < HUB_VISIBLE_MAX_ZOOM;
    const visibility = showHubs ? 'visible' : 'hidden';
    for (const marker of hubMarkersRef.current.values()) {
      marker.getElement().style.visibility = visibility;
    }
  }

  function clearMarkerMap(mapStore: Map<string, Marker>): void {
    for (const marker of mapStore.values()) {
      marker.remove();
    }
    mapStore.clear();
  }

  function removeAircraftMarker(): void {
    if (aircraftMarkerRef.current) {
      aircraftMarkerRef.current.remove();
      aircraftMarkerRef.current = null;
    }
    aircraftHandleRef.current = null;
    aircraftIdRef.current = null;
  }

  function clearScheduledTimers(): void {
    if (pendingRouteTimerRef.current !== null) {
      window.clearTimeout(pendingRouteTimerRef.current);
      pendingRouteTimerRef.current = null;
    }
    if (pendingMarkerTimerRef.current !== null) {
      window.clearTimeout(pendingMarkerTimerRef.current);
      pendingMarkerTimerRef.current = null;
    }
  }

  function applyHistoryScene(map: MapLibreMap, forceCamera: boolean): void {
    const p = propsRef.current;
    if (!p.historyRoutes) return;

    const historyGeo = buildHistoryRoutesGeoJson(p.historyRoutes);
    setGeoJsonData(map, SRC_HISTORY_ROUTES, {
      type: 'FeatureCollection',
      features: historyGeo.features,
    });
    setGeoJsonData(map, SRC_HISTORY_AIRPORTS, historyGeo.airports);
    setGeoJsonData(map, SRC_COMPLETED, EMPTY_FEATURE_COLLECTION);
    setGeoJsonData(map, SRC_REMAINING, EMPTY_FEATURE_COLLECTION);
    setGeoJsonData(map, SRC_RUNWAYS, EMPTY_FEATURE_COLLECTION);
    setGeoJsonData(map, SRC_WAYPOINTS, EMPTY_FEATURE_COLLECTION);

    clearMarkerMap(endpointMarkersRef.current);
    removeAircraftMarker();
    lastMarkersRouteKeyRef.current = 'history';

    const desiredHubs = new Set<string>();
    if (!p.compact) {
      const capped = historyGeo.airports.features.slice(0, 24);
      for (const f of capped) {
        const code = f.properties.iata;
        desiredHubs.add(code);
        if (!hubMarkersRef.current.has(code)) {
          const el = createHubMarkerEl(code, true);
          const marker = new Marker({
            element: el,
            anchor: 'bottom',
            offset: [0, -5],
            opacityWhenCovered: '0',
          })
            .setLngLat(f.geometry.coordinates)
            .addTo(map);
          hubMarkersRef.current.set(code, marker);
        }
      }
    }
    for (const [key, marker] of hubMarkersRef.current.entries()) {
      if (!desiredHubs.has(key)) {
        marker.remove();
        hubMarkersRef.current.delete(key);
      }
    }
    syncHubVisibility(map);

    if (!hasFittedStaticRef.current || forceCamera) {
      const pts = historyGeo.airports.features.map((f) => f.geometry.coordinates);
      fitStaticPoints(map, pts, p.compact);
      hasFittedStaticRef.current = true;
    }
  }

  function applyRouteGeoJsonAndAirports(map: MapLibreMap): void {
    const p = propsRef.current;
    if (!p.origin || !p.destination) return;

    const progress = p.telemetry
      ? p.telemetry.distanceTotalKm > 0
        ? clamp(p.telemetry.distanceCoveredKm / p.telemetry.distanceTotalKm, 0, 1)
        : clamp(p.telemetry.progress, 0, 1)
      : 0;
    const routeGeo = buildFlightRouteGeoJson(p.origin, p.destination, progress, p.airports);

    setGeoJsonData(map, SRC_HISTORY_ROUTES, EMPTY_FEATURE_COLLECTION);
    setGeoJsonData(map, SRC_HISTORY_AIRPORTS, EMPTY_FEATURE_COLLECTION);
    setGeoJsonData(map, SRC_COMPLETED, routeGeo.completed);
    setGeoJsonData(map, SRC_REMAINING, routeGeo.remaining);
    if (p.telemetry) {
      setGeoJsonData(map, SRC_RUNWAYS, buildRunwayFeatures(p.origin, p.destination, p.telemetry.phase));
    } else {
      setGeoJsonData(map, SRC_RUNWAYS, EMPTY_FEATURE_COLLECTION);
    }

    const markersKey = `${p.origin.iata}:${p.destination.iata}:${p.compact ? 'c' : 'f'}:${p.airports.length}`;
    if (lastMarkersRouteKeyRef.current !== markersKey) {
      lastMarkersRouteKeyRef.current = markersKey;
      // Static waypoint GeoJSON: updated strictly once per route / style load (zero periodic setData() thrashing)
      setGeoJsonData(map, SRC_WAYPOINTS, routeGeo.waypoints);

      const desiredEndpoints = new Map<string, Airport>([
        [`origin:${p.origin.iata}`, p.origin],
        [`dest:${p.destination.iata}`, p.destination],
      ]);
      for (const [key, marker] of endpointMarkersRef.current.entries()) {
        if (!desiredEndpoints.has(key)) {
          marker.remove();
          endpointMarkersRef.current.delete(key);
        }
      }
      for (const [key, ap] of desiredEndpoints.entries()) {
        if (!endpointMarkersRef.current.has(key)) {
          const el = createActiveAirportMarkerEl(ap.iata, p.compact);
          const marker = new Marker({
            element: el,
            anchor: 'center',
            opacityWhenCovered: '0',
          })
            .setLngLat([ap.lon, ap.lat])
            .addTo(map);
          endpointMarkersRef.current.set(key, marker);
        }
      }

      const desiredHubs = new Set<string>();
      if (!p.compact) {
        for (const f of routeGeo.airports.features) {
          if (f.properties.role !== 'hub') continue;
          const code = f.properties.iata;
          desiredHubs.add(code);
          if (!hubMarkersRef.current.has(code)) {
            const el = createHubMarkerEl(code, false);
            const marker = new Marker({
              element: el,
              anchor: 'center',
              opacityWhenCovered: '0',
            })
              .setLngLat(f.geometry.coordinates)
              .addTo(map);
            hubMarkersRef.current.set(code, marker);
          }
        }
      }
      for (const [key, marker] of hubMarkersRef.current.entries()) {
        if (!desiredHubs.has(key)) {
          marker.remove();
          hubMarkersRef.current.delete(key);
        }
      }
      syncHubVisibility(map);
    }
  }

  function applyAircraftMarker(map: MapLibreMap): void {
    const p = propsRef.current;
    if (!p.telemetry) {
      removeAircraftMarker();
      return;
    }

    const nextAcId = p.aircraft?.id ?? '__default__';
    if (!aircraftMarkerRef.current || aircraftIdRef.current !== nextAcId) {
      removeAircraftMarker();
      const handle = p.aircraft
        ? createAircraftMarkerDom(p.aircraft)
        : createFallbackAircraftMarkerHandle();
      handle.element.setAttribute('aria-label', `${p.aircraft?.name ?? 'Aircraft'} transponder`);
      handle.element.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (propsRef.current.compact) return;
        if (selectedNpcIdRef.current !== null) {
          selectedNpcIdRef.current = null;
          setSelectedNpc(null);
          syncNpcTrafficSelectionClasses();
        }
        setTransponderOpen((prev) => !prev);
      });
      const marker = new Marker({
        element: handle.element,
        anchor: 'center',
        rotationAlignment: 'map',
        pitchAlignment: 'map',
        opacityWhenCovered: '0',
        subpixelPositioning: true,
      })
        .setLngLat([p.telemetry.position.lon, p.telemetry.position.lat])
        .setRotation(p.telemetry.headingDeg)
        .addTo(map);

      aircraftHandleRef.current = handle;
      aircraftMarkerRef.current = marker;
      aircraftIdRef.current = nextAcId;
    } else {
      aircraftMarkerRef.current.setLngLat([p.telemetry.position.lon, p.telemetry.position.lat]);
      aircraftMarkerRef.current.setRotation(p.telemetry.headingDeg);
    }

    aircraftHandleRef.current?.update({
      headingDeg: p.telemetry.headingDeg,
      altitudeFt: p.telemetry.altitudeFt,
      groundSpeedKts: p.telemetry.groundSpeedKts,
      phase: p.telemetry.phase,
    });
  }

  function applyFollowCamera(map: MapLibreMap, forceCamera: boolean): void {
    const p = propsRef.current;
    if (!p.origin || !p.destination) return;

    if (!p.telemetry) {
      if (!hasFittedStaticRef.current || forceCamera) {
        fitStaticPoints(
          map,
          [
            [p.origin.lon, p.origin.lat],
            [p.destination.lon, p.destination.lat],
          ],
          p.compact,
        );
        hasFittedStaticRef.current = true;
      }
      return;
    }

    if (!followRef.current && !forceCamera) return;

    const targetLngLat: [number, number] = [p.telemetry.position.lon, p.telemetry.position.lat];
    const targetZoom = computeDynamicFollowZoom(
      p.telemetry.phase,
      p.telemetry.altitudeFt,
      p.telemetry.distanceTotalKm || haversineDistanceKm(p.origin, p.destination),
      p.compact,
    );
    const targetPitch = p.mode === 'globe' && !p.compact ? 38 : 0;
    const camOptions = {
      center: targetLngLat,
      zoom: targetZoom,
      pitch: targetPitch,
      bearing: 0,
    };

    const now = performance.now();

    if (!initialCameraAppliedRef.current) {
      map.jumpTo(camOptions);
      initialCameraAppliedRef.current = true;
      lastCameraEaseMsRef.current = now;
      lastCameraZoomRef.current = targetZoom;
      lastCameraPitchRef.current = targetPitch;
      return;
    }

    if (forceCamera) {
      if (p.ecoMode) {
        map.jumpTo(camOptions);
      } else {
        map.easeTo({
          ...camOptions,
          duration: CAMERA_EASE_DURATION_MS,
          essential: true,
        });
      }
      lastCameraEaseMsRef.current = now;
      lastCameraZoomRef.current = targetZoom;
      lastCameraPitchRef.current = targetPitch;
      return;
    }

    const elapsedSinceEase = now - lastCameraEaseMsRef.current;
    const zoomShifted =
      lastCameraZoomRef.current === null ||
      Math.abs(targetZoom - lastCameraZoomRef.current) >= CAMERA_ZOOM_DELTA_THRESHOLD;
    const pitchChanged =
      lastCameraPitchRef.current === null || lastCameraPitchRef.current !== targetPitch;

    // Check screen-space drift from viewport center (> 12% width/height)
    let drifted = false;
    const container = containerRef.current;
    if (container) {
      const vw = container.clientWidth;
      const vh = container.clientHeight;
      if (vw > 0 && vh > 0) {
        try {
          const pt = map.project(targetLngLat);
          drifted =
            Math.abs(pt.x - vw * 0.5) > vw * CAMERA_DRIFT_FRAC ||
            Math.abs(pt.y - vh * 0.5) > vh * CAMERA_DRIFT_FRAC;
        } catch {
          drifted = false;
        }
      }
    }

    const isStationaryPhase = p.telemetry.phase === 'BOARDING' || p.telemetry.phase === 'ARRIVED';
    const followIntervalMs = p.ecoMode ? CAMERA_EASE_INTERVAL_ECO_MS : CAMERA_EASE_INTERVAL_MS;
    const intervalElapsed = !isStationaryPhase && elapsedSinceEase >= followIntervalMs;

    if (zoomShifted || pitchChanged || drifted || intervalElapsed) {
      if (p.ecoMode) {
        map.jumpTo(camOptions);
      } else {
        map.easeTo({
          ...camOptions,
          duration: CAMERA_EASE_DURATION_MS,
          essential: true,
        });
      }
      lastCameraEaseMsRef.current = now;
      lastCameraZoomRef.current = targetZoom;
      lastCameraPitchRef.current = targetPitch;
    }
  }

  function applySceneData(map: MapLibreMap, forceCamera = false): void {
    if (!styleReadyRef.current || document.hidden) return;
    const p = propsRef.current;

    ensureCustomSourcesAndLayers(map, p.compact);

    const hasActiveRoute = Boolean(p.origin && p.destination);
    const hasHistory = Boolean(p.historyRoutes && p.historyRoutes.length > 0 && !hasActiveRoute);

    if (hasHistory) {
      applyHistoryScene(map, forceCamera);
      return;
    }

    if (!p.origin || !p.destination) {
      setGeoJsonData(map, SRC_HISTORY_ROUTES, EMPTY_FEATURE_COLLECTION);
      setGeoJsonData(map, SRC_HISTORY_AIRPORTS, EMPTY_FEATURE_COLLECTION);
      setGeoJsonData(map, SRC_COMPLETED, EMPTY_FEATURE_COLLECTION);
      setGeoJsonData(map, SRC_REMAINING, EMPTY_FEATURE_COLLECTION);
      setGeoJsonData(map, SRC_RUNWAYS, EMPTY_FEATURE_COLLECTION);
      setGeoJsonData(map, SRC_WAYPOINTS, EMPTY_FEATURE_COLLECTION);
      clearMarkerMap(endpointMarkersRef.current);
      clearMarkerMap(hubMarkersRef.current);
      removeAircraftMarker();
      lastMarkersRouteKeyRef.current = '';
      if (!hasFittedStaticRef.current) {
        map.jumpTo({ center: [20, 20], zoom: p.compact ? 1.0 : 1.5, pitch: 0, bearing: 0 });
        hasFittedStaticRef.current = true;
      }
      return;
    }

    const now = performance.now();
    applyRouteGeoJsonAndAirports(map);
    lastRouteDataMsRef.current = now;
    applyAircraftMarker(map);
    lastMarkerUpdateMsRef.current = now;
    lastPhaseRef.current = p.telemetry?.phase ?? null;
    applyFollowCamera(map, forceCamera);
  }

  function scheduleSceneUpdate(forceCamera = false, forceRoute = false): void {
    const map = mapRef.current;
    if (!map || !styleReadyRef.current || document.hidden) return;

    const p = propsRef.current;
    const hasActiveRoute = Boolean(p.origin && p.destination);

    if (forceCamera || !hasActiveRoute || !p.telemetry) {
      clearScheduledTimers();
      applySceneData(map, forceCamera);
      return;
    }

    ensureCustomSourcesAndLayers(map, p.compact);

    const now = performance.now();
    const curPhase = p.telemetry.phase;
    const prevPhase = lastPhaseRef.current;
    const phaseChanged = prevPhase !== curPhase;
    const runwayPhaseChanged =
      prevPhase !== null &&
      phaseChanged &&
      (isRunwayPhase(prevPhase) || isRunwayPhase(curPhase));
    lastPhaseRef.current = curPhase;

    // 1. Route GeoJSON (0.25 Hz = 4000ms cap; immediate on load / route / runway-phase change)
    const routeElapsed = now - lastRouteDataMsRef.current;
    if (forceRoute || runwayPhaseChanged || lastRouteDataMsRef.current === 0 || routeElapsed >= ROUTE_GEOJSON_THROTTLE_MS) {
      if (pendingRouteTimerRef.current !== null) {
        window.clearTimeout(pendingRouteTimerRef.current);
        pendingRouteTimerRef.current = null;
      }
      lastRouteDataMsRef.current = now;
      applyRouteGeoJsonAndAirports(map);
    } else if (pendingRouteTimerRef.current === null) {
      pendingRouteTimerRef.current = window.setTimeout(() => {
        pendingRouteTimerRef.current = null;
        if (!mapRef.current || !styleReadyRef.current || document.hidden) return;
        lastRouteDataMsRef.current = performance.now();
        applyRouteGeoJsonAndAirports(mapRef.current);
      }, ROUTE_GEOJSON_THROTTLE_MS - routeElapsed);
    }

    // 2. Aircraft Marker (0.5 Hz CRUISE, 2 Hz dynamic, 0 Hz BOARDING/ARRIVED once placed)
    const markerInterval = getMarkerIntervalMs(curPhase);
    const markerNeedsFirstDraw = !aircraftMarkerRef.current || phaseChanged || forceRoute;
    const markerElapsed = now - lastMarkerUpdateMsRef.current;

    if (markerNeedsFirstDraw || markerElapsed >= markerInterval) {
      if (pendingMarkerTimerRef.current !== null) {
        window.clearTimeout(pendingMarkerTimerRef.current);
        pendingMarkerTimerRef.current = null;
      }
      lastMarkerUpdateMsRef.current = now;
      applyAircraftMarker(map);
    } else if (Number.isFinite(markerInterval) && pendingMarkerTimerRef.current === null) {
      pendingMarkerTimerRef.current = window.setTimeout(() => {
        pendingMarkerTimerRef.current = null;
        if (!mapRef.current || !styleReadyRef.current || document.hidden) return;
        lastMarkerUpdateMsRef.current = performance.now();
        applyAircraftMarker(mapRef.current);
      }, markerInterval - markerElapsed);
    }

    // 3. Follow Plane Camera (jumpTo on lock & in Eco Mode; easeTo gated by 5000ms / 12% drift / >=0.35 zoom)
    applyFollowCamera(map, false);
  }

  // Initialize MapLibre instance strictly once per mount.
  useEffect(() => {
    const host = mapHostRef.current;
    if (!host) return;

    const initProps = propsRef.current;
    const initCenter: [number, number] = initProps.telemetry
      ? [initProps.telemetry.position.lon, initProps.telemetry.position.lat]
      : initProps.origin
        ? [initProps.origin.lon, initProps.origin.lat]
        : [20, 20];

    const startOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
    offlineFallbackActiveRef.current = startOffline;
    currentStyleIdRef.current = initProps.activeStyle;

    let map: MapLibreMap;
    try {
      map = new MapLibreMap({
        container: host,
        style: resolveStyleInput(initProps.activeStyle, startOffline),
        center: initCenter,
        zoom: initProps.telemetry ? (initProps.compact ? 2.5 : 4.2) : initProps.compact ? 1.0 : 1.6,
        pitch: initProps.mode === 'globe' && initProps.telemetry && !initProps.compact ? 38 : 0,
        bearing: 0,
        interactive: initProps.interactive && !initProps.compact,
        attributionControl: false,
        pixelRatio: Math.min(window.devicePixelRatio || 1, 1.25),
        canvasContextAttributes: { antialias: false },
        maxTileCacheSize: 24,
        fadeDuration: 150,
      });
    } catch (err) {
      setWebglError(err instanceof Error ? err.message : 'WebGL initialization failed');
      return;
    }

    if (!initProps.compact) {
      map.addControl(new AttributionControl({ compact: true }), 'bottom-right');
    }

    const handleStyleLoad = () => {
      styleReadyRef.current = true;
      const p = propsRef.current;
      try {
        map.setProjection({ type: p.mode === 'globe' ? 'globe' : 'mercator' });
      } catch {
        // Ignore projection errors if style hasn't finalized
      }
      try {
        map.setSky(getSkyForStyle(p.activeStyle));
      } catch {
        // Ignore sky errors on unsupported environments
      }
      if (!offlineFallbackActiveRef.current) {
        polishBaseStyle(map, p.activeStyle);
      }
      ensureCustomSourcesAndLayers(map, p.compact);
      lastMarkersRouteKeyRef.current = '';
      applySceneData(map, false);
    };

    const handleUserMove = (ev: { originalEvent?: Event }) => {
      if (!ev.originalEvent) return;
      if (!propsRef.current.telemetry) return;
      if (followRef.current) {
        followRef.current = false;
        setIsFollowing(false);
      }
    };

    const handleZoom = () => {
      syncHubVisibility(map);
    };

    const handleMapError = (ev: ErrorEvent) => {
      const errObj = ev.error as { name?: string; message?: string } | undefined;
      const lowerMsg = String(errObj?.message ?? '').toLowerCase();
      if (errObj?.name === 'AbortError' || lowerMsg.includes('abort')) {
        return;
      }

      const sourceId = (ev as ErrorEvent & { sourceId?: string }).sourceId;
      const browserOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
      const isStyleOrNetworkErr =
        browserOffline ||
        lowerMsg.includes('failed to fetch') ||
        lowerMsg.includes('network');
      const isTileErr = lowerMsg.includes('tile') || lowerMsg.includes('load');

      if (isStyleOrNetworkErr || isTileErr) {
        setIsOffline(true);
        // Only fall back to blank obsidian style if the style itself fails (never on a single tile error).
        const isStyleLevelFailure = browserOffline || (!sourceId && isStyleOrNetworkErr);
        if (isStyleLevelFailure && !styleReadyRef.current && !offlineFallbackActiveRef.current) {
          offlineFallbackActiveRef.current = true;
          map.setStyle(OFFLINE_FALLBACK_STYLE, { diff: false });
        }
      }
    };

    const handleSourceData = (ev: { sourceId?: string; isSourceLoaded?: boolean }) => {
      if (
        ev.isSourceLoaded &&
        ev.sourceId &&
        !ev.sourceId.startsWith('ff-') &&
        typeof navigator !== 'undefined' &&
        navigator.onLine !== false
      ) {
        setIsOffline(false);
      }
    };

    map.on('style.load', handleStyleLoad);
    map.on('dragstart', handleUserMove);
    map.on('wheel', handleUserMove);
    map.on('touchstart', handleUserMove);
    map.on('rotatestart', handleUserMove);
    map.on('pitchstart', handleUserMove);
    map.on('zoom', handleZoom);
    map.on('error', handleMapError);
    map.on('sourcedata', handleSourceData);

    const handleOnline = () => {
      setIsOffline(false);
      if (offlineFallbackActiveRef.current && mapRef.current) {
        offlineFallbackActiveRef.current = false;
        styleReadyRef.current = false;
        mapRef.current.setStyle(resolveStyleInput(propsRef.current.activeStyle, false), {
          diff: false,
        });
      }
    };
    const handleOffline = () => setIsOffline(true);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    const handleVisibility = () => {
      if (!document.hidden) {
        scheduleSceneUpdate(false, true);
        reconcileNpcTrafficTimer();
      } else {
        clearScheduledTimers();
        clearNpcTimer();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && containerRef.current) {
      resizeObserver = new ResizeObserver(() => {
        map.resize();
      });
      resizeObserver.observe(containerRef.current);
    }

    mapRef.current = map;

    return () => {
      clearScheduledTimers();
      clearNpcTimer();
      resizeObserver?.disconnect();
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      document.removeEventListener('visibilitychange', handleVisibility);
      clearMarkerMap(endpointMarkersRef.current);
      clearMarkerMap(hubMarkersRef.current);
      clearNpcMarkers();
      removeAircraftMarker();
      map.off('style.load', handleStyleLoad);
      map.off('dragstart', handleUserMove);
      map.off('wheel', handleUserMove);
      map.off('touchstart', handleUserMove);
      map.off('rotatestart', handleUserMove);
      map.off('pitchstart', handleUserMove);
      map.off('zoom', handleZoom);
      map.off('error', handleMapError);
      map.off('sourcedata', handleSourceData);
      map.remove();
      mapRef.current = null;
      styleReadyRef.current = false;
      styleEffectMountedRef.current = false;
      initialCameraAppliedRef.current = false;
      hasFittedStaticRef.current = false;
    };
  }, []);

  // Switch map style cleanly (re-applies route/layers/projection on style.load).
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (!styleEffectMountedRef.current) {
      styleEffectMountedRef.current = true;
      return;
    }

    const offlineNow = typeof navigator !== 'undefined' && navigator.onLine === false;
    if (currentStyleIdRef.current === activeStyle && !offlineFallbackActiveRef.current) return;
    if (offlineNow && offlineFallbackActiveRef.current && currentStyleIdRef.current === activeStyle) {
      return;
    }

    currentStyleIdRef.current = activeStyle;
    offlineFallbackActiveRef.current = offlineNow;
    styleReadyRef.current = false;
    map.setStyle(resolveStyleInput(activeStyle, offlineNow), { diff: false });
  }, [activeStyle]);

  // Switch 3D Globe vs 2D Flat Mercator projection immediately.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleReadyRef.current) return;
    try {
      map.setProjection({ type: mode === 'globe' ? 'globe' : 'mercator' });
      map.setSky(getSkyForStyle(activeStyle));
    } catch {
      // Style may still be swapping
    }
    if (propsRef.current.telemetry && followRef.current) {
      scheduleSceneUpdate(true);
    } else if (propsRef.current.telemetry && !followRef.current && mode === 'flat') {
      if (propsRef.current.ecoMode) {
        map.jumpTo({ pitch: 0 });
      } else {
        map.easeTo({ pitch: 0, duration: CAMERA_EASE_DURATION_ECO_MS, essential: true });
      }
    } else if (!propsRef.current.telemetry) {
      hasFittedStaticRef.current = false;
      scheduleSceneUpdate(true);
    }
  }, [mode]);

  // Reset static fit when route or history set changes.
  useEffect(() => {
    hasFittedStaticRef.current = false;
    initialCameraAppliedRef.current = false;
    lastRouteDataMsRef.current = 0;
    lastMarkerUpdateMsRef.current = 0;
    lastCameraEaseMsRef.current = 0;
    lastCameraZoomRef.current = null;
    lastCameraPitchRef.current = null;
    lastMarkersRouteKeyRef.current = '';
    lastPhaseRef.current = null;
    followRef.current = true;
    setIsFollowing(true);
    scheduleSceneUpdate(true, true);
  }, [origin?.iata, destination?.iata, historyRoutes]);

  // Throttled live telemetry / route / marker update.
  useEffect(() => {
    scheduleSceneUpdate(false);
  }, [telemetry, aircraft?.id, compact, airports]);

  const isHistoryMode = Boolean(
    historyRoutes && historyRoutes.length > 0 && !(origin && destination),
  );

  // Ambient NPC traffic DOM markers: low-CPU 4s (5s eco) interval, paused when hidden.
  useEffect(() => {
    reconcileNpcTrafficTimer();
    return () => {
      clearNpcTimer();
    };
  }, [compact, ecoMode, effectiveShowTraffic, isHistoryMode, origin?.iata, destination?.iata]);

  const handleStyleSelect = (nextStyle: MapStyleId) => {
    if (onMapStyleChange) {
      onMapStyleChange(nextStyle);
    } else {
      setInternalStyle(nextStyle);
    }
  };

  const handleToggleTraffic = () => {
    const next = !effectiveShowTraffic;
    if (onToggleTraffic) {
      onToggleTraffic(next);
    } else {
      setInternalShowTraffic(next);
    }
  };

  const handleCloseNpcPopover = () => {
    selectedNpcIdRef.current = null;
    setSelectedNpc(null);
    syncNpcTrafficSelectionClasses();
  };

  const handleRecenter = () => {
    followRef.current = true;
    setIsFollowing(true);
    scheduleSceneUpdate(true);
  };

  const modeLabel = mode === 'globe' ? '3D GLOBE' : '2D FLAT';
  const remKm = telemetry ? Math.round(telemetry.distanceRemainingKm) : 0;
  const remNm = telemetry ? Math.round(kmToNm(telemetry.distanceRemainingKm)) : 0;

  return (
    <div
      ref={containerRef}
      class={`ff-map ff-map--${mode} ${compact ? 'ff-map--compact' : ''} ${
        interactive && !compact ? 'ff-map--interactive' : ''
      } ${className}`.trim()}
      role="region"
      aria-label={mode === 'globe' ? '3D globe flight route map' : '2D flight route map'}
    >
      <div ref={mapHostRef} class="ff-map__viewport" />

      {webglError && (
        <div class="ff-map__offline" role="status" aria-live="polite">
          <span class="ff-map__offline-dot" aria-hidden="true" />
          <span>WebGL map unavailable ({webglError}); Cabin Window &amp; telemetry remain active</span>
        </div>
      )}

      {!compact && !webglError && isOffline && (
        <div class="ff-map__offline" role="status" aria-live="polite">
          <span class="ff-map__offline-dot" aria-hidden="true" />
          <span>Offline — map tiles unavailable; flight telemetry &amp; routes remain active</span>
        </div>
      )}

      {!compact && (
        <div class="ff-map__controls">
          <div class="ff-map__toggle" role="group" aria-label="Ambient air traffic">
            <button
              type="button"
              class={`ff-map__toggle-btn ff-map__tfc-btn ${
                effectiveShowTraffic ? 'ff-map__toggle-btn--active' : ''
              }`}
              aria-pressed={effectiveShowTraffic}
              aria-label="Toggle ambient air traffic"
              title={effectiveShowTraffic ? 'Hide ambient traffic' : 'Show ambient traffic'}
              onClick={handleToggleTraffic}
            >
              <span class="ff-map__tfc-label--full">TRAFFIC</span>
              <span class="ff-map__tfc-label--short">TFC</span>
            </button>
          </div>

          <div class="ff-map__toggle" role="group" aria-label="Map style">
            {STYLE_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                class={`ff-map__toggle-btn ${
                  activeStyle === opt.id ? 'ff-map__toggle-btn--active' : ''
                }`}
                aria-pressed={activeStyle === opt.id}
                onClick={() => handleStyleSelect(opt.id)}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {onModeChange && (
            <div class="ff-map__toggle" role="group" aria-label="Map projection">
              <button
                type="button"
                class={`ff-map__toggle-btn ${
                  mode === 'globe' ? 'ff-map__toggle-btn--active' : ''
                }`}
                aria-pressed={mode === 'globe'}
                onClick={() => onModeChange('globe')}
              >
                3D
              </button>
              <button
                type="button"
                class={`ff-map__toggle-btn ${
                  mode === 'flat' ? 'ff-map__toggle-btn--active' : ''
                }`}
                aria-pressed={mode === 'flat'}
                onClick={() => onModeChange('flat')}
              >
                2D
              </button>
            </div>
          )}
        </div>
      )}

      {!compact && selectedNpc && !transponderOpen && (
        <div class="ff-transponder ff-npc-transponder" role="dialog" aria-label="Traffic transponder details">
          <div class="ff-transponder__header">
            <div class="ff-transponder__id">
              <span class="ff-transponder__flight">{selectedNpc.callsign}</span>
              <span class="ff-transponder__aircraft">
                {selectedNpc.icaoType} · {selectedNpc.registration}
              </span>
            </div>
            <button
              type="button"
              class="ff-transponder__close"
              aria-label="Close traffic transponder"
              onClick={handleCloseNpcPopover}
            >
              ×
            </button>
          </div>
          <div class="ff-npc-transponder__grid">
            <div class="ff-transponder__cell">
              <span class="ff-transponder__label">ROUTE</span>
              <span class="ff-transponder__value">
                {selectedNpc.originIata} → {selectedNpc.destinationIata}
              </span>
            </div>
            <div class="ff-transponder__cell">
              <span class="ff-transponder__label">FL</span>
              <span class="ff-transponder__value">{selectedNpc.flightLevel}</span>
            </div>
            <div class="ff-transponder__cell">
              <span class="ff-transponder__label">GS</span>
              <span class="ff-transponder__value">
                {selectedNpc.groundSpeedKts.toLocaleString('en-US')}{' '}
                <span class="ff-transponder__sub">KTS</span>
              </span>
            </div>
          </div>
        </div>
      )}

      {!compact && transponderOpen && telemetry && (
        <div class="ff-transponder" role="dialog" aria-label="Aircraft transponder telemetry">
          <div class="ff-transponder__header">
            <div class="ff-transponder__id">
              <span class="ff-transponder__flight">{flightNumber ?? 'FF ---'}</span>
              <span class="ff-transponder__aircraft">
                {aircraft?.shortName ?? aircraft?.name ?? 'Aircraft'}
                {registration ? ` · ${registration}` : ''}
              </span>
            </div>
            <button
              type="button"
              class="ff-transponder__close"
              aria-label="Close transponder card"
              onClick={() => setTransponderOpen(false)}
            >
              ×
            </button>
          </div>
          <div class="ff-transponder__grid">
            <div class="ff-transponder__cell">
              <span class="ff-transponder__label">ALTITUDE</span>
              <span class="ff-transponder__value">
                {telemetry.altitudeFt.toLocaleString('en-US')} <span class="ff-transponder__sub">FT</span>
              </span>
            </div>
            <div class="ff-transponder__cell">
              <span class="ff-transponder__label">GROUND SPEED</span>
              <span class="ff-transponder__value">
                {telemetry.groundSpeedKts.toLocaleString('en-US')}{' '}
                <span class="ff-transponder__sub">KTS</span>
              </span>
            </div>
            <div class="ff-transponder__cell">
              <span class="ff-transponder__label">TRUE HDG</span>
              <span class="ff-transponder__value">
                {String(Math.round(telemetry.headingDeg) % 360).padStart(3, '0')}°
              </span>
            </div>
            <div class="ff-transponder__cell">
              <span class="ff-transponder__label">REMAINING</span>
              <span class="ff-transponder__value">
                {remKm.toLocaleString('en-US')} <span class="ff-transponder__sub">KM</span>{' '}
                <span class="ff-transponder__sub">/ {remNm.toLocaleString('en-US')} NM</span>
              </span>
            </div>
          </div>
        </div>
      )}

      {!compact && telemetry && !isFollowing && (
        <button type="button" class="ff-map__recenter" onClick={handleRecenter}>
          <span class="ff-map__recenter-dot" aria-hidden="true" />
          <span>RE-CENTER</span>
        </button>
      )}

      {!compact && (
        <div class="ff-map__caption">
          <span
            class={`ff-map__caption-dot ${
              telemetry && !isFollowing ? 'ff-map__caption-dot--free' : ''
            }`}
            aria-hidden="true"
          />
          <span>
            {modeLabel}
            {telemetry ? (isFollowing ? ' · FOLLOW' : ' · FREE ROAM') : ''}
          </span>
        </div>
      )}
    </div>
  );
}
