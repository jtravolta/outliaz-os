import { z } from "zod";
import {
  COMPANY_SIZES,
  CONTACT_QUALITIES,
  CONTACT_ROLES,
  CONTACTABILITIES,
  FITS,
  INDUSTRY_SLUGS,
  OPPORTUNITIES,
  POTENTIAL_SERVICES,
  PRIORITIES,
  STAGES,
} from "./taxonomy";

export const industrySlugSchema = z.enum(INDUSTRY_SLUGS);
export const companySizeSchema = z.enum(COMPANY_SIZES);
export const opportunitySlugSchema = z.enum(OPPORTUNITIES);
export const potentialServiceSlugSchema = z.enum(POTENTIAL_SERVICES);
export const fitLevelSchema = z.enum(FITS);
export const priorityLevelSchema = z.enum(PRIORITIES);
export const contactRoleSchema = z.enum(CONTACT_ROLES);
export const contactQualitySchema = z.enum(CONTACT_QUALITIES);
export const pipelineStageSchema = z.enum(STAGES);
export const contactabilitySchema = z.enum(CONTACTABILITIES);

export const workspaceRoleSchema = z.enum(["OWNER", "ADMIN", "MEMBER"]);
export type WorkspaceRole = z.infer<typeof workspaceRoleSchema>;

const prospectBaseSchema = z.object({
  companyName: z.string().trim().min(1, "Company name is required").max(200),
  websiteUrl: z.string().trim().url().optional().nullable(),
  domain: z.string().trim().max(255).optional().nullable(),
  industry: industrySlugSchema.optional().nullable(),
  businessTypeId: z.string().trim().min(1).optional().nullable(),
  companySize: companySizeSchema.optional(),
  employeeCountRaw: z
    .union([z.number().int().nonnegative(), z.string().max(64)])
    .optional()
    .nullable(),
  city: z.string().trim().max(120).optional().nullable(),
  region: z.string().trim().max(120).optional().nullable(),
  countryCode: z
    .string()
    .trim()
    .length(2, "Country code must be ISO-3166-1 alpha-2")
    .transform((v) => v.toUpperCase())
    .optional()
    .nullable(),
  market: z.string().trim().max(80).optional().nullable(),
  opportunities: z.array(opportunitySlugSchema).optional(),
  potentialServices: z.array(potentialServiceSlugSchema).optional(),
  fit: fitLevelSchema.optional(),
  priority: priorityLevelSchema.optional(),
  contactName: z.string().trim().max(160).optional().nullable(),
  contactRole: contactRoleSchema.optional().nullable(),
  contactEmail: z.string().trim().email().optional().nullable(),
  contactPhone: z.string().trim().max(64).optional().nullable(),
  contactLinkedinUrl: z.string().trim().url().optional().nullable(),
  contactQuality: contactQualitySchema.optional(),
  notes: z.string().max(10_000).optional().nullable(),
  source: z.string().trim().max(120).optional().nullable(),
});

export const prospectCreateSchema = prospectBaseSchema.extend({
  companySize: companySizeSchema.optional().default("UNKNOWN"),
  opportunities: z.array(opportunitySlugSchema).optional().default(["UNKNOWN"]),
  potentialServices: z.array(potentialServiceSlugSchema).optional().default([]),
  fit: fitLevelSchema.optional().default("UNKNOWN"),
  priority: priorityLevelSchema.optional().default("MEDIUM"),
  contactQuality: contactQualitySchema.optional().default("UNKNOWN"),
});

export type ProspectCreateInput = z.infer<typeof prospectCreateSchema>;

export const prospectUpdateSchema = prospectBaseSchema.partial().extend({
  contactability: contactabilitySchema.optional(),
});

export type ProspectUpdateInput = z.infer<typeof prospectUpdateSchema>;

export const stageTransitionSchema = z
  .object({
    to: pipelineStageSchema,
    closedReason: z.string().trim().max(1000).optional().nullable(),
    gateOverrideReason: z.string().trim().max(1000).optional().nullable(),
  })
  .superRefine((data, ctx) => {
    if (
      (data.to === "LOST" || data.to === "DISQUALIFIED") &&
      (!data.closedReason || data.closedReason.trim().length < 3)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["closedReason"],
        message: "A closed reason of at least 3 characters is required",
      });
    }
    if (
      data.gateOverrideReason !== undefined &&
      data.gateOverrideReason !== null &&
      data.gateOverrideReason.trim().length > 0 &&
      data.gateOverrideReason.trim().length < 10
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["gateOverrideReason"],
        message: "Gate override reason must be at least 10 characters",
      });
    }
  });

export type StageTransitionInput = z.infer<typeof stageTransitionSchema>;

