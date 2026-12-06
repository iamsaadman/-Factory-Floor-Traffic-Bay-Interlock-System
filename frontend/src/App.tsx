import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, ApiError } from './api/client'
import type { Direction, JunctionState, SignalColor } from './api/types'

const directions: Direction[] = ['NORTH', 'SOUTH', 'EAST', 'WEST']

function Light({ color, label }: { color: SignalColor; label: string }) {
  return <span className={`light ${color.toLowerCase()}`} title={`${label}: ${color}`} aria-label={`${label}: ${color}`} />
}

export default function App() {
  const queryClient = useQueryClient()
  const [selected, setSelected] = useState('junction-a')
  const [banner, setBanner] = useState('')
  const [vehicleId, setVehicleId] = useState('vehicle-1')
  const [direction, setDirection] = useState<Direction>('NORTH')
  const [vehicleType, setVehicleType] = useState('TRUCK')
  const [sequence, setSequence] = useState(1)
  const [createName, setCreateName] = useState('')
  const junctions = useQuery({ queryKey: ['junctions'], queryFn: api.junctions, retry: 1 })
  const stateQuery = useQuery({ queryKey: ['state', selected], queryFn: () => api.state(selected), refetchInterval: 1000 })
  const history = useQuery({ queryKey: ['history', selected], queryFn: () => api.history(selected), refetchInterval: 2000 })

  useEffect(() => {
    const source = new EventSource(`/api/junctions/${selected}/stream`)
    source.onmessage = (event) => {
      const state = JSON.parse(event.data) as JunctionState
      queryClient.setQueryData(['state', selected], state)
    }
    source.onerror = () => source.close()
    return () => source.close()
  }, [selected, queryClient])

  useEffect(() => {
    if (stateQuery.isError) setBanner('Backend is offline')
  }, [stateQuery.isError])

  const state = stateQuery.data
  const countdown = useMemo(() => state ? Math.max(0, state.phaseDeadlineAt - state.serverTime) : 0, [state])
  const mutation = useMutation({
    mutationFn: (work: () => Promise<unknown>) => work(),
    onError: (error) => setBanner(error instanceof ApiError ? `${error.code}: ${error.message}` : 'Request failed'),
  })

  const telemetry = async (type: 'VEHICLE_ARRIVED' | 'VEHICLE_CLEARED', emergency = false) => {
    const payload = {
      event_id: crypto.randomUUID(),
      vehicle_id: emergency ? `emergency-${crypto.randomUUID().slice(0, 6)}` : vehicleId,
      vehicle_type: emergency ? 'EMERGENCY' : vehicleType,
      direction,
      sequence_no: sequence,
      timestamp: Date.now(),
      type,
    }
    setSequence((value) => value + 1)
    await mutation.mutateAsync(() => api.telemetry(selected, payload))
  }

  const createJunction = async () => {
    if (!createName.trim()) return
    const created = await api.create({ name: createName.trim() })
    await queryClient.invalidateQueries({ queryKey: ['junctions'] })
    setSelected(created.id)
    setCreateName('')
  }

  return (
    <main>
      {banner && <div className="banner" role="alert">{banner}<button onClick={() => setBanner('')}>Dismiss</button></div>}
      <header>
        <h1>Factory Floor Interlock</h1>
        <label>Junction
          <select value={selected} onChange={(event) => setSelected(event.target.value)}>
            {junctions.data?.map((junction) => <option key={junction.id} value={junction.id}>{junction.name}</option>)}
          </select>
        </label>
        {state && <div className={`badge ${state.mode.toLowerCase()}`}>{state.mode}</div>}
      </header>

      {!state ? <div className="skeleton">Loading junction...</div> : (
        <>
          <section className="grid">
            <article className="panel">
              <h2>Intersection View</h2>
              <div className="intersection">
                {directions.map((item) => (
                  <div className={`arm ${item.toLowerCase()}`} key={item}>
                    <strong>{item}</strong>
                    <div>Desired <Light color={state.desiredSignals[item]} label="Desired" /></div>
                    <div>Actual <Light color={state.actualSignals[item]} label="Actual" /></div>
                    <div className="queue">Queue {state.queues[item]}</div>
                    {state.desiredSignals[item] !== state.actualSignals[item] && <small className="mismatch">Waiting for controller</small>}
                  </div>
                ))}
              </div>
              <div>Phase <strong>{state.phase}</strong> · {countdown} ms</div>
            </article>

            <article className="panel">
              <h2>Simulation Panel</h2>
              <label>Direction <select value={direction} onChange={(event) => setDirection(event.target.value as Direction)}>{directions.map((item) => <option key={item}>{item}</option>)}</select></label>
              <label>Vehicle type <select value={vehicleType} onChange={(event) => setVehicleType(event.target.value)}>{['TRUCK','FORKLIFT','EMPLOYEE_VEHICLE','EMERGENCY'].map((item) => <option key={item}>{item}</option>)}</select></label>
              <label>Vehicle ID <input value={vehicleId} onChange={(event) => setVehicleId(event.target.value)} /></label>
              <div className="actions">
                <button disabled={mutation.isPending} onClick={() => void telemetry('VEHICLE_ARRIVED')}>Arrive</button>
                <button disabled={mutation.isPending} onClick={() => void telemetry('VEHICLE_CLEARED')}>Clear</button>
                <button className="emergency" disabled={mutation.isPending} onClick={() => void telemetry('VEHICLE_ARRIVED', true)}>Emergency</button>
              </div>
              <hr />
              <button disabled={mutation.isPending} onClick={() => mutation.mutate(() => api.command(selected, { type: 'MANUAL_GREEN_REQUEST', direction, duration: 60 }))}>Request Manual Green</button>
              <button disabled={mutation.isPending} onClick={() => mutation.mutate(() => api.command(selected, { type: 'RETURN_TO_AUTOMATIC' }))}>Return to Automatic</button>
              {state.pendingCommand && <div className="actions">
                <button onClick={() => mutation.mutate(() => api.ack(selected, state.pendingCommand!.commandId, 'ACK'))}>ACK</button>
                <button onClick={() => mutation.mutate(() => api.ack(selected, state.pendingCommand!.commandId, 'NACK'))}>NACK</button>
                <button onClick={() => mutation.mutate(() => api.ack(selected, state.pendingCommand!.commandId, 'OFFLINE'))}>OFFLINE</button>
              </div>}
            </article>

            <article className="panel">
              <h2>Status</h2>
              <p>Controller: <strong>{state.controllerStatus}</strong></p>
              <p>Phase deadline: <strong>{new Date(state.phaseDeadlineAt).toLocaleTimeString()}</strong></p>
              <p>Pending: <code>{state.pendingCommand?.commandId ?? 'None'}</code></p>
              <p>Version: <strong>{state.version}</strong></p>
              <h3>Create Junction</h3>
              <input aria-label="Junction name" value={createName} onChange={(event) => setCreateName(event.target.value)} placeholder="Junction name" />
              <button onClick={() => void createJunction()}>Create</button>
            </article>
          </section>

          <section className="panel audit">
            <h2>Audit Log</h2>
            {!history.data ? <div>Loading...</div> : (
              <table>
                <thead><tr><th>Time</th><th>Event</th><th>Mode</th><th>Phase</th><th>Direction</th></tr></thead>
                <tbody>{history.data.rows.map((row) => <tr key={row.id}><td>{new Date(row.timestamp).toLocaleTimeString()}</td><td>{row.eventType}</td><td>{row.mode}</td><td>{row.phase}</td><td>{row.direction ?? '-'}</td></tr>)}</tbody>
              </table>
            )}
          </section>
        </>
      )}
      <footer>This console demonstrates live state, telemetry, manual commands, controller acknowledgement, and audit history. Signal states are always rendered from backend responses.</footer>
    </main>
  )
}
