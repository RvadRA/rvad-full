import express, { Router } from 'express';
import dotenv from 'dotenv';
import { GoogleGenAI } from "@google/genai";
import * as XLSX from "xlsx";
import { requireAuth } from '../middleware/requireAuth';
import { db } from '../db/connection';
import { products, customers } from '../db/schema';

const router = Router();

dotenv.config();

// Initialize Gemini client
let ai: GoogleGenAI | null = null;
const apiKey = process.env.GEMINI_API_KEY;
if (apiKey) {
  ai = new GoogleGenAI({
    apiKey: apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
  console.log("Gemini Client successfully initialized with gemini-3.5-flash.");
} else {
  console.warn("WARNING: GEMINI_API_KEY env variable is not found.");
}
// Rotate through the available text models when a model is rate-limited or temporarily unavailable.
const TEXT_MODEL_POOL = [
  "gemini-3.5-flash",
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
  "gemini-2.5-flash-lite",
];

function isRetryableGeminiError(error: any): boolean {
  const status = Number(error?.status || error?.statusCode || error?.response?.status);
  const details = [error?.message, error?.code, error?.error?.status, error?.error?.message, String(error)].join(' ').toUpperCase();
  return status === 429 || status === 503 || details.includes('RESOURCE_EXHAUSTED') ||
    details.includes('RATE LIMIT') || details.includes('QUOTA') || details.includes('UNAVAILABLE') ||
    details.includes('HIGH DEMAND') || details.includes('OVERLOADED');
}

async function generateContentWithRetry(
  aiClient: GoogleGenAI,
  params: { model: string; contents: any; config?: any },
  retries = 1
): Promise<any> {
  const requestedPool = [params.model, ...TEXT_MODEL_POOL.filter(model => model !== params.model)];
  const failures: Array<{ model: string; status?: number; message: string }> = [];

  for (const model of requestedPool) {
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const response = await aiClient.models.generateContent({ ...params, model });
        if (model !== params.model) {
          console.warn(`[Gemini Fallback] Switched from ${params.model} to ${model} after a rate limit or availability error.`);
        }
        return response;
      } catch (error: any) {
        const status = Number(error?.status || error?.statusCode || error?.response?.status) || undefined;
        const message = String(error?.message || error || 'Unknown Gemini error').slice(0, 500);
        failures.push({ model, status, message });
        if (!isRetryableGeminiError(error)) throw error;

        if (attempt < retries && status !== 429) {
          const delay = 700 * (attempt + 1);
          console.warn(`[Gemini Retry] ${model} returned ${status || 'temporary error'}; retrying in ${delay}ms.`);
          await new Promise(resolve => setTimeout(resolve, delay));
          continue;
        }

        console.warn(`[Gemini Fallback] ${model} is rate-limited/unavailable; trying the next model.`);
        break;
      }
    }
  }

  const summary = failures.map(item => `${item.model}: HTTP ${item.status || '-'} ${item.message}`).join(' | ');
  const exhausted = new Error(`All configured Gemini text models are rate-limited or unavailable. ${summary}`);
  (exhausted as any).status = 429;
  throw exhausted;
}

// Local Barcode Database fallback
const BARCODE_DB: Record<string, {
  name: string;
  category: string;
  weight: string;
  country: string;
  manufacturer: string;
  priceBuy: number;
  priceSell: number;
}> = {
  "7506306230507": {
    name: "Крем-мыло Dove Масло ши и пряная ваниль 135г",
    category: "Бытовая Химия и Клеи",
    weight: "135 г",
    country: "Германия (EAN-Online)",
    manufacturer: "Unilever (Германия)",
    priceBuy: 95,
    priceSell: 155
  },
  "8710908153472": {
    name: "Крем-мыло Dove Красота и уход 135г",
    category: "Бытовая Химия и Клеи",
    weight: "135 г",
    country: "Нидерланды (EAN-Online)",
    manufacturer: "Unilever NL",
    priceBuy: 90,
    priceSell: 145
  },
  "4607027768412": {
    name: "Средство для мытья посуды Fairy Сочный Лимон 450мл",
    category: "Бытовая Химия и Клеи",
    weight: "450 мл",
    country: "Россия (EAN-Online)",
    manufacturer: "ООО 'Проктер энд Гэмбл Дистрибьюшн'",
    priceBuy: 110,
    priceSell: 175
  },
  "4607027768436": {
    name: "Средство для мытья посуды Fairy Нежные Ручки Чайное Дерево 450мл",
    category: "Бытовая Химия и Клеи",
    weight: "450 мл",
    country: "Россия (EAN-Online)",
    manufacturer: "ООО 'Проктер энд Гэмбл Дистрибьюшн'",
    priceBuy: 115,
    priceSell: 180
  },
  "5410076829751": {
    name: "Таблетки для посудомоечных машин Fairy Platinum Plus 12шт",
    category: "Бытовая Химия и Клеи",
    weight: "200 г",
    country: "Бельгия (EAN-Online)",
    manufacturer: "Procter & Gamble Belgium",
    priceBuy: 350,
    priceSell: 520
  },
  "7506306230491": {
    name: "Зубная паста Colgate MaxFresh Нежная Мята 150мл",
    category: "Бытовая Химия и Клеи",
    weight: "150 мл",
    country: "Мексика (EAN-Online)",
    manufacturer: "Colgate-Palmolive Group",
    priceBuy: 145,
    priceSell: 245
  },
  "4600707111223": {
    name: "Зубная паста Colgate Тройное Действие 100мл",
    category: "Бытовая Химия и Клеи",
    weight: "100 мл",
    country: "Россия (EAN-Online)",
    manufacturer: "ЗАО 'Колгейт-Палмолив'",
    priceBuy: 85,
    priceSell: 140
  },
  "4600707111100": {
    name: "Зубная паста Colgate Прополис Отбеливающая 75мл",
    category: "Бытовая Химия и Клеи",
    weight: "75 мл",
    country: "Россия (EAN-Online)",
    manufacturer: "ЗАО 'Колгейт-Палмолив'",
    priceBuy: 75,
    priceSell: 125
  },
  "4607001770015": {
    name: "Кофе растворимый Monarch Original 190г (банка)",
    category: "Продукты",
    weight: "190 г",
    country: "Россия (EAN-Online)",
    manufacturer: "ООО 'ЯКОБС ДАУ ЭГБЕРТС РУС'",
    priceBuy: 420,
    priceSell: 680
  },
  "4607001771784": {
    name: "Кофе растворимый Monarch Original 95г (банка)",
    category: "Продукты",
    weight: "95 г",
    country: "Россия (EAN-Online)",
    manufacturer: "ООО 'ЯКОБС ДАУ ЭГБЕРТС РУС'",
    priceBuy: 215,
    priceSell: 380
  },
  "4607001771807": {
    name: "Кофе растворимый Monarch Original 150г (пакет)",
    category: "Продукты",
    weight: "150 г",
    country: "Россия (EAN-Online)",
    manufacturer: "ООО 'ЯКОБС ДАУ ЭГБЕРТС РУС'",
    priceBuy: 290,
    priceSell: 495
  },
  "8996001414019": {
    name: "Кофе растворимый Tora bika Cappuccino 3в1 с шоколадной крошкой 20шт*25 г",
    category: "Продукты",
    weight: "500 г (20шт * 25 г)",
    country: "Индонезия (EAN-Online)",
    manufacturer: "PT Torabika Eka Semesta (Индонезия)",
    priceBuy: 290,
    priceSell: 485
  },
  "4601234123412": {
    name: "Шоколад Аленка молочный классический 100г",
    category: "Продукты",
    weight: "100 г",
    country: "Россия (EAN-Online)",
    manufacturer: "ОАО 'Красный Октябрь'",
    priceBuy: 65,
    priceSell: 110
  },
  "4600680011404": {
    name: "Батончик Snickers Super с арахисом и нугой 95г",
    category: "Продукты",
    weight: "95 г",
    country: "Россия (EAN-Online)",
    manufacturer: "ООО 'Марс'",
    priceBuy: 45,
    priceSell: 80
  },
  "4600680010100": {
    name: "Батончик Snickers классический с арахисом 50.5г",
    category: "Продукты",
    weight: "50.5 г",
    country: "Россия (EAN-Online)",
    manufacturer: "ООО 'Марс'",
    priceBuy: 30,
    priceSell: 55
  },
  "5000159418547": {
    name: "Батончик Bounty Тройной сочная мякоть кокоса 82.5г",
    category: "Продукты",
    weight: "82.5 г",
    country: "Великобритания (EAN-Online)",
    manufacturer: "Mars Chocolate UK",
    priceBuy: 45,
    priceSell: 75
  },
  "4602685711200": {
    name: "Сок Добрый Мультифрукт 100% 1л (тетрапак)",
    category: "Продукты",
    weight: "1 л",
    country: "Россия (EAN-Online)",
    manufacturer: "АО 'Мултон'",
    priceBuy: 70,
    priceSell: 120
  },
  "4607101824007": {
    name: "Вода минеральная питьевая Святой Источник газированная 1.5л",
    category: "Продукты",
    weight: "1.5 л",
    country: "Россия (EAN-Online)",
    manufacturer: "ООО 'Альпина'",
    priceBuy: 25,
    priceSell: 55
  },
  "4608494469659": {
    name: "Лампа светодиодная Светозар 15W E27 4000K дневной свет",
    category: "Электрика и Свет",
    weight: "120 г",
    country: "Россия (Светозар Холдинг)",
    manufacturer: "Светозар Холдинг",
    priceBuy: 145,
    priceSell: 220
  },
  "4811029000123": {
    name: "Лампа светодиодная Gauss LED A60 10W E27 3000K",
    category: "Электрика и Свет",
    weight: "85 г",
    country: "Беларусь / Китай (EAN-Online)",
    manufacturer: "Gauss Group",
    priceBuy: 90,
    priceSell: 160
  },
  "4601234551122": {
    name: "Бумага офисная SvetoCopy A4 500 листов класс-С",
    category: "Расходные материалы",
    weight: "2.5 кг",
    country: "Россия (Светогорский ЦБК)",
    manufacturer: "ОАО 'Сильвамо Корпорейшн Рус'",
    priceBuy: 310,
    priceSell: 480
  },
  "4600784011249": {
    name: "Тетрадь общая клетка 48 листов Феникс+ классическая",
    category: "Расходные материалы",
    weight: "150 г",
    country: "Россия (EAN-Online)",
    manufacturer: "ООО 'Феникс+'",
    priceBuy: 25,
    priceSell: 50
  }
};