const offerBaseSchema = z.object({
  name: z.string().trim().min(1, "Offer name is required").max(160),
  summary: z.string().trim().min(1, "Offer summary is required").max(2000),
  targetIndustries: z.array(industrySlugSchema).optional(),
  targetServices: z.array(potentialServiceSlugSchema).optional(),
  valueProp: z.string().trim().max(4000).optional().nullable(),
  proofPoints: z.string().trim().max(4000).optional().nullable(),
  ctaText: z.string().trim().max(300).optional().nullable(),
  active: z.boolean().optional(),
});

export const offerCreateSchema = offerBaseSchema.extend({
  targetIndustries: z.array(industrySlugSchema).optional().default([]),
  targetServices: z.array(potentialServiceSlugSchema).optional().default([]),
  active: z.boolean().optional().default(true),
});

export type OfferCreateInput = z.infer<typeof offerCreateSchema>;

export const offerUpdateSchema = offerBaseSchema.partial();

export type OfferUpdateInput = z.infer<typeof offerUpdateSchema>;

const sequenceBaseSchema = z.object({
  name: z.string().trim().min(1, "Sequence name is required").max(160),
  description: z.string().trim().max(2000).optional().nullable(),
  offerId: z.string().trim().min(1).optional().nullable(),
  status: z.enum(["DRAFT", "ACTIVE", "PAUSED", "ARCHIVED"]).optional(),
});

export const sequenceCreateSchema = sequenceBaseSchema.extend({
  status: z
    .enum(["DRAFT", "ACTIVE", "PAUSED", "ARCHIVED"])
    .optional()
    .default("DRAFT"),
});

export type SequenceCreateInput = z.infer<typeof sequenceCreateSchema>;

export const sequenceUpdateSchema = sequenceBaseSchema.partial();

export type SequenceUpdateInput = z.infer<typeof sequenceUpdateSchema>;

const sequenceStepBaseSchema = z.object({
  stepOrder: z.number().int().min(1).max(20),
  delayDays: z.number().int().min(0).max(90),
  subjectTemplate: z
    .string()
    .trim()
    .min(1, "Subject template is required")
    .max(300),
  bodyTemplate: z
    .string()
    .trim()
    .min(1, "Body template is required")
    .max(20_000),
  channel: z.enum(["EMAIL"]).optional(),
});

export const sequenceStepCreateSchema = sequenceStepBaseSchema.extend({
  channel: z.enum(["EMAIL"]).optional().default("EMAIL"),
});

export type SequenceStepCreateInput = z.infer<typeof sequenceStepCreateSchema>;

export const sequenceStepUpdateSchema = sequenceStepBaseSchema.partial();

export type SequenceStepUpdateInput = z.infer<typeof sequenceStepUpdateSchema>;

export const workspaceSettingsUpdateSchema = z.object({
  name: z.string().trim().min(1).max(160).optional(),
  sendingDomain: z.string().trim().max(255).optional().nullable(),
  fromEmail: z.string().trim().email().optional().nullable(),
  fromName: z.string().trim().max(120).optional().nullable(),
  replyToEmail: z.string().trim().email().optional().nullable(),
  dailySendCap: z.number().int().min(1).max(5000).optional(),
  hourlySendCap: z.number().int().min(1).max(500).optional(),
  sendingWindowStartHour: z.number().int().min(0).max(23).optional(),
  sendingWindowEndHour: z.number().int().min(1).max(24).optional(),
  timezone: z.string().trim().min(1).max(80).optional(),
  unsubscribeFooter: z.string().trim().max(1000).optional().nullable(),
  physicalAddress: z.string().trim().max(500).optional().nullable(),
});

export type WorkspaceSettingsUpdateInput = z.infer<
  typeof workspaceSettingsUpdateSchema
>;

export const credentialProviderSchema = z.enum([
  "resend",
  "openai",
  "anthropic",
  "gemini",
  "apollo",
  "hunter",
  "firecrawl",
]);

export const credentialUpdateSchema = z.object({
  provider: credentialProviderSchema,
  apiKey: z.string().trim().min(4, "API key is required").max(1024),
  label: z.string().trim().max(120).optional().nullable(),
});

export type CredentialUpdateInput = z.infer<typeof credentialUpdateSchema>;

export const inviteCreateSchema = z.object({
  email: z.string().trim().email("Valid email is required"),
  role: workspaceRoleSchema.exclude(["OWNER"]).default("MEMBER"),
});

export type InviteCreateInput = z.infer<typeof inviteCreateSchema>;

export const invitationStatusSchema = z.enum([
  "PENDING",
  "ACCEPTED",
  "REVOKED",
  "EXPIRED",
]);

export type InvitationStatus = z.infer<typeof invitationStatusSchema>;
