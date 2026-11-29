import { useId, useLayoutEffect, useMemo, useRef } from 'react'
import type { KeyboardEvent } from 'react'
import type { Feature, MultiPolygon } from 'geojson'
import { divIcon, geoJSON, latLngBounds, map as createMap, marker as createMarker } from 'leaflet'
import type { LatLngBounds, Map as LeafletMap, Marker, PointTuple } from 'leaflet'
import 'leaflet/dist/leaflet.css'
import germanyBoundary from './germany-boundary.json'
import './MarketObservationMap.css'

type MapPoint = {
  id: string
  title: string
  latitude: number
  longitude: number
  precision: 'worksite' | 'city' | 'region'
}

type MapProps = {
  points: MapPoint[]
  selectedId: string | null
  onSelect: (id: string) => void
}

type MapState = {
  map: LeafletMap
  boundary: LatLngBounds
  markers: Map<string, Marker>
  selected: MapPoint | undefined
  fittedPoints: boolean
}

const precisionLabels: Record<MapPoint['precision'], string> = {
  worksite: 'Worksite',
  city: 'Approximate city location',
  region: 'Approximate region location',
}

const boundaryFeature: Feature<MultiPolygon> = {
  type: 'Feature',
  properties: germanyBoundary.properties,
  geometry: { type: 'MultiPolygon', coordinates: germanyBoundary.geometry.coordinates },
}

const panKeys: Record<string, PointTuple> = {
  ArrowUp: [0, -80],
  ArrowDown: [0, 80],
  ArrowLeft: [-80, 0],
  ArrowRight: [80, 0],
}

function hasCoordinates(point: MapPoint) {
  return Number.isFinite(point.latitude) && Math.abs(point.latitude) <= 90 &&
    Number.isFinite(point.longitude) && Math.abs(point.longitude) <= 180
}

function fitOverview({ map, boundary, markers }: MapState) {
  const bounds = latLngBounds(boundary.getSouthWest(), boundary.getNorthEast())
  for (const marker of markers.values()) bounds.extend(marker.getLatLng())
  if (Number.isFinite(map.getZoom())) map.stop()
  map.fitBounds(bounds, { padding: [24, 24], animate: false })
}

