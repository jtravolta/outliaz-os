export const MAX_IMPORT_BYTES = 10 * 1024 * 1024;
export const MAX_IMPORT_ROWS = 20_000;
export const IMPORT_CHUNK_SIZE = 500;

export type ImportFormat = "csv" | "json" | "jsonl";

export interface ParsedImportRow {
  line: number;
  data: Record<string, unknown>;
}

export interface ImportParseError {
  line: number;
  reason: string;
  raw?: string;
}

export interface ParseImportResult {
  headers: string[];
  rows: ParsedImportRow[];
  parseErrors: ImportParseError[];
  suggestedMapping: Record<string, string>;
}

export const CANONICAL_IMPORT_FIELDS = [
  "businessName",
  "website",
  "contactEmail",
  "contactPhone",
  "contactName",
  "city",
  "region",
  "countryCode",
  "market",
  "externalPlaceId",
  "employeeCount",
] as const;

export type CanonicalImportField = (typeof CANONICAL_IMPORT_FIELDS)[number];

const FIELD_ALIASES: Record<CanonicalImportField, readonly string[]> = {
  businessName: [
    "name",
    "title",
    "company",
    "company_name",
    "business_name",
    "business",
    "organization",
    "org_name",
  ],
  website: ["url", "website", "website_url", "web", "site", "domain", "homepage"],
  contactEmail: [
    "email",
    "contact_email",
    "email_address",
    "work_email",
    "e_mail",
  ],
  contactPhone: [
    "phone",
    "phone_number",
    "phone_international",
    "contact_phone",
    "telephone",
    "tel",
    "mobile",
    "phone_unformatted",
  ],
  contactName: [
    "contact_name",
    "full_name",
    "person_name",
    "owner_name",
    "contact",
  ],
  city: ["city", "town", "locality"],
  region: ["state", "region", "province", "state_code", "county"],
  countryCode: ["country_code", "country", "country_iso", "iso_country"],
  market: ["market"],
  externalPlaceId: [
    "place_id",
    "google_place_id",
    "external_place_id",
    "placeid",
    "cid",
  ],
  employeeCount: [
    "employees",
    "employee_count",
    "headcount",
    "staff_count",
    "team_size",
  ],
};

const ALIAS_LOOKUP: Map<string, CanonicalImportField> = (() => {
  const map = new Map<string, CanonicalImportField>();
  for (const [canonical, aliases] of Object.entries(FIELD_ALIASES) as Array<
    [CanonicalImportField, readonly string[]]
  >) {
    for (const alias of aliases) {
      map.set(alias, canonical);
    }
  }
  return map;
})();

function normalizeHeaderKey(header: string): string {
  return header
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
}

export function suggestFieldMapping(headers: string[]): Record<string, string> {
  const mapping: Record<string, string> = {};
  const usedTargets = new Set<string>();

  for (const header of headers) {
    const normalized = normalizeHeaderKey(header);
    const target = ALIAS_LOOKUP.get(normalized);
    if (target && !usedTargets.has(target)) {
      mapping[header] = target;
      usedTargets.add(target);
    }
  }

  return mapping;
}

