import {
  AvailabilitySlotServiceRestrictionMode,
  AvailabilitySlotStatus,
  BookingStatus,
  Prisma,
} from "@/generated/prisma/client";

import { env } from "@/config/env";
import { isMergedClientProfile } from "@/features/clients/lib/client-merge-marker";
import { formatBookingDateLabel } from "@/features/booking/lib/booking-format";
import { claimEmailLogForImmediateDelivery, deliverEmailLog } from "@/lib/email/delivery";
import { sendOwnerBookingPushover } from "@/lib/notifications/pushover";
import { prisma } from "@/lib/prisma";
import {
  getBookingPolicySettings,
  getEmailBrandingSettings,
  isBookingWithinWindow,
} from "@/lib/site-settings";

import { createNotificationEmailLogs } from "./notifications";
import { resolveBookingTimingSnapshot } from "../booking-cleanup";
import { canPreserveAutoLunchForBooking } from "../booking-auto-lunch-enforcement";
import {
  ACTIVE_BOOKING_STATUSES,
  EDITABLE_SLOT_CAPACITY,
  MAX_BOOKING_TRANSACTION_RETRIES,
  type BookingServiceRecord,
  type BookingSlotRecord,
  type ClientResolutionInput,
  type LockedSlotRow,
  type SharedCreateBookingInput,
  type SharedCreateBookingResult,
  CLIENT_PHONE_FORMAT_MESSAGE,
  PublicBookingError,
  publicBookingConflictMessages,
  isRetryablePrismaError,
  isValidClientPhoneInput,
  mapKnownPrismaError,
  normalizeClientEmail,
  normalizeClientPhone,
  normalizeWhitespace,
  publicBookingErrorCodes,
} from "./shared";
import {
  isInternallyBlockingSlotStatus,
  resolvePublishedSlotCoverage,
} from "../booking-slot-availability";
import { preparePublishedAvailabilityForManualOverride } from "../booking-slot-compaction";
import { enqueueBookingReminder24hForBooking } from "../booking-reminders";
import { planBookingSlotFragmentation } from "../booking-slot-fragmentation";

function waitForRetryBackoff(attempt: number) {
  const backoffMs = Math.min(25 * attempt, 100);
  return new Promise((resolve) => {
    setTimeout(resolve, backoffMs);
  });
}

async function resolveAutoLunchManualOverride(
  tx: Prisma.TransactionClient,
  requestedStartsAt: Date,
  requestedBlockedUntil: Date,
  allowManualOverride: boolean,
) {
  if (await canPreserveAutoLunchForBooking(tx, { requestedStartsAt, requestedBlockedUntil })) {
    return false;
  }

  if (!allowManualOverride) {
    throw new PublicBookingError(
      publicBookingErrorCodes.slotUnavailable,
      "Vybraný termín už není dostupný.",
      2,
    );
  }

  return true;
}

async function loadServiceForBooking(
  tx: Prisma.TransactionClient,
  serviceId: string,
): Promise<BookingServiceRecord> {
  const service = await tx.service.findFirst({
    where: {
      id: serviceId,
      isActive: true,
      isPubliclyBookable: true,
      category: {
        is: {
          isActive: true,
        },
      },
    },
    select: {
      id: true,
      name: true,
      durationMinutes: true,
      cleanupMinutes: true,
      priceFromCzk: true,
    },
  });

  if (!service) {
    throw new PublicBookingError(
      publicBookingErrorCodes.serviceUnavailable,
      "Vybraná služba už není dostupná. Vyberte prosím jinou.",
      1,
    );
  }

  return service;
}

