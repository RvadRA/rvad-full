import { Router } from 'express';
import { db } from '../db/connection';
import { offlineBackupSnapshots, syncTasks, saleTransactions, products, customers, stockCorrectionLogs, securityAuditLogs, debtPayments, employees, businessExpenses, suppliers, categories } from '../db/schema';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { requireAuth } from '../middleware/requireAuth';
import { UserRole } from '../../src/types';


const router = Router();

// Preserve PostgreSQL diagnostics so sync conflicts can be fixed from the actual
// constraint/table error instead of the generic Drizzle "Failed query" wrapper.
const describeSyncError = (error: any): string => {
  const candidates = [error, error?.cause, error?.cause?.cause].filter(Boolean);
  const pgError = candidates.find((item: any) => item?.code || item?.constraint || item?.detail) || error;
  const parts = [
    pgError?.code ? `PostgreSQL ${pgError.code}` : '',
    pgError?.message || error?.message || 'Unknown database error',
    pgError?.constraint ? `constraint=${pgError.constraint}` : '',
    pgError?.table ? `table=${pgError.table}` : '',
    pgError?.detail ? `detail=${pgError.detail}` : '',
    pgError?.hint ? `hint=${pgError.hint}` : '',
  ].filter(Boolean);
  return parts.join(' | ').slice(0, 1800);
};

const syncAuditAction = (type: string, success: boolean) => {
  const labels: Record<string, string> = {
    PRODUCT_CREATE: 'Создание товара', PRODUCT_UPDATE: 'Изменение товара', PRODUCT_DELETE: 'Удаление товара',
    CATEGORY_CREATE: 'Создание категории', CATEGORY_UPDATE: 'Изменение категории', CATEGORY_DELETE: 'Удаление категории',
    CUSTOMER_CREATE: 'Создание клиента', CUSTOMER_UPDATE: 'Изменение клиента', CUSTOMER_DELETE: 'Удаление клиента',
    SUPPLIER_CREATE: 'Создание поставщика', SUPPLIER_UPDATE: 'Изменение поставщика', SUPPLIER_DELETE: 'Удаление поставщика',
    STOCK_CORRECTION: 'Корректировка остатка', GOODS_RECEIPT: 'Приход товара',
    SALE_TRANSACTION: 'Продажа', DEBT_PAYMENT: 'Погашение долга',
    EXPENSE_CREATE: 'Создание расхода', EXPENSE_UPDATE: 'Изменение расхода', EXPENSE_DELETE: 'Удаление расхода',
  };
  return `${labels[type] || type}: ${success ? 'синхронизировано' : 'ошибка синхронизации'}`;
};

const writeSyncAudit = async (task: any, taskId: string, user: any, success: boolean, error?: string) => {
  const safePayload = task?.payload && typeof task.payload === 'object' ? task.payload : {};
  const subject = safePayload.name || safePayload.productName || safePayload.customerName || safePayload.company || safePayload.id || '';
  const details = [
    `Операция: ${task?.type || 'UNKNOWN'}`,
    subject ? `Объект: ${String(subject).slice(0, 180)}` : '',
    `ID операции: ${taskId}`,
    success ? 'Результат: данные подтверждены сервером.' : `Причина: ${String(error || 'Неизвестная ошибка').slice(0, 1000)}`,
  ].filter(Boolean).join(' | ');
  try {
    await db.insert(securityAuditLogs).values({
      id: `aud-sync-${taskId}`.slice(0, 255),
      timestamp: task?.timestamp ? new Date(task.timestamp) : new Date(),
      role: user?.role || UserRole.OWNER,
      userName: user?.name || 'Неизвестный сотрудник',
      action: syncAuditAction(String(task?.type || 'UNKNOWN'), success),
      details,
      severity: success ? 'INFO' : 'DANGER',
    }).onConflictDoNothing();
  } catch (auditError: any) {
    console.error('[AUDIT] Не удалось записать результат синхронизации:', auditError?.message || auditError);
  }
};

router.get('/backups/offline-snapshots', requireAuth([UserRole.OWNER, UserRole.ADMIN]), async (_req: any, res) => {
  try {
    const snapshots = await db.select().from(offlineBackupSnapshots);
    return res.json(snapshots);
  } catch (error: any) {
    console.error('[BACKUP] Failed to read offline device snapshots:', error?.message || error);
    return res.status(500).json({ error: 'Не удалось получить резервные копии офлайн-операций.' });
  }
});


