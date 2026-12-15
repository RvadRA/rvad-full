import { Router } from 'express';
import multer from 'multer';
import * as XLSX from 'xlsx';
import { randomUUID } from 'crypto';
import { db } from '../db/connection';
import { products, stockCorrectionLogs, securityAuditLogs, suppliers, categories } from '../db/schema';
import { eq, ilike, and, or } from 'drizzle-orm';
import { requireAuth } from '../middleware/requireAuth';
import { UserRole } from '../../src/types';

const router = Router();
const catalogUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });
const normalizeCatalogText = (value: string) => value.toLocaleLowerCase('ru').replace(/[ё]/g, 'е').replace(/[^a-zа-я0-9]+/gi, ' ').trim();
const parseCatalogNumber = (value: unknown): number => {
  const normalized = String(value ?? '').replace(/[\\u00a0\\s]/g, '').replace(/[₽рР]/g, '').replace(',', '.');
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

\n// POST /api/products/import-catalog - import a supplier catalogue summary safely.\n// Historical purchase totals are deliberately NOT used as current stock.\nrouter.post('/import-catalog', requireAuth([UserRole.OWNER, UserRole.ADMIN]), catalogUpload.single('file'), async (req, res) => {\n  try {\n    if (!req.file) return res.status(400).json({ error: 'Прикрепите файл Excel (.xls или .xlsx).' });\n    const ext = req.file.originalname.toLowerCase().split('.').pop();\n    if (ext !== 'xls' && ext !== 'xlsx') return res.status(400).json({ error: 'Поддерживаются только файлы .xls и .xlsx.' });\n    const workbook = XLSX.read(req.file.buffer, { type: 'buffer', cellDates: false });\n    const parsedRows: Array<{ name: string; supplier: string; unit: string; quantity: number; totalCost: number }> = [];\n    for (const sheetName of workbook.SheetNames) {\n      const matrix = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets[sheetName], { header: 1, raw: false, defval: '' });\n      const headerIndex = matrix.findIndex(row => row.some(cell => normalizeCatalogText(String(cell)).includes('поставщик')) && row.some(cell => normalizeCatalogText(String(cell)).includes('наименование товара')));\n      if (headerIndex < 0) continue;\n      const headers = matrix[headerIndex].map(cell => normalizeCatalogText(String(cell)));\n      const col = (part: string) => headers.findIndex(header => header.includes(part));\n      const supplierCol = col('поставщик');\n      const nameCol = col('наименование товара');\n      const unitCol = col('ед изм');\n      const qtyCol = col('общее количество');\n      const sumCol = col('общая сумма закупок');\n      if ([supplierCol, nameCol, qtyCol, sumCol].some(index => index < 0)) continue;\n      for (const row of matrix.slice(headerIndex + 1)) {\n        const name = String(row[nameCol] ?? '').trim();\n        const supplier = String(row[supplierCol] ?? '').trim();\n        const quantity = parseCatalogNumber(row[qtyCol]);\n        const totalCost = parseCatalogNumber(row[sumCol]);\n        if (!name || !supplier || !Number.isSafeInteger(quantity) || quantity <= 0 || totalCost <= 0) continue;\n        parsedRows.push({ name, supplier, unit: String(row[unitCol] ?? '').trim() || 'шт', quantity, totalCost });\n      }\n    }\n    if (parsedRows.length === 0) return res.status(422).json({ error: 'Не найдена таблица с колонками поставщика, товара, общего количества и общей суммы закупок.' });\n    const summary = await db.transaction(async tx => {\n      const existingSuppliers = await tx.select().from(suppliers);\n      const supplierMap = new Map(existingSuppliers.map(supplier => [normalizeCatalogText(supplier.company || supplier.name), supplier]));\n      const supplierIds = new Map<string, string>();\n      let suppliersCreated = 0;\n      for (const row of parsedRows) {\n        const key = normalizeCatalogText(row.supplier);\n        if (supplierIds.has(key)) continue;\n        let supplier = supplierMap.get(key);\n        if (!supplier) {\n          const [created] = await tx.insert(suppliers).values({ id: 'sup-' + randomUUID(), name: row.supplier, company: row.supplier, phone: 'Не указан — заполнить администратору', debt: 0 }).returning();\n          supplier = created;\n          supplierMap.set(key, created);\n          suppliersCreated++;\n        }\n        supplierIds.set(key, supplier.id);\n      }\n      const categoryName = 'Импортированный каталог';\n      let [category] = await tx.select().from(categories).where(eq(categories.name, categoryName)).limit(1);\n      if (!category) [category] = await tx.insert(categories).values({ id: 'cat-' + randomUUID(), name: categoryName, skuPrefix: 'IMP' }).returning();\n      const existingProducts = await tx.select().from(products);\n      const productMap = new Map(existingProducts.map(product => [normalizeCatalogText(product.name), product]));\n      const reservedBarcodes = new Set(existingProducts.map(product => product.barcode));\n      let productsCreated = 0;\n      let productsUpdated = 0;\n      for (const row of parsedRows) {\n        const key = normalizeCatalogText(row.name);\n        const supplierId = supplierIds.get(normalizeCatalogText(row.supplier))!;\n        const unitCost = row.totalCost / row.quantity;\n        const priceBuy = Math.round(unitCost);\n        const priceSell = Math.round(unitCost * 1.25);\n        const existing = productMap.get(key);\n        if (existing) {\n          await tx.update(products).set({ priceBuy, priceSell, supplierId, unit: row.unit }).where(eq(products.id, existing.id));\n          productsUpdated++;\n          continue;\n        }\n        let barcode = '';\n        do { barcode = '200' + String(Math.floor(Math.random() * 10000000000)).padStart(10, '0'); } while (reservedBarcodes.has(barcode));\n        reservedBarcodes.add(barcode);\n        const created = {\n          id: 'prod-' + randomUUID(), name: row.name, barcode, category: category.name,\n          sku: 'IMP-' + randomUUID().slice(0, 8).toUpperCase(), imageUrl: null,\n          priceBuy, priceSell, priceWholesale: null, stock: 0, minStock: 0, unit: row.unit,\n          supplierId, responsibleEmployeeId: null, originalPriceSell: null, isPromo: false, promoLabel: null,\n        };\n        await tx.insert(products).values(created);\n        productMap.set(key, created as any);\n        productsCreated++;\n      }\n      await tx.insert(securityAuditLogs).values({\n        id: 'aud-' + randomUUID(), role: (req as any).user.role, userName: (req as any).user.name,\n        action: 'Импорт каталога из Excel',\n        details: 'Файл ' + req.file!.originalname + ': создано товаров ' + productsCreated + ', обновлено ' + productsUpdated + ', поставщиков создано ' + suppliersCreated + '. Исторические количества не добавлялись на склад.',\n        severity: 'INFO',\n      });\n      return { rowsRead: parsedRows.length, suppliersCreated, productsCreated, productsUpdated, category: category.name };\n    });\n    return res.json({ success: true, ...summary, markupPercent: 25, stockAdded: 0, note: 'Количество из сводной таблицы не считается текущим остатком. Для реального прихода используйте отдельную накладную.' });\n  } catch (error: any) {\n    return res.status(500).json({ error: error.message || 'Не удалось импортировать каталог.' });\n  }\n});\n\n// POST /api/products - create product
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
      'supplierId',
      'responsibleEmployeeId',
      'originalPriceSell',
      'isPromo',
      'promoLabel',
    ];
    const integerKeys = ['priceBuy', 'priceSell', 'priceWholesale', 'stock', 'minStock', 'originalPriceSell'];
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
      'supplierId',
      'responsibleEmployeeId',
      'originalPriceSell',
      'isPromo',
      'promoLabel',
    ];
    const integerKeys = ['priceBuy', 'priceSell', 'priceWholesale', 'stock', 'minStock', 'originalPriceSell'];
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