export async function categorizeCatalogItems(
  productNames: string[],
  existingCategories: string[]
): Promise<Map<string, string>> {
  if (!ai) throw new Error('Gemini API ключ не настроен. Автоматическая классификация каталога недоступна.');
  const uniqueNames = Array.from(new Set(productNames.map(name => name.trim()).filter(Boolean)));
  if (uniqueNames.length === 0) return new Map();
  const prompt = `Ты классификатор товаров для POS-системы. Для каждого товара выбери наиболее подходящую категорию.
Сначала обязательно используй одну из существующих категорий, если она подходит по смыслу. Не создавай синонимы и варианты написания существующих категорий.
Существующие категории: ${JSON.stringify(existingCategories)}
Если ни одна существующая категория не подходит, предложи короткое общее название новой категории на русском.
Не используй бренд как категорию. Примеры: мыло, шампунь, средство для посуды -> бытовая химия; лампы и провода -> электрика; продукты питания -> продукты.
Верни только JSON-массив объектов вида [{"name":"точное исходное название","category":"категория"}].
Товары: ${JSON.stringify(uniqueNames)}`;
  const response = await generateContentWithRetry(ai, {
    model: "gemini-3.5-flash",
    contents: prompt,
  });
  const parsed = extractJsonArray(response.text || '');
  if (parsed.length !== uniqueNames.length) {
    throw new Error('ИИ вернул неполную классификацию каталога. Импорт отменён, чтобы не назначить неверные категории.');
  }
  const result = new Map<string, string>();
  for (const item of parsed) {
    if (typeof item?.name !== 'string' || typeof item?.category !== 'string' || !item.category.trim()) {
      throw new Error('ИИ вернул некорректную категорию. Импорт отменён.');
    }
    result.set(item.name, item.category.trim());
  }
  for (const name of uniqueNames) {
    if (!result.has(name)) throw new Error('ИИ не классифицировал товар: ' + name);
  }
  return result;
}

function normalizeCategoryName(cat: string): string {
  const norm = cat.toLowerCase();
  if (norm.includes("бытов") || norm.includes("химия") || norm.includes("мыло") || norm.includes("космет") || norm.includes("клей") || norm.includes("cleaning") || norm.includes("detergent") || norm.includes("dove") || norm.includes("colgate") || norm.includes("fairy")) {
    return "Бытовая Химия и Клеи";
  }
  if (norm.includes("продукт") || norm.includes("еда") || norm.includes("напит") || norm.includes("кофе") || norm.includes("шоколад") || norm.includes("сок") || norm.includes("snickers") || norm.includes("bounty") || norm.includes("food") || norm.includes("beverage")) {
    return "Продукты";
  }
  if (norm.includes("электр") || norm.includes("свет") || norm.includes("ламп") || norm.includes("кабел") || norm.includes("провод") || norm.includes("light") || norm.includes("electric")) {
    return "Электрика и Свет";
  }
  if (norm.includes("креп") || norm.includes("метиз") || norm.includes("винт") || norm.includes("болт") || norm.includes("гвозд") || norm.includes("fastener")) {
    return "Крепеж и Метизы";
  }
  if (norm.includes("сантех") || norm.includes("труб") || norm.includes("клапан") || norm.includes("смесит") || norm.includes("plumbing")) {
    return "Сантехника";
  }
  if (norm.includes("расход") || norm.includes("бумаг") || norm.includes("ручк") || norm.includes("канцел") || norm.includes("тетрад") || norm.includes("office") || norm.includes("stationery")) {
    return "Расходные материалы";
  }
  if (norm.includes("инструмент") || norm.includes("молот") || norm.includes("отверт") || norm.includes("ключ") || norm.includes("tool")) {
    return "Инструменты";
  }
  return cat;
}

