import React, { useEffect, useRef, useState } from 'react';
import { AudioLines, Bot, LoaderCircle, Mic, MicOff, PhoneOff, Volume2, Wifi, WifiOff } from 'lucide-react';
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
  connecting: 'Подключаю голосовой режим…',
  listening: 'Слушаю вас',
  thinking: 'Обрабатываю запрос',
  speaking: 'Говорю',
  error: 'Не удалось подключиться',
};

export default function RealtimeCashier({ open, cashierName, onClose, onCommand }: RealtimeCashierProps) {
  const [phase, setPhase] = useState<VoicePhase>('idle');
  const [error, setError] = useState('');
  const [lastTranscript, setLastTranscript] = useState('');
  const [assistantText, setAssistantText] = useState('');
  const peerRef = useRef<RTCPeerConnection | null>(null);
  const microphoneRef = useRef<MediaStream | null>(null);
  const channelRef = useRef<RTCDataChannel | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const mountedRef = useRef(true);
  const startedGreetingRef = useRef(false);
  const commandInFlightRef = useRef(false);
  const onCommandRef = useRef(onCommand);

  useEffect(() => { onCommandRef.current = onCommand; }, [onCommand]);

  const cleanup = () => {
    const channel = channelRef.current;
    channelRef.current = null;
    if (channel && channel.readyState !== 'closed') channel.close();
    const peer = peerRef.current;
    peerRef.current = null;
    if (peer) peer.close();
    microphoneRef.current?.getTracks().forEach(track => track.stop());
    microphoneRef.current = null;
    if (audioRef.current) audioRef.current.srcObject = null;
    commandInFlightRef.current = false;
    startedGreetingRef.current = false;
  };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cleanup();
    };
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

  const sendEvent = (event: Record<string, unknown>) => {
    const channel = channelRef.current;
    if (channel?.readyState === 'open') channel.send(JSON.stringify(event));
  };

  const handleRealtimeEvent = async (event: any) => {
    switch (event.type) {
      case 'session.created':
      case 'session.updated':
        if (!startedGreetingRef.current) {
          startedGreetingRef.current = true;
          setPhase('speaking');
          sendEvent({
            type: 'response.create',
            response: {
              instructions: 'Поздоровайся с кассиром по-русски, представься AI-кассиром RetailOS и скажи, что слушаешь. Одно короткое приветствие.'
            }
          });
        }
        break;
      case 'input_audio_buffer.speech_started':
        setPhase('listening');
        break;
      case 'input_audio_buffer.speech_stopped':
        setPhase('thinking');
        break;
      case 'conversation.item.input_audio_transcription.completed':
        if (event.transcript) {
          setLastTranscript(String(event.transcript).slice(0, 300));
          setPhase('thinking');
        }
        break;
      case 'response.created':
        setPhase('thinking');
        break;
      case 'response.output_audio.started':
      case 'response.output_audio.delta':
        setPhase('speaking');
        break;
      case 'response.output_audio_transcript.delta':
        setAssistantText((current) => (current + String(event.delta || '')).slice(-600));
        setPhase('speaking');
        break;
      case 'response.output_audio_transcript.done':
        if (event.transcript) setAssistantText(String(event.transcript).slice(-600));
        break;
      case 'response.function_call_arguments.done': {
        if (event.name !== 'cashier_command' || commandInFlightRef.current) break;
        commandInFlightRef.current = true;
        setPhase('thinking');
        let output: string;
        try {
          const args = JSON.parse(String(event.arguments || '{}'));
          const transcript = typeof args.transcript === 'string' ? args.transcript.trim() : '';
          if (!transcript) throw new Error('Не удалось распознать команду.');
          setLastTranscript(transcript.slice(0, 300));
          output = await onCommandRef.current(transcript);
        } catch (commandError: any) {
          output = commandError?.message || 'Не удалось выполнить команду. Повторите, пожалуйста.';
        } finally {
          commandInFlightRef.current = false;
        }
        sendEvent({
          type: 'conversation.item.create',
          item: {
            type: 'function_call_output',
            call_id: String(event.call_id || ''),
            output: JSON.stringify({ result: output })
          }
        });
        sendEvent({ type: 'response.create' });
        break;
      }
      case 'error':
        setError(event.error?.message || 'Ошибка голосового соединения.');
        setPhase('error');
        break;
      case 'session.closed':
        cleanup();
        setPhase('idle');
        break;
      case 'response.done':
        setPhase('listening');
        break;
      default:
        break;
    }
  };

  const startConversation = async () => {
    if (phase === 'connecting' || peerRef.current) return;
    setError('');
    setAssistantText('');
    setLastTranscript('');
    setPhase('connecting');
    try {
      if (!navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection) {
        throw new Error('Этот браузер не поддерживает голосовое соединение. Обновите Chrome.');
      }
      const microphone = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
      });
      microphoneRef.current = microphone;
      const peer = new RTCPeerConnection();
      peerRef.current = peer;
      const remoteAudio = audioRef.current;
      if (!remoteAudio) throw new Error('Аудиовыход не готов.');
      remoteAudio.autoplay = true;
      peer.ontrack = (event) => {
        remoteAudio.srcObject = event.streams[0] || new MediaStream([event.track]);
        void remoteAudio.play().catch(() => {
          setError('Браузер заблокировал звук. Нажмите «Продолжить разговор» ещё раз.');
        });
      };
      microphone.getAudioTracks().forEach(track => peer.addTrack(track, microphone));
      const channel = peer.createDataChannel('oai-events');
      channelRef.current = channel;
      channel.onmessage = ({ data }) => {
        try { void handleRealtimeEvent(JSON.parse(String(data))); }
        catch { /* Ignore malformed provider events; media can continue. */ }
      };
      channel.onopen = () => setPhase('listening');
      channel.onclose = () => {
        if (peerRef.current === peer && phase !== 'idle') {
          setError('Голосовое соединение закрыто.');
          setPhase('error');
        }
      };
      peer.onconnectionstatechange = () => {
        if (peer.connectionState === 'failed' || peer.connectionState === 'disconnected') {
          setError('Потеряно соединение. Проверьте интернет и запустите разговор снова.');
          setPhase('error');
          cleanup();
        }
      };

      const offer = await peer.createOffer();
      await peer.setLocalDescription(offer);
      if (peer.iceGatheringState !== 'complete') {
        await new Promise<void>((resolve, reject) => {
          const timeout = window.setTimeout(() => {
            peer.removeEventListener('icegatheringstatechange', onIce);
            reject(new Error('Не удалось подготовить сетевое соединение за 12 секунд.'));
          }, 12000);
          const onIce = () => {
            if (peer.iceGatheringState !== 'complete') return;
            window.clearTimeout(timeout);
            peer.removeEventListener('icegatheringstatechange', onIce);
            resolve();
          };
          peer.addEventListener('icegatheringstatechange', onIce);
          onIce();
        });
      }
      const sdp = peer.localDescription?.sdp;
      if (!sdp) throw new Error('Браузер не создал SDP-предложение.');
      const answerSdp = await api.ai.createRealtimeCashierSession(sdp);
      await peer.setRemoteDescription({ type: 'answer', sdp: answerSdp });
    } catch (startError: any) {
      cleanup();
      const message = startError?.name === 'NotAllowedError'
        ? 'Нет доступа к микрофону. Разрешите его в настройках браузера.'
        : startError?.name === 'NotFoundError'
          ? 'Микрофон не найден на устройстве.'
          : startError?.message || 'Не удалось запустить голосовой режим.';
      setError(message);
      setPhase('error');
    }
  };

  const stopConversation = () => {
    sendEvent({ type: 'response.cancel' });
    cleanup();
    setPhase('idle');
    setError('');
    onClose();
  };

  if (!open) return null;

  const active = phase === 'listening' || phase === 'thinking' || phase === 'speaking';
  const statusIcon = phase === 'connecting' || phase === 'thinking'
    ? <LoaderCircle className="h-4 w-4 animate-spin" />
    : phase === 'error'
      ? <WifiOff className="h-4 w-4" />
      : phase === 'listening'
        ? <Mic className="h-4 w-4" />
        : phase === 'speaking'
          ? <Volume2 className="h-4 w-4" />
          : <Wifi className="h-4 w-4" />;

  return (
    <div className="fixed inset-0 z-[160] flex items-center justify-center bg-black/80 p-4 backdrop-blur-md" role="dialog" aria-modal="true" aria-label="Голосовой AI-кассир">
      <div className="relative flex w-full max-w-md flex-col items-center overflow-hidden rounded-[2rem] border border-cyan-500/20 bg-[#10141d] px-6 py-8 text-center text-slate-100 shadow-2xl">
        <audio ref={audioRef} autoPlay playsInline className="hidden" />
        <div className="mb-2 flex items-center gap-2 text-xs font-bold uppercase tracking-[0.2em] text-cyan-300">
          <Bot className="h-4 w-4" /> RetailOS AI Cashier
        </div>
        <p className="mb-8 text-xs text-slate-500">Кассир: {cashierName}</p>

        <div className={`relative mb-7 flex h-44 w-44 items-center justify-center rounded-full transition-all duration-500 ${active ? 'bg-cyan-500/10' : 'bg-slate-800/60'}`}>
          {active && <span className="absolute inset-0 animate-ping rounded-full border border-cyan-400/30" />}
          <div className={`absolute h-36 w-36 rounded-full blur-2xl transition-colors ${phase === 'speaking' ? 'bg-violet-500/30' : phase === 'listening' ? 'bg-cyan-500/30' : 'bg-blue-500/20'}`} />
          <div className={`relative flex h-28 w-28 items-center justify-center rounded-full border shadow-[0_0_45px_rgba(34,211,238,0.18)] ${active ? 'border-cyan-300/50 bg-gradient-to-br from-cyan-500 to-blue-700' : 'border-slate-600 bg-slate-800'}`}>
            {phase === 'connecting' || phase === 'thinking'
              ? <LoaderCircle className="h-12 w-12 animate-spin text-white" />
              : phase === 'speaking'
                ? <AudioLines className="h-12 w-12 animate-pulse text-white" />
                : phase === 'listening'
                  ? <Mic className="h-12 w-12 animate-pulse text-white" />
                  : phase === 'error'
                    ? <WifiOff className="h-10 w-10 text-rose-300" />
                    : <Bot className="h-12 w-12 text-slate-300" />}
          </div>
        </div>

        <div className="mb-2 flex items-center gap-2 text-sm font-semibold">
          <span className={`h-2 w-2 rounded-full ${phase === 'error' ? 'bg-rose-400' : active ? 'bg-emerald-400 animate-pulse' : 'bg-slate-500'}`} />
          {phaseLabels[phase]}
        </div>
        <p className="mb-5 min-h-5 text-xs text-slate-400" aria-live="polite">
          {error || (phase === 'idle' ? 'Нажмите кнопку, чтобы начать разговор.' : 'Говорите естественно — микрофон остаётся подключённым.')}
        </p>

        {lastTranscript && (
          <div className="mb-3 w-full rounded-xl border border-slate-700/70 bg-slate-900/70 p-3 text-left">
            <div className="mb-1 text-[10px] font-bold uppercase tracking-wider text-slate-500">Вы сказали</div>
            <p className="text-xs text-slate-200">{lastTranscript}</p>
          </div>
        )}
        {assistantText && (
          <div className="mb-5 w-full rounded-xl border border-cyan-500/20 bg-cyan-950/20 p-3 text-left">
            <div className="mb-1 text-[10px] font-bold uppercase tracking-wider text-cyan-400">AI-кассир</div>
            <p className="text-xs text-slate-200">{assistantText}</p>
          </div>
        )}

        <div className="flex w-full gap-3">
          {phase === 'idle' || phase === 'error' ? (
            <button type="button" onClick={() => void startConversation()} className="flex flex-1 items-center justify-center gap-2 rounded-2xl bg-cyan-600 px-5 py-3.5 text-sm font-bold text-white shadow-lg shadow-cyan-950/50 transition hover:bg-cyan-500">
              <Mic className="h-4 w-4" /> {phase === 'error' ? 'Повторить подключение' : 'Начать разговор'}
            </button>
          ) : (
            <button type="button" onClick={stopConversation} className="flex flex-1 items-center justify-center gap-2 rounded-2xl bg-rose-600 px-5 py-3.5 text-sm font-bold text-white transition hover:bg-rose-500">
              <PhoneOff className="h-4 w-4" /> Завершить разговор
            </button>
          )}
          {phase === 'idle' && (
            <button type="button" onClick={onClose} className="rounded-2xl border border-slate-700 px-4 py-3 text-sm font-semibold text-slate-300 hover:bg-slate-800">
              Закрыть
            </button>
          )}
          {phase === 'error' && (
            <button type="button" onClick={() => { cleanup(); setPhase('idle'); setError(''); onClose(); }} className="rounded-2xl border border-slate-700 px-4 py-3 text-sm font-semibold text-slate-300 hover:bg-slate-800">
              Закрыть
            </button>
          )}
        </div>
        <p className="mt-5 text-[10px] leading-relaxed text-slate-600">Голосовой поток работает только при разрешённом микрофоне и подключении к интернету.</p>
      </div>
    </div>
  );
}
