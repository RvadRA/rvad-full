import { Router } from 'express';
import { db } from '../db/connection';
import { debtPayments, customers, securityAuditLogs } from '../db/schema';
import { eq, sql } from 'drizzle-orm';
import { requireAuth } from '../middleware/requireAuth';
import { UserRole } from '../../src/types';

const router = Router();

router.get('/', requireAuth(), async (req, res) => {
  try {
    const list = await db.select().from(debtPayments);
    return res.json(list);
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
});

router.post('/', requireAuth([UserRole.OWNER, UserRole.ADMIN, UserRole.CASHIER]), async (req, res) => {
  const { id, customerId, customerName, amount, paymentMethod, timestamp } = req.body;
  
  if (!Number.isSafeInteger(amount) || amount <= 0 || !customerId || !['CASH', 'CARD'].includes(paymentMethod)) {
    return res.status(400).json({ error: 'A customer, a positive whole-number amount, and a valid payment method are required.' });
  }

  try {
    const paymentId = id || `pay-${Math.floor(10000 + Math.random() * 90000)}`;
    const paymentTimestamp = timestamp ? new Date(timestamp) : new Date();

    // Idempotency: a retry with the same payment ID must not reduce customer debt twice.
    const existingPayment = await db.select().from(debtPayments).where(eq(debtPayments.id, paymentId));
    if (existingPayment.length > 0) {
      return res.json(existingPayment[0]);
    }

    const result = await db.transaction(async (tx) => {
      const customerList = await tx.select({ id: customers.id }).from(customers).where(eq(customers.id, customerId));
      if (customerList.length === 0) throw new Error('Customer not found');

      const newPayment = {
        id: paymentId,
        customerId,
        customerName,
        amount,
        paymentMethod,
        timestamp: paymentTimestamp,
        synced: true,
      };

      // The unique payment ID is claimed before changing the balance. Concurrent retries
      // with the same ID therefore cannot apply the debt reduction twice.
      const inserted = await tx.insert(debtPayments).values(newPayment)
        .onConflictDoNothing({ target: debtPayments.id })
        .returning({ id: debtPayments.id });
      if (inserted.length === 0) {
        const existing = await tx.select().from(debtPayments).where(eq(debtPayments.id, paymentId));
        if (existing.length === 0) throw new Error('PAYMENT_ID_CONFLICT');
        return existing[0];
      }

      // Atomic decrement avoids lost updates when multiple cashiers collect payments concurrently.
      const updatedCustomer = await tx.update(customers)
        .set({ debt: sql`GREATEST(${customers.debt} - ${amount}, 0)` })
        .where(eq(customers.id, customerId))
        .returning({ debt: customers.debt });
      if (updatedCustomer.length === 0) throw new Error('Customer not found');

      await tx.insert(securityAuditLogs).values({
        id: `aud-${Date.now()}-${Math.floor(1000 + Math.random() * 9000)}`,
        timestamp: paymentTimestamp,
        role: (req as any).user.role,
        userName: (req as any).user.name,
        action: 'Долг погашен',
        details: `Клиент '${customerName}' внес ${amount} руб. (${paymentMethod}). Остаток долга: ${updatedCustomer[0].debt} руб.`,
        severity: 'INFO',
      });

      return newPayment;
    });

    return res.json(result);
  } catch (error: any) {
    // Handle a concurrent retry after another request committed the same payment ID.
    const committedPayment = id
      ? await db.select().from(debtPayments).where(eq(debtPayments.id, id)).catch(() => [])
      : [];
    if (committedPayment.length > 0) {
      return res.json(committedPayment[0]);
    }
    return res.status(500).json({ error: error.message });
  }
});

export default router;
