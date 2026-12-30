import type {
  CompanySize,
  ContactQuality,
  ContactRole,
  Contactability,
  FitLevel,
  IndustrySlug,
  OpportunitySlug,
  PipelineStage,
  PotentialServiceSlug,
  PriorityLevel,
} from "../../shared/taxonomy";

export type WorkspaceRole = "OWNER" | "ADMIN" | "MEMBER";

export interface SessionMembership {
  workspaceId: string;
  workspaceName: string;
  role: WorkspaceRole;
}

export interface SessionContext {
  sessionId: string;
  userId: string;
  email: string;
  name: string;
  workspaceId: string;
  role: WorkspaceRole;
  senderName: string | null;
  senderEmail: string | null;
  memberships: SessionMembership[];
}

export interface WorkspaceSummary {
  id: string;
  name: string;
  slug: string;
  sendingEnabled: boolean;
  dailySendCap: number;
  hourlySendCap: number;
  domain: string | null;
  inboundDomain: string | null;
  domainVerifiedAt: string | null;
  timezone: string;
  sendWindowStart: string;
  sendWindowEnd: string;
}

export interface WorkspaceMember {
  id: string;
  userId: string;
  email: string;
  name: string;
  role: WorkspaceRole;
  senderName: string | null;
  senderEmail: string | null;
  status: "ACTIVE" | "DISABLED";
  createdAt: string;
}

export type InvitationStatus = "PENDING" | "ACCEPTED" | "REVOKED" | "EXPIRED";

export interface WorkspaceInvitation {
  id: string;
  email: string;
  role: WorkspaceRole;
  expiresAt: string;
  acceptedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  status: InvitationStatus;
}

export interface WorkspaceResponse {
  workspace: WorkspaceSummary;
  members: WorkspaceMember[];
  invitations: WorkspaceInvitation[];
}

export interface AuthMeResponse {
  session: SessionContext;
  workspace: WorkspaceSummary | null;
}

export interface MagicLinkResponse {
  ok: true;
  devToken?: string;
}

export interface TaxonomyIndustry {
  slug: IndustrySlug;
  label: string;
}

export interface TaxonomyBusinessType {
  id: string;
  workspaceId: string;
  industrySlug: IndustrySlug;
  slug: string;
  label: string;
  isSystem: boolean;
  archivedAt: string | null;
}

export interface TaxonomyResponse {
  industries: TaxonomyIndustry[];
  businessTypes: TaxonomyBusinessType[];
  grouped: Record<string, TaxonomyBusinessType[]>;
}

export interface GateResult {
  passed: boolean;
  missing: string[];
}

export interface ProspectEvent {
  id: string;
  kind: string;
  fromStage: string | null;
  toStage: string | null;
  reason: string | null;
  createdAt: string;
}

export interface ActiveEnrollment {
  id: string;
  sequenceId: string;
  prospectId: string;
  status: string;
  currentStepOrder: number;
  nextSendAt: string | null;
}

export interface Prospect {
  id: string;
  workspaceId: string;
  businessName: string;
  website: string | null;
  domainNormalized: string | null;
  industrySlug: IndustrySlug | null;
  businessTypeId: string | null;
  companySize: CompanySize;
  employeeCount: number | null;
  city: string | null;
  region: string | null;
  countryCode: string | null;
  market: string | null;
  fit: FitLevel;
  priority: PriorityLevel;
  stage: PipelineStage;
  contactability: Contactability;
  contactName: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  contactRole: ContactRole | null;
  contactQuality: ContactQuality;
  ownerUserId: string | null;
  ownerName: string | null;
  researchNote: string | null;
  followUpDate: string | null;
  closedReason: string | null;
  gateOverrideReason: string | null;
  createdAt: string;
  updatedAt: string;
  opportunities: OpportunitySlug[];
  services: PotentialServiceSlug[];
  gates: {
    research: GateResult;
    qualification: GateResult;
    enrollment: GateResult;
  };
  events?: ProspectEvent[];
  activeEnrollment?: ActiveEnrollment | null;
}

