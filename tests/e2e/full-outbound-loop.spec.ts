import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

const FORBIDDEN_JARGON = [
  "TAXONOMY.md",
  "OUTDATED_WEBSITE",
  "Svix",
  "D1",
  "R2",
  "Workflows",
];

async function assertCleanTabCopyAndA11y(page: Page, tabLabel: string) {
  const bodyText = await page.locator("body").innerText();
  for (const forbidden of FORBIDDEN_JARGON) {
    expect(
      bodyText,
      `Tab "${tabLabel}" should not contain "${forbidden}"`,
    ).not.toContain(forbidden);
  }

  const axe = await new AxeBuilder({ page }).analyze();
  const serious = axe.violations.filter(
    (v) => v.impact === "critical" || v.impact === "serious",
  );
  expect(
    serious,
    `Axe violations on "${tabLabel}": ${JSON.stringify(serious, null, 2)}`,
  ).toEqual([]);

  const noOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth,
  );
  expect(noOverflow, `Horizontal overflow detected on "${tabLabel}"`).toBe(
    true,
  );
}

test.describe("Outliaz OS full outbound agency loop", () => {
  test("Settings -> Sourcing CSV -> Offer & Sequence -> Prospect gates & enroll -> Inbound reply -> Inbox & Reports + axe on all 5 tabs", async ({
    page,
  }) => {
    const suffix = Date.now().toString(36);
    const companyName = `Meridian Dental Clinic ${suffix}`;
    const contactEmail = `elena.${suffix}@meridiandental.co.uk`;
    const offerName = `Website & Enquiry Measurement ${suffix}`;
    const sequenceName = `Clinic Audit Sequence ${suffix}`;
    const fakeEmailApiKey = `re_live_secret_token_${suffix}_9988`;
    const fakeWebhookSecret = `whsec_secret_signing_${suffix}_7766`;
    const replyBody = `Hi Sam, thanks for the detailed note on our booking flow (${suffix}). Can we talk Thursday at 2pm?`;

    const nav = page.getByRole("navigation", { name: /main navigation/i });

    // 1. Bootstrap login (owner@agency.com)
    await page.goto("/");
    const loginHeading = page.getByRole("heading", {
      name: /sign in to your workspace/i,
    });
    const prospectsHeading = page.getByRole("heading", { name: /^Prospects$/ });
    await expect(loginHeading.or(prospectsHeading)).toBeVisible();

    if (await loginHeading.isVisible()) {
      await page.getByLabel(/work email address/i).fill("owner@agency.com");
      await page.getByRole("button", { name: /send sign-in link/i }).click();
      await expect(
        page.getByRole("button", { name: /complete sign-in/i }),
      ).toBeVisible();
      await page.getByRole("button", { name: /complete sign-in/i }).click();
    }
    await expect(prospectsHeading).toBeVisible();

    // 2. Open Settings -> configure domain, per-seat sender, masked credentials, enable sending
    await page.locator("#settingsTrigger").click();
    const settingsModal = page.locator("#settingsModal");
    await expect(settingsModal).toBeVisible();

    await settingsModal.getByLabel("Sending domain").fill("agency.com");
    await settingsModal
      .getByLabel("Inbound reply domain")
      .fill("reply.agency.com");
    const sendingCheckbox = settingsModal.locator("#ws-sending-enabled");
    if (!(await sendingCheckbox.isChecked())) {
      await sendingCheckbox.check();
    }
    await settingsModal
      .getByRole("button", { name: /save delivery settings/i })
      .click();
    await expect(page.getByRole("status")).toContainText(/saved/i);

    // Team & Senders tab
    await settingsModal
      .getByRole("tab", { name: /team & senders/i })
      .click();
    await settingsModal.getByLabel("Sender name").first().fill("Sam");
    await settingsModal
      .getByLabel("Sender email")
      .first()
      .fill("sam@agency.com");
    await settingsModal
      .getByRole("button", { name: /save seat/i })
      .first()
      .click();
    await expect(page.getByRole("status")).toContainText(/saved sender/i);

    // Integrations tab (OWNER-only masked vault)
    await settingsModal.getByRole("tab", { name: /integrations/i }).click();
    await settingsModal.locator("#cred-RESEND_API_KEY").fill(fakeEmailApiKey);
    await settingsModal
      .locator("#cred-RESEND_API_KEY")
      .locator("..")
      .getByRole("button", { name: /^(Save|Rotate)$/ })
      .click();
    await expect(
      settingsModal.getByTestId("cred-preview-RESEND_API_KEY"),
    ).toBeVisible();

    await settingsModal
      .locator("#cred-RESEND_WEBHOOK_SECRET")
      .fill(fakeWebhookSecret);
    await settingsModal
      .locator("#cred-RESEND_WEBHOOK_SECRET")
      .locator("..")
      .getByRole("button", { name: /^(Save|Rotate)$/ })
      .click();
    await expect(
      settingsModal.getByTestId("cred-preview-RESEND_WEBHOOK_SECRET"),
    ).toBeVisible();

    // Verify masked previews are shown and plaintext secrets are never leaked in DOM text
    const settingsText = await settingsModal.innerText();
    expect(settingsText).not.toContain(fakeEmailApiKey);
    expect(settingsText).not.toContain(fakeWebhookSecret);

    // Close Settings via Escape
    await page.keyboard.press("Escape");
    await expect(settingsModal).toBeHidden();

    // 3. Sourcing tab -> upload CSV -> preview & map -> confirm import
    await nav.getByRole("button", { name: /^Sourcing/i }).click();
    await expect(
      page.getByRole("heading", { name: /sourcing & imports/i }),
    ).toBeVisible();
    await assertCleanTabCopyAndA11y(page, "Sourcing");

    const csvContent = [
      "company_name,website,email,city",
      `${companyName},https://meridiandental-${suffix}.co.uk,${contactEmail},London`,
    ].join("\n");

    await page.locator("#lead-file-input").setInputFiles({
      name: `leads-${suffix}.csv`,
      mimeType: "text/csv",
      buffer: Buffer.from(csvContent, "utf-8"),
    });

    await expect(
      page.getByText(`leads-${suffix}.csv`, { exact: true }),
    ).toBeVisible();
    await expect(page.getByText(companyName)).toBeVisible();
    await page.getByLabel(/default country code/i).fill("GB");
    await page.getByRole("button", { name: /confirm import/i }).click();

    await expect(page.getByText(/1 added/i).first()).toBeVisible();

    // 4. Sequences tab -> create Offer -> create Sequence -> add Step 1 -> Activate
    await nav.getByRole("button", { name: /^Sequences/i }).click();
    await expect(
      page.getByRole("heading", { name: /sequences & offers/i }),
    ).toBeVisible();
    await assertCleanTabCopyAndA11y(page, "Sequences");

    await page.getByRole("button", { name: /\+ new offer/i }).click();
    await page.getByLabel("Offer name").fill(offerName);
    await page
      .getByLabel("Summary")
      .fill(
        "Audit the current enquiry journey, redesign key service pages, and track every booking.",
      );
    await page.getByRole("button", { name: "Website redesign" }).click();
    await page.getByRole("button", { name: /save offer/i }).click();
    await expect(page.getByText(offerName).first()).toBeVisible();

    await page.getByRole("button", { name: /\+ new sequence/i }).click();
    await page.getByLabel("Sequence name").fill(sequenceName);
    const offerOptVal = await page
      .getByLabel(/linked offer/i)
      .locator("option", { hasText: offerName })
      .getAttribute("value");
    if (offerOptVal) {
      await page.getByLabel(/linked offer/i).selectOption(offerOptVal);
    }
    await page.getByRole("button", { name: /^create sequence$/i }).click();
    await expect(
      page.getByRole("heading", { name: sequenceName }),
    ).toBeVisible();

    await page.getByRole("button", { name: /\+ add step/i }).click();
    await page
      .getByLabel("Subject line")
      .fill("Quick question on {{company}}'s booking flow");
    await page
      .getByLabel("Email body")
      .fill("Hi {{contact_name}}, noticed your booking form could convert more enquiries.");
    await page.getByRole("button", { name: /save step/i }).click();
    await expect(
      page.getByText("Quick question on {{company}}'s booking flow"),
    ).toBeVisible();

    await page.getByRole("button", { name: /activate sequence/i }).click();
    await expect(
      page.getByRole("button", { name: /pause sequence/i }),
    ).toBeVisible();

    // 5. Prospects tab -> verify imported company at New -> research -> qualify -> enroll
    await nav.getByRole("button", { name: /^Prospects/i }).click();
    await expect(prospectsHeading).toBeVisible();
    await assertCleanTabCopyAndA11y(page, "Prospects");

    const importedRow = page.locator("tbody tr", { hasText: companyName });
    await expect(importedRow).toBeVisible();
    await expect(importedRow).toContainText("New");

    await importedRow.click();
    const modal = page.locator("#detailModal");
    await expect(modal).toBeVisible();

    await modal.getByLabel("Industry").selectOption("HEALTHCARE");
    const btSelect = modal.getByLabel("Business type");
    const dentistVal = await btSelect
      .locator("option", { hasText: "Dentist" })
      .getAttribute("value");
    expect(dentistVal).toBeTruthy();
    await btSelect.selectOption(dentistVal!);

    await modal.getByLabel("Company size").selectOption("SMALL");
    await modal.getByLabel("Country").fill("GB");
    await modal.getByRole("button", { name: "Outdated website" }).click();
    await modal.getByRole("button", { name: /suggest services/i }).click();
    await expect(
      modal.getByRole("button", { name: "Website redesign", pressed: true }),
    ).toBeVisible();

    await modal
      .getByLabel("Research note")
      .fill("Old booking link opens mailto instead of online appointment flow.");
    await modal.getByLabel("Contact name").fill("Dr. Elena Vance");
    await modal.getByLabel("Role").selectOption("OWNER");
    const seatSelect = modal.getByLabel("Assigned seat");
    const firstMemberVal = await seatSelect
      .locator("option")
      .nth(1)
      .getAttribute("value");
    if (firstMemberVal) {
      await seatSelect.selectOption(firstMemberVal);
    }
    await modal.getByLabel("Fit rating").selectOption("STRONG");
    await modal.getByLabel("Priority").selectOption("HIGH");

    await modal.getByRole("button", { name: "Mark researched" }).click();
    await expect(modal.getByTestId("modal-stage-badge")).toContainText(
      "Researched",
    );

    await modal.getByRole("button", { name: "Mark qualified" }).click();
    await expect(modal.getByTestId("modal-stage-badge")).toContainText(
      "Qualified",
    );

    // Choose our newly activated sequence and enroll
    const seqSelect = modal.getByLabel("Choose sequence");
    const seqOptVal = await seqSelect
      .locator("option", { hasText: sequenceName })
      .getAttribute("value");
    expect(seqOptVal).toBeTruthy();
    await seqSelect.selectOption(seqOptVal!);
    await modal.getByRole("button", { name: "Enroll in sequence" }).click();
    await expect(page.getByRole("status")).toContainText(/enrolled/i);

    await page.keyboard.press("Escape");
    await expect(modal).toBeHidden();

    // Ensure prospect is in CONTACTED (if outside business send window, Step 1 waits)
    const listRes = await page.request.get(
      `/api/prospects?search=${encodeURIComponent(companyName)}`,
    );
    expect(listRes.ok()).toBe(true);
    const listData = (await listRes.json()) as {
      prospects: Array<{ id: string; stage: string }>;
    };
    const enrolledProspect = listData.prospects[0];
    expect(enrolledProspect).toBeTruthy();
    if (enrolledProspect.stage === "QUALIFIED") {
      const contactRes = await page.request.post(
        `/api/prospects/${enrolledProspect.id}/stage`,
        { data: { to: "CONTACTED" } },
      );
      expect(contactRes.ok()).toBe(true);
    }

    // 6. Trigger simulated inbound reply via POST /api/dev/simulate-webhook
    const simRes = await page.request.post("/api/dev/simulate-webhook", {
      data: {
        type: "email.received",
        prospectId: enrolledProspect.id,
        fromEmail: contactEmail,
        subject: `Re: Quick question on ${companyName}'s booking flow`,
        text: replyBody,
      },
    });
    expect(simRes.ok()).toBe(true);

    // 7. Navigate to Inbox tab -> verify thread renders with reply body & "Follow-ups auto-paused"
    await nav.getByRole("button", { name: /^Inbox/i }).click();
    await expect(
      page.getByRole("heading", { name: /reply inbox/i }),
    ).toBeVisible();
    await expect(page.locator("#inboxList")).toContainText(companyName);
    await page.locator("#inboxList button", { hasText: companyName }).click();
    await expect(page.locator("#inboxDetail")).toContainText(replyBody);
    await expect(page.locator("#inboxDetail")).toContainText(
      "Follow-ups auto-paused",
    );
    await assertCleanTabCopyAndA11y(page, "Inbox");

    // 8. Verify Prospects now shows stage "Replied"
    await nav.getByRole("button", { name: /^Prospects/i }).click();
    const repliedRow = page.locator("tbody tr", { hasText: companyName });
    await expect(repliedRow).toBeVisible();
    await expect(repliedRow).toContainText("Replied");

    // 9. Navigate to Reports tab -> verify non-zero pipeline funnel & seat counts
    await nav.getByRole("button", { name: /^Reports/i }).click();
    await expect(
      page.getByRole("heading", { name: /reports & analytics/i }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: /pipeline funnel/i }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: /team seat activity/i }),
    ).toBeVisible();
    // Verify at least 1 total prospect and non-empty seat row
    await expect(page.locator(".metric-card").first()).not.toContainText(
      /^Total prospects\s*0$/,
    );
    await expect(page.locator("tbody tr").first()).toBeVisible();
    await assertCleanTabCopyAndA11y(page, "Reports");

    // 10. Verify zero horizontal overflow at 768px across all 5 tabs
    await page.setViewportSize({ width: 768, height: 900 });
    for (const tabName of [
      "Prospects",
      "Inbox",
      "Sequences",
      "Sourcing",
      "Reports",
    ]) {
      await nav.getByRole("button", { name: new RegExp(`^${tabName}`, "i") }).click();
      const noOverflow768 = await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      );
      expect(noOverflow768, `Overflow at 768px on ${tabName}`).toBe(true);
    }
  });
});
