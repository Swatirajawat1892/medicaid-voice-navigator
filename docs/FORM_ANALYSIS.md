# Form analysis — Ohio Medicaid ODM 07216 (Rev. 11/2025)

TASK-003A, 2026-12-15. Source: `forms/ohio-medicaid/2025-11/ODM07216fillx.pdf` (29 pages, SHA-256 in `manifest.json`), read in full as text, with every fillable page (5–11, 13, 17, 19, 21–27) and page 28 also checked as rendered images. The visible form is the source of truth; `ODM07216-widget-inventory.json` (967 widgets) was used only as a technical reference. Neither file was changed (a test checks both hashes).

- **Catalog:** 189 logical fields, 18 repeatable groups, 13 sections (`forms/ohio-medicaid/2025-11/`).
- **Coverage manifest:** `forms/ohio-medicaid/2025-11/coverage-manifest.json`, 92 entries. Tests check that all 967 widgets are assigned exactly once, all 29 pages are covered, and every official field is listed with a matching status.
- **Wording:** every recorded official label and printed option is compared with the PDF's text layer by a test (needs `pdftotext`; reported as skipped without it).

## What is implemented, and what is not

| Status | Meaning | Fields | Manifest entries | Widgets |
|---|---|---|---|---|
| implemented | Validated, asked by the planner, counted in progress | 104 | 46 | 491 |
| defined_only | Defined with rules and stable records; not asked, reported as unsupported | 42 | 18 | 376 |
| manual_only | Completed by a person on the form; no value is ever stored | 34 | 14 | 82 |
| external_party | Completed by the employer or board of elections | 9 | 4 | 18 |
| informational | Nothing to answer | 0 | 10 | 0 |
| requires_review / deferred | Not used as a status; unclear items are implemented conservatively and marked `needsReview` | 0 | 0 | 0 |

Three of the implemented fields are the engine's own setup questions, not part of the form. Two are "instruction gates" that turn a printed instruction into a question (mailing address differs; income changes month to month). Widgets are counted for accounting only: **no PDF mapping or PDF writing exists**.

| Part | Pages | Questions | Status |
|---|---|---|---|
| Instructions, notices, program descriptions | 1–4 | — | informational |
| Step 1 Applicant/contact | 5 | 1–20 | implemented; voter choice (Q18) manual_only |
| Step 2 Person 1 | 6–7 | 1–23 | implemented; SSN, immigration document type and ID manual_only |
| Step 2 Person 2 | 8–9 | 1–24 | same logical fields as Person 1 |
| Step 3 Income and expenses | 10–11 | 1–6 | implemented |
| Step 4 AI/AN | 11 | 1 | implemented |
| Step 5 Health coverage | 11 | 1–2 | implemented; policy numbers manual_only |
| Step 6 Read and sign | 12–13 | — | statements informational; signature manual_only |
| Step 7 Return the form | 13 | — | informational |
| Language notices; blank pages | 14–16; 18, 20 | — | informational |
| Appendix A Job coverage | 17 | 1–14 | Q1, Q3 defined_only; Q2 manual_only; **Q4–14 employer (external_party)** |
| Appendix B AI/AN | 19 | 1–4 | defined_only |
| Appendix C Representative, PHI | 21–22 | C1 1–20, C2 1–6 | manual_only |
| Appendix D Additional person | 23–24 | 1–24 | implemented through household records |
| Appendix E Aged, blind, disabled | 25–27 | 1–13 | defined_only; Medicare, account and policy numbers manual_only |
| Voter registration form (SEC4010) | 28–29 | 1–14 | manual_only; no widgets, no logical fields |

## Repeatable groups

| Group | Belongs to | Printed rows | Source |
|---|---|---|---|
| household_member (person_1 / additional) | — | 3 (Person 1, Person 2, one Appendix D) | Step 2, App. D |
| employment / self_employment | household member | 4 / 4 | Step 3 Q1 / Q3 |
| other_income | household member | 16 | Step 3 Q4 |
| yearly_income / expense | household member | 3 / 5 | Step 3 Q5 / Q6 |
| current_coverage | — (names its people) | 7 | Step 5 Q1 |
| employer_coverage → employer_coverage_person | — → job | 1 → 4 | App. A |
| ai_an_person | household member | 2 | App. B |
| abd_person, abd_income, resource, real_property, personal_property, vehicle, resource_transfer, abd_expense | household member | 2, 6, 29, 8, 5, 5, 6, 7 | App. E |

The engine accepts more records than the page prints. Record IDs come from a counter that is never reused; they are not positions or names.

## Rule inventory (verified against the printed instructions)

