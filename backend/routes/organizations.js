const express = require('express');
const mongoose = require('mongoose');
const Organization = require('../models/Organization');
const OrganizationMember = require('../models/OrganizationMember');
const { requireAuth, requireRole } = require('../middleware/auth');
const { isOrganizationOwner } = require('../utils/organizationRoles');

const router = express.Router();

const DECISION_STATUSES = ['approved', 'rejected'];
// Owners cannot hand out ownership; the role endpoint only moves members between these.
const ASSIGNABLE_ORG_ROLES = ['member', 'manager'];

const isValidId = (id) => mongoose.isValidObjectId(id);

const parseOptionalText = (value) => (typeof value === 'string' ? value.trim() : undefined);

const canManage = (organization, user) =>
  user.role === 'admin' || String(organization.createdBy) === String(user._id);

// Keeps the member payload predictable: a populated user always exposes
// `avatarUrl` (null when unset) instead of the key disappearing entirely.
const toMemberPayload = (member) => {
  const user = member.userId;
  const isPopulated = user && typeof user === 'object' && user.username !== undefined;

  if (!isPopulated) {
    return {
      _id: member._id,
      status: member.status,
      orgRole: member.orgRole ?? 'member',
      joinedAt: member.joinedAt,
      userId: user
    };
  }

  return {
    _id: member._id,
    status: member.status,
    orgRole: member.orgRole ?? 'member',
    joinedAt: member.joinedAt,
    userId: {
      _id: user._id,
      username: user.username,
      avatarUrl: user.avatarUrl ?? null,
      ...(user.email === undefined ? {} : { email: user.email })
    }
  };
};

// GET /api/organizations — discovery list.
router.get('/', requireAuth, async (req, res) => {
  try {
    const organizations = await Organization.find()
      .sort({ createdAt: -1 })
      .populate('createdBy', 'username');

    const counts = await OrganizationMember.aggregate([
      { $match: { status: 'approved' } },
      { $group: { _id: '$organizationId', count: { $sum: 1 } } }
    ]);
    const countByOrganization = new Map(counts.map((row) => [String(row._id), row.count]));

    return res.json({
      organizations: organizations.map((organization) => ({
        ...organization.toJSON(),
        memberCount: countByOrganization.get(String(organization._id)) ?? 0
      }))
    });
  } catch (err) {
    console.error('List organizations error:', err);
    return res.status(500).json({ message: 'Failed to load organizations' });
  }
});

// POST /api/organizations — admin or third_party creates a club.
router.post('/', requireAuth, requireRole('admin', 'third_party'), async (req, res) => {
  const { name, description, logoUrl } = req.body || {};
  const trimmedName = typeof name === 'string' ? name.trim() : '';

  if (!trimmedName) {
    return res.status(400).json({ message: 'name is required' });
  }

  if (description !== undefined && description !== null && typeof description !== 'string') {
    return res.status(400).json({ message: 'description must be a string' });
  }

  if (logoUrl !== undefined && logoUrl !== null && typeof logoUrl !== 'string') {
    return res.status(400).json({ message: 'logoUrl must be a string' });
  }

  let organization;

  try {
    organization = await Organization.create({
      name: trimmedName,
      description: parseOptionalText(description),
      logoUrl: parseOptionalText(logoUrl),
      createdBy: req.user._id
    });

    await OrganizationMember.create({
      organizationId: organization._id,
      userId: req.user._id,
      status: 'approved',
      orgRole: 'owner'
    });

    return res.status(201).json({ organization });
  } catch (err) {
    // Never leave an organization whose creator is not a member.
    if (organization) {
      await Organization.deleteOne({ _id: organization._id }).catch(() => {});
    }
    console.error('Create organization error:', err);
    return res.status(500).json({ message: 'Failed to create organization' });
  }
});

// GET /api/organizations/:id — details, approved members and the caller's status.
router.get('/:id', requireAuth, async (req, res) => {
  if (!isValidId(req.params.id)) {
    return res.status(400).json({ message: 'Invalid organization id' });
  }

  try {
    const organization = await Organization.findById(req.params.id).populate(
      'createdBy',
      'username avatarUrl'
    );

    if (!organization) {
      return res.status(404).json({ message: 'Organization not found' });
    }

    const [members, myMembership] = await Promise.all([
      OrganizationMember.find({ organizationId: organization._id, status: 'approved' })
        .sort({ joinedAt: 1 })
        .populate('userId', 'username avatarUrl'),
      OrganizationMember.findOne({
        organizationId: organization._id,
        userId: req.user._id
      })
    ]);

    return res.json({
      organization,
      members: members.map(toMemberPayload),
      myStatus: myMembership?.status ?? null,
      myOrgRole: myMembership?.orgRole ?? null
    });
  } catch (err) {
    console.error('Get organization error:', err);
    return res.status(500).json({ message: 'Failed to load organization' });
  }
});

