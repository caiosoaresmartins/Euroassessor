/**
 * ╔══════════════════════════════════════════════════════════════════╗
 * ║         EUROASSESSOR — Gestão Patrimonial com IA                 ║
 * ║  Stack : React 18 · Claude API · Firebase 10 · Recharts          ║
 * ║  Versão : 4.0 — Orçamento Reativo Garantido                      ║
 * ╚══════════════════════════════════════════════════════════════════╝
 *
 * DEPENDÊNCIAS  →  npm install lucide-react recharts firebase
 *
 * VARIÁVEIS DE AMBIENTE (.env na raiz do projeto):
 *   VITE_FIREBASE_CONFIG={"apiKey":"…","authDomain":"…","projectId":"…",
 *                         "storageBucket":"…","messagingSenderId":"…","appId":"…"}
 *
 * COMO USAR:
 *   Importe como default export no App.jsx:
 *     import EuroassessorApp from './EuroassessorApp';
 *     export default function App() { return <EuroassessorApp />; }
 *
 * ─── ARQUITETURA DO ORÇAMENTO ─────────────────────────────────────
 *  `transactions` é a ÚNICA fonte de verdade financeira (estado React).
 *  Todos os indicadores derivam dela via useMemo:
 *    totalExpenses → freeBalance → budgetPct → cor da barra
 *  Ao receber intent "expense" da IA:
 *    1. setTransactions() → re-render imediato
 *    2. persist() → Firebase em background (não bloqueia UI)
 *  Resultado: saldo e barra atualizam no mesmo frame do card.
 * ──────────────────────────────────────────────────────────────────
 */

import React, {
  useState, useEffect, useRef, useCallback, useMemo,
} from 'react';
import {
  Send, Bot, Wallet, TrendingUp, TrendingDown, Activity, Tag,
  ShieldCheck, Briefcase, AlertTriangle, Target, Info, Loader2,
  LayoutDashboard, MessageSquare, Coffee, Car, Home, Pill, ShoppingBag,
} from 'lucide-react';
import {
  PieChart, Pie, Cell, ResponsiveContainer, Tooltip as RechartsTooltip,
} from 'recharts';
import { initializeApp, getApps } from 'firebase/app';
import {
  getAuth, signInWithCustomToken, signInAnonymously, onAuthStateChanged,
} from 'firebase/auth';
import {
  getFirestore, collection, onSnapshot, doc, setDoc, query, orderBy,
} from 'firebase/firestore';

// ─────────────────────────────────────────────────────────────────────
// 1. FIREBASE  (graceful: app funciona sem config)
// ─────────────────────────────────────────────────────────────────────
const _fbConfig = (() => {
  try {
    if (typeof __firebase_config !== 'undefined') return JSON.parse(__firebase_config);
    const env = import.meta?.env?.VITE_FIREBASE_CONFIG;
    return env ? JSON.parse(env) : {};
  } catch { return {}; }
})();

const _fbActive = Object.keys(_fbConfig).length > 0;
const fbApp = _fbActive
  ? (getApps().length ? getApps()[0] : initializeApp(_fbConfig))
  : null;
const fbAuth = fbApp ? getAuth(fbApp) : null;
const fbDB   = fbApp ? getFirestore(fbApp) : null;
const APP_ID = typeof __app_id !== 'undefined' ? __app_id : 'euroassessor-v4';

// ─────────────────────────────────────────────────────────────────────
// 2. DADOS DO CLIENTE  ← edite aqui para personalizar por assessor
// ─────────────────────────────────────────────────────────────────────
const CLIENT = {
  name           : 'Adriana Xavier',
  advisor        : 'Fernando Boemler Parisotto',
  account        : '11487014',
  monthlyIncome  : 24_984.07,
  monthlyBudget  : 18_064.11,   // teto de gastos mensais
  monthlySavGoal :  6_608.10,   // meta de aporte mensal
  totalPatrimony : 601_110.00,
  retirementAge  : 62,
  retirementGoal :  22_000.00,  // renda mensal desejada
  projectedValue :  4_180_934.56,
  neededValue    :  4_772_918.52,
};

const PATRIMONY_PIE = [
  { name: 'XP (Investimentos)',  value: 296_110, color: '#D4AF37' },
  { name: 'Outras Instituições', value: 235_000, color: '#7A6018' },
  { name: 'Veículos',            value:  70_000, color: '#2E2208' },
];

