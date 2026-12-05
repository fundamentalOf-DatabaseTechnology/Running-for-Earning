const OrganizationMember = require('../models/OrganizationMember');

const ORG_ROLES = ['member', 'manager', 'owner'];
// Organization roles allowed to publish events on the club's behalf.
const EVENT_CREATOR_ORG_ROLES = ['owner', 'manager'];

const GLOBAL_EVENT_CREATOR_ROLES = ['admin', 'third_party'];

/** Approved membership of `userId`, or null. */
async function getApprovedMembership(organizationId, userId) {
  if (!organizationId || !userId) return null;

  return OrganizationMember.findOne({
    organizationId,
    userId,
    status: 'approved'
  });
}

/** True when the caller may administer this organization's roles. */
async function isOrganizationOwner(organizationId, userId) {
  const membership = await getApprovedMembership(organizationId, userId);
  return Boolean(membership) && membership.orgRole === 'owner';
}

/**
 * Global admins and third parties may always publish events; runners only for
 * an organization they own or manage.
 */
async function canCreateOrganizationEvent(user, organizationId) {
  if (!user) return false;
  if (GLOBAL_EVENT_CREATOR_ROLES.includes(user.role)) return true;
  if (!organizationId) return false;

  const membership = await getApprovedMembership(organizationId, user._id);
  return Boolean(membership) && EVENT_CREATOR_ORG_ROLES.includes(membership.orgRole);
}

module.exports = {
  ORG_ROLES,
  EVENT_CREATOR_ORG_ROLES,
  GLOBAL_EVENT_CREATOR_ROLES,
  getApprovedMembership,
  isOrganizationOwner,
  canCreateOrganizationEvent
};
