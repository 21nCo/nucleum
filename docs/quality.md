# Nucleum quality targets

1. No lost writes and offline use.
2. Fast edit feedback and launch.
3. Privacy between accounts.

Targets are proposed pending a measured baseline. New checks start report-only. A **gate** is a CI or release check that can block once tuned and verified. **Nightly** means a scheduled check that runs nightly unless the row specifies another cadence. **Manual** means a drill or inspection. Existing checks and contracts still apply. Tightening targets is allowed. Loosening requires owner approval.

Use release builds and scrubbed fixtures. Record the commit, surface, reference device, fixture, timing boundaries and sample count. Collect at least 100 observations for p95 latency and report cold and warm samples separately.

| Attribute | Proposed target | Label | Measurement |
| --- | --- | --- | --- |
| Performance | Edit feedback p95 <= 200 ms, cold launch to usable local content p95 <= 2 s, and peak browse/edit RSS <= 250 MiB. | Nightly | On a reference device for each supported surface, use a versioned 10,000-record fixture. Time native launch from OS request to visible, editable content using OS and app markers. Time cold web navigation separately to the same endpoint. Run reference browse and edit workflows, measuring edit latency and peak RSS. Collect two weeks of report-only results. |
| Durability | Zero acknowledged writes lost after a crash or supported upgrade. | Gate | Track acknowledged write IDs. Kill at the visible save acknowledgement before any extra wait or flush. Replay interrupted writes and upgrade from supported prior schemas. Verify each ID after reopening or migrating. |
| Restore | Restore a local export to a fresh profile within 15 min. | Manual | Drill monthly with a seeded profile. Time restore start to usable state and verify entity counts and hashes. |
| Offline use | Core read, create, edit, search and reopen workflows work offline after setup. | Gate | Run the capability matrix with networking disabled. |
| Privacy | Zero cross-account access or credential or user-content exposure in URLs, logs or diagnostics. Transfers follow declared account or sync boundaries. | Gate | Exercise two accounts, including switching and scoped deletion. Check transfer destinations and scan captures and diagnostics for synthetic markers. |
| Sync | After reconnect, 100 queued edits converge in p95 <= 30 s at 100 ms RTT, with zero lost or duplicate logical effects. | Nightly | Replay the workload on two devices with conflicts, duplicate and reordered deliveries, and a mid-sync restart. Time reconnect to matching state and empty outboxes. Verify the expected effect count per edit ID. |
| Self-hostability | Document a supported local or self-hosted path and verify every path claimed. | Gate | On a clean VM in the release lane, exercise install, create, read, update, delete, export and restore. Include sync where the path supports it. |
| Scalability | At 10,000 records, meet the performance budgets. At 50,000 records, browse and search p95 stay within 2x the reference. | Nightly | Weekly, run the full reference workload at 10,000 records and compare browse and search at both sizes on the same device with the same record mix. |
| Observability | Every failed migration or exhausted sync retry produces actionable diagnostics without sensitive payloads. | Gate | Inject both failures and verify the client diagnostic. Correlate with the dev service trace where available. |
| Cost | $0 required cloud spend for local-only use. | Gate | Run the local core suite without provider credentials and with external networking blocked. Verify required workflows make zero cloud requests. |

Live sync services also use the hosted API targets.
