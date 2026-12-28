/**
 * Canonical prospect taxonomy — single source of truth matching TAXONOMY.md verbatim.
 * Slugs are stored values; labels are clean human-facing UI strings with no raw underscores.
 */

export const INDUSTRIES = [
  { slug: "PROFESSIONAL_SERVICES", label: "Professional Services" },
  { slug: "HEALTHCARE", label: "Healthcare" },
  { slug: "HOME_SERVICES", label: "Home Services" },
  { slug: "CONSTRUCTION_TRADES", label: "Construction & Trades" },
  { slug: "PROPERTY_REAL_ESTATE", label: "Property & Real Estate" },
  { slug: "HOSPITALITY_FOOD", label: "Hospitality & Food" },
  { slug: "BEAUTY_WELLNESS", label: "Beauty & Wellness" },
  { slug: "RETAIL_ECOMMERCE", label: "Retail & E-commerce" },
  { slug: "AUTOMOTIVE", label: "Automotive" },
  { slug: "EDUCATION_TRAINING", label: "Education & Training" },
  { slug: "TECHNOLOGY", label: "Technology" },
  { slug: "FINANCE_INSURANCE", label: "Finance & Insurance" },
  { slug: "CREATIVE_MEDIA", label: "Creative & Media" },
  { slug: "TRAVEL_TOURISM", label: "Travel & Tourism" },
  { slug: "AGRICULTURE", label: "Agriculture" },
  { slug: "MANUFACTURING", label: "Manufacturing" },
  { slug: "OTHER", label: "Other" },
] as const;

export type IndustrySlug = (typeof INDUSTRIES)[number]["slug"];

export const INDUSTRY_SLUGS: readonly [IndustrySlug, ...IndustrySlug[]] = [
  INDUSTRIES[0].slug,
  ...INDUSTRIES.slice(1).map((i) => i.slug),
];

export interface SeededBusinessType {
  readonly industrySlug: IndustrySlug;
  readonly slug: string;
  readonly label: string;
}