export interface ProspectsMetrics {
  total: number;
  readyToResearch: number;
  readyToQualify: number;
  readyToEnroll: number;
  activeOutreach: number;
}

export interface ProspectsListResponse {
  prospects: Prospect[];
  stageCounts: Record<PipelineStage, number>;
  metrics: ProspectsMetrics;
}

export interface ProspectPayload {
  businessName?: string;
  website?: string | null;
  industrySlug?: IndustrySlug | null;
  businessTypeId?: string | null;
  companySize?: CompanySize;
  employeeCount?: number | string | null;
  city?: string | null;
  region?: string | null;
  countryCode?: string | null;
  market?: string | null;
  fit?: FitLevel;
  priority?: PriorityLevel;
  contactName?: string | null;
  contactEmail?: string | null;
  contactPhone?: string | null;
  contactRole?: ContactRole | null;
  contactQuality?: ContactQuality;
  ownerUserId?: string | null;
  researchNote?: string | null;
  followUpDate?: string | null;
  opportunities?: OpportunitySlug[];
  services?: PotentialServiceSlug[];
  closedReason?: string | null;
}

export interface SequenceSummary {
  id: string;
  name: string;
  description: string | null;
  status: "DRAFT" | "ACTIVE" | "PAUSED" | "ARCHIVED";
  offerId: string | null;
  stepCount: number;
  activeEnrollmentCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface SequenceStep {
  id: string;
  workspaceId: string;
  sequenceId: string;
  stepOrder: number;
  delayDays: number;
  channel: "EMAIL";
  subjectTemplate: string;
  bodyTemplate: string;
  createdAt: string;
  updatedAt: string;
}

export interface SequenceDetailResponse {
  sequence: Omit<SequenceSummary, "stepCount" | "activeEnrollmentCount">;
  steps: SequenceStep[];
  enrollments: ActiveEnrollment[];
}

export interface AgencyOffer {
  id: string;
  workspaceId: string;
  name: string;
  summary: string;
  targetIndustries: IndustrySlug[];
  targetServices: PotentialServiceSlug[];
  valueProp: string | null;
  proofPoints: string | null;
  ctaText: string | null;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface OfferPayload {
  name: string;
  summary: string;
  targetIndustries?: IndustrySlug[];
  targetServices?: PotentialServiceSlug[];
  valueProp?: string | null;
  proofPoints?: string | null;
  ctaText?: string | null;
  active?: boolean;
}

export interface InboxProspectSummary {
  id: string;
  businessName: string;
  contactName: string | null;
  contactEmail: string | null;
  stage: PipelineStage;
  contactability: Contactability;
  contactQuality: ContactQuality;
  fit: FitLevel;
  priority: PriorityLevel;
}

export type MailboxOwnership = "PERSONAL" | "SHARED";
export type MailboxVisibility = "TEAM" | "PRIVATE";
export type MailboxSharedAccessMode = "ALL_MEMBERS" | "SELECTED";
export type MailboxStatus = "ACTIVE" | "PAUSED";

export interface MailboxSummary {
  id: string;
  email: string;
  displayName: string;
  ownership: MailboxOwnership;
  ownerUserId: string | null;
  ownerName: string | null;
  visibility: MailboxVisibility;
  sharedAccessMode: MailboxSharedAccessMode;
  sharedMemberIds: string[];
  isDefault: boolean;
  status: MailboxStatus;
  dailySendCap: number;
  signatureText: string | null;
}

export interface MailboxRecord extends MailboxSummary {
  sentToday: number;
  unreadThreadCount?: number;
  canSend: boolean;
  canManage: boolean;
}

export interface WorkspaceDomainRecord {
  id: string;
  workspaceId: string;
  domain: string;
  resendDomainId: string | null;
  sendingEnabled: boolean;
  receivingEnabled: boolean;
  inboundSubdomain: string | null;
  verifiedAt: string | null;
  createdAt: string;
}

export interface InboxThread {
  id: string;
  workspaceId: string;
  prospectId: string | null;
  enrollmentId: string | null;
  assignedUserId: string | null;
  assignedUserName: string | null;
  mailboxId?: string | null;
  mailbox?: MailboxSummary | null;
  subject: string;
  contactEmail: string | null;
  status: "OPEN" | "WAITING" | "CLOSED" | "BOUNCED";
  lastMessageAt: string | null;
  lastMessagePreview: string | null;
  unreadCount: number;
  unread: boolean;
  createdAt: string;
  updatedAt: string;
  prospect?: InboxProspectSummary | null;
}

export interface InboxMessage {
  id: string;
  threadId: string;
  mailboxId?: string | null;
  direction: "OUTBOUND" | "INBOUND";
  fromEmail: string;
  toEmail: string;
  subject: string | null;
  bodyText: string | null;
  bodyHtml: string | null;
  status: string;
  errorMessage: string | null;
  sentAt: string | null;
  receivedAt: string | null;
  createdAt: string;
}

export interface InboxListResponse {
  threads: InboxThread[];
  unreadThreadCount: number;
}

export interface InboxThreadDetailResponse {
  thread: InboxThread;
  messages: InboxMessage[];
  prospect: InboxProspectSummary | null;
}

export interface ImportBatch {
  id: string;
  workspaceId: string;
  uploadedByUserId: string;
  fileName: string;
  status: "PREVIEW" | "PENDING" | "QUEUED" | "PROCESSING" | "COMPLETED" | "FAILED";
  totalRows: number;
  processedRows: number;
  createdCount: number;
  updatedCount: number;
  duplicateCount: number;
  errorCount: number;
  createdAt: string;
  completedAt: string | null;
}

export interface ImportUploadResponse {
  batchId: string;
  filename: string;
  format: "csv" | "json" | "jsonl";
  totalRows: number;
  previewRows: Array<{ line: number; data: Record<string, unknown> }>;
  headers: string[];
  suggestedMapping: Record<string, string>;
  parseErrors: Array<{ line: number; reason: string; raw?: string }>;
}

export interface LeadSource {
  id: string;
  workspaceId: string;
  name: string;
  kind: "APIFY" | "WEBHOOK" | "CSV";
  configJson: string | null;
  enabled: boolean;
  lastRunAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ApifyRunResponse {
  run: {
    id: string;
    status: string;
    discoveredCount: number;
    createdCount: number;
    duplicateCount: number;
  };
  batchId: string;
}

export type ReportRange = "7d" | "30d" | "90d" | "all";
export type ReportExportType = "prospects" | "funnel" | "offers" | "seats";

export interface ReportsSummaryResponse {
  range: ReportRange;
  totals: {
    totalProspects: number;
    activePipeline: number;
    sentEmails: number;
    openedEmails: number;
    clickedEmails: number;
    repliedProspects: number;
    meetingsBooked: number;
    wonDeals: number;
    openRate: number;
    replyRate: number;
  };
  funnel: Array<{
    stage: PipelineStage;
    label: string;
    count: number;
    sharePct: number;
  }>;
  byOffer: Array<{
    offerId: string;
    offerName: string;
    enrolled: number;
    sent: number;
    opened: number;
    replied: number;
    meetings: number;
    replyRate: number;
  }>;
  byIndustry: Array<{
    industrySlug: string;
    industryLabel: string;
    prospects: number;
    qualified: number;
    sent: number;
    replied: number;
    meetings: number;
    replyRate: number;
  }>;
  bySeat: Array<{
    userId: string;
    name: string;
    role: string;
    researched: number;
    qualified: number;
    contacted: number;
    repliesHandled: number;
    meetings: number;
  }>;
}

export type CredentialKind =
  | "RESEND_API_KEY"
  | "RESEND_WEBHOOK_SECRET"
  | "APIFY_TOKEN"
  | "WEBHOOK_INGEST_SECRET";

export interface MaskedCredential {
  kind: CredentialKind;
  maskedPreview: string;
  updatedAt: string;
}

export class ApiError extends Error {
  status: number;
  gate?: string;
  missing?: string[];
  details?: unknown;

