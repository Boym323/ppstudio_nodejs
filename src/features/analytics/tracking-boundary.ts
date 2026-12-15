"use client";

type SearchParamsLike = {
  forEach(callback: (value: string, key: string) => void): void;
};

const sensitivePath = /^\/(?:admin(?:\/|$)|vouchery\/overeni(?:\/|$)|rezervace\/(?:sprava|storno|akce)(?:\/|$))/i;
const sensitiveQueryKey = /^(?:code|voucher|token|email|e-mail|mail|phone|telefon|tel|name|jmeno|client|note|poznam)/i;

/** Třetí strany se nesmí inicializovat nad stránkou nebo URL s citlivým workflow. */
export function isSafeAnalyticsContext(pathname: string, searchParams?: SearchParamsLike | null) {
  if (sensitivePath.test(pathname)) return false;

  let hasSensitiveQuery = false;
  searchParams?.forEach((_value, key) => {
    if (sensitiveQueryKey.test(key)) hasSensitiveQuery = true;
  });
  return !hasSensitiveQuery;
}
