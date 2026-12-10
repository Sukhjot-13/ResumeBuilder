import crypto from 'crypto';
import * as Brevo from '@getbrevo/brevo';
import dbConnect from '@/lib/mongodb';
import User from '@/models/User';
import { sha256 } from '@/lib/utils';
import { buildOtpThrottleKey } from '@/lib/clientIp';
import { OTP_CONFIG } from '@/lib/constants';
import env from '@/config/env';
import { logger } from '@/lib/logger';
import { ok, fail, withErrorHandler, readJson } from '@/lib/apiResponse';

const RESEND_COOLDOWN_MS = 60 * 1000; // 1 minute between OTP sends

// Best-effort in-memory throttle keyed on IP + email. Applies the SAME cooldown
// whether or not an account exists, so response differences can't be used to
// probe for registered addresses. (The DB-level cooldown below remains as the
// authoritative per-user guard.)
const recentRequests = new Map();

function pruneRecentRequests(now) {
  if (recentRequests.size < 1000) return;
  for (const [key, ts] of recentRequests) {
    if (now - ts > RESEND_COOLDOWN_MS) recentRequests.delete(key);
  }
}

export const POST = withErrorHandler(async (req) => {
  const parsed = await readJson(req);
  if (!parsed.ok) return parsed.response;
  const { email } = parsed.body || {};

  if (!email || typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return fail('A valid email is required', 400);
  }

  // Normalize casing/whitespace so Me@x.com and me@x.com are ONE account
  const normalizedEmail = email.trim().toLowerCase();

  const throttleKey = buildOtpThrottleKey(req, normalizedEmail);
  const now = Date.now();
  pruneRecentRequests(now);

  const lastRequest = recentRequests.get(throttleKey);
  if (lastRequest && now - lastRequest < RESEND_COOLDOWN_MS) {
    return fail('Please wait a moment before requesting a new code.', 429);
  }

  const otp = crypto.randomInt(100000, 1000000).toString();
  const otpExpires = new Date(Date.now() + OTP_CONFIG.EXPIRY_MS);

  await dbConnect();

  let user;
  let createdNewUser = false;
  let previousState = null;

  try {
    user = await User.findOne({ email: normalizedEmail });

    if (user) {
      // Resend cooldown — prevents email bombing / scripted requests
      if (user.lastOtpSentAt && now - user.lastOtpSentAt.getTime() < RESEND_COOLDOWN_MS) {
        recentRequests.set(throttleKey, now); // count it, keep responses uniform
        return fail('Please wait a moment before requesting a new code.', 429);
      }

      previousState = {
        otp: user.otp,
        otpExpires: user.otpExpires,
        otpAttempts: user.otpAttempts,
        lastOtpSentAt: user.lastOtpSentAt,
      };

      await User.updateOne(
        { _id: user._id },
        {
          $set: { otp: sha256(otp), otpExpires, lastOtpSentAt: new Date() },
          $unset: { otpAttempts: 1 },
        }
      );
    } else {
      user = await User.create({
        email: normalizedEmail,
        otp: sha256(otp),
        otpExpires,
        lastOtpSentAt: new Date(),
      });
      createdNewUser = true;
    }

    recentRequests.set(throttleKey, now);

    const apiInstance = new Brevo.TransactionalEmailsApi();
    apiInstance.setApiKey(Brevo.TransactionalEmailsApiApiKeys.apiKey, env.brevoApiKey);

    const sendSmtpEmail = new Brevo.SendSmtpEmail();

    sendSmtpEmail.subject = "Your login code for ATS-Friendly Resume Builder";
    const magicLink = `${env.appUrl}/login?email=${encodeURIComponent(normalizedEmail)}&code=${otp}`;
    const expiryMins = Math.round(OTP_CONFIG.EXPIRY_MS / 60000);
    sendSmtpEmail.htmlContent = `
<html>
  <body style="margin:0;padding:0;background-color:#f4f5f7;font-family:Arial,Helvetica,sans-serif;">
    <div style="max-width:520px;margin:0 auto;padding:32px 24px;">
      <div style="background-color:#ffffff;border-radius:12px;padding:32px;text-align:center;">
        <h1 style="font-size:20px;color:#111827;margin:0 0 8px;">ATS-Friendly Resume Builder</h1>
        <p style="font-size:14px;color:#6b7280;margin:0 0 24px;">Use the code below to sign in. It expires in ${expiryMins} minutes.</p>
        <div style="display:inline-block;background-color:#f3f4f6;border-radius:8px;padding:16px 32px;font-size:32px;font-weight:bold;letter-spacing:8px;color:#111827;">${otp}</div>
        <p style="margin:24px 0 0;"><a href="${magicLink}" style="display:inline-block;background-color:#4f46e5;color:#ffffff;text-decoration:none;font-size:14px;font-weight:bold;border-radius:8px;padding:12px 28px;">Sign in instantly</a></p>
        <p style="font-size:12px;color:#9ca3af;margin:24px 0 0;">If you didn't request this code, you can safely ignore this email.</p>
      </div>
    </div>
  </body>
</html>`;
    sendSmtpEmail.textContent = `Your ATS-Friendly Resume Builder login code is ${otp}. It expires in ${expiryMins} minutes.\n\nOr sign in instantly: ${magicLink}`;
    sendSmtpEmail.sender = { name: "ATS-Friendly Resume Builder", email: env.brevoSenderEmail };
    sendSmtpEmail.to = [{ email: normalizedEmail }];

    try {
      await apiInstance.sendTransacEmail(sendSmtpEmail);
    } catch (sendError) {
      // Delivery failed — lift the in-memory throttle and restore previous OTP
      // state so a transient Brevo error doesn't lock out the user for 60s.
      recentRequests.delete(throttleKey);
      try {
        if (user && previousState) {
          const $set = {};
          const $unset = {};
          for (const field of ['otp', 'otpExpires', 'otpAttempts', 'lastOtpSentAt']) {
            if (previousState[field] !== undefined && previousState[field] !== null) {
              $set[field] = previousState[field];
            } else {
              $unset[field] = 1;
            }
          }
          const update = {};
          if (Object.keys($set).length) update.$set = $set;
          if (Object.keys($unset).length) update.$unset = $unset;
          if (Object.keys(update).length) {
            await User.updateOne({ _id: user._id }, update);
          }
        } else if (user && createdNewUser) {
          await User.updateOne(
            { _id: user._id },
            { $unset: { otp: 1, otpExpires: 1, lastOtpSentAt: 1 } }
          );
        }
      } catch (restoreError) {
        logger.error('Failed to restore OTP state after send error', restoreError, {
          emailHash: sha256(normalizedEmail),
        });
      }
      throw sendError;
    }

    return ok(null);
  } catch (error) {
    logger.error('OTP sending error', error, { emailHash: sha256(normalizedEmail) });
    return fail('Failed to send OTP', 500);
  }
});
