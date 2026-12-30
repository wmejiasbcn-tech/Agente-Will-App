import React, { useState, useRef, useEffect, useMemo } from 'react';
import {
  Send,
  Compass,
  CheckCircle2,
  Copy,
  Check,
  Trash2,
  ChevronDown,
  ChevronUp,
  Syringe,
  Flame,
  Activity,
  Heart,
  Stethoscope,
  Shield,
  SlidersHorizontal,
} from 'lucide-react';
import { ChatMessage, ContextCategory, DetectedContextInfo, PresenteCode } from '../types';
import { PRESENTE_DIMENSIONS } from '../data/presenteData';
import { detectContext, getAllContextCategories } from '../utils/contextDetector';
import { HUMAN_ENTRANCE_DOORS } from '../data/canonicalArchitectureData';
import { invitationFor, isConversationDoor, isExplorationDomain } from '../protocol/willEntry';
import { PagerArrows } from './PagerArrows';
import {
  MessageVoiceControls,
  VoiceStateLine,
  WillFinishTalkButton,
  WillMicButton,
  WillMuteButton,
  useWillSpeak,
} from './WillVoice';
import { VoiceUiState } from '../voice/willVoice';
import { WillConversationResources } from './WillConversationResources';
import {
  isVerifiedResourceUrl,
  labelForVerifiedUrl,
  verifiedResourceHref,
} from '../data/conversationResources';
import { isVetoedUrl, scrubVetoedText } from '../utils/resourceVeto';

interface WillChatProps {
  onSelectDimension?: (code: PresenteCode) => void;
  currentDimension: string;
  setCurrentDimension: (dim: string) => void;
  initialPrompt?: string;
  onClearInitialPrompt?: () => void;
  onGoNextScene?: () => void;
  onOpenExploration?: (domainId: string) => void;
  onOpenResources?: () => void;
  onOpenOtherResources?: () => void;
}

const WELCOME_TEXT =
  'Hola. Soy Will.\n\nEste es un espacio confidencial para hablar, preguntar o informarte con rigor y sin que nadie te juzgue ni te diga lo que tienes que hacer.\n\nTú marcas el ritmo y el contenido. Puedes elegir uno de los temas de abajo o simplemente escribir lo que te pasa.';

// La conversación no cambia de idioma por una transcripción aislada o errónea.
// El cambio solo procede si la persona lo solicita explícitamente o mantiene
// inequívocamente otro idioma durante la conversación.
const CONVERSATION_LANGUAGE_GUARD =
  '[Continuidad de idioma: esta conversación está en castellano. Mantén el castellano aunque una transcripción aislada parezca pertenecer a otro idioma. Solo cambia de idioma si la persona lo solicita explícitamente o empieza a comunicarse de forma inequívoca y sostenida en otro idioma.]';