export const SEEDED_BUSINESS_TYPES: readonly SeededBusinessType[] = [
  // Professional Services (4)
  { industrySlug: "PROFESSIONAL_SERVICES", slug: "law-firm", label: "Law Firm" },
  { industrySlug: "PROFESSIONAL_SERVICES", slug: "accounting-firm", label: "Accounting Firm" },
  { industrySlug: "PROFESSIONAL_SERVICES", slug: "consultancy", label: "Consultancy" },
  { industrySlug: "PROFESSIONAL_SERVICES", slug: "recruitment-agency", label: "Recruitment Agency" },
  // Healthcare (5)
  { industrySlug: "HEALTHCARE", slug: "dentist", label: "Dentist" },
  { industrySlug: "HEALTHCARE", slug: "physiotherapy-clinic", label: "Physiotherapy Clinic" },
  { industrySlug: "HEALTHCARE", slug: "medical-clinic", label: "Medical Clinic" },
  { industrySlug: "HEALTHCARE", slug: "optician", label: "Optician" },
  { industrySlug: "HEALTHCARE", slug: "private-practice", label: "Private Practice" },
  // Home Services (5)
  { industrySlug: "HOME_SERVICES", slug: "plumbing-company", label: "Plumbing Company" },
  { industrySlug: "HOME_SERVICES", slug: "electrical-contractor", label: "Electrical Contractor" },
  { industrySlug: "HOME_SERVICES", slug: "cleaning-company", label: "Cleaning Company" },
  { industrySlug: "HOME_SERVICES", slug: "landscaper", label: "Landscaper" },
  { industrySlug: "HOME_SERVICES", slug: "pest-control", label: "Pest Control" },
  // Construction & Trades (4)
  { industrySlug: "CONSTRUCTION_TRADES", slug: "building-contractor", label: "Building Contractor" },
  { industrySlug: "CONSTRUCTION_TRADES", slug: "roofer", label: "Roofer" },
  { industrySlug: "CONSTRUCTION_TRADES", slug: "renovation-company", label: "Renovation Company" },
  { industrySlug: "CONSTRUCTION_TRADES", slug: "groundworks", label: "Groundworks" },
  // Property & Real Estate (3)
  { industrySlug: "PROPERTY_REAL_ESTATE", slug: "estate-agency", label: "Estate Agency" },
  { industrySlug: "PROPERTY_REAL_ESTATE", slug: "property-manager", label: "Property Manager" },
  { industrySlug: "PROPERTY_REAL_ESTATE", slug: "property-developer", label: "Property Developer" },
  // Hospitality & Food (4)
  { industrySlug: "HOSPITALITY_FOOD", slug: "restaurant", label: "Restaurant" },
  { industrySlug: "HOSPITALITY_FOOD", slug: "cafe", label: "Café" },
  { industrySlug: "HOSPITALITY_FOOD", slug: "hotel", label: "Hotel" },
  { industrySlug: "HOSPITALITY_FOOD", slug: "catering-company", label: "Catering Company" },
  // Beauty & Wellness (5)
  { industrySlug: "BEAUTY_WELLNESS", slug: "hair-salon", label: "Hair Salon" },
  { industrySlug: "BEAUTY_WELLNESS", slug: "barber-shop", label: "Barber Shop" },
  { industrySlug: "BEAUTY_WELLNESS", slug: "spa", label: "Spa" },
  { industrySlug: "BEAUTY_WELLNESS", slug: "gym", label: "Gym" },
  { industrySlug: "BEAUTY_WELLNESS", slug: "wellness-centre", label: "Wellness Centre" },
  // Retail & E-commerce (3)
  { industrySlug: "RETAIL_ECOMMERCE", slug: "retail-store", label: "Retail Store" },
  { industrySlug: "RETAIL_ECOMMERCE", slug: "boutique", label: "Boutique" },
  { industrySlug: "RETAIL_ECOMMERCE", slug: "online-shop", label: "Online Shop" },
  // Automotive (4)
  { industrySlug: "AUTOMOTIVE", slug: "auto-repair-shop", label: "Auto Repair Shop" },
  { industrySlug: "AUTOMOTIVE", slug: "car-dealership", label: "Car Dealership" },
  { industrySlug: "AUTOMOTIVE", slug: "detailing-studio", label: "Detailing Studio" },
  { industrySlug: "AUTOMOTIVE", slug: "car-rental", label: "Car Rental" },
  // Education & Training (4)
  { industrySlug: "EDUCATION_TRAINING", slug: "training-company", label: "Training Company" },
  { industrySlug: "EDUCATION_TRAINING", slug: "tutoring-service", label: "Tutoring Service" },
  { industrySlug: "EDUCATION_TRAINING", slug: "academy", label: "Academy" },
  { industrySlug: "EDUCATION_TRAINING", slug: "school", label: "School" },
  // Technology (3)
  { industrySlug: "TECHNOLOGY", slug: "saas-company", label: "SaaS Company" },
  { industrySlug: "TECHNOLOGY", slug: "it-services", label: "IT Services" },
  { industrySlug: "TECHNOLOGY", slug: "software-company", label: "Software Company" },
  // Finance & Insurance (3)
  { industrySlug: "FINANCE_INSURANCE", slug: "financial-adviser", label: "Financial Adviser" },
  { industrySlug: "FINANCE_INSURANCE", slug: "insurance-broker", label: "Insurance Broker" },
  { industrySlug: "FINANCE_INSURANCE", slug: "insurance-company", label: "Insurance Company" },
  // Creative & Media (4)
  { industrySlug: "CREATIVE_MEDIA", slug: "marketing-agency", label: "Marketing Agency" },
  { industrySlug: "CREATIVE_MEDIA", slug: "design-studio", label: "Design Studio" },
  { industrySlug: "CREATIVE_MEDIA", slug: "photography-studio", label: "Photography Studio" },
  { industrySlug: "CREATIVE_MEDIA", slug: "production-company", label: "Production Company" },
  // Travel & Tourism (3)
  { industrySlug: "TRAVEL_TOURISM", slug: "tour-operator", label: "Tour Operator" },
  { industrySlug: "TRAVEL_TOURISM", slug: "travel-agency", label: "Travel Agency" },
  { industrySlug: "TRAVEL_TOURISM", slug: "accommodation-provider", label: "Accommodation Provider" },
  // Agriculture (4)
  { industrySlug: "AGRICULTURE", slug: "farm", label: "Farm" },
  { industrySlug: "AGRICULTURE", slug: "agricultural-services", label: "Agricultural Services" },
  { industrySlug: "AGRICULTURE", slug: "agricultural-supplier", label: "Agricultural Supplier" },
  { industrySlug: "AGRICULTURE", slug: "food-processor", label: "Food Processor" },
  // Manufacturing (3)
  { industrySlug: "MANUFACTURING", slug: "manufacturer", label: "Manufacturer" },
  { industrySlug: "MANUFACTURING", slug: "fabricator", label: "Fabricator" },
  { industrySlug: "MANUFACTURING", slug: "industrial-supplier", label: "Industrial Supplier" },
  // Other (1)
  { industrySlug: "OTHER", slug: "other", label: "Other" },
] as const;

