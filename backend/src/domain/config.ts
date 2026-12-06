import type { JunctionConfig } from './types.js'

export const DEFAULT_TIMINGS = {
  yellowMs: 5000,
  allRedMs: 2000,
  minimumGreenMs: 10000,
  maximumGreenMs: 60000,
  manualDefaultMs: 60000,
  manualMaximumMs: 300000,
  acknowledgementTimeoutMs: 3000,
} as const

export function createConfig(junctionId: string, overrides: {
  yellowMs?: number | undefined
  allRedMs?: number | undefined
  minimumGreenMs?: number | undefined
  maximumGreenMs?: number | undefined
  manualDefaultMs?: number | undefined
  manualMaximumMs?: number | undefined
  acknowledgementTimeoutMs?: number | undefined
  yellow?: number | undefined
  allRed?: number | undefined
} = {}): JunctionConfig {
  return {
    junctionId,
    yellowMs: overrides.yellowMs ?? overrides.yellow ?? DEFAULT_TIMINGS.yellowMs,
    allRedMs: overrides.allRedMs ?? overrides.allRed ?? DEFAULT_TIMINGS.allRedMs,
    minimumGreenMs: overrides.minimumGreenMs ?? DEFAULT_TIMINGS.minimumGreenMs,
    maximumGreenMs: overrides.maximumGreenMs ?? DEFAULT_TIMINGS.maximumGreenMs,
    manualDefaultMs: overrides.manualDefaultMs ?? DEFAULT_TIMINGS.manualDefaultMs,
    manualMaximumMs: overrides.manualMaximumMs ?? DEFAULT_TIMINGS.manualMaximumMs,
    acknowledgementTimeoutMs: overrides.acknowledgementTimeoutMs ?? DEFAULT_TIMINGS.acknowledgementTimeoutMs,
  }
}
