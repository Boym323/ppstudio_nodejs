import type { TimeSlotOption } from "@/features/booking/lib/booking-time-slots";
import { cn } from "@/lib/utils";

function formatAdminBookingDate(value: string) {
  return new Intl.DateTimeFormat("cs-CZ", {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "Europe/Prague",
  }).format(new Date(value));
}

function formatAdminBookingTime(value: string) {
  return new Intl.DateTimeFormat("cs-CZ", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/Prague",
  }).format(new Date(value));
}

function formatAdminBookingTimeRange(startsAt: string, endsAt: string) {
  return `${formatAdminBookingTime(startsAt)} – ${formatAdminBookingTime(endsAt)}`;
}

export function groupAdminBookingTimeOptions(options: TimeSlotOption[]) {
  const grouped = new Map<string, TimeSlotOption[]>();

  for (const option of options) {
    const key = option.startsAt.slice(0, 10);
    const current = grouped.get(key) ?? [];
    current.push(option);
    grouped.set(key, current);
  }

  return Array.from(grouped.entries()).sort((left, right) => left[0].localeCompare(right[0]));
}

export function AdminBookingSlotChoices({
  groups,
  slotId,
  startsAt,
  onSlotIdChange,
  onStartsAtChange,
}: {
  groups: Array<[string, TimeSlotOption[]]>;
  slotId: string;
  startsAt: string;
  onSlotIdChange: (value: string) => void;
  onStartsAtChange: (value: string) => void;
}) {
  return groups.map(([dateKey, options]) => (
    <div key={dateKey} className="rounded-[1rem] border border-white/8 bg-black/14 p-3.5">
      <p className="text-sm font-medium text-white">
        {formatAdminBookingDate(options[0]?.startsAt ?? dateKey)}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        {options.map((option) => {
          const isSelected = slotId === option.slotId && startsAt === option.startsAt;

          return (
            <button
              key={option.key}
              type="button"
              aria-label={`Vybrat čas ${formatAdminBookingTimeRange(option.startsAt, option.endsAt)} dne ${formatAdminBookingDate(option.startsAt)}`}
              onClick={() => {
                onSlotIdChange(option.slotId);
                onStartsAtChange(option.startsAt);
              }}
              className={cn(
                "rounded-full border px-3 py-2 text-sm transition",
                isSelected
                  ? "border-[var(--color-accent)]/45 bg-[var(--color-accent)]/12 text-white"
                  : "border-white/10 bg-white/[0.03] text-white/72 hover:border-white/18 hover:bg-white/[0.05]",
              )}
            >
              {formatAdminBookingTime(option.startsAt)}
            </button>
          );
        })}
      </div>
    </div>
  ));
}

export function AdminBookingDateTimeFields({
  date,
  onDateChange,
  time,
  onTimeChange,
  errorDate,
  errorTime,
}: {
  date: string;
  onDateChange: (value: string) => void;
  time: string;
  onTimeChange: (value: string) => void;
  errorDate?: string;
  errorTime?: string;
}) {
  return (
    <>
      <label className="block">
        <span className="text-sm font-medium text-white">Datum</span>
        <input
          type="date"
          value={date}
          onChange={(event) => onDateChange(event.target.value)}
          className={cn(
            "mt-2 w-full rounded-[1rem] border border-white/8 bg-black/20 px-3.5 py-3 text-sm text-white outline-none transition focus:border-[var(--color-accent)]/55",
            errorDate ? "border-red-300/40" : "",
          )}
        />
        {errorDate ? <p className="mt-2 text-sm text-red-300">{errorDate}</p> : null}
      </label>

      <label className="block">
        <span className="text-sm font-medium text-white">Čas od</span>
        <input
          type="time"
          step={1800}
          value={time}
          onChange={(event) => onTimeChange(event.target.value)}
          className={cn(
            "mt-2 w-full rounded-[1rem] border border-white/8 bg-black/20 px-3.5 py-3 text-sm text-white outline-none transition focus:border-[var(--color-accent)]/55",
            errorTime ? "border-red-300/40" : "",
          )}
        />
        {errorTime ? <p className="mt-2 text-sm text-red-300">{errorTime}</p> : null}
      </label>
    </>
  );
}
