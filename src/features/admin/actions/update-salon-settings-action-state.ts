export type UpdateSalonSettingsActionState = {
  status: "idle" | "success" | "error";
  conflict?: boolean;
  successMessage?: string;
  formError?: string;
  fieldErrors?: Partial<
    Record<
      | "salonName"
      | "addressLine"
      | "city"
      | "postalCode"
      | "phone"
      | "contactEmail"
      | "instagramUrl"
      | "contactPhotoMediaId"
      | "homePortraitMediaId"
      | "aboutPortraitMediaId",
      string
    >
  >;
};

export const initialUpdateSalonSettingsActionState: UpdateSalonSettingsActionState = {
  status: "idle",
};
