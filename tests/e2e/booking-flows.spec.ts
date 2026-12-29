import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  AdminRole,
  AvailabilitySlotServiceRestrictionMode,
  AvailabilitySlotStatus,
  BookingActionTokenType,
  BookingActorType,
  BookingSource,
  BookingStatus,
} from "@/generated/prisma/client";
import { buildBookingActionToken, hashBookingActionToken } from "@/features/booking/lib/booking-action-tokens";

import {
  cleanupE2eData,
  createAdminFixture,
  createManagedBookingFixture,
  createPublicBookingFixture,
  createPublicVoucherFixture,
  prisma,
  type E2eFixture,
} from "./helpers/fixtures";

async function selectSlotById(
  page: Page,
  slotButtonLabel: string,
  expectedSlotId: string,
  actionButton: Locator,
) {
  const normalizeSlotLabel = (value: string) =>
    value.normalize("NFKC").replace(/[–—-]/g, "-").replace(/\s+/g, " ").trim();
  const exactSlotButtonLabel = slotButtonLabel.replace(
    /^(Vybrat čas \d{2}:\d{2}) - (\d{2}:\d{2} dne )/,
    "$1 – $2",
  );
  const exactSlotButton = page.getByRole("button", { name: exactSlotButtonLabel });
  const slotDateLabelMatch = slotButtonLabel.match(/ dne (.+)$/);
  const slotDateLabel = slotDateLabelMatch?.[1];

  if ((await exactSlotButton.count()) === 0 && slotDateLabel) {
    const dateButton = page.getByRole("button", { name: `Vybrat den ${slotDateLabel}` });

    if ((await dateButton.count()) > 0) {
      await dateButton.click();
      await expect(page.getByRole("button", { name: /^Vybrat čas / }).first()).toBeVisible();
    }
  }

  const normalizedExpectedLabel = normalizeSlotLabel(exactSlotButtonLabel);
  await expect.poll(async () => {
    const label = await exactSlotButton.getAttribute("aria-label");
    return label ? normalizeSlotLabel(label) : "";
  }).toBe(normalizedExpectedLabel);
  await expect(exactSlotButton).toBeVisible();
  await expect(exactSlotButton).toBeEnabled();
  await exactSlotButton.dispatchEvent("click");
  await expect.poll(async () => page.locator('input[name="slotId"]').inputValue()).toBe(expectedSlotId);
  await expect(actionButton).toBeEnabled();
}

function getCalendarDateButtonLabel(slotButtonLabel: string) {
  const dateKey = slotButtonLabel.match(/(\d{4}-\d{2}-\d{2})/)?.[1];

  if (!dateKey) {
    throw new Error(`Termín nemá očekávaný přístupný popisek: ${slotButtonLabel}`);
  }

  return `Vybrat den ${new Intl.DateTimeFormat("cs-CZ", {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "Europe/Prague",
  }).format(new Date(`${dateKey}T12:00:00.000Z`))}`;
}

function getCalendarMonthLabel(monthKey: string) {
  const [year, month] = monthKey.split("-").map(Number);

  return new Intl.DateTimeFormat("cs-CZ", {
    month: "long",
    year: "numeric",
    timeZone: "Europe/Prague",
  }).format(new Date(Date.UTC(year, month - 1, 1, 12, 0, 0)));
}

async function navigateCalendarToDate(page: Page, slotButtonLabel: string) {
  const dateKey = slotButtonLabel.match(/(\d{4}-\d{2}-\d{2})/)?.[1];

  if (!dateKey) {
    throw new Error(`Termín nemá očekávaný přístupný popisek: ${slotButtonLabel}`);
  }

  const calendarCard = page.getByRole("button", { name: "Další měsíc" }).locator("xpath=../../..");
  const monthLabel = calendarCard.locator("p").nth(1);
  await expect(monthLabel).toBeVisible();
  const currentMonthLabel = (await monthLabel.textContent())?.trim();
  const [targetYear, targetMonth] = dateKey.slice(0, 7).split("-").map(Number);
  const currentMonthOffset = Array.from({ length: 25 }, (_, index) => index - 12).find((offset) => {
    const candidate = new Date(Date.UTC(targetYear, targetMonth - 1 + offset, 1, 12));
    const candidateKey = `${candidate.getUTCFullYear()}-${String(candidate.getUTCMonth() + 1).padStart(2, "0")}`;
    return getCalendarMonthLabel(candidateKey) === currentMonthLabel;
  });

  if (currentMonthOffset === undefined) {
    throw new Error(`Kalendář má neočekávaný měsíc: ${currentMonthLabel ?? ""}`);
  }

  const monthButtonName = currentMonthOffset < 0 ? "Další měsíc" : "Předchozí měsíc";
  const monthButton = calendarCard.getByRole("button", { name: monthButtonName });
  const targetMonthLabel = getCalendarMonthLabel(dateKey.slice(0, 7));

  for (let attempt = 0; attempt < Math.abs(currentMonthOffset); attempt += 1) {
    await expect(monthButton).toBeEnabled();
    await monthButton.click();
    await expect(monthLabel).not.toHaveText(currentMonthLabel ?? "");
  }

  await expect(monthLabel).toHaveText(targetMonthLabel);
  const dateButton = calendarCard.getByRole("button", { name: getCalendarDateButtonLabel(slotButtonLabel) });
  await expect(dateButton).toBeVisible();
  await expect(dateButton).toBeEnabled();
  return dateButton;
}

async function selectAvailableSlot(
  page: Page,
  actionButton: Locator,
  excludedSelections: Set<string> = new Set(),
) {
  const slotButtons = page.getByRole("button", { name: /^Vybrat čas / });
  const buttonCount = await slotButtons.count();

  for (let index = 0; index < buttonCount; index += 1) {
    const candidate = slotButtons.nth(index);
    await expect(candidate).toBeVisible();
    await expect(candidate).toBeEnabled();
    await candidate.click();
    await expect(candidate).toHaveAttribute("aria-pressed", "true");

    const slotId = await page.locator('input[name="slotId"]').inputValue();
    const startsAt = await page.locator('input[name="newStartAt"]').inputValue();
    const selectionKey = `${slotId}:${startsAt}`;

    if (excludedSelections.has(selectionKey) || !(await actionButton.isEnabled())) {
      continue;
    }

    return {
      slotId,
      startsAt,
      selectionKey,
    };
  }

  throw new Error("Nepodařilo se vybrat žádný použitelný dostupný slot pro přesun rezervace.");
}

async function submitRescheduleUntilSuccess(
  page: Page,
  confirmButton: Locator,
  successHeading: Locator,
  conflictMessage: Locator,
  attemptedSlotIds: Set<string>,
) {
  const slotButtons = page.getByRole("button", { name: /^Vybrat čas / });
  const buttonCount = await slotButtons.count();

  for (let index = 0; index < buttonCount; index += 1) {
    const candidate = slotButtons.nth(index);
    await expect(candidate).toBeVisible();
    await expect(candidate).toBeEnabled();
    await candidate.click();
    await expect(candidate).toHaveAttribute("aria-pressed", "true");

    if ((await successHeading.count()) > 0) {
      return;
    }

    const slotInput = page.locator('input[name="slotId"]');
    if ((await slotInput.count()) === 0) {
      continue;
    }

    let slotId: string;
    try {
      slotId = await slotInput.first().inputValue({ timeout: 1_000 });
    } catch {
      continue;
    }

    if (attemptedSlotIds.has(slotId) || !(await confirmButton.isEnabled())) {
      continue;
    }

    attemptedSlotIds.add(slotId);
    await confirmButton.click();

    try {
      await expect(successHeading).toBeVisible({ timeout: 2_000 });
      return;
    } catch {
      if ((await conflictMessage.count()) > 0) {
        continue;
      }
    }
  }
}

async function expectSelectedRescheduleSlot(
  page: Page,
  expected: {
    slotId: string;
    startsAt: string;
  },
) {
  await expect.poll(async () => ({
    slotId: await page.locator('input[name="slotId"]').inputValue(),
    startsAt: await page.locator('input[name="newStartAt"]').inputValue(),
  })).toEqual(expected);
}

async function clickUntilFocused(trigger: Locator, target: Locator) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await trigger.click();

    try {
      await expect(target).toBeFocused({ timeout: 1_000 });
      return;
    } catch {
      await trigger.page().waitForTimeout(250);
    }
  }

  await expect(target).toBeFocused();
}

async function selectPublicSlotAndFocus(page: Page, slotLabel: string, target: Locator) {
  const suggestedButton = page.getByRole("button", { name: slotLabel }).first();

  if (await suggestedButton.count() > 0 && await suggestedButton.isVisible()) {
    await clickUntilFocused(suggestedButton, target);
    return;
  }

  const dateButton = await navigateCalendarToDate(page, slotLabel);
  await dateButton.click();
  const calendarButton = page.getByRole("button", { name: slotLabel }).last();
  await expect(calendarButton).toBeVisible();
  await expect(calendarButton).toBeEnabled();
  await clickUntilFocused(calendarButton, target);
}

async function installMetaPixelSpy(page: Page) {
  await page.addInitScript(() => {
    window.__metaPixelCalls = [];
  });
}

async function installMatomoSpy(page: Page) {
  await page.addInitScript(() => {
    const calls: unknown[][] = [];

    const queue = {
      push(payload: unknown[]) {
        calls.push(payload);
        return calls.length;
      },
    };

    Object.defineProperty(window, "__matomoCalls", {
      configurable: true,
      value: calls,
      writable: true,
    });

    Object.defineProperty(window, "_paq", {
      configurable: true,
      get() {
        return queue;
      },
      set(value) {
        if (Array.isArray(value)) {
          for (const payload of value) {
            if (Array.isArray(payload)) {
              calls.push(payload);
            }
          }
        }
      },
    });
  });

}

async function getMetaPixelEventNames(page: Page) {
  return page.evaluate(() => {
    const calls = (window as Window & { __metaPixelCalls?: unknown[][] }).__metaPixelCalls ?? [];

    return calls.map((call) => `${String(call[0])}:${String(call[1])}`);
  });
}

async function getMatomoCalls(page: Page) {
  return page.evaluate(() => {
    const calls = (window as Window & { __matomoCalls?: unknown[][] }).__matomoCalls ?? [];

    return calls.map((call) => call.map((value) => String(value)));
  });
}

type MatomoRequest = {
  endpoint: string;
  params: Record<string, string>;
  body: string;
};

async function installMatomoRequestSpy(page: Page) {
  const requests: MatomoRequest[] = [];

  page.on("request", (request) => {
    const url = new URL(request.url());

    if (url.hostname !== "matomo.example.test" || url.pathname !== "/matomo.php") {
      return;
    }

    requests.push({
      endpoint: `${url.origin}${url.pathname}`,
      params: Object.fromEntries(url.searchParams.entries()),
      body: request.postData() ?? "",
    });
  });

  await page.route("**/matomo.js", async (route) => {
    await route.fulfill({
      contentType: "application/javascript",
      body: `
        (() => {
          const queue = window._paq || [];
          let endpoint = '';
          let siteId = '';
          let customUrl = '';
          let referrer = document.referrer;
          const visitorId = 'e2e-visitor-id';

          const emit = (params) => {
            const image = new Image();
            const payload = new URLSearchParams({
              idsite: siteId,
              rec: '1',
              _id: visitorId,
              url: customUrl,
              urlref: referrer,
              ...params,
            }).toString();
            image.src = endpoint + '?' + payload;
          };

          const handle = (command) => {
            switch (command[0]) {
              case 'setTrackerUrl': endpoint = command[1]; break;
              case 'setSiteId': siteId = command[1]; break;
              case 'setCustomUrl': customUrl = command[1]; break;
              case 'setReferrerUrl': referrer = command[1]; break;
              case 'trackPageView': emit({ action_name: document.title }); break;
              case 'trackEvent': emit({ e_c: command[1], e_a: command[2], e_n: command[3] || '' }); break;
              default: break;
            }
          };

          queue.forEach(handle);
          window._paq = { push(command) { handle(command); return 1; } };
        })();
      `,
    });
  });
  await page.route("**/matomo.php**", async (route) => {
    await route.fulfill({ status: 204 });
  });

  return requests;
}

