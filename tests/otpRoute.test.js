import { describe, it, expect, beforeEach, vi } from 'vitest';

const sendTransacEmailMock = vi.fn();
const setApiKeyMock = vi.fn();
const findOneMock = vi.fn();
const updateOneMock = vi.fn();
const createMock = vi.fn();

vi.mock('@getbrevo/brevo', () => ({
  TransactionalEmailsApi: class {
    setApiKey = setApiKeyMock;
    sendTransacEmail = sendTransacEmailMock;
  },
  TransactionalEmailsApiApiKeys: { apiKey: 0 },
  SendSmtpEmail: class {},
}));

vi.mock('@/lib/mongodb', () => ({ default: vi.fn(async () => ({})) }));
vi.mock('@/models/User', () => ({
  default: {
    findOne: (...args) => findOneMock(...args),
    updateOne: (...args) => updateOneMock(...args),
    create: (...args) => createMock(...args),
  },
}));
vi.mock('@/config/env', () => ({
  default: {
    brevoApiKey: 'test-brevo-key',
    brevoSenderEmail: 'noreply@example.com',
    appUrl: 'https://resume.example.com',
    isProduction: false,
  },
}));
vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

describe('POST /api/auth/otp', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sendTransacEmailMock.mockResolvedValue({});
    updateOneMock.mockResolvedValue({});
  });

  it('sends both HTML and plain-text email containing the 6-digit code and magic link', async () => {
    findOneMock.mockResolvedValueOnce(null);
    createMock.mockResolvedValueOnce({ _id: 'u1', email: 'test1@example.com' });

    const { POST } = await import('@/app/api/auth/otp/route');
    const res = await POST(
      new Request('http://localhost/api/auth/otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'Test1@Example.com' }),
      })
    );

    expect(res.status).toBe(200);
    expect(setApiKeyMock).toHaveBeenCalledWith(0, 'test-brevo-key');
    const mail = sendTransacEmailMock.mock.calls[0][0];
    expect(mail.to).toEqual([{ email: 'test1@example.com' }]);
    expect(mail.htmlContent).toMatch(/\/login\?email=test1%40example\.com&code=\d{6}/);
    expect(mail.textContent).toMatch(/login code is \d{6}/);
    expect(mail.textContent).toMatch(/\/login\?email=test1%40example\.com&code=\d{6}/);
  });

  it('restores previous OTP state and lifts cooldown when Brevo delivery fails', async () => {
    const prevExpiry = new Date(Date.now() + 300_000);
    const prevSentAt = new Date(Date.now() - 120_000);
    findOneMock.mockResolvedValue({
      _id: 'u2',
      email: 'retry@example.com',
      otp: 'prev-hash',
      otpExpires: prevExpiry,
      otpAttempts: 1,
      lastOtpSentAt: prevSentAt,
    });
    sendTransacEmailMock.mockRejectedValueOnce(new Error('brevo down'));

    const { POST } = await import('@/app/api/auth/otp/route');
    const failRes = await POST(
      new Request('http://localhost/api/auth/otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'retry@example.com' }),
      })
    );
    expect(failRes.status).toBe(500);

    // Second updateOne call restores the prior OTP and lastOtpSentAt
    expect(updateOneMock).toHaveBeenCalledTimes(2);
    expect(updateOneMock.mock.calls[1][1]).toEqual({
      $set: {
        otp: 'prev-hash',
        otpExpires: prevExpiry,
        otpAttempts: 1,
        lastOtpSentAt: prevSentAt,
      },
    });

    // Immediate retry is NOT blocked by the in-memory throttle
    sendTransacEmailMock.mockResolvedValueOnce({});
    const retryRes = await POST(
      new Request('http://localhost/api/auth/otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'retry@example.com' }),
      })
    );
    expect(retryRes.status).toBe(200);
  });
});
