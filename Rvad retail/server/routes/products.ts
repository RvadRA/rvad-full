import { Router } from 'express';
import multer from 'multer';
import * as XLSX from 'xlsx';
import { randomUUID } from 'crypto';
import { db } from '../db/connection';
import { products, stockCorrectionLogs, securityAuditLogs, suppliers, categories } from '../db/schema';
import { eq, ilike, and, or } from 'drizzle-orm';
import { requireAuth } from '../middleware/requireAuth';
import { UserRole } from '../../src/types';
import { categorizeCatalogItems } from './ai';

const router = Router();
const catalogUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });
const normalizeCatalogText = (value: string) => value.toLocaleLowerCase('ru').replace(/[ё]/g, 'е').replace(/[^a-zа-я0-9]+/gi, ' ').trim();
const parseCatalogNumber = (value: unknown): number => {
  const normalized = String(value ?? '').replace(/\s/g, '').replace(/[₽рР]/g, '').replace(',', '.');
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : 0;
};
const makeInternalBarcode = (reserved: Set<string>) => {
  let code = '';
  do { code = '200' + String(Math.floor(Math.random() * 10000000000)).padStart(10, '0'); } while (reserved.has(code));
  reserved.add(code);
  return code;
};

// GET /api/products - list all products, support optional ?search= and ?category=
router.get('/', requireAuth(), async (req, res) => {
  const { search, category } = req.query;
  try {
    const conditions = [];
    if (category && typeof category === 'string' && category !== '') {
      conditions.push(eq(products.category, category));
    }
    if (search && typeof search === 'string' && search !== '') {
      conditions.push(
        or(
          ilike(products.name, `%${search}%`),
          ilike(products.barcode, `%${search}%`),
          ilike(products.sku, `%${search}%`)
        )
      );
    }
    
    const query = db.select().from(products);
    const results = conditions.length > 0 
      ? await query.where(and(...conditions))
      : await query;
      
    return res.json(results);
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
});


// POST /api/products/import-catalog - import a supplier catalogue summary safely.
// Historical purchase totals are deliberately NOT used as current stock.
router.post('/import-catalog', requireAuth([UserRole.OWNER, UserRole.ADMIN]), catalogUpload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'Прикрепите файл Excel (.xls или .xlsx).' });
    const ext = req.file.originalname.toLowerCase().split('.').pop();
    if (ext !== 'xls' && ext !== 'xlsx') return res.status(400).json({ error: 'Поддерживаются только файлы .xls и .xlsx.' });
    const workbook = XLSX.read(req.file.buffer, { type: 'buffer', cellDates: false });
    const parsedRows: Array<{ name: string; supplier: string; unit: string; quantity: number; totalCost: number }> = [];
    for (const sheetName of workbook.SheetNames) {
      const matrix = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets[sheetName], { header: 1, raw: false, defval: '' });
      const headerIndex = matrix.findIndex(row => row.some(cell => normalizeCatalogText(String(cell)).includes('поставщик')) && row.some(cell => normalizeCatalogText(String(cell)).includes('наименование товара')));
      if (headerIndex < 0) continue;
      const headers = matrix[headerIndex].map(cell => normalizeCatalogText(String(cell)));
      const col = (part: string) => headers.findIndex(header => header.includes(part));
      const supplierCol = col('поставщик');
      const nameCol = col('наименование товара');
      const unitCol = col('ед изм');
      const qtyCol = col('общее количество');
      const sumCol = col('общая сумма закупок');
      if ([supplierCol, nameCol, qtyCol, sumCol].some(index => index < 0)) continue;
      for (const row of matrix.slice(headerIndex + 1)) {
        const name = String(row[nameCol] ?? '').trim();
        const supplier = String(row[supplierCol] ?? '').trim();
        const quantity = parseCatalogNumber(row[qtyCol]);
        const totalCost = parseCatalogNumber(row[sumCol]);
        if (!name || !supplier || !Number.isSafeInteger(quantity) || quantity <= 0 || totalCost <= 0) continue;
        parsedRows.push({ name, supplier, unit: String(row[unitCol] ?? '').trim() || 'шт', quantity, totalCost });
      }
    }
    if (parsedRows.length === 0) return res.status(422).json({ error: 'Не найдена таблица с колонками поставщика, товара, общего количества и общей суммы закупок.' });
    const currentCategories = await db.select().from(categories);
    const categoryNames = currentCategories.map(category => category.name);
    const aiCategories = await categorizeCatalogItems(parsedRows.map(row => row.name), categoryNames);

    const summary = await db.transaction(async tx => {
      const existingSuppliers = await tx.select().from(suppliers);
      const supplierMap = new Map<string, typeof existingSuppliers[number]>();
      for (const supplier of existingSuppliers) {
        supplierMap.set(normalizeCatalogText(supplier.company), supplier);
        supplierMap.set(normalizeCatalogText(supplier.name), supplier);
      }
      const supplierIds = new Map<string, string>();
      let suppliersCreated = 0;
      for (const row of parsedRows) {
        const key = normalizeCatalogText(row.supplier);
        if (supplierIds.has(key)) continue;
        let supplier = supplierMap.get(key);
        if (!supplier) {
          const [created] = await tx.insert(suppliers).values({ id: 'sup-' + randomUUID(), name: row.supplier, company: row.supplier, phone: 'Не указан — заполнить администратору', debt: 0 }).returning();
          supplier = created;
          supplierMap.set(key, created);
          suppliersCreated++;
        }
        supplierIds.set(key, supplier.id);
      }
      const categoryRows = await tx.select().from(categories);
      const categoryMap = new Map(categoryRows.map(category => [normalizeCatalogText(category.name), category]));
      const resolvedCategories = new Map<string, string>();
      let categoriesCreated = 0;
      for (const row of parsedRows) {
        const proposedName = aiCategories.get(row.name);
        if (!proposedName) throw new Error('ИИ не определил категорию для товара: ' + row.name);
        const normalized = normalizeCatalogText(proposedName);
        let category = categoryMap.get(normalized);
        if (!category) {
          const [createdCategory] = await tx.insert(categories).values({
            id: 'cat-' + randomUUID(),
            name: proposedName,
            skuPrefix: 'CAT',
          }).returning();
          category = createdCategory;
          categoryMap.set(normalizeCatalogText(createdCategory.name), createdCategory);
          categoriesCreated++;
        }
        resolvedCategories.set(row.name, category.name);
      }
      const existingProducts = await tx.select().from(products);
      const productMap = new Map(existingProducts.map(product => [normalizeCatalogText(product.name), product]));
      const reservedBarcodes = new Set(existingProducts.map(product => product.barcode));
      let productsCreated = 0;
      let productsUpdated = 0;
      for (const row of parsedRows) {
        const key = normalizeCatalogText(row.name);
        const supplierId = supplierIds.get(normalizeCatalogText(row.supplier))!;
        const unitCost = row.totalCost / row.quantity;
        const priceBuy = Math.round(unitCost);
        const priceSell = Math.round(priceBuy * 1.25);
        const existing = productMap.get(key);
        if (existing) {
          await tx.update(products).set({ priceBuy, priceSell, supplierId, unit: row.unit, category: resolvedCategories.get(row.name)! }).where(eq(products.id, existing.id));
          productsUpdated++;
          continue;
        }
        let barcode = '';
        do { barcode = '200' + String(Math.floor(Math.random() * 10000000000)).padStart(10, '0'); } while (reservedBarcodes.has(barcode));
        reservedBarcodes.add(barcode);
        const created = {
          id: 'prod-' + randomUUID(), name: row.name, barcode, category: resolvedCategories.get(row.name)!,
          sku: 'IMP-' + randomUUID().slice(0, 8).toUpperCase(), imageUrl: null,
          priceBuy, priceSell, priceWholesale: null, stock: 0, minStock: 0, unit: row.unit,
          supplierId, responsibleEmployeeId: null, originalPriceSell: null, isPromo: false, promoLabel: null,
        };
        await tx.insert(products).values(created);
        productMap.set(key, created as any);
        productsCreated++;
      }
      await tx.insert(securityAuditLogs).values({
        id: 'aud-' + randomUUID(), role: (req as any).user.role, userName: (req as any).user.name,
        action: 'Импорт каталога из Excel',
        details: 'Файл ' + req.file!.originalname + ': создано товаров ' + productsCreated + ', обновлено ' + productsUpdated + ', поставщиков создано ' + suppliersCreated + '. Исторические количества не добавлялись на склад.',
        severity: 'INFO',
      });
      return { rowsRead: parsedRows.length, suppliersCreated, productsCreated, productsUpdated, categoriesCreated, categories: Array.from(new Set(resolvedCategories.values())) };
    });
    return res.json({ success: true, ...summary, markupPercent: 25, stockAdded: 0, note: 'Количество из сводной таблицы не считается текущим остатком. Для реального прихода используйте отдельную накладную.' });
  } catch (error: any) {
    return res.status(500).json({ error: error.message || 'Не удалось импортировать каталог.' });
  }
});

