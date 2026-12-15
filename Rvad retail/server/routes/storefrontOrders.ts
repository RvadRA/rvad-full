/**
 * storefrontOrders.ts
 * Storefront order placement and order history endpoints.
 *
 * Routes:
 *   POST /api/storefront/orders  — place an order (full atomic DB transaction)
 *   GET  /api/storefront/orders  — get order history for the authenticated customer
 */

import { Router } from 'express';
import { db } from '../db/connection';
import {
  products,
  customers,
  saleTransactions,
  stockCorrectionLogs,
  securityAuditLogs,
  debtPayments,
  storefrontStockRequests,
} from '../db/schema';
import { and, desc, eq, gte, ne, sql } from 'drizzle-orm';
import jwt from 'jsonwebtoken';

const router = Router();
import { notifyOwnersOfNewOrder, notifyOwnersOfStockRequest, notifyOwnersOfOrderCancellation, sendTelegramMessage } from '../telegram/internal';
import { requireAuth } from '../middleware/requireAuth';
import { UserRole } from '../../src/types';

const JWT_SECRET =
  process.env.JWT_SECRET ||
  '4f63c8a9134b22c7128d546ef81a4b6c321d54f67e89ab0c210d3e5b6c7a8d9e';

const CLIENT_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN_CLIENT;

// ─── Middleware: verify customer JWT ────────────────────────────────────────
function requireCustomerAuth(req: any, res: any, next: any) {
  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Требуется авторизация.' });
  }
  try {
    const token = authHeader.split(' ')[1];
    const decoded = jwt.verify(token, JWT_SECRET) as {
      customerId: string;
      name: string;
      phone: string;
    };
    req.customer = decoded;
    next();
  } catch {
    return res.status(401).json({ error: 'Токен недействителен или истёк.' });
  }
}

