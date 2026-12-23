import { sendOwnerSystemErrorPushover } from "@/lib/notifications/pushover-core";
import { claimPushoverNotificationCooldown } from "@/lib/notifications/pushover-cooldown";

const LOG_SINK_FAILURE_COOLDOWN_MS = 60 * 60 * 1000;
const lastLogSinkAlertAt = new Map<string, number>();

export async function alertLogSinkFailure(event: "ADMIN_LOGIN" | "ADMIN_INVITE_ACTIVATION" | "LOG_MONITOR") {
  const now = Date.now();
  let shouldSend = false;

  try {
    shouldSend = await claimPushoverNotificationCooldown({
      eventType: "LOG_SINK_FAILURE",
      sourceKey: event,
      cooldownMs: LOG_SINK_FAILURE_COOLDOWN_MS,
      now: new Date(now),
    });
  } catch {
    // The audit DB may be unavailable too. Keep a local best-effort fallback
    // so the failure alert can still reach Pushover during a database outage.
    const lastSentAt = lastLogSinkAlertAt.get(event) ?? 0;
    if (now - lastSentAt < LOG_SINK_FAILURE_COOLDOWN_MS) return;
    lastLogSinkAlertAt.set(event, now);
    shouldSend = true;
  }

  if (!shouldSend) return;

  await sendOwnerSystemErrorPushover({
    title: event === "LOG_MONITOR" ? "PP Studio – kontrola logů selhala" : "PP Studio – bezpečnostní audit selhal",
    message: event === "LOG_MONITOR"
      ? "Denní kontrolu velikosti auditních tabulek se nepodařilo dokončit. Automatické mazání logů není spuštěno."
      : `Nepodařilo se uložit bezpečnostní událost: ${event}. Úspěšné přihlášení ani aktivace účtu nebyly povoleny bez auditu.`,
    context: { contextId: `log-sink-${event}`, event },
  });
}