function motionAllowed() {
  return !window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function updateMarker(marker: Marker, point: MapPoint, selected: boolean) {
  const position = marker.getLatLng()
  if (position.lat !== point.latitude || position.lng !== point.longitude) {
    marker.setLatLng([point.latitude, point.longitude])
  }
  const element = marker.getElement()
  if (!element) return

  const label = `${point.title} · ${precisionLabels[point.precision]}`
  element.title = label
  element.setAttribute('aria-label', label)
  element.setAttribute('aria-pressed', String(selected))
  element.dataset.precision = point.precision
  marker.setZIndexOffset(selected ? 10_000 : 0)
}

export function MarketObservationMap({ points, selectedId, onSelect }: MapProps) {
  const viewport = useRef<HTMLDivElement>(null)
  const state = useRef<MapState>(null)
  const select = useRef(onSelect)
  const titleId = useId()
  const instructionsId = useId()
  const visiblePoints = useMemo(() => points.filter(hasCoordinates), [points])

  useLayoutEffect(() => { select.current = onSelect }, [onSelect])

  useLayoutEffect(() => {
    const element = viewport.current
    if (!element) return
    const map = createMap(element, {
      attributionControl: false,
      zoomControl: false,
      scrollWheelZoom: false,
      // Keyboard movement has the same reduced-motion behavior as the visible controls.
      keyboard: false,
      inertia: false,
      fadeAnimation: false,
      zoomAnimation: false,
      minZoom: 3,
      maxZoom: 13,
    })
    const layer = geoJSON(boundaryFeature, {
      interactive: false,
      style: { className: 'market-observation-map__boundary', fillOpacity: 1, weight: 1.5 },
    }).addTo(map)
    const instance: MapState = {
      map, boundary: layer.getBounds(), markers: new Map(), selected: undefined, fittedPoints: false,
    }
    state.current = instance
    fitOverview(instance)

    const resize = new ResizeObserver(() => map.invalidateSize({ animate: false, debounceMoveend: true }))
    resize.observe(element)
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
    function handleMotionChange(event: MediaQueryListEvent) {
      if (event.matches) map.stop()
    }
    motion.addEventListener('change', handleMotionChange)

    return () => {
      motion.removeEventListener('change', handleMotionChange)
      resize.disconnect()
      map.stop().remove()
      state.current = null
    }
  }, [])

  useLayoutEffect(() => {
    const instance = state.current
    if (!instance) return
    const { map, markers } = instance
    const byId = new Map(visiblePoints.map(point => [point.id, point]))

    for (const [id, marker] of markers) {
      if (byId.has(id)) continue
      if (document.activeElement === marker.getElement()) viewport.current?.focus({ preventScroll: true })
      marker.remove()
      markers.delete(id)
    }

    for (const point of byId.values()) {
      let marker = markers.get(point.id)
      if (!marker) {
        const pin = createMarker([point.latitude, point.longitude], {
          icon: divIcon({ className: 'market-observation-map__marker', iconAnchor: [22, 22], iconSize: [44, 44] }),
          autoPanOnFocus: false,
          bubblingMouseEvents: false,
        }).addTo(map)
        const element = pin.getElement()
        pin.on('click', () => select.current(point.id))
        element?.addEventListener('keydown', (event) => {
          if (event.key !== 'Enter' && event.key !== ' ') return
          event.preventDefault()
          event.stopPropagation()
          select.current(point.id)
        })
        element?.addEventListener('focus', () => {
          map.stop().panInside(pin.getLatLng(), { padding: [26, 26], animate: false })
        })
        markers.set(point.id, pin)
        marker = pin
      }
      updateMarker(marker, point, point.id === selectedId)
    }

    if (!instance.fittedPoints && markers.size > 0) {
      fitOverview(instance)
      instance.fittedPoints = true
    }

    const selected = selectedId === null ? undefined : byId.get(selectedId)
    const previous = instance.selected
    instance.selected = selected
    if (selected && (selected.id !== previous?.id || selected.latitude !== previous.latitude || selected.longitude !== previous.longitude)) {
      map.stop().panInside([selected.latitude, selected.longitude], {
        padding: [26, 26], animate: motionAllowed(), duration: 0.15,
      })
    }
  }, [selectedId, visiblePoints])

  function zoomBy(delta: number) {
    const map = state.current?.map
    if (map) map.stop().setZoom(map.getZoom() + delta, { animate: false })
  }

  function handleMapKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.target !== event.currentTarget || event.altKey || event.ctrlKey || event.metaKey) return
    const movement = panKeys[event.key]
    if (movement) {
      event.preventDefault()
      state.current?.map.stop().panBy(movement, { animate: motionAllowed(), duration: 0.15 })
    } else if (event.key === '+' || event.key === '=' || event.key === '-' || event.key === '_') {
      event.preventDefault()
      zoomBy(event.key === '+' || event.key === '=' ? 1 : -1)
    }
  }

  return <section className="market-observation-map" aria-labelledby={titleId}>
    <div className="market-observation-map__header">
      <h3 id={titleId}>Workplace map</h3>
      <div className="market-observation-map__controls" role="group" aria-label="Map controls">
        <button type="button" aria-label="Zoom in" onClick={() => zoomBy(1)}>+</button>
        <button type="button" aria-label="Zoom out" onClick={() => zoomBy(-1)}>−</button>
        <button type="button" onClick={() => { if (state.current) fitOverview(state.current) }}>Reset map view</button>
      </div>
    </div>
    <p id={instructionsId} className="market-observation-map__instructions">Use the arrow keys to pan and + or − to zoom when the map has focus.</p>
    <div className="market-observation-map__viewport" ref={viewport} tabIndex={0} role="group" aria-label="Map viewport"
      aria-describedby={instructionsId} onKeyDown={handleMapKey} />
    <div className="market-observation-map__footer">
      <p>{visiblePoints.length === 0 ? 'No workplaces can be shown on the map.' :
        `${visiblePoints.length} ${visiblePoints.length === 1 ? 'location shown' : 'locations shown'}. Dashed markers are approximate.`}</p>
      <a href="https://www.naturalearthdata.com/about/terms-of-use/" target="_blank" rel="noreferrer">Made with Natural Earth</a>
    </div>
  </section>
}
