import { describe, expect, it } from "vitest";
import {
  formatErrorCsv,
  IMPORT_CHUNK_SIZE,
  MAX_IMPORT_BYTES,
  MAX_IMPORT_ROWS,
  parseImportFile,
  suggestFieldMapping,
} from "../../src/server/imports/parser";

describe("import-parser", () => {
  it("exports expected size, row, and chunk limits", () => {
    expect(MAX_IMPORT_BYTES).toBe(10 * 1024 * 1024);
    expect(MAX_IMPORT_ROWS).toBe(20_000);
    expect(IMPORT_CHUNK_SIZE).toBe(500);
  });

  it("strips UTF-8 BOM and parses RFC 4180 CSV with embedded commas, escaped quotes, and embedded newlines with exact line numbers", () => {
    const csv =
      "\uFEFFname,email,notes,city\r\n" +
      '"Acme, Inc.",alice@acme.test,"Says ""hello""\nSecond line",Austin\r\n' +
      '"Beta ""Labs"" LLC",bob@beta.test,"Line 1\r\nLine 2\r\nLine 3",Denver\n' +
      "Gamma Co,carol@gamma.test,Simple note,Seattle\n";

    const result = parseImportFile(csv, "csv");

    expect(result.parseErrors).toEqual([]);
    expect(result.headers).toEqual(["name", "email", "notes", "city"]);
    expect(result.rows).toHaveLength(3);

    expect(result.rows[0]).toEqual({
      line: 2,
      data: {
        name: "Acme, Inc.",
        email: "alice@acme.test",
        notes: 'Says "hello"\nSecond line',
        city: "Austin",
      },
    });

    // Row 0 spanned lines 2-3, so row 1 begins on physical line 4
    expect(result.rows[1]).toEqual({
      line: 4,
      data: {
        name: 'Beta "Labs" LLC',
        email: "bob@beta.test",
        notes: "Line 1\r\nLine 2\r\nLine 3",
        city: "Denver",
      },
    });

    // Row 1 spanned lines 4-6, so row 2 begins on physical line 7
    expect(result.rows[2]).toEqual({
      line: 7,
      data: {
        name: "Gamma Co",
        email: "carol@gamma.test",
        notes: "Simple note",
        city: "Seattle",
      },
    });
  });

  it("reports exact 1-based physical line numbers for malformed JSONL lines while keeping valid lines", () => {
    const jsonl = [
      '\uFEFF{"business_name":"Alpha Dental","email":"a@alpha.test"}',
      '{"business_name":"Beta Dental","email":"b@beta.test"}',
      "{not valid json at all",
      '{"business_name":"Delta Dental","email":"d@delta.test"}',
    ].join("\n");

    const result = parseImportFile(jsonl, "jsonl");

    expect(result.rows).toHaveLength(3);
    expect(result.rows.map((r) => r.line)).toEqual([1, 2, 4]);
    expect(result.rows[0].data.business_name).toBe("Alpha Dental");
    expect(result.rows[2].data.business_name).toBe("Delta Dental");

    expect(result.parseErrors).toHaveLength(1);
    expect(result.parseErrors[0].line).toBe(3);
    expect(result.parseErrors[0].reason.toLowerCase()).toContain("json");
  });

  it("parses JSON arrays cleanly and returns a clear parse error for non-array JSON", () => {
    const validJson = JSON.stringify([
      { company: "One Co", website: "https://one.test" },
      { company: "Two Co", website: "https://two.test" },
    ]);

    const ok = parseImportFile(validJson, "json");
    expect(ok.parseErrors).toEqual([]);
    expect(ok.rows).toHaveLength(2);
    expect(ok.headers).toEqual(["company", "website"]);
    expect(ok.rows[0]).toEqual({
      line: 1,
      data: { company: "One Co", website: "https://one.test" },
    });

    const notArray = parseImportFile('{"company":"Single Object"}', "json");
    expect(notArray.rows).toEqual([]);
    expect(notArray.parseErrors).toHaveLength(1);
    expect(notArray.parseErrors[0].line).toBe(1);
    expect(notArray.parseErrors[0].reason.toLowerCase()).toContain("array");
  });

  it("suggests canonical field mappings for common Google Maps and CRM headers", () => {
    const headers = [
      "business_name",
      "url",
      "contact_email",
      "phone_international",
      "full_name",
      "city",
      "state",
      "country_code",
      "google_place_id",
      "employee_count",
      "google_rating",
    ];

    const mapping = suggestFieldMapping(headers);

    expect(mapping).toEqual({
      business_name: "businessName",
      url: "website",
      contact_email: "contactEmail",
      phone_international: "contactPhone",
      full_name: "contactName",
      city: "city",
      state: "region",
      country_code: "countryCode",
      google_place_id: "externalPlaceId",
      employee_count: "employeeCount",
    });
    expect(mapping.google_rating).toBeUndefined();
  });

  it("formats error CSV with RFC 4180 quoting", () => {
    const csv = formatErrorCsv([
      {
        line: 3,
        reason: 'Invalid JSON: unexpected token ","',
        raw: '{"bad": "a,b"}',
      },
    ]);

    expect(csv).toBe(
      'line,reason,raw\n3,"Invalid JSON: unexpected token "",""","{""bad"": ""a,b""}"\n',
    );
  });
});