// ─── POST /api/storefront/orders ────────────────────────────────────────────
// Body: {
//   items: [{ productId, quantity }],
//   orderType: 'delivery' | 'pickup',
//   deliveryAddress?: string,
//   comment?: string,
//   paymentMethod?: 'CASH' | 'CARD' | 'DEBT',
// }
router.post('/', requireCustomerAuth, async (req: any, res) => {
  const {
    items,
    orderType = 'pickup',
    deliveryAddress,
    comment,
    paymentMethod = 'CASH',
  } = req.body;

  const { customerId, name } = req.customer;

  if (!items || !Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'Корзина пуста.' });
  }
  if (!['delivery', 'pickup'].includes(orderType)) {
    return res.status(400).json({ error: 'Некорректный тип получения заказа.' });
  }
  if (!['CASH', 'CARD', 'DEBT'].includes(paymentMethod)) {
    return res.status(400).json({ error: 'Некорректный способ оплаты.' });
  }
  if (orderType === 'delivery' && (typeof deliveryAddress !== 'string' || !deliveryAddress.trim())) {
    return res.status(400).json({ error: 'Укажите адрес доставки.' });
  }

  // Merge duplicate product rows and validate quantities before touching inventory.
  const quantityByProduct = new Map<string, number>();
  for (const item of items) {
    if (
      !item ||
      typeof item.productId !== 'string' ||
      !item.productId.trim() ||
      !Number.isSafeInteger(item.quantity) ||
      item.quantity < 1
    ) {
      return res.status(400).json({ error: 'В корзине есть товар с некорректным количеством.' });
    }
    const combined = (quantityByProduct.get(item.productId) || 0) + item.quantity;
    if (!Number.isSafeInteger(combined)) {
      return res.status(400).json({ error: 'Слишком большое количество товара.' });
    }
    quantityByProduct.set(item.productId, combined);
  }
  const normalizedItems = Array.from(quantityByProduct, ([productId, quantity]) => ({ productId, quantity }));

  try {
    const result = await db.transaction(async (tx) => {
      // 1. Load customer to get discount and check debt limit
      const customerList = await tx
        .select()
        .from(customers)
        .where(eq(customers.id, customerId));

      if (customerList.length === 0) {
        throw new Error('Клиент не найден.');
      }

      const customer = customerList[0];
      const discountPercent = customer.discountPercent || 0;

      // 2. Validate products and compute totals
      let totalPriceBuy = 0;
      let totalBeforeDiscount = 0;
      const enrichedItems: {
        productId: string;
        productName: string;
        quantity: number;
        priceBuy: number;
        priceSell: number;
        discountPercent: number;
        stockAtRequest: number;
      }[] = [];
      const unavailableItems: { productId: string; productName: string; quantity: number; stockAtRequest: number; priceSell: number }[] = [];

      for (const item of normalizedItems) {
        const { productId, quantity } = item;

        if (!productId || !quantity || quantity < 1) {
          throw new Error(`Некорректный товар: ${productId}`);
        }

        const prodList = await tx
          .select()
          .from(products)
          .where(eq(products.id, productId));

        if (prodList.length === 0) {
          throw new Error(`Товар ${productId} не найден.`);
        }

        const product = prodList[0];

        if (product.stock < quantity) {
          unavailableItems.push({ productId: product.id, productName: product.name, quantity, stockAtRequest: product.stock, priceSell: product.priceSell });
        }

        totalPriceBuy += product.priceBuy * quantity;
        totalBeforeDiscount += product.priceSell * quantity;

        enrichedItems.push({
          productId: product.id,
          productName: product.name,
          quantity,
          priceBuy: product.priceBuy,
          priceSell: product.priceSell,
          discountPercent,
          stockAtRequest: product.stock,
        });
      }

      // If the database stock is short, save a stock-check request instead of a sale.
      // Do not deduct inventory, update customer debt, or create a sale transaction.
      if (unavailableItems.length > 0) {
        const requestId = `sr-${Date.now()}-${Math.floor(100 + Math.random() * 900)}`;
        const totalPrice = enrichedItems.reduce((sum, item) => sum + item.priceSell * item.quantity, 0);
        const createdAt = new Date();
        await tx.insert(storefrontStockRequests).values({
          id: requestId,
          customerId,
          customerName: customer.name,
          customerPhone: customer.phone,
          items: enrichedItems.map(item => ({
            productId: item.productId,
            productName: item.productName,
            quantity: item.quantity,
            stockAtRequest: item.stockAtRequest,
            priceSell: item.priceSell,
          })),
          totalPrice,
          orderType,
          deliveryAddress: orderType === 'delivery' ? deliveryAddress : null,
          comment: comment || null,
          paymentMethod,
          status: 'PENDING',
          createdAt,
          updatedAt: createdAt,
        });
        await tx.insert(securityAuditLogs).values({
          id: `aud-${requestId}`,
          timestamp: createdAt,
          role: 'CASHIER',
          userName: `Storefront: ${name}`,
          action: 'Онлайн-заявка: требуется проверка наличия',
          details: `Заявка ${requestId}; клиент ${name}; товаров с недостаточным системным остатком: ${unavailableItems.map(item => item.productName).join(', ')}. Продажа и списание не выполнялись.`,
          severity: 'WARNING',
        });
        return {
          kind: 'stock_request' as const,
          orderId: requestId,
          finalPrice: totalPrice,
          itemCount: enrichedItems.length,
          orderType,
          paymentMethod,
          timestamp: createdAt.toISOString(),
          phoneNumber: customer.phone,
          customerName: customer.name,
          customerPhone: customer.phone,
          items: enrichedItems.map(item => ({ productId: item.productId, productName: item.productName, quantity: item.quantity, priceSell: item.priceSell, stockAtRequest: item.stockAtRequest })),
        };
      }

      const totalDiscount = Math.round((totalBeforeDiscount * discountPercent) / 100);
      const finalPrice = totalBeforeDiscount - totalDiscount;

      // 3. Handle DEBT payment — check limit
      if (paymentMethod === 'DEBT') {
        const newDebt = customer.debt + finalPrice;
        if (newDebt > customer.debtLimit) {
          throw new Error(
            `DEBT_LIMIT_EXCEEDED: лимит долга ${customer.debtLimit}, текущий долг ${customer.debt}, заказ ${finalPrice}`
          );
        }
        await tx
          .update(customers)
          .set({ debt: newDebt })
          .where(eq(customers.id, customerId));
      }

      // 4. Deduct stock + write correction logs
      for (const item of enrichedItems) {
        const prodSnapshot = await tx
          .select()
          .from(products)
          .where(eq(products.id, item.productId));

        const product = prodSnapshot[0];
        const stockUpdate = await tx
          .update(products)
          .set({ stock: sql`${products.stock} - ${item.quantity}` })
          .where(and(eq(products.id, item.productId), gte(products.stock, item.quantity)))
          .returning({ id: products.id, stock: products.stock });

        if (stockUpdate.length === 0) {
          throw new Error(`Недостаточно товара «${item.productName}» на складе. Обновите корзину и повторите заказ.`);
        }

        const newStock = stockUpdate[0].stock;
        const oldStock = newStock + item.quantity;

        await tx.insert(stockCorrectionLogs).values({
          id: `corr-sf-${Date.now()}-${Math.floor(Math.random() * 9999)}`,
          productId: item.productId,
          productName: item.productName,
          oldStock,
          newStock,
          type: 'SALE',
          notes: `Интернет-заказ клиента ${name} (${
            orderType === 'delivery' ? 'Доставка' : 'Самовывоз'
          })`,
          cashierName: `Storefront: ${name}`,
        });
      }

      // 5. Insert saleTransaction
      const saleId = `sf-${Date.now()}-${Math.floor(100 + Math.random() * 900)}`;
      const saleTimestamp = new Date();

      await tx.insert(saleTransactions).values({
        id: saleId,
        timestamp: saleTimestamp,
        cashierName: `Storefront: ${name}`,
        items: enrichedItems,
        totalPriceBuy,
        totalBeforeDiscount,
        totalDiscount,
        finalPrice,
        paymentMethod: paymentMethod as 'CASH' | 'CARD' | 'DEBT' | 'SPLIT',
        paidCash: paymentMethod === 'CASH' ? finalPrice : 0,
        paidCard: paymentMethod === 'CARD' ? finalPrice : 0,
        paidDebt: paymentMethod === 'DEBT' ? finalPrice : 0,
        customerId,
        synced: true,
        orderType: orderType as 'delivery' | 'pickup',
        deliveryAddress: orderType === 'delivery' ? deliveryAddress : null,
        comment,
      });

      // 6. Insert audit log
      await tx.insert(securityAuditLogs).values({
        id: `aud-sf-${Date.now()}-${Math.floor(1000 + Math.random() * 9000)}`,
        timestamp: saleTimestamp,
        role: 'CASHIER',
        userName: `Storefront: ${name}`,
        action: 'Онлайн-заказ принят',
        details: `Заказ #${saleId} от клиента ${name}. Сумма: ${finalPrice} руб. Тип: ${orderType}${
          deliveryAddress ? '. Адрес: ' + deliveryAddress : ''
        }`,
        severity: 'INFO',
      });

      return {
        kind: 'sale' as const,
        orderId: saleId,
        finalPrice,
        discountApplied: discountPercent,
        totalBeforeDiscount,
        totalDiscount,
        itemCount: enrichedItems.length,
        orderType,
        paymentMethod,
        timestamp: saleTimestamp.toISOString(),
        phoneNumber: customer.phone,
        items: enrichedItems.map(item => ({
          productId: item.productId,
          productName: item.productName,
          quantity: item.quantity,
          priceSell: item.priceSell
        }))
      };
    });

    if (result.kind === 'stock_request') {
      // Owner notification is independent from the customer bot binding.
      void notifyOwnersOfStockRequest(result);
      if (CLIENT_BOT_TOKEN) {
        const customerList = await db.select({ telegramChatId: customers.telegramChatId }).from(customers).where(eq(customers.id, customerId));
        const chatId = customerList[0]?.telegramChatId;
        if (chatId) {
          void sendTelegramMessage(CLIENT_BOT_TOKEN, Number(chatId),
            `📝 <b>Заявка принята!</b>\n\nНомер: <code>${result.orderId}</code>\nМы проверим наличие товаров и свяжемся с вами для подтверждения заказа. Пока заказ не подтверждён, оплачивать его не нужно.`);
        }
      }
      return res.status(202).json({ success: true, ...result, status: 'PENDING', requiresStockCheck: true, message: 'Заявка отправлена администратору для проверки наличия.' });
    }

    // Confirmed in-stock orders continue through the existing atomic sale flow.
    sendOrderNotification(result, name, customerId, deliveryAddress, comment, CLIENT_BOT_TOKEN);
    notifyOwnersOfNewOrder(result, name, deliveryAddress, comment);
    return res.status(201).json({ success: true, ...result, requiresStockCheck: false });
  } catch (error: any) {
    console.error('[storefrontOrders] POST error:', error.message);

    if (error.message?.startsWith('DEBT_LIMIT_EXCEEDED')) {
      return res
        .status(400)
        .json({ error: 'DEBT_LIMIT_EXCEEDED', description: error.message });
    }

    return res.status(500).json({ error: error.message });
  }
});

