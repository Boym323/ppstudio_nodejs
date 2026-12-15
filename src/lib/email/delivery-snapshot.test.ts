import assert from "node:assert/strict";
import test from "node:test";

import {
  createEmailDeliverySnapshot,
  parseEmailDeliverySnapshot,
  toEmailDeliveryMessage,
} from "./delivery-snapshot";

test("delivery snapshot zachová celý požadavek včetně příloh a obálky", () => {
  const firstRender = {
    subject: "Rezervace přijata",
    html: "<p>Termín 10:00</p>",
    text: "Termín 10:00",
    attachments: [
      { filename: "booking.ics", content: "BEGIN:VCALENDAR\nDTSTAMP:20261215T120000Z\nEND:VCALENDAR", contentType: "text/calendar" },
      { filename: "voucher.pdf", content: Buffer.from([0x25, 0x50, 0x44, 0x46]), contentType: "application/pdf" },
    ],
  };
  const snapshot = createEmailDeliverySnapshot({
    to: "client@example.com",
    rendered: firstRender,
    from: "PP Studio <studio@example.com>",
    replyTo: "reply@example.com",
  });
  const roundTrip = parseEmailDeliverySnapshot(JSON.parse(JSON.stringify(snapshot)));

  assert.deepEqual(roundTrip, snapshot);
  assert.deepEqual(toEmailDeliveryMessage(roundTrip!), {
    to: "client@example.com",
    subject: firstRender.subject,
    html: firstRender.html,
    text: firstRender.text,
    from: "PP Studio <studio@example.com>",
    replyTo: "reply@example.com",
    attachments: [
      { filename: "booking.ics", content: Buffer.from(firstRender.attachments[0]!.content), contentType: "text/calendar" },
      { filename: "voucher.pdf", content: Buffer.from([0x25, 0x50, 0x44, 0x46]), contentType: "application/pdf" },
    ],
  });
});

test("delivery snapshot odmítne neznámou nebo neúplnou verzi", () => {
  assert.equal(parseEmailDeliverySnapshot(null), null);
  assert.equal(parseEmailDeliverySnapshot({ version: 2 }), null);
  assert.equal(parseEmailDeliverySnapshot({ version: 1, to: "invalid" }), null);
});
