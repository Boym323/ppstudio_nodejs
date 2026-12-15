import type { RenderedEmailTemplate } from "@/lib/email/templates";

export type EmailDeliverySnapshot = {
  version: 1;
  to: string;
  subject: string;
  html: string;
  text: string;
  from: string;
  replyTo: string | null;
  attachments: Array<{
    filename: string;
    contentBase64: string;
    contentType: string;
  }>;
};

export function createEmailDeliverySnapshot(input: {
  to: string;
  rendered: RenderedEmailTemplate;
  from: string;
  replyTo: string | null;
}): EmailDeliverySnapshot {
  return {
    version: 1,
    to: input.to.trim(),
    subject: input.rendered.subject,
    html: input.rendered.html,
    text: input.rendered.text,
    from: input.from,
    replyTo: input.replyTo,
    attachments: (input.rendered.attachments ?? []).map((attachment) => ({
      filename: attachment.filename,
      contentBase64: Buffer.from(attachment.content).toString("base64"),
      contentType: attachment.contentType,
    })),
  };
}

export function parseEmailDeliverySnapshot(value: unknown): EmailDeliverySnapshot | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const snapshot = value as Partial<EmailDeliverySnapshot>;
  if (
    snapshot.version !== 1
    || typeof snapshot.to !== "string"
    || typeof snapshot.subject !== "string"
    || typeof snapshot.html !== "string"
    || typeof snapshot.text !== "string"
    || typeof snapshot.from !== "string"
    || !(snapshot.replyTo === null || typeof snapshot.replyTo === "string")
    || !Array.isArray(snapshot.attachments)
    || !snapshot.attachments.every((attachment) =>
      Boolean(attachment)
      && typeof attachment.filename === "string"
      && typeof attachment.contentBase64 === "string"
      && typeof attachment.contentType === "string",
    )
  ) return null;
  return snapshot as EmailDeliverySnapshot;
}

export function toEmailDeliveryMessage(snapshot: EmailDeliverySnapshot) {
  return {
    to: snapshot.to,
    subject: snapshot.subject,
    html: snapshot.html,
    text: snapshot.text,
    from: snapshot.from,
    replyTo: snapshot.replyTo ?? undefined,
    attachments: snapshot.attachments.map((attachment) => ({
      filename: attachment.filename,
      content: Buffer.from(attachment.contentBase64, "base64"),
      contentType: attachment.contentType,
    })),
  };
}
