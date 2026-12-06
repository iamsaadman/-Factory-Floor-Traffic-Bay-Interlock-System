import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, apiUrl, ApiError, isBrowserSimulator, resetBrowserSimulation, type HistoryFilters, type Mode } from './api/client'
import type { Direction, JunctionState, SignalColor } from './api/types'

const directions: Direction[] = ['NORTH', 'SOUTH', 'EAST', 'WEST']
const eventTypes = ['JUNCTION_CREATED', 'PHASE_TRANSITION', 'CONTROLLER_ACK', 'STALE_CONTROLLER_RESPONSE', 'RECOVERY', 'DEGRADED', 'COMMAND_REJECTED', 'OUT_OF_ORDER_IGNORED']
const historyPageSize = 10
type StressResult = { label: string; status: string; details: string }
const tourSteps = [
  { title: 'A safer way to model a junction', text: 'Factory Floor Interlock is a traffic-control simulator for an industrial site. It demonstrates how vehicle telemetry, signal phases, and controller responses work together.' },
  { title: 'Read the live intersection', text: 'Desired lights are what the safety engine is requesting; actual lights change only after the controller acknowledges the command. Queues are calculated from vehicles that have arrived and not yet cleared.' },
  { title: 'Try the simulator', text: 'Choose a direction and vehicle, then send an arrival or clear event. Emergency arrivals receive priority. Manual green requests are intentionally rejected during clearance transitions or when safety conditions are not met.' },
  { title: 'Follow the safety trail', text: 'The status panel shows controller health and pending commands. Use ACK, NACK, or OFFLINE to simulate a controller response, and review the audit log to see recorded events and phase changes.' },
]

function Light({ color, label }: { color: SignalColor; label: string }) {
  return <span className={`light ${color.toLowerCase()}`} role="img" aria-label={`${label}: ${color}`} title={`${label}: ${color}`} />
}

function errorMessage(error: unknown) {
  if (error instanceof ApiError) return `${error.code}: ${error.message}`
  return error instanceof Error ? error.message : 'The request could not be completed.'
}