// POST /api/products - create product
router.post('/', requireAuth([UserRole.OWNER, UserRole.ADMIN, UserRole.WAREHOUSE]), async (req, res) => {
  try {
    const allowedKeys = [
      'name',
      'barcode',
      'category',
      'sku',
      'imageUrl',
      'priceBuy',
      'priceSell',
      'priceWholesale',
      'stock',
      'minStock',
      'unit',
      'saleUnit',
      'saleUnitQuantity',
      'purchasePackageName',
      'purchasePackageSaleUnitCount',
      'purchasePackagePrice',
      'supplierId',
      'responsibleEmployeeId',
      'originalPriceSell',
      'isPromo',
      'promoLabel',
    ];
    const integerKeys = ['priceBuy', 'priceSell', 'priceWholesale', 'stock', 'minStock', 'originalPriceSell', 'saleUnitQuantity', 'purchasePackageSaleUnitCount', 'purchasePackagePrice'];
    const newProduct: any = {};
    for (const key of allowedKeys) {
      if (key in req.body) {
        let val = req.body[key];
        if (integerKeys.includes(key) && val !== null && val !== undefined) {
          if (typeof val === 'number') {
            val = Math.round(val);
          } else if (typeof val === 'string' && val.trim() !== '') {
            const parsed = parseFloat(val);
            val = isNaN(parsed) ? null : Math.round(parsed);
          } else {
            val = null;
          }
        }
        newProduct[key] = val;
      }
    }
    newProduct.id = req.body.id || `prod-${Math.floor(10000 + Math.random() * 90000)}`;
    newProduct.saleUnit = String(newProduct.saleUnit || newProduct.unit || 'шт.').trim();
    newProduct.saleUnitQuantity = Number(newProduct.saleUnitQuantity || 1);
    if (!Number.isSafeInteger(newProduct.saleUnitQuantity) || newProduct.saleUnitQuantity <= 0) return res.status(400).json({ error: 'Количество базовых единиц в единице продажи должно быть целым числом больше нуля.' });
    newProduct.purchasePackageName = String(newProduct.purchasePackageName || '').trim() || null;
    newProduct.purchasePackageSaleUnitCount = newProduct.purchasePackageName ? Number(newProduct.purchasePackageSaleUnitCount || 0) : null;
    newProduct.purchasePackagePrice = newProduct.purchasePackageName ? (newProduct.purchasePackagePrice ?? null) : null;
    if (newProduct.purchasePackageName && (!Number.isSafeInteger(newProduct.purchasePackageSaleUnitCount) || newProduct.purchasePackageSaleUnitCount <= 0)) return res.status(400).json({ error: 'Укажите количество единиц продажи во внешней упаковке.' });

    // Validate the optional supplier relation before INSERT to return a useful error
    // instead of exposing a PostgreSQL foreign-key failure to the invoice importer.
    if (newProduct.supplierId === '') newProduct.supplierId = null;
    if (newProduct.supplierId !== undefined && newProduct.supplierId !== null) {
      const [supplier] = await db.select({ id: suppliers.id }).from(suppliers).where(eq(suppliers.id, newProduct.supplierId)).limit(1);
      if (!supplier) {
        return res.status(400).json({ error: 'Выбранный поставщик не найден в базе. Обновите список поставщиков и повторите импорт.' });
      }
    }

    await db.insert(products).values(newProduct);
    
    // Add audit log
    await db.insert(securityAuditLogs).values({
      id: `aud-${Date.now()}-${Math.floor(1000 + Math.random() * 9000)}`,
      role: (req as any).user.role,
      userName: (req as any).user.name,
      action: 'Создание товара',
      details: `Создан товар '${req.body.name}' (Код: ${req.body.barcode}, SKU: ${req.body.sku})`,
      severity: 'INFO',
    });

    return res.json(newProduct);
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
});

// PUT /api/products/:id - update product
router.put('/:id', requireAuth([UserRole.OWNER, UserRole.ADMIN, UserRole.WAREHOUSE]), async (req, res) => {
  const { id } = req.params;
  try {
    const allowedKeys = [
      'name',
      'barcode',
      'category',
      'sku',
      'imageUrl',
      'priceBuy',
      'priceSell',
      'priceWholesale',
      'stock',
      'minStock',
      'unit',
      'saleUnit',
      'saleUnitQuantity',
      'purchasePackageName',
      'purchasePackageSaleUnitCount',
      'purchasePackagePrice',
      'supplierId',
      'responsibleEmployeeId',
      'originalPriceSell',
      'isPromo',
      'promoLabel',
    ];
    const integerKeys = ['priceBuy', 'priceSell', 'priceWholesale', 'stock', 'minStock', 'originalPriceSell', 'saleUnitQuantity', 'purchasePackageSaleUnitCount', 'purchasePackagePrice'];
    const updateData: any = {};
    for (const key of allowedKeys) {
      if (key in req.body) {
        let val = req.body[key];
        if (integerKeys.includes(key) && val !== null && val !== undefined) {
          if (typeof val === 'number') {
            val = Math.round(val);
          } else if (typeof val === 'string' && val.trim() !== '') {
            const parsed = parseFloat(val);
            val = isNaN(parsed) ? null : Math.round(parsed);
          } else {
            val = null;
          }
        }
        updateData[key] = val;
      }
    }
    if (updateData.saleUnitQuantity !== undefined && (!Number.isSafeInteger(updateData.saleUnitQuantity) || updateData.saleUnitQuantity <= 0)) return res.status(400).json({ error: 'Количество базовых единиц в единице продажи должно быть целым числом больше нуля.' });
    if (updateData.purchasePackageName !== undefined) updateData.purchasePackageName = String(updateData.purchasePackageName || '').trim() || null;
    if (updateData.purchasePackageName === null) { updateData.purchasePackageSaleUnitCount = null; updateData.purchasePackagePrice = null; }
    if (updateData.purchasePackageName && updateData.purchasePackageSaleUnitCount !== undefined && (!Number.isSafeInteger(updateData.purchasePackageSaleUnitCount) || updateData.purchasePackageSaleUnitCount <= 0)) return res.status(400).json({ error: 'Укажите количество единиц продажи во внешней упаковке.' });
    await db.update(products).set(updateData).where(eq(products.id, id));
    
    // Add audit log
    await db.insert(securityAuditLogs).values({
      id: `aud-${Date.now()}-${Math.floor(1000 + Math.random() * 9000)}`,
      role: (req as any).user.role,
      userName: (req as any).user.name,
      action: 'Изменение товара',
      details: `Обновлен товар '${req.body.name}' (Код: ${req.body.barcode})`,
      severity: 'INFO',
    });

    return res.json({ success: true });
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
});

// DELETE /api/products/:id - delete product
router.delete('/:id', requireAuth([UserRole.OWNER, UserRole.ADMIN]), async (req, res) => {
  const { id } = req.params;
  try {
    // Get product info for audit
    const prodList = await db.select().from(products).where(eq(products.id, id));
    if (prodList.length > 0) {
      const prod = prodList[0];
      await db.delete(products).where(eq(products.id, id));
      
      // Add audit log
      await db.insert(securityAuditLogs).values({
        id: `aud-${Date.now()}-${Math.floor(1000 + Math.random() * 9000)}`,
        role: (req as any).user.role,
        userName: (req as any).user.name,
        action: 'Удаление товара',
        details: `Удален товар '${prod.name}' (Код: ${prod.barcode})`,
        severity: 'WARNING',
      });
    }

    return res.json({ success: true });
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
});

// POST /api/products/:id/adjust-stock - adjust stock levels manually
router.post('/:id/adjust-stock', requireAuth([UserRole.OWNER, UserRole.ADMIN, UserRole.WAREHOUSE]), async (req, res) => {
  const { id } = req.params;
  const { delta, type, notes, cashierName } = req.body;
  
  if (typeof delta !== 'number') {
    return res.status(400).json({ error: 'Delta must be a number' });
  }
  
  try {
    const result = await db.transaction(async (tx) => {
      const prodList = await tx.select().from(products).where(eq(products.id, id));
      if (prodList.length === 0) {
        throw new Error('Product not found');
      }
      
      const product = prodList[0];
      const oldStock = product.stock;
      const newStock = Math.max(0, oldStock + delta);
      
      // Update stock
      await tx.update(products)
        .set({ stock: newStock })
        .where(eq(products.id, id));
        
      // Write stock correction log
      const logId = `corr-${Math.floor(10000 + Math.random() * 90000)}`;
      await tx.insert(stockCorrectionLogs).values({
        id: logId,
        productId: id,
        productName: product.name,
        oldStock,
        newStock,
        type,
        notes: notes || '',
        cashierName: cashierName || (req as any).user.name || 'System',
      });
      
      return { oldStock, newStock, product };
    });
    
    return res.json({ success: true, ...result });
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
});

export default router;
