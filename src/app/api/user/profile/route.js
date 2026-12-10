import dbConnect from '@/lib/mongodb';
import User from '@/models/User';
import Resume from '@/models/resume';
import ResumeMetadata from '@/models/resumeMetadata';
import { requirePermission, isPermissionError } from '@/lib/apiPermissionGuard';
import { getEffectivePermissionsDB } from '@/lib/accessControl';
import { resolveUserId } from '@/lib/apiKeyAuth';
import { PERMISSIONS } from '@/lib/constants';
import { RESUME_FIELD_SCHEMA } from '@/lib/resumeFields';
import { SubscriptionService } from '@/services/subscriptionService';
import { logger } from '@/lib/logger';
import { ok, fail, withErrorHandler, readJson } from '@/lib/apiResponse';

// Whitelist of fields returned to clients — never expose otp/otpExpires/customerId etc.
const PROFILE_FIELDS = (user) => ({
  id: user._id,
  email: user.email,
  name: user.name,
  dateOfBirth: user.dateOfBirth,
  mainResume: user.mainResume,
  creditsUsed: user.creditsUsed || 0,
  role: user.role,
  // Real billing fields so the UI never has to guess
  subscriptionId: user.subscriptionId || null,
  subscriptionStatus: user.subscriptionStatus || 'none',
  subscriptionExpiresAt: user.subscriptionExpiresAt || null,
});

const NO_STORE_HEADER = 'no-store';

function withNoStore(response) {
  response.headers.set('Cache-Control', NO_STORE_HEADER);
  return response;
}

async function buildProfilePayload(user) {
  // Server-computed remaining credits + authoritative effective capabilities
  const [limit, authState] = await Promise.all([
    SubscriptionService.getLimit(user),
    getEffectivePermissionsDB(user),
  ]);
  return {
    ...PROFILE_FIELDS(user),
    creditsRemaining: Number.isFinite(limit)
      ? Math.max(0, limit - (user.creditsUsed || 0))
      : null,
    capabilities: authState.capabilities,
    authorizationVersion: authState.authorizationVersion,
  };
}

export const GET = withErrorHandler(async (req) => {
  const { userId, error } = await resolveUserId(req);
  if (error) return error;

  await dbConnect();

  const permResult = await requirePermission(userId, PERMISSIONS.VIEW_OWN_PROFILE);
  if (isPermissionError(permResult)) return permResult.error;
  const { user } = permResult;

  const fullUser = await User.findById(user._id).populate({
    path: 'mainResume',
    populate: {
      path: 'metadata',
      model: 'ResumeMetadata',
    },
  });

  if (!fullUser) {
    logger.warn('User not found in GET /api/user/profile', { userId });
    return fail('User not found', 404);
  }

  return withNoStore(ok(await buildProfilePayload(fullUser)));
});

// Structural validation for resume content: every present section must match
// its schema type, and there must be some real resume signal (not just {}).
function isValidResumeContent(content) {
  if (typeof content !== 'object' || content === null || Array.isArray(content)) return false;

  for (const [sectionKey, section] of Object.entries(RESUME_FIELD_SCHEMA)) {
    const value = content[sectionKey];
    if (value === undefined || value === null) continue;
    if (section.type === 'object') {
      if (typeof value !== 'object' || Array.isArray(value)) return false;
    } else if (section.type === 'array') {
      if (!Array.isArray(value)) return false;
      if (value.some((item) => typeof item !== 'object' || item === null)) return false;
    }
  }

  const p = content.profile || {};
  const hasProfile = Boolean(p.full_name || p.generic_summary);
  const hasExperience = Array.isArray(content.work_experience) && content.work_experience.length > 0;
  const hasEducation = Array.isArray(content.education) && content.education.length > 0;
  const hasSkills = Array.isArray(content.skills) && content.skills.length > 0;
  return hasProfile || hasExperience || hasEducation || hasSkills;
}

export const PUT = withErrorHandler(async (req) => {
  const { userId, error } = await resolveUserId(req);
  if (error) return error;

  const parsed = await readJson(req);
  if (!parsed.ok) return parsed.response;
  const { mainResume, name, dateOfBirth } = parsed.body || {};

  if (name !== undefined && (typeof name !== 'string' || name.trim().length === 0 || name.length > 100)) {
    return fail('Invalid name', 400);
  }
  if (dateOfBirth !== undefined && dateOfBirth !== null && !/^\d{4}-\d{2}-\d{2}/.test(String(dateOfBirth))) {
    return fail('Invalid dateOfBirth format. Use YYYY-MM-DD.', 400);
  }

  await dbConnect();

  const user = await User.findById(userId);

  if (!user) {
    logger.warn('User not found in PUT /api/user/profile', { userId });
    return fail('User not found', 404);
  }

  const permResult = await requirePermission(userId, PERMISSIONS.EDIT_OWN_PROFILE);
  if (isPermissionError(permResult)) return permResult.error;

  // Handle mainResume update
  if (mainResume !== undefined && mainResume !== null) {
    if (!isValidResumeContent(mainResume)) {
      return fail('Invalid resume content structure', 400);
    }
    const previousMasterId = user.mainResume;
    const newResume = new Resume({
      userId: user._id,
      content: mainResume,
    });
    await newResume.save();
    user.mainResume = newResume._id;

    // Clean up the superseded master doc so repeated uploads don't accumulate
    // garbage — unless it also lives in the user's generated-resumes list.
    if (previousMasterId && String(previousMasterId) !== String(newResume._id)) {
      const stillReferenced = (user.generatedResumes || []).some(
        (id) => String(id) === String(previousMasterId)
      );
      if (!stillReferenced) {
        await Resume.deleteOne({ _id: previousMasterId, userId: user._id });
        await ResumeMetadata.deleteMany({ resumeId: previousMasterId });
        logger.info('Deleted superseded master resume', { userId, previousMasterId });
      }
    }
  }

  if (name !== undefined) user.name = name.trim();
  if (dateOfBirth !== undefined) user.dateOfBirth = dateOfBirth;

  await user.save();

  const updatedUser = await User.findById(user._id).populate({
    path: 'mainResume',
    populate: {
      path: 'metadata',
      model: 'ResumeMetadata',
    },
  });

  logger.info('Profile updated', { userId });
  const payload = await buildProfilePayload(updatedUser);
  return withNoStore(ok(payload));
});
