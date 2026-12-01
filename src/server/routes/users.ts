import { Router } from 'express';
import { getPool } from '../db';
import { toClientUser } from './onboarding';

export const usersRouter = Router();

/** FR-2.5 / EC-1: the DB row is the source of truth for onboarding state. */
usersRouter.get('/:id', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'id must be a positive integer.' });
    return;
  }
  try {
    const result = await getPool().query(
      `SELECT id, display_name, gender, date_of_birth, weight_kg,
              height_cm, weekly_goal_km, is_onboarded, created_at
         FROM users WHERE id = $1`,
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
