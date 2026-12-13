import {
  autoLunchOperationSchema,
  claimAutoLunchOperation,
  getCurrentPlannerDbUser,
} from "@/features/admin/lib/admin-auto-lunch";
import { isSameOriginAdminRequest } from "@/lib/http/request-origin";
import { prisma } from "@/lib/prisma";

export async function POST(request: Request) {
  if (!isSameOriginAdminRequest(request)) return new Response(null, { status: 403 });
  if (request.headers.get("content-type") !== "application/json") {
    return new Response(null, { status: 415 });
  }

  const parsed = autoLunchOperationSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return new Response(null, { status: 400 });

  const actor = await getCurrentPlannerDbUser(parsed.data.area);
  if (!actor) return new Response(null, { status: 403 });

  await claimAutoLunchOperation(prisma, { ...parsed.data, actor }, "Zrušeno při obnově");
  return new Response(null, { status: 204 });
}