function extractJsonArray(text: string): any[] {
  let cleaned = text.trim();
  
  // Try to find markdown json block first
  const matchMarkdown = cleaned.match(/```json\s*([\s\S]*?)\s*```/i);
  if (matchMarkdown && matchMarkdown[1]) {
    try {
      const parsed = JSON.parse(matchMarkdown[1].trim());
      if (parsed && Array.isArray(parsed.items)) return parsed.items;
      if (Array.isArray(parsed)) return parsed;
    } catch (e) {
      console.warn("[JSON Extract] Failed to parse code block:", e);
    }
  }

  // Try finding by square brackets []
  const firstBracket = cleaned.indexOf('[');
  const lastBracket = cleaned.lastIndexOf(']');
  if (firstBracket !== -1 && lastBracket !== -1 && lastBracket > firstBracket) {
    try {
      const arr = JSON.parse(cleaned.slice(firstBracket, lastBracket + 1));
      if (Array.isArray(arr)) return arr;
    } catch (e) {
      // ignore
    }
  }

  // Match matching braces {} by counting depth to ignore text after JSON
  const firstCurly = cleaned.indexOf('{');
  if (firstCurly !== -1) {
    let braceCount = 0;
    let endCurly = -1;
    for (let i = firstCurly; i < cleaned.length; i++) {
      if (cleaned[i] === '{') {
        braceCount++;
      } else if (cleaned[i] === '}') {
        braceCount--;
        if (braceCount === 0) {
          endCurly = i;
          break;
        }
      }
    }
    if (endCurly !== -1) {
      try {
        const parsed = JSON.parse(cleaned.slice(firstCurly, endCurly + 1));
        if (parsed && Array.isArray(parsed.items)) return parsed.items;
        if (Array.isArray(parsed)) return parsed;
      } catch (e) {
        console.warn("[JSON Extract] Failed brace-matching JSON parse:", e);
      }
    }
  }

  // Fallback to original slice method
  let sliceCleaned = cleaned.replace(/```json\s*/gi, "").replace(/```\s*$/gi, "").trim();
  const startIdx = sliceCleaned.indexOf("{");
  const endIdx = sliceCleaned.lastIndexOf("}");
  if (startIdx !== -1 && endIdx !== -1) {
    try {
      const parsed = JSON.parse(sliceCleaned.slice(startIdx, endIdx + 1));
      if (parsed && Array.isArray(parsed.items)) return parsed.items;
      if (Array.isArray(parsed)) return parsed;
    } catch (e) {
      // ignore
    }
  }

  console.warn("⚠️ [JSON Extract] All parsing methods failed. Raw Gemini response text was:\n", text);
  return [];
}


function extractInvoicePayload(text: string): { supplierName: string | null; items: any[] } {
  const cleaned = text.trim();
  const candidates = [
    cleaned.match(/```json\s*([\s\S]*?)\s*```/i)?.[1],
    cleaned.slice(cleaned.indexOf('{'), cleaned.lastIndexOf('}') + 1)
  ].filter((value): value is string => Boolean(value));
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && Array.isArray(parsed.items)) {
        const supplierName = typeof parsed.supplierName === 'string' ? parsed.supplierName.trim() : '';
        return { supplierName: supplierName || null, items: parsed.items };
      }
    } catch {
      // Try the next candidate.
    }
  }
  return { supplierName: null, items: extractJsonArray(text) };
}

// GET /api/barcode - search code details
router.get('/barcode', requireAuth(), async (req, res) => {
  const barcode = (req.query.barcode || req.query.code) as string;
  if (!barcode || typeof barcode !== "string") {
    return res.status(400).json({ error: "Штрих-код не указан." });
  }

  const cleanBarcode = barcode.trim();
  console.log(`📡 [API] Barcode search request: ${cleanBarcode}`);

  if (BARCODE_DB[cleanBarcode]) {
    const data = BARCODE_DB[cleanBarcode];
    return res.json({
      ...data,
      category: normalizeCategoryName(data.category),
      sources: [{ title: "База EAN-Online (Локальный кэш)", url: `https://ean-online.ru/search?q=${cleanBarcode}` }]
    });
  }

  try {
    if (!ai) {
      return res.status(404).json({ error: "Gemini API ключ не настроен. Поиск временно недоступен." });
    }

    const prompt = `Используй инструмент Google Search (googleSearch) для поиска 13-значного штрих-кода "${cleanBarcode}" в интернете (на сайтах ean-online.ru, честный знак, rozetka, и др.).
ВАЖНО: НИКОГДА НЕ ПРИДУМЫВАЙ НАЗВАНИЯ ТОВАРОВ! Строго проверь результаты поиска. Убедись на 100%, что в поисковой выдаче найден именно штрих-код "${cleanBarcode}" и к нему прикреплено реальное название. Любая фантазия/галлюцинация категорий категорически запрещена.

Определи точное название товара, его категорию, страну, производителя и массу. 
Верни результат СТРОГО в формате JSON без каких-либо вводных слов (просто чистая JSON-строка). Поля JSON должны быть:
{
  "name": "Точное наименование товара на русском языке",
  "category": "Категория (выбери подходящее из: 'Продукты', 'Бытовая химия', 'Электрика и Свет', 'Расходные материалы', 'Инструменты', 'Электроника', 'Прочее')",
  "weight": "Масса или объем товара, например '95 г', '450 мл', '100 пакетиков', 'Не указано'",
  "country": "Страна регистрации штрихкода",
  "manufacturer": "Компания-производитель",
  "priceBuy": 120, 
  "priceSell": 190 
}

Если товар с кодом "${cleanBarcode}" абсолютно точно не найден или у тебя есть хоть малейшие сомнения (нет точного совпадения в Google результатах), то немедленно верни JSON: { "error": "NOT_FOUND" }`;

    const response = await generateContentWithRetry(ai, {
          model: "gemini-3.5-flash",
      contents: prompt,
      config: {
        tools: [{ googleSearch: {} }],
      },
    });

    const responseText = response.text || "";
    let cleanedText = responseText.replace(/```json\s*/gi, "").replace(/```\s*$/gi, "").trim();
    
    const firstCurly = cleanedText.indexOf("{");
    const lastCurly = cleanedText.lastIndexOf("}");
    if (firstCurly !== -1 && lastCurly !== -1) {
      cleanedText = cleanedText.slice(firstCurly, lastCurly + 1);
    }

    const productData = JSON.parse(cleanedText);
    if (productData.error === "NOT_FOUND" || !productData.name) {
      return res.status(404).json({ error: "Товар не найден в поисковых системах по штрих-коду." });
    }

    const sources: Array<{ title: string, url: string }> = [];
    const groundingChunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks;
    if (groundingChunks && Array.isArray(groundingChunks)) {
      for (const chunk of groundingChunks) {
        if (chunk.web?.uri) {
          sources.push({
            title: chunk.web.title || "Ресурс из сети",
            url: chunk.web.uri
          });
        }
      }
    }

    return res.json({
      ...productData,
      category: normalizeCategoryName(productData.category),
      sources: sources.length > 0 ? sources : [{ title: "Поиск Google", url: `https://www.google.com/search?q=${cleanBarcode}` }]
    });

  } catch (err: any) {
    console.warn("⚠️ [API] Gemini search error:", err.message);
    return res.status(500).json({ error: "Сбой поисковой системы или превышен лимит ИИ-поиска." });
  }
});

