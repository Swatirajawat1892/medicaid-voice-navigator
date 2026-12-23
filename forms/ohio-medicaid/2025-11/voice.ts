const RELATIVES = ["mother", "mom", "father", "dad", "parents", "grandmother", "grandfather", "husband", "wife", "partner", "son", "daughter", "brother", "sister", "aunt", "uncle", "friend", "neighbor"];
const STAFF = ["nurse", "social worker", "case worker", "caseworker", "case manager", "care coordinator", "medical assistant", "patient navigator", "healthcare worker", "health care worker", "application counselor", "hospital staff", "clinic staff", "discharge planner", "patient advocate"];
/** Staff and relatives help; only a written or legal appointment makes an authorized representative (Appendix C, page 21). */
const HELPING = [
  ...RELATIVES.flatMap((r) => [`applying for my ${r}`, `apply for my ${r}`, `on behalf of my ${r}`, `for my ${r}`]), ...STAFF,
  ...["a patient", "my patient", "the patient", "our patient", "someone else", "somebody else", "another person"].flatMap((x) => [`applying for ${x}`, `on behalf of ${x}`, `assisting ${x}`, `helping ${x}`, `for ${x}`]),
  ...["hospital", "clinic", "patient", "nursing home", "healthcare", "health care"].map((x) => `${x} representative`), "work at the hospital", "work at a hospital", "work for the hospital", "work at the clinic", "work at a clinic", "work for the clinic", "work at the nursing home",
];

/**
 * Other ways people say the printed choices, for the voice grounding check.
 * This only decides whether a spoken answer clearly matches a choice; it never
 * changes the choice, its meaning or the form's rules. A label itself always
 * matches and does not need to be listed.
 */
export const spokenChoices: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>> = {
  "parties.respondent_role": {
    contact_person: ["contact person", "the contact", "its for me", "its for myself", "for myself", "im applying for myself", "im the applicant", "i am the applicant", "im applying"],
    authorized_representative: ["authorized representative", "representative", "legal guardian", "legally appointed", "power of attorney"],
    helper: ["helping", "im helping", "helper", "helping someone", "just helping", ...HELPING],
  },
  // Yes/no questions answered with the words of a "yes" ("U.S. citizen"). A "no" word in the reply always wins.
  "person.is_us_citizen_or_national": { yes: ["us citizen", "citizen", "us national", "american citizen", "american", "national", "citizen of the united states", "born here", "born in the us"] },
  "person.is_naturalized_citizen": { yes: ["naturalized", "naturalized citizen", "derived citizen", "derived"] },
  "person.is_married": { yes: ["married", "im married", "i am married"] },
  "person.sex": { male: ["man", "boy", /* how a single spoken "male" was transcribed */ "mail"], female: ["woman", "girl"] },
  "application.health_programs": {
    families: ["families", "family", "children", "adults", "medicaid for families", "adults children or families", "regular medicaid"],
    aged_blind_disabled: ["aged blind or disabled", "aged blind disabled", "blind", "disabled", "disability", "aged"],
    long_term_care: ["long term care", "nursing home"],
    medicare_premium_assistance: ["medicare premium", "medicare premium assistance", "medicare"],
  },
  "application.additional_programs": { help_me_grow: ["help me grow"], wic: ["wic", "w i c", "women infants and children"] },
  "income.employment_statuses": {
    employed: ["employed", "has a job", "have a job", "working", "work", "have jobs"],
    self_employed: ["self employed", "own business", "works for himself", "works for herself", "work for myself", "freelance"],
    not_employed: ["not employed", "unemployed", "not working", "doesnt work", "dont work", "nobody works", "no job"],
  },
  "income.other_types": {
    ssdi: ["ssdi", "social security disability", "disability"], ss_retirement: ["social security retirement", "social security"], ss_survivors: ["survivors", "survivor benefits"], unemployment: ["unemployment"],
    pensions: ["pension"], spousal_support: ["spousal support", "alimony"], contributions: ["contributions"], investments: ["investment"], scholarships_grants: ["scholarship", "grant", "grants", "scholarships"], gross_farming: ["farming"], gross_rental: ["rent", "rental"], royalties: ["royalty"],
  },
  "expenses.types": { dependent_care: ["dependent care", "child care", "childcare", "daycare", "day care"], support: ["support", "child support", "spousal support", "alimony"], self_employment: ["self employment", "business expenses"] },
  "current_coverage.type": { va: ["va", "v a", "veterans"], employer: ["employer", "employer insurance", "through work", "from work", "from my job", "through my job"] },
  "person.school_type": { college: ["college", "university", "higher education"], ged: ["ged", "g e d"], technical: ["technical"] },
  "person.school_enrollment": { full_time: ["full time"], half_time: ["half time", "part time"], less_than_half_time: ["less than half"] },
  "person.hispanic_or_latino": { puerto_rican: ["puerto rican"], chicano: ["chicano", "chicana"] },
  "person.race": { black: ["black", "african american"], american_indian_alaska_native: ["american indian", "alaska native", "native american"], guamanian_chamorro: ["guamanian", "chamorro"] },
};

/**
 * Answers that are the same answer once the person confirmed that the contact
 * person (Step 1) is the person listed first in the household (Person 1).
 * Only these name parts: everything else about Person 1 is asked, and nothing
 * is ever copied to anybody else. Read by the voice conversation (sameAnswers).
 */
export const contactIsPerson1 = {
  when: "parties.contact_is_person_1",
  from: { "applicant.first_name": "person.first_name", "applicant.middle_name": "person.middle_name", "applicant.last_name": "person.last_name", "applicant.suffix": "person.suffix" },
} as const;
