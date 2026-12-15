/**
 * Other ways people say the printed choices, for the voice grounding check.
 * This only decides whether a spoken answer clearly matches a choice; it never
 * changes the choice, its meaning or the form's rules. A label itself always
 * matches and does not need to be listed.
 */
export const spokenChoices: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>> = {
  "parties.respondent_role": {
    contact_person: ["contact person", "the contact", "its for me", "its for myself", "for myself", "im applying for myself", "im the applicant", "i am the applicant", "im applying"],
    authorized_representative: ["authorized representative", "representative", "legal guardian"],
    helper: ["helping", "im helping", "helper", "helping someone", "just helping"],
  },
  "person.sex": { male: ["man", "boy"], female: ["woman", "girl"] },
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