// Admin queue: customer requests waiting for physical stock verification.
router.get('/admin/stock-requests', requireAuth([UserRole.OWNER, UserRole.ADMIN]), async (req: any, res) => {
  try {
    const view = req.query.view === 'archive' ? 'archive' : 'pending';
    const requests = await db.select().from(storefrontStockRequests)
      .where(view === 'archive' ? ne(storefrontStockRequests.status, 'PENDING') : eq(storefrontStockRequests.status, 'PENDING'))
      .orderBy(desc(storefrontStockRequests.createdAt));
    return res.json(requests);
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
});

router.patch('/admin/stock-requests/:id', requireAuth([UserRole.OWNER, UserRole.ADMIN]), async (req: any, res) => {
  const { status, adminNote, itemAvailability } = req.body;
  if (!['CONFIRMED', 'REJECTED'].includes(status)) return res.status(400).json({ error: 'Статус должен быть CONFIRMED или REJECTED.' });
  if (status === 'CONFIRMED' && (!itemAvailability || typeof itemAvailability !== 'object')) return res.status(400).json({ error: 'Для каждого товара укажите наличие.' });

  try {
    if (status === 'REJECTED') {
      const rejected = await db.update(storefrontStockRequests)
        .set({ status: 'REJECTED', adminNote: typeof adminNote === 'string' ? adminNote.slice(0, 1000) : null, updatedAt: new Date() })
        .where(and(eq(storefrontStockRequests.id, req.params.id), eq(storefrontStockRequests.status, 'PENDING')))
        .returning();
      if (!rejected.length) return res.status(409).json({ error: 'Заявка уже обработана или не найдена. Обновите список.' });
      const request = rejected[0];
      const clientBotToken = process.env.TELEGRAM_BOT_TOKEN_CLIENT;
      if (clientBotToken) {
        const customer = await db.select({ telegramChatId: customers.telegramChatId }).from(customers).where(eq(customers.id, request.customerId));
        const chatId = customer[0]?.telegramChatId;
        if (chatId) void sendTelegramMessage(clientBotToken, Number(chatId), `🔔 <b>Обновление по заявке ${request.id}</b>\n\nК сожалению, заказ не оформлен: товара нет в наличии.`);
      }
      return res.json(request);
    }

    // Per-item confirmation: only items explicitly marked available are corrected into stock and sold.
    const result = await db.transaction(async (tx) => {
      const claimed = await tx.update(storefrontStockRequests)
        .set({ status: 'CONFIRMED', adminNote: typeof adminNote === 'string' ? adminNote.slice(0, 1000) : null, updatedAt: new Date() })
        .where(and(eq(storefrontStockRequests.id, req.params.id), eq(storefrontStockRequests.status, 'PENDING')))
        .returning();
      if (!claimed.length) {
        const existing = await tx.select().from(storefrontStockRequests).where(eq(storefrontStockRequests.id, req.params.id));
        if (!existing.length) throw new Error('Заявка не найдена.');
        throw new Error(existing[0].status === 'CONFIRMED' ? 'Заявка уже оформлена. Повторное списание запрещено.' : 'Заявка уже обработана.');
      }

      const request = claimed[0];
      const reviewedItems = request.items.map((item: any) => {
        const decision = itemAvailability[item.productId];
        if (decision !== true && decision !== false) throw new Error('Укажите наличие для товара «' + item.productName + '».');
        return { ...item, available: decision };
      });
      const availableItems = reviewedItems.filter((item: any) => item.available);
      const unavailableItems = reviewedItems.filter((item: any) => !item.available);
      if (availableItems.length === 0) throw new Error('Ни один товар не отмечен как имеющийся. Отклоните заявку или отметьте доступные позиции.');
      const customerRows = await tx.select().from(customers).where(eq(customers.id, request.customerId));
      if (!customerRows.length) throw new Error('Клиент заявки не найден.');
      const customer = customerRows[0];
      const discountPercent = customer.discountPercent || 0;
      const saleItems: { productId: string; productName: string; quantity: number; priceBuy: number; priceSell: number; discountPercent: number }[] = [];
      let totalPriceBuy = 0;
      let totalBeforeDiscount = 0;
      const saleTimestamp = new Date();

      for (const requestedItem of availableItems) {
        const productRows = await tx.select().from(products).where(eq(products.id, requestedItem.productId));
        if (!productRows.length) throw new Error(`Товар «${requestedItem.productName}» больше не найден в каталоге.`);
        const product = productRows[0];
        const quantity = requestedItem.quantity;
        const oldStock = product.stock;
        const correctedStock = oldStock + quantity;

        await tx.update(products).set({ stock: correctedStock }).where(eq(products.id, product.id));
        await tx.insert(stockCorrectionLogs).values({
          id: `corr-sr-in-${request.id}-${product.id}`,
          productId: product.id,
          productName: product.name,
          oldStock,
          newStock: correctedStock,
          type: 'CORRECTION',
          notes: `Корректировка остатка при оформлении интернет-заявки ${request.id}: +${quantity} шт.`,
          cashierName: 'Storefront order confirmation',
          timestamp: saleTimestamp,
        });

        const finalStock = correctedStock - quantity;
        await tx.update(products).set({ stock: finalStock }).where(eq(products.id, product.id));
        await tx.insert(stockCorrectionLogs).values({
          id: `corr-sr-out-${request.id}-${product.id}`,
          productId: product.id,
          productName: product.name,
          oldStock: correctedStock,
          newStock: finalStock,
          type: 'SALE',
          notes: `Списание ${quantity} шт. по интернет-заказу ${request.id} для клиента ${request.customerName}.`,
          cashierName: `Storefront: ${request.customerName}`,
          timestamp: saleTimestamp,
        });

        totalPriceBuy += product.priceBuy * quantity;
        totalBeforeDiscount += requestedItem.priceSell * quantity;
        saleItems.push({ productId: product.id, productName: product.name, quantity, priceBuy: product.priceBuy, priceSell: requestedItem.priceSell, discountPercent });
      }

      const totalDiscount = Math.round(totalBeforeDiscount * discountPercent / 100);
      const finalPrice = totalBeforeDiscount - totalDiscount;
      if (request.paymentMethod === 'DEBT') {
        const newDebt = customer.debt + finalPrice;
        if (newDebt > customer.debtLimit) throw new Error(`Недостаточно лимита долга. Текущий долг: ${customer.debt}; заказ: ${finalPrice}; лимит: ${customer.debtLimit}.`);
        await tx.update(customers).set({ debt: newDebt }).where(eq(customers.id, customer.id));
      }

      const saleId = `sf-${request.id}`;
      const unavailableSummary = unavailableItems.length ? 'Отсутствуют: ' + unavailableItems.map((item: any) => item.productName + ' (' + item.quantity + ' шт.)').join(', ') + '.' : '';
      await tx.insert(saleTransactions).values({
        id: saleId,
        timestamp: saleTimestamp,
        cashierName: `Storefront: ${request.customerName}`,
        items: saleItems,
        totalPriceBuy,
        totalBeforeDiscount,
        totalDiscount,
        finalPrice,
        paymentMethod: request.paymentMethod,
        paidCash: request.paymentMethod === 'CASH' ? finalPrice : 0,
        paidCard: request.paymentMethod === 'CARD' ? finalPrice : 0,
        paidDebt: request.paymentMethod === 'DEBT' ? finalPrice : 0,
        customerId: request.customerId,
        synced: true,
        orderType: request.orderType,
        deliveryAddress: request.deliveryAddress,
        comment: [request.comment, unavailableSummary].filter(Boolean).join(' · ') || undefined,
      });

      const completedNote = [typeof adminNote === 'string' ? adminNote.trim() : '', 'Продажа оформлена: ' + saleId, unavailableSummary].filter(Boolean).join(' · ').slice(0, 1000);
      const completed = await tx.update(storefrontStockRequests)
        .set({ items: reviewedItems, adminNote: completedNote, updatedAt: saleTimestamp })
        .where(eq(storefrontStockRequests.id, request.id))
        .returning();
      await tx.insert(securityAuditLogs).values({
        id: `aud-sr-sale-${request.id}`,
        timestamp: saleTimestamp,
        role: 'OWNER',
        userName: 'Storefront order confirmation',
        action: 'Интернет-заявка оформлена как продажа',
        details: `Заявка ${request.id} оформлена в продажу ${saleId}. Выполнены корректировка остатка и списание. Сумма: ${finalPrice} руб.`,
        severity: 'INFO',
      });
      return { request: completed[0], saleId, finalPrice, unavailableItems: unavailableItems.map((item: any) => ({ productName: item.productName, quantity: item.quantity })) };
    });

    const clientBotToken = process.env.TELEGRAM_BOT_TOKEN_CLIENT;
    if (clientBotToken) {
      const customer = await db.select({ telegramChatId: customers.telegramChatId }).from(customers).where(eq(customers.id, result.request.customerId));
      const chatId = customer[0]?.telegramChatId;
      if (chatId) void sendTelegramMessage(clientBotToken, Number(chatId),
        `✅ <b>Заказ оформлен</b>\n\nНомер заказа: <code>${result.saleId}</code>\nСумма доступных товаров: ${result.finalPrice} руб.\n${result.unavailableItems.length ? '⚠️ <b>Некоторых товаров нет в наличии:</b>\n' + result.unavailableItems.map((item: any) => '• ' + item.productName + ' — ' + item.quantity + ' шт.').join('\n') + '\nЭти позиции не включены в продажу, не списаны со склада и не оплачиваются. Магазин свяжется с вами по ним.' : 'Все товары подтверждены и оформлены.'}`);
    }
    return res.json({ ...result.request, saleId: result.saleId, saleCreated: true, finalPrice: result.finalPrice, unavailableItems: result.unavailableItems });
  } catch (error: any) {
    const statusCode = error.message === 'Заявка не найдена.' ? 404 : error.message.includes('уже') ? 409 : 400;
    return res.status(statusCode).json({ error: error.message });
  }
});

// ─── POST /api/storefront/orders/:id/cancel ──────────────────────────────────
// Customers may cancel only before fulfilment starts (processing / stock check).
router.post('/:id/cancel', requireCustomerAuth, async (req: any, res) => {
  const { customerId, name } = req.customer;
  const orderId = req.params.id;
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 500) : '';

  try {
    const result = await db.transaction(async (tx) => {
      const requestRows = await tx.select().from(storefrontStockRequests)
        .where(and(eq(storefrontStockRequests.id, orderId), eq(storefrontStockRequests.customerId, customerId)));
      let saleLookupId = orderId;
      if (requestRows.length) {
        const request = requestRows[0];
        if (request.status === 'PENDING') {
          const updated = await tx.update(storefrontStockRequests)
            .set({ status: 'CANCELLED', adminNote: ['Отменено клиентом', reason].filter(Boolean).join(': ').slice(0, 1000), updatedAt: new Date() })
            .where(and(eq(storefrontStockRequests.id, orderId), eq(storefrontStockRequests.status, 'PENDING')))
            .returning();
          if (!updated.length) throw new Error('Заявка уже изменилась. Обновите историю заказов.');
          const cancelledAt = new Date();
          await tx.insert(securityAuditLogs).values({
            id: 'aud-cancel-' + orderId,
            timestamp: cancelledAt,
            role: 'CASHIER',
            userName: 'Storefront: ' + name,
            action: 'Клиент отменил интернет-заявку',
            details: 'Заявка ' + orderId + ' отменена клиентом ' + name + '. Продажа и списание не выполнялись. Причина: ' + (reason || 'не указана'),
            severity: 'WARNING',
          });
          return { kind: 'request' as const, id: orderId, customerName: name, reason, message: 'Заявка отменена. Продажа и списание не выполнялись.' };
        }
        if (request.status !== 'CONFIRMED') {
          throw new Error('Эту заявку уже обработали. Обратитесь в магазин для отмены.');
        }
        // Confirmed stock-check requests are linked to the generated storefront sale.
        // Cancel that sale through the same transactional stock/debt restoration flow.
        saleLookupId = 'sf-' + request.id;
      }

      const saleRows = await tx.select().from(saleTransactions)
        .where(and(eq(saleTransactions.id, saleLookupId), eq(saleTransactions.customerId, customerId)));
      if (!saleRows.length) throw new Error(requestRows.length ? 'Заявка подтверждена, но связанная онлайн-продажа не найдена. Для отмены обратитесь в магазин: возможно, продажа была оформлена отдельно через POS.' : 'Заказ не найден.');
      const sale = saleRows[0];
      if (sale.status !== 'processing') throw new Error('Самостоятельная отмена доступна только до начала сборки. Обратитесь в магазин.');
      const updatedSale = await tx.update(saleTransactions)
        .set({ status: 'cancelled', comment: [sale.comment, 'Отменено клиентом' + (reason ? ': ' + reason : ''), (sale.paymentMethod === 'CASH' || sale.paymentMethod === 'CARD') ? 'Возврат оплаты требует подтверждения магазина' : ''].filter(Boolean).join(' · ') })
        .where(and(eq(saleTransactions.id, saleLookupId), eq(saleTransactions.customerId, customerId), eq(saleTransactions.status, 'processing')))
        .returning();
      if (!updatedSale.length) throw new Error('Заказ уже изменился. Обновите историю заказов.');

      for (const item of sale.items) {
        const productRows = await tx.select().from(products).where(eq(products.id, item.productId));
        if (!productRows.length) throw new Error('Товар ' + item.productName + ' не найден. Отмена не выполнена.');
        const oldStock = productRows[0].stock;
        const newStock = oldStock + item.quantity;
        await tx.update(products).set({ stock: newStock }).where(eq(products.id, item.productId));
        await tx.insert(stockCorrectionLogs).values({
          id: 'corr-cancel-' + orderId + '-' + item.productId,
          productId: item.productId,
          productName: item.productName,
          oldStock,
          newStock,
          type: 'CORRECTION',
          notes: 'Возврат на склад после отмены интернет-заказа ' + orderId,
          cashierName: 'Storefront customer cancellation',
          timestamp: new Date(),
        });
      }

      if (sale.paymentMethod === 'DEBT' && sale.paidDebt > 0) {
        const customerRows = await tx.select().from(customers).where(eq(customers.id, customerId));
        if (customerRows.length) {
          await tx.update(customers).set({ debt: Math.max(0, customerRows[0].debt - sale.paidDebt) }).where(eq(customers.id, customerId));
        }
      }

      await tx.insert(securityAuditLogs).values({
        id: 'aud-cancel-' + orderId,
        timestamp: new Date(),
        role: 'CASHIER',
        userName: 'Storefront: ' + name,
        action: 'Клиент отменил интернет-заказ',
        details: 'Заказ ' + orderId + ' отменён клиентом. Товары возвращены на склад. Причина: ' + (reason || 'не указана') + (sale.paymentMethod === 'CASH' || sale.paymentMethod === 'CARD' ? '. Возврат денег должен подтвердить магазин.' : ''),
        severity: 'WARNING',
      });
      return { kind: 'sale' as const, id: orderId, customerName: name, reason, finalPrice: sale.finalPrice, paymentMethod: sale.paymentMethod, message: 'Заказ отменён. Товары возвращены на склад.' };
    });

    void notifyOwnersOfOrderCancellation({
      orderId,
      customerName: result.customerName,
      reason: result.reason,
      orderKind: result.kind,
      finalPrice: result.kind === 'sale' ? result.finalPrice : undefined,
      paymentMethod: result.kind === 'sale' ? result.paymentMethod : undefined,
    });

    if (CLIENT_BOT_TOKEN) {
      const customerRows = await db.select({ telegramChatId: customers.telegramChatId }).from(customers).where(eq(customers.id, customerId));
      const chatId = customerRows[0]?.telegramChatId;
      if (chatId) void sendTelegramMessage(CLIENT_BOT_TOKEN, Number(chatId), '❌ <b>Заказ отменён</b>\n\nНомер: <code>' + orderId + '</code>\n' + result.message);
    }
    return res.json({ success: true, ...result });
  } catch (error: any) {
    return res.status(error.message === 'Заказ не найден.' ? 404 : 409).json({ error: error.message });
  }
});