async function lockRequestedSlot(
  tx: Prisma.TransactionClient,
  slotId: string,
): Promise<BookingSlotRecord | null> {
  const lockedSlotRows = await tx.$queryRaw<LockedSlotRow[]>(Prisma.sql`
    SELECT "id"
    FROM "AvailabilitySlot"
    WHERE "id" = ${slotId}
    FOR UPDATE
  `);

  if (lockedSlotRows.length === 0) {
    return null;
  }

  return tx.availabilitySlot.findUnique({
    where: {
      id: slotId,
    },
    select: {
      id: true,
      startsAt: true,
      endsAt: true,
      capacity: true,
      status: true,
      serviceRestrictionMode: true,
      publicNote: true,
      internalNote: true,
      publishedAt: true,
      cancelledAt: true,
      createdByUserId: true,
      allowedServices: {
        select: {
          serviceId: true,
        },
      },
    },
  });
}

async function lockAvailabilityCoverage(
  tx: Prisma.TransactionClient,
  slotId: string | undefined,
  requestedStartsAt: Date,
  requestedBlockedUntil: Date,
) {
  await tx.$queryRaw<LockedSlotRow[]>(Prisma.sql`
    SELECT "id"
    FROM "AvailabilitySlot"
    WHERE (
      ${slotId ?? null}::text IS NOT NULL
      AND "id" = ${slotId ?? null}
    )
    OR (
      "startsAt" < ${requestedBlockedUntil}
      AND "endsAt" > ${requestedStartsAt}
    )
    FOR UPDATE
  `);
}

async function resolveClientForBooking(
  tx: Prisma.TransactionClient,
  input: ClientResolutionInput,
  now: Date,
) {
  const normalizedFullName = normalizeWhitespace(input.fullName);
  const normalizedEmail = input.email ? normalizeClientEmail(input.email) : undefined;
  const normalizedPhone = normalizeClientPhone(input.phone);
  const normalizedClientProfileNote = input.clientProfileNote
    ? normalizeWhitespace(input.clientProfileNote)
    : undefined;

  if (input.selectedClientId) {
    await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT "id" FROM "Client" WHERE "id" = ${input.selectedClientId} FOR UPDATE
    `);
    const selectedClient = await tx.client.findUnique({
      where: {
        id: input.selectedClientId,
      },
      select: {
        id: true,
        isActive: true,
        internalNote: true,
        updatedAt: true,
      },
    });

    if (!selectedClient || isMergedClientProfile(selectedClient)) {
      throw new PublicBookingError(
        publicBookingErrorCodes.bookingConflict,
        "Vybraný profil už není dostupný. Obnovte prosím výběr klientky.",
        3,
      );
    }

    if (
      input.expectedUpdatedAt
      && selectedClient.updatedAt.getTime() !== new Date(input.expectedUpdatedAt).getTime()
    ) {
      throw new PublicBookingError(
        publicBookingErrorCodes.bookingConflict,
        "Profil klientky byl mezitím změněn. Obnovte jeho údaje a rezervaci odešlete znovu.",
        3,
      );
    }

    const updatedClient = await tx.client.update({
      where: {
        id: selectedClient.id,
      },
      data: {
        isActive: true,
        lastBookedAt: now,
      },
      select: {
        id: true,
      },
    });

    return {
      client: updatedClient,
      normalizedFullName,
      normalizedEmail: normalizedEmail ?? "",
      normalizedPhone,
    };
  }

  const emailMatch = normalizedEmail
    ? await tx.client.findUnique({
        where: {
          email: normalizedEmail,
        },
        select: {
          id: true,
          internalNote: true,
        },
      })
    : null;
  const phoneMatches = normalizedPhone
    ? await tx.client.findMany({
        where: {
          phone: normalizedPhone,
        },
        select: {
          id: true,
          internalNote: true,
        },
        take: 3,
      })
    : [];
  const phoneMatch = phoneMatches.length === 1 ? phoneMatches[0] : null;

  if (
    emailMatch &&
    phoneMatch &&
    emailMatch.id !== phoneMatch.id
  ) {
    throw new PublicBookingError(
      publicBookingErrorCodes.bookingConflict,
      "Telefon a e-mail odpovídají dvěma různým klientkám. Vyberte prosím existující profil ručně.",
      3,
    );
  }

  if (!emailMatch && phoneMatches.length > 1) {
    throw new PublicBookingError(
      publicBookingErrorCodes.bookingConflict,
      "Telefon odpovídá více klientkám. Vyberte prosím konkrétní profil ručně.",
      3,
    );
  }

  const matchedClient = emailMatch ?? phoneMatch;

  if (matchedClient) {
    await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT "id" FROM "Client" WHERE "id" = ${matchedClient.id} FOR UPDATE
    `);
    const updatedClient = await tx.client.update({
      where: {
        id: matchedClient.id,
      },
      data: {
        isActive: true,
        lastBookedAt: now,
      },
      select: {
        id: true,
      },
    });

    return {
      client: updatedClient,
      normalizedFullName,
      normalizedEmail: normalizedEmail ?? "",
      normalizedPhone,
    };
  }

  const createdClient = await tx.client.create({
    data: {
      fullName: normalizedFullName,
      email: normalizedEmail ?? null,
      phone: normalizedPhone,
      internalNote: normalizedClientProfileNote,
      isActive: true,
      lastBookedAt: now,
    },
    select: {
      id: true,
    },
  });

  return {
    client: createdClient,
    normalizedFullName,
    normalizedEmail: normalizedEmail ?? "",
    normalizedPhone,
  };
}

