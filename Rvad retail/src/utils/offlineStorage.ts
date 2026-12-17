/**
 * Durable browser storage for RetailOS offline work.
 * This module is intentionally additive: existing API and UI behavior remains unchanged
 * until individual POS workflows are migrated to these primitives.
 */

const DB_NAME = 'retailos-offline';
const DB_VERSION = 1;
const STORES = {
  records: 'records',
  queue: 'syncQueue',
  notifications: 'notifications',
} as const;

export interface OfflineQueueRecord<T = unknown> {
  id: string;
  type: string;
  payload: T;
  createdAt: string;
  status: 'PENDING' | 'SYNCING' | 'FAILED' | 'CONFLICT';
  attempts: number;
  lastError?: string;
}

export interface OfflineNotification {
  id: string;
  type: 'INFO' | 'SUCCESS' | 'WARNING' | 'ERROR';
  title: string;
  message: string;
  createdAt: string;
  read: boolean;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDatabase(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('IndexedDB недоступен в этом браузере.'));
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORES.records)) {
        db.createObjectStore(STORES.records, { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains(STORES.queue)) {
        const queue = db.createObjectStore(STORES.queue, { keyPath: 'id' });
        queue.createIndex('status', 'status', { unique: false });
        queue.createIndex('createdAt', 'createdAt', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORES.notifications)) {
        const notifications = db.createObjectStore(STORES.notifications, { keyPath: 'id' });
        notifications.createIndex('createdAt', 'createdAt', { unique: false });
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    request.onerror = () => {
      dbPromise = null;
      reject(request.error || new Error('Не удалось открыть локальную базу RetailOS.'));
    };
    request.onblocked = () => {
      dbPromise = null;
      reject(new Error('Обновление локальной базы заблокировано другой вкладкой.'));
    };
  });
  return dbPromise;
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Ошибка локального хранилища.'));
  });
}

export async function putOfflineRecord<T>(key: string, value: T): Promise<void> {
  const db = await openDatabase();
  const tx = db.transaction(STORES.records, 'readwrite');
  tx.objectStore(STORES.records).put({ key, value, updatedAt: new Date().toISOString() });
  await transactionDone(tx);
}

export async function getOfflineRecord<T>(key: string): Promise<T | undefined> {
  const db = await openDatabase();
  const row = await requestResult<{ key: string; value: T } | undefined>(
    db.transaction(STORES.records, 'readonly').objectStore(STORES.records).get(key)
  );
  return row?.value;
}

export async function enqueueOfflineTask<T>(task: OfflineQueueRecord<T>): Promise<void> {
  const db = await openDatabase();
  const tx = db.transaction(STORES.queue, 'readwrite');
  tx.objectStore(STORES.queue).put(task);
  await transactionDone(tx);
}

export async function getOfflineQueue(): Promise<OfflineQueueRecord[]> {
  const db = await openDatabase();
  const tasks = await requestResult<OfflineQueueRecord[]>(
    db.transaction(STORES.queue, 'readonly').objectStore(STORES.queue).getAll()
  );
  // IndexedDB getAll() is ordered by primary key, not enqueue time. Explicitly
  // sort by creation time so tasks replay in FIFO order after an app restart.
  return tasks.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

export async function updateOfflineTask(task: OfflineQueueRecord): Promise<void> {
  const db = await openDatabase();
  const tx = db.transaction(STORES.queue, 'readwrite');
  tx.objectStore(STORES.queue).put(task);
  await transactionDone(tx);
}

export async function removeOfflineTask(id: string): Promise<void> {
  const db = await openDatabase();
  const tx = db.transaction(STORES.queue, 'readwrite');
  tx.objectStore(STORES.queue).delete(id);
  await transactionDone(tx);
}

export async function addOfflineNotification(notification: OfflineNotification): Promise<void> {
  const db = await openDatabase();
  const tx = db.transaction(STORES.notifications, 'readwrite');
  tx.objectStore(STORES.notifications).put(notification);
  await transactionDone(tx);
}

export async function getOfflineNotifications(): Promise<OfflineNotification[]> {
  const db = await openDatabase();
  return requestResult(db.transaction(STORES.notifications, 'readonly').objectStore(STORES.notifications).getAll());
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('Не удалось сохранить данные.'));
    tx.onabort = () => reject(tx.error || new Error('Сохранение данных отменено.'));
  });
}


/** Export all IndexedDB offline data for a remote recovery snapshot. */
export async function exportOfflineState(): Promise<{
  records: Array<{ key: string; value: unknown; updatedAt?: string }>;
  queue: OfflineQueueRecord[];
  notifications: OfflineNotification[];
}> {
  const db = await openDatabase();
  const tx = db.transaction([STORES.records, STORES.queue, STORES.notifications], 'readonly');
  const [records, queue, notifications] = await Promise.all([
    requestResult<Array<{ key: string; value: unknown; updatedAt?: string }>>(tx.objectStore(STORES.records).getAll()),
    requestResult<OfflineQueueRecord[]>(tx.objectStore(STORES.queue).getAll()),
    requestResult<OfflineNotification[]>(tx.objectStore(STORES.notifications).getAll()),
  ]);
  return {
    records,
    queue: queue.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)),
    notifications,
  };
}