// POST /api/organizations/:id/join — runners request to join.
router.post('/:id/join', requireAuth, requireRole('runner'), async (req, res) => {
  if (!isValidId(req.params.id)) {
    return res.status(400).json({ message: 'Invalid organization id' });
  }

  try {
    const organization = await Organization.findById(req.params.id);

    if (!organization) {
      return res.status(404).json({ message: 'Organization not found' });
    }

    const existing = await OrganizationMember.findOne({
      organizationId: organization._id,
      userId: req.user._id
    });

    if (existing) {
      if (existing.status === 'approved') {
        return res.status(409).json({ message: 'You are already a member of this organization' });
      }

      if (existing.status === 'pending') {
        return res.status(409).json({ message: 'Your join request is already pending' });
      }

      // A rejected member may apply again.
      existing.status = 'pending';
      existing.joinedAt = new Date();
      await existing.save();

      return res.json({ member: existing });
    }

    const member = await OrganizationMember.create({
      organizationId: organization._id,
      userId: req.user._id,
      status: 'pending'
    });

    return res.status(201).json({ member });
  } catch (err) {
    if (err.code === 11000) {
      return res.status(409).json({ message: 'Your join request is already pending' });
    }
    console.error('Join organization error:', err);
    return res.status(500).json({ message: 'Failed to join organization' });
  }
});

// GET /api/organizations/:id/requests — pending requests for admins/creator.
router.get('/:id/requests', requireAuth, async (req, res) => {
  if (!isValidId(req.params.id)) {
    return res.status(400).json({ message: 'Invalid organization id' });
  }

  try {
    const organization = await Organization.findById(req.params.id);

    if (!organization) {
      return res.status(404).json({ message: 'Organization not found' });
    }

    if (!canManage(organization, req.user)) {
      return res
        .status(403)
        .json({ message: 'Only admins or the organization creator can view requests' });
    }

    const requests = await OrganizationMember.find({
      organizationId: organization._id,
      status: 'pending'
    })
      .sort({ joinedAt: 1 })
      .populate('userId', 'username email avatarUrl');

    return res.json({ requests: requests.map(toMemberPayload) });
  } catch (err) {
    console.error('List join requests error:', err);
    return res.status(500).json({ message: 'Failed to load join requests' });
  }
});

// PUT /api/organizations/:id/requests/:memberId — approve or reject a request.
router.put('/:id/requests/:memberId', requireAuth, async (req, res) => {
  const { status } = req.body || {};

  if (!isValidId(req.params.id) || !isValidId(req.params.memberId)) {
    return res.status(400).json({ message: 'Invalid organization or member id' });
  }

  if (!DECISION_STATUSES.includes(status)) {
    return res.status(400).json({ message: 'status must be "approved" or "rejected"' });
  }

  try {
    const organization = await Organization.findById(req.params.id);

    if (!organization) {
      return res.status(404).json({ message: 'Organization not found' });
    }

    if (!canManage(organization, req.user)) {
      return res
        .status(403)
        .json({ message: 'Only admins or the organization creator can review requests' });
    }

    const member = await OrganizationMember.findOneAndUpdate(
      { _id: req.params.memberId, organizationId: organization._id },
      { $set: { status } },
      { returnDocument: 'after' }
    ).populate('userId', 'username email avatarUrl');

    if (!member) {
      return res.status(404).json({ message: 'Membership request not found' });
    }

    return res.json({ member: toMemberPayload(member) });
  } catch (err) {
    console.error('Review join request error:', err);
    return res.status(500).json({ message: 'Failed to update membership request' });
  }
});

// PUT /api/organizations/:id/members/:memberId/role — owner (or global admin) promotes/demotes.
router.put('/:id/members/:memberId/role', requireAuth, async (req, res) => {
  const { orgRole } = req.body || {};

  if (!isValidId(req.params.id) || !isValidId(req.params.memberId)) {
    return res.status(400).json({ message: 'Invalid organization or member id' });
  }

  if (!ASSIGNABLE_ORG_ROLES.includes(orgRole)) {
    return res.status(400).json({ message: 'orgRole must be "member" or "manager"' });
  }

  try {
    const organization = await Organization.findById(req.params.id).select('_id');

    if (!organization) {
      return res.status(404).json({ message: 'Organization not found' });
    }

    const isGlobalAdmin = req.user.role === 'admin';
    if (!isGlobalAdmin && !(await isOrganizationOwner(organization._id, req.user._id))) {
      return res
        .status(403)
        .json({ message: 'Only the organization owner or an admin can change member roles' });
    }

    const member = await OrganizationMember.findOne({
      _id: req.params.memberId,
      organizationId: organization._id
    });

    if (!member) {
      return res.status(404).json({ message: 'Member not found in this organization' });
    }

    // The owner keeps the club administrable: their role can never be reassigned.
    if (member.orgRole === 'owner') {
      return res.status(400).json({ message: 'The organization owner role cannot be changed' });
    }

    member.orgRole = orgRole;
    await member.save();
    await member.populate('userId', 'username email avatarUrl');

    return res.json({ member: toMemberPayload(member) });
  } catch (err) {
    console.error('Update member role error:', err);
    return res.status(500).json({ message: 'Failed to update the member role' });
  }
});

// DELETE /api/organizations/:id/leave — remove the caller's membership.
router.delete('/:id/leave', requireAuth, async (req, res) => {
  if (!isValidId(req.params.id)) {
    return res.status(400).json({ message: 'Invalid organization id' });
  }

  try {
    const organization = await Organization.findById(req.params.id);

    if (!organization) {
      return res.status(404).json({ message: 'Organization not found' });
    }

    const removed = await OrganizationMember.findOneAndDelete({
      organizationId: organization._id,
      userId: req.user._id
    });

    if (!removed) {
      return res.status(404).json({ message: 'You are not a member of this organization' });
    }

    return res.json({ success: true, message: 'You have left the organization' });
  } catch (err) {
    console.error('Leave organization error:', err);
    return res.status(500).json({ message: 'Failed to leave organization' });
  }
});

module.exports = router;