// ─────────────────────────────────────────────────────────────────────
// 3. SYSTEM PROMPT — blindado para retorno JSON garantido
// ─────────────────────────────────────────────────────────────────────
const buildSystemPrompt = (firstName) => `
Você é o Euroassessor, assistente financeiro exclusivo de ${firstName}.
Sua ÚNICA função é analisar a mensagem e retornar um objeto JSON válido.

REGRAS ABSOLUTAS:
- Responda SOMENTE com JSON. Sem texto, sem markdown, sem explicações.
- Nunca quebre o formato. Nunca omita campos obrigatórios.
- Extraia valores monetários sempre como número (1500.50), sem símbolos.
- Se não tiver certeza do valor, retorne amount: 0.

─── FORMATOS OBRIGATÓRIOS ───────────────────────────────────────────

DESPESA — quando detectar: gastei / paguei / comprei / custou / gasto:
{
  "intent": "expense",
  "amount": <número positivo>,
  "description": "<descrição curta em PT-BR, máx 40 chars>",
  "category": "<uma de: Alimentação | Transporte | Saúde | Moradia | Lazer | Outros>",
  "reply": "<mensagem elegante confirmando o registro e informando o saldo atualizado>"
}

APORTE / RECEITA — quando detectar: aportei / guardei / investi / recebi / dividendos / poupei:
{
  "intent": "savings",
  "amount": <número positivo>,
  "description": "<descrição curta em PT-BR, máx 40 chars>",
  "reply": "<mensagem elegante confirmando e comentando progresso em direção à meta>"
}

PERGUNTA — qualquer dúvida financeira, sobre o plano, mercado, juros etc.:
{
  "intent": "question",
  "reply": "<resposta completa e sofisticada em PT-BR>"
}

FORA DO ESCOPO — qualquer outra mensagem:
{
  "intent": "unknown",
  "reply": "<resposta educada redirecionando para gastos ou aportes>"
}

─────────────────────────────────────────────────────────────────────
DIRETRIZES DE ESTILO:
- Use sempre o nome "${firstName}" nas respostas.
- Seja sofisticado, direto e tranquilizador.
- Em respostas de despesa, SEMPRE mencione o saldo livre restante.
- Em respostas de aporte, SEMPRE mencione % da meta atingida.
`.trim();

// ─────────────────────────────────────────────────────────────────────
// 4. CLAUDE API
// ─────────────────────────────────────────────────────────────────────
async function callAI(userText, history, ctx) {
  const firstName = CLIENT.name.split(' ')[0];
  const contextNote =
    `[Contexto financeiro de ${firstName} — ` +
    `saldo livre este mês: ${fmt(ctx.freeBalance)}, ` +
    `aportes realizados: ${fmt(ctx.totalSavings)} de ${fmt(CLIENT.monthlySavGoal)} na meta]`;

  // Últimas 8 mensagens como histórico de conversa
  const messages = [
    ...history.slice(-8).map((m) => ({
      role   : m.sender === 'user' ? 'user' : 'assistant',
      content: m.text,
    })),
    { role: 'user', content: `${contextNote}\n\n${userText}` },
  ];

  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method : 'POST',
    headers: { 'Content-Type': 'application/json' },
    body   : JSON.stringify({
      model     : 'claude-sonnet-4-20250514',
      max_tokens: 800,
      system    : buildSystemPrompt(firstName),
      messages,
    }),
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err?.error?.message || `HTTP ${res.status}`);
  }

  const data = await res.json();
  const raw = data.content
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('');

  // Limpeza robusta: remove possíveis blocos ```json``` antes do parse
  const clean = raw
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  const parsed = JSON.parse(clean);

  // Garantia de segurança: amount nunca pode ser negativo ou NaN
  if (parsed.amount !== undefined) {
    parsed.amount = Math.abs(Number(parsed.amount) || 0);
  }

  return parsed;
}

// ─────────────────────────────────────────────────────────────────────
// 5. UTILITÁRIOS
// ─────────────────────────────────────────────────────────────────────
const fmt = (v) =>
  new Intl.NumberFormat('pt-BR', {
    style: 'currency', currency: 'BRL', minimumFractionDigits: 2,
  }).format(v);

const fmtDate = (iso) =>
  new Date(iso).toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' });

const nowTs = () =>
  new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });

