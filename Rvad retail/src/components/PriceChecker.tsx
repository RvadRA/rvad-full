import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Barcode, Volume2, VolumeX, Search, ScanLine, PackageCheck } from 'lucide-react';
import { Product } from '../types';
import BarcodeScanner from './BarcodeScanner';

interface PriceCheckerProps {
  products: Product[];
}

export default function PriceChecker({ products }: PriceCheckerProps) {
  const [scannerOpen, setScannerOpen] = useState(false);
  const [barcodeInput, setBarcodeInput] = useState('');
  const [selectedProduct, setSelectedProduct] = useState<Product | null>(null);
  const [notFoundBarcode, setNotFoundBarcode] = useState('');
  const [voiceEnabled, setVoiceEnabled] = useState(true);
  const [voiceAvailable, setVoiceAvailable] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setVoiceAvailable(typeof window !== 'undefined' && 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window);
    return () => {
      if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    };
  }, []);

  const speakPrice = useCallback((product: Product) => {
    if (!voiceEnabled || !('speechSynthesis' in window) || !('SpeechSynthesisUtterance' in window)) return;
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(
      `${product.name}. Цена ${new Intl.NumberFormat('ru-RU').format(product.priceSell)} рублей.`
    );
    utterance.lang = 'ru-RU';
    utterance.rate = 0.95;
    window.speechSynthesis.speak(utterance);
  }, [voiceEnabled]);

  const lookupBarcode = useCallback((rawBarcode: string) => {
    const barcode = rawBarcode.trim();
    if (!barcode) return { success: false, message: 'Штрих-код не распознан' };
    const product = products.find(item => item.barcode?.trim() === barcode);
    if (!product) {
      setSelectedProduct(null);
      setNotFoundBarcode(barcode);
      if (voiceEnabled && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
        const utterance = new SpeechSynthesisUtterance('Товар не найден');
        utterance.lang = 'ru-RU';
        window.speechSynthesis.speak(utterance);
      }
      return { success: false, message: 'Товар не найден' };
    }
    setSelectedProduct(product);
    setNotFoundBarcode('');
    speakPrice(product);
    return { success: true, message: `${product.name} · ${new Intl.NumberFormat('ru-RU').format(product.priceSell)} ₽` };
  }, [products, speakPrice, voiceEnabled]);

  const submitManualBarcode = (event: React.FormEvent) => {
    event.preventDefault();
    lookupBarcode(barcodeInput);
    setBarcodeInput('');
    inputRef.current?.focus();
  };

  return (
    <section className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-blue-400 text-xs font-bold uppercase tracking-[0.18em]">
            <ScanLine className="w-4 h-4" /> Сервис для покупателей
          </div>
          <h2 className="text-2xl sm:text-3xl font-black text-white mt-1">Узнать цену</h2>
          <p className="text-sm text-slate-400 mt-1">Отсканируйте штрих-код — покажем и озвучим розничную цену.</p>
        </div>
        <button
          type="button"
          onClick={() => setVoiceEnabled(value => !value)}
          className="inline-flex items-center justify-center gap-2 rounded-xl border border-slate-700 bg-[#161920] px-4 py-2.5 text-sm font-bold text-slate-200 hover:border-blue-500"
          aria-pressed={voiceEnabled}
        >
          {voiceEnabled ? <Volume2 className="w-4 h-4 text-emerald-400" /> : <VolumeX className="w-4 h-4 text-slate-500" />}
          Озвучка {voiceEnabled ? 'включена' : 'выключена'}
        </button>
      </div>

      <div className="rounded-3xl border border-slate-800 bg-[#0A0C10] p-4 sm:p-6 space-y-4">
        <button
          type="button"
          onClick={() => setScannerOpen(true)}
          className="w-full min-h-40 rounded-2xl border-2 border-dashed border-blue-500/40 bg-blue-500/5 hover:bg-blue-500/10 hover:border-blue-400 transition flex flex-col items-center justify-center gap-3 text-center"
        >
          <span className="w-16 h-16 rounded-2xl bg-blue-500/15 text-blue-400 flex items-center justify-center">
            <Barcode className="w-9 h-9" />
          </span>
          <span className="text-lg font-black text-white">Открыть сканер</span>
          <span className="text-xs text-slate-400">Камера продолжит сканировать следующие товары</span>
        </button>

        <div className="flex items-center gap-3">
          <div className="h-px flex-1 bg-slate-800" />
          <span className="text-[10px] font-bold uppercase tracking-widest text-slate-500">или введите штрих-код</span>
          <div className="h-px flex-1 bg-slate-800" />
        </div>

        <form onSubmit={submitManualBarcode} className="flex gap-2">
          <input
            ref={inputRef}
            value={barcodeInput}
            onChange={event => setBarcodeInput(event.target.value)}
            inputMode="numeric"
            autoComplete="off"
            placeholder="Штрих-код товара"
            aria-label="Штрих-код товара"
            className="min-w-0 flex-1 rounded-xl border border-slate-700 bg-[#11151C] px-4 py-3 text-white outline-none focus:border-blue-500"
          />
          <button type="submit" disabled={!barcodeInput.trim()} className="rounded-xl bg-blue-600 px-4 text-white font-bold disabled:opacity-40">
            <Search className="w-5 h-5" />
          </button>
        </form>
      </div>

      <div aria-live="polite" className="min-h-56 rounded-3xl border border-slate-800 bg-[#11151C] p-5 sm:p-7 flex flex-col justify-center">
        {selectedProduct ? (
          <div className="text-center space-y-3">
            <div className="mx-auto w-12 h-12 rounded-2xl bg-emerald-500/10 text-emerald-400 flex items-center justify-center">
              <PackageCheck className="w-6 h-6" />
            </div>
            <p className="text-[10px] uppercase tracking-[0.2em] font-bold text-emerald-400">Товар найден</p>
            <h3 className="text-xl sm:text-2xl font-black text-white">{selectedProduct.name}</h3>
            <p className="text-xs text-slate-500">Штрих-код: {selectedProduct.barcode}</p>
            <div className="text-4xl sm:text-5xl font-black tracking-tight text-emerald-400">
              {new Intl.NumberFormat('ru-RU').format(selectedProduct.priceSell)} <span className="text-2xl">₽</span>
            </div>
            <p className="text-sm text-slate-400">Цена за {selectedProduct.saleUnit || selectedProduct.unit || 'шт.'}</p>
            <p className="text-xs text-slate-500">Информация останется на экране до следующего сканирования.</p>
          </div>
        ) : notFoundBarcode ? (
          <div className="text-center space-y-2">
            <p className="text-rose-400 font-black text-lg">Товар не найден</p>
            <p className="text-sm text-slate-400">Штрих-код: {notFoundBarcode}</p>
            <p className="text-xs text-slate-500">Проверьте код или обратитесь к сотруднику.</p>
          </div>
        ) : (
          <div className="text-center space-y-2">
            <Barcode className="w-10 h-10 mx-auto text-slate-600" />
            <p className="font-bold text-slate-300">Ожидаем сканирование</p>
            <p className="text-sm text-slate-500">Название и цена появятся здесь и останутся видимыми.</p>
          </div>
        )}
      </div>

      {scannerOpen && (
        <BarcodeScanner
          onScanSuccess={lookupBarcode}
          onClose={() => setScannerOpen(false)}
          placeholderText="Сканер цены — без добавления в чек"
        />
      )}
      {!voiceAvailable && <p className="text-xs text-amber-400">Озвучка не поддерживается этим браузером. Цена будет отображаться на экране.</p>}
    </section>
  );
}
