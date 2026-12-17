import { Router } from 'express';
import { db } from '../db/connection';
import { products, customers, saleTransactions, stockCorrectionLogs, securityAuditLogs } from '../db/schema';
import { eq, sql } from 'drizzle-orm';
import { requireAuth } from '../middleware/requireAuth';
import { UserRole } from '../../src/types';

const router = Router();

// GET all sales transactions
router.get('/', requireAuth(), async (req, res) => {
  try {
    const list = await db.select().from(saleTransactions);
    return res.json(list);
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
});

// POST checkout transaction (Atomic)
router.post('/', requireAuth([UserRole.OWNER, UserRole.ADMIN, UserRole.CASHIER]), async (req, res) => {
  const {
    id,
    timestamp,
    cashierName,
    items,
    totalPriceBuy,
    totalBeforeDiscount,
    totalDiscount,
    finalPrice,
    paymentMethod,
    paidCash,
    paidCard,
    paidDebt,
    customerId,
    forceOverLimit
  } = req.body;

  const saleId = id || `sale-${Math.floor(10000 + Math.random() * 90000)}`;
  const moneyFields = [totalPriceBuy, totalBeforeDiscount, totalDiscount, finalPrice, paidCash ?? 0, paidCard ?? 0, paidDebt ?? 0];
  if (!Array.isArray(items) || items.length === 0 ||
      !['CASH', 'CARD', 'DEBT', 'SPLIT'].includes(paymentMethod) ||
      (paymentMethod === 'DEBT' && !customerId) ||
      moneyFields.some(value => !Number.isSafeInteger(value) || value < 0) ||
      items.some((item: any) =>
        !item?.productId ||
        !Number.isSafeInteger(item.quantity) || item.quantity <= 0 ||
        (item.baseQuantity !== undefined && (!Number.isSafeInteger(item.baseQuantity) || item.baseQuantity <= 0)) ||
        !Number.isSafeInteger(item.priceBuy) || item.priceBuy < 0 ||
        !Number.isSafeInteger(item.priceSell) || item.priceSell < 0 ||
        !Number.isFinite(item.discountPercent) || item.discountPercent < 0 || item.discountPercent > 100
      )) {
    return res.status(400).json({ error: 'INVALID_SALE_PAYLOAD' });
  }

  const saleTimestamp = timestamp ? new Date(timestamp) : new Date();
  const userRole = (req as any).user.role;
  const isPrivileged = userRole === UserRole.OWNER || userRole === UserRole.ADMIN;

  try {
    const resultTransaction = await db.transaction(async (tx) => {
      const newTransaction = {
        id: saleId,
        timestamp: saleTimestamp,
        cashierName: cashierName || (req as any).user.name || 'System',
        items,
        totalPriceBuy,
        totalBeforeDiscount,
        totalDiscount,
        finalPrice,
        paymentMethod,
        paidCash: paidCash || 0,
        paidCard: paidCard || 0,
        paidDebt: paidDebt || 0,
        customerId: customerId || null,
        synced: true,
        status: 'delivered' as const,
      };

      // Claim the receipt ID first. No stock or debt side effect is applied on a retry.
      const insertedSale = await tx.insert(saleTransactions).values(newTransaction)
        .onConflictDoNothing({ target: saleTransactions.id })
        .returning({ id: saleTransactions.id });
      if (insertedSale.length === 0) {
        const existing = await tx.select().from(saleTransactions).where(eq(saleTransactions.id, saleId));
        if (existing.length === 0) throw new Error('SALE_ID_CONFLICT');
        return existing[0];
      }

      if (customerId && (paymentMethod === 'DEBT' || (Number.isSafeInteger(paidDebt) && paidDebt > 0))) {
        const additionalDebt = paymentMethod === 'DEBT' ? finalPrice : paidDebt;
        const customer = await tx.select({ id: customers.id, debtLimit: customers.debtLimit }).from(customers)
          .where(eq(customers.id, customerId));
        if (customer.length === 0) throw new Error('Customer not found');

        if (additionalDebt > 0) {
          if (forceOverLimit && isPrivileged) {
            await tx.update(customers)
              .set({ debt: sql`${customers.debt} + ${additionalDebt}` })
              .where(eq(customers.id, customerId));
          } else {
            const updatedCustomer = await tx.update(customers)
              .set({ debt: sql`${customers.debt} + ${additionalDebt}` })
              .where(sql`${customers.id} = ${customerId} AND ${customers.debt} + ${additionalDebt} <= ${customers.debtLimit}`)
              .returning({ debt: customers.debt });
            if (updatedCustomer.length === 0) throw new Error('DEBT_LIMIT_EXCEEDED');
          }
        }
      }

      for (let index = 0; index < items.length; index += 1) {
        const item = items[index];
        const [productConfig] = await tx.select({ saleUnitQuantity: products.saleUnitQuantity }).from(products).where(eq(products.id, item.productId));
        if (!productConfig) throw new Error(`Product ${item.productId} not found`);
        const stockQuantity = item.baseQuantity ?? (item.quantity * (productConfig.saleUnitQuantity || 1));
        if (!Number.isSafeInteger(stockQuantity) || stockQuantity <= 0) throw new Error('INVALID_SALE_UNIT_QUANTITY');
        const updatedProducts = await tx.update(products)
          .set({ stock: sql`${products.stock} - ${stockQuantity}` })
          .where(sql`${products.id} = ${item.productId} AND ${products.stock} >= ${stockQuantity}`)
          .returning({ stock: products.stock, name: products.name });
        if (updatedProducts.length === 0) {
          const existingProduct = await tx.select({ id: products.id }).from(products).where(eq(products.id, item.productId));
          throw new Error(existingProduct.length === 0 ? `Product ${item.productId} not found` : 'CONFLICT_NEGATIVE_STOCK');
        }

        const updatedProduct = updatedProducts[0];
        await tx.insert(stockCorrectionLogs).values({
          id: `sale-${saleId}-${index}`,
          productId: item.productId,
          productName: updatedProduct.name,
          oldStock: updatedProduct.stock + stockQuantity,
          newStock: updatedProduct.stock,
          type: 'SALE',
          timestamp: saleTimestamp,
          notes: `Продажа по чеку #${saleId.split('-').pop()?.toUpperCase() || saleId.toUpperCase()}`,
          cashierName: newTransaction.cashierName,
        });
      }

      await tx.insert(securityAuditLogs).values({
        id: `aud-sale-${saleId}`,
        timestamp: saleTimestamp,
        role: userRole,
        userName: (req as any).user.name,
        action: 'Продажа проведена',
        details: `Пробит чек #${saleId.split('-').pop()?.toUpperCase() || saleId.toUpperCase()} на сумму ${finalPrice} руб. Способ оплаты: ${paymentMethod}.`,
        severity: 'INFO',
      });

      return newTransaction;
    });

    return res.json(resultTransaction);
  } catch (error: any) {
    // A concurrent retry with the same receipt ID returns the committed sale.
    const committedSale = await db.select().from(saleTransactions).where(eq(saleTransactions.id, saleId)).catch(() => []);
    if (committedSale.length > 0) return res.json(committedSale[0]);
    if (error.message === 'DEBT_LIMIT_EXCEEDED') {
      return res.status(400).json({ error: 'DEBT_LIMIT_EXCEEDED', description: 'Превышен лимит долга клиента.' });
    }
    if (error.message === 'CONFLICT_NEGATIVE_STOCK') {
      return res.status(409).json({ error: 'CONFLICT_NEGATIVE_STOCK', description: 'Недостаточно товара на складе.' });
    }
    return res.status(500).json({ error: error.message });
  }
});

// PATCH update order delivery status
router.patch('/:id/status', requireAuth(), async (req, res) => {
  const { id } = req.params;
  const { status } = req.body;

  if (!['processing', 'shipping', 'delivered', 'cancelled'].includes(status)) {
    return res.status(400).json({ error: 'Неверный статус заказа.' });
  }

  try {
    await db.update(saleTransactions)
      .set({ status })
      .where(eq(saleTransactions.id, id));

    return res.json({ success: true, status });
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
});

export default router;
