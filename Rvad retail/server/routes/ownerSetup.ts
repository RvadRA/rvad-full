import { Router } from 'express';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcrypt';
import { randomUUID, timingSafeEqual } from 'crypto';
import { db } from '../db/connection';
import { employees } from '../db/schema';
import { eq, sql } from 'drizzle-orm';
import { UserRole } from '../../src/types';

const router = Router();

// Basic per-process throttling for the one-time setup endpoint.
const attempts = new Map<string, { count: number; resetAt: number }>();
function allowAttempt(ip: string) {
  const now = Date.now();
  const current = attempts.get(ip);
  if (!current || current.resetAt <= now) {
    attempts.set(ip, { count: 1, resetAt: now + 15 * 60 * 1000 });
    return true;
  }
  if (current.count >= 5) return false;
  current.count += 1;
  return true;
}

router.get('/status', async (_req, res) => {
  try {
    const [owner] = await db.select({ id: employees.id })
      .from(employees)
      .where(eq(employees.role, UserRole.OWNER))
      .limit(1);
    const secret = process.env.OWNER_SETUP_SECRET || '';
    return res.json({
      setupRequired: !owner,
      setupConfigured: secret.length >= 32 && !!process.env.JWT_SECRET && process.env.JWT_SECRET.length >= 32,
    });
  } catch (error) {
    console.error('Owner setup status failed:', error);
    return res.status(503).json({ error: 'Не удалось проверить состояние первоначальной настройки.' });
  }
});

router.post('/owner', async (req, res) => {
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  if (!allowAttempt(ip)) {
    return res.status(429).json({ error: 'Слишком много попыток. Попробуйте через 15 минут.' });
  }

  const configuredSecret = process.env.OWNER_SETUP_SECRET || '';
  const suppliedSecret = typeof req.body?.setupSecret === 'string' ? req.body.setupSecret : '';
  if (configuredSecret.length < 32 || !process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
    return res.status(503).json({ error: 'Серверная первоначальная настройка не сконфигурирована.' });
  }

  const expected = Buffer.from(configuredSecret, 'utf8');
  const supplied = Buffer.from(suppliedSecret, 'utf8');
  if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) {
    return res.status(403).json({ error: 'Неверный ключ первоначальной настройки.' });
  }

  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  const phone = typeof req.body?.phone === 'string' ? req.body.phone.trim() : '';
  const pin = typeof req.body?.pin === 'string' ? req.body.pin : '';
  if (name.length < 2 || name.length > 100) return res.status(400).json({ error: 'Имя должно содержать от 2 до 100 символов.' });
  if (phone.length < 5 || phone.length > 30) return res.status(400).json({ error: 'Укажите корректный номер телефона.' });
  if (!/^\\d{4}$/.test(pin)) return res.status(400).json({ error: 'ПИН-код должен состоять ровно из 4 цифр.' });

  try {
    const pinHash = await bcrypt.hash(pin, 12);
    const employeeId = randomUUID();
    const owner = await db.transaction(async (tx) => {
      // Serialize setup attempts so only one first owner can be inserted.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(88442211)`);
      const [existingOwner] = await tx.select({ id: employees.id })
        .from(employees)
        .where(eq(employees.role, UserRole.OWNER))
        .limit(1);
      if (existingOwner) {
        const conflict: any = new Error('Первый владелец уже создан. Регистрация закрыта.');
        conflict.status = 409;
        throw conflict;
      }
      const [created] = await tx.insert(employees).values({
        id: employeeId,
        name,
        role: UserRole.OWNER,
        phone,
        pinHash,
        status: 'ACTIVE',
      }).returning({
        id: employees.id,
        name: employees.name,
        role: employees.role,
        phone: employees.phone,
        telegramChatId: employees.telegramChatId,
        isOnline: employees.isOnline,
        status: employees.status,
        joinDate: employees.joinDate,
      });
      return created;
    });

    const token = jwt.sign(
      { employeeId: owner.id, name: owner.name, role: owner.role },
      process.env.JWT_SECRET,
      { expiresIn: '8h' }
    );
    return res.status(201).json({ token, employee: { ...owner, documents: [] } });
  } catch (error: any) {
    if (error.status === 409) return res.status(409).json({ error: error.message });
    console.error('First owner creation failed:', error);
    return res.status(500).json({ error: 'Не удалось создать владельца. Проверьте подключение к базе данных.' });
  }
});

export default router;