  constructor(
    status: number,
    message: string,
    extra?: { gate?: string; missing?: string[]; details?: unknown },
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.gate = extra?.gate;
    this.missing = extra?.missing;
    this.details = extra?.details;
  }
}

export async function apiRequest<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const headers = new Headers(init.headers);
  if (
    init.body !== undefined &&
    !(init.body instanceof FormData) &&
    !headers.has("Content-Type")
  ) {
    headers.set("Content-Type", "application/json");
  }

  const res = await fetch(path, {
    ...init,
    headers,
    credentials: "include",
  });

  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text };
    }
  }

  if (!res.ok) {
    const obj =
      data && typeof data === "object"
        ? (data as Record<string, unknown>)
        : {};
    const message =
      typeof obj.error === "string"
        ? obj.error
        : `Request failed (${res.status})`;
    const missing = Array.isArray(obj.missing)
      ? obj.missing.filter((m): m is string => typeof m === "string")
      : undefined;
    const gate = typeof obj.gate === "string" ? obj.gate : undefined;
    throw new ApiError(res.status, message, {
      gate,
      missing,
      details: obj.details,
    });
  }

  return data as T;
}

export const authApi = {
  me: () => apiRequest<AuthMeResponse>("/api/auth/me"),
  requestMagicLink: (email: string) =>
    apiRequest<MagicLinkResponse>("/api/auth/magic-link", {
      method: "POST",
      body: JSON.stringify({ email }),
    }),
  verifyMagicLink: (token: string) =>
    apiRequest<{ ok: true; session: SessionContext }>("/api/auth/verify", {
      method: "POST",
      body: JSON.stringify({ token }),
    }),
  switchWorkspace: (workspaceId: string) =>
    apiRequest<{ ok: true; session: SessionContext }>(
      "/api/auth/switch-workspace",
      {
        method: "POST",
        body: JSON.stringify({ workspaceId }),
      },
    ),
  logout: () =>
    apiRequest<{ ok: true }>("/api/auth/logout", {
      method: "POST",
    }),
};

