import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AudioLines, Bot, LoaderCircle, Mic, Minimize2, PhoneOff, WifiOff } from 'lucide-react';
import { api } from '../utils/api';

type VoicePhase = 'idle' | 'connecting' | 'listening' | 'thinking' | 'speaking' | 'error';
interface RealtimeCashierProps {
  open: boolean;
  cashierName: string;
  onClose: () => void;
  onCommand: (transcript: string) => Promise<string>;
  onConversationLog?: (speaker: 'user' | 'gemini', text: string) => void;
}
const phaseLabels: Record<VoicePhase, string> = {
  idle: 'Готов к разговору',
  connecting: 'Подключаю Gemini Live…',
  listening: 'Слушаю вас',
  thinking: 'Обрабатываю запрос',
  speaking: 'Говорю',
  error: 'Не удалось подключиться',
};
const SUPPORTED_LIVE_MODELS = new Set(['gemini-live-1', 'gemini-4-live']);
const INPUT_RATE = 16000;
const OUTPUT_RATE = 24000;
const CONNECTION_TIMEOUT_MS = 15000;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, Math.min(i + chunkSize, bytes.length)));
  }
  return btoa(binary);
}
function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
function resampleTo16k(input: Float32Array, sourceRate: number): Int16Array {
  if (sourceRate === INPUT_RATE) {
    const direct = new Int16Array(input.length);
    for (let i = 0; i < input.length; i++) direct[i] = Math.max(-1, Math.min(1, input[i])) * 32767;
    return direct;
  }
  const ratio = sourceRate / INPUT_RATE;
  const length = Math.floor(input.length / ratio);
  const output = new Int16Array(length);
  for (let i = 0; i < length; i++) {
    const position = i * ratio;
    const left = Math.floor(position);
    const right = Math.min(left + 1, input.length - 1);
    const fraction = position - left;
    const sample = input[left] * (1 - fraction) + input[right] * fraction;
    output[i] = Math.max(-1, Math.min(1, sample)) * 32767;
  }
  return output;
}