async function expectMetaPixelEvent(page: Page, eventName: string) {
  await expect
    .poll(async () => getMetaPixelEventNames(page))
    .toContain(eventName);
}

async function loginAdmin(page: Page, email: string, password: string) {
  await page.goto("/admin/prihlaseni");
  await page.getByLabel("E-mail").fill(email);
  await page.getByLabel("Heslo").fill(password);
  await page.getByRole("button", { name: "Přihlásit se" }).click();
  await expect(page).toHaveURL(
    (url) => url.pathname === "/admin" || url.pathname === "/admin/provoz",
    { timeout: 30_000 },
  );
}

function selectedClientCard(page: Page) {
  return page.getByRole("group", { name: "Vybraná klientka" });
}

async function safeClick(page: Page, locator: Locator) {
  await locator.dispatchEvent("click");
  await page.waitForTimeout(100);
}

function addMinutes(value: Date, minutes: number) {
  return new Date(value.getTime() + minutes * 60 * 1000);
}

function formatPragueTime(value: Date) {
  return new Intl.DateTimeFormat("cs-CZ", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/Prague",
  }).format(value);
}

function formatPragueDateKey(value: Date) {
  const parts = new Intl.DateTimeFormat("en-US", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone: "Europe/Prague",
  }).formatToParts(value);
  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  const day = parts.find((part) => part.type === "day")?.value;

  if (!year || !month || !day) {
    throw new Error(`Could not format Prague date key for ${value.toISOString()}`);
  }

  return `${year}-${month}-${day}`;
}

function buildPublicSlotButtonLabel(startsAt: Date) {
  const dateLabel = new Intl.DateTimeFormat("cs-CZ", {
    weekday: "short",
    day: "numeric",
    month: "long",
    timeZone: "Europe/Prague",
  }).format(startsAt);
  return `Vybrat termín ${dateLabel} ${formatPragueTime(startsAt)} (${formatPragueDateKey(startsAt)})`;
}

function slugify(value: string) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function roundUpToHalfHour(value: Date) {
  const copy = new Date(value);
  copy.setUTCSeconds(0, 0);
  const minutes = copy.getUTCMinutes();

  if (minutes === 0 || minutes === 30) {
    return copy;
  }

  if (minutes < 30) {
    copy.setUTCMinutes(30, 0, 0);
    return copy;
  }

  copy.setUTCHours(copy.getUTCHours() + 1, 0, 0, 0);
  return copy;
}

async function findIsolatedE2eWindow(durationMinutes: number) {
  const siteSettings = await prisma.siteSettings.findUnique({
    where: { id: "site-settings" },
    select: {
      bookingMinAdvanceHours: true,
      bookingMaxAdvanceDays: true,
    },
  });
  const minAdvanceHours = siteSettings?.bookingMinAdvanceHours ?? 2;
  const maxAdvanceDays = siteSettings?.bookingMaxAdvanceDays ?? 90;
  const now = new Date();
  const quietDayStart = addMinutes(now, 14 * 24 * 60);
  quietDayStart.setUTCHours(8, 0, 0, 0);
  const policySafeStart = addMinutes(now, (minAdvanceHours + 10) * 60);
  const searchStart = roundUpToHalfHour(policySafeStart > quietDayStart ? policySafeStart : quietDayStart);
  const latestStart = roundUpToHalfHour(addMinutes(
    new Date(),
    maxAdvanceDays * 24 * 60 - durationMinutes,
  ));
  const latestEnd = addMinutes(latestStart, durationMinutes);
  const [slots, bookings] = await Promise.all([
    prisma.availabilitySlot.findMany({
      where: { startsAt: { lt: latestEnd }, endsAt: { gt: searchStart } },
      select: { startsAt: true, endsAt: true },
    }),
    prisma.booking.findMany({
      where: {
        status: { in: [BookingStatus.PENDING, BookingStatus.CONFIRMED] },
        scheduledStartsAt: { lt: latestEnd },
        OR: [
          { blockedUntil: { gt: searchStart } },
          { blockedUntil: null, scheduledEndsAt: { gt: searchStart } },
        ],
      },
      select: { scheduledStartsAt: true, blockedUntil: true, scheduledEndsAt: true },
    }),
  ]);

  for (let dayOffset = 0; ; dayOffset += 1) {
    const startsAt = addMinutes(searchStart, dayOffset * 24 * 60);

    if (startsAt > latestStart) {
      break;
    }

    const endsAt = addMinutes(startsAt, durationMinutes);
    const dateKey = formatPragueDateKey(startsAt);
    const hasOtherDayData = slots.some((slot) => formatPragueDateKey(slot.startsAt) === dateKey)
      || bookings.some((booking) => formatPragueDateKey(booking.scheduledStartsAt) === dateKey);
    const slotConflict = slots.some((slot) => slot.startsAt < endsAt && slot.endsAt > startsAt);
    const bookingConflict = bookings.some((booking) => {
      const blockedUntil = booking.blockedUntil ?? booking.scheduledEndsAt;
      return booking.scheduledStartsAt < endsAt && blockedUntil > startsAt;
    });

    if (!hasOtherDayData && !slotConflict && !bookingConflict) {
      return { startsAt, endsAt };
    }
  }

  throw new Error("Nepodařilo se najít izolované E2E okno dostupnosti.");
}

