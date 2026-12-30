/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { QueryClient, QueryClientProvider, useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api, apiTokenManager } from './utils/api';
import { getOfflineRecord, putOfflineRecord, enqueueOfflineTask, getOfflineQueue, updateOfflineTask, removeOfflineTask, exportOfflineState } from './utils/offlineStorage';
import {
  UserRole,
  Product,
  Category,
  Customer,
  Supplier,
  SaleTransaction,
  DebtPayment,
  StockCorrectionLog,
  SecurityAuditLog,
  SyncTask,
  CartItem,
  BusinessExpense,
  Employee,
  EmployeeDocument
} from './types';

// Component imports
import POS from './components/POS';
import PriceChecker from './components/PriceChecker';
import Inventory from './components/Inventory';
import DebtTracker from './components/DebtTracker';
import CRM from './components/CRM';
import Analytics from './components/Analytics';
import SyncManager from './components/SyncManager';
import AdminPanel from './components/AdminPanel';
import ArchitectureHub from './components/ArchitectureHub';
import Employees from './components/Employees';
import ExpensesManagement from './components/ExpensesManagement';
import DeadStock from './components/DeadStock';
import ShiftAuditDashboard from './components/ShiftAuditDashboard';
import Orders from './components/Orders';
import OwnerSetup from './components/OwnerSetup';
import { soundEngine } from './utils/audio';

import {
  Smartphone,
  Package,
  Shield,
  RefreshCw,
  TrendingUp,
  Users,
  Wifi,
  WifiOff,
  Bell,
  Sliders,
  Database,
  Lock,
  Menu,
  X,
  LogOut,
  Receipt,
  Clock,
  ChevronLeft,
  ChevronRight,
  ShoppingBag,
  Barcode
} from 'lucide-react';

const THEME_PRESETS: Record<string, { id: string, name: string, circleBg: string, circleBorder: string }> = {
  original: {
    id: 'original',
    name: 'Космическая',
    circleBg: 'bg-[#0F1115]',
    circleBorder: 'border-slate-705'
  },
  neutral: {
    id: 'neutral',
    name: 'Нейтральная',
    circleBg: 'bg-[#F3F4F6]',
    circleBorder: 'border-[#111827]'
  },
  sea: {
    id: 'sea',
    name: 'Морская волна',
    circleBg: 'bg-[#081E22]',
    circleBorder: 'border-[#86DCD0]'
  },
  peach: {
    id: 'peach',
    name: 'Персиковый сад',
    circleBg: 'bg-[#FDF3F0]',
    circleBorder: 'border-[#795548]'
  },
  lavender: {
    id: 'lavender',
    name: 'Лаванда',
    circleBg: 'bg-[#F0ECF6]',
    circleBorder: 'border-[#6A528F]'
  }
};

