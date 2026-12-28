"use client";

import { AvailabilitySlotServiceRestrictionMode } from "@/generated/prisma/browser";
import Link from "next/link";
import { useActionState, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject } from "react";

import { createPublicBookingAction } from "@/features/booking/actions/create-public-booking";
import { refreshPublicBookingCatalogAction } from "@/features/booking/actions/refresh-public-booking-catalog";
import { validatePublicBookingVoucherAction } from "@/features/booking/actions/validate-public-booking-voucher";
import { initialPublicBookingActionState } from "@/features/booking/actions/public-booking-action-state";
import { createIdempotencyKey } from "@/lib/idempotency-key";
import { trackBookingEvent, trackBookingVoucherVerification } from "@/features/analytics/matomo";
import {
  trackMetaPixelCustomEvent,
  trackMetaPixelStandardEvent,
} from "@/features/analytics/meta-pixel";
import {
  buildSlotTimeOptions,
  filterTimeOptionsForAutoLunch,
  getAutoLunchBoundaryStartCandidates,
  groupSlotsByDayPeriod,
  type TimeSlotOption,
} from "@/features/booking/lib/booking-time-slots";
import { selectSuggestedSlots } from "@/features/booking/lib/booking-schedule-optimization";

import { BookingConfirmationPanel } from "./booking-confirmation-panel";
import { StickyCTA } from "./sticky-cta";
import { clearBookingDraft, readBookingDraft, restoreBookingDraftCatalog, saveBookingDraft, shouldKeepBookingSubmissionPending } from "./booking-flow/booking-draft";
import { BookingContactStep } from "./booking-flow/contact-step";
import { shouldTrackContactFieldInput } from "./booking-flow/contact-analytics";
import {
  bookingEntrySourceLabels,
  formatBookingMatomoSlotName,
  formatAvailableTimesMatomoName,
  getAvailableTimesSetKey,
  shouldTrackAvailableTimesSelection,
  formatUnavailableServiceMatomoName,
  formatSuggestedSlotSelectionMatomoName,
  formatSuggestedSlotsDisplayedMatomoName,
  getSuggestedSlotPosition,
  getSuggestedSlotsDisplayKey,
  getVisibleSuggestedSlots,
  shouldTrackUnavailableService,
  isBookingTermConflictErrorCode,
  shouldTrackBookingDateSelection,
  shouldTrackSuggestedSlotsDisplay,
  shouldTrackBookingTimeSelection,
  trackBookingDayPartEvent,
} from "./booking-flow/booking-analytics";
import {
  canApplyAvailabilityRefresh,
  getAvailabilityRefreshKey,
  getServiceDateSelection,
  isPublicBookingAvailabilityError,
} from "./booking-flow/availability-refresh";
import {
  resolveVoucherRevalidation,
  type VoucherApplicationState,
} from "./booking-flow/voucher-revalidation";
import {
  buildContactFieldErrors,
  EMPTY_TIME_SLOTS,
  findInitialSelectedService,
  getBookingStickyOffset,
  getCategoryKey,
  getCalendarCells,
  getSlotDateKey,
  getSlotDurationMinutes,
  getSlotHour,
  matchesDayPart,
  shouldClearSelectedTimeForDate,
  type BookingDayPart,
  formatSlotDate,
  formatSlotTime,
  shouldTrackPrefilledServiceSelectionEvent,
  stepLabels,
} from "./booking-flow/helpers";
import { BookingProgressPanel } from "./booking-flow/progress-panel";
import { BookingServiceStep } from "./booking-flow/service-step";
import { BookingSummarySidebar } from "./booking-flow/summary-sidebar";
import { BookingTermStep } from "./booking-flow/term-step";
import { observeTimeAvailabilityVisibility } from "./booking-flow/time-availability-visibility";
import type {
  BookingFlowProps,
  ContactAnalyticsField,
  ContactFieldKey,
  ServiceCategory,
} from "./booking-flow/types";

type SlotSelectionSource = "suggested" | "calendar";

const MOBILE_SUGGESTED_SLOTS_LIMIT = 4;
const DESKTOP_SUGGESTED_SLOTS_LIMIT = 6;