async function splitSlotForEditing(
  tx: Prisma.TransactionClient,
  slot: BookingSlotRecord,
  requestedStartsAt: Date,
  requestedEndsAt: Date,
) {
  const plan = planBookingSlotFragmentation(
    slot,
    requestedStartsAt,
    requestedEndsAt,
    EDITABLE_SLOT_CAPACITY,
  );

  if (!plan.shouldSplit) {
    return;
  }

  await tx.availabilitySlot.update({
    where: {
      id: slot.id,
    },
    data: {
      startsAt: requestedStartsAt,
      endsAt: requestedEndsAt,
    },
  });

  for (const fragment of plan.fragments) {
    await tx.availabilitySlot.create({
      data: {
        startsAt: fragment.startsAt,
        endsAt: fragment.endsAt,
        capacity: slot.capacity,
        status: slot.status,
        serviceRestrictionMode: slot.serviceRestrictionMode,
        publicNote: slot.publicNote,
        internalNote: slot.internalNote,
        publishedAt: slot.publishedAt,
        cancelledAt: slot.cancelledAt,
        createdByUserId: slot.createdByUserId,
        allowedServices: slot.allowedServices.length > 0
          ? {
              createMany: {
                data: slot.allowedServices.map((allowedService) => ({
                  serviceId: allowedService.serviceId,
                })),
              },
            }
          : undefined,
      },
    });
  }
}

async function splitCoverageSlotsForEditing(
  tx: Prisma.TransactionClient,
  coverageSlots: BookingSlotRecord[],
  requestedStartsAt: Date,
  requestedEndsAt: Date,
) {
  if (coverageSlots.length === 0) {
    return;
  }

  if (coverageSlots.length === 1) {
    await splitSlotForEditing(tx, coverageSlots[0], requestedStartsAt, requestedEndsAt);
    return;
  }

  const firstSlot = coverageSlots[0];
  const lastSlot = coverageSlots[coverageSlots.length - 1];

  if (firstSlot && requestedStartsAt.getTime() > firstSlot.startsAt.getTime()) {
    await splitSlotForEditing(tx, firstSlot, requestedStartsAt, firstSlot.endsAt);
  }

  if (lastSlot && requestedEndsAt.getTime() < lastSlot.endsAt.getTime()) {
    await splitSlotForEditing(tx, lastSlot, lastSlot.startsAt, requestedEndsAt);
  }
}

