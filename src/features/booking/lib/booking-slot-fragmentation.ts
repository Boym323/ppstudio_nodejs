export type BookingSlotFragment = {
  startsAt: Date;
  endsAt: Date;
};

type FragmentableBookingSlot = {
  startsAt: Date;
  endsAt: Date;
  capacity: number;
};

export function planBookingSlotFragmentation(
  slot: FragmentableBookingSlot,
  requestedStartsAt: Date,
  requestedEndsAt: Date,
  editableCapacity: number,
) {
  const shouldSplit = slot.capacity === editableCapacity
    && (requestedStartsAt.getTime() > slot.startsAt.getTime()
      || requestedEndsAt.getTime() < slot.endsAt.getTime());

  if (!shouldSplit) {
    return { shouldSplit, fragments: [] as BookingSlotFragment[] };
  }

  const before = requestedStartsAt.getTime() > slot.startsAt.getTime()
    ? { startsAt: slot.startsAt, endsAt: requestedStartsAt }
    : null;
  const after = requestedEndsAt.getTime() < slot.endsAt.getTime()
    ? { startsAt: requestedEndsAt, endsAt: slot.endsAt }
    : null;

  return {
    shouldSplit,
    fragments: [before, after].filter(
      (fragment): fragment is BookingSlotFragment => fragment !== null,
    ),
  };
}
