import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm, stat, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as XLSX from 'xlsx';
import { pool } from './db/connection';

const execFileAsync = promisify(execFile);
const TELEGRAM_MAX_DOCUMENT_BYTES = 49 * 1024 * 1024;

async function sendTelegramFile(token: string, chatId: number, filePath: string, caption: string): Promise<void> {
  const file = await stat(filePath);
  if (file.size > TELEGRAM_MAX_DOCUMENT_BYTES) {
    throw new Error(`Файл ${path.basename(filePath)} превышает лимит Telegram. Он не отправлен; внешняя ссылка не создавалась.`);
  }
  const form = new FormData();
  form.append('chat_id', String(chatId));
  form.append('caption', caption);
  const bytes = await readFile(filePath);
  form.append('document', new Blob([bytes]), path.basename(filePath));
  const response = await fetch(`https://api.telegram.org/bot${token}/sendDocument`, { method: 'POST', body: form });
  const result = await response.json() as { ok?: boolean; description?: string };
  if (!response.ok || !result.ok) throw new Error(result.description || `Telegram API HTTP ${response.status}`);
}

async function createExcelExport(filePath: string): Promise<void> {
  const workbook = XLSX.utils.book_new();
  const tables = await pool.query<{ table_name: string }>(
    `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name`
  );
  for (const { table_name } of tables.rows) {
    // Table names come from information_schema; quote identifiers safely.
    const identifier = '"' + table_name.replace(/"/g, '""') + '"';
    const result = await pool.query(`SELECT * FROM public.${identifier}`);
    // Excel cells are limited to 32,767 characters. Split long values into
    // continuation columns so the human-readable export never truncates data.
    const rows = result.rows.map(row => {
      const output: Record<string, unknown> = {};
      for (const [key, rawValue] of Object.entries(row)) {
        const value = rawValue instanceof Date ? rawValue.toISOString()
          : rawValue !== null && typeof rawValue === 'object' ? JSON.stringify(rawValue)
          : rawValue;
        if (typeof value === 'string' && value.length > 32767) {
          for (let offset = 0, part = 1; offset < value.length; offset += 32767, part++) {
            output[part === 1 ? key : `${key} [part ${part}]`] = value.slice(offset, offset + 32767);
          }
        } else {
          output[key] = value;
        }
      }
      return output;
    });
    const sheet = XLSX.utils.json_to_sheet(rows.length ? rows : [{ info: 'Нет записей' }]);
    // Excel sheet names are limited to 31 characters and cannot contain these characters.
    const baseName = table_name.replace(/[\\/?*:[\]]/g, '_').slice(0, 31) || 'Data';
    let sheetName = baseName;
    let suffix = 1;
    while (workbook.SheetNames.includes(sheetName)) {
      const ending = `_${suffix++}`;
      sheetName = baseName.slice(0, 31 - ending.length) + ending;
    }
    XLSX.utils.book_append_sheet(workbook, sheet, sheetName);
  }
  const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx', compression: true });
  await writeFile(filePath, buffer);
}

export async function createAndSendTelegramBackup(token: string, chatId: number): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL не настроен на backend.');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'retailos-backup-'));
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dumpPath = path.join(dir, `retailos-${stamp}.dump`);
  const excelPath = path.join(dir, `retailos-data-${stamp}.xlsx`);
  try {
    await execFileAsync('pg_dump', ['--format=custom', '--no-owner', '--no-acl', '--file', dumpPath, databaseUrl], { timeout: 45 * 60 * 1000 });
    await createExcelExport(excelPath);
    await sendTelegramFile(token, chatId, dumpPath, `RVAD RetailOS — полная резервная копия PostgreSQL\nДата UTC: ${new Date().toISOString()}\nФормат: .dump (для восстановления базы)`);
    await sendTelegramFile(token, chatId, excelPath, `RVAD RetailOS — данные для просмотра в Excel\nДата UTC: ${new Date().toISOString()}\nФормат: .xlsx (таблицы базы данных)`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

let backupRunning = false;

export function startDailyTelegramBackup(getOwnerChatId: () => Promise<number | null>, token?: string): void {
  if (!token) {
    console.warn('[Backup] TELEGRAM_BOT_TOKEN_INTERNAL is missing; daily Telegram backups are disabled.');
    return;
  }
  const scheduleNext = () => {
    const now = new Date();
    const next = new Date(now);
    next.setUTCHours(2, 15, 0, 0);
    if (next <= now) next.setUTCDate(next.getUTCDate() + 1);
    setTimeout(async () => {
      if (!backupRunning) {
        backupRunning = true;
        try {
          const chatId = await getOwnerChatId();
          if (!chatId) throw new Error('Не найден Telegram chat ID владельца с ролью OWNER.');
          await createAndSendTelegramBackup(token, chatId);
          console.log('[Backup] Daily PostgreSQL and Excel backups sent to owner Telegram.');
        } catch (error: any) {
          console.error('[Backup] Daily Telegram backup failed:', error?.message || error);
          const chatId = await getOwnerChatId().catch(() => null);
          if (chatId) {
            await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ chat_id: chatId, text: `❌ RVAD RetailOS: резервная копия не отправлена полностью. ${error?.message || 'Неизвестная ошибка'}` })
            }).catch(() => undefined);
          }
        } finally { backupRunning = false; scheduleNext(); }
      } else scheduleNext();
    }, Math.max(1000, next.getTime() - now.getTime()));
  };
  scheduleNext();
}
