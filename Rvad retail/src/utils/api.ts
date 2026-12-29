import {
  Product,
  Category,
  Customer,
  Supplier,
  SaleTransaction,
  DebtPayment,
  StockCorrectionLog,
  SecurityAuditLog,
  SyncTask,
  BusinessExpense,
  Employee
} from '../types';

export class ApiError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

let jwtToken: string | null = (() => {
  try {
    return localStorage.getItem('jwt_token');
  } catch {
    return null;
  }
})();

export const apiTokenManager = {
  setToken(token: string | null) {
    jwtToken = token;
    try {
      if (token) {
        localStorage.setItem('jwt_token', token);
      } else {
        localStorage.removeItem('jwt_token');
      }
    } catch (error) {
      console.warn('JWT token could not be persisted in localStorage.', error);
    }
  },
  getToken() {
    return jwtToken;
  }
};

async function apiRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers || {});
  // Capture the exact token used by this request. A delayed 401 from an older
  // request must never invalidate a newer token issued by a successful PIN login.
  const requestToken = jwtToken;

  if (requestToken) headers.set('Authorization', `Bearer ${requestToken}`);
  if (!headers.has('Content-Type') && !(options.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }

  const response = await fetch(path, { ...options, headers });
  let data: any = null;
  const contentType = response.headers.get('content-type');
  if (contentType && contentType.includes('application/json')) {
    data = await response.json().catch(() => null);
  } else {
    const responseText = await response.text().catch(() => '');
    data = responseText ? { message: responseText } : {};
  }

  if (response.status === 401) {
    // A failed PIN login is not an expired-session event. Preserve its real
    // server message instead of recursively raising the re-authentication UI.
    if (path !== '/api/auth/login' && requestToken === apiTokenManager.getToken()) {
      // Only expire the session if the rejected request used the current token.
      // Requests started before re-authentication may finish later with 401;
      // they must not clear the fresh token or reopen the PIN prompt.
      apiTokenManager.setToken(null);
      window.dispatchEvent(new Event('api-unauthorized'));
    }
    throw new ApiError(data?.error || data?.description || data?.message || 'Unauthorized', 401);
  }

  if (!response.ok) {
    throw new ApiError(data?.error || data?.description || data?.message || `HTTP error ${response.status}`, response.status);
  }

  return data as T;
}