function stripBom(text: string): string {
  return text.startsWith("\uFEFF") ? text.slice(1) : text;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

interface RawCsvRecord {
  startLine: number;
  fields: string[];
  unterminated?: boolean;
}

/**
 * RFC 4180 streaming character-level CSV parser supporting:
 * - quoted fields with commas
 * - escaped double quotes ("")
 * - embedded \n and \r\n newlines inside quoted fields
 * - exact 1-based physical starting line number per record
 */
function parseCsvRecords(input: string): RawCsvRecord[] {
  const records: RawCsvRecord[] = [];
  const len = input.length;
  let i = 0;
  let line = 1;

  while (i < len) {
    const recordStartLine = line;
    const fields: string[] = [];
    let field = "";
    let inQuotes = false;
    let fieldStarted = false;
    let hasContent = false;

    while (i < len) {
      const ch = input[i];

      if (inQuotes) {
        if (ch === '"') {
          if (i + 1 < len && input[i + 1] === '"') {
            field += '"';
            i += 2;
          } else {
            inQuotes = false;
            i += 1;
          }
        } else if (ch === "\r") {
          if (i + 1 < len && input[i + 1] === "\n") {
            field += "\r\n";
            i += 2;
          } else {
            field += "\r";
            i += 1;
          }
          line += 1;
        } else if (ch === "\n") {
          field += "\n";
          i += 1;
          line += 1;
        } else {
          field += ch;
          i += 1;
        }
      } else {
        if (ch === '"' && !fieldStarted) {
          inQuotes = true;
          fieldStarted = true;
          hasContent = true;
          i += 1;
        } else if (ch === ",") {
          fields.push(field);
          field = "";
          fieldStarted = false;
          hasContent = true;
          i += 1;
        } else if (ch === "\r" || ch === "\n") {
          if (ch === "\r" && i + 1 < len && input[i + 1] === "\n") {
            i += 2;
          } else {
            i += 1;
          }
          line += 1;
          break;
        } else {
          field += ch;
          fieldStarted = true;
          hasContent = true;
          i += 1;
        }
      }
    }

    fields.push(field);

    // Skip completely blank lines (e.g., empty trailing line or blank separator)
    if (!hasContent && fields.length === 1 && fields[0] === "") {
      continue;
    }

    records.push({
      startLine: recordStartLine,
      fields,
      unterminated: inQuotes || undefined,
    });
  }

  return records;
}

function parseCsv(text: string): ParseImportResult {
  const records = parseCsvRecords(text);
  if (records.length === 0) {
    return { headers: [], rows: [], parseErrors: [], suggestedMapping: {} };
  }

  const headerRecord = records[0];
  const headers = headerRecord.fields.map((h) => h.trim());
  const rows: ParsedImportRow[] = [];
  const parseErrors: ImportParseError[] = [];

  if (headerRecord.unterminated) {
    parseErrors.push({
      line: headerRecord.startLine,
      reason: "Unterminated quoted field in CSV header",
    });
  }

  for (let r = 1; r < records.length; r++) {
    const rec = records[r];
    if (rec.unterminated) {
      parseErrors.push({
        line: rec.startLine,
        reason: "Unterminated quoted field",
        raw: rec.fields.join(","),
      });
      continue;
    }

    const data: Record<string, unknown> = {};
    for (let c = 0; c < headers.length; c++) {
      const key = headers[c];
      if (!key) continue;
      data[key] = c < rec.fields.length ? rec.fields[c] : "";
    }
    if (rec.fields.length > headers.length) {
      for (let c = headers.length; c < rec.fields.length; c++) {
        data[`column_${c + 1}`] = rec.fields[c];
      }
    }

    rows.push({ line: rec.startLine, data });
  }

  const cleanHeaders = headers.filter((h) => h.length > 0);
  return {
    headers: cleanHeaders,
    rows,
    parseErrors,
    suggestedMapping: suggestFieldMapping(cleanHeaders),
  };
}

function parseJson(text: string): ParseImportResult {
  const trimmed = text.trim();
  if (!trimmed) {
    return { headers: [], rows: [], parseErrors: [], suggestedMapping: {} };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    return {
      headers: [],
      rows: [],
      parseErrors: [
        {
          line: 1,
          reason: `Invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
        },
      ],
      suggestedMapping: {},
    };
  }

  if (!Array.isArray(parsed)) {
    return {
      headers: [],
      rows: [],
      parseErrors: [
        {
          line: 1,
          reason: "JSON import must be a top-level array of objects",
        },
      ],
      suggestedMapping: {},
    };
  }

  const headerSet = new Set<string>();
  const rows: ParsedImportRow[] = [];
  const parseErrors: ImportParseError[] = [];

  for (let i = 0; i < parsed.length; i++) {
    const item = parsed[i];
    if (!isPlainObject(item)) {
      parseErrors.push({
        line: i + 1,
        reason: "Expected a JSON object element",
        raw: JSON.stringify(item),
      });
      continue;
    }
    for (const key of Object.keys(item)) {
      headerSet.add(key);
    }
    rows.push({ line: i + 1, data: item });
  }

  const headers = Array.from(headerSet);
  return {
    headers,
    rows,
    parseErrors,
    suggestedMapping: suggestFieldMapping(headers),
  };
}

function parseJsonl(text: string): ParseImportResult {
  const lines = text.split(/\r?\n/);
  const headerSet = new Set<string>();
  const rows: ParsedImportRow[] = [];
  const parseErrors: ImportParseError[] = [];

  for (let i = 0; i < lines.length; i++) {
    const physicalLine = i + 1;
    const rawLine = lines[i];
    if (rawLine.trim().length === 0) {
      continue;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawLine);
    } catch (err) {
      parseErrors.push({
        line: physicalLine,
        reason: `Invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
        raw: rawLine,
      });
      continue;
    }

    if (!isPlainObject(parsed)) {
      parseErrors.push({
        line: physicalLine,
        reason: "Expected a JSON object on this line",
        raw: rawLine,
      });
      continue;
    }

    for (const key of Object.keys(parsed)) {
      headerSet.add(key);
    }
    rows.push({ line: physicalLine, data: parsed });
  }

  const headers = Array.from(headerSet);
  return {
    headers,
    rows,
    parseErrors,
    suggestedMapping: suggestFieldMapping(headers),
  };
}

export function parseImportFile(
  text: string,
  format: ImportFormat,
): ParseImportResult {
  const clean = stripBom(text);
  switch (format) {
    case "csv":
      return parseCsv(clean);
    case "json":
      return parseJson(clean);
    case "jsonl":
      return parseJsonl(clean);
  }
}

function escapeCsvCell(value: string): string {
  if (
    value.includes(",") ||
    value.includes('"') ||
    value.includes("\n") ||
    value.includes("\r")
  ) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

export function formatErrorCsv(
  errors: Array<{ line: number; reason: string; raw?: string }>,
): string {
  const out: string[] = ["line,reason,raw"];
  for (const err of errors) {
    const lineCell = String(err.line);
    const reasonCell = escapeCsvCell(err.reason ?? "");
    const rawCell = escapeCsvCell(err.raw ?? "");
    out.push(`${lineCell},${reasonCell},${rawCell}`);
  }
  return `${out.join("\n")}\n`;
}