// ─── GET /api/storefront/orders ─────────────────────────────────────────────
// Returns the authenticated customer's full order history.
router.get('/', requireCustomerAuth, async (req: any, res) => {
  try {
    const { customerId } = req.customer;

    const orders = await db
      .select()
      .from(saleTransactions)
      .where(eq(saleTransactions.customerId, customerId))
      .orderBy(desc(saleTransactions.timestamp));
    const stockRequests = await db
      .select()
      .from(storefrontStockRequests)
      .where(eq(storefrontStockRequests.customerId, customerId))
      .orderBy(desc(storefrontStockRequests.createdAt));

    // Once a stock-check request has been converted into a sale, show only
    // the sale in customer history. Keeping both records creates a duplicate
    // and leaves the customer seeing the obsolete "availability confirmed" card.
    const requestsWithoutCompletedSale = stockRequests.filter(request =>
      !(request.status === 'CONFIRMED' && orders.some(sale => sale.id === `sf-${request.id}`))
    );

    const mappedRequests = requestsWithoutCompletedSale.map(request => ({
      id: request.id,
      timestamp: request.createdAt,
      cashierName: 'Storefront: ' + request.customerName,
      items: request.items.map(item => ({
        productId: item.productId,
        productName: item.productName,
        quantity: item.quantity,
        priceSell: item.priceSell,
        available: item.available,
        priceBuy: 0,
        discountPercent: 0,
      })),
      totalPriceBuy: 0,
      totalBeforeDiscount: request.totalPrice,
      totalDiscount: 0,
      finalPrice: request.totalPrice,
      paymentMethod: request.paymentMethod,
      paidCash: 0,
      paidCard: 0,
      paidDebt: 0,
      customerId: request.customerId,
      status: request.status === 'REJECTED' || request.status === 'CANCELLED' ? 'cancelled' : 'processing',
      orderType: request.orderType,
      deliveryAddress: request.deliveryAddress,
      comment: request.comment,
      requiresStockCheck: true,
      stockRequestStatus: request.status,
      adminNote: request.adminNote,
    }));
    return res.json([...orders, ...mappedRequests].sort((a: any, b: any) =>
      new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
    ));
  } catch (error: any) {
    console.error('[storefrontOrders] GET history error:', error.message);
    return res.status(500).json({ error: error.message });
  }
});

