# Decision log

| Decision | Reason | Status |
|---|---|---|
| Fresh standalone repo | Avoid production coupling and preserve client repo security conventions | Proposed for owner approval |
| One repo, Next + persistent Mastra server/Studio | Reuse same domain services; long-lived realtime sockets | Proposed |
| Direct OpenAI WebRTC | Voice only, simpler path | Agreed direction |
| Mastra core 1.89.0 candidate | User registry output; confirm peer compatibility | Pending install |
| Synthetic-only data | Existing client uses Vertex AI under BAA; no approval for PHI in OpenAI demo | Required |
| PostgreSQL canonical state | Durable state and deterministic branching | Agreed direction |
| No video/LiveKit | User dropped video; minimize complexity | Agreed |
| PDF P1 | Template permissions and mapping need validation | Conditional |
