import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import type { Feature, MultiPolygon } from 'geojson'
import { divIcon, geoJSON, latLngBounds, map as createMap, marker as createMarker } from 'leaflet'
import type { LatLngBounds, Map as LeafletMap, Marker, PointTuple } from 'leaflet'
import 'leaflet/dist/leaflet.css'
import germanyBoundary from './germany-boundary.json'
import { useMarketObservedCopy } from './marketObservedCopy'
import './MarketObservationMap.css'

type MapPoint = {
  id: string
  title: string
  employer: string | null
  locationLabel: string
  locationDistinction: string | null
  employerAddress?: string
  hasAlternatives: boolean
  latitude: number
  longitude: number
  precision: 'worksite' | 'city' | 'region'
}

type MapGroup = { key: string; latitude: number; longitude: number; points: MapPoint[] }

type OpenChoices = { keys: string[]; previousSelection: string | null }

type MapProps = {
  points: MapPoint[]
  selectedId: string | null
  onSelect: (id: string) => void
}

type MapState = {
  map: LeafletMap
  boundary: LatLngBounds
  markers: Map<string, Marker>
  selected: MapGroup | undefined
  fittedPoints: boolean
}

const precisionLabels = { worksite: 'mapWorksite', city: 'mapCity', region: 'mapRegion' } as const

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

const markerRadius = 22

function hasCoordinates(point: MapPoint) {
  return Number.isFinite(point.latitude) && Math.abs(point.latitude) <= 90 &&
    Number.isFinite(point.longitude) && Math.abs(point.longitude) <= 180
}

