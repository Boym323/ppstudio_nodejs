import { z } from "zod";

export const adminCatalogAreaSchema = z.enum(["owner", "salon"]);
export const adminCatalogReturnToSchema = z.string().trim().min(1).max(400).optional();
export const adminCatalogSortOrderSchema = z.coerce
  .number({ error: "Pořadí zadejte jako celé číslo." })
  .int("Pořadí musí být celé číslo.")
  .min(0, "Pořadí nesmí být záporné.")
  .max(9999, "Pořadí je příliš vysoké.");
