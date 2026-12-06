# Engine State Diagram

```mermaid
stateDiagram-v2
  [*] --> ALL_RED
  ALL_RED --> GREEN_NS
  ALL_RED --> GREEN_EW
  GREEN_NS --> YELLOW_NS
  GREEN_EW --> YELLOW_EW
  YELLOW_NS --> ALL_RED
  YELLOW_EW --> ALL_RED
  ALL_RED --> FAIL_SAFE_RED: NACK / OFFLINE / timeout
  FAIL_SAFE_RED --> ALL_RED: recovery ACK
```