export const COMPANY_SIZES = [
  "SOLO",
  "MICRO",
  "SMALL",
  "SMALL_MEDIUM",
  "MEDIUM",
  "LARGE",
  "UNKNOWN",
] as const;

export type CompanySize = (typeof COMPANY_SIZES)[number];

export const OPPORTUNITIES = [
  "NO_WEBSITE",
  "OUTDATED_WEBSITE",
  "POOR_MOBILE_EXPERIENCE",
  "POOR_USER_EXPERIENCE",
  "WEAK_BRANDING",
  "WEAK_CONVERSION",
  "NO_LEAD_CAPTURE",
  "NO_ONLINE_BOOKING",
  "ECOMMERCE_OPPORTUNITY",
  "NEEDS_AUTOMATION",
  "NEEDS_WEB_APPLICATION",
  "WEBSITE_PERFORMANCE",
  "SEO_DISCOVERABILITY",
  "UNKNOWN",
] as const;

export type OpportunitySlug = (typeof OPPORTUNITIES)[number];

export const POTENTIAL_SERVICES = [
  "WEBSITE_DESIGN",
  "WEBSITE_REDESIGN",
  "WEBSITE_DEVELOPMENT",
  "LANDING_PAGE",
  "ECOMMERCE",
  "BRAND_IDENTITY",
  "BRAND_REFRESH",
  "UI_UX_DESIGN",
  "WEB_APPLICATION",
  "BOOKING_SYSTEM",
  "LEAD_GENERATION_SYSTEM",
  "BUSINESS_AUTOMATION",
  "WEBSITE_OPTIMISATION",
  "ONGOING_SUPPORT",
  "OTHER",
] as const;

export type PotentialServiceSlug = (typeof POTENTIAL_SERVICES)[number];

export const OPPORTUNITY_SERVICE_MAP: Record<
  OpportunitySlug,
  readonly PotentialServiceSlug[]
> = {
  NO_WEBSITE: ["WEBSITE_DESIGN"],
  OUTDATED_WEBSITE: ["WEBSITE_REDESIGN"],
  POOR_MOBILE_EXPERIENCE: ["WEBSITE_REDESIGN", "WEBSITE_OPTIMISATION"],
  POOR_USER_EXPERIENCE: ["UI_UX_DESIGN"],
  WEAK_BRANDING: ["BRAND_IDENTITY", "BRAND_REFRESH"],
  WEAK_CONVERSION: ["LANDING_PAGE", "WEBSITE_OPTIMISATION"],
  NO_LEAD_CAPTURE: ["LEAD_GENERATION_SYSTEM"],
  NO_ONLINE_BOOKING: ["BOOKING_SYSTEM"],
  ECOMMERCE_OPPORTUNITY: ["ECOMMERCE"],
  NEEDS_AUTOMATION: ["BUSINESS_AUTOMATION"],
  NEEDS_WEB_APPLICATION: ["WEB_APPLICATION"],
  WEBSITE_PERFORMANCE: ["WEBSITE_OPTIMISATION"],
  SEO_DISCOVERABILITY: ["WEBSITE_OPTIMISATION"],
  UNKNOWN: [],
};