// ─── GET /api/storefront/orders/reconciliation ─────────────────────────────
// Returns the authenticated customer's chronological reconciliation statement list
router.get('/reconciliation', requireCustomerAuth, async (req: any, res) => {
  try {
    const { customerId } = req.customer;

    // 1. Fetch all sale transactions for this customer
    const sales = await db
      .select()
      .from(saleTransactions)
      .where(eq(saleTransactions.customerId, customerId));

    // 2. Fetch all debt payments for this customer
    const payments = await db
      .select()
      .from(debtPayments)
      .where(eq(debtPayments.customerId, customerId));

    // 3. Map sales to reconciliation entries
    const saleEntries = sales.map(s => ({
      id: s.id,
      timestamp: s.timestamp.toISOString(),
      description: s.cashierName.startsWith('Storefront:') ? `Интернет-заказ №${s.id}` : `Покупка (Касса) №${s.id}`,
      debit: s.finalPrice,
      credit: s.paidCash + s.paidCard,
    }));

    // 4. Map debt payments to reconciliation entries
    const paymentEntries = payments.map(p => ({
      id: p.id,
      timestamp: p.timestamp.toISOString(),
      description: `Погашение долга №${p.id} (${p.paymentMethod === 'CARD' ? 'Карта' : 'Наличные'})`,
      debit: 0,
      credit: p.amount,
    }));

    // 5. Combine and sort
    const allEntries = [...saleEntries, ...paymentEntries].sort((a, b) => {
      return new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime();
    });

    return res.json(allEntries);
  } catch (error: any) {
    console.error('[storefrontOrders] GET reconciliation error:', error.message);
    return res.status(500).json({ error: error.message });
  }
});

