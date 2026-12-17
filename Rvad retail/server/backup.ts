import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const execFileAsync = promisify(execFile);
const TELEGRAM_MAX_DOCUMENT_BYTES = 49 * 1024 * 1024;

export async function createAndSendTelegramBackup(token: string, chatId: number): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL не настроен на backend.');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'retailos-backup-'));
  const dumpPath = path.join(dir, `retailos-${new Date().toISOString().replace(/[:.]/g, '-')}.dump`);
  try {
    await execFileAsync('pg_dump', ['--format=custom', '--no-owner', '--no-acl', '--file', dumpPath, databaseUrl], { timeout: 45 * 60 * 1000 });
    const file = await stat(dumpPath);
    if (file.size > TELEGRAM_MAX_DOCUMENT_BYTES) {
      throw new Error('Файл резервной копии превышает лимит Telegram для отправки ботом. Файл не загружен и внешняя ссылка не создавалась.');
    }
    const form = new FormData();
    form.append('chat_id', String(chatId));
    form.append('caption', `RVAD RetailOS — резервная копия PostgreSQL\nДата UTC: ${new Date().toISOString()}\nФормат: PostgreSQL custom dump`);
    const bytes = await (await import('node:fs/promises')).readFile(dumpPath);
    form.append('document', new Blob([bytes]), path.basename(dumpPath));
    const response = await fetch(`https://api.telegram.org/bot${token}/sendDocument`, { method: 'POST', body: form });
    const result = await response.json() as { ok?: boolean; description?: string };
    if (!response.ok || !result.ok) throw new Error(result.description || `Telegram API HTTP ${response.status}`);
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
          console.log('[Backup] Daily PostgreSQL dump sent to owner Telegram.');
        } catch (error: any) {
          console.error('[Backup] Daily Telegram backup failed:', error?.message || error);
          const chatId = await getOwnerChatId().catch(() => null);
          if (chatId) {
            await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ chat_id: chatId, text: `❌ RVAD RetailOS: резервная копия не отправлена. ${error?.message || 'Неизвестная ошибка'}` })
            }).catch(() => undefined);
          }
        } finally { backupRunning = false; scheduleNext(); }
      } else scheduleNext();
    }, Math.max(1000, next.getTime() - now.getTime()));
  };
  scheduleNext();
}