// Preserve the device's IndexedDB queue and cached records on the server before
// reconnect synchronization can remove successfully replayed local tasks.
router.put('/backups/offline-snapshot', requireAuth(), async (req: any, res) => {
  try {
    const { deviceId, snapshot } = req.body || {};
    if (typeof deviceId !== 'string' || !/^[a-zA-Z0-9._:-]{8,128}$/.test(deviceId)) {
      return res.status(400).json({ error: 'Некорректный идентификатор устройства.' });
    }
    if (!snapshot || typeof snapshot !== 'object' || !Array.isArray(snapshot.queue)) {
      return res.status(400).json({ error: 'Некорректный снимок офлайн-данных.' });
    }
    const employeeId = req.user.id;
    const id = `${employeeId}:${deviceId}`;
    await db.insert(offlineBackupSnapshots).values({
      id, employeeId, deviceId, snapshot, updatedAt: new Date(),
    }).onConflictDoUpdate({
      target: offlineBackupSnapshots.id,
      set: { snapshot, updatedAt: new Date() },
    });
    return res.json({ ok: true, storedAt: new Date().toISOString() });
  } catch (error: any) {
    console.error('[BACKUP] Failed to store offline device snapshot:', error?.message || error);
    return res.status(500).json({ error: 'Не удалось сохранить резервную копию офлайн-данных.' });
  }
});