export const FITS = ["STRONG", "GOOD", "POSSIBLE", "POOR", "UNKNOWN"] as const;

export type FitLevel = (typeof FITS)[number];

export const PRIORITIES = ["HIGH", "MEDIUM", "LOW", "DISQUALIFIED"] as const;

export type PriorityLevel = (typeof PRIORITIES)[number];

export const CONTACT_ROLES = [
  "OWNER",
  "FOUNDER",
  "MANAGING_DIRECTOR",
  "CEO",
  "MARKETING_DIRECTOR",
  "MARKETING_MANAGER",
  "OPERATIONS_DIRECTOR",
  "OPERATIONS_MANAGER",
  "GENERAL_MANAGER",
  "OTHER_DECISION_MAKER",
] as const;

export type ContactRole = (typeof CONTACT_ROLES)[number];

export const CONTACT_QUALITIES = [
  "VERIFIED",
  "UNVERIFIED",
  "RISKY",
  "BOUNCED",
  "UNKNOWN",
] as const;

export type ContactQuality = (typeof CONTACT_QUALITIES)[number];

export const STAGES = [
  "NEW",
  "RESEARCHED",
  "QUALIFIED",
  "CONTACTED",
  "FOLLOW_UP",
  "REPLIED",
  "MEETING",
  "PROPOSAL",
  "WON",
  "LOST",
  "DISQUALIFIED",
] as const;

export type PipelineStage = (typeof STAGES)[number];

export const CONTACTABILITIES = [
  "OK",
  "BOUNCED",
  "UNSUBSCRIBED",
  "DO_NOT_CONTACT",
] as const;

export type Contactability = (typeof CONTACTABILITIES)[number];

export type LabelKind =
  | "industry"
  | "businessType"
  | "companySize"
  | "opportunity"
  | "potentialService"
  | "fit"
  | "priority"
  | "contactRole"
  | "contactQuality"
  | "stage"
  | "contactability";

const INDUSTRY_LABELS: Record<IndustrySlug, string> = Object.fromEntries(
  INDUSTRIES.map((i) => [i.slug, i.label]),
) as Record<IndustrySlug, string>;

const BUSINESS_TYPE_LABELS: Record<string, string> = Object.fromEntries(
  SEEDED_BUSINESS_TYPES.map((bt) => [bt.slug, bt.label]),
);

const COMPANY_SIZE_LABELS: Record<CompanySize, string> = {
  SOLO: "Solo",
  MICRO: "Micro",
  SMALL: "Small",
  SMALL_MEDIUM: "Small–Medium",
  MEDIUM: "Medium",
  LARGE: "Large",
  UNKNOWN: "Unknown",
};

const OPPORTUNITY_LABELS: Record<OpportunitySlug, string> = {
  NO_WEBSITE: "No website",
  OUTDATED_WEBSITE: "Outdated website",
  POOR_MOBILE_EXPERIENCE: "Poor mobile experience",
  POOR_USER_EXPERIENCE: "Poor user experience",
  WEAK_BRANDING: "Weak branding",
  WEAK_CONVERSION: "Weak conversion",
  NO_LEAD_CAPTURE: "No lead capture",
  NO_ONLINE_BOOKING: "No online booking",
  ECOMMERCE_OPPORTUNITY: "E-commerce opportunity",
  NEEDS_AUTOMATION: "Needs automation",
  NEEDS_WEB_APPLICATION: "Needs web application",
  WEBSITE_PERFORMANCE: "Website performance",
  SEO_DISCOVERABILITY: "SEO & discoverability",
  UNKNOWN: "Unknown",
};