function parseCsvHeuristically(csvContent: string, existingProducts: any[]): any[] {
  const items: any[] = [];
  const lines = csvContent.split('\n');
  for (const line of lines) {
    if (!line.trim()) continue;
    const cols = line.split(/[;,]/).map(c => c.trim().replace(/^["']|["']$/g, ''));
    if (cols.length < 2) continue;

    let name = "";
    let qty = 0;
    let priceBuy = 0;

    for (let i = 0; i < cols.length; i++) {
      const col = cols[i];
      if (!col) continue;

      if (/[а-яА-Яa-zA-Z]{3,}/.test(col) && !name && !['название', 'наименование', 'товар', 'name', 'сумма', 'цена', 'кол', 'кол-во', 'количество', 'qty', 'price', 'total', 'ндс', 'штрихкод', 'артикул', 'sku', 'код', 'руб', 'руб.'].includes(col.toLowerCase())) {
        name = col;
      } else {
        const cleanNum = col.replace(/\s/g, '').replace(/,/g, '.');
        const num = parseFloat(cleanNum);
        if (!isNaN(num) && num > 0) {
          if (qty === 0) {
            qty = Math.round(num);
          } else if (priceBuy === 0) {
            priceBuy = num;
          }
        }
      }
    }

    if (name && qty > 0 && priceBuy > 0) {
      const match = existingProducts.find((p: any) => 
        p.name.toLowerCase().includes(name.toLowerCase()) || 
        name.toLowerCase().includes(p.name.toLowerCase())
      );

      items.push({
        name,
        barcode: match ? match.barcode : "",
        qty,
        priceBuy,
        category: match ? match.category : "Прочее",
        isNew: !match
      });
    }
  }

  // Never invent a placeholder product when the spreadsheet cannot be parsed.
  return items;
}

// POST /api/parse-invoice - parse invoices (multimodal)
router.post('/parse-invoice', requireAuth(), async (req, res) => {
  try {
    const { fileName, mimeType, fileData, existingProducts = [], existingCategories = [] } = req.body;
    if (typeof fileData !== 'string' || !fileData.trim()) {
      return res.status(400).json({ error: "Данные файла отсутствуют." });
    }
    if (typeof fileName !== 'string' || !fileName.trim() || typeof mimeType !== 'string') {
      return res.status(400).json({ error: "Не удалось определить имя или формат файла." });
    }
    if (!Array.isArray(existingCategories)) return res.status(400).json({ error: "Некорректный список категорий." });
    if (!Array.isArray(existingProducts)) {
      return res.status(400).json({ error: "Некорректный список товаров для сопоставления." });
    }

    const normalizedFileName = fileName.toLowerCase();
    const normalizedMimeType = mimeType.toLowerCase();
    const isExcel = normalizedMimeType.includes("spreadsheetml") ||
                    normalizedMimeType.includes("excel") ||
                    normalizedFileName.endsWith(".xlsx") ||
                    normalizedFileName.endsWith(".xls");

    if (!ai) {
      if (isExcel) {
        const buffer = Buffer.from(fileData, 'base64');
        const workbook = XLSX.read(buffer, { type: 'buffer' });
        let extractedText = "";
        workbook.SheetNames.forEach(sheetName => {
          const worksheet = workbook.Sheets[sheetName];
          const csv = XLSX.utils.sheet_to_csv(worksheet);
          extractedText += `--- Лист: ${sheetName} ---\n${csv}\n\n`;
        });
        const items = parseCsvHeuristically(extractedText, existingProducts);
        return res.json({ items });
      } else {
        return res.status(503).json({
          error: "ИИ-распознавание изображений и PDF сейчас недоступно: GEMINI_API_KEY не настроен. Демонстрационные товары не создавались."
        });
      }
    }

    let parsedItems: any[] = [];
    let detectedSupplierName: string | null = null;

    if (isExcel) {
      const buffer = Buffer.from(fileData, 'base64');
      const workbook = XLSX.read(buffer, { type: 'buffer' });
      let extractedText = "";
      workbook.SheetNames.forEach(sheetName => {
        const worksheet = workbook.Sheets[sheetName];
        const csv = XLSX.utils.sheet_to_csv(worksheet);
        extractedText += `--- Лист: ${sheetName} ---\n${csv}\n\n`;
      });

      try {
        const prompt = `Вы — профессиональный бухгалтерский ИИ-ассистент.
Вам предоставлен текст, извлеченный из Excel-файла накладной поставщика:
\`\`\`csv
${extractedText}
\`\`\`

У нас в системе на данный момент зарегистрированы следующие товары:
${JSON.stringify(existingProducts, null, 2)}

Инструкции по разбору:
1. Определите название поставщика (организации, от которой поступает товар) по шапке документа. Не путайте его с покупателем/получателем. Если определить нельзя, верните null.
2. Поставщика определяйте по верхней части документа: строка с ИП/ООО/организацией, ИНН, адресом и телефоном — это поставщик. Поля после слов "КОМУ", "ПОЛУЧИЛ", "ПОКУПАТЕЛЬ", "ГРУЗОПОЛУЧАТЕЛЬ" — это покупатель/получатель, НЕ поставщик.
3. Найдите таблицу товаров только одной накладной. Не включайте итоги, НДС, подписи и строки из других документов.
4. Для каждой позиции извлеките точное название, фактическое количество единиц товара (не количество коробов), цену за единицу из колонки "ЦЕНА ЗА ШТ." и одну конкретную категорию.
5. Сначала выбирайте подходящую существующую категорию: ${JSON.stringify(existingCategories)}. Если подходящей нет — предложите короткое отдельное название. Не объединяйте категории через "/" или запятую, не создавайте составные категории вроде "Канцтовары/Чеклента". Не назначайте всем товарам одну категорию. Ценники и бумажные ярлыки обычно относятся к расходным материалам; контейнеры и пакеты — к упаковке/хозтоварам, если такая категория есть.
6. Сопоставьте товар со списком существующих товаров:
   - Если совпадает, используйте "barcode" и "category" существующего товара. Поле "isNew" должно быть false.
   - Если совпадений нет, то "isNew" должно быть true.
   - Если реального штрих-кода в документе нет, верните пустую строку. НИКОГДА не придумывайте и не генерируйте штрих-код при распознавании.

Верните результат СТРОГО в формате JSON:
{
  "supplierName": "Название поставщика или null",
  "items": [
    {
      "name": "Название товара",
      "barcode": "Штрихкод",
      "qty": 10,
      "priceBuy": 150.00,
      "category": "Категория",
      "isNew": true
    }
  ]
}`;

        const response = await generateContentWithRetry(ai, {
           model: "gemini-3.5-flash",
          contents: prompt,
        });

        const invoicePayload = extractInvoicePayload(response.text || "");
        parsedItems = invoicePayload.items;
        detectedSupplierName = invoicePayload.supplierName;
      } catch (err: any) {
        console.warn("Gemini Excel parsing failed, falling back to local heuristic:", err.message);
        parsedItems = [];
        return res.status(502).json({ error: "Не удалось распознать Excel через Gemini. Автоматический приблизительный импорт отключён, чтобы не создавать неверные товары. Попробуйте ещё раз или проверьте файл." });
      }
    } else {
      const imagePart = {
        inlineData: {
          mimeType: mimeType,
          data: fileData
        }
      };

      const prompt = `Вы — профессиональный бухгалтерский ИИ-ассистент с навыками компьютерного зрения (Vision OCR).
Перед вами фотография/скан или PDF-файл накладной поставщика. Определите поставщика по самой верхней шапке документа (ИП/ООО, ИНН, адрес, телефон). Текст после "КОМУ", "ПОЛУЧИЛ", "ПОКУПАТЕЛЬ", "ГРУЗОПОЛУЧАТЕЛЬ" — получатель, а не поставщик. Распознайте только одну накладную.
У нас в системе на данный момент зарегистрированы следующие товары:
${JSON.stringify(existingProducts, null, 2)}
Существующие категории: ${JSON.stringify(existingCategories)}
Для каждой строки извлеките точное название, фактическое количество единиц и цену за единицу из колонки "ЦЕНА ЗА ШТ.". Назначьте одну конкретную подходящую категорию, сначала из существующих. Не создавайте категории со слешем или через запятую и не назначайте всем товарам одну категорию.
${JSON.stringify(existingProducts, null, 2)}

Инструкции по разбору:
1. Найдите таблицу товаров в накладной.
2. Для каждой позиции извлеките name, qty (в штуках) и priceBuy (цена за штуку).
3. Сопоставьте с существующими товарами (isNew: false/true).
4. Извлекайте штрих-код только если он явно напечатан в документе. Если его нет или он неразборчив, верните пустую строку. Не выдумывайте штрих-коды.

Верните результат СТРОГО в JSON: {"supplierName":"название организации из верхней шапки","items":[{"name":"точное название","barcode":"","qty":10,"priceBuy":12.5,"priceSell":0,"category":"одна категория","isNew":true}]}.`;

      try {
        const response = await generateContentWithRetry(ai, {
            model: "gemini-3.5-flash",
          contents: [imagePart, prompt],
        });

        const invoicePayload = extractInvoicePayload(response.text || "");
        parsedItems = invoicePayload.items;
        detectedSupplierName = invoicePayload.supplierName;
      } catch (err: any) {
        console.warn("Gemini Image vision OCR failed, falling back to local mock placeholder:", err.message);
        return res.status(502).json({ error: "Gemini не смог распознать файл. Демонстрационные товары не создавались. Проверьте доступность ИИ и повторите загрузку." });
      }
    }

    return res.json({ items: parsedItems, supplierName: detectedSupplierName });
  } catch (error: any) {
    console.error("Critical error in /api/parse-invoice:", error);
    return res.status(500).json({ error: error.message });
  }
});

// POST /api/inventory/forecast - inventory forecasting
router.post('/inventory/forecast', requireAuth(), async (req, res) => {
  const { sales, products, ownerChatId, isAuto } = req.body;
  
  if (!ai) {
    const productList = products || [];
    const forecastData = {
      forecast: "📈 [ДЕМО-РЕЖИМ: Gemini не настроен] На основе локального анализа истории продаж рекомендуется поддерживать запас ходовых товаров. Категория 'Бытовая Химия' имеет стабильный спрос.",
      recommendedItems: productList.slice(0, 3).map((p: any) => ({
        name: p.name,
        suggestedQty: Math.max(5, (p.minStock || 5) * 2 - p.stock),
        velocity: "1.5 шт/день",
        provider: "Поставщик по умолчанию"
      })),
      orderDraftJson: JSON.stringify(productList.slice(0, 3).map((p: any) => ({
        name: p.name,
        qty: Math.max(5, (p.minStock || 5) * 2 - p.stock)
      })))
    };

    // Send forecast reports to Owner via Telegram
    const token = process.env.TELEGRAM_BOT_TOKEN_INTERNAL;
    const targetChatId = ownerChatId || process.env.OWNER_TELEGRAM_CHAT_ID;
    if (token && targetChatId) {
      try {
        const itemsText = forecastData.recommendedItems
          .map((i: any) => `• ${i.name}: ${i.suggestedQty} шт (Скорость: ${i.velocity})`)
          .join('\n');

        const mode = isAuto ? "🕒 [ФОНОВЫЙ]" : "🚀 [РУЧНОЙ]";
        const message = `📊 *AI АНАЛИЗ ЗАПАСОВ ${mode} (ДЕМО)*\n\n` +
                        `*Аналитика:*\n${forecastData.forecast}\n\n` +
                        `*Рекомендации к закупке:*\n${itemsText || 'Нет срочных рекомендаций'}\n\n` +
                        `_Прогноз Velocity & Seasonality_`;

        await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ 
            chat_id: targetChatId, 
            text: message,
            parse_mode: 'Markdown'
          })
        });
      } catch (tgError) {
        console.error("Failed to send forecast report to Telegram bot:", tgError);
      }
    }

    return res.json({ success: true, ...forecastData });
  }

  try {
    const prompt = `Проанализируй данные о продажах и остатках товаров для магазина. 
ТРЕБОВАНИЯ:
1. Рассчитай Velocity (скорость продаж) для каждого товара.
2. Учти сезонность (если данных достаточно).
3. Выяви товары, которые скоро закончатся (Stock-out Risk).
4. Сформируй JSON-черновик заказа для поставщиков.

Данные продаж (последние транзакции): ${JSON.stringify(sales?.slice(0, 70))}
Текущие остатки: ${JSON.stringify(products?.slice(0, 100))}

Верни результат в формате JSON:
{
  "forecast": "Общий аналитический отчет (Velocity, Seasonality, Риски)",
  "recommendedItems": [
    {"name": "Название", "suggestedQty": 10, "velocity": "2.5 шт/день", "provider": "Поставщик X"}
  ],
  "orderDraftJson": "Cтрока с JSON-черновиком заказа для экспорта"
}
Верни ТОЛЬКО JSON.`;

     const response = await generateContentWithRetry(ai, {
         model: "gemini-3.5-flash", 
      contents: prompt,
    });

    const responseText = response.text || "";
    const jsonStart = responseText.indexOf('{');
    const jsonEnd = responseText.lastIndexOf('}') + 1;
    
    if (jsonStart === -1 || jsonEnd === 0) {
      throw new Error("AI returned invalid JSON format.");
    }

    const jsonString = responseText.substring(jsonStart, jsonEnd);
    const forecastData = JSON.parse(jsonString);

    // Send forecast reports to Owner via Telegram
    const token = process.env.TELEGRAM_BOT_TOKEN_INTERNAL;
    const targetChatId = ownerChatId || process.env.OWNER_TELEGRAM_CHAT_ID;
    if (token && targetChatId) {
      try {
        const itemsText = forecastData.recommendedItems
          .map((i: any) => `• ${i.name}: ${i.suggestedQty} шт (Скорость: ${i.velocity})`)
          .join('\n');

        const mode = isAuto ? "🕒 [ФОНОВЫЙ]" : "🚀 [РУЧНОЙ]";
        const message = `📊 *AI АНАЛИЗ ЗАПАСОВ ${mode}*\n\n` +
                        `*Аналитика:*\n${forecastData.forecast}\n\n` +
                        `*Рекомендации к закупке:*\n${itemsText || 'Нет срочных рекомендаций'}\n\n` +
                        `_Прогноз Velocity & Seasonality_`;

        await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ 
            chat_id: targetChatId, 
            text: message,
            parse_mode: 'Markdown'
          })
        });
      } catch (tgError) {
        console.error("Failed to send forecast report to Telegram bot:", tgError);
      }
    }

    return res.json({ success: true, ...forecastData });
  } catch (e: any) {
    console.warn("Gemini API call failed, falling back to local forecasting rules:", e.message);

    const productList = products || [];
    const salesList = sales || [];

    // Simple rule-based local velocity calculation
    const salesCountMap: Record<string, number> = {};
    for (const sale of salesList) {
      if (Array.isArray(sale.items)) {
        for (const item of sale.items) {
          const pId = item.productId || item.productName;
          if (pId) {
            salesCountMap[pId] = (salesCountMap[pId] || 0) + (item.quantity || 0);
          }
        }
      }
    }

    // Identify low stock or fast-selling products
    const recommendedItems: any[] = [];
    const orderDraftItems: any[] = [];
    
    // Sort products by stock level deficiency or velocity
    for (const p of productList) {
      const soldQty = salesCountMap[p.id] || salesCountMap[p.name] || 0;
      const velocity = soldQty / 30; // assume 30 days period
      const isLowStock = p.stock <= (p.minStock || 5);
      
      if (isLowStock || velocity > 0) {
        const suggestedQty = Math.max(5, (p.minStock || 5) * 2 - p.stock);
        recommendedItems.push({
          name: p.name,
          suggestedQty,
          velocity: velocity > 0 ? `${velocity.toFixed(1)} шт/день` : "0 шт/день",
          provider: "Поставщик по умолчанию"
        });
        orderDraftItems.push({
          name: p.name,
          qty: suggestedQty
        });
      }
    }

    // Limit recommendations to top 5 for cleaner display
    const finalRecommendations = recommendedItems.slice(0, 5);
    const finalDraft = orderDraftItems.slice(0, 5);

    const forecastData = {
      success: true,
      forecast: `📈 [РЕЖИМ АВТОНОМИИ: Временная нагрузка на серверы Gemini] На основе локального анализа истории продаж (${salesList.length} транзакций) и текущих остатков на складе (${productList.length} наименований) рекомендуется пополнить запасы товаров, находящихся ниже критического минимума.`,
      recommendedItems: finalRecommendations,
      orderDraftJson: JSON.stringify(finalDraft)
    };

    // Send fallback message to Owner via Telegram
    const token = process.env.TELEGRAM_BOT_TOKEN_INTERNAL;
    const targetChatId = ownerChatId || process.env.OWNER_TELEGRAM_CHAT_ID;
    if (token && targetChatId) {
      try {
        const itemsText = finalRecommendations
          .map((i: any) => `• ${i.name}: ${i.suggestedQty} шт (Скорость: ${i.velocity})`)
          .join('\n');

        const mode = isAuto ? "🕒 [ФОНОВЫЙ]" : "🚀 [РУЧНОЙ]";
        const message = `📊 *АВТОНОМНЫЙ АНАЛИЗ ЗАПАСОВ ${mode}*\n\n` +
                        `*Аналитика:*\n${forecastData.forecast}\n\n` +
                        `*Рекомендации к закупке (Топ-5):*\n${itemsText || 'Нет срочных рекомендаций'}\n\n` +
                        `_Локальный расчет Velocity & Seasonality (Gemini offline)_`;

        await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ 
            chat_id: targetChatId, 
            text: message,
            parse_mode: 'Markdown'
          })
        });
      } catch (tgError) {
        console.error("Failed to send fallback forecast report to Telegram bot:", tgError);
      }
    }

    return res.json(forecastData);
  }
});


