export function selectPublicBookingRateLimitNotificationSource({
  ipRateLimitAllowed,
  ipAddress,
  emailAddress,
}: {
  ipRateLimitAllowed: boolean;
  ipAddress?: string;
  emailAddress?: string;
}) {
  const limitedByIp = !ipRateLimitAllowed;

  return {
    sourceKey: limitedByIp ? ipAddress : emailAddress,
    sourceKind: limitedByIp ? ("ip" as const) : ("email" as const),
  };
}
