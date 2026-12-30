import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

test.describe("Outliaz OS fluid shell & prospects workbench", () => {
  test("bootstrap login, collapsible sidebar, motion/theme controls, prospect gates, persistence, responsive & axe checks", async ({
    page,
  }) => {
    const uniqueSuffix = Date.now().toString(36);
    const companyName = `Harper Vale Dental ${uniqueSuffix}`;
    const contactEmail = `claire.${uniqueSuffix}@harpervaledental.co.uk`;

    // 1. Navigate to app and sign in via Magic Link bootstrap flow
    await page.goto("/");

    const loginHeading = page.getByRole("heading", {
      name: /sign in to your workspace/i,
    });
    const prospectsHeading = page.getByRole("heading", { name: /^Prospects$/ });

    await expect(loginHeading.or(prospectsHeading)).toBeVisible();

    // If not already signed in, complete bootstrap magic-link login
    if (await loginHeading.isVisible()) {
      await page.getByLabel(/work email address/i).fill("owner@agency.com");
      await page.getByRole("button", { name: /send sign-in link/i }).click();
      await expect(
        page.getByRole("button", { name: /complete sign-in/i }),
      ).toBeVisible();
      await page.getByRole("button", { name: /complete sign-in/i }).click();
    }

    await expect(prospectsHeading).toBeVisible();

    // 2. Verify collapsible sidebar, top bar wordmark, 5 nav tabs, delivery status, motion menu & Light/Dark switch
    await expect(page.locator("aside.o-sidebar")).toBeVisible();
    await expect(page.locator("header.topnav")).toContainText("outliaz");

    for (const tabName of [
      "Prospects",
      "Inbox",
      "Sequences",
      "Sourcing",
      "Reports",
    ]) {
      await expect(
        page.getByRole("navigation", { name: /main navigation/i }).getByRole(
          "button",
          { name: new RegExp(`^${tabName}`, "i") },
        ),
      ).toBeVisible();
    }

    // Verify sidebar collapse toggle, icon motion settings popover, and Light/Dark switch
    await page.locator("#sidebarToggleBtn").click();
    await expect(page.locator("html")).toHaveAttribute(
      "data-sidebar",
      "collapsed",
    );
    await page.locator("#sidebarToggleBtn").click();
    await expect(page.locator("html")).toHaveAttribute(
      "data-sidebar",
      "expanded",
    );

    await page.locator("#motionMenuTrigger").click();
    await expect(page.locator("#motionSettingsPopover")).toBeVisible();
    await page.keyboard.press("Escape");

    await expect(page.locator("#deliveryToggle")).toBeVisible();
    await expect(page.locator("#deliveryToggle")).toContainText(
      /Sending (Active|Paused)/,
    );

    // 3. Verify zero technical jargon on main workbench
    const mainBodyText = await page.locator("body").innerText();
    for (const forbidden of [
      "TAXONOMY.md",
      "OUTDATED_WEBSITE",
      "Svix",
      "D1",
      "R2",
    ]) {
      expect(mainBodyText).not.toContain(forbidden);
    }

    // 4. Accessibility scan (critical/serious) on Prospects workbench at 1440px in Dark & Light modes
    const axeWorkbench = await new AxeBuilder({ page }).analyze();
    const seriousWorkbench = axeWorkbench.violations.filter(
      (v) => v.impact === "critical" || v.impact === "serious",
    );
    expect(seriousWorkbench, JSON.stringify(seriousWorkbench, null, 2)).toEqual(
      [],
    );

    await page.locator("#themeModeSwitch").click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    const axeLight = await new AxeBuilder({ page }).analyze();
    const seriousLight = axeLight.violations.filter(
      (v) => v.impact === "critical" || v.impact === "serious",
    );
    expect(seriousLight, JSON.stringify(seriousLight, null, 2)).toEqual([]);
    await page.locator("#themeModeSwitch").click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

    // Zero horizontal overflow at 1440px
    const overflow1440 = await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    );
    expect(overflow1440).toBe(true);

    // 5. Open "+ New prospect" centered 880px modal
    await page.locator("#addProspectBtn").click();
    const modal = page.locator("#detailModal");
    await expect(modal).toBeVisible();

    const modalBox = await modal.boundingBox();
    expect(modalBox).not.toBeNull();
    if (modalBox) {
      expect(modalBox.width).toBeGreaterThanOrEqual(840);
      expect(modalBox.width).toBeLessThanOrEqual(885);
    }

    // Verify human-facing opportunity labels (never raw DB slugs)
    await expect(
      modal.getByRole("button", { name: "Outdated website" }),
    ).toBeVisible();
    const modalText = await modal.innerText();
    expect(modalText).not.toContain("OUTDATED_WEBSITE");
    expect(modalText).not.toContain("TAXONOMY.md");

    // 6. Fill minimal info, select "Outdated website", run "Suggest services →"
    await modal.getByLabel("Company name").fill(companyName);
    await modal
      .getByLabel("Website or domain")
      .fill("https://harpervaledental.co.uk");
    await modal.getByRole("button", { name: "Outdated website" }).click();
    await modal.getByRole("button", { name: /suggest services/i }).click();

    await expect(
      modal.getByRole("button", { name: "Website redesign", pressed: true }),
    ).toBeVisible();

    // 7. Create prospect with missing required fields -> verify "Mark qualified" is blocked
    await modal.getByRole("button", { name: /create prospect/i }).click();
    await expect(
      modal.getByRole("button", { name: /save changes/i }),
    ).toBeVisible();

    await modal.getByRole("button", { name: "Mark qualified" }).click();
    await expect(modal.getByRole("alert")).toBeVisible();
    await expect(modal.getByTestId("modal-stage-badge")).toContainText("New");

    // 8. Fill all required fields for Research & Qualification gates
    await modal.getByLabel("Industry").selectOption("HEALTHCARE");
    // Wait for Dentist business type option to be available
    const btSelect = modal.getByLabel("Business type");
    const dentistValue = await btSelect
      .locator("option", { hasText: "Dentist" })
      .getAttribute("value");
    expect(dentistValue).toBeTruthy();
    await btSelect.selectOption(dentistValue!);

    await modal.getByLabel("Company size").selectOption("SMALL");
    await modal.getByLabel("Country").fill("GB");
    await modal.getByLabel("City").fill("Manchester");
    await modal
      .getByLabel("Research note")
      .fill(
        "Outdated site with no online booking flow and weak mobile enquiry capture.",
      );
    await modal.getByLabel("Contact name").fill("Dr. Claire Harper");
    await modal.getByLabel("Role").selectOption("OWNER");
    await modal.getByLabel("Email address").fill(contactEmail);
    await modal.getByLabel("Fit rating").selectOption("STRONG");
    await modal.getByLabel("Priority").selectOption("HIGH");

    // 9. Promote NEW -> RESEARCHED -> QUALIFIED
    await modal.getByRole("button", { name: "Mark researched" }).click();
    await expect(modal.getByTestId("modal-stage-badge")).toContainText(
      "Researched",
    );

    await modal.getByRole("button", { name: "Mark qualified" }).click();
    await expect(modal.getByTestId("modal-stage-badge")).toContainText(
      "Qualified",
    );

    // Accessibility check while modal is open
    const axeModal = await new AxeBuilder({ page }).analyze();
    const seriousModal = axeModal.violations.filter(
      (v) => v.impact === "critical" || v.impact === "serious",
    );
    expect(seriousModal, JSON.stringify(seriousModal, null, 2)).toEqual([]);

    // Close modal via Esc and verify persistence across reload
    await page.keyboard.press("Escape");
    await expect(modal).toBeHidden();

    await page.reload();
    await expect(prospectsHeading).toBeVisible();

    const row = page.locator("tbody tr", { hasText: companyName });
    await expect(row).toBeVisible();
    await expect(row).toContainText("Qualified");

    // 10. Responsive check at 768px: zero horizontal overflow
    await page.setViewportSize({ width: 768, height: 900 });
    const overflow768 = await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    );
    expect(overflow768).toBe(true);

    // Check body copy once more after data is rendered
    const finalBodyText = await page.locator("body").innerText();
    for (const forbidden of [
      "TAXONOMY.md",
      "OUTDATED_WEBSITE",
      "Svix",
      "D1",
      "R2",
    ]) {
      expect(finalBodyText).not.toContain(forbidden);
    }
  });
});