// POST /api/ai/cashier/interpret - convert a Russian cashier utterance into a validated POS proposal.
// The model never writes to the database or completes a sale. The client must confirm and
// execute every returned action through the existing POS handlers.
router.post('/ai/cashier/interpret', requireAuth(), async (req, res) => {
  try {
    const transcript = typeof req.body?.transcript === 'string' ? req.body.transcript.trim() : '';
    if (!transcript) return res.status(400).json({ error: 'Не удалось распознать фразу. Повторите команду.' });
    if (transcript.length > 1200) return res.status(413).json({ error: 'Команда слишком длинная. Скажите короче.' });
    if (!ai) return res.status(503).json({ error: 'AI Cashier временно недоступен: не настроен Gemini API.' });
    // Always load the authoritative catalogue and customer directory from PostgreSQL.
    // Client-supplied arrays are intentionally not trusted as the source of truth:
    // they can be stale, empty during initial loading, or incomplete on a PWA device.
    const [dbProducts, dbCustomers] = await Promise.all([
      db.select({
        id: products.id,
        name: products.name,
        barcode: products.barcode,
        sku: products.sku,
        unit: products.unit,
        saleUnit: products.saleUnit,
        stock: products.stock,
        priceSell: products.priceSell,
        priceWholesale: products.priceWholesale,
      }).from(products),
      db.select({
        id: customers.id,
        name: customers.name,
        phone: customers.phone,
      }).from(customers),
    ]);
    const productCatalog = dbProducts.map((p: any) => ({
      id: String(p.id),
      name: String(p.name),
      barcode: String(p.barcode || ''),
      sku: String(p.sku || ''),
      saleUnit: String(p.saleUnit || p.unit || 'шт.'),
      stock: Number(p.stock) || 0,
      priceSell: Number(p.priceSell) || 0,
      priceWholesale: p.priceWholesale == null ? null : Number(p.priceWholesale),
    }));
    const customerDirectory = dbCustomers.map((c: any) => ({
      id: String(c.id),
      name: String(c.name),
      phone: String(c.phone || ''),
    }));
    const cart = (Array.isArray(req.body?.cart) ? req.body.cart : []).slice(0,200).map((row:any)=>({productId:String(row?.productId||''),name:String(row?.name||'').slice(0,160),quantity:Number(row?.quantity)||0,unitPrice:Number(row?.unitPrice)||0,lineTotal:Number(row?.lineTotal)||0}));
    const totals = { subtotal:Number(req.body?.totals?.subtotal)||0, discount:Number(req.body?.totals?.discount)||0, total:Number(req.body?.totals?.total)||0 };
    // Answer current-receipt questions directly from the live POS payload. Do not ask
    // Gemini to reconstruct a receipt that the POS has already calculated.
    const normalizedTranscript = transcript.toLocaleLowerCase('ru-RU').replace(/ё/g, 'е');
    const asksReceiptContents = /(что|какие|перечисли|назови).{0,45}(в чеке|в корзине|добавлен|добавлены|покупк)|состав.{0,20}(чека|корзин)|что уже добав|мои товары в чеке/.test(normalizedTranscript);
    const asksReceiptTotal = /(итог|общая сумма|сколько.{0,30}(к оплате|чек|корзин)|сумма.{0,20}(чека|корзин))/.test(normalizedTranscript);
    if (asksReceiptContents || asksReceiptTotal) {
      const formatRub = (value: number) => new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 }).format(value);
      const lines = cart.map((row: any, index: number) => `${index + 1}. ${row.name} — ${row.quantity} × ${formatRub(row.unitPrice)} ₽ = ${formatRub(row.lineTotal)} ₽`);
      const message = cart.length
        ? `В текущем чеке ${cart.length} ${cart.length === 1 ? 'позиция' : 'позиций'}.\n${lines.join('\n')}\nИтого к оплате: ${formatRub(totals.total)} ₽.`
        : `Текущая корзина действительно пуста. Итого: ${formatRub(totals.total)} ₽.`;
      return res.json({ intent: 'answer', message, actions: [], items: [], customerId: null, paymentMethod: null });
    }
    // Deterministic ambiguity guard: if an add-like command names only a shared
    // part of multiple catalogue products, never let the model guess one variant.
    const requestsProductMutation = /\b(добав(?:ь|ить|ьте)?|полож(?:и|ить|ьте)?|внес(?:и|ти|ите)?|пробей|добавляй|закинь)\b/i.test(normalizedTranscript);
    if (requestsProductMutation) {
      const stopWords = new Set(['добавь','добавить','добавьте','добавляй','положи','положить','положьте','внеси','внести','внесите','пробей','закинь','пожалуйста','мне','нам','в','на','по','штук','штуки','штука','шт','упаковку','упаковки','упаковка','килограмм','кг','литров','литра','литр','есть','у','нас','товар','товара','товары']);
      const transcriptWords = normalizedTranscript.split(/[^а-яa-z0-9,]+/i).filter(Boolean);
      const catalogueWords = new Set(productCatalog.flatMap((p: any) => p.name.toLocaleLowerCase('ru-RU').replace(/ё/g, 'е').split(/[^а-яa-z0-9,]+/i).filter(Boolean)));
      const identifyingWords = [...new Set(transcriptWords.filter(word => !stopWords.has(word) && !/^\d+(?:[,.]\d+)?$/.test(word) && catalogueWords.has(word)))];
      if (identifyingWords.length >= 2) {
        const candidates = productCatalog.filter((p: any) => {
          const nameWords = new Set(p.name.toLocaleLowerCase('ru-RU').replace(/ё/g, 'е').split(/[^а-яa-z0-9,]+/i).filter(Boolean));
          return identifyingWords.every(word => nameWords.has(word));
        });
        if (candidates.length > 1) {
          const options = candidates.map((p: any) => `• ${p.name}`).join('\\n');
          return res.json({
            intent: 'clarify',
            message: `Нашёл несколько вариантов. Какой именно добавить?\\n${options}`,
            candidates: candidates.map((p: any) => ({ id: p.id, name: p.name })),
            actions: [], items: [], customerId: null, paymentMethod: null,
          });
        }
      }
    }
    const prompt = `Ты AI-кассир RetailOS. Определи: это команда изменить чек или обычный вопрос о товарах/текущем чеке?
Для обычного вопроса отвечай status=answer и actions=[]. Используй только переданные данные каталога и текущего чека. Не выдумывай цену, остаток, количество, скидку или сумму. Если товар неясен — status=clarify и попроси уточнить.
Поддерживай вопросы: цена товара и цена за N штук; общая сумма чека; список товаров и количества в чеке; количество конкретного товара; остаток на складе; предварительная стоимость нескольких единиц; гипотетическая сумма после добавления N (не изменяя чек); сравнение цен похожих товаров.
Для цены используй priceSell и сообщай единицу продажи. Для вопросов о текущем чеке используй cart и totals. Гипотетический расчёт явно называй предварительным. Вопрос о цене или остатке НИКОГДА не добавляет товар.
Для команд изменения чека поддерживаются: add_product, change_quantity, set_quantity, remove_product, select_customer, set_payment_method, clear_cart. Можно несколько действий за раз. Добавление без количества допускается только при явном «по одному/одна штука», иначе спроси.
КРИТИЧЕСКИ ВАЖНО ДЛЯ ПОИСКА ТОВАРА: сопоставляй фразу с полными названиями из каталога, не выбирай товар только по похожему началу названия. Если в каталоге есть варианты с общим названием, отличающиеся весом, объёмом, размером, фасовкой, цветом или другой характеристикой, и пользователь не назвал эту характеристику однозначно — верни status=clarify, actions=[] и перечисли варианты полными названиями, попросив выбрать. Например, на «майка золото, добавь пять штук» при нескольких вариантах «Майка Золото 10,5кг», «Майка Золото 5кг» и т.п. НЕ добавляй ни один вариант, сначала спроси какой именно. Если пользователь назвал точное уникальное название из каталога и количество, сразу верни add_product с ID именно этого товара. Не придумывай варианты, показывай только реальные позиции каталога.\nПри неоднозначном товаре/покупателе или количестве верни status=clarify, пустые actions и короткий вопрос. Не называй действие выполненным до ответа POS.
Не выполняй оплату/продажу. Очистка корзины требует подтверждения в интерфейсе.
Верни только JSON: {"status":"ok|clarify|not_found|answer","message":"короткий ответ","actions":[{"type":"add_product|change_quantity|set_quantity|remove_product","productId":"ID","quantity":1},{"type":"select_customer","customerId":"ID"},{"type":"set_payment_method","paymentMethod":"CASH|CARD|DEBT"},{"type":"clear_cart"}]}
Количество — целое 1..1000.
Каталог из PostgreSQL: ${JSON.stringify(productCatalog)}
Покупатели из PostgreSQL: ${JSON.stringify(customerDirectory)}
Текущий чек: ${JSON.stringify(cart)}
Итоги текущего чека: ${JSON.stringify(totals)}
Контекст незавершённого уточнения (если передан): ${JSON.stringify(req.body?.clarificationContext || null)}. Если контекст есть, воспринимай текущую фразу как ответ на предыдущий вопрос, а не как новую команду. Выбирать можно ТОЛЬКО из переданных candidates. Сохрани количество и намерение из originalTranscript. Если ответ однозначно соответствует одному кандидату — верни add_product с его точным ID и количеством из исходной команды. Если неоднозначно — status=clarify и actions=[]. Не добавляй товар, если пользователь не выбрал конкретный вариант.\nФраза: ${JSON.stringify(transcript)}`;
    const response = await generateContentWithRetry(ai,{model:"gemini-3.5-flash",contents:prompt,config:{responseMimeType:"application/json"}});
    const raw=String(response.text||'').trim(); let parsed:any;
    try{parsed=JSON.parse(raw);}catch{const start=raw.indexOf('{'),end=raw.lastIndexOf('}');if(start<0||end<=start)throw new Error('ИИ вернул некорректный ответ.');parsed=JSON.parse(raw.slice(start,end+1));}
    const status=['ok','clarify','not_found','answer'].includes(parsed?.status)?parsed.status:'clarify';
    const message=typeof parsed?.message==='string'?parsed.message.trim().slice(0,500):'Уточните команду.';
    if(status!=='ok')return res.json({intent:status,message,actions:[],items:[],customerId:null,paymentMethod:null});
    const productIds=new Set(productCatalog.map((p:any)=>p.id)),customerIds=new Set(customerDirectory.map((c:any)=>c.id));
    const actions=Array.isArray(parsed?.actions)?parsed.actions.slice(0,30).flatMap((a:any)=>{
      const type=String(a?.type||'');
      if(type==='add_product'||type==='set_quantity'||type==='change_quantity'){const productId=String(a.productId||''),quantity=Number(a.quantity);const validQuantity=type==='change_quantity'?Number.isSafeInteger(quantity)&&quantity!==0&&Math.abs(quantity)<=1000:Number.isSafeInteger(quantity)&&quantity>0&&quantity<=1000;return productIds.has(productId)&&validQuantity?[{type,productId,quantity}]:[];}
      if(type==='remove_product'){const productId=String(a.productId||'');return productIds.has(productId)?[{type,productId}]:[];}
      if(type==='select_customer'){const customerId=String(a.customerId||'');return customerIds.has(customerId)?[{type,customerId}]:[];}
      if(type==='set_payment_method')return ['CASH','CARD','DEBT'].includes(a.paymentMethod)?[{type,paymentMethod:a.paymentMethod}]:[];
      if(type==='clear_cart')return [{type}];
      return [];
    }):[];
    if(!actions.length||actions.length!==parsed.actions.length)return res.json({intent:'clarify',message:'Не удалось безопасно проверить все действия. Уточните команду; корзина не изменена.',actions:[],items:[],customerId:null,paymentMethod:null});
    return res.json({intent:'execute_actions',message,actions,items:[],customerId:null,paymentMethod:null});
  } catch(error:any){const detail=String(error?.message||error||'Unknown error').slice(0,1200);console.error('[AI Cashier] interpretation failed:',{name:error?.name,code:error?.code,status:error?.status||error?.statusCode,message:detail,requestId:req.headers['x-request-id']||null});return res.status(502).json({error:'Не удалось обработать команду. Попробуйте ещё раз.',code:'AI_CASHIER_INTERPRET_FAILED'});}
});


