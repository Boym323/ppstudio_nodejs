BEGIN;

CREATE TABLE "PublicBookingOperation" (
    "operationKeyHash" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "bookingId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PublicBookingOperation_pkey" PRIMARY KEY ("operationKeyHash")
);

CREATE UNIQUE INDEX "PublicBookingOperation_bookingId_key" ON "PublicBookingOperation"("bookingId");
CREATE INDEX "PublicBookingOperation_createdAt_idx" ON "PublicBookingOperation"("createdAt");

ALTER TABLE "PublicBookingOperation"
ADD CONSTRAINT "PublicBookingOperation_bookingId_fkey"
FOREIGN KEY ("bookingId") REFERENCES "Booking"("id") ON DELETE CASCADE ON UPDATE CASCADE;

COMMIT;