const makeId = (prefix) => `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

// ─────────────────────────────────────────────────────────────────────
// 6. DADOS SEMENTE
// ─────────────────────────────────────────────────────────────────────
const SEED_MESSAGES = [{
  id       : 'seed-welcome',
  sender   : 'bot',
  text     : `Olá, ${CLIENT.name.split(' ')[0]}. Seu orçamento deste mês é ${fmt(CLIENT.monthlyBudget)}. Registre seus gastos e aportes aqui — o painel atualiza em tempo real.`,
  timestamp: nowTs(),
  createdAt: Date.now(),
}];

const SEED_TRANSACTIONS = [
  { id: 'seed-tx-1', type: 'expense', amount: 5000, description: 'Moradia e despesas básicas', category: 'Moradia', date: new Date().toISOString() },
  { id: 'seed-tx-2', type: 'expense', amount: 1500, description: 'Compras diversas',           category: 'Lazer',   date: new Date().toISOString() },
  { id: 'seed-tx-3', type: 'savings', amount: 2000, description: 'Aporte XP inicial',           category: 'Aporte',  date: new Date().toISOString() },
];

// ─────────────────────────────────────────────────────────────────────
// 7. MAPA DE ÍCONES POR CATEGORIA
// ─────────────────────────────────────────────────────────────────────
const CAT_ICONS = {
  Alimentação : <Coffee      size={13} />,
  Transporte  : <Car         size={13} />,
  Moradia     : <Home        size={13} />,
  Saúde       : <Pill        size={13} />,
  Lazer       : <ShoppingBag size={13} />,
  Aporte      : <TrendingUp  size={13} />,
  Outros      : <Tag         size={13} />,
};

// ─────────────────────────────────────────────────────────────────────
// 8. SUB-COMPONENTES PUROS
// ─────────────────────────────────────────────────────────────────────

/** Barra de progresso com cor reativa ao percentual */
function ProgressBar({ value, max }) {
  const pct = max > 0 ? Math.min((value / max) * 100, 100) : 0;
  const bg  = pct >= 100 ? '#ef4444'
            : pct >   90 ? '#ef4444'
            : pct >   75 ? '#f97316'
            : '#D4AF37';
  return (
    <div style={{
      background: '#0A0A0C', borderRadius: 99, height: 6,
      overflow: 'hidden', border: '1px solid #1A1A21',
    }}>
      <div style={{
        height: '100%', width: `${pct}%`, background: bg,
        borderRadius: 99, transition: 'width 600ms ease, background 400ms ease',
      }} />
    </div>
  );
}

/** Tooltip do gráfico de pizza */
function PieTooltip({ active, payload }) {
  if (!active || !payload?.length) return null;
  return (
    <div style={{
      background: '#1A1A21', border: '1px solid #2A2A35',
      padding: '6px 11px', borderRadius: 9, fontSize: 11,
    }}>
      <p style={{ color: '#666', marginBottom: 2 }}>{payload[0].name}</p>
      <p style={{ color: '#D4AF37', fontWeight: 600 }}>{fmt(payload[0].value)}</p>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────
// 9. COMPONENTE PRINCIPAL
// ─────────────────────────────────────────────────────────────────────
export default function EuroassessorApp() {

  // ── Estado central ────────────────────────────────────────────────
  const [fbUser,       setFbUser]       = useState(null);
  const [tab,          setTab]          = useState('dashboard');
  const [messages,     setMessages]     = useState(SEED_MESSAGES);
  const [transactions, setTransactions] = useState(SEED_TRANSACTIONS);
  const [inputValue,   setInputValue]   = useState('');
  const [isLoading,    setIsLoading]    = useState(false);
  const endRef = useRef(null);

  // ── Scroll automático no chat ─────────────────────────────────────
  useEffect(() => {
    const t = setTimeout(() => {
      endRef.current?.scrollIntoView({ behavior: 'smooth' });
    }, 60);
    return () => clearTimeout(t);
  }, [messages, isLoading]);

  // ── Firebase: autenticação ─────────────────────────────────────────
  useEffect(() => {
    if (!fbAuth) return;
    const init = async () => {
      try {
        if (typeof __initial_auth_token !== 'undefined' && __initial_auth_token)
          await signInWithCustomToken(fbAuth, __initial_auth_token);
        else
          await signInAnonymously(fbAuth);
      } catch (e) { console.warn('[Auth]', e.message); }
    };
    init();
    return onAuthStateChanged(fbAuth, setFbUser);
  }, []);

  // ── Firebase: listeners Firestore ─────────────────────────────────
  useEffect(() => {
    if (!fbUser || !fbDB) return;

    const userPath = (col) =>
      collection(fbDB, 'artifacts', APP_ID, 'users', fbUser.uid, col);

    const unsubTx = onSnapshot(
      query(userPath('transactions'), orderBy('date', 'desc')),
      (snap) => {
        const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        if (rows.length) setTransactions(rows);
      },
      (e) => console.error('[Tx listener]', e),
    );

    const unsubMsg = onSnapshot(
      query(userPath('messages'), orderBy('createdAt', 'asc')),
      (snap) => {
        const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        if (rows.length) {
          setMessages((prev) => {
            // Preserva mensagens de erro locais (nunca vão para o DB)
            const localErrors = prev.filter((m) => m.id.startsWith('e-'));
            const merged = [...rows, ...localErrors];
            merged.sort((a, b) => a.createdAt - b.createdAt);
            return merged;
          });
        }
      },
      (e) => console.error('[Msg listener]', e),
    );

    return () => { unsubTx(); unsubMsg(); };
  }, [fbUser]);

  // ── Derivados financeiros via useMemo — recalculam a cada mudança ─
  const totalExpenses = useMemo(
    () => transactions.filter((t) => t.type === 'expense').reduce((a, c) => a + c.amount, 0),
    [transactions],
  );

  const totalSavings = useMemo(
    () => transactions.filter((t) => t.type === 'savings').reduce((a, c) => a + c.amount, 0),
    [transactions],
  );

  // freeBalance é recalculado imediatamente quando totalExpenses muda
  const freeBalance = CLIENT.monthlyBudget - totalExpenses;

  const budgetPct = useMemo(
    () => Math.min((totalExpenses / CLIENT.monthlyBudget) * 100, 100),
    [totalExpenses],
  );

  const savingsPct = useMemo(
    () => Math.min((totalSavings / CLIENT.monthlySavGoal) * 100, 100),
    [totalSavings],
  );

  const retirementGap = CLIENT.neededValue - CLIENT.projectedValue;

  // Agrupamento por categoria (também reativo)
  const sortedCats = useMemo(() => {
    const map = transactions
      .filter((t) => t.type === 'expense')
      .reduce((a, c) => {
        const k = c.category || 'Outros';
        a[k] = (a[k] || 0) + c.amount;
        return a;
      }, {});
    return Object.entries(map).sort((a, b) => b[1] - a[1]);
  }, [transactions]);

  // ── Persistência Firebase (non-blocking) ──────────────────────────
  const persist = useCallback(async (colName, data) => {
    if (!fbUser || !fbDB) return; // sem Firebase → apenas estado local
    try {
      await setDoc(
        doc(fbDB, 'artifacts', APP_ID, 'users', fbUser.uid, colName, data.id),
        data,
      );
    } catch (e) { console.warn('[persist]', e.message); }
  }, [fbUser]);

  // ── ENVIO DE MENSAGEM — lógica crítica do orçamento ───────────────
  const handleSend = useCallback(async (e) => {
    e.preventDefault();
    if (!inputValue.trim() || isLoading) return;

    const text    = inputValue.trim();
    const userMsg = {
      id       : makeId('u'),
      sender   : 'user',
      text,
      timestamp: nowTs(),
      createdAt: Date.now(),
    };

    // 1. Adiciona mensagem do usuário imediatamente
    setMessages((p) => [...p, userMsg]);
    setInputValue('');
    setIsLoading(true);

    // 2. Persiste mensagem (não bloqueia)
    persist('messages', userMsg);

    try {
      // 3. Chama a IA com o contexto financeiro atual
      const intent = await callAI(text, messages, { freeBalance, totalSavings });

      // 4a. DESPESA → debita do orçamento IMEDIATAMENTE via setTransactions
      if (intent.intent === 'expense' && intent.amount > 0) {
        const newTx = {
          id         : makeId('tx'),
          type       : 'expense',
          amount     : intent.amount,                    // ← valor extraído pela IA
          description: intent.description || text,
          category   : intent.category   || 'Outros',
          date       : new Date().toISOString(),
        };
        // setTransactions dispara re-render → useMemo recalcula totalExpenses
        // → freeBalance = budget - totalExpenses atualiza no mesmo ciclo
        setTransactions((prev) => [newTx, ...prev]);
        persist('transactions', newTx);                  // salva em background

      // 4b. APORTE → credita na meta de poupança
      } else if (intent.intent === 'savings' && intent.amount > 0) {
        const newTx = {
          id         : makeId('tx'),
          type       : 'savings',
          amount     : intent.amount,
          description: intent.description || text,
          category   : 'Aporte',
          date       : new Date().toISOString(),
        };
        setTransactions((prev) => [newTx, ...prev]);
        persist('transactions', newTx);
      }

      // 5. Resposta do bot
      const botMsg = {
        id       : makeId('b'),
        sender   : 'bot',
        text     : intent.reply || 'Informação registrada.',
        timestamp: nowTs(),
        createdAt: Date.now(),
      };
      setMessages((prev) => [...prev, botMsg]);
      persist('messages', botMsg);

    } catch (err) {
      // Trata erros de quota de forma elegante
      const isQuota = /credit|quota|overload|rate.?limit/i.test(err.message);
      const errMsg  = {
        id       : makeId('e'),
        sender   : 'bot',
        text     : isQuota
          ? '⚠️ Créditos de API temporariamente esgotados. Assim que renovados voltarei a operar com plena capacidade.'
          : `⚠️ Erro de comunicação: ${err.message}`,
        timestamp: nowTs(),
        createdAt: Date.now(),
      };
      setMessages((prev) => [...prev, errMsg]);
    } finally {
      setIsLoading(false);
    }
  }, [inputValue, isLoading, messages, freeBalance, totalSavings, persist]);

  // ─────────────────────────────────────────────────────────────────
  // 10. PAINEL CHAT
  // ─────────────────────────────────────────────────────────────────
  const ChatPanel = () => (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', background: '#111318' }}>

      {/* ── Cabeçalho do chat ── */}
      <div style={{
        padding: '13px 16px', borderBottom: '1px solid #1A1A22',
        background: '#0A0A0C', flexShrink: 0,
      }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 11 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div style={{
              width: 37, height: 37, borderRadius: '50%',
              background: 'linear-gradient(135deg,#D4AF37,#F3E5AB)',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              boxShadow: '0 0 14px rgba(212,175,55,.28)',
            }}>
              <Bot size={18} style={{ color: '#000' }} />
            </div>
            <div>
              <p style={{ fontSize: 13.5, fontWeight: 600, color: '#f0f0f0', letterSpacing: '0.03em' }}>
                Euroassessor
              </p>
              <div style={{ display: 'flex', alignItems: 'center', gap: 5, marginTop: 2 }}>
                <span style={{
                  width: 6, height: 6, borderRadius: '50%', display: 'inline-block',
                  background: isLoading ? '#facc15' : '#10b981',
                  animation: 'pulse 1.8s infinite',
                }} />
                <span style={{ fontSize: 9.5, color: '#555' }}>
                  {isLoading ? 'Processando...' : 'IA Operacional'}
                </span>
              </div>
            </div>
          </div>
          <ShieldCheck size={16} style={{ color: '#D4AF37', opacity: 0.7 }} />
        </div>

        {/* Saldo rápido — reativo */}
        <div style={{
          background: '#161620', border: '1px solid #2A2A38', borderRadius: 10,
          padding: '10px 13px', display: 'flex', justifyContent: 'space-between', alignItems: 'center',
        }}>
          <div>
            <p style={{ fontSize: 8.5, color: '#444', textTransform: 'uppercase', letterSpacing: '0.13em', marginBottom: 2 }}>
              Saldo Livre p/ Gastar
            </p>
            <p style={{ fontSize: 19, fontWeight: 700, color: freeBalance < 0 ? '#f87171' : '#D4AF37' }}>
              {fmt(freeBalance)}
            </p>
          </div>
          <Wallet size={17} style={{ color: '#333' }} />
        </div>
      </div>

      {/* ── Área de mensagens ── */}
      <div
        className="euro-scroll"
        style={{ flex: 1, overflowY: 'auto', padding: '14px 15px', display: 'flex', flexDirection: 'column', gap: 12 }}
      >
        {messages.map((msg) => (
          <div
            key={msg.id}
            style={{ display: 'flex', justifyContent: msg.sender === 'user' ? 'flex-end' : 'flex-start' }}
            className="euro-rise"
          >
            <div style={{
              maxWidth: '88%', padding: '10px 14px',
              borderRadius: msg.sender === 'user' ? '14px 14px 4px 14px' : '14px 14px 14px 4px',
              background   : msg.sender === 'user' ? '#2A2A38' : '#1A1A24',
              border       : msg.sender === 'user' ? '1px solid #3A3A48' : '1px solid rgba(212,175,55,.14)',
              color        : msg.sender === 'user' ? '#fff' : '#bbb',
              position     : 'relative',
            }}>
              {msg.sender === 'bot' && (
                <Bot size={11} style={{
                  position: 'absolute', left: -6, top: -6,
                  color: '#D4AF37', background: '#0A0A0C', borderRadius: '50%',
                }} />
              )}
              <p style={{ fontSize: 12.5, lineHeight: 1.65, whiteSpace: 'pre-wrap' }}>{msg.text}</p>
              <span style={{
                fontSize: 9, color: '#2E2E3A', display: 'block',
                textAlign: 'right', marginTop: 5, fontFamily: 'monospace',
              }}>
                {msg.timestamp}
              </span>
            </div>
          </div>
        ))}

        {/* Indicador de digitação */}
        {isLoading && (
          <div style={{ display: 'flex' }} className="euro-rise">
            <div style={{
              padding: '10px 14px', borderRadius: '14px 14px 14px 4px',
              border: '1px solid rgba(212,175,55,.13)', background: '#1A1A24',
              display: 'flex', alignItems: 'center', gap: 8,
            }}>
              <Loader2 size={12} style={{ color: '#D4AF37', animation: 'spin .8s linear infinite' }} />
              <span style={{ fontSize: 11, color: '#555' }}>Analisando...</span>
            </div>
          </div>
        )}
        <div ref={endRef} />
      </div>

      {/* ── Input ── */}
      <div style={{ padding: '10px 13px', background: '#0A0A0C', borderTop: '1px solid #1A1A22', flexShrink: 0 }}>
        <form onSubmit={handleSend} style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
          <input
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
            disabled={isLoading}
            placeholder="Ex: Gastei 150 no iFood, Aporte de 3000..."
            style={{
              width: '100%', background: '#161620', border: '1px solid #2A2A38',
              borderRadius: 10, padding: '10px 42px 10px 13px', fontSize: 12.5, color: '#fff',
              transition: 'border-color .2s',
            }}
            onFocus={(e)  => { e.target.style.borderColor = '#D4AF37'; }}
            onBlur={(e)   => { e.target.style.borderColor = '#2A2A38'; }}
          />
          <button
            type="submit"
            disabled={!inputValue.trim() || isLoading}
            style={{
              position: 'absolute', right: 7, width: 28, height: 28,
              background: 'rgba(212,175,55,.1)', border: 'none', borderRadius: 7,
              cursor: 'pointer', color: '#D4AF37',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              transition: 'all .2s',
            }}
            onMouseOver={(e) => { if (!isLoading && inputValue.trim()) { e.currentTarget.style.background = '#D4AF37'; e.currentTarget.style.color = '#000'; } }}
            onMouseOut={(e)  => { e.currentTarget.style.background = 'rgba(212,175,55,.1)'; e.currentTarget.style.color = '#D4AF37'; }}
          >
            {isLoading
              ? <span style={{ width: 11, height: 11, border: '2px solid #D4AF37', borderTopColor: 'transparent', borderRadius: '50%', display: 'inline-block', animation: 'spin .8s linear infinite' }} />
              : <Send size={14} />
            }
          </button>
        </form>
      </div>
    </div>
  );

  // ─────────────────────────────────────────────────────────────────
  // 11. DASHBOARD
  // ─────────────────────────────────────────────────────────────────
  const Dashboard = () => {
    // Cor da barra e do percentual — recalcula com budgetPct
    const barColor = budgetPct >= 100 ? '#ef4444' : budgetPct > 90 ? '#ef4444' : budgetPct > 75 ? '#f97316' : '#D4AF37';

    return (
      <div
        className="euro-scroll"
        style={{ flex: 1, overflowY: 'auto', background: '#0A0A0C', position: 'relative', paddingBottom: 24 }}
      >
        {/* Glow de fundo */}
        <div style={{
          position: 'absolute', top: '-8%', right: '-4%',
          width: 420, height: 420, background: '#D4AF37',
          opacity: 0.025, borderRadius: '50%', filter: 'blur(90px)', pointerEvents: 'none',
        }} />

        <div style={{ maxWidth: 960, margin: '0 auto', padding: '20px 18px', display: 'flex', flexDirection: 'column', gap: 14 }}>

          {/* ── Cabeçalho ── */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', flexWrap: 'wrap', gap: 10, marginBottom: 4 }}>
            <div>
              <h1 style={{ fontSize: 20, fontWeight: 300, color: '#fff', letterSpacing: '0.13em', textTransform: 'uppercase', display: 'flex', alignItems: 'center', gap: 10 }}>
                <Briefcase size={20} style={{ color: '#D4AF37' }} />
                Planejamento <span style={{ fontWeight: 700, color: '#D4AF37', marginLeft: 6 }}>Financeiro</span>
              </h1>
              <p style={{ fontSize: 10, color: '#2E2E3A', marginTop: 4, letterSpacing: '0.1em', marginLeft: 30 }}>
                {CLIENT.name} · Conta {CLIENT.account}
              </p>
            </div>
            <div style={{ textAlign: 'right' }}>
              <p style={{ fontSize: 8.5, color: '#2A2A2A', textTransform: 'uppercase', letterSpacing: '0.1em' }}>Assessor XP</p>
              <p style={{ fontSize: 11, color: '#888', fontWeight: 500, marginTop: 2 }}>{CLIENT.advisor}</p>
            </div>
          </div>

          {/* ── ROW 1: Saldo Livre + Meta de Aporte ── */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 13 }}>

            {/* Card Saldo — REATIVO: atualiza quando totalExpenses muda */}
            <div style={{ background: '#121218', border: '1px solid #1E1E2A', borderRadius: 16, padding: '16px 18px', position: 'relative', overflow: 'hidden' }}>
              <div style={{ position: 'absolute', top: -22, right: -22, width: 110, height: 110, background: '#D4AF37', opacity: 0.04, borderRadius: '50%', filter: 'blur(28px)' }} />
              <p style={{ fontSize: 8.5, color: '#3A3A3A', textTransform: 'uppercase', letterSpacing: '0.13em', marginBottom: 5, display: 'flex', alignItems: 'center', gap: 5 }}>
                <Wallet size={10} style={{ color: '#3A3A3A' }} /> Saldo Livre p/ Gastar
              </p>
              {/* Valor atualiza imediatamente após despesa */}
              <div style={{ fontSize: 28, fontWeight: 300, color: freeBalance < 0 ? '#f87171' : '#fff', marginBottom: 12, letterSpacing: '-0.5px' }}>
                <span style={{ fontSize: 13, color: '#3A3A3A' }}>R$ </span>
                {freeBalance.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, color: '#3A3A3A', marginBottom: 6 }}>
                <span>Consumido: {fmt(totalExpenses)}</span>
                {/* Cor do % reativa ao budgetPct */}
                <span style={{ color: barColor, fontWeight: 600 }}>{budgetPct.toFixed(1)}%</span>
              </div>
              {/* Barra de progresso — cresce e muda de cor em tempo real */}
              <ProgressBar value={totalExpenses} max={CLIENT.monthlyBudget} />
              <p style={{ fontSize: 8.5, color: '#222', marginTop: 5 }}>Teto: {fmt(CLIENT.monthlyBudget)}</p>
            </div>

            {/* Card Meta de Aporte */}
            <div style={{ background: '#121218', border: '1px solid #1E1E2A', borderRadius: 16, padding: '16px 18px', display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
              <div>
                <p style={{ fontSize: 8.5, color: '#3A3A3A', textTransform: 'uppercase', letterSpacing: '0.13em', marginBottom: 5, display: 'flex', alignItems: 'center', gap: 5 }}>
                  <Target size={10} style={{ color: '#10b981' }} /> Meta de Aporte Mensal
                </p>
                <div style={{ fontSize: 28, fontWeight: 300, color: '#34d399', marginBottom: 4, letterSpacing: '-0.5px' }}>
                  <span style={{ fontSize: 13, color: '#3A3A3A' }}>R$ </span>
                  {totalSavings.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
                </div>
                <p style={{ fontSize: 10, color: '#3A3A3A' }}>Meta: {fmt(CLIENT.monthlySavGoal)}</p>
              </div>
              <div style={{ marginTop: 12 }}>
                <ProgressBar value={totalSavings} max={CLIENT.monthlySavGoal} />
                <p style={{ fontSize: 8.5, color: '#252525', marginTop: 5, textAlign: 'right' }}>
                  {savingsPct.toFixed(0)}% concluído
                </p>
              </div>
            </div>
          </div>

          {/* ── ROW 2: Diagnóstico Aposentadoria + Patrimônio ── */}
          <div style={{ display: 'grid', gridTemplateColumns: '1.35fr 1fr', gap: 13 }}>

            {/* Diagnóstico */}
            <div style={{ background: 'rgba(239,68,68,.04)', border: '1px solid rgba(239,68,68,.18)', borderRadius: 16, padding: '15px 17px', position: 'relative', overflow: 'hidden' }}>
              <div style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: 3, background: 'rgba(239,68,68,.4)' }} />
              <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
                <div style={{ background: 'rgba(239,68,68,.1)', padding: 8, borderRadius: 10, flexShrink: 0 }}>
                  <AlertTriangle size={20} style={{ color: '#f87171' }} />
                </div>
                <div>
                  <p style={{ fontSize: 12.5, fontWeight: 600, color: '#e0e0e0', marginBottom: 6 }}>Diagnóstico de Aposentadoria</p>
                  <p style={{ fontSize: 11, color: '#666', lineHeight: 1.65, marginBottom: 10 }}>
                    O planejamento está{' '}
                    <span style={{ color: '#f87171', fontWeight: 600 }}>inadequado</span>{' '}
                    para {fmt(CLIENT.retirementGoal)}/mês aos {CLIENT.retirementAge} anos.
                  </p>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, background: '#0A0A0C', padding: '9px 12px', borderRadius: 10, border: '1px solid #181818' }}>
                    <div>
                      <p style={{ fontSize: 8, color: '#2A2A2A', textTransform: 'uppercase', letterSpacing: '0.1em', marginBottom: 3 }}>Projetado (62 anos)</p>
                      <p style={{ fontSize: 11.5, color: '#aaa', fontWeight: 500 }}>{fmt(CLIENT.projectedValue)}</p>
                    </div>
                    <div>
                      <p style={{ fontSize: 8, color: '#2A2A2A', textTransform: 'uppercase', letterSpacing: '0.1em', marginBottom: 3 }}>Necessário Mínimo</p>
                      <p style={{ fontSize: 11.5, color: '#D4AF37', fontWeight: 500 }}>{fmt(CLIENT.neededValue)}</p>
                    </div>
                  </div>
                  <p style={{ fontSize: 9, color: '#2A2A2A', marginTop: 8, display: 'flex', alignItems: 'center', gap: 4 }}>
                    <Info size={9} /> Gap {fmt(retirementGap)} · IPCA+3,42% a.a.
                  </p>
                </div>
              </div>
            </div>

            {/* Patrimônio */}
            <div style={{ background: '#121218', border: '1px solid #1E1E2A', borderRadius: 16, padding: '14px 16px', display: 'flex', flexDirection: 'column' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                <p style={{ fontSize: 8.5, color: '#3A3A3A', textTransform: 'uppercase', letterSpacing: '0.12em' }}>Patrimônio Total</p>
                <p style={{ fontSize: 11, fontWeight: 600, color: '#fff' }}>{fmt(CLIENT.totalPatrimony)}</p>
              </div>
              <div style={{ height: 95 }}>
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={PATRIMONY_PIE}
                      cx="50%" cy="50%"
                      innerRadius={25} outerRadius={42}
                      paddingAngle={3} dataKey="value" stroke="none"
                    >
                      {PATRIMONY_PIE.map((e, i) => <Cell key={i} fill={e.color} />)}
                    </Pie>
                    <RechartsTooltip content={<PieTooltip />} />
                  </PieChart>
                </ResponsiveContainer>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 2 }}>
                {PATRIMONY_PIE.map((p, i) => (
                  <div key={i} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                      <span style={{ width: 5, height: 5, borderRadius: '50%', background: p.color, display: 'inline-block' }} />
                      <span style={{ fontSize: 9, color: '#555' }}>{p.name}</span>
                    </div>
                    <span style={{ fontSize: 9.5, color: '#888', fontWeight: 500 }}>
                      {((p.value / CLIENT.totalPatrimony) * 100).toFixed(1)}%
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* ── ROW 3: Registros + Distribuição de Gastos ── */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 13 }}>

            {/* Registros */}
            <div style={{ background: '#121218', border: '1px solid #1E1E2A', borderRadius: 16, padding: '14px 16px', height: 265, display: 'flex', flexDirection: 'column' }}>
              <div style={{ fontSize: 12, fontWeight: 500, color: '#e0e0e0', marginBottom: 10, paddingBottom: 8, borderBottom: '1px solid #1A1A1A', display: 'flex', alignItems: 'center', gap: 7 }}>
                <Activity size={13} style={{ color: '#D4AF37' }} /> Registros do Mês
              </div>
              <div className="euro-scroll" style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
                {transactions.map((t) => (
                  <div
                    key={t.id}
                    style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '6px 8px', borderRadius: 8, transition: 'background .2s', cursor: 'default' }}
                    onMouseOver={(e) => { e.currentTarget.style.background = '#1A1A22'; }}
                    onMouseOut={(e)  => { e.currentTarget.style.background = 'transparent'; }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <div style={{
                        width: 27, height: 27, borderRadius: '50%',
                        display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
                        background: t.type === 'savings' ? 'rgba(16,185,129,.1)' : 'rgba(248,113,113,.08)',
                        color: t.type === 'savings' ? '#10b981' : '#f87171',
                      }}>
                        {t.type === 'savings' ? <TrendingUp size={13} /> : <TrendingDown size={13} />}
                      </div>
                      <div style={{ overflow: 'hidden' }}>
                        <p style={{ fontSize: 11.5, color: '#d0d0d0', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 108 }}>
                          {t.description}
                        </p>
                        <div style={{ display: 'flex', gap: 5, marginTop: 2, alignItems: 'center' }}>
                          <span style={{ fontSize: 9, background: '#1E1E26', padding: '1px 5px', borderRadius: 4, color: '#555' }}>{t.category}</span>
                          {t.date && <span style={{ fontSize: 9, color: '#2E2E2E' }}>{fmtDate(t.date)}</span>}
                        </div>
                      </div>
                    </div>
                    <span style={{ fontSize: 11, fontWeight: 600, color: t.type === 'savings' ? '#10b981' : '#aaa', flexShrink: 0, marginLeft: 6 }}>
                      {t.type === 'savings' ? '+' : '-'}{fmt(t.amount)}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* Distribuição de Gastos — recalcula quando sortedCats muda */}
            <div style={{ background: '#121218', border: '1px solid #1E1E2A', borderRadius: 16, padding: '14px 16px', height: 265, display: 'flex', flexDirection: 'column' }}>
              <div style={{ fontSize: 12, fontWeight: 500, color: '#e0e0e0', marginBottom: 10, paddingBottom: 8, borderBottom: '1px solid #1A1A1A', display: 'flex', alignItems: 'center', gap: 7 }}>
                <Tag size={13} style={{ color: '#D4AF37' }} /> Distribuição de Gastos
              </div>
              <div className="euro-scroll" style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 13 }}>
                {sortedCats.length === 0 ? (
                  <p style={{ fontSize: 11, color: '#2A2A2A', textAlign: 'center', marginTop: 26 }}>Sem gastos registrados.</p>
                ) : (
                  sortedCats.map(([cat, amount]) => {
                    const pct = totalExpenses > 0 ? ((amount / totalExpenses) * 100).toFixed(1) : 0;
                    return (
                      <div key={cat}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 5 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                            <div style={{ padding: '4px 6px', background: '#1A1A22', border: '1px solid #2A2A35', borderRadius: 6, color: '#D4AF37' }}>
                              {CAT_ICONS[cat] ?? <Tag size={12} />}
                            </div>
                            <span style={{ fontSize: 11.5, color: '#ccc' }}>{cat}</span>
                          </div>
                          <div>
                            <span style={{ fontSize: 11, fontWeight: 600, color: '#fff' }}>{fmt(amount)}</span>
                            <span style={{ fontSize: 8.5, color: '#2A2A2A', marginLeft: 4 }}>{pct}%</span>
                          </div>
                        </div>
                        <ProgressBar value={amount} max={totalExpenses || 1} />
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>

          <p style={{ textAlign: 'center', fontSize: 9, color: '#1A1A1A', marginTop: 8 }}>
            Euroassessor AI © {new Date().getFullYear()} · Powered by Inteligência Artificial · Confidencial e Exclusivo
          </p>
        </div>
      </div>
    );
  };

  // ─────────────────────────────────────────────────────────────────
  // 12. RENDER PRINCIPAL
  // ─────────────────────────────────────────────────────────────────
  return (
    <>
      {/* ── Estilos globais ── */}
      <style>{`
        @keyframes pulse { 0%,100%{opacity:1} 50%{opacity:.3} }
        @keyframes spin   { to { transform: rotate(360deg); } }
        @keyframes rise   { from { opacity:0; transform:translateY(7px); } to { opacity:1; transform:translateY(0); } }
        .euro-rise { animation: rise .28s ease forwards; }
        .euro-scroll::-webkit-scrollbar       { width: 3px; }
        .euro-scroll::-webkit-scrollbar-track  { background: transparent; }
        .euro-scroll::-webkit-scrollbar-thumb  { background: #1E1E26; border-radius: 99px; }
        .euro-scroll::-webkit-scrollbar-thumb:hover { background: #D4AF37; }
        * { box-sizing: border-box; }
        input:focus { outline: none; }
        button:disabled { opacity: .4; cursor: not-allowed; }
      `}</style>

      <div style={{
        display: 'flex', height: '100dvh',
        background: '#0A0A0C', color: '#e2e2e2',
        fontFamily: "'Segoe UI', system-ui, sans-serif",
        overflow: 'hidden',
      }}>

        {/* ── DESKTOP: chat lateral fixo ── */}
        <div style={{
          width: 340, minWidth: 340, flexShrink: 0,
          borderRight: '1px solid #1A1A22', display: 'none', flexDirection: 'column', height: '100%',
        }}
          className="desktop-chat"
        >
          <ChatPanel />
        </div>

        {/* ── DESKTOP: dashboard ── */}
        <div style={{ flex: 1, display: 'none', flexDirection: 'column', height: '100%', overflow: 'hidden' }}
          className="desktop-dash"
        >
          <Dashboard />
        </div>

        {/* ── MOBILE: conteúdo por aba ── */}
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden', paddingBottom: 56 }}
          className="mobile-content"
        >
          {tab === 'chat' ? <ChatPanel /> : <Dashboard />}
        </div>

        {/* ── MOBILE: bottom navigation ── */}
        <nav style={{
          position: 'fixed', bottom: 0, left: 0, right: 0,
          background: '#0C0C10', borderTop: '1px solid #1A1A22',
          display: 'flex', zIndex: 50,
          paddingBottom: 'env(safe-area-inset-bottom, 8px)',
        }}
          className="mobile-nav"
        >
          {[
            { key: 'dashboard', Icon: LayoutDashboard, label: 'Dashboard'  },
            { key: 'chat',      Icon: MessageSquare,   label: 'Assistente' },
          ].map(({ key, Icon, label }) => (
            <button
              key={key}
              onClick={() => setTab(key)}
              style={{
                flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4,
                padding: '10px 8px', background: 'none', border: 'none', cursor: 'pointer',
                color: tab === key ? '#D4AF37' : '#444', transition: 'color .2s',
              }}
            >
              <Icon size={19} />
              <span style={{ fontSize: 9, fontWeight: 500, textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                {label}
              </span>
            </button>
          ))}
        </nav>

        {/* ── Layout responsivo via media query ── */}
        <style>{`
          @media (min-width: 768px) {
            .desktop-chat    { display: flex !important; }
            .desktop-dash    { display: flex !important; }
            .mobile-content  { display: none  !important; }
            .mobile-nav      { display: none  !important; }
          }
          @media (max-width: 767px) {
            .desktop-chat    { display: none  !important; }
            .desktop-dash    { display: none  !important; }
            .mobile-content  { display: flex  !important; }
            .mobile-nav      { display: flex  !important; }
          }
        `}</style>
      </div>
    </>
  );
}