// POST /api/ai/cashier/live-token — issue a short-lived, single-use Gemini Live credential.
router.post('/ai/cashier/live-token', requireAuth(), async (req, res) => {
  const requestId = `live-${Date.now().toString(36)}`;
  const log = (stage: string, details: Record<string, unknown> = {}) =>
    console.info('[AI Live Diagnostic]', JSON.stringify({ requestId, stage, at: new Date().toISOString(), ...details }));
  const key = process.env.GEMINI_API_KEY;
  log('TOKEN_REQUEST_RECEIVED', { hasApiKey: Boolean(key), keyPrefix: key ? key.slice(0, 4) : null });
  if (!key) {
    log('TOKEN_REQUEST_FAILED', { reason: 'GEMINI_API_KEY_MISSING' });
    return res.status(503).json({ requestId, stage: 'TOKEN_REQUEST', code: 'GEMINI_API_KEY_MISSING', error: 'На сервере Render отсутствует GEMINI_API_KEY.' });
  }
  try {
    const liveModels = ['gemini-4-live', 'gemini-3.8-live', 'gemini-3-flash-live'];
    const excludedModels = Array.isArray(req.body?.excludeModels)
      ? req.body.excludeModels.filter((model: unknown): model is string => typeof model === 'string')
      : [];
    const modelsToTry = liveModels.filter(model => !excludedModels.includes(model));
    const failures: Array<{ model: string; status?: number; code?: string; message: string }> = [];
    if (!modelsToTry.length) {
      log('NO_MODELS_LEFT', { excludedModels });
      return res.status(503).json({ requestId, stage: 'MODEL_SELECTION', code: 'NO_MODELS_LEFT', error: 'Все модели уже проверены.', diagnostics: failures });
    }
    const liveAi = new GoogleGenAI({ apiKey: key, httpOptions: { apiVersion: 'v1alpha' } });
    for (const model of modelsToTry) {
      log('TOKEN_CREATE_STARTED', { model, apiVersion: 'v1alpha' });
      try {
        const now = Date.now();
        const token = await liveAi.authTokens.create({
          config: {
            uses: 1,
            expireTime: new Date(now + 30 * 60 * 1000).toISOString(),
            newSessionExpireTime: new Date(now + 60 * 1000).toISOString(),
            liveConnectConstraints: {
              model: `models/${model}`,
              config: {
                responseModalities: ['AUDIO' as any],
                inputAudioTranscription: {},
                outputAudioTranscription: {},
                sessionResumption: {},
              },
            },
          },
        });
        if (!token?.name) throw new Error('Google returned an empty ephemeral token');
        log('TOKEN_CREATE_SUCCEEDED', { model });
        res.setHeader('Cache-Control', 'no-store, private');
        return res.json({ requestId, token: token.name, model, diagnostics: [{ stage: 'TOKEN_CREATE_SUCCEEDED', model }] });
      } catch (error: any) {
        const message = String(error?.message || error || 'Unknown Google API error').slice(0, 1200);
        const status = Number(error?.status || error?.statusCode || error?.response?.status) || undefined;
        const code = String(error?.code || error?.error?.status || '').slice(0, 120);
        failures.push({ model, status, code, message });
        log('TOKEN_CREATE_FAILED', { model, status, code, message });
      }
    }
    log('ALL_MODELS_FAILED', { failures });
    return res.status(502).json({
      requestId, stage: 'TOKEN_CREATE', code: 'ALL_MODELS_FAILED',
      error: 'Google отклонил выдачу Live-токена для всех настроенных моделей.',
      diagnostics: failures,
    });
  } catch (error: any) {
    const message = String(error?.message || error || 'Unknown error').slice(0, 1200);
    const status = Number(error?.status || error?.statusCode || error?.response?.status) || undefined;
    log('TOKEN_ROUTE_EXCEPTION', { status, message });
    return res.status(502).json({ requestId, stage: 'TOKEN_ROUTE', code: 'TOKEN_ROUTE_EXCEPTION', error: message });
  }
});
export default router;