export async function createBookingWithEngine(
  input: SharedCreateBookingInput,
): Promise<SharedCreateBookingResult> {
  const normalizedClientNote = input.clientNote ? normalizeWhitespace(input.clientNote) : undefined;
  const normalizedInternalNote = input.internalNote ? normalizeWhitespace(input.internalNote) : undefined;
  const requestedStartsAt = new Date(input.startsAt);
  const isRequestedStartsAtValid = !Number.isNaN(requestedStartsAt.getTime());
  const [bookingPolicy, emailBranding] = await Promise.all([
    getBookingPolicySettings(),
    getEmailBrandingSettings(),
  ]);

  if (!isRequestedStartsAtValid) {
    throw new PublicBookingError(
      publicBookingErrorCodes.slotUnavailable,
      "Vybraný termín už není dostupný.",
      2,
    );
  }

  if (!isValidClientPhoneInput(input.client.phone)) {
    throw new PublicBookingError(
      publicBookingErrorCodes.bookingConflict,
      CLIENT_PHONE_FORMAT_MESSAGE,
      3,
    );
  }

  let transactionResult: SharedCreateBookingResult | undefined;
  for (let attempt = 1; attempt <= MAX_BOOKING_TRANSACTION_RETRIES; attempt += 1) {
    try {
      transactionResult = await prisma.$transaction(
        async (tx) => {
          const now = new Date();
          if (input.operationKeyHash && input.requestFingerprint) {
            const existingOperation = await tx.publicBookingOperation.findUnique({
              where: { operationKeyHash: input.operationKeyHash },
              select: { fingerprint: true },
            });
            if (existingOperation) {
              throw new PublicBookingError(
                existingOperation.fingerprint === input.requestFingerprint
                  ? publicBookingErrorCodes.idempotencyReplay
                  : publicBookingErrorCodes.idempotencyConflict,
                existingOperation.fingerprint === input.requestFingerprint
                  ? "Požadavek už byl přijat. Zkontrolujte potvrzovací e-mail; odkazy z bezpečnostních důvodů znovu nezobrazujeme."
                  : "Tento pokus už byl použit s jiným obsahem. Ověřte prosím e-mail nebo kontaktujte studio, než odešlete nový požadavek.",
                4,
              );
            }
          }
          const service = await loadServiceForBooking(tx, input.serviceId);
          const bookingTiming = resolveBookingTimingSnapshot({
            startsAt: requestedStartsAt,
            serviceDurationMinutes: service.durationMinutes,
            cleanupMinutes: service.cleanupMinutes,
          });
          const requestedEndsAt = bookingTiming.serviceEnd;
          const requestedBlockedUntil = bookingTiming.blockedUntil;

          const slot = input.slotId
            ? await lockRequestedSlot(tx, input.slotId)
            : null;

          // slotId is only a reference to the availability the client saw.
          // Lock the current interval too, so a regenerated or removed slot
          // can fall back only to a contiguous current published coverage.
          await lockAvailabilityCoverage(
            tx,
            input.slotId,
            requestedStartsAt,
            requestedBlockedUntil,
          );

          const overlappingSlots = await tx.availabilitySlot.findMany({
            where: {
              id: slot ? { not: slot.id } : undefined,
              startsAt: {
                lt: requestedBlockedUntil,
              },
              endsAt: {
                gt: requestedStartsAt,
              },
            },
            select: {
              id: true,
              startsAt: true,
              endsAt: true,
              capacity: true,
              status: true,
              serviceRestrictionMode: true,
              publicNote: true,
              internalNote: true,
              publishedAt: true,
              cancelledAt: true,
              createdByUserId: true,
              allowedServices: {
                select: {
                  serviceId: true,
                },
              },
            },
            orderBy: [{ startsAt: "asc" }],
          });

          // Archived and cancelled slots retain planner history but must not
          // prevent a new public booking. DRAFT slots represent an intentional
          // internal block (for example a manually created exception).
          const blockingSlots = overlappingSlots.filter((candidate) =>
            isInternallyBlockingSlotStatus(candidate.status),
          );

          if (blockingSlots.length > 0) {
            throw new PublicBookingError(
              publicBookingErrorCodes.bookingConflict,
              "Vybraný termín zasahuje do interně blokovaného času.",
              2,
            );
          }

          const publishedCoverage = resolvePublishedSlotCoverage(
            [slot, ...overlappingSlots].filter(
              (candidate): candidate is NonNullable<typeof candidate> => Boolean(candidate),
            ),
            service.id,
            requestedStartsAt,
            requestedEndsAt,
            slot?.id,
          );

          if (
            slot &&
            publishedCoverage === null &&
            requestedStartsAt >= slot.startsAt &&
            requestedStartsAt < slot.endsAt &&
            requestedEndsAt > slot.endsAt
          ) {
            throw new PublicBookingError(
              publicBookingErrorCodes.slotTooShort,
              "Vybraný termín už neodpovídá délce služby. Vyberte prosím jiný.",
              2,
            );
          }

          let resolvedSlot = publishedCoverage?.anchor ?? null;
          let resolvedCoverageSlots = publishedCoverage?.coverage ?? [];
          let manualOverride = false;
          let manualOverrideArchivedSlotIds: string[] = [];
          const isWithinPublicWindow = isBookingWithinWindow(
            requestedStartsAt,
            now,
            bookingPolicy.minAdvanceHours,
            bookingPolicy.maxAdvanceDays,
          );

          if (resolvedSlot) {
            const coveredUntil = resolvedCoverageSlots.length > 0
              ? resolvedCoverageSlots[resolvedCoverageSlots.length - 1]?.endsAt ?? resolvedSlot.endsAt
              : resolvedSlot.endsAt;

            if (requestedStartsAt < resolvedSlot.startsAt || requestedEndsAt > coveredUntil) {
              if (!input.allowManualOverride) {
                throw new PublicBookingError(
                  publicBookingErrorCodes.slotUnavailable,
                  "Vybraný termín už není dostupný.",
                  2,
                );
              }

              resolvedSlot = null;
              resolvedCoverageSlots = [];
              manualOverride = true;
            } else {
              const isPubliclyAvailable =
                resolvedCoverageSlots.length > 0 &&
                isWithinPublicWindow;

              if (!isPubliclyAvailable) {
                if (!input.allowManualOverride) {
                  throw new PublicBookingError(
                    publicBookingErrorCodes.slotUnavailable,
                    "Vybraný termín už není dostupný.",
                    2,
                  );
                }

                manualOverride = true;
              }
            }
          } else if (!input.allowManualOverride) {
            throw new PublicBookingError(
              publicBookingErrorCodes.slotUnavailable,
              "Vybraný termín už není dostupný.",
              2,
            );
          } else {
            manualOverride = true;
          }

          if (!resolvedSlot) {
            const manualOverridePreparation = await preparePublishedAvailabilityForManualOverride(
              tx,
              [slot, ...overlappingSlots].filter(
                (candidate): candidate is NonNullable<typeof candidate> => Boolean(candidate),
              ),
              requestedStartsAt,
              requestedBlockedUntil,
            );

            manualOverrideArchivedSlotIds = manualOverridePreparation.archivedSlotIds;

            if (manualOverridePreparation.protectedSlotIds.length > 0) {
              throw new PublicBookingError(
                publicBookingErrorCodes.bookingConflict,
                "Vybraný termín zasahuje do interně blokovaného času.",
                2,
              );
            }
          }

          const activeBookingCount = await tx.booking.count({
            where: {
              status: {
                in: [...ACTIVE_BOOKING_STATUSES],
              },
              scheduledStartsAt: {
                lt: requestedBlockedUntil,
              },
              OR: [
                {
                  blockedUntil: {
                    gt: requestedStartsAt,
                  },
                },
                {
                  blockedUntil: null,
                  scheduledEndsAt: {
                    gt: requestedStartsAt,
                  },
                },
              ],
            },
          });

          // PP Studio má jediný obslužný zdroj. DB migrace tento invariant vynucuje,
          // ale write path jej drží i při práci nad dosud nemigrovanými historickými daty.
          const allowedCapacity = 1;

          if (activeBookingCount >= allowedCapacity) {
            throw new PublicBookingError(
              publicBookingErrorCodes.slotUnavailable,
              publicBookingConflictMessages.activeReservation,
              2,
            );
          }

          if (!resolvedSlot) {
            resolvedSlot = await tx.availabilitySlot.create({
              data: {
                startsAt: requestedStartsAt,
                endsAt: requestedBlockedUntil,
                capacity: EDITABLE_SLOT_CAPACITY,
                status: AvailabilitySlotStatus.DRAFT,
                serviceRestrictionMode: AvailabilitySlotServiceRestrictionMode.ANY,
                internalNote: normalizedInternalNote
                  ? `Interní výjimka: ${normalizedInternalNote}`
                  : "Interní výjimka pro ručně vytvořenou rezervaci.",
                createdByUserId: input.actorUserId ?? null,
              },
              select: {
                id: true,
                startsAt: true,
                endsAt: true,
                capacity: true,
                status: true,
                serviceRestrictionMode: true,
                publicNote: true,
                internalNote: true,
                publishedAt: true,
                cancelledAt: true,
                createdByUserId: true,
                allowedServices: {
                  select: {
                    serviceId: true,
                  },
                },
              },
            });
          }

          const {
            client,
            normalizedFullName,
            normalizedEmail,
            normalizedPhone,
          } = await resolveClientForBooking(
            tx,
            input.client,
            now,
          );

          const existingClientBooking = await tx.booking.findFirst({
            where: {
              clientId: client.id,
              status: {
                in: [...ACTIVE_BOOKING_STATUSES],
              },
              scheduledStartsAt: requestedStartsAt,
              scheduledEndsAt: requestedEndsAt,
            },
            select: {
              id: true,
            },
          });

          if (existingClientBooking) {
            throw new PublicBookingError(
              publicBookingErrorCodes.slotAlreadyBookedByClient,
              "Tento konkrétní čas už má klientka v systému rezervovaný.",
              2,
            );
          }

          manualOverride ||= await resolveAutoLunchManualOverride(
            tx,
            requestedStartsAt,
            requestedBlockedUntil,
            input.allowManualOverride,
          );

          const booking = await tx.booking.create({
            data: {
              clientId: client.id,
              slotId: resolvedSlot.id,
              serviceId: service.id,
              source: input.source,
              acquisitionSource: input.acquisition?.source ?? null,
              acquisitionReferrerHost: input.acquisition?.referrerHost ?? null,
              acquisitionUtmSource: input.acquisition?.utmSource ?? null,
              acquisitionUtmMedium: input.acquisition?.utmMedium ?? null,
              acquisitionUtmCampaign: input.acquisition?.utmCampaign ?? null,
              isManual: input.isManual,
              manualOverride,
              status: input.status,
              clientNameSnapshot: normalizedFullName,
              clientEmailSnapshot: normalizedEmail,
              clientPhoneSnapshot: normalizedPhone,
              serviceNameSnapshot: service.name,
              serviceDurationMinutes: bookingTiming.serviceDurationMinutes,
              cleanupMinutes: bookingTiming.cleanupMinutes,
              cleanupBlockMinutes: bookingTiming.cleanupBlockMinutes,
              servicePriceFromCzk: service.priceFromCzk,
              scheduledStartsAt: requestedStartsAt,
              scheduledEndsAt: requestedEndsAt,
              blockedUntil: bookingTiming.blockedUntil,
              originalAvailabilityEndsAt: resolvedSlot.status === AvailabilitySlotStatus.PUBLISHED
                ? resolvedCoverageSlots.at(-1)?.endsAt ?? resolvedSlot.endsAt
                : null,
              clientNote: normalizedClientNote,
              internalNote: normalizedInternalNote,
              confirmedAt: input.status === BookingStatus.CONFIRMED ? now : null,
              createdByUserId: input.actorUserId ?? null,
              intendedVoucherId: input.intendedVoucher?.id ?? null,
              intendedVoucherCodeSnapshot: input.intendedVoucher?.code ?? null,
              intendedVoucherValidatedAt: input.intendedVoucher ? now : null,
            },
            select: {
              id: true,
              scheduledStartsAt: true,
              scheduledEndsAt: true,
            },
          });

          if (resolvedSlot.status === AvailabilitySlotStatus.PUBLISHED) {
            await splitCoverageSlotsForEditing(
              tx,
              resolvedCoverageSlots.length > 0 ? resolvedCoverageSlots : [resolvedSlot],
              requestedStartsAt,
              requestedEndsAt,
            );
          }

          await tx.bookingStatusHistory.create({
            data: {
              bookingId: booking.id,
              status: input.status,
              actorType: input.actorType,
              actorUserId: input.actorUserId ?? null,
              reason: input.historyReason,
              note: normalizedInternalNote ?? null,
              metadata: {
                ...(input.historyMetadata && typeof input.historyMetadata === "object"
                  ? input.historyMetadata
                  : {}),
                source: input.source,
                isManual: input.isManual,
                manualOverride,
                manualOverrideSlotId: resolvedSlot.id,
                manualOverrideArchivedSlotIds,
                acquisitionSource: input.acquisition?.source ?? null,
                acquisitionReferrerHost: input.acquisition?.referrerHost ?? null,
                acquisitionUtmSource: input.acquisition?.utmSource ?? null,
                acquisitionUtmMedium: input.acquisition?.utmMedium ?? null,
                acquisitionUtmCampaign: input.acquisition?.utmCampaign ?? null,
              },
            },
          });

          const notifications = await createNotificationEmailLogs(tx, {
            bookingId: booking.id,
            clientId: client.id,
            communicationGeneration: 1,
            clientName: normalizedFullName,
            clientEmail: normalizedEmail,
            clientPhone: normalizedPhone,
            clientNote: normalizedClientNote,
            serviceId: service.id,
            serviceName: service.name,
            scheduledStartsAt: booking.scheduledStartsAt,
            scheduledEndsAt: booking.scheduledEndsAt,
            now,
            status: input.status,
            sendClientEmail: input.sendClientEmail && normalizedEmail.length > 0,
            includeCalendarAttachment: input.includeCalendarAttachment,
            sendAdminNotification: input.sendAdminNotification,
            adminNotificationEmail: emailBranding.notificationAdminEmail,
            intendedVoucherCode: input.intendedVoucher?.code,
          });

          if (input.status === BookingStatus.CONFIRMED && normalizedEmail.length > 0) {
            await enqueueBookingReminder24hForBooking(tx, {
              id: booking.id,
              clientId: client.id,
              clientEmailSnapshot: normalizedEmail,
              communicationGeneration: 1,
              clientNameSnapshot: normalizedFullName,
              status: BookingStatus.CONFIRMED,
              serviceId: service.id,
              serviceNameSnapshot: service.name,
              scheduledStartsAt: booking.scheduledStartsAt,
              scheduledEndsAt: booking.scheduledEndsAt,
            }, now);
          }

          if (input.operationKeyHash && input.requestFingerprint) {
            await tx.publicBookingOperation.create({
              data: {
                operationKeyHash: input.operationKeyHash,
                fingerprint: input.requestFingerprint,
                bookingId: booking.id,
              },
            });
          }

          return {
            bookingId: booking.id,
            serviceName: service.name,
            scheduledStartsAt: booking.scheduledStartsAt.toISOString(),
            scheduledEndsAt: booking.scheduledEndsAt.toISOString(),
            scheduledAtLabel: formatBookingDateLabel(
              booking.scheduledStartsAt,
              booking.scheduledEndsAt,
            ),
            clientName: normalizedFullName,
            clientEmail: normalizedEmail,
            manageReservationUrl: notifications.manageReservationUrl,
            cancellationUrl: notifications.cancellationUrl,
            createdEmailLogIds: notifications.createdEmailLogIds,
            emailDeliveryStatus:
              (input.sendClientEmail && normalizedEmail.length > 0) || input.sendAdminNotification
                ? env.EMAIL_DELIVERY_MODE === "background"
                  ? "queued"
                  : "logged"
                : "skipped",
            status: input.status,
            manualOverride,
            intendedVoucherCode: input.intendedVoucher?.code,
            intendedVoucherType: input.intendedVoucher?.type,
          } satisfies SharedCreateBookingResult;
        },
        {
          isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        },
      );

      break;
    } catch (error) {
      if (error instanceof PublicBookingError) {
        throw error;
      }

      if (input.operationKeyHash && input.requestFingerprint
        && error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        const existingOperation = await prisma.publicBookingOperation.findUnique({
          where: { operationKeyHash: input.operationKeyHash },
          select: { fingerprint: true },
        });
        if (existingOperation) {
          const sameContent = existingOperation.fingerprint === input.requestFingerprint;
          throw new PublicBookingError(
            sameContent ? publicBookingErrorCodes.idempotencyReplay : publicBookingErrorCodes.idempotencyConflict,
            sameContent
              ? "Požadavek už byl přijat. Zkontrolujte potvrzovací e-mail; odkazy z bezpečnostních důvodů znovu nezobrazujeme."
              : "Tento pokus už byl použit s jiným obsahem. Ověřte prosím e-mail nebo kontaktujte studio, než odešlete nový požadavek.",
            4,
          );
        }
      }

      if (isRetryablePrismaError(error) && attempt < MAX_BOOKING_TRANSACTION_RETRIES) {
        await waitForRetryBackoff(attempt);
        continue;
      }

      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        const mappedError = mapKnownPrismaError(error);

        if (mappedError) {
          throw mappedError;
        }
      }

      throw error;
    }
  }

  if (!transactionResult) {
    throw new PublicBookingError(
      publicBookingErrorCodes.temporaryFailure,
      "Rezervaci se teď nepodařilo dokončit kvůli souběžné změně. Zkuste to prosím znovu za chvíli.",
      4,
    );
  }

  if (input.isManual && input.sendClientEmail && input.deliverEmailImmediately && transactionResult.createdEmailLogIds.length > 0) {
    transactionResult.immediateEmailDeliveryStatus = "unknown";
    try {
      for (const emailLogId of transactionResult.createdEmailLogIds) {
        const processingToken = await claimEmailLogForImmediateDelivery(emailLogId);
        if (processingToken) {
          const delivery = await deliverEmailLog(emailLogId, processingToken);
          if (delivery.status === "sent") transactionResult.immediateEmailDeliveryStatus = "sent";
        }
      }
    } catch (error) {
      console.error("Immediate booking email delivery failed after commit", {
        bookingId: transactionResult.bookingId,
        errorName: error instanceof Error ? error.name : "UnknownError",
      });
    }
  }

  try {
    await sendOwnerBookingPushover({
      type: input.status === BookingStatus.CONFIRMED
        ? "BOOKING_CONFIRMED"
        : input.isManual ? "BOOKING_PENDING" : "NEW_BOOKING",
      bookingId: transactionResult.bookingId,
      sourceLabel: input.isManual ? input.source : "Web",
    });
  } catch (error) {
    console.error("Booking notification failed after commit", {
      bookingId: transactionResult.bookingId,
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
  }

  return transactionResult;
}