// GET all pending sync tasks
router.get('/pending', requireAuth(), async (req, res) => {
  try {
    const list = await db.select().from(syncTasks).where(eq(syncTasks.status, 'PENDING'));
    return res.json(list);
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
});

// POST resolve a task manually
router.post('/resolve/:id', requireAuth([UserRole.OWNER, UserRole.ADMIN]), async (req, res) => {
  const { id } = req.params;
  const { status } = req.body;
  if (status !== 'CONFLICT') {
    return res.status(400).json({ error: 'Tasks can only be marked as CONFLICT manually. RESOLVED requires server-confirmed execution.' });
  }
  try {
    await db.update(syncTasks).set({ status: 'CONFLICT' }).where(eq(syncTasks.id, id));
    return res.json({ success: true });
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
});

// POST session sync - handles queue processing
router.post('/session/sync', requireAuth(), async (req, res) => {
  const { tasks } = req.body;

  try {
    // Dynamically mark the current operator as online
    if ((req as any).user) {
      await db.update(employees)
        .set({ isOnline: true })
        .where(eq(employees.id, (req as any).user.id));
    }

    const results: any[] = [];
    // New local product IDs may collide with an existing server product by barcode.
    // Keep a batch-local mapping so the following receipt/correction updates the real row.
    const productIdRemap = new Map<string, string>();
    if (tasks && Array.isArray(tasks)) {
      let blockedByConflict = false;
      for (const task of tasks) {
        const taskId = task.id || `task-${Math.floor(1000 + Math.random() * 9000)}`;
        // A task already confirmed by the server stays resolved even if the device
        // is now signed in with a different employee role or an earlier task conflicts.
        const existingTask = await db.select().from(syncTasks).where(eq(syncTasks.id, taskId));
        if (existingTask.length > 0 && existingTask[0].status === 'RESOLVED') {
          // Rebuild barcode-based ID aliases on every retry. The product-create
          // task may already be RESOLVED while its following receipt is still queued.
          if (task.type === 'PRODUCT_CREATE' && task.payload?.id && task.payload?.barcode) {
            const canonicalProduct = await db.select({ id: products.id })
              .from(products)
              .where(eq(products.barcode, task.payload.barcode));
            if (canonicalProduct.length > 0) {
              productIdRemap.set(task.payload.id, canonicalProduct[0].id);
            }
          }
          results.push({ taskId, status: 'RESOLVED', duplicate: true });
          continue;
        }
        if (blockedByConflict) {
          results.push({ taskId, status: 'PENDING', error: 'BLOCKED_BY_PREVIOUS_CONFLICT' });
          continue;
        }

        const role = (req as any).user?.role as UserRole;
        const adminRoles = [UserRole.OWNER, UserRole.ADMIN];
        const salesRoles = [...adminRoles, UserRole.CASHIER];
        const warehouseRoles = [...adminRoles, UserRole.WAREHOUSE];
        const allowed =
          (['SALE_TRANSACTION', 'DEBT_PAYMENT'].includes(task.type) && salesRoles.includes(role)) ||
          (['STOCK_CORRECTION', 'GOODS_RECEIPT', 'PRODUCT_CREATE', 'PRODUCT_UPDATE'].includes(task.type) && warehouseRoles.includes(role)) ||
          (['CATEGORY_CREATE', 'CATEGORY_UPDATE', 'CATEGORY_DELETE', 'EXPENSE_UPDATE', 'EXPENSE_DELETE', 'CUSTOMER_DELETE', 'SUPPLIER_DELETE'].includes(task.type) && adminRoles.includes(role)) ||
          (['EXPENSE_CREATE', 'CUSTOMER_CREATE', 'CUSTOMER_UPDATE', 'SUPPLIER_CREATE', 'SUPPLIER_UPDATE'].includes(task.type));
        if (!allowed) {
          results.push({ taskId, status: 'CONFLICT', error: 'OPERATION_NOT_ALLOWED_FOR_CURRENT_ROLE' });
          blockedByConflict = true;
          continue;
        }

        // Atomically create the task if it does not exist. A device can submit the
        // same IndexedDB batch more than once (for example, overlapping retry triggers).
        // Never let a duplicate primary-key race abort the entire sync request.
        try {
          if (existingTask.length === 0) {
            await db.insert(syncTasks).values({
              id: taskId,
              type: task.type,
              payload: task.payload,
              timestamp: task.timestamp ? new Date(task.timestamp) : new Date(),
              status: 'PENDING',
            }).onConflictDoNothing({ target: syncTasks.id });
          }

          // Claim the task with one conditional UPDATE. Only one concurrent request
          // can move PENDING/CONFLICT to PROCESSING; other requests leave it queued.
          const claimedTask = await db.update(syncTasks)
            .set({ status: 'PROCESSING' })
            .where(and(
              eq(syncTasks.id, taskId),
              inArray(syncTasks.status, ['PENDING', 'CONFLICT']),
            ))
            .returning({ id: syncTasks.id });
          if (claimedTask.length === 0) {
            const latestTask = await db.select({ status: syncTasks.status }).from(syncTasks).where(eq(syncTasks.id, taskId));
            results.push({ taskId, status: latestTask[0]?.status === 'RESOLVED' ? 'RESOLVED' : 'PENDING', duplicate: true });
            continue;
          }

          // Run conflict resolution rules
          const resolveResult = await db.transaction(async (tx) => {
            if (task.type === 'SALE_TRANSACTION') {
              const sale = task.payload;
              const saleTotals = [sale?.totalPriceBuy, sale?.totalBeforeDiscount, sale?.totalDiscount, sale?.finalPrice, sale?.paidCash ?? 0, sale?.paidCard ?? 0, sale?.paidDebt ?? 0];
              if (!sale?.id || !Array.isArray(sale.items) || sale.items.length === 0 ||
                  !['CASH', 'CARD', 'DEBT', 'SPLIT'].includes(sale.paymentMethod) ||
                  (sale.paymentMethod === 'DEBT' && !sale.customerId) ||
                  saleTotals.some(value => !Number.isFinite(value) || value < 0 || Math.round(value * 100) !== value * 100)) {
                throw new Error('INVALID_SALE_TRANSACTION_PAYLOAD');
              }
              for (const item of sale.items) {
                if (!item?.productId || !Number.isSafeInteger(item.quantity) || item.quantity <= 0 ||
                    !Number.isFinite(item.priceBuy) || item.priceBuy < 0 || Math.round(item.priceBuy * 100) !== item.priceBuy * 100 ||
                    !Number.isFinite(item.priceSell) || item.priceSell < 0 || Math.round(item.priceSell * 100) !== item.priceSell * 100 ||
                    !Number.isFinite(item.discountPercent) || item.discountPercent < 0 || item.discountPercent > 100) {
                  throw new Error('INVALID_SALE_ITEM_PAYLOAD');
                }
              }

              // The receipt ID is the operation-level idempotency key. Check it before
              // stock validation so a retry of an already committed receipt always resolves.
              const insertedSale = await tx.insert(saleTransactions).values({
                ...sale,
                timestamp: new Date(sale.timestamp),
                synced: true,
                status: 'delivered',
              }).onConflictDoNothing({ target: saleTransactions.id }).returning({ id: saleTransactions.id });

              if (insertedSale.length === 0) {
                await tx.update(syncTasks).set({ status: 'RESOLVED' }).where(eq(syncTasks.id, taskId));
                return { taskId, status: 'RESOLVED', duplicate: true };
              }

              // Decrement stock atomically. Concurrent sales cannot both consume the
              // same final units, and a failed decrement rolls the receipt insert back.
              for (let index = 0; index < sale.items.length; index += 1) {
                const item = sale.items[index];
                const updatedProducts = await tx.update(products)
                  .set({ stock: sql`${products.stock} - ${item.quantity}` })
                  .where(sql`${products.id} = ${item.productId} AND ${products.stock} >= ${item.quantity}`)
                  .returning({ stock: products.stock, name: products.name });
                if (updatedProducts.length === 0) {
                  throw new Error('CONFLICT_NEGATIVE_STOCK');
                }
                const updatedProduct = updatedProducts[0];
                const oldStock = updatedProduct.stock + item.quantity;

                await tx.insert(stockCorrectionLogs).values({
                  id: `offline-sale-${sale.id}-${index}`,
                  productId: item.productId,
                  productName: updatedProduct.name,
                  oldStock,
                  newStock: updatedProduct.stock,
                  type: 'SALE',
                  timestamp: new Date(sale.timestamp),
                  notes: `Синхронизация офлайн-чека #${sale.id.split('-').pop()?.toUpperCase() || sale.id.toUpperCase()}`,
                  cashierName: sale.cashierName || 'Offline Cashier',
                });
              }

              // Atomic increment prevents concurrent sales from overwriting each other's debt.
              if (sale.customerId && (sale.paymentMethod === 'DEBT' || sale.paidDebt > 0)) {
                const addDebt = sale.paymentMethod === 'DEBT' ? sale.finalPrice : sale.paidDebt;
                if (!Number.isSafeInteger(addDebt) || addDebt < 0) throw new Error('INVALID_SALE_DEBT_AMOUNT');
                if (addDebt > 0) {
                  const customer = await tx.select({ debt: customers.debt, debtLimit: customers.debtLimit })
                    .from(customers).where(eq(customers.id, sale.customerId));
                  if (customer.length === 0) throw new Error('CUSTOMER_NOT_FOUND');
                  if (customer[0].debt + addDebt > customer[0].debtLimit) {
                    throw new Error('DEBT_LIMIT_EXCEEDED');
                  }
                  const updatedCustomer = await tx.update(customers)
                    .set({ debt: sql`${customers.debt} + ${addDebt}` })
                    .where(sql`${customers.id} = ${sale.customerId} AND ${customers.debt} + ${addDebt} <= ${customers.debtLimit}`)
                    .returning({ id: customers.id });
                  if (updatedCustomer.length === 0) throw new Error('DEBT_LIMIT_EXCEEDED');
                }
              }

              await tx.insert(securityAuditLogs).values({
                id: `aud-offline-sale-${sale.id}`,
                timestamp: new Date(sale.timestamp),
                role,
                userName: sale.cashierName || 'Offline Cashier',
                action: 'Офлайн-продажа синхронизирована',
                details: `Синхронизирован чек #${sale.id.split('-').pop()?.toUpperCase() || sale.id.toUpperCase()} на сумму ${sale.finalPrice}.`,
                severity: 'INFO',
              });
              await tx.update(syncTasks).set({ status: 'RESOLVED' }).where(eq(syncTasks.id, taskId));
              return { taskId, status: 'RESOLVED', duplicate: false };
            } else if (task.type === 'DEBT_PAYMENT') {
              const payment = task.payload;
              if (!payment?.id || !payment.customerId || !Number.isSafeInteger(payment.amount) || payment.amount <= 0) {
                throw new Error('INVALID_DEBT_PAYMENT_PAYLOAD');
              }
              const cust = await tx.select().from(customers).where(eq(customers.id, payment.customerId));
              if (cust.length === 0) throw new Error('CUSTOMER_NOT_FOUND');
              // Insert first with a unique payment ID. Only the transaction that inserts it may reduce debt.
              const inserted = await tx.insert(debtPayments).values({
                ...payment,
                timestamp: new Date(payment.timestamp),
                synced: true,
              }).onConflictDoNothing({ target: debtPayments.id }).returning({ id: debtPayments.id });
              if (inserted.length > 0) {
                const updatedCustomer = await tx.update(customers)
                  .set({ debt: sql`GREATEST(${customers.debt} - ${payment.amount}, 0)` })
                  .where(eq(customers.id, payment.customerId))
                  .returning({ debt: customers.debt });
                await tx.insert(securityAuditLogs).values({
                  id: `aud-offline-payment-${payment.id}`,
                  timestamp: new Date(payment.timestamp),
                  role,
                  userName: (req as any).user.name || 'Offline Sync',
                  action: 'Офлайн-погашение долга синхронизировано',
                  details: `Клиент ${payment.customerName || payment.customerId}: погашение ${payment.amount}. Остаток долга: ${updatedCustomer[0]?.debt ?? 'неизвестен'}.`,
                  severity: 'INFO',
                });
              }
              await tx.update(syncTasks).set({ status: 'RESOLVED' }).where(eq(syncTasks.id, taskId));
              return { taskId, status: 'RESOLVED', duplicate: inserted.length === 0 };

            } else if (task.type === 'STOCK_CORRECTION') {
              const corr = task.payload;
              if (!corr?.id || !corr.productId || !Number.isSafeInteger(corr.newStock) || corr.newStock < 0) {
                throw new Error('INVALID_STOCK_CORRECTION_PAYLOAD');
              }

              // Inventory count is an absolute, authoritative quantity, not a delta.
              // Lock the product row and record the actual server-side previous stock.
              // The device's oldStock can legitimately be stale after offline work or
              // another device's receipt/sale, so it must not reject a valid count.
              const canonicalProductId = productIdRemap.get(corr.productId) || corr.productId;
              const lockedProducts = await tx.select().from(products)
                .where(eq(products.id, canonicalProductId))
                .for('update');
              if (lockedProducts.length === 0) throw new Error('PRODUCT_NOT_FOUND');

              const claimed = await tx.insert(stockCorrectionLogs).values({
                ...corr,
                oldStock: lockedProducts[0].stock,
                timestamp: corr.timestamp ? new Date(corr.timestamp) : new Date(),
              }).onConflictDoNothing({ target: stockCorrectionLogs.id }).returning({ id: stockCorrectionLogs.id });
              if (claimed.length === 0) {
                await tx.update(syncTasks).set({ status: 'RESOLVED' }).where(eq(syncTasks.id, taskId));
                return { taskId, status: 'RESOLVED', duplicate: true };
              }

              const updated = await tx.update(products)
                .set({ stock: corr.newStock })
                .where(eq(products.id, canonicalProductId))
                .returning({ id: products.id, name: products.name });
              if (updated.length === 0) throw new Error('PRODUCT_NOT_FOUND');
              await tx.update(stockCorrectionLogs)
                .set({ productName: updated[0].name })
                .where(eq(stockCorrectionLogs.id, corr.id));
              await tx.update(syncTasks).set({ status: 'RESOLVED' }).where(eq(syncTasks.id, taskId));
              return { taskId, status: 'RESOLVED', duplicate: false };

            } else if (task.type === 'GOODS_RECEIPT') {
              const receipt = task.payload;
              const corr = receipt?.correction;
              if (corr?.productId && productIdRemap.has(corr.productId)) corr.productId = productIdRemap.get(corr.productId);
              const quantity = corr?.newStock - corr?.oldStock;
              if (!corr?.id || !corr.productId || !Number.isSafeInteger(corr.oldStock) || !Number.isSafeInteger(corr.newStock) || !Number.isSafeInteger(quantity) || quantity <= 0 || !receipt.supplierId || !Number.isSafeInteger(receipt.debtIncrease) || receipt.debtIncrease < 0) {
                throw new Error('INVALID_GOODS_RECEIPT_PAYLOAD');
              }
              const supplier = await tx.select({ id: suppliers.id }).from(suppliers).where(eq(suppliers.id, receipt.supplierId));
              if (supplier.length === 0) throw new Error('SUPPLIER_NOT_FOUND');

              // Claim the receipt log before side effects. Its unique ID makes concurrent
              // retries with different queue IDs idempotent as one atomic operation.
              const canonicalProductId = productIdRemap.get(corr.productId) || corr.productId;
              const claimed = await tx.insert(stockCorrectionLogs).values({
                ...corr,
                productId: canonicalProductId,
                timestamp: new Date(corr.timestamp),
              }).onConflictDoNothing({ target: stockCorrectionLogs.id }).returning({ id: stockCorrectionLogs.id });
              if (claimed.length === 0) {
                await tx.update(syncTasks).set({ status: 'RESOLVED' }).where(eq(syncTasks.id, taskId));
                return { taskId, status: 'RESOLVED', duplicate: true };
              }
              {
                const updated = await tx.update(products)
                  .set({ stock: sql`${products.stock} + ${quantity}` })
                  .where(eq(products.id, canonicalProductId))
                  .returning({ stock: products.stock, name: products.name });
                if (updated.length === 0) throw new Error('PRODUCT_NOT_FOUND');
                await tx.update(stockCorrectionLogs).set({
                  oldStock: updated[0].stock - quantity,
                  newStock: updated[0].stock,
                  productName: updated[0].name,
                }).where(eq(stockCorrectionLogs.id, corr.id));
                if (receipt.debtIncrease > 0) {
                  await tx.update(suppliers)
                    .set({ debt: sql`${suppliers.debt} + ${receipt.debtIncrease}` })
                    .where(eq(suppliers.id, receipt.supplierId));
                }
              }

              if (receipt.expense?.id) {
                const existingExpense = await tx.select().from(businessExpenses).where(eq(businessExpenses.id, receipt.expense.id));
                if (existingExpense.length === 0) {
                  await tx.insert(businessExpenses).values({
                    ...receipt.expense,
                    timestamp: new Date(receipt.expense.timestamp || task.timestamp),
                  });
                }
              }
              await tx.update(syncTasks).set({ status: 'RESOLVED' }).where(eq(syncTasks.id, taskId));
              return { taskId, status: 'RESOLVED', duplicate: claimed.length === 0 };

            } else if (task.type === 'EXPENSE_CREATE') {
              const expense = task.payload;
              if (!expense?.id || !expense.category || !Number.isFinite(expense.amount) || expense.amount <= 0 || !expense.date) {
                throw new Error('INVALID_EXPENSE_PAYLOAD');
              }
              const existingExpense = await tx.select().from(businessExpenses).where(eq(businessExpenses.id, expense.id));
              if (existingExpense.length === 0) {
                await tx.insert(businessExpenses).values({
                  ...expense,
                  timestamp: new Date(expense.timestamp || task.timestamp),
                });
              }
              await tx.update(syncTasks).set({ status: 'RESOLVED' }).where(eq(syncTasks.id, taskId));
              return { taskId, status: 'RESOLVED' };

            } else if (task.type === 'EXPENSE_UPDATE') {
              const expense = task.payload;
              if (!expense?.id || !expense.category || !Number.isFinite(expense.amount) || expense.amount <= 0 || !expense.date) {
                throw new Error('INVALID_EXPENSE_UPDATE_PAYLOAD');
              }
              const existingExpense = await tx.select().from(businessExpenses).where(eq(businessExpenses.id, expense.id));
              if (existingExpense.length === 0) throw new Error('EXPENSE_NOT_FOUND');
              await tx.update(businessExpenses).set({
                category: expense.category,
                amount: expense.amount,
                date: expense.date,
                notes: expense.notes ?? null,
              }).where(eq(businessExpenses.id, expense.id));
              await tx.update(syncTasks).set({ status: 'RESOLVED' }).where(eq(syncTasks.id, taskId));
              return { taskId, status: 'RESOLVED' };

            } else if (task.type === 'EXPENSE_DELETE') {
              const expenseId = task.payload?.id;
              if (!expenseId) throw new Error('INVALID_EXPENSE_DELETE_PAYLOAD');
              await tx.delete(businessExpenses).where(eq(businessExpenses.id, expenseId));
              await tx.update(syncTasks).set({ status: 'RESOLVED' }).where(eq(syncTasks.id, taskId));
              return { taskId, status: 'RESOLVED' };

            } else if (task.type === 'CUSTOMER_CREATE') {
              const cust = task.payload;
              if (!cust?.id || !cust.name || !cust.phone) throw new Error('INVALID_CUSTOMER_PAYLOAD');
              await tx.insert(customers).values({
                id: cust.id, name: cust.name, phone: cust.phone,
                telegramChatId: cust.telegramChatId ?? null,
                debt: 0, debtLimit: cust.debtLimit ?? 50000,
                discountPercent: cust.discountPercent ?? 0, notes: cust.notes ?? null,
              }).onConflictDoNothing({ target: customers.id });
              await tx.update(syncTasks).set({ status: 'RESOLVED' }).where(eq(syncTasks.id, taskId));
              return { taskId, status: 'RESOLVED' };

            } else if (task.type === 'CUSTOMER_UPDATE') {
              const cust = task.payload;
              if (!cust?.id) throw new Error('INVALID_CUSTOMER_UPDATE_PAYLOAD');
              const updated = await tx.update(customers).set({
                name: cust.name, phone: cust.phone,
                telegramChatId: cust.telegramChatId ?? null,
                debtLimit: cust.debtLimit, discountPercent: cust.discountPercent,
                notes: cust.notes ?? null,
              }).where(eq(customers.id, cust.id)).returning({ id: customers.id });
              if (updated.length === 0) throw new Error('CUSTOMER_NOT_FOUND');
              await tx.update(syncTasks).set({ status: 'RESOLVED' }).where(eq(syncTasks.id, taskId));
              return { taskId, status: 'RESOLVED' };

            } else if (task.type === 'CUSTOMER_DELETE') {
              const id = task.payload?.id;
              if (!id) throw new Error('INVALID_CUSTOMER_DELETE_PAYLOAD');
              await tx.delete(customers).where(eq(customers.id, id));
              await tx.update(syncTasks).set({ status: 'RESOLVED' }).where(eq(syncTasks.id, taskId));
              return { taskId, status: 'RESOLVED' };

            } else if (task.type === 'SUPPLIER_CREATE') {
              const supplier = task.payload;
              if (!supplier?.id || !supplier.name || !supplier.phone || !supplier.company) throw new Error('INVALID_SUPPLIER_PAYLOAD');
              await tx.insert(suppliers).values({
                id: supplier.id, name: supplier.name, phone: supplier.phone,
                company: supplier.company, debt: 0,
              }).onConflictDoNothing({ target: suppliers.id });
              await tx.update(syncTasks).set({ status: 'RESOLVED' }).where(eq(syncTasks.id, taskId));
              return { taskId, status: 'RESOLVED' };

            } else if (task.type === 'SUPPLIER_UPDATE') {
              const supplier = task.payload;
              if (!supplier?.id) throw new Error('INVALID_SUPPLIER_UPDATE_PAYLOAD');
              const updated = await tx.update(suppliers).set({
                name: supplier.name, phone: supplier.phone, company: supplier.company,
              }).where(eq(suppliers.id, supplier.id)).returning({ id: suppliers.id });
              if (updated.length === 0) throw new Error('SUPPLIER_NOT_FOUND');
              await tx.update(syncTasks).set({ status: 'RESOLVED' }).where(eq(syncTasks.id, taskId));
              return { taskId, status: 'RESOLVED' };

            } else if (task.type === 'SUPPLIER_DELETE') {
              const id = task.payload?.id;
              if (!id) throw new Error('INVALID_SUPPLIER_DELETE_PAYLOAD');
              await tx.delete(suppliers).where(eq(suppliers.id, id));
              await tx.update(syncTasks).set({ status: 'RESOLVED' }).where(eq(syncTasks.id, taskId));
              return { taskId, status: 'RESOLVED' };

            } else if (task.type === 'CATEGORY_CREATE') {
              const category = task.payload;
              if (!category?.id || !category.name?.trim()) throw new Error('INVALID_CATEGORY_PAYLOAD');
              await tx.insert(categories).values({
                id: category.id, name: category.name.trim(), skuPrefix: category.skuPrefix ?? null,
              }).onConflictDoNothing({ target: categories.id });
              await tx.update(syncTasks).set({ status: 'RESOLVED' }).where(eq(syncTasks.id, taskId));
              return { taskId, status: 'RESOLVED' };

            } else if (task.type === 'CATEGORY_UPDATE') {
              const category = task.payload;
              if (!category?.id || !category.name?.trim()) throw new Error('INVALID_CATEGORY_UPDATE_PAYLOAD');
              const updated = await tx.update(categories).set({
                name: category.name.trim(), skuPrefix: category.skuPrefix ?? null,
              }).where(eq(categories.id, category.id)).returning({ id: categories.id });
              if (updated.length === 0) throw new Error('CATEGORY_NOT_FOUND');
              await tx.update(syncTasks).set({ status: 'RESOLVED' }).where(eq(syncTasks.id, taskId));
              return { taskId, status: 'RESOLVED' };

            } else if (task.type === 'CATEGORY_DELETE') {
              const id = task.payload?.id;
              if (!id) throw new Error('INVALID_CATEGORY_DELETE_PAYLOAD');
              await tx.delete(categories).where(eq(categories.id, id));
              await tx.update(syncTasks).set({ status: 'RESOLVED' }).where(eq(syncTasks.id, taskId));
              return { taskId, status: 'RESOLVED' };

            } else if (task.type === 'PRODUCT_CREATE') {
              const product = task.payload;
              if (!product?.id || !product.name || !product.barcode || !Number.isSafeInteger(product.stock) || product.stock < 0) {
                throw new Error('INVALID_PRODUCT_CREATE_PAYLOAD');
              }
              const insertedProduct = await tx.insert(products).values({
                ...product,
                imageUrl: product.imageUrl ?? null,
                priceWholesale: product.priceWholesale ?? null,
                supplierId: product.supplierId || null,
                responsibleEmployeeId: product.responsibleEmployeeId || null,
                originalPriceSell: product.originalPriceSell ?? null,
                isPromo: product.isPromo ?? false,
                promoLabel: product.promoLabel ?? null,
              }).onConflictDoNothing().returning({ id: products.id });

              if (insertedProduct.length === 0) {
                // A barcode may already belong to a server-side product created
                // before this device's offline catalog import. Reuse that row
                // rather than blocking every following receipt in the FIFO queue.
                const existingByBarcode = await tx.select({ id: products.id })
                  .from(products)
                  .where(eq(products.barcode, product.barcode));
                if (existingByBarcode.length === 0) {
                  throw new Error('PRODUCT_CREATE_CONFLICT: ID or unique constraint conflict; no matching barcode row was found.');
                }
                const canonicalId = existingByBarcode[0].id;
                productIdRemap.set(product.id, canonicalId);
                await tx.update(products).set({
                  name: product.name,
                  category: product.category,
                  sku: product.sku,
                  imageUrl: product.imageUrl ?? null,
                  priceBuy: product.priceBuy,
                  priceSell: product.priceSell,
                  priceWholesale: product.priceWholesale ?? null,
                  minStock: product.minStock,
                  unit: product.unit,
                  saleUnit: product.saleUnit || product.unit,
                  saleUnitQuantity: product.saleUnitQuantity || 1,
                  originalPriceSell: product.originalPriceSell ?? null,
                  isPromo: product.isPromo ?? false,
                  promoLabel: product.promoLabel ?? null,
                }).where(eq(products.id, canonicalId));
              }
              await tx.update(syncTasks).set({ status: 'RESOLVED' }).where(eq(syncTasks.id, taskId));
              return { taskId, status: 'RESOLVED', duplicate: insertedProduct.length === 0 };

            } else if (task.type === 'PRODUCT_UPDATE') {
              const product = task.payload;
              if (!product?.id || !product.name || !product.barcode) {
                throw new Error('INVALID_PRODUCT_UPDATE_PAYLOAD');
              }
              const updated = await tx.update(products).set({
                name: product.name,
                barcode: product.barcode,
                category: product.category,
                sku: product.sku,
                imageUrl: product.imageUrl ?? null,
                priceBuy: product.priceBuy,
                priceSell: product.priceSell,
                priceWholesale: product.priceWholesale ?? null,
                minStock: product.minStock,
                unit: product.unit,
                saleUnit: product.saleUnit || product.unit,
                saleUnitQuantity: product.saleUnitQuantity || 1,
                purchasePackageName: product.purchasePackageName || null,
                purchasePackageSaleUnitCount: product.purchasePackageName ? (product.purchasePackageSaleUnitCount ?? null) : null,
                purchasePackagePrice: product.purchasePackageName ? (product.purchasePackagePrice ?? null) : null,
                supplierId: product.supplierId || null,
                responsibleEmployeeId: product.responsibleEmployeeId ?? null,
                originalPriceSell: product.originalPriceSell ?? null,
                isPromo: product.isPromo ?? false,
                promoLabel: product.promoLabel ?? null,
              }).where(eq(products.id, product.id)).returning({ id: products.id });
              if (updated.length === 0) throw new Error('PRODUCT_NOT_FOUND');
              await tx.update(syncTasks).set({ status: 'RESOLVED' }).where(eq(syncTasks.id, taskId));
              return { taskId, status: 'RESOLVED' };
            }

            return { taskId, status: 'PENDING' };
          });
          results.push(resolveResult);
          if (resolveResult.status === 'RESOLVED') {
            await writeSyncAudit(task, taskId, (req as any).user, true);
          }
        } catch (err: any) {
          const syncError = describeSyncError(err);
          console.error(`Offline sync conflict for task ${taskId}:`, syncError);
          await db.update(syncTasks).set({ status: 'CONFLICT' }).where(eq(syncTasks.id, taskId));
          await writeSyncAudit(task, taskId, (req as any).user, false, syncError);
          results.push({ taskId, status: 'CONFLICT', error: syncError });
          blockedByConflict = true;
        }
      }
    }

    // Return the latest synced state from DB to update client
    const dbCustomers = await db.select().from(customers);
    const dbDebtPayments = await db.select().from(debtPayments);

    return res.json({
      ok: true,
      tasksResults: results,
      customers: dbCustomers,
      debtPayments: dbDebtPayments,
    });
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
});

export default router;
