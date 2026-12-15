import React, { FormEvent, useState } from 'react';
import { ShieldCheck, Loader2, AlertTriangle } from 'lucide-react';
import { api } from '../utils/api';
import { Employee } from '../types';

type SetupStatus = { setupRequired: boolean; setupConfigured: boolean };
type SetupResult = { token: string; employee: Employee };

interface OwnerSetupProps {
  setupConfigured: boolean;
  onComplete: (result: SetupResult) => void;
}

export default function OwnerSetup({ setupConfigured, onComplete }: OwnerSetupProps) {
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [pin, setPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [setupSecret, setSetupSecret] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError('');

    if (pin !== confirmPin) {
      setError('ПИН-коды не совпадают.');
      return;
    }
    if (!/^\\d{4}$/.test(pin)) {
      setError('ПИН-код должен состоять ровно из 4 цифр.');
      return;
    }
    if (setupSecret.length < 32) {
      setError('Ключ настройки должен содержать не менее 32 символов.');
      return;
    }

    setSubmitting(true);
    try {
      const result = await api.auth.setupOwner({ name, phone, pin, setupSecret });
      onComplete(result);
    } catch (requestError: any) {
      setError(requestError.message || 'Не удалось создать владельца.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#0F1115] text-slate-200 flex items-center justify-center px-4 py-10">
      <div className="relative w-full max-w-md overflow-hidden rounded-3xl border border-slate-800 bg-[#161920] p-7 shadow-2xl">
        <div className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-blue-500 to-sky-400" />
        <div className="mb-7 text-center">
          <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-2xl border border-sky-500/20 bg-sky-500/10">
            <ShieldCheck className="h-8 w-8 text-sky-400" />
          </div>
          <h1 className="text-2xl font-black text-white">RVAD RetailOS</h1>
          <p className="mt-2 text-sm text-slate-400">Первоначальная настройка владельца</p>
        </div>

        {!setupConfigured ? (
          <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-200">
            <AlertTriangle className="mb-2 h-5 w-5" />
            <p className="font-bold">Настройка ещё не защищена</p>
            <p className="mt-2 text-amber-100/80">
              Добавьте OWNER_SETUP_SECRET в Environment вашего сервиса Render. Значение должно содержать не менее 32 случайных символов. Затем перезапустите сервис и обновите эту страницу.
            </p>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label className="mb-1.5 block text-xs font-bold uppercase tracking-wide text-slate-400">Имя владельца</label>
              <input value={name} onChange={e => setName(e.target.value)} required minLength={2} maxLength={100}
                autoComplete="name" className="w-full rounded-xl border border-slate-700 bg-[#0F1115] px-4 py-3 text-white outline-none focus:border-sky-500" placeholder="Ваше имя" />
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-bold uppercase tracking-wide text-slate-400">Телефон</label>
              <input value={phone} onChange={e => setPhone(e.target.value)} required minLength={5} maxLength={30}
                autoComplete="tel" className="w-full rounded-xl border border-slate-700 bg-[#0F1115] px-4 py-3 text-white outline-none focus:border-sky-500" placeholder="+7..." />
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-bold uppercase tracking-wide text-slate-400">ПИН-код (4 цифры)</label>
              <input value={pin} onChange={e => setPin(e.target.value.replace(/\\D/g, '').slice(0, 4))} required
                inputMode="numeric" type="password" autoComplete="new-password" maxLength={4}
                className="w-full rounded-xl border border-slate-700 bg-[#0F1115] px-4 py-3 text-white outline-none focus:border-sky-500" placeholder="••••" />
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-bold uppercase tracking-wide text-slate-400">Повторите ПИН-код</label>
              <input value={confirmPin} onChange={e => setConfirmPin(e.target.value.replace(/\\D/g, '').slice(0, 4))} required
                inputMode="numeric" type="password" autoComplete="new-password" maxLength={4}
                className="w-full rounded-xl border border-slate-700 bg-[#0F1115] px-4 py-3 text-white outline-none focus:border-sky-500" placeholder="••••" />
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-bold uppercase tracking-wide text-slate-400">Ключ первоначальной настройки</label>
              <input value={setupSecret} onChange={e => setSetupSecret(e.target.value)} required
                type="password" autoComplete="off" className="w-full rounded-xl border border-slate-700 bg-[#0F1115] px-4 py-3 text-white outline-none focus:border-sky-500" placeholder="Вставьте OWNER_SETUP_SECRET из Render" />
            </div>
            {error && <p role="alert" className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-rose-300">{error}</p>}
            <button type="submit" disabled={submitting}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-sky-600 px-4 py-3 font-bold text-white transition hover:bg-sky-500 disabled:cursor-not-allowed disabled:opacity-60">
              {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
              {submitting ? 'Создаём владельца...' : 'Создать аккаунт владельца'}
            </button>
            <p className="text-center text-xs leading-relaxed text-slate-500">
              Эта регистрация доступна только один раз. После создания владельца форма будет автоматически отключена.
            </p>
          </form>
        )}
      </div>
    </div>
  );
}