function WillSpoken({ text }: { text: string }) {
  const parts = scrubVetoedText(text).split(/(\*\*[^*]+?\*\*|https?:\/\/[^\s<>"'）)\]]+)/g);
  return (
    <>
      {parts.map((part, i) => {
        const bold = part.match(/^\*\*([^*]+)\*\*$/);
        if (bold) {
          return (
            <strong key={i} className="font-semibold">
              {bold[1]}
            </strong>
          );
        }
        if (/^https?:\/\//.test(part)) {
          const verifiedHref = verifiedResourceHref(part);
          if (isVetoedUrl(part) || !verifiedHref) {
            return <React.Fragment key={i}>{part}</React.Fragment>;
          }
          return (
            <a
              key={i}
              href={verifiedHref}
              target="_blank"
              rel="noreferrer"
              className="text-[#e8c37a] underline underline-offset-4"
            >
              {labelForVerifiedUrl(part) || part}
            </a>
          );
        }
        return <React.Fragment key={i}>{part}</React.Fragment>;
      })}
    </>
  );
}

export const WillChat: React.FC<WillChatProps> = ({
  currentDimension,
  setCurrentDimension,
  initialPrompt,
  onClearInitialPrompt,
  onGoNextScene,
  onOpenExploration,
  onOpenResources,
  onOpenOtherResources,
}) => {
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: 'welcome-msg',
      role: 'assistant',
      content: WELCOME_TEXT,
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    },
  ]);

  const [input, setInput] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [voiceState, setVoiceState] = useState<VoiceUiState>('idle');
  const speak = useWillSpeak();
  const autoPlayed = useRef<Set<string>>(new Set(['welcome-msg']));
  const speakRef = useRef(speak);
  speakRef.current = speak;
  const [showDimensionBar, setShowDimensionBar] = useState(false);
  const [expandedInspectId, setExpandedInspectId] = useState<string | null>(null);
  const [selectedContextOverride, setSelectedContextOverride] = useState<ContextCategory | 'auto'>('auto');
  const [activeDoorId, setActiveDoorId] = useState<string | null>(null);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages, isLoading, speak.reveal, speak.loadingId]);

  useEffect(() => {
    const last = messages[messages.length - 1];
    if (!last || last.role !== 'assistant') return;
    if (last.id === 'welcome-msg' || last.id.startsWith('welcome-')) return;
    if (autoPlayed.current.has(last.id)) return;
    autoPlayed.current.add(last.id);
    speakRef.current.unlock();
    void speakRef.current.play(last.id, last.content);
  }, [messages]);

  useEffect(() => {
    if (initialPrompt && initialPrompt.trim()) {
      handleSend(initialPrompt);
      if (onClearInitialPrompt) onClearInitialPrompt();
    }
  }, [initialPrompt]);

  const liveContext = useMemo(() => {
    if (!input.trim()) return null;
    return detectContext(
      input,
      messages.map((m) => ({ role: m.role, content: m.content }))
    );
  }, [input, messages]);

  const isEntrance = messages.length <= 1;
  const welcomeParagraphs = (messages[0]?.content || WELCOME_TEXT).split('\n\n');
  const doors = HUMAN_ENTRANCE_DOORS.filter((d) => d.quickPrompt);
  const activeDoor = doors.find((d) => d.id === activeDoorId);
  const activeDoorIndex = doors.findIndex((d) => d.id === activeDoorId);

  const welcomeMessage = (): ChatMessage => ({
    id: 'welcome-msg',
    role: 'assistant',
    content: WELCOME_TEXT,
    timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
  });

  const handleSend = async (textToSend?: string, history?: ChatMessage[]) => {
    const query = textToSend || input.trim();
    if (!query || isLoading) return;

    const base = history ?? messages;

    let contextInfo: DetectedContextInfo;
    if (selectedContextOverride !== 'auto') {
      const all = getAllContextCategories();
      const match = all.find((c) => c.type === selectedContextOverride);
      contextInfo = detectContext(query);
      if (match) {
        contextInfo.type = match.type;
        contextInfo.label = match.label;
        contextInfo.badgeLabel = match.badgeLabel;
      }
    } else {
      contextInfo = detectContext(
        query,
        base.map((m) => ({ role: m.role, content: m.content }))
      );
    }

    const userMessage: ChatMessage = {
      id: `user-${Date.now()}`,
      role: 'user',
      content: query,
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      dimension: currentDimension !== 'all' ? currentDimension : undefined,
      detectedContext: contextInfo,
    };

    const newMessages = [...base, userMessage];
    setMessages(newMessages);
    setInput('');
    setIsLoading(true);
    speak.unlock();

    try {
      const conversationMessages = [
        { role: 'assistant', content: CONVERSATION_LANGUAGE_GUARD },
        ...newMessages
          .filter((m) => m.id !== 'welcome-msg' && !m.content.startsWith('Hola. Soy Will'))
          .map((m) => ({ role: m.role, content: m.content })),
      ];

      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: conversationMessages,
          contextDimension: currentDimension !== 'all' ? currentDimension : undefined,
          detectedContext: contextInfo
            ? {
                type: contextInfo.type,
                label: contextInfo.label,
                badgeLabel: contextInfo.badgeLabel,
              }
            : undefined,
        }),
      });

      if (!response.ok) {
        throw new Error('Error al conectar con Will');
      }

      const data = await response.json();
      const assistantMessage: ChatMessage = {
        id: `assistant-${Date.now()}`,
        role: 'assistant',
        content: data.text || 'He recibido tu mensaje. ¿Qué aspecto te gustaría explorar ahora?',
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        dimension: currentDimension !== 'all' ? currentDimension : undefined,
        detectedContext: contextInfo,
      };

      setMessages((prev) => [...prev, assistantMessage]);
    } catch (err: any) {
      console.error('Chat error:', err);
      const errorMessage: ChatMessage = {
        id: `err-${Date.now()}`,
        role: 'assistant',
        content:
          'Ha ocurrido un problema al procesar la respuesta. Puedes reintentar tu pregunta o consultar directamente la sección de Explorar Temas.',
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      };
      setMessages((prev) => [...prev, errorMessage]);
    } finally {
      setIsLoading(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const fitComposer = () => {
    const el = textareaRef.current;
    if (!el) return;
    const mobile = window.innerWidth < 768;
    const max = mobile ? 120 : 220;
    const min = mobile ? 44 : 52;
    el.style.height = 'auto';
    if (!el.value) {
      el.style.height = `${min}px`;
      return;
    }
    el.style.height = `${Math.max(min, Math.min(el.scrollHeight, max))}px`;
  };

  useEffect(() => {
    fitComposer();
  }, [input]);

  const handleCopy = (id: string, text: string) => {
    navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 2000);
  };

  const handleClearChat = () => {
    speak.clear();
    setVoiceState('idle');
    setActiveDoorId(null);
    setMessages([welcomeMessage()]);
  };

  const goToPortada = () => {
    handleClearChat();
  };

  const goNextDoor = () => {
    if (isLoading) return;
    const next = activeDoorIndex >= 0 ? doors[activeDoorIndex + 1] : doors[0];
    if (!next) {
      onGoNextScene?.();
      return;
    }
    openDoor(next.id);
  };

  const openDoor = (doorId: string, _prompt?: string) => {
    speak.unlock();
    if (isExplorationDomain(doorId)) {
      onOpenExploration?.(doorId);
      return;
    }
    const welcome = welcomeMessage();
    const invite: ChatMessage = {
      id: `invite-${doorId}`,
      role: 'assistant',
      content: invitationFor(doorId),
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    };
    setActiveDoorId(doorId);
    if (isConversationDoor(doorId) || doorId === 'chat') {
      setMessages([welcome, invite]);
      return;
    }
    setMessages([welcome, invite]);
  };

  const getContextVisuals = (contextType?: ContextCategory) => {
    switch (contextType) {
      case 'slam':
        return { icon: Syringe, title: 'SLAM (Uso Intravenoso)' };
      case 'chemsex':
        return { icon: Flame, title: 'Chemsex (Sexo y Sustancias)' };
      case 'consumo-psicotropicas':
        return { icon: Activity, title: 'Sustancias (Farmacología)' };
      case 'placer-sexual':
        return { icon: Heart, title: 'Placer Sexual & Acuerdos' };
      case 'salud-sexual':
        return { icon: Stethoscope, title: 'Salud Sexual & PrEP' };
      case 'prevencion':
        return { icon: Shield, title: 'Prevención' };
      case 'acompanamiento':
      default:
        return { icon: Compass, title: 'Acompañamiento Libre' };
    }
  };

  return (
    <div className="relative flex flex-col flex-1 min-h-0 w-full">
      <div className="relative z-10 flex-1 min-h-0 overflow-y-auto">
        {isEntrance && (
          <div className="max-w-6xl mx-auto w-full px-5 sm:px-8 lg:px-12 py-5 lg:py-8">
            <div className="grid lg:grid-cols-12 gap-8 items-start">
              <div className="lg:col-span-5 space-y-6 will-read">
                <div className="space-y-4 max-w-xl">
                  {welcomeParagraphs.map((para, i) => (
                    <p
                      key={i}
                      className={
                        i === 0
                          ? 'font-serif text-3xl sm:text-[2.6rem] tracking-tight will-copy leading-[1.12] font-semibold'
                          : 'text-[15px] sm:text-[17px] will-copy-muted leading-relaxed'
                      }
                    >
                      {para}
                    </p>
                  ))}
                </div>

                <nav aria-label="Puertas de entrada">
                  {HUMAN_ENTRANCE_DOORS.map((door) => {
                    const num = door.number ? String(door.number).padStart(2, '0') : '';
                    return (
                      <button
                        key={door.id}
                        id={`door-btn-${door.id}`}
                        type="button"
                        onClick={() => openDoor(door.id, door.quickPrompt)}
                        className="will-door group w-full text-left py-2.5 px-3 min-h-11"
                      >
                        <div className="flex items-baseline gap-4">
                          <span className="font-mono text-[11px] tracking-[0.18em] text-[#e8c37a] w-7 shrink-0">
                            {num}
                          </span>
                          <span className="min-w-0">
                            <span className="block font-serif text-[17px] will-copy">
                              {door.doorTitle}
                            </span>
                            <span className="block text-[13px] will-copy-muted mt-0.5 leading-relaxed">
                              {door.humanSubtitle}
                            </span>
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </nav>
              </div>
              <div className="hidden lg:block lg:col-span-7 min-h-[52vh]" aria-hidden="true" />
            </div>
          </div>
        )}

        {!isEntrance && (
          <div className="max-w-2xl mx-auto w-full px-5 sm:px-8 py-8 space-y-8 will-thread">
            {messages
              .filter((m) => m.id !== 'welcome-msg' && !m.id.startsWith('welcome-'))
              .map((msg) => {
                const isUser = msg.role === 'user';

                return (
                  <div
                    key={msg.id}
                    className={`flex flex-col ${isUser ? 'items-end' : 'items-start'} space-y-2`}
                  >
                    {!isUser && (
                      <div className="flex items-center gap-2 text-[11px] text-[#ead6b4]/45">
                        <span className="font-serif text-[14px] text-[#e8c37a]">Will</span>
                      </div>
                    )}

                    <div
                      className={`max-w-[94%] text-[15px] sm:text-base leading-relaxed whitespace-pre-wrap ${
                        isUser ? 'will-msg-user rounded-sm px-4 py-3' : 'will-msg-will'
                      }`}
                    >
                      {speak.loadingId === msg.id && !speak.visibleText(msg.id, msg.content) ? (
                        <p className="will-copy">Te he escuchado. Estoy con ello.</p>
                      ) : (
                        <WillSpoken text={isUser ? msg.content : speak.visibleText(msg.id, msg.content)} />
                      )}
                    </div>

                    {!isUser && !msg.id.startsWith('invite-') && (
                      <WillConversationResources
                        contextType={msg.detectedContext?.type}
                        onOpenResources={onOpenResources}
                        onOpenOtherResources={onOpenOtherResources}
                      />
                    )}

                    {!isUser && (
                      <div className="flex flex-wrap items-center gap-1 text-[#ead6b4]/35">
                        <MessageVoiceControls
                          id={msg.id}
                          text={msg.content}
                          speak={speak}
                        />
                        <button
                          type="button"
                          onClick={() => handleCopy(msg.id, msg.content)}
                          className="p-1.5 min-h-11 min-w-11 flex items-center justify-center"
                          title="Copiar texto"
                        >
                          {copiedId === msg.id ? (
                            <Check className="w-3.5 h-3.5 text-[#e8c37a]" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}

            {isLoading && (
              <div className="flex items-start gap-3" role="status" aria-live="polite">
                <span className="font-serif text-[14px] text-[#e8c37a] pt-0.5">Will</span>
                <div className="space-y-1">
                  <p className="text-[15px] will-copy">Te he escuchado. Estoy con ello.</p>
                  <p className="text-[12px] will-copy-muted flex items-center gap-2">
                    <span className="will-think-dots" aria-hidden="true">
                      <i /><i /><i />
                    </span>
                    Un momento.
                  </p>
                </div>
              </div>
            )}
            <div ref={messagesEndRef} />
          </div>
        )}
      </div>

      {showDimensionBar && (
        <div className="relative z-10 mx-4 mb-2 p-2.5 arch-glass shrink-0 space-y-1.5">
          <span className="text-[10px] uppercase font-mono text-[#ead6b4]/50 block">
            Lentes opcionales de acompañamiento (no obligatorios):
          </span>
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5">
            <button
              type="button"
              onClick={() => setCurrentDimension('all')}
              className={`px-2.5 py-1 text-[11px] font-medium whitespace-nowrap ${
                currentDimension === 'all' ? 'will-nav-item-active' : 'text-[#ead6b4]/60'
              }`}
            >
              Libre / Sin lente
            </button>
            {PRESENTE_DIMENSIONS.map((dim) => {
              const isActive = currentDimension === dim.name;
              return (
                <button
                  key={dim.code}
                  type="button"
                  onClick={() => setCurrentDimension(dim.name)}
                  className={`px-2.5 py-1 text-[11px] font-medium whitespace-nowrap flex items-center gap-1 ${
                    isActive ? 'will-nav-item-active' : 'text-[#ead6b4]/60'
                  }`}
                >
                  <span className="font-mono font-bold">{dim.letter}</span>
                  <span>{dim.name}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className="relative z-10 shrink-0 px-4 sm:px-8 pb-4 pt-2">
        <div className="max-w-2xl mx-auto lg:ml-12 lg:mr-auto">
          <PagerArrows
            onBack={goToPortada}
            onNext={isEntrance ? () => onGoNextScene?.() : goNextDoor}
            backDisabled={isEntrance}
            nextDisabled={false}
            hereLabel={isEntrance ? undefined : activeDoor?.doorTitle || 'Conversación'}
          />
          <VoiceStateLine
            state={
              speak.muted
                ? 'muted'
                : speak.paused
                  ? 'paused'
                  : speak.loadingId
                    ? 'preparing_reply'
                    : speak.speakingId
                      ? 'speaking'
                      : voiceState
            }
            error={
              voiceState === 'listening' ||
              voiceState === 'transcribing' ||
              voiceState === 'preparing_listen'
                ? null
                : speak.error
            }
          />
          <WillFinishTalkButton
            onTranscript={(text) => setInput(text)}
            currentText={input}
            state={voiceState}
            setState={setVoiceState}
          />
          <div className="will-composer">
            <textarea
              ref={textareaRef}
              id="chat-user-input"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Escribe o habla..."
              rows={1}
              className="will-composer-input flex-1 min-w-0 bg-transparent will-copy placeholder:text-[#ead6b4]/55 text-[15px] sm:text-sm leading-snug focus:outline-none px-3 py-2"
            />
            <div className="will-composer-tools">
              <WillMuteButton speak={speak} />
              <WillMicButton
                onStartListening={() => speak.stop()}
                onTranscript={(text) => setInput(text)}
                currentText={input}
                disabled={isLoading}
                state={voiceState}
                setState={setVoiceState}
              />
              <button
                type="button"
                onClick={() => setShowDimensionBar(!showDimensionBar)}
                className="p-2.5 text-[#ead6b4]/35 hover:text-[#e8c37a] min-h-11 min-w-11 shrink-0 flex items-center justify-center"
                title="Ajustar lentes de conversación"
                aria-label="Lentes P.R.E.S.E.N.T.E."
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={handleClearChat}
                className="p-2.5 text-[#ead6b4]/35 hover:text-[#e8c37a] min-h-11 min-w-11 shrink-0 flex items-center justify-center"
                title="Reiniciar conversación"
                aria-label="Reiniciar conversación"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
              <button
                id="chat-send-btn"
                type="button"
                onClick={() => handleSend()}
                disabled={!input.trim() || isLoading}
                className="will-send p-2.5 rounded-full font-bold transition-all shrink-0 min-h-11 min-w-11 flex items-center justify-center disabled:cursor-not-allowed"
                title="Enviar mensaje"
                aria-label="Enviar mensaje"
              >
                <Send className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