function groupByLocation(points: MapPoint[]) {
  const groups = new Map<string, MapGroup>()
  for (const point of points) {
    if (!hasCoordinates(point)) continue
    const { latitude, longitude } = point
    const key = `${latitude},${longitude}`
    const existing = groups.get(key)
    if (existing) existing.points.push(point)
    else groups.set(key, { key, latitude, longitude, points: [point] })
  }
  return groups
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

function pointerMarkerKeys({ map, markers }: MapState, clicked: string, event: MouseEvent) {
  const marker = markers.get(clicked)
  if (!marker || !event.detail) return [clicked]

  // Transparent touch targets can overlap even when the glyphs have distinct centers.
  const pointer = map.mouseEventToContainerPoint(event)
  let center = map.latLngToContainerPoint(marker.getLatLng())
  let nearestDistance = center.distanceTo(pointer)
  let keys = [clicked]
  for (const [key, candidate] of markers) {
    if (key === clicked) continue
    const point = map.latLngToContainerPoint(candidate.getLatLng())
    if (point.equals(center)) {
      keys.push(key)
      continue
    }
    const offset = point.subtract(pointer)
    const distance = point.distanceTo(pointer)
    if (Math.abs(offset.x) <= markerRadius && Math.abs(offset.y) <= markerRadius && distance < nearestDistance) {
      center = point
      nearestDistance = distance
      keys = [key]
    }
  }
  return keys
}

function updateMarker(marker: Marker, group: MapGroup, selected: boolean, expanded: boolean, choicesId: string,
  copy: ReturnType<typeof useMarketObservedCopy>['copy'], language: string) {
  const position = marker.getLatLng()
  if (position.lat !== group.latitude || position.lng !== group.longitude) {
    marker.setLatLng([group.latitude, group.longitude])
  }
  const element = marker.getElement()
  if (!element) return

  const point = group.points[0]
  const count = group.points.length
  const singleLabel = [point.title, point.hasAlternatives ? point.locationLabel : null,
    copy(precisionLabels[point.precision]), point.locationDistinction,
    point.employerAddress && `${copy('employerAddress')}: ${point.employerAddress}`].filter(Boolean).join(' · ')
  const groupLocation = group.points.some(item => item.locationDistinction) ? ` · ${group.latitude}°, ${group.longitude}°` : ''
  const label = count > 1 ? copy('mapSharedMarker', count) + groupLocation : singleLabel
  element.title = label
  element.setAttribute('aria-label', label)
  element.setAttribute('aria-pressed', String(selected))
  if (count > 1) element.dataset.count = count.toLocaleString(language)
  else delete element.dataset.count
  if (count > 1 || expanded) {
    element.setAttribute('aria-expanded', String(expanded))
    if (expanded) element.setAttribute('aria-controls', choicesId)
    else element.removeAttribute('aria-controls')
  } else {
    element.removeAttribute('aria-expanded')
    element.removeAttribute('aria-controls')
  }
  element.dataset.precision = group.points.some(choice => choice.precision === 'worksite') ? 'worksite' : point.precision
  marker.setZIndexOffset(selected ? 10_000 : 0)
}

export function MarketObservationMap({ points, selectedId, onSelect }: MapProps) {
  const { copy, language } = useMarketObservedCopy()
  const viewport = useRef<HTMLDivElement>(null)
  const state = useRef<MapState>(null)
  const activate = useRef<(keys: string[]) => void>(() => {})
  const [openChoices, setOpenChoices] = useState<OpenChoices | null>(null)
  const [focusedMarker, setFocusedMarker] = useState<string | null>(null)
  const titleId = useId()
  const instructionsId = useId()
  const choicesId = useId()
  const choicesList = useRef<HTMLElement>(null)
  const groups = useMemo(() => groupByLocation(points), [points])
  const selectedGroup = [...groups.values()].find(group => group.points.some(point => point.id === selectedId))
  const choiceGroups = openChoices?.keys.flatMap(key => groups.get(key) ?? []) ?? []
  const choices = openChoices && (selectedId === openChoices.previousSelection || (selectedGroup && choiceGroups.includes(selectedGroup)))
    ? choiceGroups.flatMap(group => group.points) : []
  const choiceMarker = choices.length > 1 ? choiceGroups[0]?.key : undefined
  const choiceLabel = copy(choiceGroups.length > 1 ? 'mapNearby' : 'mapSamePlace')
  const visibleCount = groups.size
  const focusedGroup = focusedMarker === null ? undefined : groups.get(focusedMarker)
  const focusedAddress = focusedGroup?.points.length === 1 ? focusedGroup.points[0].employerAddress : undefined

  useLayoutEffect(() => {
    activate.current = keys => {
      const next = keys.flatMap(key => groups.get(key)?.points ?? [])
      if (next.length === 0) return
      if (next.length > 1) setOpenChoices({ keys, previousSelection: selectedId })
      else {
        setOpenChoices(null)
        onSelect(next[0].id)
      }
    }
  }, [groups, selectedId, onSelect])

  useLayoutEffect(() => {
    if (openChoices) choicesList.current?.querySelector('button')?.focus()
  }, [openChoices])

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
    for (const [id, marker] of markers) {
      if (groups.has(id)) continue
      if (document.activeElement === marker.getElement()) viewport.current?.focus({ preventScroll: true })
      marker.remove()
      markers.delete(id)
    }

    for (const group of groups.values()) {
      let marker = markers.get(group.key)
      if (!marker) {
        const pin = createMarker([group.latitude, group.longitude], {
          icon: divIcon({ className: 'market-observation-map__marker', iconAnchor: [markerRadius, markerRadius], iconSize: [markerRadius * 2, markerRadius * 2] }),
          autoPanOnFocus: false,
          bubblingMouseEvents: false,
        }).addTo(map)
        const element = pin.getElement()
        pin.on('click', event => activate.current(pointerMarkerKeys(instance, group.key, event.originalEvent)))
        element?.addEventListener('keydown', (event) => {
          if (event.key !== 'Enter' && event.key !== ' ') return
          event.preventDefault()
          event.stopPropagation()
          activate.current([group.key])
        })
        element?.addEventListener('focus', () => {
          map.stop().panInside(pin.getLatLng(), { padding: [26, 26], animate: false })
          setFocusedMarker(group.key)
        })
        element?.addEventListener('blur', () => setFocusedMarker(null))
        markers.set(group.key, pin)
        marker = pin
      }
      updateMarker(marker, group, group.key === selectedGroup?.key, group.key === choiceMarker, choicesId, copy, language)
    }

    if (!instance.fittedPoints && markers.size > 0) {
      fitOverview(instance)
      instance.fittedPoints = true
    }

    const previous = instance.selected
    instance.selected = selectedGroup
    if (selectedGroup && selectedGroup.key !== previous?.key) {
      map.stop().panInside([selectedGroup.latitude, selectedGroup.longitude], {
        padding: [26, 26], animate: motionAllowed(), duration: 0.15,
      })
    }
  }, [choiceMarker, choicesId, copy, groups, language, selectedGroup])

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
      <h3 id={titleId}>{copy('mapTitle')}</h3>
      <div className="market-observation-map__controls" role="group" aria-label={copy('mapControls')}>
        <button type="button" aria-label={copy('zoomIn')} onClick={() => zoomBy(1)}>+</button>
        <button type="button" aria-label={copy('zoomOut')} onClick={() => zoomBy(-1)}>−</button>
        <button type="button" onClick={() => { if (state.current) fitOverview(state.current) }}>{copy('resetMap')}</button>
      </div>
    </div>
    <p id={instructionsId} className="market-observation-map__instructions">{copy('mapInstructions')}</p>
    <div className="market-observation-map__canvas">
      <div className="market-observation-map__viewport" ref={viewport} tabIndex={0} role="group" aria-label={copy('mapViewport')}
        aria-describedby={instructionsId} onKeyDown={handleMapKey} />
      {focusedAddress && <p className="market-observation-map__focused-address">
        {copy('employerAddress')}: {focusedAddress}
      </p>}
    </div>
    {choiceMarker && <section className="market-observation-map__choices" role="region" aria-label={choiceLabel}
      id={choicesId} ref={choicesList} onKeyDown={event => {
        if (event.key !== 'Escape') return
        event.preventDefault()
        event.stopPropagation()
        state.current?.markers.get(choiceMarker)?.getElement()?.focus()
        setOpenChoices(null)
      }}>
      <h4>{choiceLabel}</h4>
      <ul>
        {choices.map(point => <li key={point.id}>
          <button type="button" aria-pressed={selectedId === point.id} onClick={() => onSelect(point.id)}>
            <span>{point.title}</span>
            <small>{point.employer ?? copy('employerUnknown')}</small>
            <small>{point.locationLabel} · {copy(precisionLabels[point.precision])}
              {point.locationDistinction && ` · ${point.locationDistinction}`}</small>
            {point.employerAddress && <small>{copy('employerAddress')}: {point.employerAddress}</small>}
          </button>
        </li>)}
      </ul>
    </section>}
    <div className="market-observation-map__footer">
      <p>{visibleCount === 0 ? copy('noMapLocations')
        : copy(visibleCount === 1 ? 'mapLocationCountOne' : 'mapLocationCountMany', visibleCount)}</p>
      <a href="https://www.naturalearthdata.com/about/terms-of-use/" target="_blank" rel="noreferrer">{copy('mapAttribution')}</a>
    </div>
  </section>
}
