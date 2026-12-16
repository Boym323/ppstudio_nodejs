import assert from 'node:assert/strict';
import test from 'node:test';

process.env.NEXT_PUBLIC_APP_NAME ??= 'PP Studio';
process.env.NEXT_PUBLIC_APP_URL ??= 'https://example.com';
process.env.DATABASE_URL ??= 'postgresql://postgres:postgres@localhost:5432/ppstudio?schema=public';
process.env.ADMIN_SESSION_SECRET ??= 'test-secret-value-with-at-least-32-chars';
process.env.ADMIN_OWNER_EMAIL ??= 'owner@example.com';
process.env.ADMIN_OWNER_PASSWORD ??= 'synthetic-owner-password';
process.env.EMAIL_DELIVERY_MODE ??= 'log';

const privateMarkers = ['SYNTHETIC_CLIENT_NAME', 'SYNTHETIC_SERVICE_NAME', 'synthetic-booking-id'];

function assertNoPrivateMarkers(value: unknown) {
  const serialized = JSON.stringify(value);
  for (const marker of privateMarkers) assert.equal(serialized.includes(marker), false);
}

test('storno server action serializuje pouze bezpečnou chybu pro neplatný token', async (t) => {
  t.mock.module('@/features/booking/lib/booking-cancellation', {
    exports: {
      cancelPublicBookingByToken: async () => ({
        status: 'invalid', message: 'Storno odkaz je neplatný.',
        clientName: privateMarkers[0], serviceName: privateMarkers[1], bookingId: privateMarkers[2],
      }),
    },
  });
  const { cancelPublicBookingAction } = await import('./cancel-public-booking');
  const formData = new FormData();
  formData.set('token', 'synthetic-invalid-token');
  const result = await cancelPublicBookingAction({ status: 'idle' }, formData);

  assert.deepEqual(result, { status: 'error', formError: 'Storno odkaz je neplatný.' });
  assertNoPrivateMarkers(result);
});

test('správa server action nepropustí detaily při neplatné autorizaci', async (t) => {
  t.mock.module('@/features/booking/lib/booking-management', {
    exports: {
      reschedulePublicBookingByToken: async () => ({
        status: 'invalid', message: 'Odkaz pro správu rezervace je neplatný.',
        clientName: privateMarkers[0], serviceName: privateMarkers[1], bookingId: privateMarkers[2],
      }),
      getPublicBookingManagementPageState: async () => ({ status: 'invalid', message: 'Odkaz pro správu rezervace je neplatný.' }),
      issuePublicCancellationUrlByManageToken: async () => ({ status: 'invalid', message: 'Odkaz pro správu rezervace je neplatný.' }),
    },
  });
  const { managePublicBookingAction, refreshPublicBookingManagementAction } = await import('./manage-public-booking');
  const formData = new FormData();
  formData.set('token', 'synthetic-invalid-token');
  formData.set('slotId', 'synthetic-slot');
  formData.set('newStartAt', '2027-01-15T10:00:00.000Z');
  formData.set('expectedUpdatedAt', '2027-01-01T10:00:00.000Z');
  const actionResult = await managePublicBookingAction({ status: 'idle' }, formData);
  const refreshResult = await refreshPublicBookingManagementAction('synthetic-invalid-token');

  assert.deepEqual(actionResult, { status: 'error', formError: 'Odkaz pro správu rezervace je neplatný.' });
  assert.deepEqual(refreshResult, { status: 'invalid', message: 'Odkaz pro správu rezervace je neplatný.' });
  assertNoPrivateMarkers(actionResult);
  assertNoPrivateMarkers(refreshResult);
});

test('provozní akce vrací bezpečný terminální DTO a bez admin session ji nelze spustit', async (t) => {
  let actionCalls = 0;
  t.mock.module('@/features/booking/lib/booking-email-actions', {
    exports: {
      performBookingEmailAction: async () => {
        actionCalls += 1;
        return { status: 'invalid', intent: 'approve', title: 'Neplatný odkaz', message: 'Akční odkaz není platný.' };
      },
    },
  });
  t.mock.module('@/lib/auth/session', {
    exports: { requireRole: async () => { throw new Error('AUTH_REQUIRED'); } },
  });
  t.mock.module('next/headers', { exports: { headers: async () => new Headers() } });
  t.mock.module('@/lib/http/trusted-client-ip', { exports: { getTrustedClientIp: () => null } });
  const { performBookingEmailActionAction } = await import('./perform-booking-email-action');
  const formData = new FormData();
  formData.set('token', 'synthetic-invalid-token');
  formData.set('intent', 'approve');

  await assert.rejects(() => performBookingEmailActionAction({ status: 'idle' }, formData), /AUTH_REQUIRED/);
  assert.equal(actionCalls, 0);
});