const POTENTIAL_SERVICE_LABELS: Record<PotentialServiceSlug, string> = {
  WEBSITE_DESIGN: "Website design",
  WEBSITE_REDESIGN: "Website redesign",
  WEBSITE_DEVELOPMENT: "Website development",
  LANDING_PAGE: "Landing page",
  ECOMMERCE: "E-commerce",
  BRAND_IDENTITY: "Brand identity",
  BRAND_REFRESH: "Brand refresh",
  UI_UX_DESIGN: "UI/UX design",
  WEB_APPLICATION: "Web application",
  BOOKING_SYSTEM: "Booking system",
  LEAD_GENERATION_SYSTEM: "Lead generation system",
  BUSINESS_AUTOMATION: "Business automation",
  WEBSITE_OPTIMISATION: "Website optimisation",
  ONGOING_SUPPORT: "Ongoing support",
  OTHER: "Other",
};

const FIT_LABELS: Record<FitLevel, string> = {
  STRONG: "Strong",
  GOOD: "Good",
  POSSIBLE: "Possible",
  POOR: "Poor",
  UNKNOWN: "Unknown",
};

const PRIORITY_LABELS: Record<PriorityLevel, string> = {
  HIGH: "High",
  MEDIUM: "Medium",
  LOW: "Low",
  DISQUALIFIED: "Disqualified",
};

const CONTACT_ROLE_LABELS: Record<ContactRole, string> = {
  OWNER: "Owner",
  FOUNDER: "Founder",
  MANAGING_DIRECTOR: "Managing Director",
  CEO: "CEO",
  MARKETING_DIRECTOR: "Marketing Director",
  MARKETING_MANAGER: "Marketing Manager",
  OPERATIONS_DIRECTOR: "Operations Director",
  OPERATIONS_MANAGER: "Operations Manager",
  GENERAL_MANAGER: "General Manager",
  OTHER_DECISION_MAKER: "Other Decision Maker",
};

const CONTACT_QUALITY_LABELS: Record<ContactQuality, string> = {
  VERIFIED: "Verified",
  UNVERIFIED: "Unverified",
  RISKY: "Risky",
  BOUNCED: "Bounced",
  UNKNOWN: "Unknown",
};

const STAGE_LABELS: Record<PipelineStage, string> = {
  NEW: "New",
  RESEARCHED: "Researched",
  QUALIFIED: "Qualified",
  CONTACTED: "Contacted",
  FOLLOW_UP: "Follow-up",
  REPLIED: "Replied",
  MEETING: "Meeting",
  PROPOSAL: "Proposal",
  WON: "Won",
  LOST: "Lost",
  DISQUALIFIED: "Disqualified",
};

const CONTACTABILITY_LABELS: Record<Contactability, string> = {
  OK: "OK",
  BOUNCED: "Bounced",
  UNSUBSCRIBED: "Unsubscribed",
  DO_NOT_CONTACT: "Do not contact",
};

const LABEL_MAPS: Record<LabelKind, Record<string, string>> = {
  industry: INDUSTRY_LABELS,
  businessType: BUSINESS_TYPE_LABELS,
  companySize: COMPANY_SIZE_LABELS,
  opportunity: OPPORTUNITY_LABELS,
  potentialService: POTENTIAL_SERVICE_LABELS,
  fit: FIT_LABELS,
  priority: PRIORITY_LABELS,
  contactRole: CONTACT_ROLE_LABELS,
  contactQuality: CONTACT_QUALITY_LABELS,
  stage: STAGE_LABELS,
  contactability: CONTACTABILITY_LABELS,
};

function fallbackHumanize(slug: string): string {
  const cleaned = slug.replace(/[_-]+/g, " ").trim().toLowerCase();
  if (!cleaned) return "";
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

/**
 * Returns a natural agency-friendly UI label for any canonical taxonomy slug,
 * never leaking raw underscores or DB slugs.
 */
export function humanLabel(kind: LabelKind, slug: string): string {
  const map = LABEL_MAPS[kind];
  if (map && Object.hasOwn(map, slug)) {
    return map[slug];
  }
  return fallbackHumanize(slug);
}
