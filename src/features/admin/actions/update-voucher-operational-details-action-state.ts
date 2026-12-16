export type UpdateVoucherOperationalDetailsActionState = {
  status: "idle" | "success" | "error";
  conflict?: boolean;
  successMessage?: string;
  formError?: string;
  fieldErrors?: Partial<Record<"purchaserName" | "purchaserEmail" | "validUntil" | "internalNote", string>>;
};

export const initialUpdateVoucherOperationalDetailsActionState: UpdateVoucherOperationalDetailsActionState = {
  status: "idle",
};