export default function App() {
  const queryClient = useQueryClient()
  const [selected, setSelected] = useState('junction-a')
  const [banner, setBanner] = useState('')
  const [streamStatus, setStreamStatus] = useState('Connecting to live updates…')
  const [vehicleId, setVehicleId] = useState('vehicle-1')
  const [direction, setDirection] = useState<Direction>('NORTH')
  const [vehicleType, setVehicleType] = useState('TRUCK')
  const [sequence, setSequence] = useState(1)
  const [createName, setCreateName] = useState('')
  const [historyEventType, setHistoryEventType] = useState('')
  const [historyDirection, setHistoryDirection] = useState<Direction | ''>('')
  const [historyMode, setHistoryMode] = useState<Mode | ''>('')
  const [historyFrom, setHistoryFrom] = useState('')
  const [historyTo, setHistoryTo] = useState('')
  const [historyOffset, setHistoryOffset] = useState(0)
  const [stressResults, setStressResults] = useState<StressResult[]>([])
  const [controllerBehaviour, setControllerBehaviour] = useState<'NORMAL' | 'MANUAL_MODE' | 'OFFLINE' | 'NACK_NEXT' | 'DELAYED'>('NORMAL')
  const [controllerDelay, setControllerDelay] = useState(1000)
  const [tourStep, setTourStep] = useState<number | null>(() => {
    try {
      return window.localStorage.getItem('factory-interlock-tour-complete') === 'true' ? null : 0
    } catch {
      return 0
    }
  })

  const junctions = useQuery({ queryKey: ['junctions'], queryFn: api.junctions, retry: 1 })
  const stateQuery = useQuery({ queryKey: ['state', selected], queryFn: () => api.state(selected), refetchInterval: 1000, retry: 1 })
  const historyFilters: HistoryFilters = {
    ...(historyEventType ? { eventType: historyEventType } : {}),
    ...(historyDirection ? { direction: historyDirection } : {}),
    ...(historyMode ? { mode: historyMode } : {}),
    ...(historyFrom ? { from: new Date(`${historyFrom}T00:00:00`).getTime() } : {}),
    ...(historyTo ? { to: new Date(`${historyTo}T23:59:59.999`).getTime() } : {}),
    limit: historyPageSize,
    offset: historyOffset,
  }
  const history = useQuery({
    queryKey: ['history', selected, historyFilters],
    queryFn: () => api.history(selected, historyFilters),
    refetchInterval: 3000,
    retry: 1,
  })

  useEffect(() => {
    if (isBrowserSimulator) {
      setStreamStatus('Browser-local simulation')
      return
    }
    const source = new EventSource(apiUrl(`/api/junctions/${encodeURIComponent(selected)}/stream`))
    source.onopen = () => setStreamStatus('Live updates connected')
    source.onmessage = (event) => {
      try {
        queryClient.setQueryData(['state', selected], JSON.parse(event.data) as JunctionState)
      } catch {
        setBanner('Live update received invalid data. Retrying from the server…')
      }
    }
    source.onerror = () => setStreamStatus('Live updates reconnecting…')
    return () => source.close()
  }, [selected, queryClient])

  useEffect(() => {
    const onSimulationError = (event: Event) => {
      if (event instanceof CustomEvent && typeof event.detail === 'string') setBanner(event.detail)
    }
    window.addEventListener('factory-interlock-simulation-error', onSimulationError)
    return () => window.removeEventListener('factory-interlock-simulation-error', onSimulationError)
  }, [])

  const action = useMutation({
    mutationFn: (work: () => Promise<unknown>) => work(),
    onSuccess: async () => {
      setBanner('')
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['state', selected] }),
        queryClient.invalidateQueries({ queryKey: ['history', selected] }),
      ])
    },
    onError: (error) => setBanner(errorMessage(error)),
  })

  const createJunction = useMutation({
    mutationFn: api.create,
    onSuccess: async (created) => {
      setBanner('')
      setCreateName('')
      setSelected(created.id)
      await queryClient.invalidateQueries({ queryKey: ['junctions'] })
    },
    onError: (error) => setBanner(errorMessage(error)),
  })

  const stressTest = useMutation({
    mutationFn: async () => {
      const runId = crypto.randomUUID()
      const truck = {
        event_id: `stress-truck-${runId}`,
        vehicle_id: `stress-truck-${runId}`,
        vehicle_type: 'TRUCK',
        direction: 'NORTH' as const,
        sequence_no: 1,
        timestamp: Date.now(),
        type: 'VEHICLE_ARRIVED' as const,
      }
      const requests: Array<{ label: string; run: () => Promise<string> }> = [
        { label: 'Truck arrival · NORTH', run: () => api.telemetry(selected, truck).then((response) => response.duplicate ? 'Duplicate event' : response.outcome?.type ?? 'Accepted') },
        { label: 'Emergency arrival · EAST', run: () => api.telemetry(selected, { ...truck, event_id: `stress-emergency-${runId}`, vehicle_id: `stress-emergency-${runId}`, vehicle_type: 'EMERGENCY', direction: 'EAST' }).then((response) => response.duplicate ? 'Duplicate event' : response.outcome?.type ?? 'Accepted') },
        { label: 'Manual green request · SOUTH', run: () => api.command(selected, { type: 'MANUAL_GREEN_REQUEST', direction: 'SOUTH', duration: 60 }).then(() => 'Accepted') },
        { label: 'Forklift arrival · WEST', run: () => api.telemetry(selected, { ...truck, event_id: `stress-forklift-${runId}`, vehicle_id: `stress-forklift-${runId}`, vehicle_type: 'FORKLIFT', direction: 'WEST' }).then((response) => response.duplicate ? 'Duplicate event' : response.outcome?.type ?? 'Accepted') },
        { label: 'Replay truck event ID', run: () => api.telemetry(selected, truck).then((response) => response.duplicate ? 'Duplicate event' : response.outcome?.type ?? 'Accepted') },
      ]
      const results = await Promise.allSettled(requests.map((request) => request.run()))
      return results.map((result, index): StressResult => {
        if (result.status === 'fulfilled') return { label: requests[index].label, status: result.value, details: '' }
        return {
          label: requests[index].label,
          status: result.reason instanceof ApiError ? `${result.reason.status} ${result.reason.code}` : 'Request failed',
          details: errorMessage(result.reason),
        }
      })
    },
    onSuccess: async (results) => {
      setStressResults(results)
      setBanner('')
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['state', selected] }),
        queryClient.invalidateQueries({ queryKey: ['history', selected] }),
      ])
    },
    onError: (error) => setBanner(errorMessage(error)),
  })

  const state = stateQuery.data
  const countdown = useMemo(
    () => state ? Math.max(0, state.phaseDeadlineAt - state.serverTime) : 0,
    [state],
  )
  const busy = action.isPending || createJunction.isPending || stressTest.isPending

  const telemetry = (type: 'VEHICLE_ARRIVED' | 'VEHICLE_CLEARED', emergency = false, emergencyDirection?: Direction) => {
    const payload = {
      event_id: crypto.randomUUID(),
      vehicle_id: emergency ? `emergency-${crypto.randomUUID().slice(0, 6)}` : vehicleId.trim(),
      vehicle_type: emergency ? 'EMERGENCY' : vehicleType,
      direction: emergencyDirection ?? direction,
      sequence_no: sequence,
      timestamp: Date.now(),
      type,
    }
    setSequence((value) => value + 1)
    action.mutate(() => api.telemetry(selected, payload))
  }

  const finishTour = () => {
    try {
      window.localStorage.setItem('factory-interlock-tour-complete', 'true')
    } catch {
      setBanner('The tour preference could not be saved, so it may appear again on your next visit.')
    }
    setTourStep(null)
  }
  const resetHistoryPage = () => setHistoryOffset(0)

  return (
    <main className="app-shell">
      {banner && (
        <div className="banner" role="alert">
          <span>{banner}</span>
          <button className="text-button" type="button" onClick={() => setBanner('')}>Dismiss</button>
        </div>
      )}

      <header className="topbar">
        <a className="brand" href={import.meta.env.BASE_URL} aria-label="Factory Floor Interlock home">
          <span className="brand-mark" aria-hidden="true">FI</span>
          <span><strong>Factory Floor</strong><small>{isBrowserSimulator ? 'BROWSER SIMULATION' : 'INTERLOCK CONTROL'}</small></span>
        </a>
        <div className="topbar-controls">
          <label className="junction-picker">
            <span>Junction</span>
            <select value={selected} onChange={(event) => { setSelected(event.target.value); setHistoryOffset(0) }} disabled={!junctions.data?.length}>
              {junctions.data?.map((junction) => <option key={junction.id} value={junction.id}>{junction.name}</option>)}
            </select>
          </label>
          {isBrowserSimulator && (
            <button
              className="text-button"
              type="button"
              onClick={() => {
                if (window.confirm('Reset simulation data saved in this browser?')) {
                  void resetBrowserSimulation().then(() => window.location.reload()).catch((error: unknown) => setBanner(errorMessage(error)))
                }
              }}
            >
              Reset local data
            </button>
          )}
          <button className="tour-button" type="button" onClick={() => setTourStep(0)}>Take the tour</button>
        </div>
      </header>

      <section className="page-intro">
        <div>
          <p className="eyebrow">OPERATIONS OVERVIEW</p>
          <h1>Junction control</h1>
          <p className="intro-copy">Monitor signal safety, simulate vehicle events, and inspect every controller decision.</p>
          {isBrowserSimulator && <p className="safety-note">Browser-only demo: simulation data is saved in this browser and is not shared with other devices.</p>}
        </div>
        {state && (
          <div className="intro-status">
            <span className={`badge ${state.mode.toLowerCase()}`}>{state.mode}</span>
            <span className="phase-label">Current phase <strong>{state.phase.replaceAll('_', ' ')}</strong></span>
          </div>
        )}
      </section>

      {junctions.isError && (
        <div className="query-error" role="alert">
          <span>Could not load junctions: {errorMessage(junctions.error)}</span>
          <button type="button" onClick={() => void junctions.refetch()}>Retry</button>
        </div>
      )}

      {!state && stateQuery.isLoading && <div className="loading-card" role="status">Loading junction status…</div>}
      {!state && stateQuery.isError && (
        <div className="query-error" role="alert">
          <span>Could not load this junction: {errorMessage(stateQuery.error)}</span>
          <button type="button" onClick={() => void stateQuery.refetch()}>Retry</button>
        </div>
      )}

      {state && (
        <>
          <section className="dashboard">
            <article className="panel intersection-panel">
              <div className="panel-heading">
                <div><p className="eyebrow">LIVE MONITOR</p><h2>Intersection</h2></div>
                <span className="connection"><i className={streamStatus.includes('connected') ? 'connected' : ''} />{streamStatus}</span>
              </div>
              <div className="intersection">
                {directions.map((item) => (
                  <div className={`arm ${item.toLowerCase()}`} key={item}>
                    <strong className="arm-direction">{item}</strong>
                    <div className="signal-row"><span>Desired</span><Light color={state.desiredSignals[item]} label={`${item} desired`} /><b>{state.desiredSignals[item]}</b></div>
                    <div className="signal-row"><span>Actual</span><Light color={state.actualSignals[item]} label={`${item} actual`} /><b>{state.actualSignals[item]}</b></div>
                    <div className="queue"><span>Vehicles waiting</span><strong>{state.queues?.[item] ?? 0}</strong></div>
                    {state.desiredSignals[item] !== state.actualSignals[item] && <small className="mismatch">Awaiting controller confirmation</small>}
                  </div>
                ))}
                <div className="intersection-center" aria-label={`Current phase ${state.phase.replaceAll('_', ' ')}`}>
                  <span>PHASE</span><strong>{state.phase.replaceAll('_', ' ')}</strong><b>{(countdown / 1000).toFixed(1)}s</b>
                </div>
              </div>
              <div className="legend"><span><i className="light red" />Red</span><span><i className="light yellow" />Yellow</span><span><i className="light green" />Green</span><span>Signals display {isBrowserSimulator ? 'simulated' : 'backend-confirmed'} controller state.</span></div>
            </article>

            <div className="side-column">
              <article className="panel">
                <div className="panel-heading"><div><p className="eyebrow">TEST THE SYSTEM</p><h2>Vehicle simulator</h2></div><span className="step-number">01</span></div>
                <label>Direction
                  <select value={direction} onChange={(event) => setDirection(event.target.value as Direction)}>
                    {directions.map((item) => <option key={item}>{item}</option>)}
                  </select>
                </label>
                <label>Vehicle type
                  <select value={vehicleType} onChange={(event) => setVehicleType(event.target.value)}>
                    {['TRUCK', 'FORKLIFT', 'EMPLOYEE_VEHICLE', 'EMERGENCY'].map((item) => <option key={item} value={item}>{item.replaceAll('_', ' ')}</option>)}
                  </select>
                </label>
                <label>Vehicle ID
                  <input value={vehicleId} onChange={(event) => setVehicleId(event.target.value)} maxLength={80} />
                </label>
                <div className="actions">
                  <button className="primary-button" type="button" disabled={busy || !vehicleId.trim()} onClick={() => telemetry('VEHICLE_ARRIVED')}>Record arrival</button>
                  <button className="secondary-button" type="button" disabled={busy || !vehicleId.trim()} onClick={() => telemetry('VEHICLE_CLEARED')}>Clear vehicle</button>
                </div>
                <p className="control-caption">Send an emergency arrival:</p>
                <div className="emergency-grid">
                  {directions.map((item) => <button key={item} className="emergency-button" type="button" disabled={busy} onClick={() => telemetry('VEHICLE_ARRIVED', true, item)}>{item}</button>)}
                </div>
                <div className="stress-test">
                  <div className="stress-heading"><strong>Concurrency check</strong><span>5 requests sent together</span></div>
                  <button className="secondary-button" type="button" disabled={busy} onClick={() => stressTest.mutate()}>
                    {stressTest.isPending ? 'Running stress test…' : 'Run concurrent stress test'}
                  </button>
                  {stressResults.length > 0 && (
                    <div className="stress-table-wrap">
                      <table className="stress-table">
                        <thead><tr><th>Request</th><th>Result</th></tr></thead>
                        <tbody>{stressResults.map((result) => <tr key={result.label}><td>{result.label}</td><td><span className={result.status.includes('409') || result.status.includes('503') || result.status === 'Request failed' ? 'stress-failed' : 'stress-ok'}>{result.status}</span>{result.details && <small>{result.details}</small>}</td></tr>)}</tbody>
                      </table>
                    </div>
                  )}
                </div>
              </article>

              <article className="panel">
                <div className="panel-heading"><div><p className="eyebrow">CONTROLLER</p><h2>System status</h2></div><span className={`controller-indicator ${state.controllerStatus.toLowerCase()}`} /></div>
                <div className="status-list">
                  <p><span>Controller connection</span><strong>{state.controllerStatus}</strong></p>
                  <p><span>Phase deadline</span><strong>{new Date(state.phaseDeadlineAt).toLocaleTimeString()}</strong></p>
                  <p><span>State version</span><strong>v{state.version}</strong></p>
                  <p><span>Pending command</span><code>{state.pendingCommand?.commandId ?? 'None'}</code></p>
                </div>
                <div className="actions command-actions">
                  <button className="secondary-button" type="button" disabled={busy} onClick={() => action.mutate(() => api.command(selected, { type: 'MANUAL_GREEN_REQUEST', direction, duration: 60 }))}>Request manual green</button>
                  <button className="text-button" type="button" disabled={busy} onClick={() => action.mutate(() => api.command(selected, { type: 'RETURN_TO_AUTOMATIC' }))}>Return to automatic</button>
                </div>
                <p className="safety-note">Manual requests may be rejected during a phase transition or while an emergency or controller fault is active.</p>
                {state.pendingCommand && (
                  <div className="ack-panel">
                    <span>Simulate controller response</span>
                    <div className="actions">
                      {(['ACK', 'NACK', 'OFFLINE'] as const).map((result) => (
                        <button key={result} className={result === 'ACK' ? 'ack-button' : 'secondary-button'} type="button" disabled={busy} onClick={() => action.mutate(() => api.ack(selected, state.pendingCommand!.commandId, result))}>{result}</button>
                      ))}
                      <button className="secondary-button" type="button" disabled={busy} onClick={() => action.mutate(() => api.ack(selected, state.pendingCommand!.commandId, 'ACK', controllerDelay))}>ACK after {controllerDelay} ms</button>
                    </div>
                  </div>
                )}
                <div className="behavior-control">
                  <label htmlFor="controller-behavior">Simulator behavior</label>
                  <div className="inline-form">
                    <select id="controller-behavior" value={controllerBehaviour} onChange={(event) => setControllerBehaviour(event.target.value as typeof controllerBehaviour)}>
                      {['NORMAL', 'MANUAL_MODE', 'OFFLINE', 'NACK_NEXT', 'DELAYED'].map((behavior) => <option key={behavior} value={behavior}>{behavior.replaceAll('_', ' ')}</option>)}
                    </select>
                    {controllerBehaviour === 'DELAYED' && <input aria-label="Controller delay in milliseconds" type="number" min={0} value={controllerDelay} onChange={(event) => setControllerDelay(Math.max(0, Number(event.target.value)))} />}
                    <button className="secondary-button" type="button" disabled={busy} onClick={() => action.mutate(() => api.behavior(selected, controllerBehaviour, controllerDelay))}>Apply</button>
                  </div>
                </div>
              </article>

              <article className="panel create-panel">
                <div className="panel-heading"><div><p className="eyebrow">SETUP</p><h2>Add a junction</h2></div></div>
                <form onSubmit={(event) => { event.preventDefault(); if (createName.trim()) createJunction.mutate({ name: createName.trim() }) }}>
                  <label htmlFor="junction-name">Junction name</label>
                  <div className="inline-form">
                    <input id="junction-name" value={createName} onChange={(event) => setCreateName(event.target.value)} placeholder="e.g. Loading Bay" maxLength={80} />
                    <button className="primary-button" type="submit" disabled={busy || !createName.trim()}>Add</button>
                  </div>
                </form>
              </article>
            </div>
          </section>

          <section className="panel audit-panel">
            <div className="panel-heading"><div><p className="eyebrow">TRACEABILITY</p><h2>Audit history</h2></div><span className="refresh-label">Refreshes automatically</span></div>
            <div className="audit-filters">
              <label>Event
                <select value={historyEventType} onChange={(event) => { setHistoryEventType(event.target.value); resetHistoryPage() }}>
                  <option value="">All events</option>
                  {eventTypes.map((eventType) => <option key={eventType} value={eventType}>{eventType.replaceAll('_', ' ')}</option>)}
                </select>
              </label>
              <label>Direction
                <select value={historyDirection} onChange={(event) => { setHistoryDirection(event.target.value as Direction | ''); resetHistoryPage() }}>
                  <option value="">All directions</option>
                  {directions.map((item) => <option key={item} value={item}>{item}</option>)}
                </select>
              </label>
              <label>Mode
                <select value={historyMode} onChange={(event) => { setHistoryMode(event.target.value as Mode | ''); resetHistoryPage() }}>
                  <option value="">All modes</option>
                  {(['AUTOMATIC', 'MANUAL', 'EMERGENCY', 'DEGRADED'] as const).map((item) => <option key={item} value={item}>{item}</option>)}
                </select>
              </label>
              <label>From
                <input type="date" value={historyFrom} onChange={(event) => { setHistoryFrom(event.target.value); resetHistoryPage() }} />
              </label>
              <label>To
                <input type="date" value={historyTo} onChange={(event) => { setHistoryTo(event.target.value); resetHistoryPage() }} />
              </label>
              <button className="text-button" type="button" onClick={() => { setHistoryEventType(''); setHistoryDirection(''); setHistoryMode(''); setHistoryFrom(''); setHistoryTo(''); resetHistoryPage() }}>Clear filters</button>
            </div>
            {history.isLoading && <p className="empty-state">Loading audit history…</p>}
            {history.isError && (
              <div className="query-error" role="alert"><span>Could not load audit history: {errorMessage(history.error)}</span><button type="button" onClick={() => void history.refetch()}>Retry</button></div>
            )}
            {history.data && history.data.rows.length === 0 && <p className="empty-state">{history.data.total === 0 ? 'No audit entries match these filters.' : 'No audit entries on this page.'}</p>}
            {history.data && history.data.rows.length > 0 && (
              <div className="table-scroll">
                <table>
                  <thead><tr><th>Time</th><th>Event</th><th>Mode</th><th>Phase</th><th>Direction</th></tr></thead>
                  <tbody>{history.data.rows.map((row) => <tr key={row.id}><td>{new Date(row.timestamp).toLocaleTimeString()}</td><td>{row.eventType.replaceAll('_', ' ')}</td><td><span className={`table-badge ${row.mode.toLowerCase()}`}>{row.mode}</span></td><td>{row.phase.replaceAll('_', ' ')}</td><td>{row.direction ?? '—'}</td></tr>)}</tbody>
                </table>
              </div>
            )}
            {history.data && history.data.total > 0 && (
              <div className="pagination">
                <span>{historyOffset + 1}–{Math.min(historyOffset + history.data.rows.length, history.data.total)} of {history.data.total}</span>
                <div>
                  <button className="secondary-button" type="button" disabled={historyOffset === 0} onClick={() => setHistoryOffset((offset) => Math.max(0, offset - historyPageSize))}>Previous</button>
                  <button className="secondary-button" type="button" disabled={historyOffset + historyPageSize >= history.data.total} onClick={() => setHistoryOffset((offset) => offset + historyPageSize)}>Next</button>
                </div>
              </div>
            )}
          </section>
        </>
      )}

      <footer>Factory Floor Interlock · A safety-first traffic control simulation</footer>

      {tourStep !== null && (
        <div className="tour-backdrop">
          <section className="tour-dialog" role="dialog" aria-modal="true" aria-labelledby="tour-title">
            <div className="tour-mark">FI</div>
            <p className="eyebrow">QUICK START · {tourStep + 1} OF {tourSteps.length}</p>
            <h2 id="tour-title">{tourSteps[tourStep].title}</h2>
            <p className="tour-copy">{tourSteps[tourStep].text}</p>
            <div className="tour-progress" aria-hidden="true">{tourSteps.map((step, index) => <i key={step.title} className={index <= tourStep ? 'active' : ''} />)}</div>
            <div className="tour-actions">
              <button className="text-button" type="button" onClick={finishTour}>Skip tour</button>
              {tourStep > 0 && <button className="secondary-button" type="button" onClick={() => setTourStep((value) => value === null ? 0 : value - 1)}>Back</button>}
              <button className="primary-button" type="button" onClick={() => tourStep === tourSteps.length - 1 ? finishTour() : setTourStep(tourStep + 1)}>
                {tourStep === tourSteps.length - 1 ? 'Start exploring' : 'Next'}
              </button>
            </div>
          </section>
        </div>
      )}
    </main>
  )
}
