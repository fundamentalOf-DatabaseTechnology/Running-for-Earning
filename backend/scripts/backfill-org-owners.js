/**
 * One-off migration: make the creator of every existing organization its
 * `owner`, now that memberships carry an `orgRole`.
 *
 *   node scripts/backfill-org-owners.js
 *
 * Only existing membership rows are promoted; nothing is created, so a creator
 * who later left the club stays out. Safe to re-run.
 */
require('dotenv').config();
const mongoose = require('mongoose');
const Organization = require('../models/Organization');
const OrganizationMember = require('../models/OrganizationMember');

async function main() {
  await mongoose.connect(process.env.MONGODB_URI || process.env.MONGO_URI);
  console.log('Connected');

  const organizations = await Organization.find().select('_id name createdBy').lean();
  let promoted = 0;
  let alreadyOwner = 0;
  const missingMembership = [];

  for (const organization of organizations) {
    if (!organization.createdBy) {
      missingMembership.push(`${organization.name} (no creator)`);
      continue;
    }

    const membership = await OrganizationMember.findOne({
      organizationId: organization._id,
      userId: organization.createdBy
    });

    if (!membership) {
      missingMembership.push(organization.name);
      continue;
    }

    if (membership.orgRole === 'owner') {
      alreadyOwner += 1;
      continue;
    }

    membership.orgRole = 'owner';
    await membership.save();
    promoted += 1;
    console.log(`owner  ${organization.name}  ->  ${membership.userId}`);
  }

  console.log(`\nOrganizations scanned : ${organizations.length}`);
  console.log(`Promoted to owner     : ${promoted}`);
  console.log(`Already owner         : ${alreadyOwner}`);
  console.log(`No creator membership : ${missingMembership.length}`);
  for (const name of missingMembership) {
    console.log(`  - ${name}`);
  }

  await mongoose.disconnect();
}

main().catch(async (err) => {
  console.error('Backfill failed:', err);
  await mongoose.disconnect();
  process.exit(1);
});