export default function RealtimeCashier({ open, cashierName, onClose, onCommand, onConversationLog }: RealtimeCashierProps) {
  const [phase, setPhase] = useState<VoicePhase>('idle');
  const [error, setError] = useState('');
  const [lastTranscript, setLastTranscript] = useState('');
  const [assistantText, setAssistantText] = useState('');
  const [diagnosticLogs, setDiagnosticLogs] = useState<string[]>([]);
  const addDiagnostic = (stage: string, detail = '') => {
    const line = `[${new Date().toLocaleTimeString()}] ${stage}${detail ? ` — ${detail}` : ''}`;
    console.info('[RetailOS Gemini Live]', line);
    setDiagnosticLogs(current => [...current, line].slice(-30));
  };
  const [minimized, setMinimized] = useState(false);
  const socketRef = useRef<WebSocket | null>(null);
  const microphoneRef = useRef<MediaStream | null>(null);
  const inputContextRef = useRef<AudioContext | null>(null);
  const outputContextRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const mutedGainRef = useRef<GainNode | null>(null);
  const nextPlaybackTimeRef = useRef(0);
  const onCommandRef = useRef(onCommand);
  const greetingSentRef = useRef(false);
  const commandInFlightRef = useRef(false);
  const inputTranscriptRef = useRef('');
  const outputTranscriptRef = useRef('');
  const toolCallReceivedRef = useRef(false);
  const sessionReadyRef = useRef(false);
  const mountedRef = useRef(true);
  const setupTimeoutRef = useRef<number | null>(null);

  useEffect(() => { onCommandRef.current = onCommand; }, [onCommand]);

  const clearSetupTimeout = () => {
    if (setupTimeoutRef.current !== null) {
      window.clearTimeout(setupTimeoutRef.current);
      setupTimeoutRef.current = null;
    }
  };

  const cleanup = () => {
    clearSetupTimeout();
    const socket = socketRef.current;
    socketRef.current = null;
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close(1000, 'Cashier ended session');
    processorRef.current?.disconnect();
    sourceRef.current?.disconnect();
    mutedGainRef.current?.disconnect();
    microphoneRef.current?.getTracks().forEach(track => track.stop());
    microphoneRef.current = null;
    inputContextRef.current?.close().catch(() => undefined);
    outputContextRef.current?.close().catch(() => undefined);
    inputContextRef.current = null;
    outputContextRef.current = null;
    processorRef.current = null;
    sourceRef.current = null;
    mutedGainRef.current = null;
    nextPlaybackTimeRef.current = 0;
    greetingSentRef.current = false;
    commandInFlightRef.current = false;
    inputTranscriptRef.current = '';
    toolCallReceivedRef.current = false;
    sessionReadyRef.current = false;
  };

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; cleanup(); };
  }, []);
  useEffect(() => {
    if (open) setMinimized(false);
    else {
      cleanup();
      setPhase('idle');
      setError('');
      setLastTranscript('');
      setAssistantText('');
      setMinimized(false);
    }
  }, [open]);

  const send = (payload: Record<string, unknown>) => {
    const socket = socketRef.current;
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(payload));
  };

  const playPcm = (base64: string) => {
    const context = outputContextRef.current;
    if (!context || context.state === 'closed') return;
    const bytes = base64ToBytes(base64);
    const samples = new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 2));
    if (!samples.length) return;
    const buffer = context.createBuffer(1, samples.length, OUTPUT_RATE);
    const channel = buffer.getChannelData(0);
    for (let i = 0; i < samples.length; i++) channel[i] = samples[i] / 32768;
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    const startAt = Math.max(context.currentTime + 0.02, nextPlaybackTimeRef.current);
    source.start(startAt);
    nextPlaybackTimeRef.current = startAt + buffer.duration;
    setPhase('speaking');
  };

  const failConnection = (message: string) => {
    addDiagnostic('CONNECTION_FAILED', message);
    cleanup();
    if (!mountedRef.current) return;
    setError(message);
    setPhase('error');
  };

  const handleMessage = async (message: any) => {
    if (message.setupComplete) {
      addDiagnostic('SETUP_COMPLETE', 'Gemini принял конфигурацию; сессия готова');
      clearSetupTimeout();
      sessionReadyRef.current = true;
      if (!greetingSentRef.current) {
        greetingSentRef.current = true;
        setPhase('speaking');
        send({
          clientContent: {
            turns: [{ role: 'user', parts: [{ text: 'Поздоровайся с кассиром по-русски. Представься AI-кассиром RetailOS и скажи, что слушаешь. Произнеси короткое приветствие.' }] }],
            turnComplete: true
          }
        });
      }
      return;
    }

    if (message.serverContent) {
      const content = message.serverContent;
      if (content.inputTranscription?.text) {
        inputTranscriptRef.current = (inputTranscriptRef.current + content.inputTranscription.text).slice(-1200);
        setLastTranscript((current) => (current + content.inputTranscription.text).slice(-300));
        setPhase('thinking');
      }
      if (content.outputTranscription?.text) {
        outputTranscriptRef.current = (outputTranscriptRef.current + content.outputTranscription.text).slice(-4000);
        setAssistantText((current) => (current + content.outputTranscription.text).slice(-4000));
        setPhase('speaking');
      }
      if (content.interrupted) {
        nextPlaybackTimeRef.current = outputContextRef.current?.currentTime || 0;
        setPhase('listening');
      }
      for (const part of content.modelTurn?.parts || []) {
        if (part.inlineData?.mimeType?.startsWith('audio/pcm') && part.inlineData.data) playPcm(part.inlineData.data);
        if (part.text) {
          setAssistantText((current) => (current + part.text).slice(-600));
        }
      }
      if (content.turnComplete) {
        const completedUserText = inputTranscriptRef.current.trim();
        const completedGeminiText = outputTranscriptRef.current.trim();
        if (completedUserText) onConversationLog?.('user', completedUserText);
        if (completedGeminiText) onConversationLog?.('gemini', completedGeminiText);
        outputTranscriptRef.current = '';
        const transcript = inputTranscriptRef.current.trim();
        if (transcript && !toolCallReceivedRef.current && !commandInFlightRef.current) {
          commandInFlightRef.current = true;
          inputTranscriptRef.current = '';
          addDiagnostic('POS_FALLBACK_DISPATCH', `Gemini не вызвал инструмент; передаю распознанную фразу в POS (${transcript.slice(0, 160)})`);
          setPhase('thinking');
          try {
            const result = await onCommandRef.current(transcript);
            addDiagnostic('POS_FALLBACK_RESULT', result.slice(0, 300));
            // Gemini did not call the tool itself. Feed the authoritative POS result
            // back into the same Live session and ask Gemini to speak it in its own voice.
            send({ clientContent: { turns: [{ role: 'user', parts: [{ text: `Результат POS для последнего запроса (это достоверные данные кассы):\\n${result}\\nОтветь кассиру кратко и естественно по-русски, озвучь именно этот результат своим голосом. Не добавляй фактов и не утверждай ничего сверх результата POS.` }] }], turnComplete: true } });
            setPhase('thinking');
          } catch (fallbackError: any) {
            const messageText = fallbackError?.message || 'Не удалось обработать команду в POS.';
            setAssistantText(messageText);
            addDiagnostic('POS_FALLBACK_ERROR', messageText.slice(0, 300));
          } finally {
            commandInFlightRef.current = false;
            inputTranscriptRef.current = '';
            toolCallReceivedRef.current = false;
            setPhase('listening');
          }
        } else {
          inputTranscriptRef.current = '';
          toolCallReceivedRef.current = false;
          setPhase('listening');
        }
      }
    }

    if (message.toolCall?.functionCalls?.length) {
      toolCallReceivedRef.current = true;
      for (const call of message.toolCall.functionCalls) {
        if (call.name !== 'cashier_command') continue;
        if (commandInFlightRef.current) continue;
        commandInFlightRef.current = true;
        setPhase('thinking');
        let result = 'Не удалось выполнить команду. Повторите, пожалуйста.';
        try {
          const transcript = typeof call.args?.transcript === 'string' ? call.args.transcript.trim() : '';
          if (transcript) {
            setLastTranscript(transcript.slice(0, 300));
            result = await onCommandRef.current(transcript);
          } else result = 'Не удалось разобрать команду. Уточните, пожалуйста.';
        } catch (toolError: any) {
          result = toolError?.message || result;
        } finally {
          commandInFlightRef.current = false;
        }
        // Only Gemini Live speaks. Return the POS result as a tool response and
        // let Gemini generate the audible confirmation in its configured voice.
        addDiagnostic('POS_TOOL_RESPONSE_SENT', result.slice(0, 300));
        send({ toolResponse: { functionResponses: [{ name: call.name, id: call.id, response: { result } }] } });
        setPhase('thinking');
      }
    }

    if (message.goAway) {
      failConnection('Gemini завершает текущую сессию. Запустите разговор снова.');
    }
    if (message.error) {
      addDiagnostic('SERVER_ERROR', JSON.stringify(message.error).slice(0, 1000));
      failConnection(message.error.message || JSON.stringify(message.error));
    }
  };

  const startConversation = async (excludeModels: string[] = [], automaticFallback = false) => {
    if ((!automaticFallback && phase === 'connecting') || socketRef.current) return;
    cleanup();
    setError('');
    setAssistantText('');
    setLastTranscript('');
    setPhase('connecting');
    setDiagnosticLogs([]);
    addDiagnostic('START', 'Запуск голосовой сессии');
    try {
      if (!navigator.mediaDevices?.getUserMedia || !window.WebSocket || !window.AudioContext) {
        throw new Error('Браузер не поддерживает потоковое аудио. Обновите Chrome.');
      }
      addDiagnostic('MIC_REQUESTED', 'Запрашиваю доступ к микрофону');
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true }
      });
      microphoneRef.current = stream;
      addDiagnostic('MIC_GRANTED', 'Доступ к микрофону получен');
      addDiagnostic('TOKEN_REQUEST', `Запрашиваю ephemeral token; исключены: ${excludeModels.join(', ') || 'нет'}`);
      const [credentials, inputContext, outputContext] = await Promise.all([
        api.ai.createGeminiLiveToken(excludeModels),
        Promise.resolve(new AudioContext()),
        Promise.resolve(new AudioContext({ sampleRate: OUTPUT_RATE }))
      ]);
      addDiagnostic('TOKEN_RECEIVED', `requestId=${credentials.requestId || 'unknown'}, model=${credentials.model}`);
      if (!SUPPORTED_LIVE_MODELS.has(credentials.model)) throw new Error('Сервер вернул неподдерживаемую модель Gemini Live.');
      inputContextRef.current = inputContext;
      outputContextRef.current = outputContext;
      await Promise.all([inputContext.resume(), outputContext.resume()]);

      const token = encodeURIComponent(credentials.token);
      // Google GenAI ephemeral AuthTokens are currently supported on the v1alpha constrained Live endpoint.
      const url = `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateContentConstrained?access_token=${token}`;
      addDiagnostic('WEBSOCKET_CONNECTING', `model=${credentials.model}, api=v1alpha`);
      const socket = new WebSocket(url);
      // Google Live may deliver JSON frames as text or binary data depending on the
      // browser/runtime. Normalize all supported WebSocket payload types before parsing.
      socket.binaryType = 'arraybuffer';
      socketRef.current = socket;
      socket.onopen = () => {
        if (socketRef.current !== socket) return;
        addDiagnostic('WEBSOCKET_OPEN', 'Соединение установлено; отправляю setup');
        socket.send(JSON.stringify({
          setup: {
            model: `models/${credentials.model}`,
            generationConfig: { responseModalities: ['AUDIO'] },
            inputAudioTranscription: {},
            outputAudioTranscription: {},
            realtimeInputConfig: { automaticActivityDetection: { disabled: false, silenceDurationMs: 1200, prefixPaddingMs: 40 }, activityHandling: 'NO_INTERRUPTION' },
            systemInstruction: {
              parts: [{ text: [
                'Ты — голосовой AI-кассир RetailOS. Всегда говори на русском языке, естественно, дружелюбно и коротко.',
                'Сразу после подключения поздоровайся первым: «Здравствуйте! Я AI-кассир RetailOS. Я вас слушаю. Назовите товар или задайте вопрос».',
                'Поддерживай непрерывный разговор. Не проси повторно нажимать микрофон после каждой фразы.',
                'Не вызывай cashier_command на обрывки, междометия, отдельные слова, паузы, слова-паразиты или незаконченные мысли. Дай кассиру договорить всю фразу; учитывай естественные паузы. Вызывай инструмент один раз только после завершённой мысли, если это вопрос о каталоге/чеке или команда. Приветствие, подтверждения вроде «да», «хорошо», «пожалуйста» без ясного действия не отправляй в POS — отвечай естественно или задай короткий уточняющий вопрос.',
                'Для завершённой содержательной фразы вызывай cashier_command с полной фразой: команды добавления/изменения товаров, вопросы о цене, остатках, количестве, составе и общей сумме текущего чека, предварительные расчёты, вопросы клиента и уточнения. Не отвечай на вопросы о каталоге или чеке самостоятельно — инструмент вернёт проверенные данные. Вопрос о цене/остатке/сумме не является командой добавления товара.',
                'После ответа cashier_command дождись toolResponse и САМ произнеси результат своим голосом Gemini Live. Повтори точное подтверждение POS: полное название выбранного товара и количество/единицу. Если POS попросил уточнение, задай этот вопрос и не добавляй товар. Не утверждай, что действие выполнено до результата инструмента. Не проводи оплату и не завершай продажу. Очистка корзины требует подтверждения. Никогда не используй голос браузера или отдельный TTS.',
                'Не выдумывай остатки, цены или данные каталога.'
              ].join(' ') }]
            },
            tools: [{
              functionDeclarations: [{
                name: 'cashier_command',
                description: 'Обязательно передавай сюда каждую содержательную фразу кассира: добавление, поиск и удаление товара; изменение количества; выбор клиента и оплаты; вопросы о реальном составе текущего чека, сумме, ценах, остатках и количестве. POS-обработчик проверяет PostgreSQL и текущую корзину. Не отвечай по памяти и не утверждай, что товар добавлен без результата POS.',
                parameters: {
                  type: 'OBJECT',
                  properties: { transcript: { type: 'STRING', description: 'Точная фраза пользователя' } },
                  required: ['transcript']
                }
              }]
            }]
          }
        }));
        clearSetupTimeout();
        setupTimeoutRef.current = window.setTimeout(() => {
          const failedModel = credentials.model;
          addDiagnostic('SETUP_TIMEOUT', `Нет setupComplete за ${CONNECTION_TIMEOUT_MS} мс; модель=${failedModel}. Соединение закрывается клиентским таймером.`);
          cleanup();
          const nextModels = [...excludeModels, failedModel];
          if (nextModels.length < SUPPORTED_LIVE_MODELS.size) {
            setAssistantText(`Модель ${failedModel} не подтвердила подключение. Переключаюсь на резервную модель…`);
            void startConversation(nextModels, true);
          } else {
            setError('Не удалось подключиться ни к одной доступной модели Gemini Live. Проверьте доступ Live API для GEMINI_API_KEY.');
            setPhase('error');
          }
        }, CONNECTION_TIMEOUT_MS);
      };
      socket.onmessage = async (event) => {
        try {
          let data: string;
          if (typeof event.data === 'string') {
            data = event.data;
          } else if (event.data instanceof ArrayBuffer) {
            data = new TextDecoder().decode(event.data);
          } else if (typeof Blob !== 'undefined' && event.data instanceof Blob) {
            data = await event.data.text();
          } else {
            addDiagnostic('SERVER_FRAME_UNSUPPORTED', `type=${Object.prototype.toString.call(event.data)}`);
            return;
          }
          if (!data.trim()) {
            addDiagnostic('SERVER_FRAME_EMPTY', 'Gemini прислал пустой WebSocket frame');
            return;
          }
          const parsed = JSON.parse(data);
          addDiagnostic('SERVER_MESSAGE', `keys=${Object.keys(parsed || {}).join(',')}; payload=${JSON.stringify(parsed).slice(0, 1200)}`);
          await handleMessage(parsed);
        } catch (messageError: any) {
          addDiagnostic('SERVER_MESSAGE_PARSE_ERROR', `${messageError?.name || 'Error'}: ${messageError?.message || String(messageError)}`);
          failConnection('Не удалось прочитать сообщение Gemini Live. Подробности есть в диагностике.');
        }
      };
      socket.onerror = () => {
        addDiagnostic('WEBSOCKET_ERROR', 'Браузер сообщил WebSocket error; подробности могут быть в сетевой вкладке браузера');
        if (mountedRef.current) failConnection('WebSocket error. Смотрите диагностику ниже и логи Render.');
      };
      socket.onclose = (event) => {
        addDiagnostic('WEBSOCKET_CLOSED', `code=${event.code}; reason=${event.reason || '(пусто)'}; clean=${event.wasClean}`);
        if (socketRef.current !== socket) return;
        socketRef.current = null;
        if (mountedRef.current) {
          failConnection(event.reason || `Соединение с Gemini Live закрыто (код ${event.code}). Проверьте настройки API.`);
        }
      };

      const microphoneSource = inputContext.createMediaStreamSource(stream);
      const processor = inputContext.createScriptProcessor(4096, 1, 1);
      const mutedGain = inputContext.createGain();
      mutedGain.gain.value = 0;
      sourceRef.current = microphoneSource;
      processorRef.current = processor;
      mutedGainRef.current = mutedGain;
      processor.onaudioprocess = (event) => {
        if (socket.readyState !== WebSocket.OPEN || !sessionReadyRef.current) return;
        const pcm = resampleTo16k(event.inputBuffer.getChannelData(0), inputContext.sampleRate);
        if (!pcm.length) return;
        send({ realtimeInput: { mediaChunks: [{ mimeType: 'audio/pcm;rate=16000', data: bytesToBase64(new Uint8Array(pcm.buffer)) }] } });
      };
      microphoneSource.connect(processor);
      processor.connect(mutedGain);
      mutedGain.connect(inputContext.destination);
    } catch (startError: any) {
      addDiagnostic('START_EXCEPTION', `${startError?.name || 'Error'}: ${startError?.message || String(startError)}`);
      cleanup();
      const message = startError?.name === 'NotAllowedError'
        ? 'Нет доступа к микрофону. Разрешите его в настройках браузера.'
        : startError?.name === 'NotFoundError'
          ? 'Микрофон не найден на устройстве.'
          : startError?.message || 'Не удалось запустить Gemini Live.';
      setError(message);
      setPhase('error');
    }
  };

  const stopConversation = () => {
    cleanup();
    setPhase('idle');
    setError('');
    onClose();
  };

  if (!open) return null;
  const active = phase === 'listening' || phase === 'thinking' || phase === 'speaking';
  const statusColor = phase === 'error' ? 'bg-rose-400' : active ? 'bg-emerald-400 animate-pulse' : 'bg-slate-500';

  if (minimized) {
    return createPortal(
      <div className="fixed bottom-4 right-4 z-[200] flex items-center gap-2 rounded-full border border-cyan-400/40 bg-[#10141d] p-2 text-white shadow-2xl shadow-cyan-950/50">
        <button type="button" onClick={() => setMinimized(false)} className="flex items-center gap-2 rounded-full pr-2 text-left" aria-label="Развернуть AI-кассира">
          <span className="relative flex h-12 w-12 items-center justify-center rounded-full bg-gradient-to-br from-cyan-400 to-blue-700 shadow-lg">
            {phase === 'connecting' || phase === 'thinking' ? <LoaderCircle className="h-6 w-6 animate-spin" /> : phase === 'speaking' ? <AudioLines className="h-6 w-6 animate-pulse" /> : phase === 'error' ? <WifiOff className="h-5 w-5" /> : <Mic className="h-6 w-6 animate-pulse" />}
            {active && <span className="absolute inset-0 rounded-full border-2 border-cyan-200/70 animate-ping" />}
          </span>
          <span className="max-w-[145px]">
            <span className="block text-xs font-bold">AI-кассир</span>
            <span className="block text-[10px] text-slate-300">{phaseLabels[phase]}</span>
          </span>
        </button>
        <button type="button" onClick={stopConversation} className="rounded-full bg-rose-600 p-2.5" aria-label="Завершить разговор" title="Завершить разговор"><PhoneOff className="h-4 w-4" /></button>
      </div>,
      document.body
    );
  }

  return createPortal(
    <div className="pointer-events-none fixed inset-x-0 bottom-3 z-[200] flex justify-end px-3 sm:bottom-4 sm:right-4 sm:left-auto sm:px-0" role="dialog" aria-modal="false" aria-label="Голосовой AI-кассир">
      <div className="pointer-events-auto relative flex max-h-[82vh] w-full max-w-md flex-col items-center overflow-y-auto rounded-[2rem] border border-cyan-500/30 bg-[#10141df5] px-5 py-5 text-center text-slate-100 shadow-2xl shadow-black/50 backdrop-blur-xl">
        <div className="mb-1 flex w-full items-center justify-between">
          <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-[0.16em] text-cyan-300"><Bot className="h-4 w-4" /> RetailOS Gemini Cashier</div>
          <button type="button" onClick={() => setMinimized(true)} className="rounded-full border border-slate-700 p-2 text-slate-300 hover:bg-slate-800" aria-label="Свернуть AI-кассира"><Minimize2 className="h-4 w-4" /></button>
        </div>
        <p className="mb-4 text-xs text-slate-500">Кассир: {cashierName}</p>
        <div className={`relative mb-4 flex h-36 w-36 shrink-0 items-center justify-center rounded-full transition-all duration-500 ${active ? 'bg-cyan-500/10' : 'bg-slate-800/60'}`}>
          {active && <span className="absolute inset-0 animate-ping rounded-full border border-cyan-400/30" />}
          <div className={`absolute h-32 w-32 rounded-full blur-2xl ${phase === 'speaking' ? 'bg-violet-500/30' : 'bg-cyan-500/30'}`} />
          <div className="relative flex h-28 w-28 items-center justify-center rounded-full border border-cyan-300/50 bg-gradient-to-br from-cyan-500 to-blue-700 shadow-[0_0_45px_rgba(34,211,238,0.18)]">
            {phase === 'connecting' || phase === 'thinking' ? <LoaderCircle className="h-12 w-12 animate-spin text-white" /> : phase === 'speaking' ? <AudioLines className="h-12 w-12 animate-pulse text-white" /> : phase === 'listening' ? <Mic className="h-12 w-12 animate-pulse text-white" /> : phase === 'error' ? <WifiOff className="h-10 w-10 text-rose-300" /> : <Bot className="h-12 w-12 text-white" />}
          </div>
        </div>
        <div className="mb-2 flex items-center gap-2 text-sm font-semibold"><span className={`h-2 w-2 rounded-full ${statusColor}`} />{phaseLabels[phase]}</div>
        <p className="mb-4 min-h-5 text-xs text-slate-400" aria-live="polite">{error || (phase === 'idle' ? 'Нажмите кнопку, чтобы начать разговор.' : 'Говорите естественно — Gemini остаётся на связи.')}</p>
        {lastTranscript && <div className="mb-3 w-full rounded-xl border border-slate-700/70 bg-slate-900/70 p-3 text-left"><div className="mb-1 text-[10px] font-bold uppercase tracking-wider text-slate-500">Вы сказали</div><div className="max-h-40 overflow-y-auto overscroll-contain pr-1"><p className="whitespace-pre-wrap break-words text-xs text-slate-200">{lastTranscript}</p></div></div>}
        {diagnosticLogs.length > 0 && <div className="mb-3 w-full rounded-xl border border-amber-500/30 bg-slate-950/90 p-3 text-left"><div className="mb-2 text-[10px] font-bold uppercase tracking-wider text-amber-300">Диагностика подключения</div><div className="max-h-48 overflow-y-auto overscroll-contain space-y-1 font-mono text-[10px] leading-relaxed text-slate-300">{diagnosticLogs.map((line, index) => <div key={index} className="break-words">{line}</div>)}</div></div>}
        {assistantText && <div className="mb-4 w-full rounded-xl border border-cyan-500/20 bg-cyan-950/20 p-3 text-left"><div className="mb-1 text-[10px] font-bold uppercase tracking-wider text-cyan-400">Gemini</div><div className="max-h-56 overflow-y-auto overscroll-contain pr-1"><p className="whitespace-pre-wrap break-words text-xs text-slate-200">{assistantText}</p></div></div>}
        <div className="flex w-full gap-3">
          {phase === 'idle' || phase === 'error'
            ? <button type="button" onClick={() => void startConversation()} className="flex flex-1 items-center justify-center gap-2 rounded-2xl bg-cyan-600 px-5 py-3.5 text-sm font-bold text-white shadow-lg transition hover:bg-cyan-500"><Mic className="h-4 w-4" />{phase === 'error' ? 'Повторить подключение' : 'Начать разговор'}</button>
            : <button type="button" onClick={stopConversation} className="flex flex-1 items-center justify-center gap-2 rounded-2xl bg-rose-600 px-5 py-3.5 text-sm font-bold text-white transition hover:bg-rose-500"><PhoneOff className="h-4 w-4" />Завершить разговор</button>}
        </div>
        <p className="mt-4 text-[10px] leading-relaxed text-slate-600">Голосовой поток использует Gemini Live API и требует интернет-соединения. Сверните окно, чтобы продолжить работу с кассой.</p>
      </div>
    </div>,
    document.body
  );
}
