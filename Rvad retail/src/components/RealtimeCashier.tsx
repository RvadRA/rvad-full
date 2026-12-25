import React, { useEffect, useRef, useState } from 'react';
import { AudioLines, Bot, LoaderCircle, Mic, PhoneOff, Volume2, WifiOff } from 'lucide-react';
import { api } from '../utils/api';

type VoicePhase = 'idle' | 'connecting' | 'listening' | 'thinking' | 'speaking' | 'error';
interface RealtimeCashierProps {
  open: boolean;
  cashierName: string;
  onClose: () => void;
  onCommand: (transcript: string) => Promise<string>;
}
const phaseLabels: Record<VoicePhase, string> = {
  idle: 'Готов к разговору',
  connecting: 'Подключаю Gemini Live…',
  listening: 'Слушаю вас',
  thinking: 'Обрабатываю запрос',
  speaking: 'Говорю',
  error: 'Не удалось подключиться',
};
const MODEL = 'gemini-3.8-live';
const INPUT_RATE = 16000;
const OUTPUT_RATE = 24000;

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

export default function RealtimeCashier({ open, cashierName, onClose, onCommand }: RealtimeCashierProps) {
  const [phase, setPhase] = useState<VoicePhase>('idle');
  const [error, setError] = useState('');
  const [lastTranscript, setLastTranscript] = useState('');
  const [assistantText, setAssistantText] = useState('');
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
  const mountedRef = useRef(true);

  useEffect(() => { onCommandRef.current = onCommand; }, [onCommand]);

  const cleanup = () => {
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
  };

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; cleanup(); };
  }, []);
  useEffect(() => {
    if (!open) {
      cleanup();
      setPhase('idle');
      setError('');
      setLastTranscript('');
      setAssistantText('');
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

  const handleMessage = async (message: any) => {
    if (message.setupComplete) {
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
        setLastTranscript((current) => (current + content.inputTranscription.text).slice(-300));
        setPhase('thinking');
      }
      if (content.outputTranscription?.text) {
        setAssistantText((current) => (current + content.outputTranscription.text).slice(-600));
        setPhase('speaking');
      }
      if (content.interrupted) {
        nextPlaybackTimeRef.current = outputContextRef.current?.currentTime || 0;
        setPhase('listening');
      }
      for (const part of content.modelTurn?.parts || []) {
        if (part.inlineData?.mimeType?.startsWith('audio/pcm') && part.inlineData.data) playPcm(part.inlineData.data);
        if (part.text) setAssistantText((current) => (current + part.text).slice(-600));
      }
      if (content.turnComplete) setPhase('listening');
    }

    if (message.toolCall?.functionCalls?.length) {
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
        send({
          toolResponse: {
            functionResponses: [{
              name: call.name,
              id: call.id,
              response: { result }
            }]
          }
        });
      }
    }

    if (message.goAway) {
      setError('Gemini завершает текущую сессию. Запустите разговор снова.');
      setPhase('error');
      cleanup();
    }
    if (message.error) {
      setError(message.error.message || 'Ошибка Gemini Live API.');
      setPhase('error');
      cleanup();
    }
  };

  const startConversation = async () => {
    if (phase === 'connecting' || socketRef.current) return;
    setError('');
    setAssistantText('');
    setLastTranscript('');
    setPhase('connecting');
    try {
      if (!navigator.mediaDevices?.getUserMedia || !window.WebSocket || !window.AudioContext) {
        throw new Error('Браузер не поддерживает потоковое аудио. Обновите Chrome.');
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true }
      });
      microphoneRef.current = stream;
      const [credentials, inputContext, outputContext] = await Promise.all([
        api.ai.createGeminiLiveToken(),
        Promise.resolve(new AudioContext()),
        Promise.resolve(new AudioContext({ sampleRate: OUTPUT_RATE }))
      ]);
      if (credentials.model !== MODEL) throw new Error('Сервер вернул неподдерживаемую модель Gemini Live.');
      inputContextRef.current = inputContext;
      outputContextRef.current = outputContext;
      await Promise.all([inputContext.resume(), outputContext.resume()]);

      const token = encodeURIComponent(credentials.token);
      const url = `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained?access_token=${token}`;
      const socket = new WebSocket(url);
      socketRef.current = socket;
      socket.onopen = () => {
        socket.send(JSON.stringify({
          setup: {
            model: `models/${MODEL}`,
            generationConfig: { responseModalities: ['AUDIO'], speechConfig: { languageCode: 'ru-RU' } },
            inputAudioTranscription: {},
            outputAudioTranscription: {},
            realtimeInputConfig: { automaticActivityDetection: { disabled: false } },
            systemInstruction: {
              parts: [{ text: [
                'Ты — голосовой AI-кассир RetailOS. Всегда говори на русском языке, естественно, дружелюбно и коротко.',
                'Сразу после подключения поздоровайся первым: «Здравствуйте! Я AI-кассир RetailOS. Я вас слушаю. Назовите товар или задайте вопрос».',
                'Поддерживай непрерывный разговор. Не проси повторно нажимать микрофон после каждой фразы.',
                'Для действий с корзиной, товарами, покупателем или способом оплаты вызывай cashier_command с точной фразой пользователя.',
                'Не утверждай, что действие выполнено, пока инструмент не вернул результат. Не проводи оплату и не завершай продажу. Очистка корзины требует подтверждения.',
                'Не выдумывай остатки, цены или данные каталога.'
              ].join(' ') }]
            },
            tools: [{
              functionDeclarations: [{
                name: 'cashier_command',
                description: 'Передать фразу кассира существующему проверенному POS-обработчику. Вызывай для команд изменения корзины, выбора покупателя или способа оплаты.',
                parameters: {
                  type: 'OBJECT',
                  properties: { transcript: { type: 'STRING', description: 'Точная фраза пользователя' } },
                  required: ['transcript']
                }
              }]
            }]
          }
        }));
      };
      socket.onmessage = (event) => {
        try {
          const data = typeof event.data === 'string' ? event.data : '';
          if (data) void handleMessage(JSON.parse(data));
        } catch {
          setError('Получено некорректное сообщение от Gemini Live.');
          setPhase('error');
        }
      };
      socket.onerror = () => {
        if (mountedRef.current) {
          setError('Не удалось установить соединение с Gemini Live. Проверьте сеть и доступ API.');
          setPhase('error');
        }
      };
      socket.onclose = (event) => {
        if (socketRef.current === socket) socketRef.current = null;
        if (mountedRef.current && phase !== 'idle' && event.code !== 1000) {
          setError('Соединение с Gemini Live закрыто. Запустите разговор снова.');
          setPhase('error');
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
        if (socket.readyState !== WebSocket.OPEN) return;
        const pcm = resampleTo16k(event.inputBuffer.getChannelData(0), inputContext.sampleRate);
        if (!pcm.length) return;
        const bytes = new Uint8Array(pcm.buffer);
        send({ realtimeInput: { mediaChunks: [{ mimeType: 'audio/pcm;rate=16000', data: bytesToBase64(bytes) }] } });
      };
      microphoneSource.connect(processor);
      processor.connect(mutedGain);
      mutedGain.connect(inputContext.destination);
    } catch (startError: any) {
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
  return (
    <div className="fixed inset-0 z-[160] flex items-center justify-center bg-black/80 p-4 backdrop-blur-md" role="dialog" aria-modal="true" aria-label="Голосовой AI-кассир">
      <div className="relative flex w-full max-w-md flex-col items-center overflow-hidden rounded-[2rem] border border-cyan-500/20 bg-[#10141d] px-6 py-8 text-center text-slate-100 shadow-2xl">
        <div className="mb-2 flex items-center gap-2 text-xs font-bold uppercase tracking-[0.2em] text-cyan-300"><Bot className="h-4 w-4" /> RetailOS Gemini Cashier</div>
        <p className="mb-8 text-xs text-slate-500">Кассир: {cashierName}</p>
        <div className={`relative mb-7 flex h-44 w-44 items-center justify-center rounded-full transition-all duration-500 ${active ? 'bg-cyan-500/10' : 'bg-slate-800/60'}`}>
          {active && <span className="absolute inset-0 animate-ping rounded-full border border-cyan-400/30" />}
          <div className={`absolute h-36 w-36 rounded-full blur-2xl ${phase === 'speaking' ? 'bg-violet-500/30' : 'bg-cyan-500/30'}`} />
          <div className={`relative flex h-28 w-28 items-center justify-center rounded-full border bg-gradient-to-br from-cyan-500 to-blue-700 shadow-[0_0_45px_rgba(34,211,238,0.18)] ${active ? 'border-cyan-300/50' : 'border-slate-600'}`}>
            {phase === 'connecting' || phase === 'thinking'
              ? <LoaderCircle className="h-12 w-12 animate-spin text-white" />
              : phase === 'speaking'
                ? <AudioLines className="h-12 w-12 animate-pulse text-white" />
                : phase === 'listening'
                  ? <Mic className="h-12 w-12 animate-pulse text-white" />
                  : phase === 'error'
                    ? <WifiOff className="h-10 w-10 text-rose-300" />
                    : <Bot className="h-12 w-12 text-white" />}
          </div>
        </div>
        <div className="mb-2 flex items-center gap-2 text-sm font-semibold"><span className={`h-2 w-2 rounded-full ${phase === 'error' ? 'bg-rose-400' : active ? 'bg-emerald-400 animate-pulse' : 'bg-slate-500'}`} />{phaseLabels[phase]}</div>
        <p className="mb-5 min-h-5 text-xs text-slate-400" aria-live="polite">{error || (phase === 'idle' ? 'Нажмите кнопку, чтобы начать разговор.' : 'Говорите естественно — Gemini остаётся на связи.')}</p>
        {lastTranscript && <div className="mb-3 w-full rounded-xl border border-slate-700/70 bg-slate-900/70 p-3 text-left"><div className="mb-1 text-[10px] font-bold uppercase tracking-wider text-slate-500">Вы сказали</div><p className="text-xs text-slate-200">{lastTranscript}</p></div>}
        {assistantText && <div className="mb-5 w-full rounded-xl border border-cyan-500/20 bg-cyan-950/20 p-3 text-left"><div className="mb-1 text-[10px] font-bold uppercase tracking-wider text-cyan-400">Gemini</div><p className="text-xs text-slate-200">{assistantText}</p></div>}
        <div className="flex w-full gap-3">
          {phase === 'idle' || phase === 'error'
            ? <button type="button" onClick={() => void startConversation()} className="flex flex-1 items-center justify-center gap-2 rounded-2xl bg-cyan-600 px-5 py-3.5 text-sm font-bold text-white shadow-lg transition hover:bg-cyan-500"><Mic className="h-4 w-4" />{phase === 'error' ? 'Повторить подключение' : 'Начать разговор'}</button>
            : <button type="button" onClick={stopConversation} className="flex flex-1 items-center justify-center gap-2 rounded-2xl bg-rose-600 px-5 py-3.5 text-sm font-bold text-white transition hover:bg-rose-500"><PhoneOff className="h-4 w-4" />Завершить разговор</button>}
          {(phase === 'idle' || phase === 'error') && <button type="button" onClick={() => { cleanup(); onClose(); }} className="rounded-2xl border border-slate-700 px-4 py-3 text-sm font-semibold text-slate-300 hover:bg-slate-800">Закрыть</button>}
        </div>
        <p className="mt-5 text-[10px] leading-relaxed text-slate-600">Голосовой поток использует Gemini Live API и требует интернет-соединения.</p>
      </div>
    </div>
  );
}
