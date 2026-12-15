import { eq } from "../../../../src/core/form-engine/rule-types";
import type { FieldDef, FieldOption } from "../../../../src/core/form-engine/types";
import { field, printed, src } from "../define";

const D = { section: "appendix_e", status: "defined_only" } as const;
const in_ = (group: string) => ({ ...D, group });
const money = { type: "money", check: { min: 0 } } as const;
const typeOther = (group: string, page: number, q: string, label = "Other – Type"): FieldDef =>
  field({ ...in_(group), id: `${group}.other_type`, type: "text", check: { maxLength: 60 }, when: eq(`${group}.type`, "other"), ask: "What is it?", sources: src([page, q, label]) });
const typeOf = (group: string, page: number, q: string, options: FieldOption[]): FieldDef => field({ ...in_(group), id: `${group}.type`, type: "enum", options, ask: "What type is it?", sources: src([page, q, "Type"]) });

/** Appendix E, pages 25-27. Defined with stable records; not collected in this release. */
export const appendixEFields: FieldDef[] = [
  // Q1 (name) comes from the linked household member.
  field({ ...in_("abd_person"), id: "abd_person.has_medicare", type: "boolean", ask: "Is {name} receiving or entitled to Medicare?", sources: src([25, "E Q2", "Is this person currently receiving or entitled to Medicare?"]) }),
  field({ ...in_("abd_person"), id: "abd_person.medicare_number", type: "sensitive_id", status: "manual_only", when: eq("abd_person.has_medicare", true), ask: "The Medicare number is written by hand on the official form and is not collected here.", sources: src([25, "E Q2", "If yes, Medicare number"]) }),
  field({ ...in_("abd_person"), id: "abd_person.is_blind", type: "boolean", ask: "Is {name} blind?", sources: src([25, "E Q3", "Is this person blind?"]) }),
  field({ ...in_("abd_person"), id: "abd_person.requests_care", type: "boolean", ask: "Is {name} requesting in-home care or nursing facility care?", sources: src([25, "E Q4", "Is this person requesting in-home care or nursing facility care?"]), notes: ["Similar to Step 2 Q11/Q12 but asked again; not copied."] }),
  field({ ...in_("abd_person"), id: "abd_person.care_type", type: "multi_select", when: eq("abd_person.requests_care", true), options: printed(["in_home", "In-home care"], ["nursing_facility", "Nursing facility care"]), ask: "Is that in-home care or nursing facility care?", sources: src([25, "E Q4", "If yes, select an option below"]) }),
  field({ ...in_("abd_person"), id: "abd_person.wants_rss", type: "boolean", ask: "Is {name} interested in applying for the Residential State Supplement program?", help: "RSS helps low-income adults who are at least 65 or have disabilities live in Residential Facilities.", sources: src([25, "E Q5", "Is this person interested in applying for the Residential State Supplement (RSS) program?"]) }),

  typeOf("abd_income", 25, "E Q6", printed(["ssi", "Supplemental Security Income (SSI)"], ["veterans_benefits", "Veterans’ Benefits"], ["workers_compensation", "Workers’ Compensation"], ["other", "Other"])),
  typeOther("abd_income", 25, "E Q6"),
  field({ ...in_("abd_income"), ...money, id: "abd_income.monthly_amount", ask: "How much is it per month?", sources: src([25, "E Q6", "Amount"]) }),

  typeOf("resource", 26, "E Q7", printed(
    ["retirement", "401(k)/Keogh/IRA/Retirement Pension"], ["able_account", "ABLE Account"], ["agency_payment_card", "Agency Payment Card"], ["annuity", "Annuity Account"], ["burial_insurance", "Burial Insurance"],
    ["burial_space", "Burial Space"], ["cash", "Cash/Uncashed Check/Uncashed Funds"], ["certificate_of_deposit", "Certificate of Deposit (CD)"], ["checking", "Checking Account"],
    ["continuing_care_entrance_fee", "Continuing Care Retirement Community Entrance Fee"], ["life_insurance_term", "Life Insurance - Term"], ["life_insurance_universal", "Life Insurance - Universal"],
    ["life_insurance_whole", "Life Insurance - Whole"], ["ltc_insurance", "Long-Term Care (LTC) Insurance"], ["money_market", "Money Market"], ["mutual_fund", "Mutual Fund"], ["prepaid_burial", "Prepaid Burial Contract"],
    ["promissory_note", "Promissory Note"], ["property_agreement", "Property Agreement (Mortgage/Deed)"], ["land_contract", "Real Property Sold on Land Contract"], ["savings", "Savings Account"], ["stocks_bonds", "Stocks/Bonds"],
    ["tribal_gaming", "Tribal Gaming Ongoing Distributions"], ["trust", "Trust"], ["other", "Other"],
  )),
  typeOther("resource", 26, "E Q7", "Other – Type"),
  field({ ...in_("resource"), id: "resource.account_number", type: "sensitive_id", status: "manual_only", ask: "Account and policy numbers are written by hand on the official form and are not collected here.", sources: src([26, "E Q7", "Account/Policy Number"], [26, "E Q8", "Account/Policy Number"]) }),
  field({ ...in_("resource"), ...money, id: "resource.value", ask: "What is its value?", sources: src([26, "E Q7", "Value"], [26, "E Q8", "Value"]) }),

  typeOf("real_property", 26, "E Q9", printed(["building", "Building"], ["noncitizen_sponsor_property", "Real Estate Property of Non-Citizen Sponsor"], ["house", "House/Condominium"], ["land", "Land"], ["life_estate", "Life Estate"], ["vacant_lot", "Lot – Vacant"], ["lot_with_buildings", "Lot with Buildings"], ["mobile_home", "Mobile Home"])),
  field({ ...in_("real_property"), id: "real_property.address", type: "address", ask: "What is the property's address?", sources: src([26, "E Q9", "Address"]) }),
  field({ ...in_("real_property"), ...money, id: "real_property.fair_market_value", ask: "What is its fair market value?", sources: src([26, "E Q9", "Fair Market Value"]) }),
  field({ ...in_("real_property"), id: "real_property.date_purchased", type: "date", check: { datePrecision: "partial", notFuture: true }, ask: "When was it purchased?", sources: src([26, "E Q9", "Date Purchased"]) }),
  field({ ...in_("real_property"), id: "real_property.date_listed_for_sale", type: "date", required: "optional", check: { datePrecision: "partial" }, ask: "If it is for sale, when was it listed?", sources: src([26, "E Q9", "Date Listed for Sale"]) }),

  typeOf("personal_property", 27, "E Q10", printed(["collectibles", "Collectibles/Jewelry"], ["crops", "Crops"], ["tools", "Tools"], ["livestock", "Livestock/Poultry"], ["other", "Other"])),
  typeOther("personal_property", 27, "E Q10"),
  field({ ...in_("personal_property"), id: "personal_property.date_obtained", type: "date", check: { datePrecision: "partial", notFuture: true }, ask: "When was it obtained?", sources: src([27, "E Q10", "Date Obtained"]) }),
  field({ ...in_("personal_property"), ...money, id: "personal_property.fair_market_value", ask: "What is its fair market value?", sources: src([27, "E Q10", "Fair Market Value"]) }),

  field({ ...in_("vehicle"), id: "vehicle.type", type: "text", check: { maxLength: 60 }, ask: "What type of vehicle is it?", help: "Include every vehicle with a household member on the registration, even if it does not run.", sources: src([27, "E Q11", "Type"]) }),
  field({ ...in_("vehicle"), id: "vehicle.year", type: "integer", check: { min: 1900, max: 2100 }, ask: "What year is it?", sources: src([27, "E Q11", "Year"]) }),
  field({ ...in_("vehicle"), id: "vehicle.make", type: "text", check: { maxLength: 60 }, ask: "What make is it?", sources: src([27, "E Q11", "Make"]) }),
  field({ ...in_("vehicle"), id: "vehicle.model", type: "text", check: { maxLength: 60 }, ask: "What model is it?", sources: src([27, "E Q11", "Model"]) }),
  field({ ...in_("vehicle"), ...money, id: "vehicle.fair_market_value", ask: "What is its fair market value?", sources: src([27, "E Q11", "Fair Market Value"]) }),

  field({ ...in_("resource_transfer"), id: "resource_transfer.description", type: "text", check: { maxLength: 200 }, ask: "What was sold, traded or given away?", sources: src([27, "E Q12", "Description"]) }),
  field({ ...in_("resource_transfer"), ...money, id: "resource_transfer.fair_market_value", ask: "What was its fair market value?", sources: src([27, "E Q12", "Fair Market Value"]) }),
  field({ ...in_("resource_transfer"), id: "resource_transfer.date", type: "date", check: { datePrecision: "partial", notFuture: true }, ask: "When was it sold, traded or given away?", sources: src([27, "E Q12", "Date Sold, Traded, or Given Away"]) }),
  field({ ...in_("resource_transfer"), ...money, id: "resource_transfer.amount_received", ask: "How much was it sold for?", sources: src([27, "E Q12", "Amount Sold For"]), notes: ["For a gift, zero must be stated; it is never assumed."] }),

  typeOf("abd_expense", 27, "E Q13", printed(["medical", "Medical Expenses"], ["medicare_premiums", "Medicare Premiums"], ["housing", "Housing Expenses"], ["utilities", "Utility Expenses"], ["other", "Other"])),
  typeOther("abd_expense", 27, "E Q13"),
  field({ ...in_("abd_expense"), ...money, id: "abd_expense.monthly_amount", ask: "How much is it per month?", sources: src([27, "E Q13", "Amount"]) }),
];