// ─── Helper: Telegram notification ──────────────────────────────────────────
async function sendOrderNotification(
  order: any,
  customerName: string,
  customerId: string,
  deliveryAddress?: string,
  comment?: string,
  botToken?: string
) {
  if (!botToken) return;

  try {
    const customerList = await db
      .select({ telegramChatId: customers.telegramChatId })
      .from(customers)
      .where(eq(customers.id, customerId));

    if (!customerList.length || !customerList[0].telegramChatId) return;

    const chatId = customerList[0].telegramChatId;

    const text =
      `✅ *Ваш заказ принят!*\n\n` +
      `🔖 Номер: \`${order.orderId}\`\n` +
      `💰 Сумма: *${order.finalPrice} руб.*\n` +
      (order.discountApplied > 0 ? `🎁 Скидка: ${order.discountApplied}%\n` : '') +
      `💳 Способ оплаты: *${
        order.paymentMethod === 'CASH' ? 'Наличные' :
        order.paymentMethod === 'CARD' ? 'Карта' :
        order.paymentMethod === 'DEBT' ? 'В долг (Насия)' : order.paymentMethod
      }*\n` +
      (deliveryAddress ? `📍 Адрес: ${deliveryAddress}\n` : '') +
      (comment ? `💬 Комментарий: ${comment}\n` : '') +
      `\nМы свяжемся с вами для подтверждения.`;

    await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        parse_mode: 'Markdown',
      }),
    });
  } catch (e) {
    // Non-critical — order is already saved, Telegram failure is acceptable
    console.warn('[storefrontOrders] Telegram notification failed:', e);
  }
}

export default router;
