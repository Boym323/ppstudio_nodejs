import "server-only";

import { BookingActorType } from "@/generated/prisma/browser";

import { prisma } from "@/lib/prisma";

export async function voidBookingPaymentWithAudit(input: {
  bookingId: string;
  paymentId: string;
  expectedUpdatedAt: Date;
  voidedByUserId: string;
  voidReason: string;
  voidedAt?: Date;
}, database: typeof prisma = prisma): Promise<
  | { status: "not-found" | "already-voided" | "conflict" }
  | { status: "voided"; bookingId: string }
> {
  const voidedAt = input.voidedAt ?? new Date();

  return database.$transaction(async (tx) => {
    const payment = await tx.bookingPayment.findUnique({
      where: { id: input.paymentId },
      select: {
        id: true,
        bookingId: true,
        amountCzk: true,
        method: true,
        paidAt: true,
        note: true,
        createdByUserId: true,
        status: true,
        updatedAt: true,
        booking: {
          select: {
            status: true,
          },
        },
      },
    });

    if (!payment || payment.bookingId !== input.bookingId) {
      return { status: "not-found" as const };
    }

    if (payment.status === "VOIDED") {
      return { status: "already-voided" as const };
    }

    if (payment.updatedAt.getTime() !== input.expectedUpdatedAt.getTime()) {
      return { status: "conflict" as const };
    }

    const updatedAt = new Date(Math.max(Date.now(), payment.updatedAt.getTime() + 1));

    const voidUpdate = await tx.bookingPayment.updateMany({
      where: { id: payment.id, status: "ACTIVE", updatedAt: input.expectedUpdatedAt },
      data: {
        status: "VOIDED",
        voidedAt,
        voidedByUserId: input.voidedByUserId,
        voidReason: input.voidReason,
        updatedAt,
      },
    });
    if (voidUpdate.count !== 1) {
      const current = await tx.bookingPayment.findUnique({
        where: { id: payment.id },
        select: { status: true },
      });
      return { status: current?.status === "VOIDED" ? "already-voided" as const : "conflict" as const };
    }

    await tx.bookingStatusHistory.create({
      data: {
        bookingId: payment.bookingId,
        status: payment.booking.status,
        actorType: BookingActorType.USER,
        actorUserId: input.voidedByUserId,
        reason: "Platba stornována",
        metadata: {
          source: "admin-booking-payment-void-v1",
          bookingId: payment.bookingId,
          paymentId: payment.id,
          originalAmountCzk: payment.amountCzk,
          originalMethod: payment.method,
          originalPaidAt: payment.paidAt.toISOString(),
          originalNote: payment.note,
          originalCreatedByUserId: payment.createdByUserId,
          voidedByUserId: input.voidedByUserId,
          voidedAt: voidedAt.toISOString(),
          voidReason: input.voidReason,
        },
      },
    });

    return { status: "voided" as const, bookingId: payment.bookingId };
  });
}
