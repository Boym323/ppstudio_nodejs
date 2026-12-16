BEGIN;

-- Additive safeguards only. Fail closed if historical rows violate a new
-- invariant; do not rewrite financial or voucher history automatically.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "BookingPayment" WHERE "amountCzk" <= 0) THEN
    RAISE EXCEPTION 'Cannot add BookingPayment positive amount constraint: historical invalid rows exist';
  END IF;
  IF EXISTS (
    SELECT 1 FROM "Voucher"
    WHERE ("type" = 'VALUE' AND ("originalValueCzk" IS NULL OR "originalValueCzk" <= 0 OR "remainingValueCzk" IS NULL OR "remainingValueCzk" < 0 OR "remainingValueCzk" > "originalValueCzk"))
       OR ("type" = 'SERVICE' AND "remainingValueCzk" IS NOT NULL)
  ) THEN
    RAISE EXCEPTION 'Cannot add Voucher value consistency constraint: historical invalid rows exist';
  END IF;
  IF EXISTS (SELECT 1 FROM "VoucherRedemption" WHERE "amountCzk" IS NOT NULL AND "amountCzk" <= 0) THEN
    RAISE EXCEPTION 'Cannot add VoucherRedemption positive amount constraint: historical invalid rows exist';
  END IF;
  IF EXISTS (
    SELECT "bookingId" FROM "VoucherRedemption"
    WHERE "bookingId" IS NOT NULL GROUP BY "bookingId" HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Cannot add VoucherRedemption booking uniqueness constraint: historical duplicate bookings exist';
  END IF;
END $$;

ALTER TABLE "BookingPayment"
  ADD COLUMN "createRequestFingerprint" TEXT,
  ADD CONSTRAINT "BookingPayment_amountCzk_positive_check" CHECK ("amountCzk" > 0);

ALTER TABLE "Voucher"
  ADD CONSTRAINT "Voucher_value_balance_check" CHECK (
    ("type" = 'VALUE' AND "originalValueCzk" IS NOT NULL AND "originalValueCzk" > 0 AND "remainingValueCzk" IS NOT NULL AND "remainingValueCzk" >= 0 AND "remainingValueCzk" <= "originalValueCzk")
    OR ("type" = 'SERVICE' AND "remainingValueCzk" IS NULL)
  );

ALTER TABLE "VoucherRedemption"
  ADD CONSTRAINT "VoucherRedemption_amountCzk_positive_check" CHECK ("amountCzk" IS NULL OR "amountCzk" > 0);

CREATE UNIQUE INDEX "VoucherRedemption_bookingId_not_null_key"
  ON "VoucherRedemption"("bookingId") WHERE "bookingId" IS NOT NULL;

COMMIT;