function AppContent() {
  // Stable per-installation identifier for remote recovery snapshots.
  const backupDeviceId = useMemo(() => {
    const key = 'retail_backup_device_id';
    let id = localStorage.getItem(key);
    if (!id) {
      id = typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `device-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      localStorage.setItem(key, id);
    }
    return id;
  }, []);

  const uploadOfflineRecoverySnapshot = async () => {
    if (!isOnline || !apiTokenManager.getToken()) return;
    try {
      const snapshot = await exportOfflineState();
      await api.backups.uploadOfflineSnapshot(backupDeviceId, {
        version: 1,
        capturedAt: new Date().toISOString(),
        ...snapshot,
      });
    } catch (error) {
      // Keep local IndexedDB as the source of truth; remote snapshot retries on
      // the next sync attempt and never discards queued operations.
      console.warn('Remote offline recovery snapshot was not uploaded:', error);
    }
  };

  // Navigation
  const [activeTab, setActiveTabState] = useState<string>(() => {
    return localStorage.getItem('retail_active_tab') || 'pos';
  });
  const setActiveTab = (tab: string) => {
    soundEngine.playClick();
    localStorage.setItem('retail_active_tab', tab);
    setActiveTabState(tab);
  };
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Sidebar collapse support
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState<boolean>(() => {
    return localStorage.getItem('retail_sidebar_collapsed') === 'true';
  });

  const toggleSidebar = () => {
    soundEngine.playClick();
    setIsSidebarCollapsed(prev => {
      const newVal = !prev;
      localStorage.setItem('retail_sidebar_collapsed', String(newVal));
      return newVal;
    });
  };

  // Theme support
  const [currentTheme, setCurrentTheme] = useState<string>(() => {
    return localStorage.getItem('retail_current_theme') || 'original';
  });

  useEffect(() => {
    localStorage.setItem('retail_current_theme', currentTheme);
  }, [currentTheme]);

  // Connection state is based on both browser connectivity and a real server/DB health check.
  const [isOnline, setIsOnline] = useState<boolean>(() => typeof navigator === 'undefined' ? false : navigator.onLine);
  const [serverStatus, setServerStatus] = useState<'checking' | 'online' | 'offline'>('checking');
  const toastThrottleRef = useRef(0);

  useEffect(() => {
    let disposed = false;
    let inFlight = false;
    const checkServer = async () => {
      if (inFlight || disposed) return;
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        setIsOnline(false);
        setServerStatus('offline');
        return;
      }
      inFlight = true;
      const controller = new AbortController();
      const timeout = window.setTimeout(() => controller.abort(), 8000);
      try {
        const response = await fetch('/api/health', {
          method: 'GET',
          cache: 'no-store',
          headers: { 'Accept': 'application/json' },
          signal: controller.signal,
        });
        const health = await response.json().catch(() => null);
        const reachable = response.ok && health?.ok === true && health?.database === 'ok';
        if (!disposed) {
          setIsOnline(reachable);
          setServerStatus(reachable ? 'online' : 'offline');
        }
      } catch {
        // A slow/unresponsive API is treated as offline; local IndexedDB work remains available.
        if (!disposed) {
          setIsOnline(false);
          setServerStatus('offline');
        }
      } finally {
        window.clearTimeout(timeout);
        inFlight = false;
      }
    };
    const onNetworkChange = () => { void checkServer(); };
    void checkServer();
    const interval = window.setInterval(checkServer, 20000);
    window.addEventListener('online', onNetworkChange);
    window.addEventListener('offline', onNetworkChange);
    window.addEventListener('focus', onNetworkChange);
    return () => {
      disposed = true;
      window.clearInterval(interval);
      window.removeEventListener('online', onNetworkChange);
      window.removeEventListener('offline', onNetworkChange);
      window.removeEventListener('focus', onNetworkChange);
    };
  }, []);
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const autoSyncAttemptedRef = useRef(false);

  // Brief status/action notifications; throttle repeated messages to avoid toast spam.
  const [telegramToast, setTelegramToast] = useState<{ message: string, type: 'OFFLINE' | 'ONLINE' } | null>(null);
  const notifyOnce = (message: string, type: 'OFFLINE' | 'ONLINE' = 'OFFLINE') => {
    const now = Date.now();
    if (now - toastThrottleRef.current < 2500) return;
    toastThrottleRef.current = now;
    setTelegramToast({ message, type });
  };

  // One shared notification lifecycle for all modules: auto-dismiss and manual close.
  useEffect(() => {
    if (!telegramToast) return;
    const timeout = window.setTimeout(() => setTelegramToast(null), 5000);
    return () => window.clearTimeout(timeout);
  }, [telegramToast]);

  const [syncLogs, setSyncLogs] = useState<string[]>([
    'Система RetailOS успешно запущена.',
    'Связь с сервером: Стабильная.',
    'Локальный кэш IndexedDB сверен с PostgreSQL.'
  ]);

  // Role management (Dynamic permissions switcher)
  const [currentUserId, setCurrentUserId] = useState<string | null>(() => {
    return localStorage.getItem('retail_current_user') || null;
  });
  // Read the last authenticated profile synchronously so the app never renders a
  // fabricated default role while IndexedDB or the server is still loading.
  const [cachedSessionEmployee, setCachedSessionEmployee] = useState<Employee | null>(() => {
    try {
      const raw = localStorage.getItem('retail_current_employee');
      return raw ? JSON.parse(raw) as Employee : null;
    } catch {
      return null;
    }
  });

  const queryClient = useQueryClient();
  const [jwtToken, setJwtToken] = useState<string | null>(() => apiTokenManager.getToken());
  const [authRequired, setAuthRequired] = useState<boolean>(() => !!currentUserId && !apiTokenManager.getToken());
  const [authPromptVisible, setAuthPromptVisible] = useState<boolean>(() => !!currentUserId && !apiTokenManager.getToken());
  const [reauthPin, setReauthPin] = useState('');
  const [reauthError, setReauthError] = useState('');
  const [reauthBusy, setReauthBusy] = useState(false);
  const [authenticatingEmployee, setAuthenticatingEmployee] = useState<Employee | null>(null);
  const [enteredPin, setEnteredPin] = useState('');
  const [pinError, setPinError] = useState('');

  // Local client-side offline queue and logs
  const [syncQueue, setSyncQueue] = useState<SyncTask[]>(() => {
    try {
      const cached = localStorage.getItem('retail_sync_queue');
      return cached ? JSON.parse(cached) : [];
    } catch (error) {
      console.warn('Legacy localStorage queue is unavailable; IndexedDB remains the durable store.', error);
      return [];
    }
  });

  useEffect(() => {
    // IndexedDB is the durable queue. localStorage is retained as a best-effort legacy fallback only.
    try {
      localStorage.setItem('retail_sync_queue', JSON.stringify(syncQueue));
    } catch (error) {
      console.warn('Legacy localStorage queue could not be updated; IndexedDB remains authoritative.', error);
    }
  }, [syncQueue]);

  useEffect(() => {
    getOfflineQueue().then(async tasks => {
      const knownIds = new Set(tasks.map(task => task.id));
      const legacyTasks = syncQueue.filter(task => !knownIds.has(task.id));
      await Promise.all(legacyTasks.map(task => enqueueOfflineTask({
        ...task,
        createdAt: task.timestamp,
        status: task.status === 'CONFLICT' ? 'CONFLICT' : 'PENDING',
        attempts: 0,
      })));
      const merged = new Map(syncQueue.map(task => [task.id, task]));
      tasks.forEach(task => {
        merged.set(task.id, {
          id: task.id,
          type: task.type as SyncTask['type'],
          payload: task.payload,
          timestamp: task.createdAt,
          status: task.status === 'CONFLICT' ? 'CONFLICT' : 'PENDING',
          attempts: task.attempts,
          lastError: task.lastError,
        } as SyncTask);
      });
      setSyncQueue(Array.from(merged.values()));
    }).catch(error => console.error('Не удалось восстановить очередь IndexedDB:', error));
  // Restore/migrate once at startup; later updates are persisted by the operation handlers.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // While any local operation is awaiting server acknowledgement, cached records
  // remain authoritative on this device. A server snapshot taken before replay
  // must never overwrite optimistic local state during a reload/refetch.
  const loadServerRecord = async <T,>(key: string, fetcher: () => Promise<T>): Promise<T> => {
    const cached = await getOfflineRecord<T>(key).catch(() => undefined);
    const queued = await getOfflineQueue().catch(() => []);
    if (cached !== undefined && queued.length > 0) return cached;
    try {
      const fresh = await fetcher();
      await putOfflineRecord(key, fresh);
      return fresh;
    } catch (error) {
      if (cached !== undefined) return cached;
      throw error;
    }
  };

  // React Query server-state definitions
  const { data: products = [] } = useQuery<Product[]>({
    queryKey: ['products'],
    queryFn: () => loadServerRecord<Product[]>('products', () => api.products.list()),
    enabled: !!currentUserId
  });

  const { data: categories = [] } = useQuery<Category[]>({
    queryKey: ['categories'],
    queryFn: async () => {
      return loadServerRecord<Category[]>('categories', () => api.categories.list());
    },
    enabled: !!currentUserId
  });

  const { data: expenses = [] } = useQuery<BusinessExpense[]>({
    queryKey: ['expenses'],
    queryFn: async () => {
      return loadServerRecord<BusinessExpense[]>('expenses', () => api.expenses.list());
    },
    enabled: !!currentUserId
  });

  const { data: customers = [] } = useQuery<Customer[]>({
    queryKey: ['customers'],
    queryFn: async () => {
      return loadServerRecord<Customer[]>('customers', () => api.customers.list());
    },
    enabled: !!currentUserId,
    refetchInterval: 2000
  });

  const { data: suppliers = [] } = useQuery<Supplier[]>({
    queryKey: ['suppliers'],
    queryFn: async () => {
      return loadServerRecord<Supplier[]>('suppliers', () => api.suppliers.list());
    },
    enabled: !!currentUserId
  });

  const { data: sales = [] } = useQuery<SaleTransaction[]>({
    queryKey: ['sales'],
    queryFn: async () => {
      return loadServerRecord<SaleTransaction[]>('sales', () => api.sales.list());
    },
    enabled: !!currentUserId,
    refetchInterval: 2000
  });

  const { data: debtPayments = [] } = useQuery<DebtPayment[]>({
    queryKey: ['debtPayments'],
    queryFn: async () => {
      return loadServerRecord<DebtPayment[]>('debtPayments', () => api.debtPayments.list());
    },
    enabled: !!currentUserId,
    refetchInterval: 2000
  });

  const { data: correctionLogs = [] } = useQuery<StockCorrectionLog[]>({
    queryKey: ['correctionLogs'],
    queryFn: async () => {
      return loadServerRecord<StockCorrectionLog[]>('correctionLogs', () => api.stockCorrections.list());
    },
    enabled: !!currentUserId
  });

  const { data: employees = [] } = useQuery<Employee[]>({
    queryKey: ['employees'],
    queryFn: async () => {
      try {
        const fresh = await api.employees.list();
        const signedInEmployee = fresh.find(employee => employee.id === currentUserId);
        if (signedInEmployee) {
          setCachedSessionEmployee(signedInEmployee);
          localStorage.setItem('retail_current_employee', JSON.stringify(signedInEmployee));
          await putOfflineRecord('retail_current_employee', signedInEmployee);
        }
        return fresh;
      } catch (error) {
        try {
          const cachedSessionEmployee = await getOfflineRecord<Employee>('retail_current_employee');
          if (cachedSessionEmployee) return [cachedSessionEmployee];
        } catch (storageError) {
          console.warn('Профиль сотрудника в IndexedDB недоступен:', storageError);
        }
        try {
          const localEmployee = localStorage.getItem('retail_current_employee');
          if (localEmployee) return [JSON.parse(localEmployee) as Employee];
        } catch (storageError) {
          console.warn('Локальный профиль сотрудника недоступен:', storageError);
        }
        throw error;
      }
    },
    enabled: !!currentUserId
  });

  const { data: activeEmployees = [] } = useQuery<Employee[]>({
    queryKey: ['activeEmployees'],
    queryFn: () => fetch('/api/auth/employees').then(res => res.json()),
    enabled: !currentUserId
  });

  const {
    data: ownerSetupStatus,
    isLoading: ownerSetupLoading,
    error: ownerSetupError,
  } = useQuery({
    queryKey: ['ownerSetupStatus'],
    queryFn: () => api.auth.getSetupStatus(),
    enabled: !currentUserId,
    retry: 1,
    refetchOnWindowFocus: true,
  });

  const currentUser = employees.find(e => e.id === currentUserId)
    || (cachedSessionEmployee?.id === currentUserId ? cachedSessionEmployee : null);
  const currentRole = currentUser?.role || UserRole.CASHIER;
  const currentName = currentUser?.name || 'Гость';
  const roleDisplay = currentRole === UserRole.OWNER ? 'Владелец' : currentRole === UserRole.ADMIN ? 'Администратор' : currentRole === UserRole.WAREHOUSE ? 'Кладовщик' : 'Кассир';

  const { data: auditLogs = [] } = useQuery<SecurityAuditLog[]>({
    queryKey: ['auditLogs'],
    queryFn: () => api.auditLogs.list(),
    enabled: !!currentUserId && (currentRole === UserRole.OWNER || currentRole === UserRole.ADMIN),
    refetchInterval: 15000,
    refetchOnWindowFocus: true,
  });

  // API unauthorized event handler redirecting to login screen
  useEffect(() => {
    const handleUnauthorized = () => {
      // Keep the locally restored employee session when the server token expires.
      // Offline work remains available; server-only actions wait for reconnection.
      setJwtToken(null);
      setAuthRequired(true);
      setAuthPromptVisible(true);
      setReauthPin('');
      setReauthError('Сервер отклонил сессию. Введите PIN-код, чтобы продолжить синхронизацию.');
    };
    window.addEventListener('api-unauthorized', handleUnauthorized);
    return () => window.removeEventListener('api-unauthorized', handleUnauthorized);
  }, []);

  // Sync active session state to server so Telegram Bot can calculate metrics in real-time
  useEffect(() => {
    const syncSessionState = async () => {
      if (!currentUserId || !jwtToken) return;
      try {
        const activeUser = employees.find(e => e.id === currentUserId);
        const activeCashierName = activeUser ? activeUser.name : 'Айбек';

        // Keep the token used by this background request. State may change
        // while the request is in flight (for example, after a successful PIN re-login).
        const requestToken = jwtToken;
        const response = await fetch('/api/session/sync', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${requestToken}`
          },
          body: JSON.stringify({
            activeCashier: activeCashierName
          })
        });

        if (response.status === 401) {
          // A late response from an older session must not invalidate a fresh login.
          if (requestToken === apiTokenManager.getToken()) {
            apiTokenManager.setToken(null);
            window.dispatchEvent(new Event('api-unauthorized'));
          }
          return;
        }
        const data = await response.json();
        if (data.ok) {
          // Invalidate CRM/debt data if bot updated them on backend
          queryClient.invalidateQueries({ queryKey: ['customers'] });
          queryClient.invalidateQueries({ queryKey: ['debtPayments'] });
        }
      } catch (err) {
        console.error("Failed to sync session state with the Express backend:", err);
      }
    };

    const delayTimer = setTimeout(syncSessionState, 1000);
    return () => clearTimeout(delayTimer);
  }, [products, sales, customers, debtPayments, employees, currentUserId, jwtToken]);

  // Listen for physical keyboard PIN presses when PIN entry is active
  useEffect(() => {
    if (!authenticatingEmployee) return;

    const pinLength = 4;

    const handlePhysicalKeyPress = (val: string) => {
      soundEngine.playClick();
      setPinError('');
      if (val === 'C') {
        setEnteredPin('');
      } else if (val === 'B') {
        setEnteredPin(prev => prev.slice(0, -1));
      } else {
        if (enteredPin.length < pinLength) {
          const newPin = enteredPin + val;
          setEnteredPin(newPin);

          if (newPin.length === pinLength) {
            api.auth.login(newPin, authenticatingEmployee.id).then(async (res) => {
              soundEngine.playAuthSuccess();

              // Keep the authenticated employee available after app/browser/device restart.

              try {

                await putOfflineRecord('retail_current_employee', res.employee);

                localStorage.setItem('retail_current_employee', JSON.stringify(res.employee));

              } catch (storageError) {

                // A storage failure must not turn a successful online login into a PIN error.

                try {

                  localStorage.setItem('retail_current_employee', JSON.stringify(res.employee));

                } catch (fallbackError) {

                  console.warn('Профиль сотрудника не удалось сохранить локально:', fallbackError);

                }

                console.warn('Не удалось сохранить профиль в IndexedDB:', storageError);

              }

              setCachedSessionEmployee(res.employee);
              setCurrentUserId(res.employee.id);

              setJwtToken(res.token);

              setAuthenticatingEmployee(null);

              setEnteredPin('');

              queryClient.invalidateQueries();
            }).catch(() => {
              soundEngine.playError();
              setPinError('Неверный ПИН-код!');
              setEnteredPin('');
            });
          }
        }
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (/^\d$/.test(e.key)) {
        handlePhysicalKeyPress(e.key);
      } else if (e.key === 'Backspace') {
        handlePhysicalKeyPress('B');
      } else if (e.key === 'Escape') {
        setAuthenticatingEmployee(null);
        setEnteredPin('');
        setPinError('');
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [authenticatingEmployee, enteredPin]);

  // AI forecasts are user-initiated from the AI module only.
  // Do not run forecasts in the background or show connection warnings on app startup.

  // Persist currentUserId locally
  useEffect(() => {
    if (currentUserId) {
      localStorage.setItem('retail_current_user', currentUserId);
    } else {
      localStorage.removeItem('retail_current_user');
    }
  }, [currentUserId]);

  // Redirect restricted roles to 'pos' if their stored tab is not accessible
  useEffect(() => {
    if (currentUserId && employees.length > 0) {
      const user = employees.find(e => e.id === currentUserId);
      const role = user?.role || UserRole.CASHIER;
      
      if (role === UserRole.CASHIER) {
        const allowedCashierTabs = ['pos', 'orders', 'crm', 'sync'];
        if (!allowedCashierTabs.includes(activeTab)) {
          setActiveTab('pos');
        }
      } else if (role === UserRole.WAREHOUSE) {
        const allowedWarehouseTabs = ['pos', 'inventory', 'orders', 'crm', 'deadstock', 'sync'];
        if (!allowedWarehouseTabs.includes(activeTab)) {
          setActiveTab('pos');
        }
      }
    }
  }, [currentUserId, employees, activeTab]);

  const sendTelegramNotification = async (message: string) => {
    if (!isOnline) {
      setSyncLogs(prev => [...prev, '[ONLINE ONLY] Telegram-уведомление не отправлено: требуется интернет.']);
      setTelegramToast({ message: 'Telegram-уведомления доступны только при подключении к интернету.', type: 'OFFLINE' });
      return;
    }
    try {
      const owners = employees.filter(e => e.role === UserRole.OWNER && e.telegramChatId);
      if (owners.length === 0) return;

      const uniqueChatIds = Array.from(new Set(owners.map(o => o.telegramChatId)));

      for (const chatId of uniqueChatIds) {
        await api.telegram.send(chatId, message, 'internal');
      }
    } catch (error: any) {
      console.error("Failed to send telegram notification:", error);
      setSyncLogs(prev => [...prev, `[ONLINE ONLY] Ошибка отправки Telegram: ${error.message || 'сервер недоступен'}.`]);
      setTelegramToast({ message: 'Не удалось отправить Telegram-уведомление. Проверьте подключение.', type: 'OFFLINE' });
    }
  };

  // Helper: append new security audit logs

  const lastNotifiedOnline = useRef<boolean | null>(null);

  // Notify only when the verified server connection changes; navigation remains available offline.
  useEffect(() => {
    if (!currentUserId) {
      lastNotifiedOnline.current = null;
      return;
    }

    // Skip if the status hasn't changed to prevent duplicate triggers
    if (lastNotifiedOnline.current === isOnline) return;

    // Skip sending an online notification for the initial load
    if (lastNotifiedOnline.current === null && isOnline) {
      lastNotifiedOnline.current = isOnline;
      return;
    }

    notifyOnce(isOnline
      ? `Связь с сервером восстановлена. В очереди: ${syncQueue.length} операций.`
      : 'Сервер недоступен. RetailOS продолжает работу с локальными данными.', isOnline ? 'ONLINE' : 'OFFLINE');
    lastNotifiedOnline.current = isOnline;
  }, [isOnline, currentUserId, currentName]);

  const addAuditLog = async (action: string, details: string, severity: 'INFO' | 'WARNING' | 'DANGER' = 'INFO') => {
    try {
      await api.auditLogs.create({
        role: currentRole,
        user: `${currentName} (${roleDisplay})`,
        action,
        details,
        severity
      });
      queryClient.invalidateQueries({ queryKey: ['auditLogs'] });
    } catch (e) {
      console.error("Failed to create audit log:", e);
    }

    // Fraud/Security Alerts to Telegram
    if (severity === 'DANGER' || severity === 'WARNING') {
      sendTelegramNotification(`⚠️ ФРОД-МОНИТОРИНГ:\n\nСобытие: ${action}\nДетали: ${details}\nПользователь: ${currentName || 'Гость'}`);
    }
  };

  const handleCloseShift = () => {
    try {
      const now = new Date();
      const todayStr = now.toLocaleDateString('ru-RU');

      // Calculate today's stats - use safer date check
      const todaySales = sales.filter(s => {
        try {
          return new Date(s.timestamp).toDateString() === now.toDateString();
        } catch (e) {
          return false;
        }
      });

      const totalRev = todaySales.reduce((sum, s) => sum + s.finalPrice, 0);
      const totalCost = todaySales.reduce((sum, s) => sum + s.totalPriceBuy, 0);
      const profit = Math.max(0, totalRev - totalCost);

      const getRoleDisplayLocal = (role: UserRole) => {
        switch (role) {
          case UserRole.OWNER: return 'Владелец';
          case UserRole.ADMIN: return 'Администратор';
          case UserRole.WAREHOUSE: return 'Кладовщик';
          case UserRole.CASHIER: return 'Кассир';
          default: return role;
        }
      };

      const onlineEmployees = employees.filter(e => e.isOnline && e.status === 'ACTIVE');
      const operatorsList = onlineEmployees.length > 0
        ? onlineEmployees.map(e => `  • ${e.name} (${getRoleDisplayLocal(e.role)})`).join('\n')
        : '  • Нет операторов в сети';

      const report = `🏁 Смена закрыта (${todayStr})\n\n` +
        `💰 Выручка: ${totalRev.toLocaleString()} руб.\n` +
        `📈 Прибыль: ${profit.toLocaleString()} руб.\n` +
        `🧾 Чеков пробито: ${todaySales.length} шт.\n\n` +
        `👥 Активные операторы в смене:\n${operatorsList}\n\n` +
        `👤 Смену закрыл(а): ${currentName} (${roleDisplay})\n` +
        `⏰ Время: ${now.toLocaleTimeString('ru-RU')}`;

      sendTelegramNotification(report);
      addAuditLog('Смена закрыта', `Итого за день: ${totalRev} руб. прибыль ${profit} руб.`);

      // Force logout after shift closure for UX clarity
      handleLogout();
    } catch (err) {
      console.error("Shift closure failed:", err);
      // Even if notification fails, we should logout
      handleLogout();
    }
  };

  /**
   * Action Handler: Formulate POS Sales Checkout
   */
  /**
   * Safe notification for low stock levels
   */
  const checkLowStockAlerts = (updatedProducts: Product[], previousProducts: Product[]) => {
    updatedProducts.forEach(newP => {
      const oldP = previousProducts.find(p => p.id === newP.id);
      if (oldP && newP.stock <= newP.minStock && oldP.stock > newP.minStock) {
        sendTelegramNotification(`🔔 КРИТИЧЕСКИЙ ОСТАТОК:\n\nТовар: ${newP.name}\nОсталось: ${newP.stock} ${newP.unit}\nМинимум: ${newP.minStock} ${newP.unit}`);
      }
    });
  };

  const createOfflineSyncTask = async (type: SyncTask['type'], payload: any, timestamp = new Date().toISOString()) => {
    const randomId = typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const task: SyncTask = { id: `task-${randomId}`, type, payload, timestamp, status: 'PENDING' };
    await enqueueOfflineTask({ ...task, createdAt: timestamp, status: 'PENDING', attempts: 0 });
    setSyncQueue(prev => [...prev.filter(item => item.id !== task.id), task]);
    if (!isOnline) notifyOnce('Операция сохранена на этом устройстве и ожидает синхронизации.', 'OFFLINE');
    return task;
  };

  const createAndSyncOfflineTask = async (
    type: SyncTask['type'],
    payload: any,
    timestamp = new Date().toISOString()
  ) => {
    // Mark syncing before adding to React state so the reconnect effect cannot race
    // this immediate single-operation request.
    setIsSyncing(true);
    let task: SyncTask | undefined;
    try {
      task = await createOfflineSyncTask(type, payload, timestamp);
      if (!isOnline) return false;

      // Preserve FIFO ordering: never send a newer operation ahead of older queued work.
      const queuedTasks = await getOfflineQueue();
      if (queuedTasks.some(item => item.id !== task!.id)) {
        autoSyncAttemptedRef.current = false;
        return false;
      }

      await uploadOfflineRecoverySnapshot();
      const response = await api.sync.sessionSync([task]);
      const result = response.tasksResults?.find(item => item.taskId === task!.id);
      if (result?.status === 'RESOLVED') {
        await removeOfflineTask(task.id);
        setSyncQueue(previous => previous.filter(item => item.id !== task!.id));
        queryClient.invalidateQueries();
        return true;
      }

      const status = result?.status === 'CONFLICT' ? 'CONFLICT' : 'PENDING';
      const stored = await getOfflineQueue();
      const previousAttempts = stored.find(item => item.id === task!.id)?.attempts || 0;
      await updateOfflineTask({
        ...task,
        createdAt: task.timestamp,
        status,
        attempts: previousAttempts + 1,
        lastError: result?.error || 'Сервер не подтвердил выполнение операции.',
      });
      setSyncQueue(previous => previous.map(item => item.id === task!.id ? {
        ...item,
        status,
        attempts: previousAttempts + 1,
        lastError: result?.error || 'Сервер не подтвердил выполнение операции.',
      } : item));
      return false;
    } catch (error: any) {
      if (task) {
        const stored = await getOfflineQueue().catch(() => []);
        const previousAttempts = stored.find(item => item.id === task!.id)?.attempts || 0;
        await updateOfflineTask({
          ...task,
          createdAt: task.timestamp,
          status: 'PENDING',
          attempts: previousAttempts + 1,
          lastError: String(error?.message || error),
        }).catch(storageError => console.error('Не удалось сохранить ошибку синхронизации:', storageError));
      }
      console.warn('Операция оставлена в локальной очереди:', error);
      return false;
    } finally {
      setIsSyncing(false);
    }
  };

  const handleAddTransaction = async (
    cart: CartItem[],
    paymentMethod: 'CASH' | 'CARD' | 'DEBT' | 'SPLIT',
    paidCash: number,
    paidCard: number,
    paidDebt: number,
    customerId?: string
  ) => {
    const saleId = `sale-${typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`}`;
    const timestamp = new Date().toISOString();

    const itemsForSale = cart.map(item => ({
      productId: item.product.id,
      productName: item.product.name,
      quantity: item.quantity,
      unit: item.product.unit,
      baseQuantity: item.quantity,
      priceBuy: item.product.priceBuy,
      priceSell: Math.round(item.customPrice ?? item.product.priceSell),
      discountPercent: item.discountPercent
    }));

    const totalBeforeDiscount = cart.reduce((sum, item) => sum + (Math.round(item.customPrice ?? item.product.priceSell) * item.quantity), 0);
    const client = customers.find(c => c.id === customerId);
    const clientDiscPercent = client ? client.discountPercent : 0;

    const totalDiscount = Math.round(cart.reduce((sum, item) => {
      const currentPrice = Math.round(item.customPrice ?? item.product.priceSell);
      const itemDisc = (currentPrice * item.quantity) * (item.discountPercent / 100);
      const custBonus = ((currentPrice * item.quantity) - itemDisc) * (clientDiscPercent / 100);
      return sum + itemDisc + custBonus;
    }, 0));

    const finalPrice = Math.max(0, totalBeforeDiscount - totalDiscount);
    const totalPriceBuy = Math.round(cart.reduce((sum, item) => sum + (item.product.priceBuy * item.quantity), 0));

    const newSale: SaleTransaction = {
      id: saleId,
      timestamp,
      cashierName: currentName,
      items: itemsForSale,
      totalPriceBuy,
      totalBeforeDiscount,
      totalDiscount,
      finalPrice,
      paymentMethod,
      paidCash,
      paidCard,
      paidDebt,
      customerId,
      synced: isOnline
    };

    const persistOfflineSale = async () => {
      const offlineSale = { ...newSale, synced: false };
      await createOfflineSyncTask('SALE_TRANSACTION', offlineSale, timestamp);

      const currentSales = queryClient.getQueryData<SaleTransaction[]>(['sales']) || sales;
      const nextSales = [...currentSales.filter(item => item.id !== offlineSale.id), offlineSale];
      await putOfflineRecord('sales', nextSales);
      queryClient.setQueryData(['sales'], nextSales);

      const currentProducts = queryClient.getQueryData<Product[]>(['products']) || products;
      const nextProducts = currentProducts.map(product => {
        const soldQuantity = itemsForSale.filter(item => item.productId === product.id)
          .reduce((sum, item) => sum + item.quantity, 0);
        return soldQuantity > 0
          ? { ...product, stock: Math.max(0, product.stock - soldQuantity) }
          : product;
      });
      await putOfflineRecord('products', nextProducts);
      queryClient.setQueryData(['products'], nextProducts);

      const debtIncrease = paymentMethod === 'DEBT' ? finalPrice : paidDebt;
      if (customerId && debtIncrease > 0) {
        const currentCustomers = queryClient.getQueryData<Customer[]>(['customers']) || customers;
        const nextCustomers = currentCustomers.map(customer => customer.id === customerId
          ? { ...customer, debt: customer.debt + debtIncrease }
          : customer);
        await putOfflineRecord('customers', nextCustomers);
        queryClient.setQueryData(['customers'], nextCustomers);
      }

      setSyncLogs(prev => [
        ...prev,
        `[ОФЛАЙН] Создан локальный чек #${saleId.split('-').pop()?.toUpperCase() || saleId.toUpperCase()}. Чек и очередь сохранены в IndexedDB.`
      ]);
      return offlineSale;
    };

    if (isOnline) {
      try {
        await api.sales.checkout({ ...newSale });
        queryClient.invalidateQueries({ queryKey: ['sales'] });
        queryClient.invalidateQueries({ queryKey: ['products'] });
        queryClient.invalidateQueries({ queryKey: ['customers'] });
        queryClient.invalidateQueries({ queryKey: ['auditLogs'] });
        queryClient.invalidateQueries({ queryKey: ['correctionLogs'] });
      } catch (error: any) {
        if (error?.status && error.status < 500) throw error;
        // Reuse the same receipt ID: if the server committed before the response was lost,
        // the sync endpoint recognizes the existing receipt and will not charge twice.
        console.warn('Sale checkout deferred to offline sync:', error);
        return await persistOfflineSale();
      }
    } else {
      return await persistOfflineSale();
    }
    return newSale;
  };

  const handleAddDebtPayment = async (customerId: string, amount: number, method: 'CASH' | 'CARD') => {
    const timestamp = new Date().toISOString();
    const customerName = customers.find(c => c.id === customerId)?.name || 'Неизвестный клиент';

    const newPayment: DebtPayment = {
      id: `pay-${typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`}`,
      customerId,
      customerName,
      amount,
      paymentMethod: method,
      timestamp,
      synced: isOnline
    };

    const persistOfflinePayment = async () => {
      const offlinePayment = { ...newPayment, synced: false };
      await createOfflineSyncTask('DEBT_PAYMENT', offlinePayment, timestamp);
      const currentPayments = queryClient.getQueryData<DebtPayment[]>(['debtPayments']) || debtPayments;
      const nextPayments = [...currentPayments.filter(item => item.id !== offlinePayment.id), offlinePayment];
      await putOfflineRecord('debtPayments', nextPayments);
      queryClient.setQueryData(['debtPayments'], nextPayments);
      const currentCustomers = queryClient.getQueryData<Customer[]>(['customers']) || customers;
      const nextCustomers = currentCustomers.map(customer => customer.id === customerId
        ? { ...customer, debt: Math.max(0, customer.debt - amount) }
        : customer);
      await putOfflineRecord('customers', nextCustomers);
      queryClient.setQueryData(['customers'], nextCustomers);
      setSyncLogs(prev => [...prev, `[ОФЛАЙН] Погашение долга клиента '${customerName}' на ${amount} сохранено локально и ожидает синхронизации.`]);
    };

    if (isOnline) {
      try {
        await api.debtPayments.create({ ...newPayment });
        queryClient.invalidateQueries({ queryKey: ['debtPayments'] });
        queryClient.invalidateQueries({ queryKey: ['customers'] });
        queryClient.invalidateQueries({ queryKey: ['auditLogs'] });
      } catch (error: any) {
        if (error?.status && error.status < 500) throw error;
        // Keep the original payment ID: the server may have committed before the connection failed.
        await persistOfflinePayment();
      }
    } else {
      await persistOfflinePayment();
    }
  };

  const createProductSyncTask = async (type: 'PRODUCT_CREATE' | 'PRODUCT_UPDATE', product: Product) => {
    const task: SyncTask = {
      id: typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `product-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      type, payload: product, timestamp: new Date().toISOString(), status: 'PENDING'
    };
    await enqueueOfflineTask({ ...task, createdAt: task.timestamp, status: 'PENDING', attempts: 0 });
    setSyncQueue(prev => [...prev.filter(item => item.id !== task.id), task]);
  };

  const handleAddProduct = async (productData: Omit<Product, 'id'> & { id?: string }) => {
    const product: Product = {
      ...productData,
      id: productData.id || (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? `prod-${crypto.randomUUID()}` : `prod-${Date.now()}-${Math.random().toString(36).slice(2)}`)
    };
    const current = queryClient.getQueryData<Product[]>(['products']) || products;
    const next = [...current.filter(item => item.id !== product.id), product];
    await putOfflineRecord('products', next);
    queryClient.setQueryData(['products'], next);
    if (isOnline) {
      try {
        await api.products.create(product);
        queryClient.invalidateQueries({ queryKey: ['products'] });
        queryClient.invalidateQueries({ queryKey: ['auditLogs'] });
        return product;
      } catch (error: any) {
        if (error?.status && error.status < 500 && error.status !== 401) {
          await putOfflineRecord('products', current);
          queryClient.setQueryData(['products'], current);
          throw error;
        }
        // A 401 requires re-authentication; keep the completed form data and queue it.
        // Keep the user's completed form data durable even if the device reports online
        // while the API itself is unreachable. The server will validate it on retry.
        console.warn('Product create deferred to offline sync:', error);
      }
    }
    await createProductSyncTask('PRODUCT_CREATE', product);
    setSyncLogs(prev => [...prev, `[ОФЛАЙН] Товар «${product.name}» сохранён на устройстве и ожидает синхронизации. Фото можно добавить после восстановления интернета.`]);
    return product;
  };

  const handleUpdateProduct = async (updatedProduct: Product) => {
    const current = queryClient.getQueryData<Product[]>(['products']) || products;
    const next = current.map(item => item.id === updatedProduct.id ? updatedProduct : item);
    const { stock: _cachedStock, ...profileFields } = updatedProduct;
    const timestamp = new Date().toISOString();

    // The durable retry task is written before any network request. This prevents
    // an app close/network drop from losing an edit between local save and enqueue.
    const task = await createOfflineSyncTask('PRODUCT_UPDATE', profileFields, timestamp);
    await putOfflineRecord('products', next);
    queryClient.setQueryData(['products'], next);

    if (isOnline) {
      try {
        await api.products.update(updatedProduct.id, profileFields);
        await removeOfflineTask(task.id);
        setSyncQueue(previous => previous.filter(item => item.id !== task.id));
        queryClient.invalidateQueries({ queryKey: ['products'] });
        queryClient.invalidateQueries({ queryKey: ['auditLogs'] });
        setSyncLogs(prev => [...prev, `[СИНХРОНИЗИРОВАНО] Товар «${updatedProduct.name}» сохранён в PostgreSQL.`]);
        return;
      } catch (error: any) {
        // Keep the local edit and queue entry; never roll back a completed user edit.
        const stored = await getOfflineQueue().catch(() => []);
        const attempts = (stored.find(item => item.id === task.id)?.attempts || 0) + 1;
        const status = error?.status && error.status < 500 && error.status !== 401 ? 'CONFLICT' : 'PENDING';
        const queuedTask = { ...task, createdAt: task.timestamp, status: status as 'PENDING' | 'CONFLICT', attempts, lastError: String(error?.message || error) };
        await updateOfflineTask(queuedTask);
        setSyncQueue(previous => previous.map(item => item.id === task.id ? queuedTask : item));
        console.warn('Product update retained in durable sync queue:', error);
        setSyncLogs(prev => [...prev, `[ОЖИДАЕТ СИНХРОНИЗАЦИИ] Товар «${updatedProduct.name}» сохранён локально. Причина: ${String(error?.message || error)}`]);
        return;
      }
    }

    setSyncLogs(prev => [...prev, `[ОФЛАЙН] Товар «${updatedProduct.name}» сохранён локально и ожидает синхронизации.`]);
  };

  const handleCorrectStock = async (
    productId: string,
    newStock: number,
    type: 'INVENTORY_COUNT' | 'DAMAGE' | 'RESTOCK' | 'CORRECTION' | 'SALE',
    notes?: string
  ) => {
    const product = (queryClient.getQueryData<Product[]>(['products']) || products).find(p => p.id === productId);
    if (!product || !Number.isSafeInteger(newStock) || newStock < 0) {
      throw new Error('Проверьте товар и новое количество на складе.');
    }

    const oldStock = product.stock;
    if (newStock === oldStock) return;
    const timestamp = new Date().toISOString();

    if (type === 'SALE' && newStock < oldStock) {
      const soldQty = oldStock - newStock;
      const saleId = `sale-rev-${typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`}`;
      const sale: SaleTransaction = {
        id: saleId,
        timestamp,
        cashierName: `${roleDisplay} ${currentName} (Ревизия)`,
        items: [{
          productId: product.id,
          productName: product.name,
          quantity: soldQty,
          priceBuy: product.priceBuy,
          priceSell: product.priceSell,
          discountPercent: 0
        }],
        totalPriceBuy: product.priceBuy * soldQty,
        totalBeforeDiscount: product.priceSell * soldQty,
        totalDiscount: 0,
        finalPrice: product.priceSell * soldQty,
        paymentMethod: 'CASH',
        paidCash: product.priceSell * soldQty,
        paidCard: 0,
        paidDebt: 0,
        synced: false,
      };
      const cachedSales = queryClient.getQueryData<SaleTransaction[]>(['sales']) || sales;
      const nextSales = [...cachedSales.filter(item => item.id !== sale.id), sale];
      const currentProducts = queryClient.getQueryData<Product[]>(['products']) || products;
      const nextProducts = currentProducts.map(item => item.id === productId ? { ...item, stock: newStock } : item);
      await Promise.all([putOfflineRecord('sales', nextSales), putOfflineRecord('products', nextProducts)]);
      queryClient.setQueryData(['sales'], nextSales);
      queryClient.setQueryData(['products'], nextProducts);
      const synced = await createAndSyncOfflineTask('SALE_TRANSACTION', sale, timestamp);
      return synced;
    } else {
      const correction: StockCorrectionLog = {
        id: `corr-${typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`}`,
        productId: product.id,
        productName: product.name,
        oldStock,
        newStock,
        type,
        timestamp,
        notes,
        cashierName: currentName,
      };
      const currentProducts = queryClient.getQueryData<Product[]>(['products']) || products;
      const nextProducts = currentProducts.map(item => item.id === productId ? { ...item, stock: newStock } : item);
      const cachedLogs = queryClient.getQueryData<StockCorrectionLog[]>(['correctionLogs']) || correctionLogs;
      const nextLogs = [...cachedLogs.filter(item => item.id !== correction.id), correction];
      await Promise.all([putOfflineRecord('products', nextProducts), putOfflineRecord('correctionLogs', nextLogs)]);
      queryClient.setQueryData(['products'], nextProducts);
      queryClient.setQueryData(['correctionLogs'], nextLogs);
      // A failed/queued sync must not trigger a server refetch that overwrites the
      // durable local inventory count with the previous server value.
      const synced = await createAndSyncOfflineTask('STOCK_CORRECTION', correction, timestamp);
      return synced;
    }
  };

  const makeLocalId = (prefix: string) => `${prefix}-${typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`}`;

  const handleAddCustomer = async (custData: Omit<Customer, 'id' | 'debt'>) => {
    const { password, ...safeCustomerData } = custData;
    const customer: Customer = { ...safeCustomerData, id: makeLocalId('cust'), debt: 0 };
    const current = queryClient.getQueryData<Customer[]>(['customers']) || customers;
    const next = [...current, customer];
    await putOfflineRecord('customers', next);
    queryClient.setQueryData(['customers'], next);
    try {
      if (!isOnline) throw new Error('OFFLINE');
      await api.customers.create({ ...customer, ...(password ? { password } : {}) });
    } catch (error: any) {
      if (error?.status && error.status < 500) {
        await putOfflineRecord('customers', current);
        queryClient.setQueryData(['customers'], current);
        throw error;
      }
      // Never persist a storefront password in IndexedDB/localStorage sync queues.
      // If offline, the profile is created first and the password can be set online later.
      await createOfflineSyncTask('CUSTOMER_CREATE', customer);
      if (password) {
        setTelegramToast({ message: 'Клиент сохранён без пароля. Пароль для онлайн-кабинета можно задать после восстановления интернета.', type: 'OFFLINE' });
      }
    }
    queryClient.invalidateQueries({ queryKey: ['auditLogs'] });
  };

  const handleUpdateCustomer = async (updatedCustomer: Customer) => {
    // Debt is server-owned: profile edits must never overwrite a balance changed by another cashier.
    const patch = {
      id: updatedCustomer.id,
      name: updatedCustomer.name,
      phone: updatedCustomer.phone,
      telegramChatId: updatedCustomer.telegramChatId,
      debtLimit: updatedCustomer.debtLimit,
      discountPercent: updatedCustomer.discountPercent,
      notes: updatedCustomer.notes,
    };
    const password = updatedCustomer.password;
    const current = queryClient.getQueryData<Customer[]>(['customers']) || customers;
    const next = current.map(item => item.id === updatedCustomer.id ? { ...item, ...patch } : item);
    await putOfflineRecord('customers', next);
    queryClient.setQueryData(['customers'], next);
    try {
      if (!isOnline) throw new Error('OFFLINE');
      await api.customers.update(updatedCustomer.id, { ...patch, ...(password ? { password } : {}) });
    } catch (error: any) {
      if (error?.status && error.status < 500) {
        await putOfflineRecord('customers', current);
        queryClient.setQueryData(['customers'], current);
        throw error;
      }
      await createOfflineSyncTask('CUSTOMER_UPDATE', patch);
      if (password) {
        setTelegramToast({ message: 'Изменения профиля сохранены. Смена пароля требует подключения к интернету.', type: 'OFFLINE' });
      }
    }
  };

  const handleDeleteCustomer = async (id: string) => {
    const current = queryClient.getQueryData<Customer[]>(['customers']) || customers;
    const next = current.filter(item => item.id !== id);
    await putOfflineRecord('customers', next);
    queryClient.setQueryData(['customers'], next);
    try {
      if (!isOnline) throw new Error('OFFLINE');
      await api.customers.delete(id);
    } catch (error: any) {
      if (error?.status && error.status < 500) {
        await putOfflineRecord('customers', current);
        queryClient.setQueryData(['customers'], current);
        throw error;
      }
      await createOfflineSyncTask('CUSTOMER_DELETE', { id });
    }
    queryClient.invalidateQueries({ queryKey: ['auditLogs'] });
  };

  const handleAddSupplier = async (supData: Omit<Supplier, 'id' | 'debt'>) => {
    const supplier: Supplier = { ...supData, id: makeLocalId('sup'), debt: 0 };
    const current = queryClient.getQueryData<Supplier[]>(['suppliers']) || suppliers;
    const next = [...current, supplier];
    await putOfflineRecord('suppliers', next);
    queryClient.setQueryData(['suppliers'], next);
    try {
      if (!isOnline) throw new Error('OFFLINE');
      await api.suppliers.create(supplier);
    } catch (error: any) {
      if (error?.status && error.status < 500) {
        await putOfflineRecord('suppliers', current);
        queryClient.setQueryData(['suppliers'], current);
        throw error;
      }
      await createOfflineSyncTask('SUPPLIER_CREATE', supplier);
    }
    queryClient.invalidateQueries({ queryKey: ['auditLogs'] });
  };

  const handleUpdateSupplier = async (updatedSupplier: Supplier) => {
    // Supplier debt is changed only by atomic receipt/debt operations on the server.
    const patch = {
      id: updatedSupplier.id,
      name: updatedSupplier.name,
      phone: updatedSupplier.phone,
      company: updatedSupplier.company,
    };
    const current = queryClient.getQueryData<Supplier[]>(['suppliers']) || suppliers;
    const next = current.map(item => item.id === updatedSupplier.id ? { ...item, ...patch } : item);
    await putOfflineRecord('suppliers', next);
    queryClient.setQueryData(['suppliers'], next);
    try {
      if (!isOnline) throw new Error('OFFLINE');
      await api.suppliers.update(updatedSupplier.id, patch);
    } catch (error: any) {
      if (error?.status && error.status < 500) {
        await putOfflineRecord('suppliers', current);
        queryClient.setQueryData(['suppliers'], current);
        throw error;
      }
      await createOfflineSyncTask('SUPPLIER_UPDATE', patch);
    }
  };

  const handleDeleteSupplier = async (id: string) => {
    const current = queryClient.getQueryData<Supplier[]>(['suppliers']) || suppliers;
    const next = current.filter(item => item.id !== id);
    await putOfflineRecord('suppliers', next);
    queryClient.setQueryData(['suppliers'], next);
    try {
      if (!isOnline) throw new Error('OFFLINE');
      await api.suppliers.delete(id);
    } catch (error: any) {
      if (error?.status && error.status < 500) {
        await putOfflineRecord('suppliers', current);
        queryClient.setQueryData(['suppliers'], current);
        throw error;
      }
      await createOfflineSyncTask('SUPPLIER_DELETE', { id });
    }
    queryClient.invalidateQueries({ queryKey: ['auditLogs'] });
  };

  const handleInteractivelyAddCategory = (name: string, skuPrefix?: string): Category | null => {
    const trimmed = name.trim();
    if (!trimmed) return null;
    const current = queryClient.getQueryData<Category[]>(['categories']) || categories;
    if (current.some(c => c.name.toLowerCase() === trimmed.toLowerCase())) {
      alert('Ошибка: Категория с таким наименованием уже присутствует в базе!');
      return null;
    }
    const prefix = (skuPrefix || trimmed.slice(0, 2)).toUpperCase().replace(/[^A-ZА-Я0-9]/g, '') || 'CAT';
    const newCat: Category = { id: makeLocalId('cat'), name: trimmed, skuPrefix: prefix };
    const next = [...current, newCat];
    queryClient.setQueryData(['categories'], next);
    void (async () => {
      await putOfflineRecord('categories', next);
      try {
        if (!isOnline) throw new Error('OFFLINE');
        await api.categories.create(newCat);
      } catch (error: any) {
        if (error?.status && error.status < 500) {
          queryClient.setQueryData(['categories'], current);
          await putOfflineRecord('categories', current);
          alert(`Не удалось сохранить категорию: ${error.message}`);
          return;
        }
        await createOfflineSyncTask('CATEGORY_CREATE', newCat);
      }
      queryClient.invalidateQueries({ queryKey: ['auditLogs'] });
    })();
    return newCat;
  };

  const handleEditCategory = async (id: string, newName: string, newPrefix?: string) => {
    const oldCat = (queryClient.getQueryData<Category[]>(['categories']) || categories).find(c => c.id === id);
    if (!oldCat) return;
    const trimmed = newName.trim();
    if (!trimmed) return;
    const finalPrefix = newPrefix ? newPrefix.trim().toUpperCase() : (oldCat.skuPrefix || trimmed.slice(0, 2).toUpperCase());
    const patch = { id, name: trimmed, skuPrefix: finalPrefix };
    const current = queryClient.getQueryData<Category[]>(['categories']) || categories;
    const next = current.map(item => item.id === id ? { ...item, ...patch } : item);
    await putOfflineRecord('categories', next);
    queryClient.setQueryData(['categories'], next);
    try {
      if (!isOnline) throw new Error('OFFLINE');
      await api.categories.update(id, { name: trimmed, skuPrefix: finalPrefix });
    } catch (error: any) {
      if (error?.status && error.status < 500) {
        await putOfflineRecord('categories', current);
        queryClient.setQueryData(['categories'], current);
        throw error;
      }
      await createOfflineSyncTask('CATEGORY_UPDATE', patch);
    }
    queryClient.invalidateQueries({ queryKey: ['products'] });
    queryClient.invalidateQueries({ queryKey: ['auditLogs'] });
  };

  const handleDeleteCategory = async (id: string) => {
    const current = queryClient.getQueryData<Category[]>(['categories']) || categories;
    const next = current.filter(item => item.id !== id);
    await putOfflineRecord('categories', next);
    queryClient.setQueryData(['categories'], next);
    try {
      if (!isOnline) throw new Error('OFFLINE');
      await api.categories.delete(id);
    } catch (error: any) {
      if (error?.status && error.status < 500) {
        await putOfflineRecord('categories', current);
        queryClient.setQueryData(['categories'], current);
        throw error;
      }
      await createOfflineSyncTask('CATEGORY_DELETE', { id });
    }
    queryClient.invalidateQueries({ queryKey: ['products'] });
    queryClient.invalidateQueries({ queryKey: ['auditLogs'] });
  };

  const handleDeleteProduct = async (id: string) => {
    await api.products.delete(id);
    queryClient.invalidateQueries({ queryKey: ['products'] });
    queryClient.invalidateQueries({ queryKey: ['auditLogs'] });
  };

  const handleAddExpense = async (
    category: BusinessExpense['category'],
    amount: number,
    date: string,
    notes?: string
  ) => {
    if (!Number.isSafeInteger(amount) || amount <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      throw new Error('Укажите корректную положительную сумму и дату расхода.');
    }
    const timestamp = new Date().toISOString();
    const expense: BusinessExpense = {
      id: `exp-${typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`}`,
      category,
      amount,
      date,
      notes,
      timestamp,
    };

    if (isOnline) {
      try {
        await api.expenses.create(expense);
      } catch (error: any) {
        if (error?.status && error.status < 500) throw error;
        // Stable ID makes retry safe if the server committed but the response was lost.
        await createOfflineSyncTask('EXPENSE_CREATE', expense, timestamp);
        const cached = queryClient.getQueryData<BusinessExpense[]>(['expenses']) || expenses;
        const updated = [...cached.filter(item => item.id !== expense.id), expense];
        await putOfflineRecord('expenses', updated);
        queryClient.setQueryData(['expenses'], updated);
        setSyncLogs(prev => [...prev, `[ОФЛАЙН] Расход «${category}» сохранён локально и ожидает синхронизации.`]);
        return;
      }
    } else {
      await createOfflineSyncTask('EXPENSE_CREATE', expense, timestamp);
    }

    const cached = queryClient.getQueryData<BusinessExpense[]>(['expenses']) || expenses;
    const updated = [...cached.filter(item => item.id !== expense.id), expense];
    await putOfflineRecord('expenses', updated);
    queryClient.setQueryData(['expenses'], updated);
    queryClient.invalidateQueries({ queryKey: ['auditLogs'] });
  };

  const handleUpdateExpense = async (
    id: string,
    category: BusinessExpense['category'],
    amount: number,
    date: string,
    notes?: string
  ) => {
    const cached = queryClient.getQueryData<BusinessExpense[]>(['expenses']) || expenses;
    const existing = cached.find(item => item.id === id);
    if (!existing) throw new Error('Расход не найден в локальном списке.');
    if (!Number.isSafeInteger(amount) || amount <= 0 || !date) throw new Error('Укажите корректную сумму и дату.');
    const updatedExpense: BusinessExpense = { ...existing, category, amount, date, notes };
    if (!isOnline) {
      await createOfflineSyncTask('EXPENSE_UPDATE', updatedExpense, new Date().toISOString());
    } else {
      try {
        await api.expenses.update(id, { category, amount, date, notes });
      } catch (error: any) {
        if (error?.status && error.status < 500) throw error;
        // Keep the original ID so retrying the update cannot create a duplicate expense.
        await createOfflineSyncTask('EXPENSE_UPDATE', updatedExpense, new Date().toISOString());
        console.warn('Expense update deferred to offline sync:', error);
      }
    }
    const updated = cached.map(item => item.id === id ? updatedExpense : item);
    await putOfflineRecord('expenses', updated);
    queryClient.setQueryData(['expenses'], updated);
    queryClient.invalidateQueries({ queryKey: ['auditLogs'] });
  };

  const handleDeleteExpense = async (id: string) => {
    const cached = queryClient.getQueryData<BusinessExpense[]>(['expenses']) || expenses;
    if (!isOnline) {
      await createOfflineSyncTask('EXPENSE_DELETE', { id }, new Date().toISOString());
    } else {
      try {
        await api.expenses.delete(id);
      } catch (error: any) {
        if (error?.status && error.status < 500) throw error;
        await createOfflineSyncTask('EXPENSE_DELETE', { id }, new Date().toISOString());
        console.warn('Expense deletion deferred to offline sync:', error);
      }
    }
    const updated = cached.filter(item => item.id !== id);
    await putOfflineRecord('expenses', updated);
    queryClient.setQueryData(['expenses'], updated);
    queryClient.invalidateQueries({ queryKey: ['auditLogs'] });
  };

  const handleInteractivelyAddExpense = (
    category: BusinessExpense['category'],
    amount: number,
    notes?: string
  ) => {
    handleAddExpense(category, amount, new Date().toISOString().split('T')[0], notes);
  };

  const handleRestockFromSupplier = async (productId: string, quantity: number, priceBuy: number, supplierId: string, isCredit: boolean = true) => {
    const currentProducts = queryClient.getQueryData<Product[]>(['products']) || products;
    const currentSuppliers = queryClient.getQueryData<Supplier[]>(['suppliers']) || suppliers;
    const product = currentProducts.find(item => item.id === productId);
    const supplier = currentSuppliers.find(item => item.id === supplierId);
    if (!product || !supplier || !Number.isSafeInteger(quantity) || quantity <= 0 || !Number.isFinite(priceBuy) || priceBuy < 0 || Math.round(priceBuy * 100) !== priceBuy * 100) {
      throw new Error('Проверьте товар, поставщика, количество и закупочную цену.');
    }

    const timestamp = new Date().toISOString();
    const total = Number((quantity * priceBuy).toFixed(2));
    const correction: StockCorrectionLog = {
      id: `corr-${typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`}`,
      productId,
      productName: product.name,
      oldStock: product.stock,
      newStock: product.stock + quantity,
      type: 'RESTOCK',
      timestamp,
      notes: 'Закупка партии товара',
      cashierName: 'Снабжение',
    };
    const expense: BusinessExpense | undefined = isCredit ? undefined : {
      id: `exp-${typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`}`,
      category: 'Закупка товара',
      amount: total,
      date: timestamp.slice(0, 10),
      timestamp,
      notes: `Наличный приход товара у поставщика ${supplier.company} (${supplier.name})`,
    };
    const payload = {
      correction,
      supplierId,
      debtIncrease: isCredit ? total : 0,
      ...(expense ? { expense } : {}),
    };

    // Persist the composite receipt locally first. Stock, supplier balance and cash
    // expense are then committed together by one server transaction.
    const nextProducts = currentProducts.map(item => item.id === productId ? { ...item, stock: item.stock + quantity } : item);
    const nextSuppliers = currentSuppliers.map(item => item.id === supplierId ? { ...item, debt: item.debt + (isCredit ? total : 0) } : item);
    const cachedLogs = queryClient.getQueryData<StockCorrectionLog[]>(['correctionLogs']) || correctionLogs;
    const nextLogs = [...cachedLogs.filter(item => item.id !== correction.id), correction];
    const currentExpenses = queryClient.getQueryData<BusinessExpense[]>(['expenses']) || expenses;
    const nextExpenses = expense ? [...currentExpenses.filter(item => item.id !== expense.id), expense] : currentExpenses;
    await Promise.all([
      putOfflineRecord('products', nextProducts),
      putOfflineRecord('suppliers', nextSuppliers),
      putOfflineRecord('correctionLogs', nextLogs),
      ...(expense ? [putOfflineRecord('expenses', nextExpenses)] : []),
    ]);
    queryClient.setQueryData(['products'], nextProducts);
    queryClient.setQueryData(['suppliers'], nextSuppliers);
    queryClient.setQueryData(['correctionLogs'], nextLogs);
    if (expense) queryClient.setQueryData(['expenses'], nextExpenses);

    await createAndSyncOfflineTask('GOODS_RECEIPT', payload, timestamp);
    setSyncLogs(prev => [...prev, isOnline
      ? '[ЗАКУПКА] Приход сохранён; серверная синхронизация подтверждена либо операция оставлена в очереди.'
      : '[ОФЛАЙН] Приход товара и расчёт с поставщиком сохранены локально.']);
    queryClient.invalidateQueries({ queryKey: ['products'] });
    queryClient.invalidateQueries({ queryKey: ['suppliers'] });
    queryClient.invalidateQueries({ queryKey: ['expenses'] });
    queryClient.invalidateQueries({ queryKey: ['auditLogs'] });
    queryClient.invalidateQueries({ queryKey: ['correctionLogs'] });
  };

  const handleTriggerSync = async (includeConflicts = true) => {
    if (!isOnline) {
      alert('Ошибка: Не удается синхронизировать! Сначала включите Интернет-соединение.');
      return;
    }
    const firstConflictIndex = syncQueue.findIndex(task => task.status === 'CONFLICT');
    const tasksBeforeConflict = firstConflictIndex >= 0 ? syncQueue.slice(0, firstConflictIndex) : syncQueue;
    const tasksToSync = includeConflicts
      ? syncQueue
      : tasksBeforeConflict.filter(task => task.status !== 'CONFLICT');
    if (tasksToSync.length === 0) {
      if (syncQueue.length > 0) setSyncLogs(prev => [...prev, 'Есть конфликты, требующие ручной проверки. Автоматическая повторная отправка остановлена.']);
      else alert('Справка: Локальная очередь пуста.');
      return;
    }

    setIsSyncing(true);
    setSyncLogs(prev => [...prev, 'ИНИЦИАЛИЗАЦИЯ ИНТЕГРАЦИИ С ОБЛАКОМ...', `Найдено пакетов к отправке: ${tasksToSync.length}`]);
    try {
      await uploadOfflineRecoverySnapshot();
      const res = await api.sync.sessionSync(tasksToSync);
      if (!res.ok) throw new Error('Сервер не подтвердил запуск синхронизации.');
      const results = Array.isArray(res.tasksResults) ? res.tasksResults : [];
      const resultsById = new Map(results.map(item => [item.taskId, item]));
      const resolvedIds = new Set(results.filter(item => item.status === 'RESOLVED').map(item => item.taskId));
      const persistedTasks = await getOfflineQueue();
      const attemptsById = new Map(persistedTasks.map(task => [task.id, task.attempts]));
      await Promise.all(Array.from(resolvedIds).map(id => removeOfflineTask(id)));

      const updatedUnresolved = await Promise.all(tasksToSync
        .filter(task => !resolvedIds.has(task.id))
        .map(async task => {
          const result = resultsById.get(task.id);
          const status = result?.status === 'CONFLICT' ? 'CONFLICT' : 'PENDING';
          const lastError = result?.error
            ? String(result.error)
            : result
              ? undefined
              : 'Сервер не вернул подтверждение для этой задачи.';
          await updateOfflineTask({
            ...task,
            createdAt: task.timestamp,
            status,
            attempts: (attemptsById.get(task.id) || 0) + 1,
            lastError,
          });
          return { ...task, status, attempts: (attemptsById.get(task.id) || 0) + 1, ...(lastError ? { lastError } : {}) } as SyncTask;
        }));

      const unresolvedById = new Map(updatedUnresolved.map(task => [task.id, task]));
      setSyncQueue(previous => previous
        .filter(task => !resolvedIds.has(task.id))
        .map(task => unresolvedById.get(task.id) || task));
      const untouchedCount = syncQueue.filter(task => !tasksToSync.some(candidate => candidate.id === task.id)).length;
      const failedCount = updatedUnresolved.length + untouchedCount;
      setSyncLogs(prev => [
        ...prev,
        `Синхронизация завершена: подтверждено сервером ${resolvedIds.size} задач.`,
        ...(failedCount ? [`⚠️ Осталось задач без подтверждения: ${failedCount}. Они сохранены на устройстве; конфликты не будут отправляться автоматически.`] : ['✅ Очередь синхронизации полностью обработана.'])
      ]);
      queryClient.invalidateQueries();
    } catch (error: any) {
      console.error('Offline sync failed:', error.message);
      alert(`Синхронизация завершилась с ошибкой: ${error.message}`);
    } finally {
      setIsSyncing(false);
    }
  };

  useEffect(() => {
    if (!isOnline) {
      autoSyncAttemptedRef.current = false;
      return;
    }
    const hasPendingTasks = syncQueue.some(task => task.status !== 'CONFLICT');
    if (!hasPendingTasks) {
      autoSyncAttemptedRef.current = false;
      return;
    }
    if (isSyncing || autoSyncAttemptedRef.current) return;
    // Only pending tasks are sent automatically. Conflicts require an explicit manual retry.
    autoSyncAttemptedRef.current = true;
    void handleTriggerSync(false);
  }, [isOnline, syncQueue.length, isSyncing]);

  // A transient timeout can happen even while the health check still reports online.
  // Retry unresolved tasks periodically; the server endpoint is idempotent and only
  // acknowledged RESOLVED tasks are removed from IndexedDB.
  useEffect(() => {
    if (!isOnline || !currentUserId) return;
    const retryTimer = window.setInterval(() => {
      if (isSyncing || !syncQueue.some(task => task.status !== 'CONFLICT')) return;
      autoSyncAttemptedRef.current = false;
      void handleTriggerSync(false);
    }, 15000);
    return () => window.clearInterval(retryTimer);
  }, [isOnline, currentUserId, syncQueue, isSyncing]);

  const handleRestoreOfflineBackups = async () => {
    if (!isOnline) {
      setTelegramToast({ message: 'Для восстановления резервных копий необходимо подключение к серверу.', type: 'OFFLINE' });
      return;
    }
    try {
      const backups = await api.backups.getOfflineSnapshots();
      const stored = await getOfflineQueue();
      const knownIds = new Set(stored.map(task => task.id));
      const recovered = backups.flatMap(backup => Array.isArray(backup.snapshot?.queue) ? backup.snapshot.queue : [])
        .filter(task => task && typeof task.id === 'string' && !knownIds.has(task.id));
      if (recovered.length === 0) {
        setTelegramToast({ message: 'Новых офлайн-операций в резервных копиях нет.', type: 'ONLINE' });
        return;
      }
      await Promise.all(recovered.map(task => enqueueOfflineTask({
        ...task,
        createdAt: task.createdAt || task.timestamp || new Date().toISOString(),
        status: task.status === 'CONFLICT' ? 'CONFLICT' : 'PENDING',
        attempts: Number.isFinite(task.attempts) ? task.attempts : 0,
      })));
      const merged = await getOfflineQueue();
      setSyncQueue(merged.map(task => ({
        id: task.id,
        type: task.type as SyncTask['type'],
        payload: task.payload,
        timestamp: task.createdAt,
        status: task.status === 'CONFLICT' ? 'CONFLICT' : 'PENDING',
        attempts: task.attempts,
        lastError: task.lastError,
      })));
      setSyncLogs(previous => [...previous, `[ВОССТАНОВЛЕНИЕ] Из резервных копий восстановлено операций: ${recovered.length}.`]);
      setTelegramToast({ message: `Восстановлено офлайн-операций: ${recovered.length}. Проверьте очередь перед синхронизацией.`, type: 'ONLINE' });
    } catch (error: any) {
      setTelegramToast({ message: error?.message || 'Не удалось восстановить офлайн-операции.', type: 'OFFLINE' });
    }
  };

  const handleClearQueue = async () => {
    if (window.confirm('Внимание! Вы хотите безвозвратно стереть офлайн-очередь?')) {
      const tasks = await getOfflineQueue();
      await Promise.all(tasks.map(task => removeOfflineTask(task.id)));
      setSyncQueue([]);
      setSyncLogs(prev => [...prev, '⚠️ Локальная очередь очищена на устройстве.']);
    }
  };

  const handleReauthenticate = async () => {
    if (!currentUserId || reauthPin.length !== 4 || reauthBusy) return;
    setReauthBusy(true);
    setReauthError('');
    try {
      const result = await api.auth.login(reauthPin, currentUserId);
      apiTokenManager.setToken(result.token);
      setJwtToken(result.token);
      setCachedSessionEmployee(result.employee);
      localStorage.setItem('retail_current_employee', JSON.stringify(result.employee));
      await putOfflineRecord('retail_current_employee', result.employee);
      setAuthRequired(false);
      setAuthPromptVisible(false);
      setReauthPin('');
      setReauthError('');
      autoSyncAttemptedRef.current = false;
      queryClient.invalidateQueries();
    } catch (error: any) {
      setReauthError(error?.message || 'Не удалось восстановить авторизацию. Проверьте PIN и соединение.');
      setReauthPin('');
    } finally {
      setReauthBusy(false);
    }
  };

  const handleLogout = async () => {
    await api.auth.logout();
    setCurrentUserId(null);
    setJwtToken(null);
    setAuthRequired(false);
    setReauthPin('');
    setAuthenticatingEmployee(null);
    setEnteredPin('');
    setPinError('');
    setActiveTab('pos');
  };

  if (!currentUserId) {
    if (ownerSetupLoading || !ownerSetupStatus) {
      return (
        <div className="min-h-screen bg-[#0F1115] text-slate-200 flex items-center justify-center px-4">
          <div className="text-center">
            <div className="mx-auto mb-3 h-8 w-8 animate-spin rounded-full border-2 border-slate-700 border-t-sky-400" />
            <p className="text-sm text-slate-400">Проверяем настройку системы...</p>
          </div>
        </div>
      );
    }

    if (ownerSetupError) {
      return (
        <div className="min-h-screen bg-[#0F1115] text-slate-200 flex items-center justify-center px-4">
          <div className="max-w-md rounded-2xl border border-rose-500/30 bg-[#161920] p-6 text-center">
            <h1 className="text-xl font-black text-white">RVAD RetailOS</h1>
            <p className="mt-3 text-sm text-rose-300">Не удалось проверить состояние базы данных. Обновите страницу или проверьте подключение сервера.</p>
          </div>
        </div>
      );
    }

    if (ownerSetupStatus.setupRequired) {
      return (
        <OwnerSetup
          setupConfigured={ownerSetupStatus.setupConfigured}
          onComplete={async (result) => {
            apiTokenManager.setToken(result.token);
            // The first owner setup is also an authenticated session and must
            // survive an offline restart just like a regular employee login.
            try {
              localStorage.setItem('retail_current_employee', JSON.stringify(result.employee));
              await putOfflineRecord('retail_current_employee', result.employee);
            } catch (error) {
              console.warn('Не удалось сохранить профиль владельца для офлайн-восстановления:', error);
            }
            setCachedSessionEmployee(result.employee);
            setJwtToken(result.token);
            setCurrentUserId(result.employee.id);
            queryClient.invalidateQueries();
          }}
        />
      );
    }

    if (authenticatingEmployee) {
      const pinLength = 4;

      const handlePinKeyPress = (val: string) => {
        soundEngine.playClick();
        setPinError('');
        if (val === 'C') {
          setEnteredPin('');
        } else if (val === 'B') {
          setEnteredPin(prev => prev.slice(0, -1));
        } else {
          if (enteredPin.length < pinLength) {
            const newPin = enteredPin + val;
            setEnteredPin(newPin);

            if (newPin.length === pinLength) {
              api.auth.login(newPin, authenticatingEmployee.id).then(async (res) => {
                soundEngine.playAuthSuccess();

                // Keep the authenticated employee available after app/browser/device restart.

                try {

                  await putOfflineRecord('retail_current_employee', res.employee);

                  localStorage.setItem('retail_current_employee', JSON.stringify(res.employee));

                } catch (storageError) {

                  // A storage failure must not turn a successful online login into a PIN error.

                  try {

                    localStorage.setItem('retail_current_employee', JSON.stringify(res.employee));

                  } catch (fallbackError) {

                    console.warn('Профиль сотрудника не удалось сохранить локально:', fallbackError);

                  }

                  console.warn('Не удалось сохранить профиль в IndexedDB:', storageError);

                }

                setCachedSessionEmployee(res.employee);
                setCurrentUserId(res.employee.id);

                setJwtToken(res.token);

                setAuthenticatingEmployee(null);

                setEnteredPin('');

                queryClient.invalidateQueries();
              }).catch(() => {
                soundEngine.playError();
                setPinError('Неверный ПИН-код!');
                setEnteredPin('');
              });
            }
          }
        }
      };

      return (
        <div className="min-h-screen bg-[#0F1115] font-sans text-slate-200 flex flex-col justify-center items-center py-12 px-4 selection:bg-sky-600 selection:text-white">
          <div className="max-w-md w-full bg-[#161920] border border-slate-800/80 p-8 rounded-3xl shadow-2xl relative overflow-hidden flex flex-col items-center">
            <div className="absolute top-0 inset-x-0 h-1 bg-gradient-to-r from-blue-500 to-sky-500"></div>

            <button
              onClick={() => {
                setAuthenticatingEmployee(null);
                setEnteredPin('');
                setPinError('');
              }}
              className="self-start text-xs font-semibold text-slate-400 hover:text-white flex items-center gap-1.5 mb-6 transition"
            >
              ← Вернуться к выбору аккаунта
            </button>

            <div className="text-center space-y-3 mb-6">
              <div className="w-16 h-16 rounded-full bg-slate-800 flex items-center justify-center font-black text-2xl text-sky-450 border border-slate-700 mx-auto">
                {authenticatingEmployee.name.charAt(0)}
              </div>
              <div>
                <h2 className="text-lg font-black text-white">{authenticatingEmployee.name}</h2>
                <span className="text-[10px] text-sky-400 font-mono uppercase tracking-widest bg-sky-500/10 px-2.5 py-1 rounded-full border border-sky-500/20 inline-block mt-1">
                  {authenticatingEmployee.role === UserRole.OWNER && 'Владелец'}
                  {authenticatingEmployee.role === UserRole.ADMIN && 'Администратор'}
                  {authenticatingEmployee.role === UserRole.CASHIER && 'Кассир (POS)'}
                  {authenticatingEmployee.role === UserRole.WAREHOUSE && 'Кладовщик'}
                </span>
              </div>
            </div>

            <div className="space-y-2 mb-8 w-full text-center">
              <p className="text-[10px] uppercase font-bold text-slate-500 font-mono tracking-widest">Введите ПИН-код</p>
              <div className="flex justify-center gap-3 py-2">
                {Array.from({ length: pinLength }).map((_, idx) => (
                  <div
                    key={idx}
                    className={`w-3.5 h-3.5 rounded-full border border-slate-700 transition-all duration-150 ${idx < enteredPin.length
                        ? 'bg-sky-500 border-sky-400 scale-110 shadow-[0_0_8px_rgba(56,189,248,0.5)]'
                        : 'bg-transparent border-slate-700'
                      }`}
                  ></div>
                ))}
              </div>
              {pinError ? (
                <p className="text-xs text-rose-450 font-bold font-mono animate-bounce">{pinError}</p>
              ) : (
                <p className="text-xs text-slate-500 italic font-mono h-4">Вход защищен PIN-паролем</p>
              )}
            </div>

            <div className="grid grid-cols-3 gap-3 w-full max-w-[280px]">
              {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map(val => (
                <button
                  key={val}
                  onClick={() => handlePinKeyPress(val)}
                  className="h-14 rounded-2xl bg-[#1C1E26] hover:bg-[#252833] active:scale-95 border border-slate-800/80 text-lg font-black text-white transition-all font-mono"
                >
                  {val}
                </button>
              ))}
              <button
                onClick={() => handlePinKeyPress('C')}
                className="h-14 rounded-2xl bg-[#2D1F23]/50 hover:bg-rose-950/40 text-rose-400 active:scale-95 border border-rose-950 text-[10px] font-bold transition-all uppercase font-mono"
              >
                СБРОС
              </button>
              <button
                onClick={() => handlePinKeyPress('0')}
                className="h-14 rounded-2xl bg-[#1C1E26] hover:bg-[#252833] active:scale-95 border border-slate-800/80 text-lg font-black text-white transition-all font-mono"
              >
                0
              </button>
              <button
                onClick={() => handlePinKeyPress('B')}
                className="h-14 rounded-2xl bg-[#1D252E] hover:bg-sky-950/40 text-sky-400 active:scale-95 border border-sky-950 text-base font-bold transition-all flex items-center justify-center font-mono font-bold"
              >
                ←
              </button>
            </div>

            <div className="mt-8 text-center text-[10px] text-slate-600 font-mono">
              Вход защищен шифрованием и локальной сессией
            </div>
          </div>
        </div>
      );
    }

    return (
      <div className="min-h-screen bg-[#0F1115] font-sans text-slate-200 flex flex-col justify-center items-center py-12 px-4 selection:bg-sky-600 selection:text-white">
        <div className="max-w-md w-full bg-[#161920] border border-slate-800/80 p-8 rounded-3xl shadow-2xl relative overflow-hidden">
          <div className="absolute top-0 inset-x-0 h-1 bg-gradient-to-r from-blue-500 to-sky-500"></div>

          <div className="text-center space-y-4 mb-8">
            <div className="bg-sky-500/10 p-4 rounded-full inline-block">
              <Smartphone className="w-8 h-8 text-sky-400" />
            </div>
            <div>
              <h1 className="text-2xl font-black tracking-tight text-white">RVAD RetailOS</h1>
              <p className="text-slate-400 text-sm font-medium mt-1">Авторизация в системе</p>
            </div>
          </div>

          <div className="space-y-4">
            <p className="text-xs font-bold text-slate-500 uppercase tracking-widest text-center font-mono">Выберите ваш аккаунт</p>
            <div className="grid grid-cols-1 gap-3">
              {activeEmployees.map(emp => (
                <button
                  key={emp.id}
                  onClick={() => {
                    setAuthenticatingEmployee(emp);
                    setEnteredPin('');
                    setPinError('');
                  }}
                  className="flex items-center justify-between p-4 rounded-xl border border-slate-700 bg-[#1C1E26] hover:bg-[#252833] hover:border-slate-500 transition-all group"
                >
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-full bg-slate-800 flex items-center justify-center font-black text-slate-300 border border-slate-700 group-hover:bg-sky-500 group-hover:text-white group-hover:border-sky-400 transition-colors">
                      {emp.name.charAt(0)}
                    </div>
                    <div className="text-left font-medium text-slate-200 group-hover:text-white transition-colors">
                      <div className="text-sm font-bold">{emp.name}</div>
                      <div className="text-[10px] text-sky-400 font-mono uppercase tracking-widest flex items-center gap-1.5">
                        <span>
                          {emp.role === UserRole.OWNER && 'Владелец'}
                          {emp.role === UserRole.ADMIN && 'Администратор'}
                          {emp.role === UserRole.CASHIER && 'Кассир (POS)'}
                          {emp.role === UserRole.WAREHOUSE && 'Кладовщик'}
                        </span>
                        <span className="text-[10px] text-slate-500 font-bold font-mono">🔑 PIN</span>
                      </div>
                    </div>
                  </div>
                  <Users className="w-4 h-4 text-slate-600 group-hover:text-sky-400 transition-colors" />
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Never expose the app shell with a guessed role. Wait for the cached employee
  // profile or the authoritative employee list to resolve first.
  if (currentUserId && !currentUser) {
    return (
      <div className="min-h-screen bg-[#0F1115] text-slate-200 flex items-center justify-center px-4">
        <div className="text-center">
          <div className="mx-auto mb-3 h-8 w-8 animate-spin rounded-full border-2 border-slate-700 border-t-sky-400" />
          <p className="text-sm text-slate-400">Восстанавливаем сохранённую сессию...</p>
        </div>
      </div>
    );
  }

  return (
    <div className={`min-h-screen bg-[#0F1115] font-sans text-slate-200 flex flex-col antialiased selection:bg-blue-600 selection:text-white pb-10 theme-${currentTheme}`}>

      {authRequired && authPromptVisible && (
        <div className="fixed top-20 right-3 left-3 sm:left-auto z-[100] sm:w-[calc(100%-2rem)] sm:max-w-sm max-h-[calc(100dvh-7rem)] overflow-y-auto">
          <form onSubmit={(event) => { event.preventDefault(); void handleReauthenticate(); }} className="relative w-full rounded-2xl border border-amber-500/30 bg-[#171A22] p-5 sm:p-6 shadow-2xl">
            <button type="button" onClick={() => setAuthPromptVisible(false)} aria-label="Свернуть окно авторизации" className="absolute right-3 top-3 rounded-lg p-2 text-slate-400 hover:bg-slate-700 hover:text-white">
              <X className="h-5 w-5" />
            </button>
            <h2 className="pr-8 text-lg font-black text-white">Требуется повторная авторизация</h2>
            <p className="mt-2 text-sm text-slate-400">Локальная работа и сохранённые операции доступны. Введите PIN, чтобы возобновить синхронизацию с сервером.</p>
            <input autoComplete="off" type="password" inputMode="numeric" pattern="[0-9]{4}" maxLength={4} value={reauthPin} onChange={event => setReauthPin(event.target.value.replace(/\D/g, '').slice(0, 4))} className="mt-4 w-full rounded-xl border border-slate-700 bg-[#0F1115] px-4 py-3 text-center text-xl tracking-[0.5em] text-white outline-none focus:border-sky-500" placeholder="••••" aria-label="PIN-код" />
            {reauthError && <p className="mt-3 text-xs text-amber-300">{reauthError}</p>}
            <button type="submit" disabled={reauthPin.length !== 4 || reauthBusy} className="mt-4 w-full rounded-xl bg-sky-600 px-4 py-3 font-bold text-white disabled:opacity-50">{reauthBusy ? 'Проверяем…' : 'Войти и продолжить синхронизацию'}</button>
          </form>
        </div>
      )}
      {authRequired && !authPromptVisible && (
        <button type="button" onClick={() => setAuthPromptVisible(true)} className="fixed right-3 top-20 z-[100] rounded-full border border-amber-500/40 bg-[#171A22] px-4 py-2 text-sm font-bold text-amber-300 shadow-lg">
          Авторизация требуется · Продолжить
        </button>
      )}

      {/* 1. TOP NAV BAR */}
      <header className="sticky top-0 z-40 bg-[#0A0C10] text-slate-200 shadow-xl px-4 py-3 border-b border-slate-800/80">
        <div className="max-w-7xl mx-auto flex items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <Smartphone className="text-blue-400 w-5 h-5 shrink-0" />
            <div>
              <h1 className="text-sm font-black tracking-tight flex items-baseline gap-1">
                RVAD RetailOS <span className="text-[10px] font-bold text-blue-400 uppercase tracking-widest hidden sm:inline">Operating System</span>
              </h1>
              <p className="text-[9px] text-slate-500 font-medium font-mono">Управление продажами и складом</p>
            </div>
          </div>

          {/* Connection status and Role switches indicators */}
          <div className="flex items-center gap-4">
            {/* Verified server connectivity indicator (not a manual simulator). */}
            <div className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-bold ${isOnline
              ? 'bg-emerald-500/10 border-emerald-500/20 text-emerald-400'
              : 'bg-rose-500/10 border-rose-500/20 text-rose-400'}`}>
              <span className={`w-2 h-2 rounded-full ${isOnline ? 'bg-emerald-500' : 'bg-rose-500'}`} />
              {serverStatus === 'checking' ? 'Проверка сервера…' : isOnline ? 'Сервер: В сети' : 'Сервер: Офлайн'}
            </div>

            {/* Current Session Role Level */}
            <div className="hidden md:flex items-center gap-1.5 bg-[#161920] px-3 py-1.5 rounded-xl border border-slate-800 text-xs">
              <span className="text-slate-500 font-medium">Роль:</span>
              <span className="font-bold text-blue-400 uppercase tracking-wider">
                {currentRole === UserRole.OWNER && 'Владелец'}
                {currentRole === UserRole.ADMIN && 'Администратор'}
                {currentRole === UserRole.CASHIER && 'Кассир (POS)'}
                {currentRole === UserRole.WAREHOUSE && 'Кладовщик'}
              </span>
            </div>
          </div>
        </div>
      </header>

      {/* MORE MENU BOTTOM SHEET */}
      {mobileMenuOpen && (
        <div className="md:hidden fixed inset-0 z-[45] flex items-end justify-center bg-black/60 backdrop-blur-sm px-2 pb-20"
          onClick={() => setMobileMenuOpen(false)}>
          <div className="bg-[#0A0C10] w-full rounded-t-3xl p-5 pb-32 space-y-4 shadow-2xl border-t border-slate-800 max-h-[85vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}>
            <div className="w-12 h-1.5 bg-slate-700 rounded-full mx-auto mb-2" />

            <div className="flex items-center justify-between mb-2">
              <h3 className="text-sm font-black text-white px-1">Меню управления</h3>
              <button onClick={() => setMobileMenuOpen(false)} className="p-2 text-slate-500 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2 text-xs mb-4">
              <div className={`flex items-center justify-center gap-1 py-3 rounded-2xl text-center font-bold ${isOnline ? 'bg-emerald-600/20 text-emerald-400 border border-emerald-500/30' : 'bg-rose-600/20 text-rose-400 border border-rose-500/30'}`}>
                {serverStatus === 'checking' ? 'Проверка…' : isOnline ? 'Сервер доступен' : 'Офлайн-режим'}
              </div>
              <div className="bg-slate-800 py-3 rounded-2xl text-center font-bold text-indigo-400 border border-slate-700">
                {roleDisplay}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2 text-sm font-medium">
              <button
                onClick={() => { setActiveTab('price-checker'); setMobileMenuOpen(false); }}
                className={`flex items-center p-4 rounded-2xl transition-all ${activeTab === 'price-checker' ? 'bg-indigo-600 text-white font-bold shadow-lg shadow-indigo-900/20' : 'bg-[#161920] border border-slate-800 text-slate-300 shadow-sm'}`}
              >
                <Barcode className="w-5 h-5 mr-3 shrink-0 text-emerald-400" />
                <span>Узнать цену · Сканер</span>
              </button>

              {/* PRIMARY MOBILE SECTIONS */}
              {(currentRole === UserRole.OWNER || currentRole === UserRole.ADMIN) && (
                <button
                  onClick={() => { setActiveTab('b3s'); setMobileMenuOpen(false); }}
                  className={`flex items-center p-4 rounded-2xl transition-all ${activeTab === 'b3s' ? 'bg-indigo-600 text-white font-bold shadow-lg shadow-indigo-900/20' : 'bg-[#161920] border border-slate-800 text-slate-300 shadow-sm'}`}
                >
                  <Clock className="w-5 h-5 mr-3 shrink-0 text-amber-400" />
                  <span>Закрытие смены / Аудит (B3S)</span>
                </button>
              )}

              {currentRole !== UserRole.CASHIER && (
                <button
                  onClick={() => { setActiveTab('deadstock'); setMobileMenuOpen(false); }}
                  className={`flex items-center p-4 rounded-2xl transition-all ${activeTab === 'deadstock' ? 'bg-indigo-600 text-white font-bold shadow-lg shadow-indigo-900/20' : 'bg-[#161920] border border-slate-800 text-slate-300 shadow-sm'}`}
                >
                  <Package className="w-5 h-5 mr-3 shrink-0 text-rose-400" />
                  <span>Мертвый Груз (AI Маркетинг)</span>
                </button>
              )}

              <div className="h-px bg-slate-800/50 my-1" />

              <button
                onClick={() => { setActiveTab('crm'); setMobileMenuOpen(false); }}
                className={`flex items-center p-4 rounded-2xl transition-all ${activeTab === 'crm' ? 'bg-indigo-600 text-white font-bold shadow-lg shadow-indigo-900/20' : 'bg-[#161920] border border-slate-800 text-slate-300 shadow-sm'}`}
              >
                <Users className="w-5 h-5 mr-3 shrink-0 text-emerald-400" />
                <span>Клиенты и Поставщики</span>
              </button>

              <button
                onClick={() => { setActiveTab('orders'); setMobileMenuOpen(false); }}
                className={`flex items-center p-4 rounded-2xl transition-all ${activeTab === 'orders' ? 'bg-indigo-600 text-white font-bold shadow-lg shadow-indigo-900/20' : 'bg-[#161920] border border-slate-800 text-slate-300 shadow-sm'}`}
              >
                <ShoppingBag className="w-5 h-5 mr-3 shrink-0 text-indigo-400" />
                <span>Заказы и Продажи</span>
              </button>

              {(currentRole === UserRole.OWNER || currentRole === UserRole.ADMIN) && (
                <>
                  <button
                    onClick={() => { setActiveTab('analytics'); setMobileMenuOpen(false); }}
                    className={`flex items-center p-4 rounded-2xl transition-all ${activeTab === 'analytics' ? 'bg-indigo-600 text-white font-bold shadow-lg shadow-indigo-900/20' : 'bg-[#161920] border border-slate-800 text-slate-300 shadow-sm'}`}
                  >
                    <TrendingUp className="w-5 h-5 mr-3 shrink-0 text-blue-400" />
                    <span>Фин. Аналитика</span>
                  </button>

                  <button
                    onClick={() => { setActiveTab('employees'); setMobileMenuOpen(false); }}
                    className={`flex items-center p-4 rounded-2xl transition-all ${activeTab === 'employees' ? 'bg-indigo-600 text-white font-bold shadow-lg shadow-indigo-900/20' : 'bg-[#161920] border border-slate-800 text-slate-300 shadow-sm'}`}
                  >
                    <Users className="w-5 h-5 mr-3 shrink-0 text-sky-400" />
                    <span>Сотрудники</span>
                  </button>

                  <button
                    onClick={() => { setActiveTab('expenses'); setMobileMenuOpen(false); }}
                    className={`flex items-center p-4 rounded-2xl transition-all ${activeTab === 'expenses' ? 'bg-indigo-600 text-white font-bold shadow-lg shadow-indigo-900/20' : 'bg-[#161920] border border-slate-800 text-slate-300 shadow-sm'}`}
                  >
                    <Receipt className="w-5 h-5 mr-3 shrink-0 text-indigo-400" />
                    <span>Учет расходов</span>
                  </button>

                  <button
                    onClick={() => { setActiveTab('admin'); setMobileMenuOpen(false); }}
                    className={`flex items-center p-4 rounded-2xl transition-all ${activeTab === 'admin' ? 'bg-indigo-600 text-white font-bold shadow-lg shadow-indigo-900/20' : 'bg-[#161920] border border-slate-800 text-slate-300 shadow-sm'}`}
                  >
                    <Shield className="w-5 h-5 mr-3 shrink-0 text-slate-400" />
                    <span>Системная Админка (Логи)</span>
                  </button>

                  <button
                    onClick={() => { setActiveTab('architecture'); setMobileMenuOpen(false); }}
                    className={`flex items-center p-4 rounded-2xl transition-all ${activeTab === 'architecture' ? 'bg-indigo-600 text-white font-bold shadow-lg shadow-indigo-900/20' : 'bg-[#161920] border border-slate-800 text-slate-300 shadow-sm'}`}
                  >
                    <Database className="w-5 h-5 mr-3 shrink-0 text-slate-500" />
                    <span>Спецификации БД</span>
                  </button>
                </>
              )}

              <button
                onClick={() => { setActiveTab('sync'); setMobileMenuOpen(false); }}
                className={`flex items-center p-4 rounded-2xl transition-all ${activeTab === 'sync' ? 'bg-indigo-600 text-white font-bold shadow-lg shadow-indigo-900/20' : 'bg-[#161920] border border-slate-800 text-slate-300 shadow-sm'}`}
              >
                <RefreshCw className="w-5 h-5 mr-3 shrink-0 text-blue-500" />
                <span>Синхронизация ({syncQueue.length})</span>
              </button>

              <div className="border-t border-slate-800/80 pt-4 mt-2 space-y-2.5">
                <div>
                  <span className="text-[10px] uppercase font-bold text-slate-500 font-mono tracking-widest block">Настройка темы</span>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  {Object.values(THEME_PRESETS).map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setCurrentTheme(t.id)}
                      className={`flex items-center gap-2 p-3 rounded-xl border text-[11px] font-bold transition-all text-left cursor-pointer ${currentTheme === t.id
                          ? 'bg-blue-600/15 border-blue-500 text-blue-400 shadow-md shadow-blue-900/20'
                          : 'bg-[#161920] border-slate-800/80 text-slate-400'
                        }`}
                    >
                      <span className={`w-3 h-3 rounded-full shrink-0 border border-slate-700/55 ${t.circleBg} ${t.circleBorder}`} />
                      <span className="truncate">{t.name}</span>
                    </button>
                  ))}
                </div>
              </div>

              <button
                onClick={handleLogout}
                className="mt-4 flex items-center justify-center gap-2 p-4 rounded-2xl text-rose-400 hover:bg-rose-900/30 font-bold transition border border-rose-900/50 w-full"
              >
                <LogOut className="w-5 h-5 shrink-0" />
                Выйти из системы
              </button>
            </div>
          </div>
        </div>
      )}

      {/* FIXED BOTTOM NAVIGATION BAR FOR MOBILE */}
      <nav className="md:hidden fixed bottom-0 inset-x-0 z-40 bg-[#0A0C10] border-t border-slate-800/80 pb-safe shadow-2xl px-2 py-1.5 flex items-center justify-between">
        <button
          onClick={() => { setActiveTab('pos'); setMobileMenuOpen(false); }}
          className={`flex flex-col items-center justify-center w-full py-2 rounded-xl transition ${activeTab === 'pos' ? 'text-blue-400 bg-blue-500/5' : 'text-slate-500'}`}
        >
          <Smartphone className="w-5 h-5 mb-1" />
          <span className="text-[10px] font-bold">Касса</span>
        </button>

        {currentRole !== UserRole.CASHIER && (
          <button
            onClick={() => { setActiveTab('inventory'); setMobileMenuOpen(false); }}
            className={`flex flex-col items-center justify-center w-full py-2 rounded-xl transition ${activeTab === 'inventory' ? 'text-blue-400 bg-blue-500/5' : 'text-slate-500'}`}
          >
            <Package className="w-5 h-5 mb-1" />
            <span className="text-[10px] font-bold">Склад</span>
          </button>
        )}

        {(currentRole === UserRole.OWNER || currentRole === UserRole.ADMIN) && (
          <button
            onClick={() => { setActiveTab('debt'); setMobileMenuOpen(false); }}
            className={`flex flex-col items-center justify-center w-full py-2 rounded-xl transition ${activeTab === 'debt' ? 'text-blue-400 bg-blue-500/5' : 'text-slate-500'}`}
          >
            <Sliders className="w-5 h-5 mb-1" />
            <span className="text-[10px] font-bold">Долги</span>
          </button>
        )}

        <button
          onClick={() => { setActiveTab('orders'); setMobileMenuOpen(false); }}
          className={`flex flex-col items-center justify-center w-full py-2 rounded-xl transition ${activeTab === 'orders' ? 'text-blue-400 bg-blue-500/5' : 'text-slate-500'}`}
        >
          <ShoppingBag className="w-5 h-5 mb-1" />
          <span className="text-[10px] font-bold">Заказы</span>
        </button>

        <button
          onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
          className={`flex flex-col items-center justify-center w-full py-2 rounded-xl transition ${mobileMenuOpen ? 'text-indigo-400 bg-indigo-500/5' : 'text-slate-500'}`}
        >
          <Menu className="w-5 h-5 mb-1" />
          <span className="text-[10px] font-bold">Еще</span>
        </button>
      </nav>

      {/* 2. SUB-APP MASTER LAYOUT CONTAINER */}
      <div className="max-w-7xl mx-auto w-full px-4 mt-6 grid grid-cols-1 md:grid-cols-12 gap-6 flex-1 items-start pb-32 md:pb-8">

        {/* DESKTOP SIDEBAR NAVIGATION */}
        <aside className={`hidden md:block bg-[#0A0C10] rounded-2xl border border-slate-800/80 shadow-2xl space-y-1 transition-all duration-300 ${isSidebarCollapsed ? 'md:col-span-1 p-3' : 'md:col-span-3 p-5'
          }`}>
          <div className="flex items-center justify-between mb-3 px-1">
            {!isSidebarCollapsed && (
              <span className="text-[10px] uppercase font-bold text-slate-500 px-2 tracking-widest font-mono">Навигация ОС</span>
            )}
            <button
              onClick={toggleSidebar}
              className={`p-1.5 rounded-xl hover:bg-[#161920] text-slate-500 hover:text-slate-200 transition-colors ${isSidebarCollapsed ? 'mx-auto' : ''
                }`}
              title={isSidebarCollapsed ? "Развернуть меню" : "Свернуть меню"}
            >
              {isSidebarCollapsed ? (
                <ChevronRight className="w-4 h-4" />
              ) : (
                <ChevronLeft className="w-4 h-4" />
              )}
            </button>
          </div>

          <button
            onClick={() => setActiveTab('pos')}
            className={`w-full flex items-center rounded-xl text-xs font-bold transition-all ${isSidebarCollapsed
                ? 'justify-center p-2.5'
                : 'gap-2.5 px-3 py-2.5'
              } ${activeTab === 'pos'
                ? 'bg-blue-600 text-white shadow-lg shadow-blue-900/45 font-black'
                : 'text-slate-400 hover:bg-[#161920] hover:text-slate-200'
              }`}
            title="POS Касса"
          >
            <Smartphone className="w-4.5 h-4.5 shrink-0" />
            {!isSidebarCollapsed && <span>POS Касса</span>}
          </button>

          <button
            onClick={() => setActiveTab('price-checker')}
            className={`w-full flex items-center rounded-xl text-xs font-bold transition-all ${isSidebarCollapsed
                ? 'justify-center p-2.5'
                : 'gap-2.5 px-3 py-2.5'
              } ${activeTab === 'price-checker'
                ? 'bg-emerald-600 text-white shadow-lg shadow-emerald-900/45 font-black'
                : 'text-slate-400 hover:bg-[#161920] hover:text-slate-200'
              }`}
            title="Узнать цену"
          >
            <Barcode className="w-4.5 h-4.5 shrink-0" />
            {!isSidebarCollapsed && <span>Узнать цену</span>}
          </button>

          <button
            onClick={() => setActiveTab('orders')}
            className={`w-full flex items-center rounded-xl text-xs font-bold transition-all ${isSidebarCollapsed
                ? 'justify-center p-2.5'
                : 'gap-2.5 px-3 py-2.5'
              } ${activeTab === 'orders'
                ? 'bg-blue-600 text-white shadow-lg shadow-blue-900/45 font-black'
                : 'text-slate-400 hover:bg-[#161920] hover:text-slate-200'
              }`}
            title="Заказы и Продажи"
          >
            <ShoppingBag className="w-4.5 h-4.5 shrink-0" />
            {!isSidebarCollapsed && <span>Заказы и Продажи</span>}
          </button>

          {currentRole !== UserRole.CASHIER && (
            <button
              onClick={() => setActiveTab('inventory')}
              className={`w-full flex items-center rounded-xl text-xs font-bold transition-all ${isSidebarCollapsed
                  ? 'justify-center p-2.5'
                  : 'gap-2.5 px-3 py-2.5'
                } ${activeTab === 'inventory'
                  ? 'bg-blue-600 text-white shadow-lg shadow-blue-900/45 font-black'
                  : 'text-slate-400 hover:bg-[#161920] hover:text-slate-200'
                }`}
              title="Склад и Запасы"
            >
              <Package className="w-4.5 h-4.5 shrink-0" />
              {!isSidebarCollapsed && <span>Склад и Запасы</span>}
            </button>
          )}

          <button
            onClick={() => setActiveTab('crm')}
            className={`w-full flex items-center rounded-xl text-xs font-bold transition-all ${isSidebarCollapsed
                ? 'justify-center p-2.5'
                : 'gap-2.5 px-3 py-2.5'
              } ${activeTab === 'crm'
                ? 'bg-blue-600 text-white shadow-lg shadow-blue-900/45 font-black'
                : 'text-slate-400 hover:bg-[#161920] hover:text-slate-200'
              }`}
            title="CRM & Поставщики"
          >
            <Users className="w-4.5 h-4.5 shrink-0" />
            {!isSidebarCollapsed && <span>CRM & Поставщики</span>}
          </button>

          {currentRole !== UserRole.CASHIER && (
            <button
              onClick={() => setActiveTab('deadstock')}
              className={`w-full flex items-center rounded-xl text-xs font-bold transition-all ${isSidebarCollapsed
                  ? 'justify-center p-2.5'
                  : 'gap-2.5 px-3 py-2.5'
                } ${activeTab === 'deadstock'
                  ? 'bg-amber-600 text-white shadow-lg shadow-amber-900/45 font-black'
                  : 'text-slate-400 hover:bg-[#161920] hover:text-slate-200'
                }`}
              title="Мертвый Груз"
            >
              <Package className="w-4.5 h-4.5 shrink-0" />
              {!isSidebarCollapsed && <span>Мертвый Груз</span>}
            </button>
          )}

          {(currentRole === UserRole.OWNER || currentRole === UserRole.ADMIN) && (
            <>
              <button
                onClick={() => setActiveTab('debt')}
                className={`w-full flex items-center rounded-xl text-xs font-bold transition-all ${isSidebarCollapsed
                    ? 'justify-center p-2.5'
                    : 'gap-2.5 px-3 py-2.5'
                  } ${activeTab === 'debt'
                    ? 'bg-blue-600 text-white shadow-lg shadow-blue-900/45 font-black'
                    : 'text-slate-400 hover:bg-[#161920] hover:text-slate-200'
                  }`}
                title="Долги"
              >
                <Sliders className="w-4.5 h-4.5 shrink-0" />
                {!isSidebarCollapsed && <span>Долги</span>}
              </button>

              <button
                onClick={() => setActiveTab('employees')}
                className={`w-full flex items-center rounded-xl text-xs font-bold transition-all ${isSidebarCollapsed
                    ? 'justify-center p-2.5'
                    : 'gap-2.5 px-3 py-2.5'
                  } ${activeTab === 'employees'
                    ? 'bg-emerald-600 text-white shadow-lg shadow-emerald-900/45 font-black'
                    : 'text-slate-400 hover:bg-[#161920] hover:text-slate-200'
                  }`}
                title="Сотрудники"
              >
                <Users className="w-4.5 h-4.5 shrink-0" />
                {!isSidebarCollapsed && <span>Сотрудники</span>}
              </button>

              <button
                onClick={() => setActiveTab('b3s')}
                className={`w-full flex items-center rounded-xl text-xs font-bold transition-all ${isSidebarCollapsed
                    ? 'justify-center p-2.5'
                    : 'gap-2.5 px-3 py-2.5'
                  } ${activeTab === 'b3s'
                    ? 'bg-indigo-600 text-white shadow-lg shadow-indigo-900/45 font-black'
                    : 'text-slate-400 hover:bg-[#161920] hover:text-slate-200'
                  }`}
                title="Закрытие смены / Аудит"
              >
                <Clock className="w-4.5 h-4.5 shrink-0" />
                {!isSidebarCollapsed && <span>Закрытие смены / Аудит</span>}
              </button>
            </>
          )}

          {(currentRole === UserRole.OWNER || currentRole === UserRole.ADMIN) && (
            <button
              onClick={() => setActiveTab('expenses')}
              className={`w-full flex items-center rounded-xl text-xs font-bold transition-all ${isSidebarCollapsed
                  ? 'justify-center p-2.5'
                  : 'gap-2.5 px-3 py-2.5'
                } ${activeTab === 'expenses'
                  ? 'bg-indigo-600 text-white shadow-lg shadow-indigo-900/45 font-black'
                  : 'text-slate-400 hover:bg-[#161920] hover:text-slate-200'
                }`}
              title="Учет расходов"
            >
              <Receipt className="w-4.5 h-4.5 shrink-0" />
              {!isSidebarCollapsed && <span>Учет расходов</span>}
            </button>
          )}

          {currentRole !== UserRole.CASHIER && currentRole !== UserRole.WAREHOUSE && (
            <button
              onClick={() => setActiveTab('analytics')}
              className={`w-full flex items-center rounded-xl text-xs font-bold transition-all ${isSidebarCollapsed
                  ? 'justify-center p-2.5'
                  : 'gap-2.5 px-3 py-2.5'
                } ${activeTab === 'analytics'
                  ? 'bg-blue-600 text-white shadow-lg shadow-blue-900/45 font-black'
                  : 'text-slate-400 hover:bg-[#161920] hover:text-slate-200'
                }`}
              title="Фин. Аналитика"
            >
              <TrendingUp className="w-4.5 h-4.5 shrink-0" />
              {!isSidebarCollapsed && <span>Фин. Аналитика</span>}
            </button>
          )}

          <button
            onClick={() => setActiveTab('sync')}
            className={`w-full flex items-center rounded-xl text-xs font-bold transition-all relative ${isSidebarCollapsed
                ? 'justify-center p-2.5'
                : 'justify-between px-3 py-2.5'
              } ${activeTab === 'sync'
                ? 'bg-blue-600 text-white shadow-lg shadow-blue-900/45 font-black'
                : 'text-slate-400 hover:bg-[#161920] hover:text-slate-200'
              }`}
            title="Синхронизация"
          >
            <span className={`flex items-center ${isSidebarCollapsed ? '' : 'gap-2.5'}`}>
              <RefreshCw className={`w-4.5 h-4.5 shrink-0 ${isSyncing ? 'animate-spin' : ''}`} />
              {!isSidebarCollapsed && <span>Синхронизация</span>}
            </span>
            {syncQueue.length > 0 && (
              <span className={`font-black rounded-full ${isSidebarCollapsed
                  ? 'absolute -top-1 -right-1 px-1.5 py-0.5 text-[8px] bg-rose-500 text-white shadow-sm z-10 border border-[#0A0C10]'
                  : `px-2 py-0.5 text-[10px] ${activeTab === 'sync' ? 'bg-white text-blue-700' : 'bg-rose-500 text-white animate-bounce'}`
                }`}>
                {syncQueue.length}
              </span>
            )}
          </button>

          {(currentRole === UserRole.OWNER || currentRole === UserRole.ADMIN) && (
            <>
              <button
                onClick={() => setActiveTab('admin')}
                className={`w-full flex items-center rounded-xl text-xs font-bold transition-all ${isSidebarCollapsed
                    ? 'justify-center p-2.5'
                    : 'gap-2.5 px-3 py-2.5'
                  } ${activeTab === 'admin'
                    ? 'bg-blue-600 text-white shadow-lg shadow-blue-900/45 font-black'
                    : 'text-slate-400 hover:bg-[#161920] hover:text-slate-200'
                  }`}
                title="Админка / База"
              >
                <Shield className="w-4.5 h-4.5 shrink-0" />
                {!isSidebarCollapsed && <span>Админка / База</span>}
              </button>

              <button
                onClick={() => setActiveTab('architecture')}
                className={`w-full flex items-center rounded-xl text-xs font-bold transition-all ${isSidebarCollapsed
                    ? 'justify-center p-2.5'
                    : 'gap-2.5 px-3 py-2.5'
                  } ${activeTab === 'architecture'
                    ? 'bg-blue-600 text-white shadow-lg shadow-blue-900/45 font-black'
                    : 'text-slate-400 hover:bg-[#161920] hover:text-slate-200'
                  }`}
                title="Архитектура SQL"
              >
                <Database className="w-4.5 h-4.5 shrink-0" />
                {!isSidebarCollapsed && <span>Архитектура SQL</span>}
              </button>
            </>
          )}

          {/* Настройка внешнего вида */}
          {!isSidebarCollapsed && (
            <div className="pt-4 mt-4 border-t border-slate-800/80 space-y-2.5">
              <div>
                <span className="text-[10px] uppercase font-bold text-slate-500 font-mono tracking-widest block">Темы оформления</span>
              </div>

              <div className="grid grid-cols-2 gap-2">
                {Object.values(THEME_PRESETS).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setCurrentTheme(t.id)}
                    className={`flex items-center gap-1.5 p-2 rounded-xl border text-[10px] font-bold transition-all text-left cursor-pointer ${currentTheme === t.id
                        ? 'bg-blue-600/15 border-blue-500 text-blue-400'
                        : 'bg-[#161920] border-slate-850 text-slate-400 hover:text-slate-200 hover:border-slate-700'
                      }`}
                  >
                    <span className={`w-3 h-3 rounded-full shrink-0 border border-slate-700/55 ${t.circleBg} ${t.circleBorder}`} />
                    <span className="truncate">{t.name}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {!isSidebarCollapsed && (
            <div className="pt-4 mt-4 border-t border-slate-800 text-[10px] text-slate-500 px-3 space-y-1 font-mono">
              <p>API / БД: {serverStatus === 'checking' ? 'Проверка…' : isOnline ? 'Доступны' : 'Нет связи'}</p>
              <p>Очередь: {syncQueue.filter(task => task.status !== 'SYNCED').length} ожидают</p>
              <p className="text-blue-400 font-bold hover:underline select-none pointer-events-none">Версия MVP 1.0.0</p>
            </div>
          )}

          <button
            onClick={handleLogout}
            className={`w-full mt-6 flex items-center justify-center rounded-lg text-rose-400 hover:bg-rose-900/30 font-bold transition border border-rose-900/50 ${isSidebarCollapsed ? 'p-2.5' : 'gap-2 p-3'
              }`}
            title="Выйти из аккаунта"
          >
            <LogOut className="w-5 h-5 shrink-0" />
            {!isSidebarCollapsed && <span>Выйти из аккаунта</span>}
          </button>
        </aside>

        {/* ACTIVE MODULE CONTAINER VIEW */}
        <main className={`transition-all space-y-6 ${isSidebarCollapsed ? 'md:col-span-11' : 'md:col-span-9'
          }`}>

          {/* Offline warning banner on screen */}
          {!isOnline && (
            <div className="bg-gradient-to-r from-red-900/40 via-orange-950/20 to-slate-900 border border-rose-500/35 text-slate-150 rounded-2xl p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 shadow-[0_0_20px_rgba(239,68,68,0.1)] text-xs animate-pulse">
              <div className="flex items-start gap-3">
                <WifiOff className="w-5.5 h-5.5 text-rose-500 shrink-0 mt-0.5 animate-bounce" />
                <div className="space-y-1">
                  <span className="font-extrabold uppercase tracking-wider text-rose-400 block text-[10.5px]">ВНИМАНИЕ: АКТИВИРОВАН АВТОНОМНЫЙ ОФЛАЙН-РЕЖИМ</span>
                  <p className="leading-relaxed text-slate-400">
                    Связь с торговой СУБД PostgreSQL временно отсутствует. Все пробитые на кассе чеки и взносы заносятся во внутренний буфер надежности. Складские остатки обновляются на месте.
                  </p>
                </div>
              </div>
              <div className="bg-rose-950/80 border border-rose-500/30 px-3 py-2 rounded-xl text-center shrink-0 w-full sm:w-auto">
                <span className="text-[10px] text-rose-300 font-mono block">НАКОПЛЕНО В БУФЕРЕ</span>
                <span className="text-lg font-black font-mono text-white block">{syncQueue.length} чеков</span>
                <span className="text-[9px] text-rose-400 font-medium font-mono">ожидают СУБД</span>
              </div>
            </div>
          )}

          <div className={activeTab === 'pos' ? 'block' : 'hidden'}>
            <POS
              products={products}
              customers={customers}
              sales={sales}
              isOnline={isOnline}
              cashierName={`${currentName} (${roleDisplay})`}
              onAddTransaction={handleAddTransaction}
            />
          </div>

          {activeTab === 'price-checker' && <PriceChecker products={products} />}

          {activeTab === 'orders' && (
            <Orders
              sales={sales}
              customers={customers}
              products={products}
            />
          )}

          {activeTab === 'inventory' && currentRole !== UserRole.CASHIER && (
            <Inventory
              products={products}
              categories={categories}
              suppliers={suppliers}
              correctionLogs={correctionLogs}
              sales={sales}
              employees={employees}
              onCorrectStock={handleCorrectStock}
              onUpdateProduct={handleUpdateProduct}
              onAddCategory={handleInteractivelyAddCategory}
              onEditCategory={handleEditCategory}
              onDeleteCategory={handleDeleteCategory}
              onDeleteProduct={handleDeleteProduct}
              onAddProduct={handleAddProduct}
            />
          )}

          {activeTab === 'debt' && (
            <DebtTracker
              customers={customers}
              debtPayments={debtPayments}
              onAddDebtPayment={handleAddDebtPayment}
              onUpdateCustomer={handleUpdateCustomer}
            />
          )}

          {activeTab === 'crm' && (
            <CRM
              customers={customers}
              suppliers={suppliers}
              products={products}
              sales={sales}
              debtPayments={debtPayments}
              expenses={expenses}
              correctionLogs={correctionLogs}
              onAddCustomer={handleAddCustomer}
              onUpdateCustomer={handleUpdateCustomer}
              onDeleteCustomer={handleDeleteCustomer}
              onAddSupplier={handleAddSupplier}
              onUpdateSupplier={handleUpdateSupplier}
              onDeleteSupplier={handleDeleteSupplier}
              onRestockFromSupplier={async (productId, qty, price, supplierId, isCredit) => {
                // If supplier debt is incremented automatically
                await handleRestockFromSupplier(productId, qty, price, supplierId, isCredit);
              }}
              onAddProduct={handleAddProduct}
              categories={categories}
              onAddCategory={handleInteractivelyAddCategory}
              onUpdateProduct={handleUpdateProduct}
            />
          )}

          {activeTab === 'employees' && (
            <Employees
              employees={employees}
              onAddEmployee={async (employee) => {
                try {
                  await api.employees.create(employee);
                  queryClient.invalidateQueries({ queryKey: ['employees'] });
                  addAuditLog('Сотрудник добавлен', `Добавлен новый сотрудник ${employee.name}.`);
                } catch (err: any) {
                  alert(`Ошибка добавления сотрудника: ${err.message}`);
                }
              }}
              onUpdateEmployee={async (employee) => {
                try {
                  await api.employees.update(employee.id, employee);
                  queryClient.invalidateQueries({ queryKey: ['employees'] });
                  addAuditLog('Сотрудник обновлен', `Обновлены данные сотрудника ${employee.name}.`);
                } catch (err: any) {
                  alert(`Ошибка обновления сотрудника: ${err.message}`);
                }
              }}
              onDeleteEmployee={async (id) => {
                const emp = employees.find(e => e.id === id);
                if (emp) {
                  // Protection: cannot delete the last owner
                  const owners = employees.filter(e => e.role === UserRole.OWNER);
                  if (emp.role === UserRole.OWNER && owners.length <= 1) {
                    setTelegramToast({
                      message: '🚨 Ошибка безопасности: В системе должен оставаться как минимум один Владелец!',
                      type: 'OFFLINE'
                    });
                    return;
                  }

                  try {
                    await api.employees.delete(id);
                    queryClient.invalidateQueries({ queryKey: ['employees'] });
                    addAuditLog('Сотрудник удален', `Удален сотрудник ${emp.name}.`, 'WARNING');

                    // Logout if deleting self
                    if (id === currentUserId) {
                      handleLogout();
                    }
                  } catch (err: any) {
                    alert(`Ошибка удаления сотрудника: ${err.message}`);
                  }
                }
              }}
            />
          )}

          {activeTab === 'deadstock' && (
            <DeadStock 
              products={products} 
              sales={sales} 
              onUpdateProduct={handleUpdateProduct} 
            />
          )}

          {activeTab === 'b3s' && (
            <ShiftAuditDashboard employees={employees} onCloseShift={handleCloseShift} />
          )}

          {activeTab === 'expenses' && currentRole !== UserRole.CASHIER && (
            <ExpensesManagement
              expenses={expenses}
              onAddExpense={handleAddExpense}
              onUpdateExpense={handleUpdateExpense}
              onDeleteExpense={handleDeleteExpense}
              currentRole={currentRole}
            />
          )}

          {activeTab === 'analytics' && currentRole !== UserRole.CASHIER && currentRole !== UserRole.WAREHOUSE && (
            <Analytics
              sales={sales}
              products={products}
              expenses={expenses}
              employees={employees}
              onAddExpense={handleInteractivelyAddExpense}
            />
          )}

          {activeTab === 'sync' && (
            <SyncManager
              isOnline={isOnline}
              syncQueue={syncQueue}
              isSyncing={isSyncing}
              syncLogs={syncLogs}
              onTriggerSync={handleTriggerSync}
              onRestoreBackups={currentRole === UserRole.OWNER || currentRole === UserRole.ADMIN ? handleRestoreOfflineBackups : undefined}
              onClearQueue={handleClearQueue}
              products={products}
              sales={sales}
              customers={customers}
              employees={employees}
            />
          )}

          {activeTab === 'admin' && (
            <AdminPanel
              currentRole={currentRole}
              setCurrentRole={() => { }}
              auditLogs={auditLogs}
              products={products}
              categories={categories}
              customers={customers}
              suppliers={suppliers}
              sales={sales}
            />
          )}

          {activeTab === 'architecture' && (
            <ArchitectureHub />
          )}
        </main>
      </div>

      {telegramToast && (
        <div
          className="fixed bottom-24 md:bottom-6 left-3 right-3 md:left-auto md:right-6 md:w-full md:max-w-sm z-[9999] pointer-events-none"
          aria-live="polite"
          aria-atomic="true"
        >
          <div className={`pointer-events-auto w-full p-3.5 rounded-2xl border shadow-2xl flex items-start gap-3 backdrop-blur-md animate-in slide-in-from-bottom-3 fade-in duration-200 ${telegramToast.type === 'ONLINE'
              ? 'bg-blue-600/95 border-blue-400 text-white'
              : 'bg-slate-900/98 border-slate-600 text-white'
            }`}>
            <span className={`mt-1 h-2.5 w-2.5 shrink-0 rounded-full ${telegramToast.type === 'ONLINE' ? 'bg-emerald-300' : 'bg-amber-300'}`} />
            <span className="min-w-0 flex-1 text-[13px] font-semibold leading-relaxed font-sans break-words">{telegramToast.message}</span>
            <button
              type="button"
              onClick={() => setTelegramToast(null)}
              aria-label="Закрыть уведомление"
              title="Закрыть"
              className="ml-1 -mt-1 -mr-1 min-h-9 min-w-9 shrink-0 rounded-full flex items-center justify-center text-white/80 hover:text-white hover:bg-white/15 active:bg-white/20 focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

const queryClientInstance = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      retry: 1,
    },
  },
});

export default function App() {
  return (
    <QueryClientProvider client={queryClientInstance}>
      <AppContent />
    </QueryClientProvider>
  );
}