Rules live in `rules.ts`, `sections.ts`, `groups.ts` and the field files. Each row is tested in `tests/form-engine/ohio-rules.test.ts`.

| Printed instruction | Effect |
|---|---|
| p5 Q8 "if different from home address" | Mailing address only when it differs |
| p5 Q16 | Email address only when email is wanted |
| p5 Q19 ABD, Long-Term Care, Medicare Premium Assistance "(Also complete APPENDIX E)" | Appendix E |
| p6 Q6 / p8, p23 Q7 "No. Skip to question c" | Skips a and b only; **c is always asked** |
| Q6a–c / Q7a–c "If yes, list…" | Spouse, dependents, tax filer name and relationship |
| p6 Q8 / p8, p23 Q9 "No. Skip to the income questions in STEP 3" | Skips P1 Q9–23, P2/D Q10–24; **income still applies** |
| P1 Q10–11 / P2, D Q11–12 "Please also complete APPENDIX E" | Appendix E, for any person |
| P1 Q12–13 / Q13–14 "If not currently pregnant" | Recent pregnancy only after a confirmed No |
| P1 Q14–15 / Q15–16 | Naturalized only if citizen; immigration status only if not |
| P1 Q15 / Q16 "Yes. Fill in your document type and ID number" | Document fields (manual) |
| P1 Q17–19, 21 / Q18–20, 22 "If yes" | School, foster care, incarceration, other-state details |
| P2, D Q6 "If no, list address" | Separate address |
| p10 Step 3 Employed / Self-Employed / Not Employed | Opens Q1–2 / Q3 / neither; Q4 onward always |
| p10 Q2 "If yes, list individual(s)" | Who left a job |
| p11 Q5 "Complete only if… income changes from month to month" | Yearly income |
| p11 Step 4 "Yes. Please also complete APPENDIX B" | Appendix B; a record applies only if that person wants coverage (p19) |
| p11 Step 5 Q1 "If yes, check the type" | Coverage records; details by type |
| p11 Step 5 Q2 "Yes… APPENDIX A" | Appendix A |
| p17 Q3 "If yes, when can this person enroll" | Enrollment date |
| p17 Q13 "NO. Stop and return this form" | Skips Q14 |
| p19 Q2–3 "If yes, tribe name" / "If no, is this person eligible" | Follow-ups |
| p25 Q2, Q4 "If yes" | Medicare number (manual), care type |
| p6 "more than two people" | Appendix D pages needed from the third person |
| p1, p13 (no question on the form) | Appendix C when a representative is named or answering (engine question) |

All rules are three-valued. An unanswered, deferred or declined dependency gives **undetermined**, never "no". Branches use confirmed values only; a preview mode shows what a pending answer would do. Whether a list is finished matters too: Appendix E stays undetermined until a "yes" appears or the household list is declared complete.

**Never inferred:** pregnancy, citizenship, disability, marital status (including from joint filing), AI/AN status from race, dates of birth from age, pay frequency, gross from net, zero from unknown, or that the Step 1 contact is Person 1 (it is asked and read back). No eligibility rules exist.

## Person 1, Person 2 and Appendix D compared

| | Person 1 (p6–7) | Person 2 (p8–9) | Appendix D (p23–24) |
|---|---|---|---|
| Suffix box | yes | no | no |
| Relationship | preprinted SELF | Q2 | Q2 |
| Same address? | not asked | Q6 | Q6 |
| Numbering from taxes on | Q6–23 | Q7–24 | Q7–24 |
| Date next to *current* pregnancy | "Expected due date (optional)" | **"Pregnancy end date"** | "Expected due date (optional)" |
| Recent pregnancy wording | "that pregnancy" | "this pregnancy" | "this pregnancy" |
| Other-state benefits | "did you previously receive" | "has PERSON ever received" | "has this person ever received" |

One logical definition carries all three wordings, so there is a single set of rules.

## For review: ambiguous or inconsistent source

Implemented conservatively as described; please confirm or correct. **All 14 are still open.** Since TASK-003B the ones that affect a question are also stored on the field (`openIssues`), shown beside the question and on the review screen of `/application`, and keep the section from counting as complete.