export function BookingFlow({
  catalog,
  initialSelectedServiceSlug,
  initialVoucherCode,
  bookingEntrySource,
  salonProfile,
}: BookingFlowProps) {
  const [actionState, formAction, isSubmitting] = useActionState(
    createPublicBookingAction,
    initialPublicBookingActionState,
  );
  const [dismissedResponse, setDismissedResponse] = useState<typeof actionState | null>(null);
  const serverState = actionState === dismissedResponse ? initialPublicBookingActionState : actionState;
  const [currentCatalog, setCurrentCatalog] = useState(catalog);
  const [isRefreshingCatalog, setIsRefreshingCatalog] = useState(false);
  const [catalogRefreshError, setCatalogRefreshError] = useState("");
  const [catalogRefreshRetry, setCatalogRefreshRetry] = useState(0);
  const initialSelectedService = findInitialSelectedService(
    currentCatalog.services,
    initialSelectedServiceSlug,
  );
  const initialSelectedServiceId = initialSelectedService?.id;
  const initialCategoryKey = getCategoryKey(
    initialSelectedService?.categoryName ?? currentCatalog.services[0]?.categoryName ?? "",
  );
  const [selectedCategoryKey, setSelectedCategoryKey] = useState(initialCategoryKey);
  const [selectedServiceId, setSelectedServiceId] = useState(initialSelectedService?.id ?? "");
  const [selectedTimeOptionKey, setSelectedTimeOptionKey] = useState("");
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [clientNote, setClientNote] = useState("");
  const [hasContactInput, setHasContactInput] = useState(false);
  const [voucherCode, setVoucherCode] = useState(initialVoucherCode ?? "");
  const [appliedVoucherCode, setAppliedVoucherCode] = useState("");
  const [voucherApplication, setVoucherApplication] = useState<VoucherApplicationState>({ status: "idle" });
  const [voucherValidationVersion, setVoucherValidationVersion] = useState(0);
  const [currentStep, setCurrentStep] = useState(initialSelectedService ? 2 : 1);
  const [isServiceCatalogOpen, setIsServiceCatalogOpen] = useState(!initialSelectedService);
  const [selectedDateKey, setSelectedDateKey] = useState("");
  const [selectedDayPart, setSelectedDayPart] = useState<BookingDayPart>("anytime");
  const [observedDateSelection, setObservedDateSelection] = useState<{ date: string; serviceId: string } | null>(null);
  const [visibleMonthKey, setVisibleMonthKey] = useState("");
  const [isServiceStepHighlighted, setIsServiceStepHighlighted] = useState(false);
  const [isTermStepHighlighted, setIsTermStepHighlighted] = useState(false);
  const [isContactStepHighlighted, setIsContactStepHighlighted] = useState(false);
  const [visibleSuggestedSlotsLimit, setVisibleSuggestedSlotsLimit] = useState(0);
  const [touchedFields, setTouchedFields] = useState<Record<ContactFieldKey, boolean>>({
    fullName: false,
    email: false,
    phone: false,
  });
  const serviceStepSectionRef = useRef<HTMLDivElement | null>(null);
  const serviceStepHighlightTimeoutRef = useRef<number | null>(null);
  const termStepSectionRef = useRef<HTMLDivElement | null>(null);
  const dayPartFilterRef = useRef<HTMLFieldSetElement | null>(null);
  const dayPartFilterSeenRef = useRef(false);
  const submittedDayPartRef = useRef<BookingDayPart | null>(null);
  const availableTimesSectionRef = useRef<HTMLDivElement | null>(null);
  const timeOptionsRef = useRef<HTMLDivElement | null>(null);
  const trackedDateSelectionRef = useRef<typeof observedDateSelection>(null);
  const termStepHighlightTimeoutRef = useRef<number | null>(null);
  const contactStepSectionRef = useRef<HTMLDivElement | null>(null);
  const firstContactInputRef = useRef<HTMLInputElement | null>(null);
  const contactStepHighlightTimeoutRef = useRef<number | null>(null);
  const submissionAlertRef = useRef<HTMLDivElement>(null);
  const contactStepFocusTimeoutRef = useRef<number | null>(null);
  const confirmedBookingIdsRef = useRef<Set<string>>(new Set());
  const bookingStartedTrackedRef = useRef(false);
  const lastManuallySelectedServiceRef = useRef<string | null>(null);
  const bookingReviewedTrackedRef = useRef(false);
  const successViewportResetRef = useRef(false);
  const metaContactStartedTrackedRef = useRef(false);
  const contactDisplayedTrackedRef = useRef(false);
  const contactStartedTrackedRef = useRef(false);
  const contactFilledTrackedRef = useRef(false);
  const trackedContactInputFieldsRef = useRef<Set<ContactAnalyticsField>>(new Set());
  const prefilledServiceTrackedRef = useRef(false);
  const initiateCheckoutTrackedRef = useRef(false);
  const lastFailedBookingKeyRef = useRef<string | null>(null);
  const lastTrackedDateKeyRef = useRef<string | null>(null);
  const availabilityVisibilityContextRef = useRef("");
  const lastTrackedAvailableTimesKeyRef = useRef<string | null>(null);
  const lastTrackedTimeOptionKeyRef = useRef<string | null>(null);
  const lastSuggestedSelectionRef = useRef<string | null>(null);
  const lastTrackedSuggestedSlotsDisplayKeyRef = useRef<string | null>(null);
  const lastUnavailableServiceIdRef = useRef<string | null>(null);
  const observedUnavailableServiceIdRef = useRef(selectedServiceId);
  const catalogRefreshRequestRef = useRef(0);
  const voucherValidationRequestRef = useRef(0);
  const lastVoucherValidationServiceIdRef = useRef(selectedServiceId);
  const lastRefreshedConflictRef = useRef("");
  const formRevisionRef = useRef(0);
  const [isRestoringDraft, setIsRestoringDraft] = useState(true);
  const [draftMessage, setDraftMessage] = useState("");
  const [operationKey, setOperationKey] = useState("");
  const [earlierSubmissionPending, setEarlierSubmissionPending] = useState(false);
  const [restoredRequestBlocked, setRestoredRequestBlocked] = useState(false);
  const requiresNewRequest = restoredRequestBlocked || serverState.status === "replayed"
    || serverState.errorCode === "IDEMPOTENCY_CONFLICT";
  // Validace nového pokusu nemůže vyloučit přijetí dřívějšího požadavku.
  const submissionPending = earlierSubmissionPending || isSubmitting
    || shouldKeepBookingSubmissionPending(serverState.status !== "idle", serverState.status, serverState.errorCode);
  const draftEntryRef = useRef({ catalog, initialSelectedServiceSlug });

  useEffect(() => {
    let cancelRestore: (() => void) | undefined;
    const timer = window.setTimeout(() => {
      const draft = readBookingDraft();
      if (!draft) {
        setOperationKey(createIdempotencyKey());
        setIsRestoringDraft(false);
        return;
      }

      cancelRestore = restoreBookingDraftCatalog(refreshPublicBookingCatalogAction, (result) => {
        const freshCatalog = result?.catalog ?? draftEntryRef.current.catalog;
        const availabilityVerified = result !== null;

        const explicitSlug = draftEntryRef.current.initialSelectedServiceSlug;
        const hasNewServicePrefill = explicitSlug && explicitSlug !== draft.entryServiceSlug;
        const service = freshCatalog.services.find((item) => hasNewServicePrefill
          ? item.slug === explicitSlug
          : item.id === draft.serviceId);
        setCurrentCatalog(freshCatalog);
        setOperationKey(draft.operationKey);
        setEarlierSubmissionPending(draft.submissionPending);
        setRestoredRequestBlocked(draft.requiresNewRequest === true);
        setFullName(draft.fullName);
        setEmail(draft.email);
        setPhone(draft.phone);
        setSelectedServiceId(service?.id ?? "");
        setSelectedCategoryKey(getCategoryKey(service?.categoryName ?? freshCatalog.services[0]?.categoryName ?? ""));
        // Platnost klíče se dále vyhodnotí přes aktuální availableTimeOptions,
        // včetně obsazenosti, délky služby, úklidu a pravidel obědové pauzy.
        setSelectedTimeOptionKey(availabilityVerified && service?.id === draft.serviceId ? draft.timeOptionKey : "");
        setCurrentStep(service ? 2 : 1);
        setIsServiceCatalogOpen(!service);
        setDraftMessage(draft.requiresNewRequest ? "" : draft.submissionPending
          ? "Výsledek předchozího odeslání se nepodařilo ověřit. Zkontrolujte potvrzovací e-mail a před odesláním jiného termínu ověřte, zda rezervace už nebyla přijata."
          : availabilityVerified
          ? "Rozpracované údaje jsme obnovili. Zkontrolujte prosím službu a termín; pokud už není dostupný, vyberte jiný. Poznámku je potřeba doplnit znovu."
          : "Kontaktní údaje jsme obnovili, dostupnost původního termínu se ale nepodařilo ověřit. Vyberte prosím termín znovu. Poznámku je potřeba doplnit znovu.");
        setIsRestoringDraft(false);
      });
    }, 0);
    return () => {
      cancelRestore?.();
      window.clearTimeout(timer);
    };
  }, []);

  const markFormChanged = () => {
    formRevisionRef.current += 1;
  };

  const trackSelectedServiceMetaEvent = (service?: {
    categoryName: string;
    name: string;
    slug: string;
    durationMinutes: number;
    priceFromCzk: number | null;
  }) => {
    if (!service) {
      return;
    }

    trackMetaPixelCustomEvent("BookingServiceSelected", {
      content_type: "service",
      content_ids: [service.slug],
      content_name: service.name,
      content_category: service.categoryName,
      duration_minutes: service.durationMinutes,
    });
  };

  const trackSelectedDateMetaEvent = (dateKey: string) => {
    if (!shouldTrackBookingDateSelection(lastTrackedDateKeyRef.current, dateKey)) return;

    lastTrackedDateKeyRef.current = dateKey;
    trackBookingEvent("Datum vybráno", dateKey);
    const bookingDate = new Date(`${dateKey}T12:00:00Z`);
    const bookingWeekday = new Intl.DateTimeFormat("cs-CZ", {
      weekday: "long",
      timeZone: "Europe/Prague",
    }).format(bookingDate);

    trackMetaPixelCustomEvent("BookingDateSelected", {
      booking_month: dateKey.slice(0, 7),
      booking_weekday: bookingWeekday,
    });
  };

  const trackSelectedTimeMetaEvent = (slotOption: TimeSlotOption) => {
    const hour = getSlotHour(slotOption.startsAt);
    const timeBucket = hour !== null && hour < 12
      ? "morning"
      : hour !== null && hour < 17
        ? "afternoon"
        : "evening";

    trackMetaPixelCustomEvent("BookingTimeSelected", {
      time_bucket: timeBucket,
      duration_minutes: selectedService?.durationMinutes,
    });
  };

  const focusSection = (
    sectionElement: HTMLDivElement | null,
    setHighlighted: (value: boolean) => void,
    timeoutRef: MutableRefObject<number | null>,
    durationMs: number,
  ) => {
    if (!sectionElement) {
      return;
    }

    if (timeoutRef.current !== null) {
      window.clearTimeout(timeoutRef.current);
    }

    setHighlighted(true);
    timeoutRef.current = window.setTimeout(() => {
      setHighlighted(false);
      timeoutRef.current = null;
    }, durationMs);

    window.requestAnimationFrame(() => {
      const rect = sectionElement.getBoundingClientRect();
      const topSafeArea = getBookingStickyOffset();
      const bottomSafeArea = 64;
      const isComfortablyVisible =
        rect.top >= topSafeArea && rect.bottom <= window.innerHeight - bottomSafeArea;

      if (isComfortablyVisible) {
        return;
      }

      const targetTop = window.scrollY + rect.top - topSafeArea;

      window.scrollTo({
        top: Math.max(0, targetTop),
        behavior: "smooth",
      });
    });
  };

  const focusServiceStepSection = () => {
    focusSection(
      serviceStepSectionRef.current,
      setIsServiceStepHighlighted,
      serviceStepHighlightTimeoutRef,
      750,
    );
  };

  const focusTermStepSection = () => {
    focusSection(
      termStepSectionRef.current,
      setIsTermStepHighlighted,
      termStepHighlightTimeoutRef,
      750,
    );
  };

  const focusAvailableTimesSection = () => {
    const sectionElement = availableTimesSectionRef.current;

    if (!sectionElement) {
      return;
    }

    window.requestAnimationFrame(() => {
      const rect = sectionElement.getBoundingClientRect();
      const topSafeArea = getBookingStickyOffset();
      const bottomSafeArea = 64;
      const isComfortablyVisible =
        rect.top >= topSafeArea && rect.bottom <= window.innerHeight - bottomSafeArea;

      sectionElement.focus({ preventScroll: true });

      if (isComfortablyVisible) {
        return;
      }

      const targetTop = window.scrollY + rect.top - topSafeArea;

      window.scrollTo({
        top: Math.max(0, targetTop),
        behavior: "smooth",
      });
    });
  };

  const focusContactStepSection = () => {
    const sectionElement = contactStepSectionRef.current;
    const firstInputElement = firstContactInputRef.current;

    if (!sectionElement || !firstInputElement) {
      return;
    }

    if (contactStepHighlightTimeoutRef.current !== null) {
      window.clearTimeout(contactStepHighlightTimeoutRef.current);
    }

    if (contactStepFocusTimeoutRef.current !== null) {
      window.clearTimeout(contactStepFocusTimeoutRef.current);
    }

    setIsContactStepHighlighted(true);
    contactStepHighlightTimeoutRef.current = window.setTimeout(() => {
      setIsContactStepHighlighted(false);
      contactStepHighlightTimeoutRef.current = null;
    }, 900);

    window.requestAnimationFrame(() => {
      const rect = sectionElement.getBoundingClientRect();
      const topSafeArea = getBookingStickyOffset();
      const bottomSafeArea = 64;
      const isComfortablyVisible =
        rect.top >= topSafeArea && rect.bottom <= window.innerHeight - bottomSafeArea;

      const focusFirstInput = () => {
        if (!submissionAlertRef.current) firstInputElement.focus({ preventScroll: true });
      };

      if (isComfortablyVisible) {
        focusFirstInput();
        return;
      }

      const targetTop = window.scrollY + rect.top - topSafeArea;

      window.scrollTo({
        top: Math.max(0, targetTop),
        behavior: "smooth",
      });

      contactStepFocusTimeoutRef.current = window.setTimeout(() => {
        focusFirstInput();
        contactStepFocusTimeoutRef.current = null;
      }, 280);
    });
  };

  useEffect(() => {
    return () => {
      if (serviceStepHighlightTimeoutRef.current !== null) {
        window.clearTimeout(serviceStepHighlightTimeoutRef.current);
        serviceStepHighlightTimeoutRef.current = null;
      }
      if (termStepHighlightTimeoutRef.current !== null) {
        window.clearTimeout(termStepHighlightTimeoutRef.current);
        termStepHighlightTimeoutRef.current = null;
      }
      if (contactStepHighlightTimeoutRef.current !== null) {
        window.clearTimeout(contactStepHighlightTimeoutRef.current);
        contactStepHighlightTimeoutRef.current = null;
      }
      if (contactStepFocusTimeoutRef.current !== null) {
        window.clearTimeout(contactStepFocusTimeoutRef.current);
        contactStepFocusTimeoutRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!initialSelectedServiceId) {
      return;
    }

    const sectionElement = termStepSectionRef.current;

    if (!sectionElement) {
      return;
    }

    const frameId = window.requestAnimationFrame(() => {
      setCurrentStep(2);
      const rect = sectionElement.getBoundingClientRect();
      const topSafeArea = getBookingStickyOffset();
      const bottomSafeArea = 64;
      const isComfortablyVisible =
        rect.top >= topSafeArea && rect.bottom <= window.innerHeight - bottomSafeArea;

      if (isComfortablyVisible) {
        return;
      }

      const targetTop = window.scrollY + rect.top - topSafeArea;

      window.scrollTo({
        top: Math.max(0, targetTop),
        behavior: "smooth",
      });
    });

    return () => {
      window.cancelAnimationFrame(frameId);
    };
  }, [initialSelectedServiceId]);

  const servicesById = useMemo(
    () => new Map(currentCatalog.services.map((service) => [service.id, service])),
    [currentCatalog.services],
  );

  const serviceCategories = useMemo(() => {
    const grouped = new Map<string, ServiceCategory>();

    for (const service of currentCatalog.services) {
      const key = getCategoryKey(service.categoryName);
      const existing = grouped.get(key);

      if (existing) {
        existing.serviceCount += 1;
      } else {
        grouped.set(key, {
          key,
          label: service.categoryName,
          serviceCount: 1,
        });
      }
    }

    return [...grouped.values()];
  }, [currentCatalog.services]);

  const effectiveCategoryKey =
    selectedCategoryKey && serviceCategories.some((category) => category.key === selectedCategoryKey)
      ? selectedCategoryKey
      : serviceCategories[0]?.key ?? "";

  const visibleServices = useMemo(
    () => currentCatalog.services.filter((service) => getCategoryKey(service.categoryName) === effectiveCategoryKey),
    [currentCatalog.services, effectiveCategoryKey],
  );

  const selectedService = selectedServiceId ? servicesById.get(selectedServiceId) : undefined;

  const trackInitiateCheckout = () => {
    if (initiateCheckoutTrackedRef.current) {
      return;
    }

    initiateCheckoutTrackedRef.current = true;
    trackMetaPixelStandardEvent("InitiateCheckout", {
      content_category: "booking",
      source_context: initialSelectedServiceSlug ? "service_prefill" : "booking_landing",
    });
  };

  const invalidateVoucherApplication = useCallback((nextCode = voucherCode) => {
    voucherValidationRequestRef.current += 1;
    setAppliedVoucherCode("");
    setVoucherApplication(nextCode.trim() && selectedServiceId ? { status: "checking" } : { status: "idle" });
  }, [selectedServiceId, voucherCode]);

  useEffect(() => {
    const serviceChanged = lastVoucherValidationServiceIdRef.current !== selectedServiceId;
    lastVoucherValidationServiceIdRef.current = selectedServiceId;
    const requestId = voucherValidationRequestRef.current + 1;
    voucherValidationRequestRef.current = requestId;

    if (!voucherCode.trim() || !selectedServiceId) {
      const timeoutId = window.setTimeout(() => {
        if (voucherValidationRequestRef.current === requestId) {
          setAppliedVoucherCode("");
          setVoucherApplication({ status: "idle" });
        }
      }, 0);
      return () => window.clearTimeout(timeoutId);
    }

    const validate = () => {
      setAppliedVoucherCode("");
      setVoucherApplication({ status: "checking" });
      trackBookingVoucherVerification("Ověření zahájeno");
      void validatePublicBookingVoucherAction({ code: voucherCode, serviceId: selectedServiceId })
        .then((result) => {
          if (voucherValidationRequestRef.current !== requestId) return;

          const revalidation = resolveVoucherRevalidation(result);
          trackBookingVoucherVerification(result.ok ? "Ověření úspěšné" : "Ověření neúspěšné");
          setAppliedVoucherCode(revalidation.appliedVoucherCode);
          setVoucherApplication(revalidation.voucherApplication);
        })
        .catch(() => {
          if (voucherValidationRequestRef.current !== requestId) return;
          trackBookingVoucherVerification("Ověření neúspěšné");
          setAppliedVoucherCode("");
          setVoucherApplication({ status: "invalid", message: "Voucher se teď nepodařilo ověřit. Zkuste to prosím znovu." });
        });
    };

    const timeoutId = window.setTimeout(validate, serviceChanged ? 0 : 350);
    return () => {
      window.clearTimeout(timeoutId);
      voucherValidationRequestRef.current += 1;
    };
  }, [selectedServiceId, voucherCode, voucherValidationVersion]);

  const availableSlots = useMemo(() => {
    if (!selectedServiceId) {
      return [];
    }

    return currentCatalog.slots.filter((slot) => {
      if (!selectedService) {
        return false;
      }

      if (getSlotDurationMinutes(slot) < selectedService.durationMinutes) {
        return false;
      }

      if (slot.serviceRestrictionMode === AvailabilitySlotServiceRestrictionMode.ANY) {
        return true;
      }

      return slot.allowedServiceIds.includes(selectedServiceId);
    });
  }, [currentCatalog.slots, selectedService, selectedServiceId]);

  const availableTimeOptions = useMemo(() => {
    if (!selectedService) {
      return [];
    }

    const capacity = availableSlots.every((slot) => slot.capacity === 1) ? 1 : 2;
    const autoLunchBoundaryStartCandidates = capacity === 1
      ? getAutoLunchBoundaryStartCandidates(currentCatalog.scheduleOptimization)
      : [];

    const options = availableSlots.flatMap((slot) => buildSlotTimeOptions(
      slot,
      selectedService.durationMinutes,
      selectedService.cleanupBlockMinutes,
      autoLunchBoundaryStartCandidates,
    ));

    return filterTimeOptionsForAutoLunch(options, {
      serviceDurationMinutes: selectedService.durationMinutes,
      cleanupBlockMinutes: selectedService.cleanupBlockMinutes,
      capacity,
      scheduleOptimization: currentCatalog.scheduleOptimization,
    });
  }, [availableSlots, currentCatalog.scheduleOptimization, selectedService]);

  const selectedTimeOptionCandidate = selectedTimeOptionKey
    ? availableTimeOptions.find((option) => option.key === selectedTimeOptionKey)
    : undefined;
  const selectedTimeOption = selectedTimeOptionCandidate && !selectedTimeOptionCandidate.isDisabled
    ? selectedTimeOptionCandidate
    : undefined;

  useEffect(() => {
    if (serverState.status === "success") {
      clearBookingDraft();
      return;
    }
    if (isRestoringDraft) return;
    saveBookingDraft({
      operationKey,
      submissionPending,
      requiresNewRequest,
      entryServiceSlug: initialSelectedServiceSlug ?? "",
      serviceId: selectedServiceId,
      timeOptionKey: selectedTimeOption?.key ?? "",
      fullName, email, phone,
    });
  }, [isRestoringDraft, operationKey, submissionPending, requiresNewRequest, initialSelectedServiceSlug, selectedServiceId, selectedTimeOption?.key, fullName, email, phone, serverState]);

  const selectableTimeOptions = useMemo(
    () => availableTimeOptions.filter((option) => !option.isDisabled),
    [availableTimeOptions],
  );
  const filteredTimeOptions = useMemo(
    () => selectedDayPart === "anytime"
      ? selectableTimeOptions
      : selectableTimeOptions.filter((option) => matchesDayPart(option.startsAt, selectedDayPart)),
    [selectableTimeOptions, selectedDayPart],
  );

  const hasDayPartFilter = Boolean(selectedService && selectableTimeOptions.length > 0);
  useEffect(() => {
    const filter = dayPartFilterRef.current;
    if (!filter || !hasDayPartFilter || isRestoringDraft || dayPartFilterSeenRef.current
      || typeof IntersectionObserver === "undefined") return;

    let visible = false;
    const trackIfVisible = () => {
      if (!visible || document.visibilityState !== "visible" || dayPartFilterSeenRef.current) return;
      dayPartFilterSeenRef.current = true;
      trackBookingDayPartEvent("Filtr zobrazen", selectedDayPart);
      observer.disconnect();
    };
    const observer = new IntersectionObserver(([entry]) => {
      visible = Boolean(entry?.isIntersecting && entry.intersectionRatio >= 0.5);
      trackIfVisible();
    }, { threshold: 0.5 });
    observer.observe(filter);
    document.addEventListener("visibilitychange", trackIfVisible);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", trackIfVisible);
    };
  }, [hasDayPartFilter, isRestoringDraft, selectedDayPart]);

  useEffect(() => {
    if (observedUnavailableServiceIdRef.current !== selectedServiceId) {
      observedUnavailableServiceIdRef.current = selectedServiceId;
      lastUnavailableServiceIdRef.current = null;
    }

    if (!selectedService || !shouldTrackUnavailableService({
      lastTrackedServiceId: lastUnavailableServiceIdRef.current,
      selectedServiceId,
      hasSelectableTimeOptions: selectableTimeOptions.length > 0,
      isRestoringDraft,
      isRefreshingCatalog,
    })) {
      return;
    }

    lastUnavailableServiceIdRef.current = selectedServiceId;
    trackBookingEvent("Služba bez volných termínů", formatUnavailableServiceMatomoName(selectedService.slug));
  }, [isRefreshingCatalog, isRestoringDraft, selectableTimeOptions.length, selectedService, selectedServiceId]);

  const suggestedSlots = useMemo(
    () => {
      if (!selectedService) {
        return filteredTimeOptions.slice(0, 6);
      }

      const scheduleOptimization = currentCatalog.scheduleOptimization;
      return selectSuggestedSlots({
        candidates: filteredTimeOptions,
        availability: scheduleOptimization.publishedAvailability.map((interval) => ({
          startsAt: new Date(interval.startsAt).getTime(),
          endsAt: new Date(interval.endsAt).getTime(),
        })),
        bookedBlocks: scheduleOptimization.bookedIntervals.map((interval) => ({
          startsAt: new Date(interval.startsAt).getTime(),
          endsAt: new Date(interval.endsAt).getTime(),
        })),
        serviceDurationMinutes: selectedService.durationMinutes,
        cleanupBlockMinutes: selectedService.cleanupBlockMinutes,
        capacity: availableSlots.every((slot) => slot.capacity === 1) ? 1 : 2,
        globalAutoLunchEnabled: scheduleOptimization.globalAutoLunchEnabled,
        dayLunchModes: scheduleOptimization.dayLunchModes,
        serviceBlockOptions: scheduleOptimization.serviceBlockOptions,
        supportsServiceAwareOrphans: scheduleOptimization.supportsServiceAwareOrphans,
      });
    },
    [availableSlots, currentCatalog.scheduleOptimization, filteredTimeOptions, selectedService],
  );

  const visibleSuggestedSlots = useMemo(
    () => getVisibleSuggestedSlots(suggestedSlots, visibleSuggestedSlotsLimit),
    [suggestedSlots, visibleSuggestedSlotsLimit],
  );

  useEffect(() => {
    const mediaQuery = window.matchMedia("(max-width: 639px)");
    const syncVisibleSuggestedSlotsLimit = () => {
      setVisibleSuggestedSlotsLimit(
        mediaQuery.matches ? MOBILE_SUGGESTED_SLOTS_LIMIT : DESKTOP_SUGGESTED_SLOTS_LIMIT,
      );
    };

    syncVisibleSuggestedSlotsLimit();
    mediaQuery.addEventListener("change", syncVisibleSuggestedSlotsLimit);
    return () => mediaQuery.removeEventListener("change", syncVisibleSuggestedSlotsLimit);
  }, []);

  useEffect(() => {
    // Při obnově konceptu může být předvybraná služba jen přechodná.
    if (!selectedService || visibleSuggestedSlots.length === 0 || isRestoringDraft || isRefreshingCatalog) {
      return;
    }

    const displayKey = getSuggestedSlotsDisplayKey(selectedService.slug, visibleSuggestedSlots);
    if (!shouldTrackSuggestedSlotsDisplay(lastTrackedSuggestedSlotsDisplayKeyRef.current, displayKey)) {
      return;
    }

    lastTrackedSuggestedSlotsDisplayKeyRef.current = displayKey;
    trackBookingEvent("Doporučené termíny zobrazeny", formatSuggestedSlotsDisplayedMatomoName(selectedService.slug));
  }, [isRefreshingCatalog, isRestoringDraft, selectedService, visibleSuggestedSlots]);

  const availableSlotsByDate = useMemo(() => {
    const grouped = new Map<string, TimeSlotOption[]>();

    for (const slotOption of filteredTimeOptions) {
      const dateKey = getSlotDateKey(slotOption.startsAt);
      if (!dateKey) {
        continue;
      }
      const current = grouped.get(dateKey) ?? [];
      current.push(slotOption);
      grouped.set(dateKey, current);
    }

    for (const [dateKey, slots] of grouped.entries()) {
      grouped.set(
        dateKey,
        [...slots].sort((slotA, slotB) => new Date(slotA.startsAt).getTime() - new Date(slotB.startsAt).getTime()),
      );
    }

    return grouped;
  }, [filteredTimeOptions]);

  const availableDateKeys = useMemo(
    () => [...availableSlotsByDate.keys()].sort((dateA, dateB) => dateA.localeCompare(dateB)),
    [availableSlotsByDate],
  );

  const availableMonths = useMemo(
    () => Array.from(new Set(availableDateKeys.map((dateKey) => dateKey.slice(0, 7)))).sort((monthA, monthB) => monthA.localeCompare(monthB)),
    [availableDateKeys],
  );

  const selectedSlotDateKey = selectedTimeOption ? getSlotDateKey(selectedTimeOption.startsAt) : "";
  const firstAvailableDateKey = availableDateKeys[0] ?? "";
  const effectiveSelectedDateKey = selectedSlotDateKey
    || (selectedDateKey && availableSlotsByDate.has(selectedDateKey) ? selectedDateKey : firstAvailableDateKey);
  const fallbackVisibleMonthKey = (effectiveSelectedDateKey || firstAvailableDateKey).slice(0, 7);
  const effectiveVisibleMonthKey =
    visibleMonthKey && availableMonths.includes(visibleMonthKey) ? visibleMonthKey : fallbackVisibleMonthKey;
  const selectedDateSlots = effectiveSelectedDateKey
    ? availableSlotsByDate.get(effectiveSelectedDateKey) ?? EMPTY_TIME_SLOTS
    : EMPTY_TIME_SLOTS;
  const selectedDateSlotGroups = useMemo(
    () => groupSlotsByDayPeriod(selectedDateSlots),
    [selectedDateSlots],
  );

  useEffect(() => {
    if (currentStep !== 2 || !selectedService || !effectiveSelectedDateKey || isRestoringDraft || isRefreshingCatalog) return;

    const contextKey = getAvailableTimesSetKey(selectedService.slug, effectiveSelectedDateKey, selectedDateSlots);
    if (!shouldTrackAvailableTimesSelection(lastTrackedAvailableTimesKeyRef.current, contextKey)) return;

    lastTrackedAvailableTimesKeyRef.current = contextKey;
    const eventName = formatAvailableTimesMatomoName(selectedService.slug, effectiveSelectedDateKey, selectedService.durationMinutes);
    trackBookingEvent("Počet nabídnutých časů", eventName, selectedDateSlots.length);
    setObservedDateSelection({ date: effectiveSelectedDateKey, serviceId: selectedService.id });
  }, [currentStep, selectedService, effectiveSelectedDateKey, selectedDateSlots, isRestoringDraft, isRefreshingCatalog]);

  useLayoutEffect(() => {
    availabilityVisibilityContextRef.current = currentStep === 2 && selectedService && effectiveSelectedDateKey
      ? getAvailableTimesSetKey(selectedService.slug, effectiveSelectedDateKey, selectedDateSlots)
      : "";
  }, [currentStep, selectedService, effectiveSelectedDateKey, selectedDateSlots]);

  useEffect(() => {
    const element = timeOptionsRef.current;
    if (currentStep !== 2 || !element || !observedDateSelection || observedDateSelection.date !== effectiveSelectedDateKey
      || observedDateSelection.serviceId !== selectedService?.id
      || trackedDateSelectionRef.current === observedDateSelection
    || !selectedDateSlots.length) return;

    const timeButtons = Array.from(element.querySelectorAll<HTMLButtonElement>(
      'button[data-booking-time-option="true"]:not(:disabled)',
    ));
    if (!timeButtons.length) return;
    const visibilityContext = getAvailableTimesSetKey(selectedService.slug, effectiveSelectedDateKey, selectedDateSlots);
    return observeTimeAvailabilityVisibility(timeButtons, () => {
      if (trackedDateSelectionRef.current === observedDateSelection
        || !selectedService
        || availabilityVisibilityContextRef.current !== visibilityContext) return;
      trackedDateSelectionRef.current = observedDateSelection;
      trackBookingEvent("Nabídka časů zobrazena", formatAvailableTimesMatomoName(selectedService.slug, effectiveSelectedDateKey, selectedService.durationMinutes), selectedDateSlots.length);
    });
  }, [currentStep, observedDateSelection, effectiveSelectedDateKey, selectedService, selectedDateSlots]);

  const calendarCells = useMemo(
    () => getCalendarCells(effectiveVisibleMonthKey),
    [effectiveVisibleMonthKey],
  );

  const contactValues = {
    fullName,
    email,
    phone,
  } satisfies Record<ContactFieldKey, string>;
  const clientFieldErrors = buildContactFieldErrors(contactValues);
  const hasClientContactErrors = Object.values(clientFieldErrors).some(Boolean);
  const clientNoteError = clientNote.trim().length > 600 ? "Poznámka je příliš dlouhá. Použijte nejvýše 600 znaků." : undefined;
  const hasValidContact = !hasClientContactErrors && !clientNoteError && Boolean(fullName.trim() && email.trim());
  const canGoToStep2 = Boolean(selectedService);
  const canGoToStep3 = canGoToStep2 && Boolean(selectedTimeOption && !selectedTimeOption.isDisabled);
  const isVoucherValidationPending = voucherApplication.status === "checking";
  const hasBlockingVoucherError = voucherApplication.status === "invalid";
  const canGoToStep4 = canGoToStep3
    && hasValidContact
    && !isVoucherValidationPending
    && !hasBlockingVoucherError;

  const submitDisabled = !canGoToStep4 || isRestoringDraft || isSubmitting || isRefreshingCatalog || requiresNewRequest;

  useEffect(() => {
    if (!requiresNewRequest) return;
    const frameId = window.requestAnimationFrame(() => submissionAlertRef.current?.focus());
    return () => window.cancelAnimationFrame(frameId);
  }, [requiresNewRequest]);

  const getDisplayedFieldError = (field: ContactFieldKey) => {
    if (touchedFields[field] && clientFieldErrors[field]) {
      return clientFieldErrors[field];
    }

    return serverState.fieldErrors?.[field];
  };

  const resetServiceDependentSelection = (nextServiceId = "") => {
    const refreshedSelection = getServiceDateSelection(
      selectedDateKey,
      currentCatalog,
      nextServiceId,
    );

    setSelectedTimeOptionKey("");
    setSelectedDateKey(refreshedSelection.selectedDateKey);
    setVisibleMonthKey(refreshedSelection.visibleMonthKey);
    lastTrackedTimeOptionKeyRef.current = null;
    metaContactStartedTrackedRef.current = false;
  };

  const trackBookingStarted = useCallback(() => {
    if (bookingStartedTrackedRef.current) return;

    bookingStartedTrackedRef.current = true;
    trackBookingEvent("Rezervace zahájena", bookingEntrySourceLabels[bookingEntrySource]);
  }, [bookingEntrySource]);

  useEffect(() => {
    const trackedService = selectedService;

    if (
      !shouldTrackPrefilledServiceSelectionEvent(
        initialSelectedServiceSlug,
        trackedService,
        prefilledServiceTrackedRef.current,
      )
    ) {
      return;
    }

    if (!trackedService) {
      return;
    }

    prefilledServiceTrackedRef.current = true;
    trackBookingEvent("Služba předvyplněna", trackedService.slug);
    trackSelectedServiceMetaEvent(trackedService);
  }, [initialSelectedServiceSlug, selectedService]);

  // Historický signál Meta zachovává dosavadní význam (i automatický fokus).
  const trackMetaContactStarted = () => {
    trackInitiateCheckout();

    if (metaContactStartedTrackedRef.current) {
      return;
    }

    if (!selectedService) {
      return;
    }

    trackBookingStarted();
    metaContactStartedTrackedRef.current = true;
    trackMetaPixelCustomEvent("BookingContactStarted", {
      content_name: selectedService?.name,
      content_category: selectedService?.categoryName,
      content_ids: selectedService ? [selectedService.slug] : undefined,
    });
  };

  const contactServiceLabel = selectedService?.slug ?? "bez-sluzby";

  useEffect(() => {
    if (currentStep !== 3 || !canGoToStep3 || isRestoringDraft || isRefreshingCatalog
      || contactDisplayedTrackedRef.current) return;

    contactDisplayedTrackedRef.current = true;
    trackBookingEvent("Kontaktní krok dosažen", contactServiceLabel);
  }, [currentStep, canGoToStep3, isRestoringDraft, isRefreshingCatalog, contactServiceLabel]);

  const trackContactFilled = useCallback(() => {
    if (!hasValidContact || isRestoringDraft || contactFilledTrackedRef.current) return;

    contactFilledTrackedRef.current = true;
    trackBookingEvent("Kontaktní údaje platné", contactServiceLabel);
  }, [hasValidContact, isRestoringDraft, contactServiceLabel]);

  useEffect(() => {
    // Samotná obnova draftu na kroku 2 není nová interakce.
    if (hasContactInput
      || (currentStep === 3 && canGoToStep3 && !isRefreshingCatalog)) {
      trackContactFilled();
    }
  }, [hasContactInput, currentStep, canGoToStep3, isRefreshingCatalog, trackContactFilled]);

  const trackContactFieldInput = (field: ContactAnalyticsField, value: string) => {
    // Matomo: pouze první neprázdná změna hodnoty, nikoli fokus nebo obnova draftu.
    if (!shouldTrackContactFieldInput(trackedContactInputFieldsRef.current, field, value)) {
      return;
    }

    if (!contactStartedTrackedRef.current) {
      trackBookingStarted();
      contactStartedTrackedRef.current = true;
      setHasContactInput(true);
      trackBookingEvent("Vyplňování kontaktu zahájeno", contactServiceLabel);
    }

    const fieldLabel = {
      fullName: "jméno",
      email: "e-mail",
      phone: "telefon",
      clientNote: "komentář",
    }[field];
    trackBookingEvent("Kontaktní pole zahájeno", fieldLabel);
  };

  const selectSlot = (slotOption: TimeSlotOption, source: SlotSelectionSource) => {
    if (slotOption.isDisabled) {
      return;
    }

    markFormChanged();
    const dateKey = getSlotDateKey(slotOption.startsAt);

    setSelectedDateKey(dateKey);
    setSelectedTimeOptionKey(slotOption.key);
    setCurrentStep(3);
    trackSelectedDateMetaEvent(dateKey);
    trackBookingStarted();
    if (slotOption.key !== selectedTimeOptionKey) {
      trackBookingDayPartEvent("Čas vybrán podle filtru", selectedDayPart, {
        context: source === "suggested" ? "Doporučení" : "Kalendář",
      });
    }
    if (selectedService && shouldTrackBookingTimeSelection(lastTrackedTimeOptionKeyRef.current, slotOption.key)) {
      lastTrackedTimeOptionKeyRef.current = slotOption.key;
      trackBookingEvent(
        "Čas vybrán",
        formatBookingMatomoSlotName(slotOption.startsAt, slotOption.endsAt, selectedService.slug, selectedService.durationMinutes),
      );
      trackSelectedTimeMetaEvent(slotOption);
    }
    if (selectedService && source === "suggested"
      && (slotOption.key !== selectedTimeOptionKey || lastSuggestedSelectionRef.current !== slotOption.key)) {
      const suggestedSlotPosition = getSuggestedSlotPosition(slotOption, visibleSuggestedSlots);
      if (suggestedSlotPosition !== null) {
        lastSuggestedSelectionRef.current = slotOption.key;
        trackBookingEvent(
          "Doporučený termín vybrán",
          formatSuggestedSlotSelectionMatomoName(
            slotOption.startsAt,
            slotOption.endsAt,
            selectedService.slug,
            suggestedSlotPosition,
            selectedService.durationMinutes,
          ),
        );
      }
    }
    trackInitiateCheckout();
    focusContactStepSection();
  };

  const goToSummary = () => {
    setTouchedFields({
      fullName: true,
      email: true,
      phone: true,
    });

    if (!canGoToStep4) {
      focusContactStepSection();
      return;
    }

    trackContactFilled();
    setCurrentStep(4);
    if (!bookingReviewedTrackedRef.current && selectedService) {
      bookingReviewedTrackedRef.current = true;
      trackBookingEvent("Souhrn otevřen tlačítkem", selectedService.slug);
    }
  };

  useEffect(() => {
    if (serverState.status !== "error" || !serverState.formError) {
      return;
    }

    const errorKey = `${serverState.suggestedStep ?? "unknown"}:${serverState.errorCode ?? "server"}:${serverState.formError}`;

    if (lastFailedBookingKeyRef.current === errorKey) {
      return;
    }

    lastFailedBookingKeyRef.current = errorKey;
    const error = serverState.errorCode === "VALIDATION_ERROR"
      ? "validation"
      : isBookingTermConflictErrorCode(serverState.errorCode, serverState.suggestedStep)
        ? "availability_changed"
        : "server";
    trackBookingEvent("Neúspěšná rezervace", error);
    if (submittedDayPartRef.current) {
      trackBookingDayPartEvent("Rezervace neúspěšná podle filtru", submittedDayPartRef.current, {
        context: error === "availability_changed" ? "Obsazenost" : error === "validation" ? "Validace" : "Server",
      });
    }
  }, [serverState.errorCode, serverState.formError, serverState.status, serverState.suggestedStep]);

  useEffect(() => {
    if (
      serverState.status !== "error"
      || !isPublicBookingAvailabilityError(serverState.errorCode, serverState.suggestedStep)
    ) {
      return;
    }

    const conflictKey = getAvailabilityRefreshKey({
      availabilityErrorId: serverState.availabilityErrorId,
      retry: catalogRefreshRetry,
      isSubmitting,
    });

    if (!conflictKey || lastRefreshedConflictRef.current === conflictKey) {
      return;
    }

    lastRefreshedConflictRef.current = conflictKey;

    const requestId = catalogRefreshRequestRef.current + 1;
    const requestRevision = formRevisionRef.current;
    catalogRefreshRequestRef.current = requestId;
    setIsRefreshingCatalog(true);
    setCatalogRefreshError("");

    void refreshPublicBookingCatalogAction()
      .then((result) => {
        if (catalogRefreshRequestRef.current !== requestId) {
          return;
        }

        setCurrentCatalog(result.catalog);

        if (!canApplyAvailabilityRefresh(requestRevision, formRevisionRef.current)) {
          return;
        }

        const refreshedSelection = getServiceDateSelection(
          selectedDateKey,
          result.catalog,
          selectedServiceId,
        );
        setSelectedTimeOptionKey("");
        setSelectedDateKey(refreshedSelection.selectedDateKey);
        setVisibleMonthKey(refreshedSelection.visibleMonthKey);
        invalidateVoucherApplication();
        setVoucherValidationVersion((value) => value + 1);
        setCurrentStep(2);
        focusAvailableTimesSection();
      })
      .catch(() => {
        if (catalogRefreshRequestRef.current === requestId) {
          setCatalogRefreshError("Aktuální nabídku se nepodařilo načíst. Zkuste to prosím znovu.");
        }
      })
      .finally(() => {
        if (catalogRefreshRequestRef.current === requestId) {
          setIsRefreshingCatalog(false);
        }
      });
  }, [
    catalogRefreshRetry,
    invalidateVoucherApplication,
    selectedDateKey,
    selectedServiceId,
    serverState,
    isSubmitting,
  ]);

  useEffect(() => {
    if (serverState.status !== "success" || !serverState.confirmation) {
      return;
    }

    const bookingId = serverState.confirmation.bookingId;
    if (confirmedBookingIdsRef.current.has(bookingId)) return;

    confirmedBookingIdsRef.current.add(bookingId);
    trackBookingEvent("Vytvořena", selectedService?.slug ?? "unknown_service");
    if (submittedDayPartRef.current) {
      trackBookingDayPartEvent("Dokončení rezervace podle filtru", submittedDayPartRef.current);
    }
    trackMetaPixelStandardEvent("Schedule", {
      content_type: "service",
      content_name: selectedService?.name ?? serverState.confirmation.serviceName,
      content_category: selectedService?.categoryName,
      content_ids: selectedService ? [selectedService.slug] : undefined,
      duration_minutes: selectedService?.durationMinutes,
    });
  }, [
    selectedService,
    selectedService?.categoryName,
    selectedService?.durationMinutes,
    selectedService?.name,
    selectedService?.priceFromCzk,
    selectedService?.slug,
    serverState.confirmation,
    serverState.status,
  ]);

  useEffect(() => {
    if (serverState.status !== "success" || !serverState.confirmation || successViewportResetRef.current) {
      return;
    }

    successViewportResetRef.current = true;
    window.requestAnimationFrame(() => {
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
  }, [serverState.confirmation, serverState.status]);

  const updateVisibleMonth = (nextMonthKey: string) => {
    setVisibleMonthKey(nextMonthKey);
    const firstDateInMonth = availableDateKeys.find((dateKey) =>
      dateKey.startsWith(`${nextMonthKey}-`),
    );
    if (firstDateInMonth) {
      markFormChanged();
      setSelectedDateKey(firstDateInMonth);
      setSelectedTimeOptionKey("");
    }
  };

  if (serverState.status === "success" && serverState.confirmation) {
    return (
      <BookingConfirmationPanel
        confirmation={serverState.confirmation}
        salonContact={{
          name: salonProfile.name,
          email: salonProfile.email,
          phone: salonProfile.phone,
        }}
      />
    );
  }

  return (
    <>
      <div className="space-y-3">
        <p className="text-eyebrow text-[var(--color-accent)]">Rezervace</p>
        <div className="space-y-4">
          <h1 className="heading-section text-[var(--color-foreground)]">
            {currentCatalog.slots.length === 0
              ? "Momentálně nejsou vypsané volné termíny."
              : "Vyberte si termín, který vám nejlépe vyhovuje."}
          </h1>
          <p className="text-body max-w-2xl text-[var(--color-muted)]">
            {currentCatalog.slots.length === 0 ? (
              <>Pro domluvu termínu <Link href="/kontakt" className="underline underline-offset-4">kontaktujte studio</Link>.</>
            ) : (
              "Rezervace zabere jen chvilku. Nejdřív zvolíte službu, potom nejbližší termín a nakonec doplníte kontakt."
            )}
          </p>
        </div>
      </div>

      <form
        inert={isRestoringDraft}
        aria-busy={isRestoringDraft}
        action={formAction}
        className="grid gap-5 pb-28 sm:gap-6 lg:grid-cols-[1.15fr_0.85fr] lg:pb-0"
        onSubmitCapture={(event) => {
          if (submitDisabled) {
            event.preventDefault();
            return;
          }

          trackContactFilled();
          lastFailedBookingKeyRef.current = null;
          setEarlierSubmissionPending(submissionPending);
          saveBookingDraft({
            operationKey,
            submissionPending: true,
            entryServiceSlug: initialSelectedServiceSlug ?? "",
            serviceId: selectedServiceId,
            timeOptionKey: selectedTimeOption?.key ?? "",
            fullName,
            email,
            phone,
          });
          if (selectedService) trackBookingEvent("Odeslána rezervace", selectedService.slug);
          submittedDayPartRef.current = selectedDayPart;
        }}
      >
      <input type="hidden" name="serviceId" value={selectedServiceId} />
      <input type="hidden" name="operationKey" value={operationKey} />
      <input type="hidden" name="slotId" value={selectedTimeOption?.slotId ?? ""} />
      <input type="hidden" name="startsAt" value={selectedTimeOption?.startsAt ?? ""} />
      <input type="hidden" name="voucherCode" value={appliedVoucherCode} />
      {requiresNewRequest ? (
        <div
          ref={submissionAlertRef}
          tabIndex={-1}
          role="alert"
          className="scroll-mt-24 rounded-2xl border border-[var(--color-accent)]/30 bg-[var(--color-surface)] px-4 py-3 text-sm lg:col-span-2"
        >
          <p>{serverState.formError ?? "Předchozí požadavek už byl přijat. Zkontrolujte potvrzovací e-mail nebo kontaktujte studio."}</p>
          <button type="button" className="mt-3 font-semibold underline underline-offset-4" onClick={() => {
            setOperationKey(createIdempotencyKey());
            setRestoredRequestBlocked(false);
            setEarlierSubmissionPending(false);
            setDismissedResponse(actionState);
            setDraftMessage("");
          }}>
            Po kontrole e-mailu pokračovat s novým požadavkem
          </button>
        </div>
      ) : null}

      <div className="space-y-5 sm:space-y-6">
        <section className="rounded-[var(--radius-panel)] border border-black/6 bg-white p-5 shadow-[var(--shadow-panel)] sm:p-7 lg:p-8">
          <BookingProgressPanel
            currentStep={currentStep}
            stepLabels={stepLabels}
          />

          <div className="mt-6 space-y-7 sm:mt-8 sm:space-y-8">
            <BookingServiceStep
              sectionRef={serviceStepSectionRef}
              highlighted={isServiceStepHighlighted}
              categories={serviceCategories}
              effectiveCategoryKey={effectiveCategoryKey}
              visibleServices={visibleServices}
              selectedService={selectedService}
              selectedServiceId={selectedServiceId}
              serviceIdError={serverState.fieldErrors?.serviceId}
              compactSelectedService={Boolean(initialSelectedServiceSlug && selectedServiceId && !isServiceCatalogOpen)}
              onChangeService={() => {
                setIsServiceCatalogOpen(true);
                setCurrentStep(1);
                focusServiceStepSection();
              }}
              onCategorySelect={(categoryKey) => {
                markFormChanged();
                setSelectedCategoryKey(categoryKey);
                invalidateVoucherApplication();
                setSelectedServiceId("");
                setIsServiceCatalogOpen(true);
                resetServiceDependentSelection();
                setCurrentStep(1);
              }}
              onServiceSelect={(serviceId) => {
                markFormChanged();
                const service = servicesById.get(serviceId);
                invalidateVoucherApplication();
                setSelectedServiceId(serviceId);
                setIsServiceCatalogOpen(false);
                resetServiceDependentSelection(serviceId);
                setCurrentStep(2);
                if (service) {
                  trackBookingStarted();
                  if (lastManuallySelectedServiceRef.current !== serviceId) {
                    trackBookingEvent(
                      lastManuallySelectedServiceRef.current ? "Služba změněna" : "Služba vybrána",
                      service.slug,
                    );
                    lastManuallySelectedServiceRef.current = serviceId;
                  }
                }
                trackSelectedServiceMetaEvent(service);
                focusTermStepSection();
              }}
            />

            <BookingTermStep
              sectionRef={termStepSectionRef}
              availableTimesRef={availableTimesSectionRef}
              timeOptionsRef={timeOptionsRef}
              highlighted={isTermStepHighlighted}
              selectedService={selectedService}
              selectableTimeOptions={selectableTimeOptions}
              dayPart={selectedDayPart}
              dayPartFilterRef={dayPartFilterRef}
              onDayPartChange={(dayPart) => {
                if (dayPart === selectedDayPart) return;
                trackBookingStarted();
                if (!dayPartFilterSeenRef.current) {
                  dayPartFilterSeenRef.current = true;
                  trackBookingDayPartEvent("Filtr zobrazen", selectedDayPart);
                }
                const count = dayPart === "anytime"
                  ? selectableTimeOptions.length
                  : selectableTimeOptions.filter((option) => matchesDayPart(option.startsAt, dayPart)).length;
                trackBookingDayPartEvent("Část dne změněna", dayPart, { count });
                if (count === 0) trackBookingDayPartEvent("Bez výsledků", dayPart);
                setSelectedDayPart(dayPart);
                const dateToKeep = dayPart === "anytime" ? effectiveSelectedDateKey : "";
                setSelectedDateKey(dateToKeep);
                setVisibleMonthKey(dateToKeep.slice(0, 7));
                setObservedDateSelection(null);
                if (selectedTimeOption && !matchesDayPart(selectedTimeOption.startsAt, dayPart)) {
                  markFormChanged();
                  setSelectedTimeOptionKey("");
                  setCurrentStep(2);
                }
              }}
              suggestedSlots={suggestedSlots}
              selectedTimeOptionKey={selectedTimeOptionKey}
              availableMonths={availableMonths}
              effectiveVisibleMonthKey={effectiveVisibleMonthKey}
              calendarCells={calendarCells}
              availableSlotsByDate={availableSlotsByDate}
              effectiveSelectedDateKey={effectiveSelectedDateKey}
              selectedDateSlots={selectedDateSlots}
              selectedDateSlotGroups={selectedDateSlotGroups}
              canGoToStep3={canGoToStep3}
              slotError={serverState.fieldErrors?.slotId ?? serverState.fieldErrors?.startsAt}
              onContinue={() => {
                setCurrentStep(3);
                trackInitiateCheckout();
                focusContactStepSection();
              }}
              onReturnToServiceSelection={() => {
                setCurrentStep(1);
                setIsServiceCatalogOpen(true);
                focusServiceStepSection();
              }}
              onSuggestedSlotSelect={(slot) => selectSlot(slot, "suggested")}
              onCalendarSlotSelect={(slot) => selectSlot(slot, "calendar")}
              onSelectDate={(dateKey) => {
                trackBookingStarted();
                markFormChanged();
                setSelectedDateKey(dateKey);
                trackSelectedDateMetaEvent(dateKey);
                if (shouldClearSelectedTimeForDate(selectedSlotDateKey, dateKey)) {
                  setSelectedTimeOptionKey("");
                }
                focusAvailableTimesSection();
              }}
              onPreviousMonth={() => {
                const monthIndex = availableMonths.indexOf(effectiveVisibleMonthKey);
                if (monthIndex > 0) {
                  trackBookingStarted();
                  updateVisibleMonth(availableMonths[monthIndex - 1] ?? "");
                }
              }}
              onNextMonth={() => {
                const monthIndex = availableMonths.indexOf(effectiveVisibleMonthKey);
                if (monthIndex < availableMonths.length - 1) {
                  trackBookingStarted();
                  updateVisibleMonth(availableMonths[monthIndex + 1] ?? "");
                }
              }}
            />

            {isRefreshingCatalog || catalogRefreshError ? (
              <div className="rounded-2xl border border-[var(--color-accent)]/20 bg-[var(--color-surface)]/35 px-4 py-3 text-sm text-[var(--color-muted)]" role="status">
                <p>{isRefreshingCatalog ? "Aktualizujeme nabídku dostupných termínů…" : catalogRefreshError}</p>
                {catalogRefreshError ? (
                  <button
                    type="button"
                    onClick={() => setCatalogRefreshRetry((value) => value + 1)}
                    className="mt-3 font-semibold text-[var(--color-foreground)] underline underline-offset-4"
                  >
                    Zkusit načtení znovu
                  </button>
                ) : null}
              </div>
            ) : null}

            <BookingContactStep
              sectionRef={contactStepSectionRef}
              firstContactInputRef={firstContactInputRef}
              highlighted={isContactStepHighlighted}
              fullName={fullName}
              email={email}
              phone={phone}
              clientNote={clientNote}
              clientNoteError={clientNoteError ?? serverState.fieldErrors?.clientNote}
              voucherCode={voucherCode}
              voucherApplication={voucherApplication}
              voucherCodeError={serverState.fieldErrors?.voucherCode}
              contactFormError={
                serverState.status === "error" && serverState.suggestedStep === 3
                  ? serverState.formError
                  : undefined
              }
              getDisplayedFieldError={getDisplayedFieldError}
              onShowSummary={goToSummary}
              onFullNameChange={(value) => {
                setFullName(value);
                trackContactFieldInput("fullName", value);
              }}
              onEmailChange={(value) => {
                setEmail(value);
                trackMetaContactStarted();
                trackContactFieldInput("email", value);
              }}
              onPhoneChange={(value) => {
                setPhone(value);
                trackMetaContactStarted();
                trackContactFieldInput("phone", value);
              }}
              onClientNoteChange={(value) => {
                setClientNote(value);
                trackMetaContactStarted();
                trackContactFieldInput("clientNote", value);
              }}
              onVoucherCodeChange={(value) => {
                markFormChanged();
                invalidateVoucherApplication(value);
                setVoucherCode(value);
              }}
              onFieldFocus={trackMetaContactStarted}
              onFieldBlur={(field) => {
                setTouchedFields((current) => ({ ...current, [field]: true }));
              }}
            />
          </div>
        </section>
      </div>

      <BookingSummarySidebar
        currentStep={currentStep}
        selectedService={selectedService}
        selectedTimeOption={selectedTimeOption}
        fullName={fullName}
        email={email}
        phone={phone}
        voucherCode={voucherCode}
        voucherApplication={voucherApplication}
        canGoToStep4={canGoToStep4}
        submitDisabled={submitDisabled}
        serverState={serverState}
        onEditService={() => {
          setCurrentStep(1);
          focusServiceStepSection();
        }}
        onEditTerm={() => {
          setCurrentStep(2);
          focusTermStepSection();
        }}
        onEditContact={() => {
          setCurrentStep(3);
          focusContactStepSection();
        }}
        onStepBack={() => setCurrentStep(Math.max(currentStep - 1, 1))}
      />

      {!selectedService ? null : !selectedTimeOption ? (
        <StickyCTA
          label="Vybrat termín"
          note={`${selectedService.name} • ${selectedService.durationMinutes} min`}
          onClick={() => {
            setCurrentStep(2);
            focusTermStepSection();
          }}
        />
      ) : !canGoToStep4 ? (
        <StickyCTA
          label="Doplnit kontakt"
          note={`${formatSlotDate(selectedTimeOption.startsAt)} • ${formatSlotTime(selectedTimeOption.startsAt)}`}
          onClick={() => {
            setCurrentStep(3);
            trackMetaContactStarted();
            focusContactStepSection();
          }}
        />
      ) : (
        <StickyCTA
          type="submit"
          label="Odeslat rezervaci"
          note={`${formatSlotDate(selectedTimeOption.startsAt)} • ${formatSlotTime(selectedTimeOption.startsAt)}`}
          disabled={submitDisabled}
        />
      )}
      </form>

      {isRestoringDraft || draftMessage ? (
        <p role="status" className="rounded-2xl bg-[var(--color-surface)] p-4 text-sm leading-6 text-[var(--color-foreground)]">
          {isRestoringDraft ? "Připravuji rezervační formulář…" : draftMessage}
        </p>
      ) : null}
    </>
  );
}
