import { Router } from 'express';
import { db } from '../db/connection';
import { businessExpenses } from '../db/schema';
import { eq, and, gte, lte } from 'drizzle-orm';
import { requireAuth } from '../middleware/requireAuth';
import { UserRole } from '../../src/types';

const router = Router();

router.get('/', requireAuth(), async (req, res) => {
  const { from, to } = req.query;
  try {
    const conditions = [];
    if (from && typeof from === 'string' && from !== '') {
      conditions.push(gte(businessExpenses.date, from));
    }
    if (to && typeof to === 'string' && to !== '') {
      conditions.push(lte(businessExpenses.date, to));
    }

    const query = db.select().from(businessExpenses);
    const list = conditions.length > 0
      ? await query.where(and(...conditions))
      : await query;

    return res.json(list);
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
});

router.post('/', requireAuth(), async (req, res) => {
  try {
    const data = req.body;
    const id = data.id || `exp-${Math.floor(1000 + Math.random() * 9000)}`;
    const timestamp = data.timestamp ? new Date(data.timestamp) : new Date();
    
    const newExpense = {
      ...data,
      id,
      timestamp,
    };
    
    const inserted = await db.insert(businessExpenses).values(newExpense)
      .onConflictDoNothing({ target: businessExpenses.id })
      .returning();
    if (inserted.length > 0) return res.json(inserted[0]);
    const existing = await db.select().from(businessExpenses).where(eq(businessExpenses.id, id));
    if (existing.length === 0) return res.status(409).json({ error: 'Expense ID conflict.' });
    return res.json(existing[0]);
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
});

router.put('/:id', requireAuth([UserRole.OWNER, UserRole.ADMIN]), async (req, res) => {
  const { id } = req.params;
  const { category, amount, date, notes } = req.body;
  if (!category || !Number.isSafeInteger(amount) || amount <= 0 || !date) {
    return res.status(400).json({ error: 'A category, positive whole-number amount and date are required.' });
  }
  try {
    const updated = await db.update(businessExpenses).set({
      category,
      amount,
      date,
      notes: notes ?? null,
    }).where(eq(businessExpenses.id, id)).returning();
    if (updated.length === 0) return res.status(404).json({ error: 'Expense not found.' });
    return res.json(updated[0]);
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
});

router.delete('/:id', requireAuth([UserRole.OWNER, UserRole.ADMIN]), async (req, res) => {
  const { id } = req.params;
  try {
    await db.delete(businessExpenses).where(eq(businessExpenses.id, id));
    return res.json({ success: true });
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
});

export default router;
