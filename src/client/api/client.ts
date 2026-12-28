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

export interface WorkspaceInvitation {
  id: string;
  email: string;
  role: WorkspaceRole;
  expiresAt: string;
  createdAt: string;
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
  status: "DRAFT" | "ACTIVE" | "PAUSED";
  offerId: string | null;
  stepCount: number;
  activeEnrollmentCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface InboxListResponse {
  threads: Array<{
    id: string;
    unread: boolean;
    status: string;
    subject: string;
    lastMessageAt: string | null;
    assignedUserId: string | null;
    assignedUserName: string | null;
  }>;
  unreadThreadCount: number;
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

export const workspaceApi = {
  get: () => apiRequest<WorkspaceResponse>("/api/workspace"),
  update: (patch: Partial<WorkspaceSummary>) =>
    apiRequest<{ workspace: WorkspaceSummary }>("/api/workspace", {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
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

export const sequencesApi = {
  list: () => apiRequest<{ sequences: SequenceSummary[] }>("/api/sequences"),
  enroll: (sequenceId: string, prospectId: string) =>
    apiRequest<{ enrollment: ActiveEnrollment }>(
      `/api/sequences/${sequenceId}/enroll`,
      {
        method: "POST",
        body: JSON.stringify({ prospectId }),
      },
    ),
};

export const inboxApi = {
  list: (filter?: "all" | "unread" | "mine" | "bounces") => {
    const qs = filter && filter !== "all" ? `?filter=${filter}` : "";
    return apiRequest<InboxListResponse>(`/api/inbox${qs}`);
  },
};
