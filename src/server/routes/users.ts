import { Router } from 'express';
import { getPool } from '../db';
import { toClientUser } from './onboarding';

export const usersRouter = Router();

/**
 * EC-1/EC-2: the DB row is the source of truth for onboarding state.
 * AC-12: the response includes the computed point balance
 * (SUM of the user's point_ledger deltas).
 */
usersRouter.get('/:id', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'id must be a positive integer.' });
    return;
  }
  try {
    const result = await getPool().query(
      `SELECT u.id,
              u.display_name,
              u.gender,
              u.date_of_birth,
              u.weight_kg,
              u.height_cm,
              u.weekly_goal_km,
              u.is_onboarded,
              u.created_at,
              COALESCE(SUM(p.delta), 0)::int AS balance
         FROM users u
         LEFT JOIN point_ledger p ON p.user_id = u.id
        WHERE u.id = $1
        GROUP BY u.id`,
      [id],
    );
    if (result.rows.length === 0) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }
    res.status(200).json(toClientUser(result.rows[0]));
  } catch (error) {
    res.status(500).json({ error: 'Failed to load user.' });
    console.error('GET /api/users/:id failed:', error);
  }
});
