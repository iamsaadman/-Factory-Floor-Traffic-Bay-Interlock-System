import type { Direction, JunctionState } from './types'

export type Mode = 'AUTOMATIC' | 'MANUAL' | 'EMERGENCY' | 'DEGRADED'
export interface HistoryFilters {
  eventType?: string
  direction?: Direction
  mode?: Mode
  from?: number
  to?: number
  limit?: number
  offset?: number
}

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); this.name = 'ApiError' }
}

const apiBaseUrl = (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/+$/, '')

export function apiUrl(path: string): string {
  return `${apiBaseUrl}${path}`
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(apiUrl(path), { ...init, headers: { 'Content-Type': 'application/json', ...init?.headers } })
  const body = await response.json().catch(() => ({ message: 'Request failed' }))
  if (!response.ok) throw new ApiError(response.status, body.code ?? 'REQUEST_FAILED', body.message ?? 'Request failed')
  return body as T
}

export const api = {
  junctions: () => request<Array<{ id: string; name: string; mode: string; phase: string }>>('/api/junctions'),
  state: (id: string) => request<JunctionState>(`/api/junctions/${id}`),
  telemetry: (id: string, payload: { event_id: string; vehicle_id: string; vehicle_type: string; direction: Direction; sequence_no: number; timestamp: number; type: 'VEHICLE_ARRIVED' | 'VEHICLE_CLEARED' }) =>
    request<{ duplicate: boolean; state: JunctionState; outcome?: { type: string; reason?: string } }>('/api/telemetry/events', { method: 'POST', body: JSON.stringify({ junction_id: id, ...payload }) }),
  command: (id: string, payload: unknown) => request<{ state: JunctionState }>(`/api/junctions/${id}/commands`, { method: 'POST', body: JSON.stringify(payload) }),
  ack: (id: string, commandId: string, result: 'ACK' | 'NACK' | 'OFFLINE', delayMs?: number) =>
    request<{ accepted: boolean }>('/api/controller/ack', { method: 'POST', body: JSON.stringify({ junctionId: id, commandId, result, ...(delayMs === undefined ? {} : { delayMs }) }) }),
  behavior: (id: string, behavior: 'NORMAL' | 'MANUAL_MODE' | 'OFFLINE' | 'NACK_NEXT' | 'DELAYED', delayMs?: number) =>
    request<{ accepted: boolean }>('/api/controller/behaviour', { method: 'POST', body: JSON.stringify({ junctionId: id, behaviour: behavior, ...(delayMs === undefined ? {} : { delayMs }) }) }),
  history: (id: string, filters: HistoryFilters = {}) => {
    const params = new URLSearchParams()
    for (const [key, value] of Object.entries(filters)) {
      if (value !== undefined) params.set(key, String(value))
    }
    const query = params.size ? `?${params.toString()}` : ''
    return request<{ total: number; rows: Array<{ id: number; timestamp: number; eventType: string; mode: Mode; phase: string; direction: string | null }> }>(`/api/junctions/${id}/history${query}`)
  },
  create: (payload: { id?: string; name: string }) => request<{ id: string }>('/api/junctions', { method: 'POST', body: JSON.stringify(payload) }),
}
