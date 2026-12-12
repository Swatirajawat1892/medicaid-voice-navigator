# Product scope — Monday demo

Build a voice-first assistant for Ohio Medicaid ODM 07216 (Rev. 11/2025), 27 application pages plus two voter registration pages. It supports natural barge-in, live structured form state, scoped EMR prefill, corrections, save/resume and a technical inspector. It is not a government eligibility decision-maker or a production-approved healthcare deployment.

## P0 demo flow
1. Start a synthetic application; disclose AI assistance. Connect microphone with clear mic/listening/speaking state and mute/stop controls.
2. Retrieve synthetic patient demographics and present candidates; user confirms or corrects.
3. Collect household members with stable IDs and explicit coverage decisions; apply person-specific skip rules.
4. Collect employment, gross amount and pay frequency; clarify uncertainty; correct a prior value.
5. Activate Appendix A for offered employer coverage; activate Appendix E for qualifying program choice, daily activity limitation or care request. Show conditional status and unanswered fields; appendix completion is not implied.
6. Review current data, save/resume and display provenance. Never sign or transmit.
7. Demonstrate actual tool traces, context changes and real eval results. PDF export is P1, subject to permission and mapping verification; structured review is fallback.

## Field scope (logical, not PDF widget names)
- Page 5 Step 1: name components, home/mailing address, homeless indicator, phone, email preference/email, preferred language, selected programs. Voter registration remains manual/out of scope; don't default to a choice.
- Pages 6–9 Step 2: person name, relationship, DOB (not inferred), residence, tax-filing/dependent indicators where implemented, marital status, coverage request, selected medical/care questions. Person 1 coverage Q8 no skips Q9–23; Person 2 Q9 no skips Q10–24; income remains applicable. Household inclusion follows page 6 rules, not merely co-residence. Extra household members supported in state; repeat PDF pages only after mapping approval.
- Pages 10–11 Step 3: employment status, employer name/address, gross pay per pay period, pay frequency, other income as scoped. Distinguish missing/zero and gross/net; do not presume frequency. Optional/unsupported fields remain explicitly uncollected.
- Page 11 Step 5: insurance type, applicable people, offered employer coverage. Page 17 Appendix A Q4–14 employer-provided; don't invent them. Page 7 Q10/11 and page 8 Q11/12 trigger Appendix E on yes; page 5 ABD/LTC/Medicare premium assistance selections also activate E. Page 11 Step 4 tribal membership activates B; if unsupported, flag for human review. C and signatures remain manual.

## UX
Desktop/iPad split view: voice + caption on left, per-person live form and progress on right; visible candidates/confirmed/deferred states, manual correction, human-help option, review screen. Developer-only route `/dev-console` with context snapshots, tool decisions and metrics. Mastra Studio on local port 4111.

Success: one synthetic end-to-end flow with genuine interruption, correct person attribution, persisted correction, conditional branch, resume and transparent test results. Full form, language coverage, PDF fidelity, real EMR auth, accessibility and healthcare compliance are follow-on work, not promised by demo.