test.describe("rezervační toky", () => {
  let fixtures: E2eFixture[] = [];

  test.afterEach(async () => {
    await Promise.all(fixtures.map((fixture) => cleanupE2eData(fixture.runId)));
    fixtures = [];
  });

  test("měření viditelnosti sleduje všechny časy a odešle právě jednu událost", async ({ page }) => {
    const fixture = await createPublicBookingFixture();
    fixtures.push(fixture);
    await page.setViewportSize({ width: 1280, height: 800 });
    await installMatomoSpy(page);
    await page.route("**/matomo.js", (route) => route.fulfill({ contentType: "application/javascript", body: "" }));
    await page.goto(`/rezervace?service=${fixture.serviceSlug}`);

    const dateLabel = buildPublicSlotButtonLabel(new Date(fixture.slotLabels.primaryStartAt));
    const dayButton = await navigateCalendarToDate(page, dateLabel);
    await dayButton.click();
    const availableButtons = page.locator('button[data-booking-time-option="true"]:not(:disabled)');
    expect(await availableButtons.count()).toBeGreaterThan(2);
    await availableButtons.first().evaluate((button: HTMLButtonElement) => {
      button.style.position = "fixed";
      button.style.top = "-300px";
      button.style.left = "-300px";
    });
    const target = availableButtons.last();
    await target.scrollIntoViewIfNeeded();
    await expect(target).toBeInViewport();
    await expect(availableButtons.first()).not.toBeInViewport();
    await expect.poll(async () => {
      const calls = await getMatomoCalls(page);
      return calls.filter((call) => call[0] === "trackEvent" && call[2] === "Nabídka časů zobrazena").length;
    }, { timeout: 5_000 }).toBe(1);
    await page.waitForTimeout(500);
    const calls = await getMatomoCalls(page);
    expect(calls.filter((call) => call[0] === "trackEvent" && call[2] === "Nabídka časů zobrazena")).toHaveLength(1);
  });

  test("nedostupná služba nabídne kontakt a změnu na dostupnou službu", async ({ page }) => {
    const unavailable = await createManagedBookingFixture();
    fixtures.push(unavailable);
    const available = await createPublicBookingFixture();
    fixtures.push(available);

    await page.route("**/matomo.js", (route) => route.fulfill({ contentType: "application/javascript", body: "" }));
    await installMatomoSpy(page);
    const booking = await prisma.booking.findUniqueOrThrow({
      where: { id: unavailable.bookingId },
      select: { slotId: true, scheduledEndsAt: true },
    });
    await prisma.availabilitySlot.update({
      where: { id: booking.slotId },
      data: { endsAt: booking.scheduledEndsAt },
    });
    await prisma.availabilitySlot.updateMany({
      where: { publicNote: { contains: unavailable.runId }, id: { not: booking.slotId } },
      data: { status: AvailabilitySlotStatus.DRAFT },
    });

    await page.goto(`/rezervace?service=${unavailable.serviceSlug}`, { waitUntil: "domcontentloaded" });
    await expect(page.getByText("Pro tuto službu teď není publikovaný volný termín", { exact: false })).toBeVisible();
    await expect(page.getByRole("link", { name: "Kontaktovat studio" })).toHaveAttribute("href", "/kontakt");
    await expect.poll(() => getMatomoCalls(page)).toContainEqual([
      "trackEvent", "Rezervace", "Služba bez volných termínů", unavailable.serviceSlug,
    ]);
    await page.getByRole("button", { name: "Změnit službu" }).last().click();
    await page.getByRole("button", { name: new RegExp(available.categoryName) }).click();
    await page.getByRole("button", { name: new RegExp(available.serviceName) }).click();
    await expect(page.getByText("Pro tuto službu teď není publikovaný volný termín", { exact: false })).toBeHidden();
    await expect(page.getByRole("button", { name: /^Vybrat termín / }).first()).toBeVisible();
  });

  test("neplatný e-mail nepustí návštěvnici z kontaktního kroku", async ({ page }) => {
    const fixture = await createPublicBookingFixture();
    fixtures.push(fixture);

    await page.goto(`/rezervace?service=${fixture.serviceSlug}`);
    await expect(page.getByText(fixture.serviceName).first()).toBeVisible();
    await clickUntilFocused(
      page.getByRole("button", { name: /^Vybrat termín / }).first(),
      page.getByLabel("Jméno a příjmení"),
    );
    await page.getByLabel("Jméno a příjmení").fill(fixture.clientName);
    await page.getByRole("textbox", { name: "E-mail" }).fill("neplatny-email");
    await page.getByRole("button", { name: "Zobrazit souhrn" }).click();

    await expect(page.getByRole("heading", { name: "Kontaktní údaje" })).toBeVisible();
    await expect(page.getByText("Zadejte platný e-mail.", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Zobrazit souhrn" })).toBeVisible();
    await expect(page.locator('button[type="submit"]').filter({ hasText: "Odeslat rezervaci" })).toBeDisabled();
    const slotId = await page.locator('input[name="slotId"]').inputValue();
    expect(await prisma.booking.count({ where: { slotId } })).toBe(0);
  });

  test("Matomo zaznamená otevření souhrnu pouze tlačítkem s platným kontaktem", async ({ page }) => {
    const fixture = await createPublicBookingFixture();
    fixtures.push(fixture);
    await installMatomoSpy(page);
    await page.goto(`/rezervace?service=${fixture.serviceSlug}`);
    await clickUntilFocused(
      page.getByRole("button", { name: /^Vybrat termín / }).first(),
      page.getByLabel("Jméno a příjmení"),
    );
    await page.getByRole("button", { name: "Zobrazit souhrn" }).click();
    expect((await getMatomoCalls(page)).filter((call) => call[2] === "Souhrn otevřen tlačítkem")).toHaveLength(0);
    await page.getByLabel("Jméno a příjmení").fill(fixture.clientName);
    await page.getByRole("textbox", { name: "E-mail" }).fill(fixture.clientEmail);
    await page.getByRole("textbox", { name: "Telefon" }).fill("+420 777 000 000");
    await page.getByRole("button", { name: "Zobrazit souhrn" }).click();
    await page.getByRole("button", { name: "Zobrazit souhrn" }).click();
    await expect.poll(async () => (await getMatomoCalls(page)).filter((call) => call[2] === "Souhrn otevřen tlačítkem")).toEqual([
      ["trackEvent", "Rezervace", "Souhrn otevřen tlačítkem", fixture.serviceSlug],
    ]);
  });

  test("kontakty na stránce poukazů mají rozlišené umístění v Matomo", async ({ page }) => {
    await installMatomoSpy(page);
    await page.goto("/vouchery");
    const links = page.locator('a[href^="mailto:"], a[href^="tel:"]');
    for (const [selector, action] of [
      ['a[href^="mailto:"]', "email voucher-hero"],
      ['aside a[href^="mailto:"]', "email voucher-hero-aside"],
      ['aside a[href^="tel:"]', "phone voucher-hero-aside"],
      ['a[href^="mailto:"]', "email voucher-final"],
    ] as const) {
      const link = page.locator(selector);
      const target = action === "email voucher-final"
        ? page.getByRole("link", { name: "Chci dárkový poukaz" }).last()
        : link.first();
      await target.dispatchEvent("click", { button: 0 });
      await expect.poll(() => getMatomoCalls(page)).toContainEqual(["trackEvent", "CTA", "Kontakt klik", action]);
    }
    expect(await links.count()).toBeGreaterThanOrEqual(4);
  });

  test("veřejný návštěvník vytvoří čekající rezervaci", async ({ page }) => {
    const fixture = await createPublicBookingFixture();
    fixtures.push(fixture);

    await page.goto(`/rezervace?service=${fixture.serviceSlug}`);
    await expect(page.getByText(fixture.serviceName).first()).toBeVisible();
    await clickUntilFocused(
      page.getByRole("button", { name: /^Vybrat termín / }).first(),
      page.getByLabel("Jméno a příjmení"),
    );
    await page.getByLabel("Jméno a příjmení").fill(fixture.clientName);
    await page.getByRole("textbox", { name: "E-mail" }).fill(fixture.clientEmail);
    await page.getByRole("textbox", { name: "Telefon" }).fill("+420 777 000 000");
    await page.getByRole("button", { name: "Zobrazit souhrn" }).click();
    await page.getByRole("button", { name: "Odeslat rezervaci" }).first().click();

    await expect(page.getByRole("heading", { name: "Rezervace přijata" })).toBeVisible();
    await expect(page.getByText("Čeká na finální potvrzení")).toBeVisible();
    await expect(page.getByText(fixture.serviceName)).toBeVisible();
    await expect(page.getByRole("link", { name: "Změnit termín" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Zrušit rezervaci" })).toHaveCount(0);

    const booking = await prisma.booking.findFirstOrThrow({
      where: {
        clientEmailSnapshot: fixture.clientEmail,
      },
      include: {
        actionTokens: true,
      },
    });

    expect(booking.status).toBe(BookingStatus.PENDING);
    expect(booking.actionTokens.map((token) => token.type).sort()).toEqual([
      "APPROVE",
      "CANCEL",
      "REJECT",
      "RESCHEDULE",
    ]);
  });

  test("Matomo bootstrap tracks the first pageview once and tracks SPA navigations", async ({ page }) => {
    const matomoRequests = await installMatomoRequestSpy(page);

    await page.goto("/");
    await expect.poll(
      () =>
        matomoRequests.filter(
          (request) => request.params.url === "/" && !request.params.e_a,
        ).length,
    ).toBe(1);

    const servicesLink = page.locator('footer a[href="/sluzby"]:visible');
    await expect(servicesLink).toHaveCount(1);
    await servicesLink.click();
    await expect(page).toHaveURL(/\/sluzby/);
    await expect.poll(
      () =>
        matomoRequests.filter(
          (request) => request.params.url === "/sluzby" && !request.params.e_a,
        ).length,
    ).toBe(1);

    expect(matomoRequests.every((request) => request.endpoint === "https://matomo.example.test/matomo.php")).toBe(true);
    expect(matomoRequests.every((request) => request.params.idsite === "1")).toBe(true);
    expect(matomoRequests.every((request) => request.params._id === "e2e-visitor-id")).toBe(true);
  });

  test("Matomo měří homepage CTA jednou a zachovává kampaňové parametry", async ({ page }) => {
    const requests = await installMatomoRequestSpy(page);
    await page.goto("/?utm_source=facebook&utm_medium=paid_social&campaign=summer-2026", {
      referer: "https://example.test/private-token?email=someone%40example.test",
    });

    const trackedUrl = "/?utm_source=facebook&utm_medium=paid_social&campaign=summer-2026";
    await expect.poll(() => requests.some(({ params }) => params.url === trackedUrl)).toBe(true);
    await page.locator("main").getByRole("link", { name: "Rezervovat termín", exact: true }).click();
    await expect(page).toHaveURL(/\/rezervace\?source=homepage$/);
    await expect.poll(() => requests.filter(({ params }) => params.e_a === "Rezervace klik")).toHaveLength(1);

    const click = requests.find(({ params }) => params.e_a === "Rezervace klik");
    expect(click?.params).toMatchObject({
      url: trackedUrl,
      urlref: "https://example.test/",
      e_n: "homepage | hero",
    });
    expect(JSON.stringify(requests)).not.toMatch(/private-token|someone(?:@|%40)/i);
  });

  test("Matomo se nenačte na stránce s citlivým query parametrem", async ({ page }) => {
    const externalMatomoRequests: string[] = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.hostname === "matomo.example.test") externalMatomoRequests.push(url.pathname);
    });

    await page.goto("/?utm_source=facebook&code=PP-E2E-SAMPLE");
    await expect(page.getByRole("heading", { name: "Kosmetika ve Zlíně" })).toBeVisible();
    expect(externalMatomoRequests).toEqual([]);
  });

  test("Matomo rozlišuje rezervaci z ceníku podle umístění a služby", async ({ page }) => {
    const fixture = await createPublicBookingFixture();
    fixtures.push(fixture);
    const requests = await installMatomoRequestSpy(page);

    await page.goto("/cenik");
    await expect.poll(() => requests.some(({ params }) => params.url === "/cenik")).toBe(true);
    const service = page.locator("article").filter({ has: page.getByRole("heading", { name: fixture.serviceName }) });
    await service.getByRole("link", { name: "Vybrat termín" }).click();
    await expect(page).toHaveURL(new RegExp(`/rezervace\\?service=${fixture.serviceSlug}&source=price_list$`));
    await expect.poll(() => requests
      .filter(({ params }) => params.e_a === "Rezervace klik")
      .map(({ params }) => params.e_n),
    ).toEqual([expect.stringMatching(new RegExp(String.raw`^cenik \| (řádek|karta) \| ${fixture.serviceSlug}$`))]);
  });

  test("Matomo keeps passive prefill separate from active booking in one visit", async ({ page }) => {
    const fixture = await createPublicBookingFixture();
    fixtures.push(fixture);
    const matomoRequests = await installMatomoRequestSpy(page);

    await page.goto(`/rezervace?service=${fixture.serviceSlug}`);
    await expect(page.getByText(fixture.serviceName).first()).toBeVisible();

    await expect.poll(
      () => matomoRequests
        .filter((request) => request.params.url === `/rezervace?service=${fixture.serviceSlug}`)
        .filter((request) => request.params.e_a)
        .map((request) => request.params.e_a),
    ).toEqual(expect.arrayContaining(["Služba předvyplněna"]));

    const passiveActions = matomoRequests.filter((request) => request.params.url === `/rezervace?service=${fixture.serviceSlug}`).map((request) => request.params.e_a);
    expect(passiveActions).not.toContain("Rezervace zahájena");
    expect(passiveActions).not.toContain("Služba vybrána");
    const filter = page.getByRole("group", { name: "Zobrazit termíny podle části dne" });
    const dayPart = Number(fixture.slotLabels.primaryTime.split(":")[0]) < 12 ? "Dopoledne" : "Odpoledne";
    await filter.getByRole("button", { name: dayPart, exact: true }).click();
    await expect.poll(() => matomoRequests.filter((request) => request.params.e_a === "Rezervace zahájena").length).toBe(1);

    const bookingRequests = matomoRequests.filter(
      (request) => request.params.url === `/rezervace?service=${fixture.serviceSlug}`,
    );
    const pageviews = bookingRequests.filter((request) => !request.params.e_a);
    const events = bookingRequests.filter((request) => request.params.e_a);

    expect(pageviews).toHaveLength(1);
    expect(events.map((request) => request.params.e_a)).toEqual(
      expect.arrayContaining(["Rezervace zahájena", "Služba předvyplněna"]),
    );
    expect(bookingRequests.every((request) => request.endpoint === "https://matomo.example.test/matomo.php")).toBe(true);
    expect(bookingRequests.every((request) => request.params.idsite === "1")).toBe(true);
    expect(bookingRequests.every((request) => request.params._id === "e2e-visitor-id")).toBe(true);
    expect(events.every((request) => request.params.new_visit === undefined)).toBe(true);
  });

  test("Matomo měří zobrazení filtru, jeho změnu a dokončení rezervace ve stejné části dne", async ({ page }) => {
    const fixture = await createPublicBookingFixture();
    fixtures.push(fixture);
    await page.route("**/*", (route) => {
      const request = route.request();
      if (request.method() === "POST" && request.headers()["next-action"]) {
        return route.continue({ headers: { ...request.headers(), "x-real-ip": "127.0.0.1" } });
      }
      return route.continue();
    });
    await page.route("**/matomo.js", (route) => route.fulfill({ contentType: "application/javascript", body: "" }));
    await installMatomoSpy(page);
    await page.goto(`/rezervace?service=${fixture.serviceSlug}`);

    const filter = page.getByRole("group", { name: "Zobrazit termíny podle části dne" });
    await filter.scrollIntoViewIfNeeded();
    const category = "Rezervace – část dne";
    await expect.poll(() => getMatomoCalls(page)).toContainEqual([
      "trackEvent", category, "Filtr zobrazen", "Kdykoliv",
    ]);

    const dayPart = Number(fixture.slotLabels.primaryTime.split(":")[0]) < 12 ? "Dopoledne" : "Odpoledne";
    const option = filter.getByRole("button", { name: dayPart, exact: true });
    await option.click();
    await option.click();
    const changes = (await getMatomoCalls(page)).filter((call) =>
      call[0] === "trackEvent" && call[1] === category && call[2] === "Část dne změněna",
    );
    expect(changes).toEqual([["trackEvent", category, "Část dne změněna", dayPart, expect.stringMatching(/^\d+$/)]]);
    expect(Number(changes[0]?.[4])).toBeGreaterThan(0);

    const suggestions = page.getByRole("heading", { name: "Doporučené termíny" }).locator("xpath=ancestor::section[1]");
    await clickUntilFocused(suggestions.getByRole("button").first(), page.getByLabel("Jméno a příjmení"));
    await expect.poll(() => getMatomoCalls(page)).toContainEqual([
      "trackEvent", category, "Čas vybrán podle filtru", `${dayPart} | Doporučení`,
    ]);

    await page.getByLabel("Jméno a příjmení").fill(fixture.clientName);
    await page.getByRole("textbox", { name: "E-mail" }).fill(fixture.clientEmail);
    await page.getByRole("textbox", { name: "Telefon" }).fill("+420 777 000 000");
    await page.getByRole("button", { name: "Zobrazit souhrn" }).click();
    await page.getByRole("button", { name: "Odeslat rezervaci" }).first().click();
    await expect(page.getByRole("heading", { name: "Rezervace přijata" })).toBeVisible();
    await expect.poll(async () => (await getMatomoCalls(page)).filter((call) =>
      call[0] === "trackEvent" && [category, "Rezervace"].includes(String(call[1]))
      && /Odeslána rezervace|Vytvořena|Dokončení rezervace podle filtru/.test(String(call[2])),
    )).toEqual([
      ["trackEvent", "Rezervace", "Odeslána rezervace", fixture.serviceSlug],
      ["trackEvent", "Rezervace", "Vytvořena", fixture.serviceSlug],
      ["trackEvent", category, "Dokončení rezervace podle filtru", dayPart],
    ]);
  });

  test("ztracená odpověď po commitu po reloadu nezdvojí booking ani Matomo dokončení", async ({ page }) => {
    const fixture = await createPublicBookingFixture();
    fixtures.push(fixture);
    await page.route("**/matomo.js", (route) => route.fulfill({ contentType: "application/javascript", body: "" }));
    await installMatomoSpy(page);
    await page.goto(`/rezervace?service=${fixture.serviceSlug}`);
    const firstLabel = buildPublicSlotButtonLabel(new Date(fixture.slotLabels.primaryStartAt));
    await selectPublicSlotAndFocus(page, firstLabel, page.getByLabel("Jméno a příjmení"));
    const email = `${fixture.runId}-lost-response@example.test`;
    await page.getByLabel("Jméno a příjmení").fill(fixture.clientName);
    await page.getByRole("textbox", { name: "E-mail" }).fill(email);
    await page.getByRole("textbox", { name: "Telefon" }).fill("+420 777 000 000");
    await page.getByRole("button", { name: "Zobrazit souhrn" }).click();

    let responseDroppedAfterCommit = false;
    await page.route("**/*", async (route) => {
      if (route.request().method() === "POST" && route.request().headers()["next-action"]) {
        const headers = { ...route.request().headers(), "x-real-ip": "127.0.0.1" };
        if (!responseDroppedAfterCommit) {
          const response = await route.fetch({ headers });
          expect(response.ok()).toBe(true);
          await expect.poll(() => prisma.booking.count({ where: { clientEmailSnapshot: email } })).toBe(1);
          responseDroppedAfterCommit = true;
          await route.abort("failed");
          return;
        }
        await route.continue({ headers });
        return;
      }
      await route.continue();
    });

    await page.getByRole("button", { name: "Odeslat rezervaci" }).first().click();
    await expect.poll(() => responseDroppedAfterCommit).toBe(true);
    await expect.poll(() => prisma.bookingActionToken.count({ where: { booking: { clientEmailSnapshot: email } } })).toBe(4);
    await expect.poll(() => prisma.emailLog.count({ where: { booking: { clientEmailSnapshot: email } } })).toBe(2);
    await page.reload();
    await expect(page.getByText(/Výsledek předchozího odeslání se nepodařilo ověřit/)).toBeVisible();

    const alternative = page.getByRole("button", { name: /^Vybrat termín / }).first();
    await expect(alternative).toBeVisible();
    await alternative.click();
    await page.getByRole("button", { name: "Zobrazit souhrn" }).click();
    await page.getByRole("button", { name: "Odeslat rezervaci" }).first().click();
    await expect(page.getByRole("alert").filter({ hasText: "Tento pokus už byl použit s jiným obsahem" })).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Odeslat rezervaci" }).first()).toBeDisabled();
    expect(await prisma.booking.count({ where: { clientEmailSnapshot: email } })).toBe(1);
    expect(await prisma.bookingActionToken.count({ where: { booking: { clientEmailSnapshot: email } } })).toBe(4);
    expect(await prisma.emailLog.count({ where: { booking: { clientEmailSnapshot: email } } })).toBe(2);
    const calls = await getMatomoCalls(page);
    expect(calls.filter((call) => call[0] === "trackEvent" && call[2] === "Vytvořena")).toHaveLength(0);

    await page.getByRole("button", { name: "Po kontrole e-mailu pokračovat s novým požadavkem" }).click();
    await expect(page.getByText(/Tento pokus už byl použit s jiným obsahem/)).toHaveCount(0);
    await page.getByRole("button", { name: "Odeslat rezervaci" }).first().click();
    await expect(page.getByRole("heading", { name: "Rezervace přijata" })).toBeVisible();
    expect(await prisma.booking.count({ where: { clientEmailSnapshot: email } })).toBe(2);
    expect(await prisma.bookingActionToken.count({ where: { booking: { clientEmailSnapshot: email } } })).toBe(8);
    expect(await prisma.emailLog.count({ where: { booking: { clientEmailSnapshot: email } } })).toBe(4);
    // Potvrzení se může vykreslit dřív, než React spustí efekt s událostí Matomo.
    await expect.poll(async () => (await getMatomoCalls(page)).filter((call) =>
      call[0] === "trackEvent" && call[2] === "Vytvořena",
    )).toHaveLength(1);
  });

  test("desktop při hydrataci změří zobrazení doporučených termínů právě jednou", async ({ page }) => {
    const fixture = await createPublicBookingFixture();
    fixtures.push(fixture);
    await page.route("**/matomo.js", (route) => route.fulfill({ contentType: "application/javascript", body: "" }));
    await installMatomoSpy(page);
    await page.setViewportSize({ width: 1280, height: 900 });
    const hydrationErrors: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "error" && /hydration|did not match/i.test(message.text())) {
        hydrationErrors.push(message.text());
      }
    });
    page.on("pageerror", (error) => {
      if (/hydration|did not match/i.test(error.message)) hydrationErrors.push(error.message);
    });

    await page.goto(`/rezervace?service=${fixture.serviceSlug}`);
    const suggestedSection = page.getByRole("heading", { name: "Doporučené termíny" }).locator("xpath=ancestor::section[1]");
    await expect(suggestedSection.getByRole("button")).toHaveCount(6);
    await expect.poll(() => getMatomoCalls(page)).toContainEqual([
      "trackEvent", "Rezervace", "Doporučené termíny zobrazeny", fixture.serviceSlug,
    ]);
    await suggestedSection.getByRole("button").last().click();
    await expect.poll(() => getMatomoCalls(page)).toContainEqual([
      "trackEvent", "Rezervace", "Doporučený termín vybrán", expect.stringMatching(/\| pozice 6$/),
    ]);
    const impressions = (await getMatomoCalls(page)).filter((call) =>
      call[0] === "trackEvent" && call[2] === "Doporučené termíny zobrazeny",
    );
    expect(impressions).toEqual([["trackEvent", "Rezervace", "Doporučené termíny zobrazeny", fixture.serviceSlug]]);
    expect(hydrationErrors).toEqual([]);
  });

  test("Matomo rozlišuje klik na doporučenou kartu od stejného času z kalendáře", async ({ page }) => {
    const fixture = await createPublicBookingFixture();
    fixtures.push(fixture);
    await installMatomoSpy(page);

    await page.goto(`/rezervace?service=${fixture.serviceSlug}`);
    const suggestedSection = page.getByRole("heading", { name: "Doporučené termíny" }).locator("xpath=ancestor::section[1]");
    const suggestedButton = suggestedSection.getByRole("button").first();
    await expect(suggestedButton).toBeVisible();
    const suggestedLabel = await suggestedButton.getAttribute("aria-label");

    if (!suggestedLabel) {
      throw new Error("Doporučený termín nemá očekávaný přístupný popisek.");
    }

    await page.getByRole("button", { name: getCalendarDateButtonLabel(suggestedLabel) }).click();
    const calendarButton = page
      .getByRole("heading", { name: "Dostupné časy" })
      .locator("xpath=ancestor::div[@tabindex='-1']")
      .getByRole("button", { name: suggestedLabel })
      .first();
    await calendarButton.click();
    await expect(calendarButton).toHaveAttribute("aria-pressed", "true");

    await expect.poll(async () => {
      const calls = await getMatomoCalls(page);
      return calls.filter((call) => call[0] === "trackEvent" && call[2] === "Čas vybrán").length;
    }).toBe(1);
    let events = (await getMatomoCalls(page)).filter((call) => call[0] === "trackEvent");
    expect(events.filter((call) => call[2] === "Doporučený termín vybrán")).toHaveLength(0);

    await page.waitForTimeout(350);
    const currentSuggestedButton = suggestedSection
      .getByRole("button", { name: suggestedLabel })
      .first();
    await expect(currentSuggestedButton).toBeVisible();
    await expect(currentSuggestedButton).toBeEnabled();
    await currentSuggestedButton.dispatchEvent("click");
    await expect.poll(async () => {
      const calls = await getMatomoCalls(page);
      return calls.filter((call) => call[0] === "trackEvent" && call[2] === "Doporučený termín vybrán").length;
    }).toBe(1);
    events = (await getMatomoCalls(page)).filter((call) => call[0] === "trackEvent");
    expect(events.filter((call) => call[2] === "Čas vybrán")).toHaveLength(1);
    expect(events).toContainEqual([
      "trackEvent",
      "Rezervace",
      "Doporučený termín vybrán",
      expect.stringMatching(/\| pozice 1$/),
    ]);
  });

  test("mobilní skryté doporučení nelze měřit jako klik na doporučenou kartu", async ({ page }) => {
    const fixture = await createPublicBookingFixture();
    fixtures.push(fixture);
    await page.setViewportSize({ width: 390, height: 844 });
    await installMatomoSpy(page);

    await page.goto(`/rezervace?service=${fixture.serviceSlug}`);
    const suggestedSection = page.getByRole("heading", { name: "Doporučené termíny" }).locator("xpath=ancestor::section[1]");
    const suggestedButtons = suggestedSection.getByRole("button", { includeHidden: true });
    await expect(suggestedButtons).toHaveCount(6);
    await expect(suggestedButtons.nth(0)).toBeVisible();
    await expect(suggestedButtons.nth(1)).toBeVisible();
    await expect(suggestedButtons.nth(2)).toBeVisible();
    await expect(suggestedButtons.nth(3)).toBeVisible();
    await expect(suggestedButtons.nth(4)).toBeHidden();
    await expect(suggestedButtons.nth(5)).toBeHidden();
    const hiddenSuggestedLabel = await suggestedButtons.nth(4).getAttribute("aria-label");

    if (!hiddenSuggestedLabel) {
      throw new Error("Skrytý doporučený termín nemá očekávaný přístupný popisek.");
    }

    const hiddenSuggestedDateButton = await navigateCalendarToDate(page, hiddenSuggestedLabel);
    await hiddenSuggestedDateButton.click();
    const calendarTimeButton = page
      .getByRole("heading", { name: "Dostupné časy" })
      .locator("xpath=ancestor::div[@tabindex='-1']")
      .getByRole("button", { name: hiddenSuggestedLabel })
      .first();
    await expect(calendarTimeButton).toBeVisible();
    await expect(calendarTimeButton).toBeEnabled();
    await calendarTimeButton.click();
    await expect.poll(async () => {
      const calls = await getMatomoCalls(page);
      return calls.filter((call) => call[0] === "trackEvent" && call[2] === "Čas vybrán").length;
    }).toBe(1);
    const events = (await getMatomoCalls(page)).filter((call) => call[0] === "trackEvent");
    expect(events.filter((call) => call[2] === "Doporučený termín vybrán")).toHaveLength(0);
  });

  test("obnovení po konfliktu znovu ověří voucher před možností odeslat nový termín", async ({ browser }) => {
    // Dvě nezávislé relace zde záměrně provádějí několik serverových akcí
    // včetně předepsaného zpoždění pro reprodukci konfliktu.
    test.setTimeout(90_000);

    const fixture = await createPublicBookingFixture();
    const voucherFixture = await createPublicVoucherFixture();
    fixtures.push(fixture, voucherFixture);

    const firstContext = await browser.newContext();
    const secondContext = await browser.newContext();
    const firstPage = await firstContext.newPage();
    const secondPage = await secondContext.newPage();
    const bookingPath = `/rezervace?service=${fixture.serviceSlug}`;
    const primarySlotLabel = buildPublicSlotButtonLabel(new Date(fixture.slotLabels.primaryStartAt));

    const fillBookingContact = async (page: Page, suffix: string) => {
      await page.getByLabel("Jméno a příjmení").fill(`${fixture.clientName} ${suffix}`);
      await page.getByRole("textbox", { name: "E-mail" }).fill(`${fixture.runId}-${suffix}@example.test`);
      await page.getByRole("textbox", { name: "Telefon" }).fill("+420 777 000 000");
    };

    try {
      await firstPage.goto(bookingPath);
      await selectPublicSlotAndFocus(
        firstPage,
        primarySlotLabel,
        firstPage.getByLabel("Jméno a příjmení"),
      );
      await fillBookingContact(firstPage, "first");
      await firstPage.getByLabel("Kód voucheru").fill(voucherFixture.voucherCode ?? "");
      await expect(firstPage.getByText("Voucher je použitelný: Hodnotový poukaz.")).toBeVisible();

      await secondPage.goto(bookingPath);
      await selectPublicSlotAndFocus(
        secondPage,
        primarySlotLabel,
        secondPage.getByLabel("Jméno a příjmení"),
      );
      await fillBookingContact(secondPage, "second");
      await secondPage.getByRole("button", { name: "Odeslat rezervaci" }).first().click();
      await expect(secondPage.getByRole("heading", { name: "Rezervace přijata" })).toBeVisible();

      const actionRequestCounts = new Map<string, number>();
      const delayedActionId = { value: undefined as string | undefined };
      await firstPage.route("**/*", async (route) => {
        const actionId = route.request().headers()["next-action"];

        if (actionId) {
          actionRequestCounts.set(actionId, (actionRequestCounts.get(actionId) ?? 0) + 1);
          if (!delayedActionId.value || actionId === delayedActionId.value) {
            await new Promise((resolve) => setTimeout(resolve, 600));
          }
        }
        await route.continue();
      });

      const firstSubmit = firstPage.getByRole("button", { name: "Odeslat rezervaci" }).first();
      const firstSubmissionRequest = firstPage.waitForRequest((request) => Boolean(request.headers()["next-action"]));
      await firstSubmit.click();
      const bookingActionId = (await firstSubmissionRequest).headers()["next-action"];
      delayedActionId.value = bookingActionId;
      await expect(firstPage.getByText("Tento termín byl mezitím obsazen. Nabídku jsme aktualizovali, vyberte prosím jiný čas.")).toBeVisible();
      await expect(firstPage.getByRole("button", { name: primarySlotLabel })).toHaveCount(0);
      if (await firstSubmit.count() > 0) {
        await expect(firstSubmit).toBeDisabled();
      } else {
        await expect(firstSubmit).toHaveCount(0);
      }
      await expect(firstPage.getByText("Voucher je použitelný: Hodnotový poukaz.")).toBeVisible();

      const candidateSlots = firstPage.getByRole("button", { name: /^Vybrat termín / });
      const candidateCount = await candidateSlots.count();
      let selectedNewTerm = false;

      for (let index = 0; index < candidateCount; index += 1) {
        const candidate = candidateSlots.nth(index);
        if (await candidate.getAttribute("aria-label") === primarySlotLabel) {
          continue;
        }
        await clickUntilFocused(candidate, firstPage.getByLabel("Jméno a příjmení"));
        if (await firstSubmit.isEnabled()) {
          selectedNewTerm = true;
          break;
        }
      }

      expect(selectedNewTerm).toBe(true);
      const nonBookingActionCounts = new Map(
        [...actionRequestCounts].filter(([actionId]) => actionId !== bookingActionId),
      );
      await firstSubmit.click();
      await expect(firstPage.getByRole("heading", { name: "Rezervace přijata" })).toBeVisible();
      expect(actionRequestCounts.get(bookingActionId)).toBe(2);
      expect(
        [...actionRequestCounts].filter(([actionId]) => actionId !== bookingActionId),
      ).toEqual([...nonBookingActionCounts]);
    } finally {
      await firstContext.close();
      await secondContext.close();
    }
  });

  test("public booking availability respects cleanup block while keeping client-visible service end", async ({ page }) => {
    const runId = `e2e-cleanup-${Date.now().toString(36)}`;
    const fixture: E2eFixture = {
      runId,
      serviceName: "",
      serviceSlug: "",
      categoryName: "",
      clientName: "",
      clientEmail: "",
      slotLabels: {
        primaryDateKey: "",
        primaryTime: "",
        rescheduleDateKey: "",
        rescheduleTime: "",
        rescheduleConflictButtonLabel: "",
        rescheduleConflictSlotId: "",
        rescheduleSuccessButtonLabel: "",
        rescheduleSuccessSlotId: "",
        rescheduleSuccessStartAt: "",
        primaryStartAt: "",
        rescheduleStartAt: "",
      },
    };
    fixtures.push(fixture);

    const categoryName = `E2E cleanup category ${runId}`;
    const serviceName = `E2E cleanup service ${runId}`;
    const serviceSlug = slugify(serviceName);
    const serviceDurationMinutes = 60;
    const servicePriceFromCzk = 900;

    const category = await prisma.serviceCategory.create({
      data: {
        name: categoryName,
        slug: slugify(categoryName),
        publicName: categoryName,
        description: "Dočasná E2E kategorie pro cleanup scénář.",
        sortOrder: -10_000,
        pricingSortOrder: -10_000,
        isActive: true,
      },
    });

    const service = await prisma.service.create({
      data: {
        categoryId: category.id,
        name: serviceName,
        publicName: serviceName,
        slug: serviceSlug,
        shortDescription: "Dočasná E2E služba pro cleanup scénář.",
        publicIntro: "Dočasná E2E služba pro cleanup scénář.",
        description: "Dočasná E2E služba pro cleanup scénář.",
        seoDescription: "Dočasná E2E služba pro cleanup scénář.",
        durationMinutes: serviceDurationMinutes,
        cleanupMinutes: 10,
        priceFromCzk: servicePriceFromCzk,
        sortOrder: -10_000,
        isActive: true,
        isPubliclyBookable: true,
      },
    });

    fixture.serviceName = serviceName;
    fixture.serviceSlug = serviceSlug;
    fixture.categoryName = categoryName;

    const slotDurationMinutes = 4 * 60;
    const { startsAt: blockedBookingStart } = await findIsolatedE2eWindow(slotDurationMinutes);
    const blockedBookingEnd = addMinutes(blockedBookingStart, serviceDurationMinutes);
    const blockedUntil = addMinutes(blockedBookingEnd, 15);
    const releasedStart = blockedUntil;
    const releasedServiceEnd = addMinutes(releasedStart, serviceDurationMinutes);

    const slot = await prisma.availabilitySlot.create({
      data: {
        startsAt: blockedBookingStart,
        endsAt: addMinutes(blockedBookingStart, 4 * 60),
        capacity: 1,
        status: AvailabilitySlotStatus.PUBLISHED,
        serviceRestrictionMode: AvailabilitySlotServiceRestrictionMode.SELECTED,
        publishedAt: new Date(),
        publicNote: `E2E cleanup ${runId}`,
        allowedServices: {
          create: {
            serviceId: service.id,
          },
        },
      },
    });

    const client = await prisma.client.create({
      data: {
        fullName: `E2E Cleanup Client ${runId}`,
        email: `${runId}-cleanup-client@example.test`,
        phone: "+420777000003",
        lastBookedAt: blockedBookingStart,
      },
    });

    await prisma.booking.create({
      data: {
        clientId: client.id,
        slotId: slot.id,
        serviceId: service.id,
        source: BookingSource.WEB,
        status: BookingStatus.CONFIRMED,
        clientNameSnapshot: client.fullName,
        clientEmailSnapshot: client.email ?? `${runId}-cleanup-client@example.test`,
        clientPhoneSnapshot: client.phone,
        serviceNameSnapshot: service.name,
        serviceDurationMinutes,
        servicePriceFromCzk,
        cleanupMinutes: 10,
        cleanupBlockMinutes: 15,
        scheduledStartsAt: blockedBookingStart,
        scheduledEndsAt: blockedBookingEnd,
        blockedUntil,
        confirmedAt: new Date(),
        statusHistory: {
          create: {
            status: BookingStatus.CONFIRMED,
            actorType: BookingActorType.SYSTEM,
            note: "E2E cleanup block booking",
          },
        },
      },
    });

    await page.goto(`/rezervace?service=${serviceSlug}`);
    await expect(page.getByText(serviceName).first()).toBeVisible();

    const blockedStartButton = page
      .getByRole("button", { name: buildPublicSlotButtonLabel(blockedBookingEnd) });
    const blockedStartCount = await blockedStartButton.count();
    if (blockedStartCount > 0) {
      await expect(blockedStartButton.first()).toBeDisabled();
    }

    const releasedStartButton = page
      .getByRole("button", { name: buildPublicSlotButtonLabel(releasedStart) })
      .first();
    if (await releasedStartButton.count() === 0) {
      const releasedDateButton = await navigateCalendarToDate(
        page,
        buildPublicSlotButtonLabel(releasedStart),
      );
      await releasedDateButton.click();
    }
    await expect(releasedStartButton).toBeVisible();
    await expect(releasedStartButton).toBeEnabled();
    await clickUntilFocused(releasedStartButton, page.getByLabel("Jméno a příjmení"));

    await expect(page.getByText(`Konec ${formatPragueTime(releasedServiceEnd)}`)).toBeVisible();
    await expect(page.getByText(new RegExp(`${serviceDurationMinutes}\\s*min`)).first()).toBeVisible();
    await expect(page.getByText("Úklid po službě")).toHaveCount(0);
    await expect(page.getByText("Interně blokováno do")).toHaveCount(0);
  });

  test("public booking allows the last client-visible start in a slot even when cleanup overflows past slot end", async ({ page }) => {
    const runId = `e2e-cleanup-overflow-${Date.now().toString(36)}`;
    const fixture: E2eFixture = {
      runId,
      serviceName: "",
      serviceSlug: "",
      categoryName: "",
      clientName: "",
      clientEmail: "",
      slotLabels: {
        primaryDateKey: "",
        primaryTime: "",
        rescheduleDateKey: "",
        rescheduleTime: "",
        rescheduleConflictButtonLabel: "",
        rescheduleConflictSlotId: "",
        rescheduleSuccessButtonLabel: "",
        rescheduleSuccessSlotId: "",
        rescheduleSuccessStartAt: "",
        primaryStartAt: "",
        rescheduleStartAt: "",
      },
    };
    fixtures.push(fixture);

    const categoryName = `E2E cleanup overflow category ${runId}`;
    const serviceName = `E2E cleanup overflow service ${runId}`;
    const serviceSlug = slugify(serviceName);
    const serviceDurationMinutes = 60;
    const servicePriceFromCzk = 900;

    const category = await prisma.serviceCategory.create({
      data: {
        name: categoryName,
        slug: slugify(categoryName),
        publicName: categoryName,
        description: "Dočasná E2E kategorie pro cleanup overflow scénář.",
        sortOrder: -10_000,
        pricingSortOrder: -10_000,
        isActive: true,
      },
    });

    const service = await prisma.service.create({
      data: {
        categoryId: category.id,
        name: serviceName,
        publicName: serviceName,
        slug: serviceSlug,
        shortDescription: "Dočasná E2E služba pro cleanup overflow scénář.",
        publicIntro: "Dočasná E2E služba pro cleanup overflow scénář.",
        description: "Dočasná E2E služba pro cleanup overflow scénář.",
        seoDescription: "Dočasná E2E služba pro cleanup overflow scénář.",
        durationMinutes: serviceDurationMinutes,
        cleanupMinutes: 10,
        priceFromCzk: servicePriceFromCzk,
        sortOrder: -10_000,
        isActive: true,
        isPubliclyBookable: true,
      },
    });

    fixture.serviceName = serviceName;
    fixture.serviceSlug = serviceSlug;
    fixture.categoryName = categoryName;

    const slotDurationMinutes = 60;
    const { startsAt: slotStart } = await findIsolatedE2eWindow(slotDurationMinutes);
    const slotEnd = addMinutes(slotStart, slotDurationMinutes);

    await prisma.availabilitySlot.create({
      data: {
        startsAt: slotStart,
        endsAt: slotEnd,
        capacity: 1,
        status: AvailabilitySlotStatus.PUBLISHED,
        serviceRestrictionMode: AvailabilitySlotServiceRestrictionMode.SELECTED,
        publishedAt: new Date(),
        publicNote: `E2E cleanup overflow primary ${runId}`,
        allowedServices: {
          create: {
            serviceId: service.id,
          },
        },
      },
    });

    await page.goto(`/rezervace?service=${serviceSlug}`);
    await expect(page.getByText(serviceName).first()).toBeVisible();

    const slotStartButton = page
      .getByRole("button", { name: buildPublicSlotButtonLabel(slotStart) })
      .first();
    if (await slotStartButton.count() === 0) {
      const slotDateButton = await navigateCalendarToDate(
        page,
        buildPublicSlotButtonLabel(slotStart),
      );
      await slotDateButton.click();
    }
    await expect(slotStartButton).toBeVisible();
    await expect(slotStartButton).toBeEnabled();
    await clickUntilFocused(slotStartButton, page.getByLabel("Jméno a příjmení"));

    await expect(page.getByText(`Konec ${formatPragueTime(slotEnd)}`)).toBeVisible();
    await expect(page.getByText(new RegExp(`${serviceDurationMinutes}\\s*min`)).first()).toBeVisible();
    await expect(page.getByText("Úklid po službě")).toHaveCount(0);
    await expect(page.getByText("Interně blokováno do")).toHaveCount(0);
  });

  test("platný slug služby předvybere službu a zachová marketingové parametry", async ({ page }) => {
    const fixture = await createPublicBookingFixture();
    fixtures.push(fixture);

    const service = await prisma.service.findFirstOrThrow({
      where: {
        slug: fixture.serviceSlug,
      },
      select: {
        id: true,
      },
    });

    await page.goto(
      `/rezervace?service=${fixture.serviceSlug}&utm_source=instagram&utm_medium=social&mtm_campaign=jaro-2026`,
    );

    await expect(page.locator('input[name="serviceId"]')).toHaveValue(service.id);
    await expect(page.getByText(fixture.serviceName).first()).toBeVisible();

    const currentUrl = new URL(page.url());
    expect(currentUrl.searchParams.get("service")).toBe(fixture.serviceSlug);
    expect(currentUrl.searchParams.get("utm_source")).toBe("instagram");
    expect(currentUrl.searchParams.get("utm_medium")).toBe("social");
    expect(currentUrl.searchParams.get("mtm_campaign")).toBe("jaro-2026");
  });

  test("neznámý slug služby je bezpečně ignorován", async ({ page }) => {
    const fixture = await createPublicBookingFixture();
    fixtures.push(fixture);

    await page.goto("/rezervace?service=neznamy-slug");

    await expect(page.locator('input[name="serviceId"]')).toHaveValue("");
    await page.locator('button[aria-pressed]').filter({ hasText: fixture.categoryName }).first().click();
    await expect(page.getByText(fixture.serviceName).first()).toBeVisible();
  });

  test("neaktivní nebo neveřejný slug služby se nepředvybere", async ({ page }) => {
    const inactiveFixture = await createPublicBookingFixture();
    const fallbackFixture = await createPublicBookingFixture();
    fixtures.push(inactiveFixture, fallbackFixture);

    const targetService = await prisma.service.findFirstOrThrow({
      where: {
        slug: inactiveFixture.serviceSlug,
      },
      select: {
        id: true,
      },
    });

    await prisma.service.update({
      where: {
        id: targetService.id,
      },
      data: {
        isActive: false,
      },
    });

    await page.goto(`/rezervace?service=${inactiveFixture.serviceSlug}`);
    await expect(page.locator('input[name="serviceId"]')).toHaveValue("");
    await page.locator('button[aria-pressed]').filter({ hasText: fallbackFixture.categoryName }).first().click();
    await expect(page.getByText(fallbackFixture.serviceName).first()).toBeVisible();

    await prisma.service.update({
      where: {
        id: targetService.id,
      },
      data: {
        isActive: true,
        isPubliclyBookable: false,
      },
    });

    await page.goto(`/rezervace?service=${inactiveFixture.serviceSlug}`);
    await expect(page.locator('input[name="serviceId"]')).toHaveValue("");
    await page.locator('button[aria-pressed]').filter({ hasText: fallbackFixture.categoryName }).first().click();
    await expect(page.getByText(fallbackFixture.serviceName).first()).toBeVisible();
  });

  test("service detail links to booking with the service slug", async ({ page }) => {
    const fixture = await createPublicBookingFixture();
    fixtures.push(fixture);

    await page.goto(`/sluzby/${fixture.serviceSlug}`);

    await expect(page.getByRole("link", { name: "Rezervovat službu" })).toHaveAttribute(
      "href",
      `/rezervace?service=${fixture.serviceSlug}&source=service_detail`,
    );
  });

  test("service detail CTA opens booking with preselected service and immediate slot selection", async ({ page }) => {
    const fixture = await createPublicBookingFixture();
    fixtures.push(fixture);

    const service = await prisma.service.findFirstOrThrow({
      where: {
        slug: fixture.serviceSlug,
      },
      select: {
        id: true,
      },
    });

    await page.goto(`/sluzby/${fixture.serviceSlug}`);
    await page.getByRole("link", { name: "Rezervovat službu" }).click();

    await expect(page).toHaveURL(
      new RegExp(`/rezervace\\?service=${fixture.serviceSlug}&source=service_detail$`),
    );
    await expect(page.locator('input[name="serviceId"]')).toHaveValue(service.id);
    await expect(page.locator("main").getByText(fixture.serviceName).first()).toBeVisible();

    const firstSlotButton = page.getByRole("button", { name: /^Vybrat termín / }).first();
    await expect(firstSlotButton).toBeVisible();
    await clickUntilFocused(firstSlotButton, page.getByLabel("Jméno a příjmení"));
  });

  test("Matomo measures campaign entry, catalog detail and booking CTA without passive start", async ({ page }) => {
    const fixture = await createPublicBookingFixture();
    fixtures.push(fixture);
    const requests = await installMatomoRequestSpy(page);
    await page.goto("/sluzby?mtm_campaign=e2e_campaign&mtm_source=ig&mtm_medium=paid_social&mtm_content=e2e_creative&mtm_placement=story&mtm_cid=120000000000000001&mtm_adset=120000000000000002&mtm_ad=120000000000000003");
    await expect.poll(() => requests.some(({ params }) => !params.e_a && params.url?.includes("mtm_campaign=e2e_campaign") && params.url?.includes("mtm_source=ig") && params.url?.includes("mtm_medium=paid_social") && params.url?.includes("mtm_content=e2e_creative") && params.url?.includes("mtm_placement=story") && params.url?.includes("mtm_cid=120000000000000001") && params.url?.includes("mtm_adset=120000000000000002") && params.url?.includes("mtm_ad=120000000000000003"))).toBe(true);
    const card = page.locator("article").filter({ has: page.getByRole("heading", { name: fixture.serviceName, exact: true }) });
    await card.getByRole("link", { name: "Detail služby" }).click();
    await expect(page).toHaveURL(new RegExp("/sluzby/" + fixture.serviceSlug + "$"));
    await expect.poll(() => requests.filter(({ params }) => params.e_a === "Detail služby klik").map(({ params }) => params.e_n))
      .toEqual(["sluzby | karta | " + fixture.serviceSlug]);
    await page.getByRole("link", { name: "Rezervovat službu" }).click();
    await expect(page).toHaveURL(new RegExp("/rezervace\\?service=" + fixture.serviceSlug + "&source=service_detail$"));
    await expect.poll(() => requests.filter(({ params }) => params.e_a === "Rezervace klik").map(({ params }) => params.e_n))
      .toEqual(["service_detail | hero | " + fixture.serviceSlug]);
    await expect.poll(() => requests.filter(({ params }) => params.e_a === "Služba předvyplněna").map(({ params }) => params.e_n))
      .toEqual([fixture.serviceSlug]);
    expect(requests.some(({ params }) => params.e_a === "Rezervace zahájena" || params.e_a === "Služba vybrána")).toBe(false);
    await clickUntilFocused(page.getByRole("button", { name: /^Vybrat termín / }).first(), page.getByLabel("Jméno a příjmení"));
    await expect.poll(() => requests.filter(({ params }) => params.e_a === "Rezervace zahájena").map(({ params }) => params.e_n)).toEqual(["Detail služby"]);
    await expect.poll(() => requests.some(({ params }) => params.e_a === "Čas vybrán" && params.e_n?.includes(fixture.serviceSlug))).toBe(true);
    expect(requests.every(({ params }) => params._id === "e2e-visitor-id" && params.new_visit === undefined)).toBe(true);
  });

  test("service detail CTA drives the Meta Pixel funnel through booking success", async ({ page }) => {
    const fixture = await createPublicBookingFixture();
    fixtures.push(fixture);

    const matomoRequests = await installMatomoRequestSpy(page);
    const metaPixelRequests: string[] = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.hostname === "connect.facebook.net" || url.hostname === "www.facebook.com") {
        metaPixelRequests.push(url.hostname);
      }
    });
    await installMetaPixelSpy(page);

    await page.goto(`/sluzby/${fixture.serviceSlug}`);
    await expect(page.getByRole("heading", { name: fixture.serviceName })).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("data-meta-pixel-view-content", fixture.serviceSlug, {
      timeout: 30_000,
    });
    await expectMetaPixelEvent(page, "track:ViewContent");

    await page.getByRole("link", { name: "Rezervovat službu" }).click();
    await expect(page).toHaveURL(
      new RegExp(`/rezervace\\?service=${fixture.serviceSlug}&source=service_detail$`),
    );
    await expect.poll(() => matomoRequests
      .filter(({ params }) => params.e_a === "Rezervace klik")
      .map(({ params }) => params.e_n),
    ).toEqual([`service_detail | hero | ${fixture.serviceSlug}`]);
    await expectMetaPixelEvent(page, "trackCustom:BookingServiceSelected");
    await expect.poll(async () => getMetaPixelEventNames(page)).not.toContain("track:AddToCart");
    await expect.poll(async () => getMetaPixelEventNames(page)).not.toContain("track:InitiateCheckout");

    await clickUntilFocused(
      page.getByRole("button", { name: /^Vybrat termín / }).first(),
      page.getByLabel("Jméno a příjmení"),
    );
    await expectMetaPixelEvent(page, "track:InitiateCheckout");
    await expectMetaPixelEvent(page, "trackCustom:BookingDateSelected");
    await expectMetaPixelEvent(page, "trackCustom:BookingTimeSelected");
    await expectMetaPixelEvent(page, "trackCustom:BookingContactStarted");

    await page.getByLabel("Jméno a příjmení").fill(fixture.clientName);
    await page.getByRole("textbox", { name: "E-mail" }).fill(fixture.clientEmail);
    await page.getByRole("textbox", { name: "Telefon" }).fill("+420 777 000 000");
    await page.getByRole("button", { name: "Zobrazit souhrn" }).click();
    await page.getByRole("button", { name: "Odeslat rezervaci" }).first().click();

    await expect(page.getByRole("heading", { name: "Rezervace přijata" })).toBeVisible();
    await expectMetaPixelEvent(page, "track:Schedule");
    await expect.poll(async () => getMetaPixelEventNames(page)).toEqual([
      "track:ViewContent",
      "trackCustom:BookingServiceSelected",
      "trackCustom:BookingDateSelected",
      "trackCustom:BookingTimeSelected",
      "track:InitiateCheckout",
      "trackCustom:BookingContactStarted",
      "track:Schedule",
    ]);
    await expect.poll(async () => getMetaPixelEventNames(page)).not.toContain("track:AddToCart");
    await expect.poll(async () => getMetaPixelEventNames(page)).not.toContain("track:Lead");

    const calls = await page.evaluate(() => (
      (window as Window & { __metaPixelCalls?: unknown[][] }).__metaPixelCalls ?? []
    ));
    expect(JSON.stringify(calls)).not.toContain(fixture.clientName);
    expect(JSON.stringify(calls)).not.toContain(fixture.clientEmail);
    expect(JSON.stringify(calls)).not.toContain("777 000 000");
    expect(JSON.stringify(calls)).not.toMatch(/note|voucher|token/i);
    expect(metaPixelRequests).toEqual([]);
  });

  test("veřejný návštěvník bezpečně ověří kód voucheru", async ({ page }) => {
    const fixture = await createPublicVoucherFixture();
    fixtures.push(fixture);
    const externalMatomoRequests: string[] = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.hostname === "matomo.example.test") externalMatomoRequests.push(url.pathname);
    });
    const requests = await installMatomoRequestSpy(page);

    await page.goto(`/vouchery/overeni?code=${fixture.voucherCode}`);

    await expect(page.getByRole("heading", { name: "Ověření dárkového poukazu" })).toBeVisible();
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
    await expect(page.getByLabel("Kód voucheru")).toHaveValue(fixture.voucherCode ?? "");
    await expect(page.getByText("Voucher je platný")).toBeVisible();
    await expect(page.getByText("Hodnotový poukaz")).toBeVisible();
    await expect(page.getByText(/1\s*500\s*Kč/)).toBeVisible();
    await expect(page.getByText(fixture.voucherCode ?? "")).toBeVisible();
    await expect(page.getByText("secret.example.test")).toHaveCount(0);
    await expect(page.getByText("E2E tajná poznámka")).toHaveCount(0);

    await expect.poll(() => requests.length).toBe(4);
    expect(externalMatomoRequests).toEqual(Array(4).fill("/matomo.php"));
    const visitorId = new URLSearchParams(requests[0]?.body ?? "").get("_id");
    expect(visitorId).toMatch(/^[a-f0-9]{16}$/i);
    expect(requests.map(({ body }) => Object.fromEntries(new URLSearchParams(body).entries()))).toEqual([
      {
        idsite: "1",
        rec: "1",
        _id: visitorId,
        url: `${new URL(page.url()).origin}/vouchery/overeni`,
        action_name: "Ověření dárkového poukazu",
      },
      {
        idsite: "1",
        rec: "1",
        _id: visitorId,
        url: `${new URL(page.url()).origin}/vouchery/overeni`,
        ca: "1",
        e_c: "Voucher",
        e_a: "Otevření přes QR",
      },
      {
        idsite: "1",
        rec: "1",
        _id: visitorId,
        url: `${new URL(page.url()).origin}/vouchery/overeni`,
        ca: "1",
        e_c: "Voucher",
        e_a: "Ověření zahájeno",
        e_n: "Veřejná stránka",
      },
      {
        idsite: "1",
        rec: "1",
        _id: visitorId,
        url: `${new URL(page.url()).origin}/vouchery/overeni`,
        ca: "1",
        e_c: "Voucher",
        e_a: "Ověření úspěšné",
        e_n: "Veřejná stránka",
      },
    ]);
    expect(JSON.stringify(requests)).not.toContain(fixture.voucherCode);
    expect(JSON.stringify(requests)).not.toContain("secret.example.test");
    expect(JSON.stringify(requests)).not.toContain("E2E tajná poznámka");

    const firstVisitHits = requests.map((request) => new URLSearchParams(request.body));
    const firstVisitIds = firstVisitHits.map((params) => params.get("_id"));
    expect(firstVisitIds.every((id) => /^[a-f0-9]{16}$/i.test(id ?? ""))).toBe(true);
    expect(new Set(firstVisitIds).size).toBe(1);
    const simulatedMatomoVisits = new Map<string, URLSearchParams[]>();
    for (const params of firstVisitHits) {
      const visitKey = `${params.get("idsite")}:${params.get("_id")}`;
      simulatedMatomoVisits.set(visitKey, [...(simulatedMatomoVisits.get(visitKey) ?? []), params]);
    }
    expect(simulatedMatomoVisits.size).toBe(1);
    expect([...simulatedMatomoVisits.values()][0]?.map((params) => params.get("e_a") ?? "pageview")).toEqual([
      "pageview",
      "Otevření přes QR",
      "Ověření zahájeno",
      "Ověření úspěšné",
    ]);
    expect(firstVisitHits.map((params) => params.get("e_a") ?? "pageview")).toEqual([
      "pageview",
      "Otevření přes QR",
      "Ověření zahájeno",
      "Ověření úspěšné",
    ]);

    await page.getByRole("button", { name: "Ověřit", exact: true }).click();
    await expect.poll(() => requests.length).toBe(6);
    const allHits = requests.map((request) => new URLSearchParams(request.body));
    expect(allHits.filter((params) => params.get("e_a") === "Otevření přes QR")).toHaveLength(1);
    expect(new Set(allHits.map((params) => params.get("_id")).filter(Boolean)).size).toBe(1);
    expect(JSON.stringify(requests)).not.toContain(fixture.voucherCode);
    await page.getByRole("main").getByRole("link", { name: "Rezervovat termín", exact: true })
      .evaluate((link: HTMLAnchorElement) => window.location.assign(link.href));
    await expect(page).toHaveURL(/\/rezervace\?voucher=/);
    expect(await page.evaluate(() => document.referrer)).toBe("");
    expect(requests).toHaveLength(6);
    expect(externalMatomoRequests).toHaveLength(6);
  });

  test("klient zruší rezervaci přes token bez klientského pageview ani úniku tokenu do Matomo", async ({ page }) => {
    const fixture = await createManagedBookingFixture();
    fixtures.push(fixture);

    await installMatomoSpy(page);
    await page.route("**/matomo.js", async (route) => {
      await route.fulfill({
        contentType: "application/javascript",
        body: "// Matomo is stubbed for Playwright smoke coverage.",
      });
    });

    await page.goto(`/rezervace/storno/${fixture.cancelToken}`);
    await expect(page.getByRole("heading", { name: "Opravdu chcete zrušit rezervaci?" })).toBeVisible();

    const initialMatomoCalls = await getMatomoCalls(page);
    expect(initialMatomoCalls.some((call) => call[0] === "trackPageView")).toBe(false);
    expect(initialMatomoCalls.some((call) => call.some((value) => value.includes(fixture.cancelToken ?? "")))).toBe(false);

    await page.getByRole("button", { name: "Potvrdit storno" }).click();

    await expect(page.getByRole("heading", { name: new RegExp(`Hotovo, ${fixture.clientName}`) })).toBeVisible();

    const finalMatomoCalls = await getMatomoCalls(page);
    expect(finalMatomoCalls.some((call) => call[0] === "trackPageView")).toBe(false);
    expect(finalMatomoCalls.some((call) => call.some((value) => value.includes(fixture.cancelToken ?? "")))).toBe(false);

    const booking = await prisma.booking.findUniqueOrThrow({
      where: {
        id: fixture.bookingId,
      },
      include: {
        statusHistory: true,
      },
    });

    expect(booking.status).toBe(BookingStatus.CANCELLED);
    expect(booking.cancelledAt).toBeTruthy();
    expect(booking.statusHistory.some((item) => item.status === BookingStatus.CANCELLED)).toBe(true);
  });

  test("neplatné rezerv. tokeny nevracejí osobní údaje v HTML/RSC, platný provozní odkaz zachová read-only detail", async ({ page }) => {
    const fixture = await createManagedBookingFixture(BookingStatus.PENDING);
    fixtures.push(fixture);
    const approve = buildBookingActionToken();
    const reject = buildBookingActionToken();
    await prisma.bookingActionToken.createMany({
      data: [
        { bookingId: fixture.bookingId!, type: BookingActionTokenType.APPROVE, tokenHash: approve.tokenHash, expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000) },
        { bookingId: fixture.bookingId!, type: BookingActionTokenType.REJECT, tokenHash: reject.tokenHash, expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000) },
      ],
    });

    async function expectPrivateTokenResponse(path: string) {
      const response = await page.request.get(path);
      expect(response.status()).toBe(200);
      expect(response.headers()["cache-control"]).toContain("no-store");
      expect(response.headers()["referrer-policy"]).toBe("no-referrer");
      expect(response.headers()["x-robots-tag"]).toContain("noindex");
      const serializedResponse = await response.text();
      expect(serializedResponse).not.toContain(fixture.clientName);
      expect(serializedResponse).not.toContain(fixture.serviceName);
      expect(serializedResponse).not.toContain(fixture.bookingId);
    }

    await expectPrivateTokenResponse("/rezervace/sprava/synthetic-unknown-token");
    await expectPrivateTokenResponse("/rezervace/storno/synthetic-unknown-token");
    const manageHash = hashBookingActionToken(fixture.manageToken!);
    await prisma.bookingActionToken.update({ where: { tokenHash: manageHash }, data: { revokedAt: new Date() } });
    await expectPrivateTokenResponse(`/rezervace/sprava/${fixture.manageToken}`);

    const cancelHash = hashBookingActionToken(fixture.cancelToken!);
    await prisma.bookingActionToken.update({ where: { tokenHash: cancelHash }, data: { usedAt: new Date() } });
    await expectPrivateTokenResponse(`/rezervace/storno/${fixture.cancelToken}`);

    await expectPrivateTokenResponse(`/rezervace/akce/reject/${approve.rawToken}`);
    await prisma.bookingActionToken.update({ where: { tokenHash: approve.tokenHash }, data: { expiresAt: new Date(Date.now() - 60_000) } });
    await expectPrivateTokenResponse(`/rezervace/akce/approve/${approve.rawToken}`);
    await prisma.bookingActionToken.update({ where: { tokenHash: reject.tokenHash }, data: { usedAt: new Date() } });
    await expectPrivateTokenResponse(`/rezervace/akce/reject/${reject.rawToken}`);
    await prisma.bookingActionToken.update({ where: { tokenHash: reject.tokenHash }, data: { usedAt: null, revokedAt: new Date() } });
    await expectPrivateTokenResponse(`/rezervace/akce/reject/${reject.rawToken}`);

    const liveToken = buildBookingActionToken();
    await prisma.bookingActionToken.create({
      data: { bookingId: fixture.bookingId!, type: BookingActionTokenType.APPROVE, tokenHash: liveToken.tokenHash, expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000) },
    });
    const validResponse = await page.request.get(`/rezervace/akce/approve/${liveToken.rawToken}`);
    expect(validResponse.status()).toBe(200);
    const validSerializedResponse = await validResponse.text();
    expect(validSerializedResponse).toContain(fixture.clientName);
    expect(validSerializedResponse).toContain(fixture.serviceName);
  });

  test("klient přesune rezervaci pomocí veřejného tokenu", async ({ page }) => {
    test.setTimeout(60_000);

    const fixture = await createManagedBookingFixture();
    fixtures.push(fixture);

    await page.goto(`/rezervace/sprava/${fixture.manageToken}`);
    await expect(page.getByRole("heading", { name: "Změna termínu rezervace" })).toBeVisible();

    const managedBooking = await prisma.booking.findUniqueOrThrow({
      where: {
        id: fixture.bookingId,
      },
      select: {
        serviceId: true,
        serviceDurationMinutes: true,
        servicePriceFromCzk: true,
      },
    });

    const successHeading = page.getByRole("heading", { name: "Rezervace byla úspěšně přesunuta." });
    const confirmButton = page.getByRole("button", { name: "Potvrdit nový termín" });
    const conflictMessage = page
      .getByText(/(nový termín|vybraný (termín|slot)).*(koliduje|není k dispozici)/i)
      .first();
    const conflictingSelection = await selectAvailableSlot(page, confirmButton);
    const selectedSlotId = conflictingSelection.slotId;
    const selectedStartIso = conflictingSelection.startsAt;
    const selectedStart = new Date(selectedStartIso);
    const selectedEnd = new Date(selectedStart.getTime() + managedBooking.serviceDurationMinutes * 60 * 1000);

    const conflictClient = await prisma.client.create({
      data: {
        fullName: `E2E Runtime Kolize ${fixture.runId}`,
        email: `${fixture.runId}-runtime-conflict@example.test`,
        phone: "+420777000002",
        lastBookedAt: selectedStart,
      },
    });

    const runtimeConflictBooking = await prisma.booking.create({
      data: {
        clientId: conflictClient.id,
        slotId: selectedSlotId,
        serviceId: managedBooking.serviceId,
        source: BookingSource.WEB,
        status: BookingStatus.CONFIRMED,
        clientNameSnapshot: conflictClient.fullName,
        clientEmailSnapshot: conflictClient.email ?? `${fixture.runId}-runtime-conflict@example.test`,
        clientPhoneSnapshot: conflictClient.phone,
        serviceNameSnapshot: fixture.serviceName,
        serviceDurationMinutes: managedBooking.serviceDurationMinutes,
        servicePriceFromCzk: managedBooking.servicePriceFromCzk,
        scheduledStartsAt: selectedStart,
        scheduledEndsAt: selectedEnd,
        confirmedAt: new Date(),
        statusHistory: {
          create: {
            status: BookingStatus.CONFIRMED,
            actorType: BookingActorType.SYSTEM,
            note: "E2E runtime conflict booking",
          },
        },
      },
    });

    await confirmButton.click();
    await expect(conflictMessage).toBeVisible();
    await prisma.booking.update({
      where: {
        id: runtimeConflictBooking.id,
      },
      data: {
        status: BookingStatus.CANCELLED,
        cancelledAt: new Date(),
      },
    });

    const successSelection = await selectAvailableSlot(
      page,
      confirmButton,
      new Set([conflictingSelection.selectionKey]),
    );
    await expectSelectedRescheduleSlot(page, {
      slotId: successSelection.slotId,
      startsAt: successSelection.startsAt,
    });
    expect(successSelection.startsAt).not.toBe(selectedStartIso);
    expect(successSelection.selectionKey).not.toBe(conflictingSelection.selectionKey);
    await confirmButton.click();
    const attemptedSlotIds = new Set([selectedSlotId, successSelection.slotId]);
    try {
      await expect(successHeading).toBeVisible({ timeout: 30_000 });
    } catch {
      await submitRescheduleUntilSuccess(
        page,
        confirmButton,
        successHeading,
        conflictMessage,
        attemptedSlotIds,
      );
    }

    try {
      await expect(successHeading).toBeVisible({ timeout: 30_000 });
    } catch (error) {
      const formError = (await page.locator("text=Změnu termínu se teď nepodařilo uložit. Zkuste to prosím znovu.").count()) > 0
        ? "Změnu termínu se teď nepodařilo uložit. Zkuste to prosím znovu."
        : (await page.locator("text=Vyberte prosím nový termín a potvrďte změnu.").count()) > 0
          ? "Vyberte prosím nový termín a potvrďte změnu."
          : (await conflictMessage.count()) > 0
            ? await conflictMessage.first().innerText()
            : "Neznámý stav formuláře bez success headingu.";
      throw new Error(`Reschedule success heading se neukázal. Poslední stav formuláře: ${formError}`, {
        cause: error,
      });
    }

    const booking = await prisma.booking.findUniqueOrThrow({
      where: {
        id: fixture.bookingId,
      },
      include: {
        rescheduleLogs: true,
      },
    });

    expect(booking.rescheduleCount).toBe(1);
    expect(booking.rescheduledAt).toBeTruthy();
    expect(booking.rescheduleLogs.some((item) => item.changedByClient)).toBe(true);
  });

  test("owner otevře manuální rezervaci z detailu klienta a vytvoří rezervaci pro předvyplněného klienta", async ({ page }) => {
    const fixture = await createManagedBookingFixture();
    const admin = await createAdminFixture(fixture.runId, AdminRole.OWNER);
    fixtures.push(fixture);

    await loginAdmin(page, admin.email, admin.password);

    await page.goto(`/admin/klienti/${fixture.clientId!}`);
    const createBookingLink = page.getByRole("link", { name: "Vytvořit rezervaci" }).first();
    await expect(createBookingLink).toHaveAttribute(
      "href",
      `/admin/rezervace?create=1&clientId=${fixture.clientId!}`,
    );

    await createBookingLink.click();
    await expect(page).toHaveURL(
      new RegExp(`/admin/rezervace\\?create=1&clientId=${fixture.clientId!}`),
    );
    await expect(page.getByRole("heading", { name: "Nová rezervace" })).toBeVisible();
    await expect(page.getByText("Vybraná klientka")).toBeVisible();
    await expect(selectedClientCard(page).getByText(fixture.clientName)).toBeVisible();
    await expect(selectedClientCard(page).getByText(fixture.clientEmail)).toBeVisible();

    await page.getByLabel("Služba").selectOption({ label: fixture.serviceName });
    const createButton = page.getByRole("button", { name: "Vytvořit rezervaci" }).last();
    await selectSlotById(
      page,
      fixture.slotLabels.rescheduleConflictButtonLabel,
      fixture.slotLabels.rescheduleConflictSlotId,
      createButton,
    );
    await expect(page.locator('input[name="startsAt"]')).toHaveValue(fixture.slotLabels.rescheduleStartAt);
    await page.getByRole("button", { name: "Vytvořit rezervaci" }).last().click();
    await expect.poll(async () => prisma.booking.count({
      where: {
        clientId: fixture.clientId!,
        source: BookingSource.PHONE,
        scheduledStartsAt: new Date(fixture.slotLabels.rescheduleStartAt),
      },
    })).toBe(1);

    const booking = await prisma.booking.findFirstOrThrow({
      where: {
        clientId: fixture.clientId!,
        source: BookingSource.PHONE,
        scheduledStartsAt: new Date(fixture.slotLabels.rescheduleStartAt),
      },
    });

    expect(booking.status).toBe(BookingStatus.CONFIRMED);
    const bookingDrawer = page.getByRole("dialog", { name: "Nová rezervace" });
    await expect(bookingDrawer).toHaveCount(0);
    await expect(page).toHaveURL((url) => url.pathname === "/admin/rezervace" && !url.searchParams.has("create"));

    // Uložení musí ponechat tabulku i další akce ovladatelné, nejen zapsat rezervaci do DB.
    await page.getByRole("button", { name: "Přidat rezervaci", exact: true }).first().click();
    await expect(bookingDrawer).toBeVisible();
    await bookingDrawer.getByRole("button", { name: "Zavřít", exact: true }).click();
    await expect(bookingDrawer).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole("heading", { name: "Rezervace", exact: true })).toBeVisible();
  });

  test("salon sees manual booking action on client detail and gets the same prefilled flow", async ({ page }) => {
    const fixture = await createManagedBookingFixture();
    const admin = await createAdminFixture(fixture.runId, AdminRole.SALON);
    fixtures.push(fixture);

    await loginAdmin(page, admin.email, admin.password);

    await page.goto(`/admin/provoz/klienti/${fixture.clientId!}`);
    const createBookingLink = page.getByRole("link", { name: "Vytvořit rezervaci" }).first();
    await expect(createBookingLink).toHaveAttribute(
      "href",
      `/admin/provoz/rezervace?create=1&clientId=${fixture.clientId!}`,
    );

    await createBookingLink.click();
    await expect(page).toHaveURL(
      new RegExp(`/admin/provoz/rezervace\\?create=1&clientId=${fixture.clientId!}`),
    );
    await expect(page.getByRole("heading", { name: "Nová rezervace" })).toBeVisible();
    await expect(page.getByText("Vybraná klientka")).toBeVisible();
    await expect(selectedClientCard(page).getByText(fixture.clientName)).toBeVisible();
    await expect(page.locator('input[name="selectedClientId"]')).toHaveValue(fixture.clientId!);
  });

  test("manual booking drawer stays usable without or with invalid clientId prefill", async ({ page }) => {
    const fixture = await createManagedBookingFixture();
    const admin = await createAdminFixture(fixture.runId, AdminRole.OWNER);
    fixtures.push(fixture);

    await loginAdmin(page, admin.email, admin.password);

    await page.goto("/admin/rezervace");
    await expect(page.getByRole("heading", { name: "Nová rezervace" })).toHaveCount(0);
    const createBookingTrigger = page.getByRole("button", { name: "Přidat rezervaci" }).first();
    await createBookingTrigger.click();
    const bookingDrawer = page.getByRole("dialog", { name: "Nová rezervace" });
    await expect(bookingDrawer).toBeVisible();
    await expect(bookingDrawer.getByText("Vybraná klientka")).toHaveCount(0);
    await bookingDrawer.getByRole("button", { name: "Zrušit" }).click();
    await expect(bookingDrawer).toHaveCount(0);
    await expect(createBookingTrigger).toBeFocused();

    await page.goto("/admin/rezervace?create=1&clientId=missing-client");
    await expect(page.getByRole("heading", { name: "Nová rezervace" })).toBeVisible();
    await expect(page.getByText("Klientku se nepodařilo předvyplnit.")).toBeVisible();
    await expect(page.getByText("Vybraná klientka")).toHaveCount(0);
  });

  test("manual booking prefill warns when the selected client is inactive", async ({ page }) => {
    const fixture = await createManagedBookingFixture();
    const admin = await createAdminFixture(fixture.runId, AdminRole.OWNER);
    fixtures.push(fixture);

    await prisma.client.update({
      where: {
        id: fixture.clientId!,
      },
      data: {
        isActive: false,
      },
    });

    await loginAdmin(page, admin.email, admin.password);

    await page.goto(`/admin/rezervace?create=1&clientId=${fixture.clientId!}`);
    await expect(page.getByText("Klientka je neaktivní.")).toBeVisible();
    await expect(selectedClientCard(page).getByText(fixture.clientName)).toBeVisible();
  });

  test("manual booking keeps overlap validation active for prefilled clients", async ({ page }) => {
    const fixture = await createManagedBookingFixture();
    const admin = await createAdminFixture(fixture.runId, AdminRole.OWNER);
    fixtures.push(fixture);

    await loginAdmin(page, admin.email, admin.password);

    await page.goto(`/admin/rezervace?create=1&clientId=${fixture.clientId!}`);
    const bookingDrawer = page.getByRole("dialog", { name: "Nová rezervace" });
    await bookingDrawer.getByLabel("Služba").selectOption({ label: fixture.serviceName });
    await safeClick(page, bookingDrawer.getByRole("button", { name: "Ruční zadání" }));
    await expect(bookingDrawer.getByLabel("Datum")).toBeVisible();
    await bookingDrawer.getByLabel("Datum").fill(fixture.slotLabels.primaryDateKey);
    await bookingDrawer.getByLabel("Čas od").fill(fixture.slotLabels.primaryTime);
    await bookingDrawer.getByRole("button", { name: "Vytvořit rezervaci" }).click();

    await expect(
      page.getByText(
        /(koliduje|není (k dispozici|dostupný)|obsazen|rezervovaný|zasahuje do interně blokovaného času)/i,
      ).first(),
    ).toBeVisible();
  });

  test("guest cannot access admin manual booking flow", async ({ page }) => {
    await page.goto("/admin/rezervace?create=1&clientId=missing-client");
    await expect(page).toHaveURL(/\/admin\/prihlaseni/);
  });

  test("owner se přihlásí a potvrdí čekající rezervaci", async ({ page }) => {
    const fixture = await createManagedBookingFixture(BookingStatus.PENDING);
    const admin = await createAdminFixture(fixture.runId);
    fixtures.push(fixture);

    await loginAdmin(page, admin.email, admin.password);

    await page.goto(`/admin/rezervace/${fixture.bookingId}`);
    const bookingActions = page.locator("#booking-actions");
    await bookingActions.getByRole("button", { name: "Potvrdit rezervaci" }).first().click();
    await bookingActions.getByLabel("Volitelný důvod").fill("E2E potvrzení");
    await bookingActions.locator("button[type='submit']").click();

    await expect.poll(async () => prisma.booking.findUnique({
      where: {
        id: fixture.bookingId,
      },
      select: {
        status: true,
        confirmedAt: true,
      },
    })).toMatchObject({
      status: BookingStatus.CONFIRMED,
      confirmedAt: expect.any(Date),
    });

    await expect(
      page.getByText("Potvrzený termín · Po návštěvě zapiš úhradu a dokonči návštěvu."),
    ).toBeVisible({ timeout: 30_000 });

    const booking = await prisma.booking.findUniqueOrThrow({
      where: {
        id: fixture.bookingId,
      },
      include: {
        statusHistory: true,
      },
    });

    expect(booking.status).toBe(BookingStatus.CONFIRMED);
    expect(booking.confirmedAt).toBeTruthy();
    expect(booking.statusHistory).toEqual(expect.arrayContaining([
      expect.objectContaining({
        reason: "E2E potvrzení",
        status: BookingStatus.CONFIRMED,
      }),
    ]));
  });
});