export interface IntegrationCheckResult {
  id: string;
  label: string;
  status: "ok" | "warn" | "error" | "not_configured";
  summary: string;
  detail?: string;
}

export const workspaceApi = {
  get: () => apiRequest<WorkspaceResponse>("/api/workspace"),
  update: (patch: Partial<WorkspaceSummary>) =>
    apiRequest<{ workspace: WorkspaceSummary }>("/api/workspace", {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  invite: (payload: { email: string; role: "ADMIN" | "MEMBER" }) =>
    apiRequest<{
      invitation: WorkspaceInvitation & { token?: string };
      emailSent: boolean;
      emailError?: string | null;
    }>("/api/workspace/invitations", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  resendInvite: (invitationId: string) =>
    apiRequest<{
      invitation: WorkspaceInvitation;
      emailSent: boolean;
      emailError?: string | null;
    }>(`/api/workspace/invitations/${invitationId}/resend`, {
      method: "POST",
    }),
  revokeInvite: (invitationId: string) =>
    apiRequest<{ invitation: WorkspaceInvitation }>(
      `/api/workspace/invitations/${invitationId}/revoke`,
      {
        method: "POST",
      },
    ),
  deleteInvite: (invitationId: string) =>
    apiRequest<{ ok: true; id: string }>(
      `/api/workspace/invitations/${invitationId}`,
      {
        method: "DELETE",
      },
    ),
  updateMember: (
    memberId: string,
    patch: {
      senderName?: string | null;
      senderEmail?: string | null;
      role?: WorkspaceRole;
      status?: "ACTIVE" | "DISABLED";
    },
  ) =>
    apiRequest<{ member: WorkspaceMember }>(
      `/api/workspace/members/${memberId}`,
      {
        method: "PATCH",
        body: JSON.stringify(patch),
      },
    ),
  listCredentials: () =>
    apiRequest<{ credentials: MaskedCredential[] }>(
      "/api/workspace/credentials",
    ),
  putCredential: (kind: CredentialKind, value: string) =>
    apiRequest<{ credential: MaskedCredential }>("/api/workspace/credentials", {
      method: "PUT",
      body: JSON.stringify({ kind, value }),
    }),
  deleteCredential: (kind: CredentialKind) =>
    apiRequest<{ ok: true; kind: CredentialKind }>(
      `/api/workspace/credentials/${kind}`,
      {
        method: "DELETE",
      },
    ),
  testIntegrations: () =>
    apiRequest<{ checkedAt: string; checks: IntegrationCheckResult[] }>(
      "/api/workspace/integrations/test",
      {
        method: "POST",
      },
    ),
};

export const taxonomyApi = {
  get: () => apiRequest<TaxonomyResponse>("/api/taxonomy"),
};

export const prospectsApi = {
  list: (params?: {
    stage?: string;
    search?: string;
    ownerId?: string;
    readiness?: string;
    industry?: string;
  }) => {
    const qs = new URLSearchParams();
    if (params?.stage && params.stage !== "ALL") qs.set("stage", params.stage);
    if (params?.search) qs.set("search", params.search);
    if (params?.ownerId && params.ownerId !== "ALL") {
      qs.set("ownerId", params.ownerId);
    }
    if (params?.readiness && params.readiness !== "ALL") {
      qs.set("readiness", params.readiness);
    }
    if (params?.industry && params.industry !== "ALL") {
      qs.set("industry", params.industry);
    }
    const query = qs.toString();
    return apiRequest<ProspectsListResponse>(
      `/api/prospects${query ? `?${query}` : ""}`,
    );
  },
  get: (id: string) => apiRequest<{ prospect: Prospect }>(`/api/prospects/${id}`),
  create: (payload: ProspectPayload) =>
    apiRequest<{ prospect: Prospect }>("/api/prospects", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  update: (id: string, payload: ProspectPayload) =>
    apiRequest<{ prospect: Prospect }>(`/api/prospects/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  remove: (id: string, opts?: { suppress?: boolean }) =>
    apiRequest<{ ok: true; id: string }>(`/api/prospects/${id}`, {
      method: "DELETE",
      body: JSON.stringify({ suppress: opts?.suppress ?? false }),
    }),
  transitionStage: (
    id: string,
    payload: {
      to: PipelineStage;
      closedReason?: string;
      overrideReason?: string;
    },
  ) =>
    apiRequest<{ prospect: Prospect; overridden: boolean }>(
      `/api/prospects/${id}/stage`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    ),
  suggestServices: (id: string) =>
    apiRequest<{
      services: PotentialServiceSlug[];
      suggested: PotentialServiceSlug[];
    }>(`/api/prospects/${id}/suggest-services`, {
      method: "POST",
    }),
};

export const offersApi = {
  list: () => apiRequest<{ offers: AgencyOffer[] }>("/api/offers"),
  create: (payload: OfferPayload) =>
    apiRequest<{ offer: AgencyOffer }>("/api/offers", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  update: (id: string, payload: Partial<OfferPayload>) =>
    apiRequest<{ offer: AgencyOffer }>(`/api/offers/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  remove: (id: string) =>
    apiRequest<{ ok: true; id: string }>(`/api/offers/${id}`, {
      method: "DELETE",
    }),
};

export const sequencesApi = {
  list: () => apiRequest<{ sequences: SequenceSummary[] }>("/api/sequences"),
  get: (id: string) => apiRequest<SequenceDetailResponse>(`/api/sequences/${id}`),
  create: (payload: {
    name: string;
    description?: string | null;
    offerId?: string | null;
  }) =>
    apiRequest<{ sequence: SequenceDetailResponse["sequence"] }>(
      "/api/sequences",
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    ),
  update: (
    id: string,
    payload: {
      name?: string;
      description?: string | null;
      offerId?: string | null;
    },
  ) =>
    apiRequest<{ sequence: SequenceDetailResponse["sequence"] }>(
      `/api/sequences/${id}`,
      {
        method: "PATCH",
        body: JSON.stringify(payload),
      },
    ),
  addStep: (
    sequenceId: string,
    payload: {
      stepOrder: number;
      delayDays: number;
      subjectTemplate: string;
      bodyTemplate: string;
      channel?: "EMAIL";
    },
  ) =>
    apiRequest<{ step: SequenceStep }>(`/api/sequences/${sequenceId}/steps`, {
      method: "POST",
      body: JSON.stringify({ channel: "EMAIL", ...payload }),
    }),
  updateStep: (
    sequenceId: string,
    stepId: string,
    payload: {
      stepOrder?: number;
      delayDays?: number;
      subjectTemplate?: string;
      bodyTemplate?: string;
    },
  ) =>
    apiRequest<{ step: SequenceStep }>(
      `/api/sequences/${sequenceId}/steps/${stepId}`,
      {
        method: "PATCH",
        body: JSON.stringify(payload),
      },
    ),
  deleteStep: (sequenceId: string, stepId: string) =>
    apiRequest<{ ok: true; id: string }>(
      `/api/sequences/${sequenceId}/steps/${stepId}`,
      {
        method: "DELETE",
      },
    ),
  activate: (id: string) =>
    apiRequest<{ sequence: SequenceDetailResponse["sequence"] }>(
      `/api/sequences/${id}/activate`,
      {
        method: "POST",
      },
    ),
  pause: (id: string) =>
    apiRequest<{ sequence: SequenceDetailResponse["sequence"] }>(
      `/api/sequences/${id}/pause`,
      {
        method: "POST",
      },
    ),
  enroll: (sequenceId: string, prospectId: string) =>
    apiRequest<{ enrollment: ActiveEnrollment }>(
      `/api/sequences/${sequenceId}/enroll`,
      {
        method: "POST",
        body: JSON.stringify({ prospectId }),
      },
    ),
};

export const mailboxesApi = {
  list: () =>
    apiRequest<{
      mailboxes: MailboxRecord[];
      domains: WorkspaceDomainRecord[];
    }>("/api/mailboxes"),
  create: (payload: {
    email: string;
    displayName: string;
    ownership?: MailboxOwnership;
    ownerUserId?: string | null;
    visibility?: MailboxVisibility;
    sharedAccessMode?: MailboxSharedAccessMode;
    sharedMemberIds?: string[];
    dailySendCap?: number;
    signatureText?: string | null;
    isDefault?: boolean;
  }) =>
    apiRequest<{ mailbox: MailboxRecord }>("/api/mailboxes", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  update: (
    mailboxId: string,
    payload: {
      displayName?: string;
      status?: MailboxStatus;
      dailySendCap?: number;
      signatureText?: string | null;
      visibility?: MailboxVisibility;
      isDefault?: boolean;
      ownerUserId?: string | null;
      sharedAccessMode?: MailboxSharedAccessMode;
      sharedMemberIds?: string[];
    },
  ) =>
    apiRequest<{ mailbox: MailboxRecord }>(`/api/mailboxes/${mailboxId}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  remove: (mailboxId: string) =>
    apiRequest<{ ok: true; id: string }>(`/api/mailboxes/${mailboxId}`, {
      method: "DELETE",
    }),
  syncDomains: () =>
    apiRequest<{ domains: WorkspaceDomainRecord[]; syncedCount: number }>(
      "/api/mailboxes/domains/sync",
      { method: "POST" },
    ),
};

export const inboxApi = {
  list: (
    filterOrOpts?:
      | "all"
      | "unread"
      | "mine"
      | "bounces"
      | {
          filter?: "all" | "unread" | "mine" | "bounces";
          scope?: "all" | "mine" | "shared";
          mailboxId?: string | null;
        },
  ) => {
    const params = new URLSearchParams();
    if (typeof filterOrOpts === "string") {
      if (filterOrOpts !== "all") params.set("filter", filterOrOpts);
    } else if (filterOrOpts) {
      if (filterOrOpts.filter && filterOrOpts.filter !== "all") {
        params.set("filter", filterOrOpts.filter);
      }
      if (filterOrOpts.scope && filterOrOpts.scope !== "all") {
        params.set("scope", filterOrOpts.scope);
      }
      if (filterOrOpts.mailboxId) {
        params.set("mailboxId", filterOrOpts.mailboxId);
      }
    }
    const qs = params.toString();
    return apiRequest<InboxListResponse>(`/api/inbox${qs ? `?${qs}` : ""}`);
  },
  get: (threadId: string, opts?: { markRead?: boolean }) => {
    const qs = opts?.markRead ? "?markRead=true" : "";
    return apiRequest<InboxThreadDetailResponse>(`/api/inbox/${threadId}${qs}`);
  },
  reply: (
    threadId: string,
    body: string,
    opts?: { mailboxId?: string; includeSignature?: boolean },
  ) =>
    apiRequest<{ message: InboxMessage; thread: InboxThread }>(
      `/api/inbox/${threadId}/reply`,
      {
        method: "POST",
        body: JSON.stringify({
          body,
          ...(opts?.mailboxId ? { mailboxId: opts.mailboxId } : {}),
          ...(opts?.includeSignature !== undefined
            ? { includeSignature: opts.includeSignature }
            : {}),
        }),
      },
    ),
  compose: (payload: {
    mailboxId: string;
    toEmail: string;
    contactName?: string;
    subject: string;
    body: string;
    includeSignature?: boolean;
  }) =>
    apiRequest<{ thread: InboxThread; message: InboxMessage }>(
      "/api/inbox/compose",
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    ),
  assign: (threadId: string, assignedUserId: string | null) =>
    apiRequest<{ thread: InboxThread }>(`/api/inbox/${threadId}/assign`, {
      method: "PATCH",
      body: JSON.stringify({ assignedUserId }),
    }),
  update: (
    threadId: string,
    patch: { unread?: boolean; status?: "OPEN" | "WAITING" | "CLOSED" },
  ) =>
    apiRequest<{ thread: InboxThread }>(`/api/inbox/${threadId}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
};

export const sourcingApi = {
  listBatches: () => apiRequest<{ batches: ImportBatch[] }>("/api/imports"),
  getBatch: (batchId: string) =>
    apiRequest<{
      batch: ImportBatch;
      errors: Array<{
        id: string;
        rowNumber: number;
        errorMessage: string;
        rawRowJson: string | null;
      }>;
    }>(`/api/imports/${batchId}`),
  uploadFile: (file: File) => {
    const form = new FormData();
    form.append("file", file);
    return apiRequest<ImportUploadResponse>("/api/imports/upload", {
      method: "POST",
      body: form,
    });
  },
  confirmBatch: (
    batchId: string,
    payload: {
      targetCountry?: string | null;
      mapping: Record<string, string>;
    },
    opts?: { inline?: boolean },
  ) => {
    const qs = opts?.inline ? "?inline=true" : "";
    return apiRequest<{
      batchId: string;
      status: string;
      chunksEnqueued: number;
    }>(`/api/imports/${batchId}/confirm${qs}`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },
  listSources: () => apiRequest<{ sources: LeadSource[] }>("/api/sources"),
  createSource: (payload: {
    name: string;
    kind: "APIFY" | "WEBHOOK" | "CSV";
    config?: Record<string, unknown>;
    enabled?: boolean;
  }) =>
    apiRequest<{ source: LeadSource }>("/api/sources", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  runApifySource: (
    sourceId: string,
    payload?: {
      datasetId?: string;
      query?: string;
      targetCountry?: string | null;
    },
  ) =>
    apiRequest<ApifyRunResponse>(`/api/sources/apify/${sourceId}/run`, {
      method: "POST",
      body: JSON.stringify(payload ?? {}),
    }),
};

export const reportsApi = {
  get: (range: ReportRange = "30d") =>
    apiRequest<ReportsSummaryResponse>(`/api/reports?range=${range}`),
  exportCsv: async (payload: {
    type: ReportExportType;
    range: ReportRange;
  }): Promise<{ csv: string; filename: string }> => {
    const res = await fetch("/api/reports/export", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      let msg = `Export failed (${res.status})`;
      try {
        const parsed = JSON.parse(text) as { error?: string };
        if (parsed.error) msg = parsed.error;
      } catch {
        // ignore
      }
      throw new ApiError(res.status, msg);
    }
    const csv = await res.text();
    const disposition = res.headers.get("content-disposition") ?? "";
    const match = disposition.match(/filename="([^"]+)"/);
    const filename =
      match?.[1] ?? `outliaz-${payload.type}-${payload.range}.csv`;
    return { csv, filename };
  },
};