export const api = {
  auth: {
    async getSetupStatus(): Promise<{ setupRequired: boolean; setupConfigured: boolean }> {
      const response = await fetch('/api/auth/setup/status');
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data?.error || 'Не удалось проверить первоначальную настройку.');
      return data;
    },
    async setupOwner(input: { name: string; phone: string; pin: string; setupSecret: string }): Promise<{ token: string; employee: Employee }> {
      const response = await fetch('/api/auth/setup/owner', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data?.error || 'Не удалось создать владельца.');
      apiTokenManager.setToken(data.token);
      return data;
    },
    async login(pin: string, employeeId?: string): Promise<{ token: string; employee: Employee }> {
      const res = await apiRequest<{ token: string; employee: Employee }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ pin, employeeId })
      });
      apiTokenManager.setToken(res.token);
      return res;
    },
    async logout(): Promise<void> {
      await apiRequest('/api/auth/logout', { method: 'POST' }).catch(() => {});
      apiTokenManager.setToken(null);
    }
  },

  products: {
    importCatalog(file: File): Promise<{ success: boolean; rowsRead: number; suppliersCreated: number; productsCreated: number; productsUpdated: number; categoriesCreated: number; categories: string[]; markupPercent: number; stockAdded: number; note: string }> {
      const form = new FormData();
      form.append('file', file);
      return apiRequest('/api/products/import-catalog', { method: 'POST', body: form });
    },
    list(search?: string, category?: string): Promise<Product[]> {
      const params = new URLSearchParams();
      if (search) params.set('search', search);
      if (category) params.set('category', category);
      const query = params.toString() ? `?${params.toString()}` : '';
      return apiRequest<Product[]>(`/api/products${query}`);
    },
    create(data: Omit<Product, 'id'> & { id?: string }): Promise<Product> {
      return apiRequest<Product>('/api/products', {
        method: 'POST',
        body: JSON.stringify(data)
      });
    },
    update(id: string, data: Partial<Product>): Promise<void> {
      return apiRequest<void>(`/api/products/${id}`, {
        method: 'PUT',
        body: JSON.stringify(data)
      });
    },
    delete(id: string): Promise<void> {
      return apiRequest<void>(`/api/products/${id}`, {
        method: 'DELETE'
      });
    },
    adjustStock(id: string, delta: number, type: string, notes?: string, cashierName?: string): Promise<{ success: boolean; newStock: number }> {
      return apiRequest<{ success: boolean; newStock: number }>(`/api/products/${id}/adjust-stock`, {
        method: 'POST',
        body: JSON.stringify({ delta, type, notes, cashierName })
      });
    }
  },

  categories: {
    list(): Promise<Category[]> {
      return apiRequest<Category[]>('/api/categories');
    },
    create(data: Omit<Category, 'id'> & { id?: string }): Promise<Category> {
      return apiRequest<Category>('/api/categories', {
        method: 'POST',
        body: JSON.stringify(data)
      });
    },
    update(id: string, data: Partial<Category>): Promise<void> {
      return apiRequest<void>(`/api/categories/${id}`, {
        method: 'PUT',
        body: JSON.stringify(data)
      });
    },
    delete(id: string): Promise<void> {
      return apiRequest<void>(`/api/categories/${id}`, {
        method: 'DELETE'
      });
    }
  },

  customers: {
    list(): Promise<Customer[]> {
      return apiRequest<Customer[]>('/api/customers');
    },
    create(data: Omit<Customer, 'id'> & { id?: string }): Promise<Customer> {
      return apiRequest<Customer>('/api/customers', {
        method: 'POST',
        body: JSON.stringify(data)
      });
    },
    update(id: string, data: Partial<Customer>): Promise<void> {
      return apiRequest<void>(`/api/customers/${id}`, {
        method: 'PUT',
        body: JSON.stringify(data)
      });
    },
    delete(id: string): Promise<void> {
      return apiRequest<void>(`/api/customers/${id}`, {
        method: 'DELETE'
      });
    }
  },

  suppliers: {
    list(): Promise<Supplier[]> {
      return apiRequest<Supplier[]>('/api/suppliers');
    },
    create(data: Omit<Supplier, 'id'> & { id?: string }): Promise<Supplier> {
      return apiRequest<Supplier>('/api/suppliers', {
        method: 'POST',
        body: JSON.stringify(data)
      });
    },
    update(id: string, data: Partial<Supplier>): Promise<void> {
      return apiRequest<void>(`/api/suppliers/${id}`, {
        method: 'PUT',
        body: JSON.stringify(data)
      });
    },
    incrementDebt(id: string, amount: number): Promise<Supplier> {
      return apiRequest<Supplier>(`/api/suppliers/${id}/increment-debt`, {
        method: 'POST',
        body: JSON.stringify({ amount })
      });
    },
    repay(id: string, amount: number, expenseId: string): Promise<{ supplier: Supplier; expense: BusinessExpense; duplicate: boolean }> {
      return apiRequest<{ supplier: Supplier; expense: BusinessExpense; duplicate: boolean }>(`/api/suppliers/${id}/repay`, {
        method: 'POST',
        body: JSON.stringify({ amount, expenseId })
      });
    },
    delete(id: string): Promise<void> {
      return apiRequest<void>(`/api/suppliers/${id}`, {
        method: 'DELETE'
      });
    }
  },

  employees: {
    list(): Promise<Employee[]> {
      return apiRequest<Employee[]>('/api/employees');
    },
    create(data: Omit<Employee, 'id'> & { id?: string; pin?: string }): Promise<Employee> {
      return apiRequest<Employee>('/api/employees', {
        method: 'POST',
        body: JSON.stringify(data)
      });
    },
    update(id: string, data: Partial<Employee> & { pin?: string }): Promise<void> {
      return apiRequest<void>(`/api/employees/${id}`, {
        method: 'PUT',
        body: JSON.stringify(data)
      });
    },
    delete(id: string): Promise<void> {
      return apiRequest<void>(`/api/employees/${id}`, {
        method: 'DELETE'
      });
    },
    async verifyPin(id: string, pin: string): Promise<boolean> {
      const res = await apiRequest<{ valid: boolean }>(`/api/employees/${id}/verify-pin`, {
        method: 'POST',
        body: JSON.stringify({ pin })
      });
      return res.valid;
    }
  },

  sales: {
    list(): Promise<SaleTransaction[]> {
      return apiRequest<SaleTransaction[]>('/api/sales');
    },
    checkout(data: Omit<SaleTransaction, 'id' | 'timestamp' | 'synced'> & { id?: string; timestamp?: string; forceOverLimit?: boolean }): Promise<SaleTransaction> {
      return apiRequest<SaleTransaction>('/api/sales', {
        method: 'POST',
        body: JSON.stringify(data)
      });
    }
  },

  expenses: {
    list(from?: string, to?: string): Promise<BusinessExpense[]> {
      const params = new URLSearchParams();
      if (from) params.set('from', from);
      if (to) params.set('to', to);
      const query = params.toString() ? `?${params.toString()}` : '';
      return apiRequest<BusinessExpense[]>(`/api/expenses${query}`);
    },
    create(data: Omit<BusinessExpense, 'id' | 'timestamp'> & { id?: string; timestamp?: string }): Promise<BusinessExpense> {
      return apiRequest<BusinessExpense>('/api/expenses', {
        method: 'POST',
        body: JSON.stringify(data)
      });
    },
    update(id: string, data: Pick<BusinessExpense, 'category' | 'amount' | 'date' | 'notes'>): Promise<BusinessExpense> {
      return apiRequest<BusinessExpense>(`/api/expenses/${id}`, {
        method: 'PUT',
        body: JSON.stringify(data)
      });
    },
    delete(id: string): Promise<void> {
      return apiRequest<void>(`/api/expenses/${id}`, {
        method: 'DELETE'
      });
    }
  },

  debtPayments: {
    list(): Promise<DebtPayment[]> {
      return apiRequest<DebtPayment[]>('/api/debt-payments');
    },
    create(data: Omit<DebtPayment, 'id' | 'timestamp' | 'synced'> & { id?: string; timestamp?: string }): Promise<DebtPayment> {
      return apiRequest<DebtPayment>('/api/debt-payments', {
        method: 'POST',
        body: JSON.stringify(data)
      });
    }
  },

  stockCorrections: {
    list(): Promise<StockCorrectionLog[]> {
      return apiRequest<StockCorrectionLog[]>('/api/stock-corrections');
    },
    create(data: Omit<StockCorrectionLog, 'id' | 'timestamp'> & { id?: string; timestamp?: string }): Promise<StockCorrectionLog> {
      return apiRequest<StockCorrectionLog>('/api/stock-corrections', {
        method: 'POST',
        body: JSON.stringify(data)
      });
    }
  },

  auditLogs: {
    list(): Promise<SecurityAuditLog[]> {
      return apiRequest<SecurityAuditLog[]>('/api/audit-logs');
    },
    create(data: Omit<SecurityAuditLog, 'id' | 'timestamp'> & { id?: string; timestamp?: string }): Promise<SecurityAuditLog> {
      return apiRequest<SecurityAuditLog>('/api/audit-logs', {
        method: 'POST',
        body: JSON.stringify(data)
      });
    }
  },

  backups: {
    getOfflineSnapshots(): Promise<Array<{ id: string; employeeId: string; deviceId: string; snapshot: { queue?: any[] }; updatedAt: string }>> {
      return apiRequest('/api/backups/offline-snapshots');
    },
    uploadOfflineSnapshot(deviceId: string, snapshot: unknown): Promise<{ ok: boolean; storedAt: string }> {
      return apiRequest('/api/backups/offline-snapshot', {
        method: 'PUT',
        body: JSON.stringify({ deviceId, snapshot })
      });
    }
  },
  sync: {
    getPending(): Promise<SyncTask[]> {
      return apiRequest<SyncTask[]>('/api/sync/pending');
    },
    resolve(id: string, status: 'CONFLICT'): Promise<void> {
      return apiRequest<void>(`/api/sync/resolve/${id}`, {
        method: 'POST',
        body: JSON.stringify({ status })
      });
    },
    sessionSync(tasks: any[]): Promise<{ ok: boolean; tasksResults?: { taskId: string; status: 'RESOLVED' | 'CONFLICT' | 'PENDING'; duplicate?: boolean; error?: string }[]; customers: Customer[]; debtPayments: DebtPayment[] }> {
      return apiRequest<{ ok: boolean; tasksResults?: { taskId: string; status: 'RESOLVED' | 'CONFLICT' | 'PENDING'; duplicate?: boolean; error?: string }[]; customers: Customer[]; debtPayments: DebtPayment[] }>('/api/session/sync', {
        method: 'POST',
        body: JSON.stringify({ tasks })
      });
    }
  },

  async upload(file: File): Promise<{ url: string }> {
    const formData = new FormData();
    formData.append('file', file);
    return apiRequest<{ url: string }>('/api/upload', {
      method: 'POST',
      body: formData
    });
  },

  ai: {
    async createGeminiLiveToken(excludeModels: string[] = []): Promise<{ requestId?: string; token: string; model: string; diagnostics?: Array<{ stage?: string; model?: string }> }> {
      const controller = new AbortController();
      const timeout = window.setTimeout(() => controller.abort(), 15000);
      let response: Response;
      try {
        response = await fetch('/api/ai/cashier/live-token', {
          method: 'POST',
          headers: { ...(jwtToken ? { Authorization: `Bearer ${jwtToken}` } : {}), 'Content-Type': 'application/json' },
          body: JSON.stringify({ excludeModels }),
          cache: 'no-store',
          signal: controller.signal,
        });
      } catch (error: any) {
        if (error?.name === 'AbortError') throw new Error('Сервер не выдал доступ к Gemini за 15 секунд. Проверьте сервер и интернет.');
        throw error;
      } finally {
        window.clearTimeout(timeout);
      }
      if (response.status === 401) {
        apiTokenManager.setToken(null);
        window.dispatchEvent(new Event('api-unauthorized'));
      }
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        const details = Array.isArray(data?.diagnostics)
          ? data.diagnostics.map((item: any) => `${item.model || item.stage}: HTTP ${item.status || '-'} ${item.code || ''} ${item.message || ''}`.trim()).join(' || ')
          : '';
        const message = [data?.error || 'Не удалось подключить Gemini Live.', data?.requestId ? `requestId=${data.requestId}` : '', data?.stage ? `stage=${data.stage}` : '', details].filter(Boolean).join(' | ');
        throw new ApiError(message, response.status);
      }
      return response.json();
    },
    interpretCashierCommand(input: {
      transcript: string;
      clarificationContext?: { originalTranscript: string; candidates: Array<{ id: string; name: string }> };
      products: Array<Pick<Product, 'id' | 'name' | 'barcode' | 'sku' | 'unit' | 'saleUnit' | 'stock' | 'priceSell' | 'priceWholesale'>>;
      customers: Array<Pick<Customer, 'id' | 'name' | 'phone'>>;
      cart: Array<{ productId: string; name: string; quantity: number; unitPrice: number; lineTotal: number }>;
      totals: { subtotal: number; discount: number; total: number };
    }): Promise<{
      intent: 'execute_actions' | 'answer' | 'clarify' | 'not_found' | 'add_products' | 'select_customer' | 'set_payment_method' | 'clear_cart';
      message: string;
      candidates?: Array<{ id: string; name: string }>;
      actions?: Array<{ type: 'add_product' | 'set_quantity' | 'change_quantity' | 'remove_product' | 'select_customer' | 'set_payment_method' | 'clear_cart'; productId?: string; quantity?: number; customerId?: string; paymentMethod?: 'CASH' | 'CARD' | 'DEBT' }>;
      items: Array<{ productId: string; quantity: number }>;
      customerId: string | null;
      paymentMethod: 'CASH' | 'CARD' | 'DEBT' | null;
    }> {
      return apiRequest('/api/ai/cashier/interpret', {
        method: 'POST',
        body: JSON.stringify(input)
      });
    },
    barcode(code: string): Promise<any> {
      return apiRequest<any>(`/api/barcode?code=${encodeURIComponent(code)}`);
    },
    parseInvoice(fileName: string, mimeType: string, fileData: string, existingProducts: any[], existingCategories: string[] = []): Promise<{ items: any[]; supplierName?: string | null }> {
      return apiRequest<{ items: any[]; supplierName?: string | null }>('/api/parse-invoice', {
        method: 'POST',
        body: JSON.stringify({ fileName, mimeType, fileData, existingProducts, existingCategories })
      });
    },
    forecast(sales: SaleTransaction[], products: Product[], ownerChatId?: string, isAuto?: boolean): Promise<any> {
      return apiRequest<any>('/api/inventory/forecast', {
        method: 'POST',
        body: JSON.stringify({ sales, products, ownerChatId, isAuto })
      });
    }
  },

  telegram: {
    send(chatId: string, message: string, botType: 'client' | 'internal'): Promise<any> {
      return apiRequest<any>('/api/telegram/send', {
        method: 'POST',
        body: JSON.stringify({ chatId, message, botType })
      });
    }
  }
};