1. **Who Step 1 describes.** "For you or for the person for whom you are applying", but also "one adult… the contact person"; Step 2 then starts "with yourself". The engine asks who is answering and whether the contact is Person 1. Only once that link is confirmed, the voice conversation fills Person 1's name from the confirmed Step 1 name (TASK-UX-001); nothing else is copied.
2. **Homeless checkbox.** No rule on whether an address is still needed. Address is still asked but becomes optional.
3. **Person 2 Q13 "Pregnancy end date"** for a current pregnancy. The engine asks for, and records, the expected due date. It does **not** decide that this answers the Person 2 line: that is an open issue for whoever is printed as Person 2, and any PDF mapping must wait for an official answer.
4. **"Recently" pregnant** is not defined. Asked as printed, with no timeframe suggested.
5. **"Lived in the U.S. since 1996" and "veteran or active-duty"** sit inside the immigration question with no condition of their own. Asked for every non-citizen who wants coverage, whatever the eligible-status answer.
6. **Main caregiver** has a precondition (lives with a child under 19) that is never asked. A person can mark it as not applying to them.
7. **Type of school** has no elementary or high-school choice.
8. **Benefits in another state** does not say which benefits.
9. **Step 3 status boxes** are household-level and may conflict (one person employed, another not). Any combination is accepted.
10. **"Left a job in the past 90 days" is skipped** for self-employed and not-employed households by the printed directions, though it seems most relevant to them. The directions are followed literally.
11. **Self-employment expenses** "should be listed here" but have no row. Offered as a choice; on paper they need an "Other" row.
12. **Step 5 "for anyone who needs health coverage"** prints no skip. Q1 is always asked, worded for people who need coverage, and only people who have not declined coverage can be named as covered. Q2 (job offer) is a separate question about everyone listed and is never derived from Q1.
13. **Appendix B Q4** has one amount box for three kinds of income.
14. **Appendix E** does not say who is listed when only a Step 1 program triggered it. People must be chosen by the person, never inferred: `/application` lists everyone with nobody preselected, including the person whose answer triggered the appendix.

Other choices: frequencies printed in Step 3 are weekly, biweekly and monthly beside a free-text box; "twice a month", "yearly" and "other" are engine additions marked `printedOnForm: false`. "Bimonthly" is refused as ambiguous. Hispanic/Latino has no printed "No", so skipping it is *declined*, not No.

## PDF widget problems (for a later PDF task)

Full list in the manifest under `pdfIssues`.

- **Person 1's naturalized-citizen buttons (p7) share a radio group with Appendix D Q22 (p24).** Filling one can clear the other.
- p24 Q22 has four overlapping buttons for one Yes/No.
- Appendix B dollar-amount boxes are named "How Often"; the real frequency boxes are separate.
- Many Yes/No pairs are independent, unnamed checkboxes ("undefined_6"), so both can be checked; Y/N table columns are free-text boxes.
- Appendix E Q9 Building "N" has the tooltip "Y".
- No widget exists for the Person 1 relationship (preprinted), the Appendix C signer-authority answer, or anything on pages 28–29.
- The PDF is encrypted with change, copy and annotation permissions off; filling it needs a decision on approved tooling.

## Manual, sensitive and human-only

- **Never collected by the engine:** SSNs (p6, p8, p17, p21–23), immigration document type and ID, Medicare numbers, policy and account numbers. The EIN belongs to the employer.
- **Signatures and authorizations:** Step 6 signature, date and representative box; all of Appendix C; the voter choice and form. The engine refuses values for these.
- The Step 6 statements must be read by the signer.

## Who is answering, and how questions are worded

The form says "you" for Person 1, but the person answering may be a representative or helper. `parties` in the form definition names the rules that decide this. "You" is used only after it is **confirmed** that the contact person is answering (Step 1 questions) and that this contact is Person 1 (Person 1's questions). Otherwise the person's name is used, or a neutral phrase until the name is known. Replacing Person 1 makes the wording neutral again until the link is checked.

| Answering | Recorded as | "You" | Appendix C |
|---|---|---|---|
| The contact person | The contact person | Step 1; Person 1's questions too if listed first | Only if a representative is named |
| A relative or friend | Someone helping | Never | Only if a representative is named |
| Healthcare staff | Someone helping | Never | Only if a representative is named |
| An authorized representative | An authorized representative | Never | Always |

By voice, an answer the helper gives about themselves ("I was born in 1960", "my number is ...") is not recorded for the applicant.

## Traces and privacy

Full rule traces contain answer values and are for synthetic development only (`/form-engine`; a test stops other code from using them). `projectTrace` / `projectExplanation` give a metadata-only view for later production use: which questions were consulted and which are open. It omits values, the value compared with, true/false results, record IDs, record counts and applicability, because each of these can reveal an answer. Nothing uses it yet.

## Using the engine for another form

`src/core/form-engine` has no Ohio or LLM, voice, Mastra or database code (tested). Provide a `FormDefinition` (sections, groups, fields with declarative rules) and call `createFormRegistry`, which rejects unknown references, impossible comparisons, unreachable scopes and cycles with a full list of problems. `tests/form-engine/engine.test.ts` runs the engine on a small unrelated form. Developer page: `/form-engine` (development builds only). Patient-facing page: `/application`.
