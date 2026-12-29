import { Router } from 'express';
import { db } from '../db/connection';
import { suppliers, businessExpenses } from '../db/schema';
import { eq, sql } from 'drizzle-orm';
import { requireAuth } from '../middleware/requireAuth';
import { UserRole } from '../../src/types';

const router = Router();

router.get('/', requireAuth(), async (req, res) => {
  try {
    const list = await db.select().from(suppliers);
    return res.json(list);
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
});

router.post('/', requireAuth(), async (req, res) => {
  try {
    const data = req.body;
    const id = data.id || `sup-${Math.floor(1000 + Math.random() * 9000)}`;
    const newSupplier = { ...data, id };
    await db.insert(suppliers).values(newSupplier);
    return res.json(newSupplier);
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
});

router.post('/:id/increment-debt', requireAuth([UserRole.OWNER, UserRole.ADMIN, UserRole.WAREHOUSE]), async (req, res) => {
  const { id } = req.params;
  const amount = Number(req.body?.amount);
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    return res.status(400).json({ error: 'Debt increment must be a positive whole number.' });
  }
  try {
    const updated = await db.update(suppliers)
      .set({ debt: sql`${suppliers.debt} + ${amount}` })
      .where(eq(suppliers.id, id))
      .returning();
    if (updated.length === 0) return res.status(404).json({ error: 'Supplier not found.' });
    return res.json(updated[0]);
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
});

router.post('/:id/repay', requireAuth([UserRole.OWNER, UserRole.ADMIN]), async (req, res) => {
  const { id } = req.params;
  const amount = Number(req.body?.amount);
  const expenseId = String(req.body?.expenseId || '');
  if (!Number.isSafeInteger(amount) || amount <= 0 || !expenseId) {
    return res.status(400).json({ error: 'A positive whole-number amount and expenseId are required.' });
  }
  try {
    const result = await db.transaction(async (tx) => {
      const existingExpense = await tx.select().from(businessExpenses).where(eq(businessExpenses.id, expenseId));
      if (existingExpense.length > 0) {
        const current = await tx.select().from(suppliers).where(eq(suppliers.id, id));
        if (current.length === 0) throw new Error('Supplier not found.');
        return { supplier: current[0], expense: existingExpense[0], duplicate: true };
      }
      const updated = await tx.update(suppliers)
        .set({ debt: sql`COALESCE(${suppliers.debt}, 0) - ${amount}` })
        .where(sql`${suppliers.id} = ${id} AND COALESCE(${suppliers.debt}, 0) >= ${amount}`)
        .returning();
      if (updated.length === 0) {
        const current = await tx.select().from(suppliers).where(eq(suppliers.id, id));
        if (current.length === 0) throw new Error('Supplier not found.');
        throw new Error('Payment exceeds current supplier debt or the debt has already been repaid.');
      }
      const expense = {
        id: expenseId,
        category: 'Закупка товара' as const,
        amount,
        date: new Date().toISOString().slice(0, 10),
        notes: `Погашение долга поставщику ${updated[0].company} (${updated[0].name}); supplierId=${id}; repaymentId=${expenseId}`,
        timestamp: new Date(),
      };
      const inserted = await tx.insert(businessExpenses).values(expense).returning();
      return { supplier: updated[0], expense: inserted[0], duplicate: false };
    });
    return res.json(result);
  } catch (error: any) {
    const message = error?.message || 'Supplier repayment failed.';
    const status = message === 'Supplier not found.' ? 404 : message.includes('exceeds current') ? 409 : 500;
    return res.status(status).json({ error: message });
  }
});

router.put('/:id', requireAuth(), async (req, res) => {
  const { id } = req.params;
  try {
    const data = req.body;
    await db.update(suppliers).set(data).where(eq(suppliers.id, id));
    return res.json({ success: true });
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
});

router.delete('/:id', requireAuth([UserRole.OWNER, UserRole.ADMIN]), async (req, res) => {
  const { id } = req.params;
  try {
    await db.delete(suppliers).where(eq(suppliers.id, id));
    return res.json({ success: true });
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
});

export default router;
